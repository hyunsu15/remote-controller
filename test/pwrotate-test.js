'use strict';
/** 비밀번호가 만료되면 목록의 다른 것으로 (main/pwrotate.js): 진짜 SSH 서버 흉내에 접속해서 */
require('../src/main/ssh2-patch');
const assert = require('assert'), os = require('os'), path = require('path'), fs = require('fs');
const { startServer } = require('./sftp-server');
const { PwRotate } = require('../src/main/pwrotate');
const { KnownHosts, connectSSH, TerminalSession } = require('../src/main/ssh');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-rot-')), ctx = { knownHosts: new KnownHosts(path.join(TMP, 'k.json')), askHostKey: async () => true, askPwChange: null };
let n = 0, bad = 0, port = 2700;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
const until = async (f, ms = 8000) => { const s = Date.now(); while (!f()) { if (Date.now() - s > ms) throw new Error('기다리다 끝남: ' + f); await new Promise((r) => setTimeout(r, 20)); } };

/** 서버 하나와, 그 서버의 비밀번호 목록 */
function make(opts, list, cur = list[0]) {
  const w = { log: [], pending: null, W: { ok: 0, bad: 0, clients: new Set() } }, p = ++port, tries = [];
  startServer(p, 'utf8', path.join(TMP, 'r'), { pass: cur, watch: w.W, ...opts });
  w.p = () => ({ id: 'x', protocol: 'ssh', host: '127.0.0.1', port: p, username: 'test', encoding: 'utf8', candidates: (w.pending ? [w.pending, cur] : [cur]).map((password) => ({ key: 'k', password })) });
  w.store = {
    otherPws: (_id, c) => { const i = list.indexOf(c); return [...list.slice(i + 1), ...list.slice(0, i + 1)].filter((x) => x !== c).map((x) => ({ id: 'id-' + x, label: '이름-' + x, password: x })); },
    getFull: () => w.p(),
    beginPwChange: (_id, x) => { w.pending = x; w.log.push('저장 ' + x); },
    finishPwChange: (_id, ok) => { if (ok) cur = w.pending; w.pending = null; w.log.push(ok ? '확정' : '버림'); },
  };
  w.rot = new PwRotate({ store: w.store, connect: (x) => { tries.push(x.candidates.map((c) => c.password).join()); return connectSSH(x, ctx); } });
  w.tries = tries; w.cur = () => cur;
  w.shell = async () => { const ev = [], s = new TerminalSession('t', w.p(), (...a) => ev.push(a[0])); await s.open(ctx, 80, 24); await until(() => ev.includes('term:pwExpired')); return s; };
  w.login = () => connectSSH(w.p(), { ...ctx, askPwChange: (i) => w.rot.atLogin(i, async (auto) => { w.log.push('다음 ' + (auto && auto.label)); return auto ? { auto: true } : null; }), onPwChanged: () => { w.store.finishPwChange('x', true); w.rot.loginChanged('x'); }, onPwChangeFailed: () => w.rot.loginFailed('x') });
  w.works = async (pw) => { const c = await connectSSH({ ...w.p(), candidates: [{ key: 'k', password: pw }] }, ctx); c.end(); return true; };
  return w;
}
const [A, B, C, D] = ['Aaaa#1111', 'Bbbb#2222', 'Cccc#3333', 'Dddd#4444'];

(async () => {
  await t('셸이 띄운 passwd 에 다음 비밀번호로 답하고, 보내기 전에 먼저 저장한다', async () => {
    const w = make({ expire: 'shell' }, [A, B, C]), s = await w.shell(), r = await w.rot.inShell(s);
    assert.deepEqual([r.result, r.label, r.tried, w.log], ['ok', '이름-' + B, [], ['저장 ' + B, '확정']]); assert.equal(s.password, B); assert(await w.works(B)); assert.equal(w.W.bad, 0);
  });
  await t('목록 마지막 다음은 처음 것', async () => { const w = make({ expire: 'shell' }, [A, B, C], C), r = await w.rot.inShell(await w.shell()); assert.equal(r.label, '이름-' + A); assert(await w.works(A)); });
  await t('최근에 쓴 것이라 거절하면 그 자리에서 다음 것', async () => {
    const w = make({ expire: 'shell', used: [B] }, [A, B, C]), r = await w.rot.inShell(await w.shell());
    assert.deepEqual([r.result, r.label, r.tried.map((x) => x.label), w.log], ['ok', '이름-' + C, ['이름-' + B], ['저장 ' + B, '버림', '저장 ' + C, '확정']]); assert.match(r.tried[0].why, /already used/); assert(await w.works(C)); assert.equal(w.tries.length, 0);
  });
  await t('거절하고 바로 끊는 서버는 다시 접속해서 다음 것 (지금 비밀번호로만 접속)', async () => {
    const w = make({ expire: 'shell', used: [B, C], oneTry: true }, [A, B, C, D]), r = await w.rot.inShell(await w.shell());
    assert.deepEqual([r.result, r.label, r.tried.length, w.tries], ['ok', '이름-' + D, 2, [A, A]]); assert(await w.works(D)); assert.equal(w.W.bad, 0);
  });
  await t('모두 거절하면 실패, 예전 비밀번호 그대로, 같은 것을 또 써 보지 않는다', async () => {
    const w = make({ expire: 'shell', used: [B, C] }, [A, B, C]), r = await w.rot.inShell(await w.shell());
    assert.deepEqual([r.result, r.tried.map((x) => x.label), w.pending, w.cur()], ['fail', ['이름-' + B, '이름-' + C], null, A]); assert(await w.works(A));
    assert.deepEqual(w.rot.rest('x', A), []); assert.equal((await w.rot.inShell(await w.shell())).result, 'none');
  });
  await t('지금 비밀번호가 틀리면 목록을 다 써 보지 않고 멈춘다', async () => {
    const w = make({ expire: 'shell' }, [A, B, C]), s = await w.shell(); s.password = 'Wrong#999'; const r = await w.rot.inShell(s);
    assert.deepEqual([r.result, r.stage, w.log.length, w.tries.length, w.pending], ['fail', undefined, 2, 0, null]);
  });
  await t('같은 서버의 탭 둘: 한 번만 바꾼다', async () => {
    const w = make({ expire: 'shell' }, [A, B, C]), [s, s2] = [await w.shell(), await w.shell()]; s2.openedAt = Date.now() + 60000; /* PC 시계가 뒤로 맞춰진 것처럼 */ const r = await Promise.all([w.rot.inShell(s), w.rot.inShell(s2)]);
    assert.deepEqual(r.map((x) => x.result), ['ok', 'already']); assert(await w.works(B));
  });
  await t('로그인하는 도중에 물어도 다음 것으로, 거절하면 그다음 것', async () => {
    const w = make({ expire: 'kbd', used: [B] }, [A, B, C]), c = await w.login(); c.end();
    assert.equal(w.cur(), C); assert.deepEqual(w.log, ['다음 이름-' + B, '저장 ' + B, '버림', '다음 이름-' + C, '저장 ' + C, '확정']); assert(await w.works(C));
  });
  await t('로그인 도중 거절하고 끊으면, 다시 접속할 때 그다음 것', async () => {
    const w = make({ expire: 'kbd', used: [B], oneTry: true }, [A, B, C]); await assert.rejects(w.login()); w.log.length = 0;
    const c = await w.login(); c.end(); assert.equal(w.log[0], '다음 이름-' + C); assert.equal(w.cur(), C);
  });
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n통과 ${n}, 실패 ${bad}`); process.exit(bad ? 1 : 0);
})();
