'use strict';
/**
 * 메인 프로세스 모듈 통합 테스트 (Electron 없이 node 로 실행)
 *   1) node test/sftp-server.js   2) python test/ftp-server.py   3) node test/integration.js
 */
require('../src/main/ssh2-patch');
const S = require('./lib/servers');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { KnownHosts, TerminalSession, execOnce } = require('../src/main/ssh');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-it-'));
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true };
const base = { host: '127.0.0.1', username: 'test', password: '테스트pw' };
const servers = [
  { label: 'SFTP UTF-8', protocol: 'ssh', port: S.port(2222), encoding: 'utf8', root: 'root-utf8' },
  { label: 'SFTP EUC-KR', protocol: 'ssh', port: S.port(2223), encoding: 'euc-kr', root: 'root-euckr' },
  { label: 'SFTP EUC-KR as CP949', protocol: 'ssh', port: S.port(2223), encoding: 'cp949', root: 'root-euckr' },
  { label: 'FTP UTF-8', protocol: 'ftp', port: S.port(2121), encoding: 'utf8', root: 'ftp-utf8' },
  { label: 'FTP EUC-KR', protocol: 'ftp', port: S.port(2122), encoding: 'euc-kr', root: 'ftp-euckr' },
];

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e && e.stack ? e.stack.split('\n').slice(0, 14).join('\n      ') : e); }
}

function runTransfers(fsys, opts) {
  return new Promise((resolve) => {
    const tm = new TransferManager((ch, payload) => {
      if (ch === 'xfer:ask') tm.answer(payload.askId, { action: 'overwrite', applyAll: true });
      if (ch === 'xfer:finished') { left--; results.push(payload); if (left === 0) resolve({ results, jobs: tm.list() }); }
    });
    const results = [];
    let left = opts.items.length;
    tm.setPolicy(opts.policy || 'ask');
    tm.enqueue(fsys, { sessId: 's1', ...opts });
  });
}

(async () => {
  // 업로드용 로컬 샘플
  const up = path.join(TMP, '업로드샘플');
  fs.mkdirSync(path.join(up, '안쪽 폴더'), { recursive: true });
  fs.writeFileSync(path.join(up, '첫번째.txt'), '첫 번째 파일 내용');
  fs.writeFileSync(path.join(up, '안쪽 폴더', '둘째 파일.bin'), Buffer.alloc(300 * 1024, 7));

  for (const s of servers) {
    console.log(`\n[${s.label}] port ${s.port}`);
    const fsys = createRemoteFS({ ...base, ...s }, ctx);
    const root = S.dir(s.root);
    await t('접속 + 홈 경로', async () => { const h = await fsys.open(); assert.ok(h.startsWith('/'), h); });
    await t('루트 목록에 한글 이름', async () => {
      const l = await fsys.list('/');
      const names = l.map((x) => x.name);
      assert.ok(names.includes('한글폴더'), names.join(','));
      assert.ok(names.includes('보고서_2026.txt'), names.join(','));
      assert.ok(l.find((x) => x.name === '한글폴더').isDir);
    });
    await t('하위 폴더 목록 (공백 포함 이름)', async () => {
      const l = await fsys.list('/한글폴더');
      assert.deepStrictEqual(l.map((x) => x.name).sort(), ['문서.txt', '하위 폴더'].sort());
    });
    const dirName = `/새폴더_${s.port}_${s.encoding}`;
    await t('폴더 생성/이름변경/삭제 (서버 디스크에 올바른 한글로 생성되는지)', async () => {
      await fsys.mkdir(dirName);
      assert.ok(fs.existsSync(path.join(root, dirName)), '서버 디스크에 ' + dirName + ' 없음');
      await fsys.rename(dirName, dirName + '_변경');
      assert.ok(fs.existsSync(path.join(root, dirName + '_변경')));
      await fsys.remove(dirName + '_변경', true);
      assert.ok(!fs.existsSync(path.join(root, dirName + '_변경')));
    });
    await t('이름 바꾸기: 같은 이름이 있으면 덮어쓰지 않음, 고르면 덮어쓰기, 대소문자만 바꾸기', async () => {
      const d = `/이름_${s.port}_${s.encoding}`, disk = (n) => path.join(root, d, n), read = (n) => fs.readFileSync(disk(n), 'utf8');
      fs.rmSync(path.join(root, d), { recursive: true, force: true });
      await fsys.mkdir(d);
      try {
        fs.writeFileSync(disk('가.txt'), 'A'); fs.writeFileSync(disk('나.txt'), 'BB'); fs.mkdirSync(disk('폴더'));
        await assert.rejects(fsys.rename(`${d}/가.txt`, `${d}/나.txt`), /같은 이름의 파일이 이미/);
        await assert.rejects(fsys.rename(`${d}/가.txt`, `${d}/폴더`), /같은 이름의 폴더가 이미/);
        await assert.rejects(fsys.rename(`${d}/가.txt`, `${d}/폴더`, true), /같은 이름의 폴더가 이미/);
        assert.deepStrictEqual([read('가.txt'), read('나.txt')], ['A', 'BB']);
        await fsys.rename(`${d}/가.txt`, `${d}/나.txt`, true);
        assert.deepStrictEqual([fs.readdirSync(path.join(root, d)).sort(), read('나.txt')], [['나.txt', '폴더'].sort(), 'A']);
        await fsys.rename(`${d}/나.txt`, `${d}/나.TXT`);
        assert.ok(fs.readdirSync(path.join(root, d)).includes('나.TXT'));
        // 덮어쓰다 실패하면 옛 파일이 그대로
        await assert.rejects(fsys.rename(`${d}/없는것.txt`, `${d}/나.TXT`, true));
        assert.deepStrictEqual([fs.readdirSync(path.join(root, d)).sort(), read('나.TXT')], [['나.TXT', '폴더'].sort(), 'A']);
      } finally { fs.rmSync(path.join(root, d), { recursive: true, force: true }); }
    });
    const upDest = `/업_${s.port}_${s.encoding}`;
    await t('폴더 업로드 (재귀)', async () => {
      await fsys.mkdir(upDest);
      const r = await runTransfers(fsys, { direction: 'up', destDir: upDest, items: [{ path: up, name: '업로드샘플', isDir: true }] });
      assert.strictEqual(r.results[0].status, 'done', JSON.stringify(r.jobs));
      const f = path.join(root, upDest, '업로드샘플', '안쪽 폴더', '둘째 파일.bin');
      assert.ok(fs.existsSync(f), '서버 디스크에 없음: ' + f);
      assert.strictEqual(fs.statSync(f).size, 300 * 1024);
      assert.strictEqual(fs.readFileSync(path.join(root, upDest, '업로드샘플', '첫번째.txt'), 'utf8'), '첫 번째 파일 내용');
    });
    await t('같은 이름 재업로드 → 건너뛰기 정책', async () => {
      const r = await runTransfers(fsys, { direction: 'up', destDir: upDest, policy: 'skip', items: [{ path: up, name: '업로드샘플', isDir: true }] });
      const j = r.jobs[0];
      assert.strictEqual(j.skipped, 2, JSON.stringify(j));
    });
    const down = path.join(TMP, `down_${s.port}_${s.encoding}`);
    fs.mkdirSync(down);
    await t('폴더 다운로드 (재귀) + 내용 확인', async () => {
      const r = await runTransfers(fsys, { direction: 'down', destDir: down, items: [{ path: '/한글폴더', name: '한글폴더', isDir: true }] });
      assert.strictEqual(r.results[0].status, 'done', JSON.stringify(r.jobs));
      assert.strictEqual(fs.readFileSync(path.join(down, '한글폴더', '문서.txt'), 'utf8'), '안녕하세요 테스트 파일입니다.\n');
      assert.strictEqual(fs.readFileSync(path.join(down, '한글폴더', '하위 폴더', '깊은파일.log'), 'utf8'), 'deep');
    });
    await t('단일 파일 다운로드 + 새 이름 정책', async () => {
      await runTransfers(fsys, { direction: 'down', destDir: down, items: [{ path: '/보고서_2026.txt', name: '보고서_2026.txt', size: 5 }] });
      await runTransfers(fsys, { direction: 'down', destDir: down, policy: 'rename', items: [{ path: '/보고서_2026.txt', name: '보고서_2026.txt', size: 5 }] });
      assert.ok(fs.existsSync(path.join(down, '보고서_2026 (1).txt')));
    });
    await t('업로드 폴더 정리(재귀 삭제)', async () => {
      await fsys.remove(upDest, true);
      assert.ok(!fs.existsSync(path.join(root, upDest)));
    });
    fsys.close();
  }

  console.log('\n[전송 취소 후 다음 작업 계속]');
  const big = path.join(TMP, '큰파일.bin');
  fs.writeFileSync(big, Buffer.alloc(80 * 1024 * 1024, 1));
  for (const s of [servers[0], servers[3]]) {
    await t(`${s.label}: 큰 파일 전송 중 취소 → 다음 작업 정상 완료`, async () => {
      const fsys = createRemoteFS({ ...base, ...s }, ctx);
      await fsys.open();
      const done = [];
      await new Promise((resolve) => {
        // 서버에 조금이라도 쓰였을 때 취소 (진행 알림은 0.5초마다라, 빠른 컴퓨터에서는 그 전에 다 올라간다)
        const sent = setInterval(() => { try { if (!fs.statSync(path.join(S.dir(s.root), '큰파일.bin')).size) return; } catch (_) { return; } clearInterval(sent); tm.cancel(ids[0]); }, 1);
        const tm = new TransferManager((ch, p) => {
          if (ch === 'xfer:finished') { const j = tm.list().find((x) => x.status === 'error'); done.push(p.status === 'error' ? `오류: ${j && j.error}` : p.status); if (done.length === 2) resolve(); }
        });
        tm.setPolicy('overwrite');
        const ids = tm.enqueue(fsys, { sessId: 'c', direction: 'up', destDir: '/', items: [{ path: big, name: '큰파일.bin' }] });
        tm.enqueue(fsys, { sessId: 'c', direction: 'up', destDir: '/', items: [{ path: path.join(up, '첫번째.txt'), name: '첫번째.txt' }] });
      });
      assert.deepStrictEqual(done, ['cancelled', 'done']);
      const root = S.dir(s.root);
      assert.ok(fs.existsSync(path.join(root, '첫번째.txt')));
      await fsys.remove('/첫번째.txt', false);
      try { await fsys.remove('/큰파일.bin', false); } catch (_) {}
      fsys.close();
    });
    // 보내기 전에 받는 쪽을 살펴보는 동안, 접속하는 동안 취소
    for (const [when, step] of [['폴더를 읽는', 'xlist'], ['전송 연결을 여는', '_xchan']]) for (const direction of ['up', 'down']) {
      await t(`${s.label}: ${when} 동안 취소하면 ${direction === 'up' ? '올리지' : '받지'} 않고, 있던 파일도 그대로`, async () => {
        const fsys = createRemoteFS({ ...base, ...s }, ctx);
        await fsys.open();
        const root = S.dir(s.root), here = path.join(TMP, '받는곳'), name = '취소.txt'; fs.mkdirSync(here, { recursive: true });
        const from = path.join(direction === 'up' ? TMP : root, name), to = path.join(direction === 'up' ? root : here, name);
        fs.writeFileSync(from, '새 내용'); fs.writeFileSync(to, '원래 내용'); fs.writeFileSync(path.join(root, '다음.txt'), '다음');
        const done = [], real = fsys[step].bind(fsys);
        let ids, hit = 0;
        await new Promise((resolve) => {
          const tm = new TransferManager((ch, p) => {
            if (ch === 'xfer:ask') tm.answer(p.askId, { action: 'overwrite' });
            if (ch === 'xfer:finished') { const j = tm.list().find((x) => x.status === 'error'); done.push(p.status === 'error' ? `오류: ${j && j.error}` : p.status); if (done.length === 2) resolve(); }
          });
          fsys[step] = (...a) => { const r = real(...a); if (!hit++) setImmediate(() => tm.cancel(ids[0])); return r; };
          tm.setPolicy('overwrite');
          const one = (n) => (direction === 'up' ? { path: path.join(TMP, n), name: n } : { path: '/' + n, name: n, size: 6 });
          fs.writeFileSync(path.join(TMP, '다음.txt'), '다음');
          ids = tm.enqueue(fsys, { sessId: 'c2', direction, destDir: direction === 'up' ? '/' : here, items: [one(name)] });
          tm.enqueue(fsys, { sessId: 'c2', direction, destDir: direction === 'up' ? '/' : here, items: [one('다음.txt')] });
        });
        await new Promise((r) => setTimeout(r, 150)); // 취소한 뒤에 몰래 쓰지 않는지
        fsys.close();
        assert.deepStrictEqual({ hit: hit > 0 || direction + step === 'downxlist', done, to: fs.readFileSync(to, 'utf8') }, { hit: true, done: [hit ? 'cancelled' : 'done', 'done'], to: hit ? '원래 내용' : '새 내용' });
        for (const n of [name, '다음.txt']) fs.rmSync(path.join(root, n), { force: true });
      });
    }
  }

  console.log('\n[인코딩 불일치 감지]');
  await t('EUC-KR 서버를 UTF-8 로 열면 깨진 이름 표시(badName)', async () => {
    const f = createRemoteFS({ ...base, protocol: 'ssh', port: S.port(2223), encoding: 'utf8' }, ctx);
    await f.open();
    const l = await f.list('/');
    assert.ok(l.some((x) => x.badName), l.map((x) => x.name).join(','));
    // 깨진 이름이라도 목록에서 고른 항목은 정확히 조작 가능 (raw 캐시)
    const bad = l.find((x) => x.isDir && x.badName);
    const kids = await f.list(bad.path);
    assert.strictEqual(kids.length, 2);
    f.setEncoding('euc-kr');
    const l2 = await f.list('/');
    assert.ok(l2.some((x) => x.name === '한글폴더'));
    f.close();
  });

  console.log('\n[인코딩이 섞인 서버 (자동 감지: 이름마다 따로)]');
  {
    const R = S.dir('root-mixed');
    fs.rmSync(R, { recursive: true, force: true });
    fs.mkdirSync(path.join(R, '한글폴더'), { recursive: true });
    fs.mkdirSync(path.join(R, '옛자료'), { recursive: true });
    fs.writeFileSync(path.join(R, '보고서.txt'), 'utf8 이름');
    fs.writeFileSync(path.join(R, '옛자료', '옛문서.txt'), '안녕 옛날 파일');
    fs.writeFileSync(path.join(R, '옛자료', 'a.txt'), 'x');
    const mix = { ...base, protocol: 'ssh', port: S.port(2224), encoding: 'auto' };
    await t('UTF-8·EUC-KR 이름이 한 목록에 모두 제대로 보임', async () => {
      const f = createRemoteFS(mix, ctx);
      await f.open();
      const l = await f.list('/');
      const names = l.map((x) => x.name).sort().join(',');
      assert.strictEqual(names, '보고서.txt,옛자료,한글폴더');
      assert.ok(!l.some((x) => x.badName));
      assert.strictEqual(l.find((x) => x.name === '옛자료').nameEnc, 'cp949');
      assert.strictEqual(l.find((x) => x.name === '한글폴더').nameEnc, 'utf8');
      const kids = await f.list('/옛자료');
      assert.strictEqual(kids.map((x) => x.name).sort().join(','), 'a.txt,옛문서.txt');
      f.close();
    });
    await t('직접 친 EUC-KR 경로도 열림 (상위 폴더를 읽어 실제 이름을 찾음)', async () => {
      const f = createRemoteFS(mix, ctx);
      await f.open();
      const kids = await f.list('/옛자료'); // 목록을 거치지 않고 바로
      assert.ok(kids.some((x) => x.name === '옛문서.txt'));
      f.close();
    });
    await t('새 이름은 그 폴더의 인코딩으로 만듦 + 이름 바꾸기', async () => {
      const f = createRemoteFS(mix, ctx);
      await f.open();
      await f.list('/'); await f.list('/옛자료'); await f.list('/한글폴더');
      const iconv = require('iconv-lite');
      assert.strictEqual(f.toRaw('/옛자료/새폴더'), f.toRaw('/옛자료') + '/' + iconv.encode('새폴더', 'cp949').toString('latin1'));
      assert.strictEqual(f.toRaw('/한글폴더/새폴더'), f.toRaw('/한글폴더') + '/' + Buffer.from('새폴더').toString('latin1'));
      await f.mkdir('/옛자료/새폴더');
      assert.ok(fs.existsSync(path.join(R, '옛자료', '새폴더')));
      await f.rename('/옛자료/옛문서.txt', '/옛자료/옛문서2.txt');
      assert.ok(fs.existsSync(path.join(R, '옛자료', '옛문서2.txt')));
      const kids = await f.list('/옛자료');
      assert.ok(kids.some((x) => x.name === '옛문서2.txt' && !x.badName));
      await f.remove('/옛자료/새폴더', true);
      assert.ok(!fs.existsSync(path.join(R, '옛자료', '새폴더')));
      f.close();
    });
    await t('빠른 찾기(find)·내용 검색(grep)도 섞인 이름을 읽음', async () => {
      const f = createRemoteFS(mix, ctx);
      await f.open();
      const idx = await f.index('/');
      assert.ok(idx.entries.some((x) => x.p === '/옛자료/옛문서2.txt'), idx.entries.map((x) => x.p).join(','));
      const g = await f.grep('/', { pattern: '안녕' });
      assert.ok(g.results.some((x) => x.path === '/옛자료/옛문서2.txt'), JSON.stringify(g.results));
      f.close();
    });
    fs.rmSync(R, { recursive: true, force: true });
  }

  console.log('\n[SSH 터미널 / 명령 실행]');
  await t('연결이 닫히면 하던 요청도, 닫힌 뒤의 요청도 바로 끝남 (끝없이 기다리지 않음)', async () => {
    const ends = (p) => Promise.race([p.then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), 3000))]);
    for (const ms of [0, 1, 3]) for (const ask of [(f) => f.compact(['/한글폴더', '/한글폴더/하위 폴더']), (f) => f.list('/')]) {
      const f = createRemoteFS({ ...base, protocol: 'ssh', port: S.port(2222), encoding: 'utf8' }, ctx); await f.open();
      const p = ends(ask(f)); await new Promise((r) => setTimeout(r, ms)); f.close(); assert.ok(await p, `${ms}ms 뒤 닫음`);
      await assert.rejects(Promise.race([f.list('/'), new Promise((r) => setTimeout(r, 3000))]), /끊겼습니다/);
    }
  });

  for (const [port, encoding] of [[S.port(2222), 'utf8'], [S.port(2223), 'euc-kr']]) {
    await t(`터미널 한글 입출력 (${encoding})`, async () => {
      let out = '';
      const ts = new TerminalSession('t1', { ...base, protocol: 'ssh', port, encoding }, (ch, id, s) => { if (ch === 'term:data') out += s; });
      await ts.open(ctx, 80, 24);
      ts.write('한글명령\r');
      await new Promise((r) => setTimeout(r, 500));
      ts.close();
      assert.ok(out.includes('환영합니다'), out);
      assert.ok(out.includes('입력한 명령: 한글명령'), out);
      assert.ok(out.includes('가나다라마바사 ㄱㄴㄷ 뷁'), out);
    });
    await t(`exec 결과 디코딩 (${encoding})`, async () => {
      const r = await execOnce({ ...base, protocol: 'ssh', port, encoding }, ctx, 'uptime');
      assert.strictEqual(r.code, 0);
      assert.ok(r.stdout.includes('결과: 안녕하세요'), r.stdout);
      const r2 = await execOnce({ ...base, protocol: 'ssh', port, encoding }, ctx, 'fail');
      assert.strictEqual(r2.code, 3);
      assert.ok(r2.stderr.includes('오류 발생'), r2.stderr);
    });
  }
  await t('잘못된 비밀번호 → 인증 실패 메시지', async () => {
    await assert.rejects(execOnce({ ...base, password: 'wrong', port: S.port(2222) }, ctx, 'x'), /인증 실패/);
  });
  await t('호스트 키 거부 시 접속 중단, 키 변경 감지', async () => {
    const kh = new KnownHosts(path.join(TMP, 'kh2.json'));
    await assert.rejects(execOnce({ ...base, port: S.port(2222) }, { knownHosts: kh, askHostKey: async () => false }, 'x'));
    kh.set('127.0.0.1:' + S.port(2222), 'SHA256:bogus');
    let seen = null;
    await execOnce({ ...base, port: S.port(2222) }, { knownHosts: kh, askHostKey: async (i) => { seen = i; return true; } }, 'x');
    assert.strictEqual(seen.previous, 'SHA256:bogus');
  });

  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})();
