'use strict';
/* 키 파일로 로그인: 못 쓰는 키는 접속하기 전에 이유를 알린다 (main/keyfile.js, ssh.js) */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { utils } = require('ssh2');
const { inspectKey } = require('../src/main/keyfile');
const { connectSSH } = require('../src/main/ssh');
const { withHint } = require('../src/main/errors');
const { startServer } = require('./sftp-server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-key-')), PW = '테스트pw';
const put = (n, t) => { const f = path.join(dir, n); fs.writeFileSync(f, t); return f; };
/** ssh2 는 256번에 한 번꼴로 읽을 수 없는 키를 만든다 → 읽힐 때까지 */
const newKey = (o) => { for (;;) { const k = utils.generateKeyPairSync('ed25519', o); if (!(utils.parseKey(k.public) instanceof Error)) return k; } };
const plain = newKey(), locked = newKey({ passphrase: 'abc', cipher: 'aes256-cbc' }), other = newKey();
const F = { ok: put('id', plain.private), pub: put('id.pub', plain.public), locked: put('locked', locked.private), other: put('other', other.private), junk: put('a.txt', '안녕'),
  ppk: put('k.ppk', 'PuTTY-User-Key-File-3: ssh-ed25519\r\nEncryption: none\r\nComment: x\r\nPublic-Lines: 1\r\nAAAA\r\n'), none: path.join(dir, '없음') };
const ctx = { knownHosts: { get: () => null, set() {} }, askHostKey: async () => true };
const go = async (port, o) => { const c = await connectSSH({ protocol: 'ssh', host: '127.0.0.1', port, username: 'test', ...o }, ctx); c.end(); return true; };
const fails = async (re, port, o) => { await assert.rejects(go(port, o), (e) => { assert.match(withHint(e.message), re); return true; }); };

(async () => {
  let n = 0, bad = 0;
  const T = async (name, fn) => { try { await fn(); n++; console.log('PASS ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n' + e.stack); } };
  startServer(2681, 'utf8', dir, { key: plain.public }); startServer(2682, 'utf8', dir, { key: locked.public });
  await new Promise((r) => setTimeout(r, 200));
  await T('고른 파일마다 알맞은 안내', () => {
    const s = (f, p) => inspectKey(f, p).state;
    assert.deepStrictEqual([s(F.ok), s(F.pub), s(F.locked), s(F.locked, 'x'), s(F.locked, 'abc'), s(F.junk), s(F.ppk), s(F.none)], ['ok', 'public', 'locked', 'badpass', 'ok', 'bad', 'ppk', 'missing']);
    assert.match(inspectKey(F.ppk).message, /PuTTYgen.*Export OpenSSH key/); assert.match(inspectKey(F.pub).message, /\.pub 이 없는 파일/);
  });
  await T('키로 로그인, 암호 걸린 키', async () => { await go(2681, { keyPath: F.ok }); await go(2682, { keyPath: F.locked, passphrase: 'abc' }); });
  await T('못 쓰는 키면 서버 탓으로 말하지 않음', async () => {
    await fails(/^로그인 실패: PuTTY 형식[^]*Export OpenSSH key/, 2681, { keyPath: F.ppk }); await fails(/^로그인 실패: 암호가 걸린 키/, 2682, { keyPath: F.locked }); await fails(/^로그인 실패: 키 암호가 맞지/, 2682, { keyPath: F.locked, passphrase: 'x' }); await fails(/^로그인 실패: 키 파일이 없습니다/, 2681, { keyPath: F.none });
  });
  await T('서버가 모르는 키면 사용자 이름과 등록 여부를 안내', () => fails(/이 키를 받아 주지 않았습니다[^]*사용자 이름/, 2681, { keyPath: F.other }));
  await T('비밀번호도 있으면 비밀번호로 이어서, 둘 다 안 되면 키 이유도', async () => { await go(2681, { keyPath: F.ppk, password: PW }); await go(2681, { keyPath: F.other, password: PW }); await fails(/^인증 실패[^]*키 파일도 쓰지 못했습니다: PuTTY/, 2681, { keyPath: F.ppk, password: '틀림' }); });
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n통과 ${n}, 실패 ${bad}`); process.exit(bad ? 1 : 0);
})();
