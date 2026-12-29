'use strict';
/**
 * 서버 비밀번호 변경 / 로그 실시간 보기(tail) / 서버 간 직접 전송 통합 테스트
 *   (테스트 서버 실행 후) node test/sftp-server.js · python test/ftp-server.py
 *   node test/integration4.js
 * 비밀번호 변경 시험 서버(2235~2237)는 이 테스트가 매번 새로 띄운다.
 */
require('../src/main/ssh2-patch');
const S = require('./lib/servers');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { fork } = require('child_process');
const iconv = require('iconv-lite');
const { KnownHosts, connectSSH, TerminalSession } = require('../src/main/ssh');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');
const { TailSession } = require('../src/main/tail');
const pwc = require('../src/main/pwchange');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-it4-'));
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true };
const PASS = '테스트pw';
const P = (port, protocol, encoding, pw = PASS) => ({ id: 'p' + port, host: '127.0.0.1', port, protocol, username: 'test', password: pw, encoding, candidates: [{ key: 'profile', password: pw }] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const s = Date.now(); while (Date.now() - s < ms) { if (fn()) return true; await sleep(20); } return false; };

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e && e.stack ? e.stack.split('\n').slice(0, 14).join('\n      ') : e); }
}

const ROOT_U = S.dir('root-utf8');
const ROOT_K = S.dir('root-euckr');
const FTP_K = S.dir('ftp-euckr');

/** 받는 쪽 세션 대기열에 서버 간 전송을 넣고 끝날 때까지 */
function relay(src, dst, opts, policy) {
  return new Promise((resolve) => {
    const tm = new TransferManager((ch) => { if (ch === 'xfer:finished') resolve(tm.list()[0]); });
    tm.setPolicy(policy || 'overwrite');
    tm.enqueue(dst, { sessId: 'dst', srcSessId: 'src', srcFs: src, direction: 'relay', ...opts });
  });
}

(async () => {
  const srv = fork(path.join(__dirname, 'sftp-server.js'), ['pwtest'], { silent: true });
  await new Promise((r) => { let n = 0; srv.stdout.on('data', (d) => { n += (String(d).match(/test server/g) || []).length; if (n >= 3) r(); }); });

  console.log('\n[서버 비밀번호 변경]');
  await t('프롬프트 분류', async () => {
    assert.strictEqual(pwc.classifyPrompt('Current password: '), 'current');
    assert.strictEqual(pwc.classifyPrompt('(current) UNIX password:'), 'current');
    assert.strictEqual(pwc.classifyPrompt('New password: '), 'new');
    assert.strictEqual(pwc.classifyPrompt('Retype new password: '), 'retype');
    assert.strictEqual(pwc.classifyPrompt('새 암호 다시 입력:'), 'retype');
    assert.strictEqual(pwc.classifyPrompt('현재 비밀번호:'), 'current');
    assert.strictEqual(pwc.classifyPrompt('Password: '), 'password');
    assert.strictEqual(pwc.classifyPrompt('test@srv:~$ '), null);
    assert.strictEqual(pwc.warnDays('Warning: your password will expire in 5 days'), 5);
    assert.strictEqual(pwc.warnDays('비밀번호가 3일 후 만료됩니다'), 3);
  });
  await t('따로 접속해서 passwd: 규칙 위반·현재 비밀번호 틀림은 실패, 이유를 그대로', async () => {
    const c = await connectSSH(P(2237, 'ssh', 'utf8'), ctx);
    try {
      const a = await pwc.changeOnConn(c, { current: PASS, next: 'abc' });
      assert.strictEqual(a.result, 'fail'); assert.match(a.message, /shorter than 8/);
      const b = await pwc.changeOnConn(c, { current: '틀림', next: 'Good#Pass1' });
      assert.strictEqual(b.result, 'fail'); assert.match(b.message, /manipulation error/);
      const ok = await pwc.changeOnConn(c, { current: PASS, next: 'Good#Pass1' });
      assert.strictEqual(ok.result, 'ok');
    } finally { c.end(); }
    const c2 = await connectSSH(P(2237, 'ssh', 'utf8', 'Good#Pass1'), ctx); c2.end();
  });
  await t('로그인하자마자 만료: 감지 → 터미널의 passwd 에 자동 응답 → 새 비밀번호로 접속', async () => {
    const ev = [];
    const ts = new TerminalSession('t1', P(2235, 'ssh', 'utf8'), (...a) => { if (a[0] !== 'term:data') ev.push(a); });
    await ts.open(ctx, 80, 24);
    await until(() => ev.some((e) => e[0] === 'term:pwExpired'));
    assert.ok(ev.some((e) => e[0] === 'term:pwExpired'), '만료 감지 못 함: ' + JSON.stringify(ev));
    const r = await ts.changePassword({ current: PASS, next: 'Forced#2026' });
    assert.strictEqual(r.result, 'ok', JSON.stringify(r));
    const c = await connectSSH(P(2235, 'ssh', 'utf8', 'Forced#2026'), ctx); c.end();
  });
  await t('만료 예고 (N일 후) 감지', async () => {
    const ev = [];
    const ts = new TerminalSession('t2', P(2237, 'ssh', 'utf8', 'Good#Pass1'), (...a) => { if (a[0] !== 'term:data') ev.push(a); });
    await ts.open(ctx, 80, 24);
    await until(() => ev.some((e) => e[0] === 'term:pwWarn'));
    ts.close();
    assert.deepStrictEqual(ev.find((e) => e[0] === 'term:pwWarn'), ['term:pwWarn', 't2', 5]);
  });
  await t('사용자가 직접 passwd 로 바꾸면 알림', async () => {
    const ev = [];
    const ts = new TerminalSession('t3', P(2237, 'ssh', 'utf8', 'Good#Pass1'), (...a) => { if (a[0] !== 'term:data') ev.push(a); });
    await ts.open(ctx, 80, 24);
    await sleep(300);
    for (const x of ['passwd', 'Good#Pass1', 'Manual#Pw9', 'Manual#Pw9']) { ts.write(x + '\r'); await sleep(150); }
    await sleep(300);
    ts.close();
    assert.ok(ev.some((e) => e[0] === 'term:pwChanged'), JSON.stringify(ev));
  });
  await t('인증 중(keyboard-interactive) 변경 요구 → 물어서 답하고 접속, 새 비밀번호로 기록', async () => {
    let asked = null, changed = null;
    const c = await connectSSH(P(2236, 'ssh', 'utf8'), { ...ctx, askPwChange: async (i) => { asked = i.text; return { next: 'KbdNew#77' }; }, onPwChanged: (_p, a) => { changed = a.next; } });
    c.end();
    assert.match(asked, /required to change your password/);
    assert.strictEqual(changed, 'KbdNew#77');
    assert.strictEqual(c.authCandidate.key, 'changed');
    const c2 = await connectSSH(P(2236, 'ssh', 'utf8', 'KbdNew#77'), ctx); c2.end();
  });
  await t('물어볼 사람이 없으면(예약 실행) 변경 요구는 실패로', async () => {
    srv.kill();
    const s2 = fork(path.join(__dirname, 'sftp-server.js'), ['pwtest'], { silent: true });
    await new Promise((r) => { let n = 0; s2.stdout.on('data', (d) => { n += (String(d).match(/test server/g) || []).length; if (n >= 3) r(); }); });
    try {
      await assert.rejects(connectSSH(P(2236, 'ssh', 'utf8'), ctx), /인증|실패/);
    } finally { s2.kill(); }
  });

  console.log('\n[로그 실시간 보기]');
  fs.mkdirSync(path.join(ROOT_U, 'it4'), { recursive: true });
  const logU = path.join(ROOT_U, 'it4', '앱.log');
  await t('tail -F: 마지막 N 줄 + 덧붙는 줄, 한글 이름·내용', async () => {
    fs.writeFileSync(logU, '하나\n둘\nERROR 셋\n');
    const ev = [];
    const ts = new TailSession('l1', P(S.port(2222), 'ssh', 'auto'), Buffer.from('/it4/앱.log', 'utf8').toString('latin1'), { lines: 2 }, (...a) => ev.push(a));
    await ts.start(ctx);
    await sleep(500);
    fs.appendFileSync(logU, '넷 추가\n');
    await sleep(800);
    ts.stop();
    const text = ev.filter((e) => e[0] === 'tail:data').map((e) => e[2]).join('');
    assert.strictEqual(text, '둘\nERROR 셋\n넷 추가\n');
    assert.strictEqual(ts.mode, 'tail');
  });
  await t('EUC-KR 로그: 내용 인코딩 자동 감지', async () => {
    const f = path.join(ROOT_K, 'it4.log');
    fs.writeFileSync(f, iconv.encode('첫 줄\n한글 로그\n', 'euc-kr'));
    const ev = [];
    const ts = new TailSession('l2', P(S.port(2223), 'ssh', 'auto'), '/it4.log', { lines: 5 }, (...a) => ev.push(a));
    await ts.start(ctx);
    await sleep(500);
    ts.stop();
    assert.strictEqual(ev.filter((e) => e[0] === 'tail:data').map((e) => e[2]).join(''), '첫 줄\n한글 로그\n');
    assert.ok(ev.some((e) => e[0] === 'tail:encoding' && /949|euc/i.test(e[2])), JSON.stringify(ev));
    fs.unlinkSync(f);
  });
  await t('명령 실행이 안 되는 서버: SFTP 로 1초마다 확인', async () => {
    fs.writeFileSync(logU, 'a\nb\nc\n');
    const ev = [];
    const ts = new TailSession('l3', P(S.port(2222), 'ssh', 'utf8'), Buffer.from('/it4/앱.log', 'utf8').toString('latin1'), { lines: 1 }, (...a) => ev.push(a));
    ts.startExec = () => Promise.reject(new Error('exec 금지'));
    await ts.start(ctx);
    fs.appendFileSync(logU, 'd\n');
    const got = () => ev.filter((e) => e[0] === 'tail:data').map((e) => e[2]).join('');
    await until(() => got().includes('d'));
    ts.stop();
    assert.strictEqual(ts.mode, 'poll');
    assert.strictEqual(ev.filter((e) => e[0] === 'tail:data').map((e) => e[2]).join(''), 'c\nd\n');
  });

  console.log('\n[서버 간 직접 전송]');
  // 보낼 데이터: 한글 이름 폴더 + 큰 파일 + 빈 파일
  const SRC = path.join(ROOT_U, 'it4', '보낼폴더');
  fs.rmSync(SRC, { recursive: true, force: true });
  fs.mkdirSync(path.join(SRC, '하위'), { recursive: true });
  const big = Buffer.alloc(2 * 1024 * 1024 + 77);
  for (let i = 0; i < big.length; i++) big[i] = (i * 7 + (i >> 11)) & 0xff;
  fs.writeFileSync(path.join(SRC, 'big.bin'), big);
  fs.writeFileSync(path.join(SRC, '하위', '한글.txt'), '내용 그대로\n');
  fs.writeFileSync(path.join(SRC, '빈파일'), '');
  for (const r of [ROOT_K, FTP_K]) fs.rmSync(path.join(r, 'it4dst'), { recursive: true, force: true });
  fs.mkdirSync(path.join(ROOT_K, 'it4dst'), { recursive: true });
  fs.mkdirSync(path.join(FTP_K, 'it4dst'), { recursive: true });

  const su = createRemoteFS(P(S.port(2222), 'ssh', 'utf8'), ctx); await su.open();
  const sk = createRemoteFS(P(S.port(2223), 'ssh', 'euc-kr'), ctx); await sk.open();
  let fk = null;
  try { fk = createRemoteFS(P(S.port(2122), 'ftp', 'euc-kr'), ctx); await fk.open(); } catch (e) { fk = null; console.log('  (FTP 테스트 서버 없음 → FTP 항목 건너뜀: python test/ftp-server.py)'); }
  const srcItem = { name: '보낼폴더', path: '/it4/보낼폴더', isDir: true };
  const checkTree = (root) => {
    assert.ok(big.equals(fs.readFileSync(path.join(root, 'big.bin'))), 'big.bin 내용 다름');
    assert.strictEqual(fs.statSync(path.join(root, '빈파일')).size, 0);
  };

  await t('SFTP(UTF-8) → SFTP(EUC-KR): 폴더째, 이름은 받는 서버 인코딩으로, 내용은 바이트 그대로', async () => {
    const j = await relay(su, sk, { items: [srcItem], destDir: '/it4dst' });
    assert.strictEqual(j.status, 'done', j.error);
    assert.strictEqual(j.files, 3);
    assert.strictEqual(j.doneBytes, j.totalBytes);
    const dirName = iconv.encode('보낼폴더', 'euc-kr').toString('latin1');
    const root = path.join(ROOT_K, 'it4dst', '보낼폴더');
    checkTree(root);
    assert.strictEqual(fs.readFileSync(path.join(root, '하위', '한글.txt'), 'utf8'), '내용 그대로\n');
    void dirName;
    const names = (await sk.list('/it4dst/보낼폴더/하위')).map((e) => e.name);
    assert.deepStrictEqual(names, ['한글.txt']);
  });
  await t('이어 보내기: 받는 쪽에 반쯤 있는 파일은 그 뒤부터', async () => {
    const dst = path.join(ROOT_K, 'it4dst', 'big.bin');
    fs.writeFileSync(dst, big.subarray(0, 1000000));
    const j = await relay(su, sk, { items: [{ name: 'big.bin', path: '/it4/보낼폴더/big.bin', size: big.length }], destDir: '/it4dst' }, 'resume');
    assert.strictEqual(j.status, 'done', j.error);
    assert.strictEqual(j.resumed, 1);
    assert.ok(big.equals(fs.readFileSync(dst)));
  });
  await t('이어 보내기: 이름만 같은 다른 파일이면 이어 붙이지 않음', async () => {
    const dst = path.join(ROOT_K, 'it4dst', 'big.bin');
    fs.writeFileSync(dst, 'other file');
    const tm = await new Promise((resolve) => {
      const m = new TransferManager((ch, p) => { if (ch === 'xfer:ask') { m.asked = p; setImmediate(() => m.answer(p.askId, { action: 'overwrite' })); } if (ch === 'xfer:finished') resolve(m); });
      m.setPolicy('resume');
      m.enqueue(sk, { sessId: 's', direction: 'relay', srcFs: su, srcSessId: 'u', items: [{ name: 'big.bin', path: '/it4/보낼폴더/big.bin', size: big.length }], destDir: '/it4dst' });
    });
    assert.strictEqual(tm.asked.canResume, false);
    assert.ok(big.equals(fs.readFileSync(dst)));
  });
  await t('같은 이름이 있으면 건너뛰기 정책', async () => {
    const j = await relay(su, sk, { items: [{ name: 'big.bin', path: '/it4/보낼폴더/big.bin', size: big.length }], destDir: '/it4dst' }, 'skip');
    assert.strictEqual(j.status, 'skipped');
  });
  await t('보내는 파일이 없으면 오류로 끝남 (받는 쪽 연결은 계속 쓸 수 있음)', async () => {
    const j = await relay(su, sk, { items: [{ name: '없음.bin', path: '/it4/없음.bin', size: 10 }], destDir: '/it4dst' });
    assert.strictEqual(j.status, 'error');
    assert.ok((await sk.list('/it4dst')).length > 0);
    await su.xlist('/it4'); // 보내는 쪽 연결도 그대로
  });
  await t('취소: 진행 중인 전송을 멈춤', async () => {
    const tm = new TransferManager(() => {}), size = 80 * 1024 * 1024; // 취소하기 전에 끝나 버리지 않을 크기
    fs.writeFileSync(path.join(ROOT_U, 'it4', 'c.bin'), Buffer.alloc(size, 7));
    tm.setPolicy('overwrite');
    const [id] = tm.enqueue(sk, { sessId: 'dst', srcSessId: 'src', srcFs: su, direction: 'relay', items: [{ name: 'c.bin', path: '/it4/c.bin', size }], destDir: '/it4dst' });
    for (let i = 0; i < 1000 && !(tm.list()[0].doneBytes > 0); i++) await sleep(5);
    assert.ok(tm.list()[0].doneBytes > 0 && tm.list()[0].doneBytes < size, '보내는 도중이어야 함');
    tm.cancel(id);
    for (let i = 0; i < 50 && ['queued', 'running'].includes(tm.list()[0].status); i++) await sleep(50);
    assert.strictEqual(tm.list()[0].status, 'cancelled');
    await sk.xlist('/it4dst'); // 취소 뒤에도 받는 쪽 전송 채널을 다시 열 수 있음
    await su.xlist('/it4'); // 보내는 쪽 연결도 그대로
    fs.unlinkSync(path.join(ROOT_U, 'it4', 'c.bin'));
  });
  if (fk) {
    await t('SFTP → FTP(EUC-KR)', async () => {
      const j = await relay(su, fk, { items: [srcItem], destDir: '/it4dst' });
      assert.strictEqual(j.status, 'done', j.error);
      checkTree(path.join(FTP_K, 'it4dst', '보낼폴더'));
      assert.deepStrictEqual((await fk.list('/it4dst/보낼폴더/하위')).map((e) => e.name), ['한글.txt']);
    });
    await t('FTP → SFTP', async () => {
      fs.rmSync(path.join(ROOT_U, 'it4', 'back'), { recursive: true, force: true });
      fs.mkdirSync(path.join(ROOT_U, 'it4', 'back'), { recursive: true });
      const j = await relay(fk, su, { items: [{ name: '보낼폴더', path: '/it4dst/보낼폴더', isDir: true }], destDir: '/it4/back' });
      assert.strictEqual(j.status, 'done', j.error);
      checkTree(path.join(ROOT_U, 'it4', 'back', '보낼폴더'));
    });
    await t('FTP 이어 보내기 (APPE)', async () => {
      const dst = path.join(FTP_K, 'it4dst', 'big.bin');
      fs.writeFileSync(dst, big.subarray(0, 700000));
      const j = await relay(su, fk, { items: [{ name: 'big.bin', path: '/it4/보낼폴더/big.bin', size: big.length }], destDir: '/it4dst' }, 'resume');
      assert.strictEqual(j.status, 'done', j.error);
      assert.ok(big.equals(fs.readFileSync(dst)));
    });
  }

  await t('보내는 도중에 연결이 끊기면 멈춰 있지 않고 바로 오류 (큰 파일 하나, 작은 파일 여럿)', async () => {
    const dir = path.join(TMP, '많음'); fs.mkdirSync(dir);
    for (let i = 0; i < 400; i++) fs.writeFileSync(path.join(dir, i + '.txt'), 'x'.repeat(3000));
    fs.writeFileSync(path.join(TMP, '큰.bin'), Buffer.alloc(40 << 20));
    for (const it of [{ name: '많음', path: dir, isDir: true }, { name: '큰.bin', path: path.join(TMP, '큰.bin'), isDir: false, size: 40 << 20 }]) {
      const f = createRemoteFS(P(S.port(2222), 'ssh', 'utf8'), ctx); await f.open();
      const tm = new TransferManager(() => {}); tm.setPolicy('overwrite');
      tm.enqueue(f, { sessId: 's', direction: 'up', items: [it], destDir: '/it4' });
      assert(await until(() => tm.list()[0].doneBytes > 100000)); assert.equal(tm.list()[0].status, 'running');
      f.conn._sock.destroy();
      assert(await until(() => tm.list()[0].status !== 'running', 3000), it.name + ': 아직 전송 중'); assert.equal(tm.list()[0].status, 'error'); assert.match(tm.list()[0].error, /끊겼|connected/);
    }
  });

  su.close(); sk.close(); if (fk) fk.close();
  try { srv.kill(); } catch (_) {}
  fs.rmSync(path.join(ROOT_U, 'it4'), { recursive: true, force: true });
  for (const r of [ROOT_K, FTP_K]) fs.rmSync(path.join(r, 'it4dst'), { recursive: true, force: true });
  console.log(`\n${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
