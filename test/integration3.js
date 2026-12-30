'use strict';
/**
 * 미리보기(앞부분 읽기) / 내용 검색 / 전송 이어받기 / 예약 실행 통합 테스트
 *   (테스트 서버 실행 후) node test/integration3.js
 */
require('../src/main/ssh2-patch');
const S = require('./lib/servers');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const iconv = require('iconv-lite');
const { KnownHosts } = require('../src/main/ssh');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');
const search = require('../src/main/search');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-it3-'));
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true };
const PASS = '테스트pw';
const P = (port, protocol, encoding) => ({ id: 'p' + port, host: '127.0.0.1', port, protocol, username: 'test', password: PASS, encoding, candidates: [{ key: 'profile', password: PASS }] });

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e && e.stack ? e.stack.split('\n').slice(0, 14).join('\n      ') : e); }
}
function runJob(fsys, opts, policy) {
  return new Promise((resolve) => {
    const tm = new TransferManager((ch) => { if (ch === 'xfer:finished') resolve(tm.list()[0]); });
    tm.setPolicy(policy || 'overwrite');
    tm.enqueue(fsys, { sessId: 's', ...opts });
  });
}

const ROOT_U = S.dir('root-utf8');
const ROOT_K = S.dir('root-euckr');
const FTP_K = S.dir('ftp-euckr');
const BIG = 3 * 1024 * 1024 + 123;
const bigBuf = Buffer.alloc(BIG);
for (let i = 0; i < BIG; i++) bigBuf[i] = (i * 31 + (i >> 9)) & 0xff;

(async () => {
  // 테스트 데이터
  for (const r of [ROOT_U, ROOT_K, FTP_K]) {
    fs.rmSync(path.join(r, 'it3'), { recursive: true, force: true });
    fs.mkdirSync(path.join(r, 'it3', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(r, 'it3', 'big.bin'), bigBuf);
  }
  fs.writeFileSync(path.join(ROOT_U, 'it3', 'a.java'), 'class A {\n  // 한글 주석 검색대상\n  int x;\n}\n');
  fs.writeFileSync(path.join(ROOT_U, 'it3', 'sub', 'b.xml'), '<a>\n<b>검색대상 XML</b>\n</a>\n');
  fs.writeFileSync(path.join(ROOT_U, 'it3', 'sub', 'c.txt'), 'nothing here\nSEARCH upper\n');
  fs.writeFileSync(path.join(ROOT_K, 'it3', '한글.txt'), iconv.encode('첫 줄\n둘째 줄 MARK 검색대상\n', 'euc-kr'));

  const su = createRemoteFS(P(S.port(2222), 'ssh', 'utf8'), ctx); await su.open();
  const sk = createRemoteFS(P(S.port(2223), 'ssh', 'euc-kr'), ctx); await sk.open();
  const fk = createRemoteFS(P(S.port(2122), 'ftp', 'euc-kr'), ctx); await fk.open();

  console.log('\n[미리보기: 앞부분만 읽기]');
  await t('SFTP: 앞 1000바이트만, 전체 크기와 잘림 여부', async () => {
    const r = await su.readHead('/it3/big.bin', 1000);
    assert.strictEqual(r.buf.length, 1000);
    assert.strictEqual(r.size, BIG);
    assert.ok(r.buf.equals(bigBuf.subarray(0, 1000)));
  });
  await t('SFTP EUC-KR 서버: 한글 파일명 파일 읽기', async () => {
    const r = await sk.readHead('/it3/한글.txt', 1 << 20);
    assert.strictEqual(iconv.decode(r.buf, 'euc-kr'), '첫 줄\n둘째 줄 MARK 검색대상\n');
  });
  await t('FTP: 앞부분만 읽고 끊은 뒤에도 전송 채널 계속 사용 가능', async () => {
    const r = await fk.readHead('/it3/big.bin', 50000);
    assert.ok(r.buf.length === 50000 && r.buf.equals(bigBuf.subarray(0, 50000)));
    const r2 = await fk.readHead('/it3/big.bin', 10);
    assert.ok(r2.buf.equals(bigBuf.subarray(0, 10)));
    const l = await fk.xlist('/it3');
    assert.ok(l.some((x) => x.name === 'big.bin'));
  });

  console.log('\n[내용 검색]');
  await t('SSH grep: 한글 검색어, 하위 폴더, 줄 번호', async () => {
    const r = await su.grep('/it3', { pattern: '검색대상' });
    const got = r.results.map((x) => `${x.path}:${x.line}`).sort();
    assert.deepStrictEqual(got, ['/it3/a.java:2', '/it3/sub/b.xml:2']);
    assert.ok(r.results.find((x) => x.path.endsWith('a.java')).text.includes('한글 주석'));
  });
  await t('SSH grep: 파일 패턴(*.xml)', async () => {
    const r = await su.grep('/it3', { pattern: '검색대상', include: '*.xml' });
    assert.deepStrictEqual(r.results.map((x) => x.path), ['/it3/sub/b.xml']);
  });
  await t('SSH grep: 대소문자 무시 / 구분', async () => {
    assert.strictEqual((await su.grep('/it3', { pattern: 'search', ignoreCase: true })).results.length, 1);
    assert.strictEqual((await su.grep('/it3', { pattern: 'search', ignoreCase: false })).results.length, 0);
  });
  await t('SSH grep: EUC-KR 서버에서 한글 파일명/내용', async () => {
    // (테스트 서버는 exec 명령을 UTF-8 로만 받아서 검색어는 영문. 실제 서버에는 EUC-KR 바이트로 보냄)
    const r = await sk.grep('/it3', { pattern: 'MARK' });
    assert.strictEqual(r.results.length, 1);
    assert.strictEqual(r.results[0].path, '/it3/한글.txt');
    assert.ok(r.results[0].text.includes('검색대상'));
  });
  await t('FTP 는 내용 검색 불가 안내', async () => {
    await assert.rejects(() => fk.grep('/it3', { pattern: 'x' }), /FTP/);
  });
  await t('grep 출력 파싱 (-Z 있음/없음)', async () => {
    const r = search.parseGrep('/a/b.txt\x0012:hello\n/a/c:d.txt:3:x:y\n', 10);
    assert.deepStrictEqual(r.map((x) => [x.rawPath, x.line, x.rawText]), [['/a/b.txt', 12, 'hello'], ['/a/c:d.txt', 3, 'x:y']]);
  });
  await t('로컬 검색: UTF-8 / CP949 파일, 정규식, 패턴', async () => {
    const d = path.join(TMP, 'loc');
    fs.mkdirSync(path.join(d, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(d, 'u.txt'), '가나다\n찾을값 123\n');
    fs.writeFileSync(path.join(d, 'k.log'), iconv.encode('라마바\n찾을값 456\n', 'cp949'));
    fs.writeFileSync(path.join(d, 'node_modules', 'x.txt'), '찾을값 무시');
    let r = await search.localGrep(d, { pattern: '찾을값' });
    assert.deepStrictEqual(r.results.map((x) => path.basename(x.path) + ':' + x.line).sort(), ['k.log:2', 'u.txt:2']);
    r = await search.localGrep(d, { pattern: '찾을값 \\d{3}', regex: true, include: '*.log' });
    assert.deepStrictEqual(r.results.map((x) => x.text), ['찾을값 456']);
  });

  console.log('\n[전송 이어받기]');
  for (const [label, fsys, root] of [['SFTP', su, ROOT_U], ['FTP', fk, FTP_K]]) {
    await t(`${label} 다운로드: 받다 만 파일 이어받기`, async () => {
      const dst = path.join(TMP, 'dl-' + label);
      fs.mkdirSync(dst, { recursive: true });
      fs.writeFileSync(path.join(dst, 'big.bin'), bigBuf.subarray(0, 1234567));
      const j = await runJob(fsys, { direction: 'down', items: [{ path: '/it3/big.bin', name: 'big.bin', size: BIG }], destDir: dst }, 'resume');
      assert.strictEqual(j.status, 'done', j.error);
      assert.strictEqual(j.resumed, 1);
      assert.ok(fs.readFileSync(path.join(dst, 'big.bin')).equals(bigBuf));
      // 다시 하면 크기가 같으니 건너뜀
      const j2 = await runJob(fsys, { direction: 'down', items: [{ path: '/it3/big.bin', name: 'big.bin', size: BIG }], destDir: dst }, 'resume');
      assert.strictEqual(j2.skipped, 1);
    });
    await t(`${label} 업로드: 올리다 만 파일 이어 올리기`, async () => {
      const src = path.join(TMP, 'up-' + label + '.bin');
      fs.writeFileSync(src, bigBuf);
      fs.writeFileSync(path.join(root, 'it3', 'sub', path.basename(src)), bigBuf.subarray(0, 777777));
      const j = await runJob(fsys, { direction: 'up', items: [{ path: src, name: path.basename(src), size: BIG }], destDir: '/it3/sub' }, 'resume');
      assert.strictEqual(j.status, 'done', j.error);
      assert.strictEqual(j.resumed, 1);
      const fp = path.join(root, 'it3', 'sub', path.basename(src));
      for (let i = 0; i < 20 && fs.statSync(fp).size !== BIG; i++) await new Promise((r) => setTimeout(r, 100)); // 서버가 파일 닫을 때까지
      assert.ok(fs.readFileSync(fp).equals(bigBuf));
    });
  }
  // 이름만 같은 더 작은 파일에 이어 붙이면 두 파일이 섞인다 → 이어받지 않고 물어본다
  const other = Buffer.from(bigBuf.subarray(0, 1500000)); other[1200000] ^= 0xff; // 끊긴 곳 가까이만 다름
  const asking = (fsys, opts, policy, answer) => new Promise((resolve) => {
    const asks = [];
    let left = opts.items.length;
    const tm = new TransferManager((ch, p) => {
      if (ch === 'xfer:ask') { asks.push(p); setImmediate(() => tm.answer(p.askId, answer(p))); }
      if (ch === 'xfer:update' && ['done', 'error', 'skipped', 'cancelled'].includes(p.status) && --left === 0) resolve({ asks, jobs: tm.list() });
    });
    tm.setPolicy(policy);
    tm.enqueue(fsys, { sessId: 's', ...opts });
  });
  for (const [label, fsys, root] of [['SFTP', su, ROOT_U], ['FTP', fk, FTP_K]]) {
    await t(`${label}: 이름만 같은 다른 파일에는 이어받기를 하지 않고 물어봄 (올리기·받기)`, async () => {
      const src = path.join(TMP, 'diff-' + label + '.bin'), name = path.basename(src), there = path.join(root, 'it3', 'sub', name);
      fs.writeFileSync(src, bigBuf);
      for (const small of [Buffer.from('old-a\nold-b\n'), other]) {
        fs.writeFileSync(there, small);
        const up = await asking(fsys, { direction: 'up', items: [{ path: src, name, size: BIG }], destDir: '/it3/sub' }, 'resume', () => ({ action: 'skip' }));
        assert.deepStrictEqual(up.asks.map((q) => q.canResume), [false], JSON.stringify(up.jobs));
        assert.ok(fs.readFileSync(there).equals(small), '서버 파일이 그대로여야 함');
        const dl = path.join(TMP, 'diff-dl-' + label); fs.mkdirSync(dl, { recursive: true });
        fs.writeFileSync(path.join(dl, 'big.bin'), small);
        const down = await asking(fsys, { direction: 'down', items: [{ path: '/it3/big.bin', name: 'big.bin', size: BIG }], destDir: dl }, 'ask', () => ({ action: 'overwrite' }));
        assert.deepStrictEqual(down.asks.map((q) => q.canResume), [false], JSON.stringify(down.jobs));
        assert.ok(fs.readFileSync(path.join(dl, 'big.bin')).equals(bigBuf));
      }
    });
  }
  await t('여러 개를 골라 보낼 때: 나머지에도 적용하면 한 번만 물어보고, 작업 취소도 나머지까지', async () => {
    const dl = path.join(TMP, 'many'); fs.mkdirSync(dl, { recursive: true });
    const items = ['a.java', 'big.bin', 'sub/b.xml'].map((n) => ({ path: '/it3/' + n, name: path.basename(n), size: fs.statSync(path.join(ROOT_U, 'it3', n)).size }));
    const put = () => items.forEach((x) => fs.writeFileSync(path.join(dl, x.name), 'OLD'));
    const go = (answer) => { put(); return asking(su, { direction: 'down', items, destDir: dl }, 'ask', answer); };
    let r = await go(() => ({ action: 'overwrite', applyAll: true }));
    assert.deepStrictEqual(r.asks.map((q) => [q.many, q.waiting]), [[true, 2]]);
    assert.ok(items.every((x) => fs.statSync(path.join(dl, x.name)).size === x.size));
    r = await go(() => ({ action: 'skip' }));
    assert.deepStrictEqual(r.asks.map((q) => q.waiting), [2, 1, 0]); // 적용을 안 켜면 하나씩
    r = await go(() => ({ action: 'cancel' })); // 적용을 안 켜도 전체 취소
    assert.strictEqual(r.asks.length, 1);
    assert.deepStrictEqual(r.jobs.map((j) => j.status), ['cancelled', 'cancelled', 'cancelled']);
    assert.ok(items.every((x) => fs.readFileSync(path.join(dl, x.name), 'utf8') === 'OLD'));
    r = await go(() => ({ action: 'rename' }));
    assert.deepStrictEqual(r.asks.map((q) => q.newName), ['a (1).java', 'big (1).bin', 'b (1).xml']);
    assert.deepStrictEqual(r.jobs.map((j) => j.savedAs).sort(), ['a (1).java', 'b (1).xml', 'big (1).bin']);
  });
  await t('실패한 작업 다시 하기: 폴더 안에서 다 받은 파일은 건너뛰고 받다 만 파일은 이어받기', async () => {
    const dst = path.join(TMP, 'retry');
    fs.mkdirSync(path.join(dst, 'it3', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dst, 'it3', 'big.bin'), bigBuf.subarray(0, 100000));
    fs.copyFileSync(path.join(ROOT_U, 'it3', 'a.java'), path.join(dst, 'it3', 'a.java'));
    const done = await new Promise((resolve) => {
      let n = 0;
      const tm = new TransferManager((ch) => { if (ch === 'xfer:finished' && ++n === 1) resolve(tm); });
      tm.setPolicy('skip');
      const [id] = tm.enqueue(su, { sessId: 's', direction: 'down', items: [{ path: '/it3', name: 'it3', isDir: true }], destDir: dst });
      tm._firstId = id;
    });
    // 첫 실행은 skip 정책 → 아무것도 받지 않음. 실패한 것처럼 표시하고 다시 하기
    const first = done.jobs.get(done._firstId);
    first.status = 'error'; const half = path.join(dst, 'it3', 'big.bin'); first.sent.delete(half); done.half.add(done.fileKey(first, half)); // big.bin 을 받다가 끊긴 것으로
    const fin = new Promise((resolve) => { done.send = (ch) => { if (ch === 'xfer:finished') resolve(done.list()[0]); }; });
    done.retry(done._firstId, su, 's');
    const j = await fin;
    assert.strictEqual(j.status, 'done', j.error);
    assert.ok(j.resumed >= 1, JSON.stringify(j));
    assert.ok(fs.readFileSync(path.join(dst, 'it3', 'big.bin')).equals(bigBuf));
  });

  console.log('\n[예약 실행]');
  const { Scheduler, nextRun } = require('../src/main/scheduler');
  await t('다음 실행 시각 계산 (매일/요일/n분마다/한 번)', async () => {
    const base = new Date(2026, 11, 17, 10, 30).getTime(); // 2026-12-17 목요일 10:30
    assert.strictEqual(nextRun({ enabled: true, type: 'daily', time: '09:00' }, base), new Date(2026, 11, 18, 9, 0).getTime());
    assert.strictEqual(nextRun({ enabled: true, type: 'daily', time: '11:00' }, base), new Date(2026, 11, 17, 11, 0).getTime());
    assert.strictEqual(nextRun({ enabled: true, type: 'weekly', time: '09:00', days: [1] }, base), new Date(2026, 11, 21, 9, 0).getTime()); // 다음 월요일
    assert.strictEqual(nextRun({ enabled: true, type: 'interval', every: 30, since: base - 45 * 60000 }, base), base + 15 * 60000);
    assert.strictEqual(nextRun({ enabled: true, type: 'once', at: '2026-12-17T12:00' }, base), new Date(2026, 11, 17, 12, 0).getTime());
    assert.strictEqual(nextRun({ enabled: true, type: 'once', at: '2026-12-17T12:00', lastRun: base + 999999999 }, base), null);
    assert.strictEqual(nextRun({ enabled: true, type: 'once', at: '2026-12-17T09:00', since: base }, base), null); // 저장할 때 이미 지난 시각
    assert.strictEqual(nextRun({ enabled: true, type: 'once', at: '' }, base), null);
    assert.strictEqual(nextRun({ enabled: false, type: 'daily', time: '09:00' }, base), null);
    assert.strictEqual(nextRun({ enabled: true, type: 'weekly', time: '09:00', days: [] }, base), null);
  });
  const mkSched = (items, profiles) => {
    const scriptStore = { items, list() { return this.items; }, persist() {} };
    const store = { getFull: (id) => { const p = profiles[id]; if (!p) throw new Error('없음'); return { ...p, candidates: [{ key: 'profile', password: PASS }] }; } };
    const sent = [];
    const notes = [];
    const sc = new Scheduler({ scriptStore, store, send: (ch, x) => sent.push([ch, x]), notify: (a, b) => notes.push(a + ' ' + b), sshCtx: () => ({ ...ctx }), logFile: path.join(TMP, 'slog-' + Math.random() + '.json') });
    return { sc, sent, notes };
  };
  await t('원격 스크립트를 백그라운드로 실행하고 출력/결과 기록 (서버 2곳)', async () => {
    const items = [{ id: 's1', name: '점검', kind: 'remote', content: 'uptime\nwhoami', useDefault: true, responders: [], targets: ['a', 'b'], schedule: { enabled: true, type: 'daily', time: '03:00', notify: 'always' } }];
    const { sc, notes } = mkSched(items, { a: P(S.port(2222), 'ssh', 'utf8'), b: P(S.port(2223), 'ssh', 'euc-kr') });
    const e = await sc.run(items[0], 'manual');
    assert.strictEqual(e.status, 'ok', JSON.stringify(e.runs.map((r) => r.message)));
    assert.strictEqual(e.runs.length, 2);
    assert.ok(e.runs[0].output.includes('입력한 명령: uptime'), e.runs[0].output);
    assert.ok(e.runs[1].output.includes('한글 출력 테스트'), e.runs[1].output); // EUC-KR 서버 출력도 한글로
    assert.strictEqual(sc.history('s1').length, 1);
    assert.ok(notes[0].includes('점검'));
  });
  await t('예약 시각이 되면 실행, 한 번짜리는 실행 후 꺼짐', async () => {
    const items = [{ id: 's2', name: '한번', kind: 'remote', content: 'whoami', useDefault: true, responders: [], targets: ['a'], schedule: { enabled: true, type: 'once', at: new Date(Date.now() - 60000).toISOString().slice(0, 16) } }];
    const { sc, sent } = mkSched(items, { a: P(S.port(2222), 'ssh', 'utf8') });
    sc.refresh();
    const due = sc.next.get('s2');
    assert.ok(due, 'next');
    sc.tick(due + 1000);
    for (let i = 0; i < 100 && !sent.some(([ch]) => ch === 'schedule:ran'); i++) await new Promise((r) => setTimeout(r, 100));
    const ran = sent.find(([ch]) => ch === 'schedule:ran');
    assert.ok(ran && ran[1].status === 'ok', JSON.stringify(ran));
    assert.strictEqual(items[0].schedule.enabled, false);
    assert.ok(!sc.next.has('s2'));
  });
  await t('명령이 실패하면 멈추기: 켜면 종료 코드를 보고, 끄면 전처럼 지나감', async () => {
    const it = (o) => ({ id: 'f', name: '재시작', kind: 'remote', content: 'uptime\nfail 3\nwhoami', useDefault: true, responders: [], targets: ['a'], ...o });
    const { sc } = mkSched([], { a: P(S.port(2222), 'ssh', 'utf8') }), off = await sc.run(it({}), 'manual'), on = await sc.run(it({ failStop: true }), 'manual'), ok = await sc.run(it({ failStop: true, content: 'uptime\nwhoami' }), 'manual');
    assert.deepStrictEqual([off.status, on.status, ok.status], ['ok', 'error', 'ok']); assert.strictEqual(on.runs[0].message, '명령이 실패했습니다 (종료 코드 3): fail 3'); assert.ok(!/명령: whoami/.test(on.runs[0].output)); assert.ok(/명령: whoami/.test(ok.runs[0].output));
  });
  await t('1시간 넘게 놓친 예약은 건너뜀', async () => {
    const items = [{ id: 's3', name: '놓침', kind: 'remote', content: 'x', targets: ['a'], schedule: { enabled: true, type: 'daily', time: '00:00' } }];
    const { sc, sent } = mkSched(items, {});
    sc.next.set('s3', Date.now() - 2 * 3600000);
    sc.tick();
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!sent.some(([ch]) => ch === 'schedule:started'));
    assert.ok(items[0].schedule.lastSkipped);
    assert.ok(sc.next.get('s3') > Date.now(), '다음 날로');
  });
  await t('로컬 스크립트 백그라운드 실행 + 실패/시간 초과 기록', async () => {
    const items = [
      { id: 'l1', name: '로컬', kind: 'local', interp: 'cmd', content: '@echo off\necho 예약 한글 출력', useDefault: false, schedule: { timeoutMin: 1 } },
      { id: 'l2', name: '실패', kind: 'local', interp: 'cmd', content: '@echo off\nexit /b 3', useDefault: false },
    ];
    const { sc } = mkSched(items, {});
    const e1 = await sc.run(items[0]);
    assert.strictEqual(e1.status, 'ok', e1.runs[0].message);
    assert.ok(e1.runs[0].output.includes('예약 한글 출력'), e1.runs[0].output);
    const e2 = await sc.run(items[1]);
    assert.strictEqual(e2.status, 'error');
    assert.strictEqual(e2.runs[0].code, 3);
  });
  await t('예약 실행: 처음 보는 호스트 키는 기억하고 접속, 바뀐 키는 거부 (대화상자로 멈추지 않음)', async () => {
    const items = [{ id: 's4', name: '새서버', kind: 'remote', content: 'whoami', targets: ['a'] }];
    const fresh = { knownHosts: new KnownHosts(path.join(TMP, 'kh-empty.json')), askHostKey: async () => { throw new Error('대화상자가 뜨면 안 됨'); } };
    const scriptStore = { items, list() { return this.items; }, persist() {} };
    const s = new Scheduler({ scriptStore, store: { getFull: () => ({ ...P(S.port(2222), 'ssh', 'utf8') }) }, sshCtx: () => ({ ...fresh }), logFile: path.join(TMP, 'slog-x.json') });
    const first = await s.run(items[0], 'schedule');
    assert.strictEqual(first.status, 'ok', first.runs[0].message);
    const [hp, fp] = Object.entries(fresh.knownHosts.map)[0];
    assert.ok(/^SHA256:/.test(fp), fp);
    fresh.knownHosts.set(hp, 'SHA256:예전키');
    const e = await s.run(items[0], 'schedule');
    assert.strictEqual(e.status, 'error');
    assert.ok(/호스트 키|host key/i.test(e.runs[0].message), e.runs[0].message);
    assert.strictEqual(fresh.knownHosts.get(hp), 'SHA256:예전키', '거부한 키로 바꾸지 않음');
  });

  su.close(); sk.close(); fk.close();
  for (const r of [ROOT_U, ROOT_K, FTP_K]) fs.rmSync(path.join(r, 'it3'), { recursive: true, force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
