'use strict';
/**
 * 한 서버 안에서 복사·옮기기 시험. 복사 명령은 진짜 sh 와 cp 로 돌린다 (윈도우는 Git 의 sh).
 *   node test/servercopy-test.js
 * SSH 시험 서버(2551~2554)는 스스로 띄운다. FTP 는 test/ftp-server.py 가 떠 있을 때만 시험한다 (npm test 는 띄워 준다).
 */
require('../src/main/ssh2-patch');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const assert = require('assert');
const { startServer } = require('./sftp-server');
const S = require('./lib/servers');
const { KnownHosts } = require('../src/main/ssh');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-scopy-'));
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true };
const PASS = '테스트pw';
const P = (port, protocol = 'ssh', encoding = 'auto') => ({ id: 'p' + port, host: '127.0.0.1', port, protocol, username: 'test', password: PASS, encoding, candidates: [{ key: 'profile', password: PASS }] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(30)) if (f()) return true; return false; };

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e && e.stack ? e.stack.split('\n').slice(0, 14).join('\n      ') : e); }
}

/** 복사 하나를 끝까지. during(tm, job): 도는 동안 할 일 */
function copy(f, src, destDir, extra = {}, during, opts) {
  return new Promise((resolve) => {
    const seen = [];
    const tm = new TransferManager((ch, j) => { if (ch === 'xfer:update') seen.push(j); if (ch === 'xfer:finished') resolve({ ...tm.list()[0], seen, tm }); }, opts);
    const name = path.posix.basename(src);
    tm.enqueue(f, { sessId: 's', direction: 'scopy', destDir, items: [{ path: src, name, isDir: false, size: 0, ...extra }] });
    if (during) during(tm, tm.list()[0].id);
  });
}
const left = (dir) => fs.readdirSync(dir).filter((n) => /rm-copy-/.test(n));

(async () => {
  const dirs = {}, W = {};
  const up = async (name, port, opts, enc = 'utf8') => {
    const root = dirs[name] = path.join(TMP, name);
    const put = (p, c) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), c); };
    put('app/설정 파일.yml', '원본\n'); put("app/it's.txt", 'q'); put('app/$HOME `x`.txt', 'd');
    put('app/logs/a.log', 'a'.repeat(5000)); put('app/logs/깊은/b.log', 'b'); put('app/logs/빈 폴더/.keep', '');
    put('backup/있던것.txt', '예전');
    W[name] = { ok: 0, bad: 0, clients: new Set() };
    startServer(port, enc, root, { ...opts, watch: W[name] });
    const f = createRemoteFS(P(port), ctx);
    await f.open();
    return f;
  };
  const F = await up('sh', 2551, {});
  const N = await up('nosh', 2552, { noExec: true });
  const O = await up('other', 2553, { noExec: 'other' });
  const K = await up('euckr', 2554, {}, 'euc-kr');
  fs.mkdirSync(dirs.other + '-other/backup', { recursive: true });
  const at = (k, p) => path.join(dirs[k], p);
  const read = (k, p) => fs.readFileSync(at(k, p), 'utf8');

  console.log('\n[서버가 직접 복사]');
  await t('파일: 내용 같음, 원본 그대로, PC 를 거치지 않음', async () => {
    const j = await copy(F, '/app/설정 파일.yml', '/backup');
    assert.strictEqual(j.status, 'done', j.error);
    assert.strictEqual(j.viaPc, false);
    assert.strictEqual(read('sh', 'backup/설정 파일.yml'), '원본\n');
    assert.ok(fs.existsSync(at('sh', 'app/설정 파일.yml')));
    assert.deepStrictEqual(left(at('sh', 'backup')), []);
  });
  await t('따옴표·$·` 가 든 이름', async () => {
    for (const n of ["it's.txt", '$HOME `x`.txt']) { const j = await copy(F, '/app/' + n, '/backup'); assert.strictEqual(j.status, 'done', j.error); assert.ok(fs.existsSync(at('sh', 'backup/' + n))); }
  });
  await t('폴더: 하위 폴더까지', async () => {
    const j = await copy(F, '/app/logs', '/backup', { isDir: true });
    assert.strictEqual(j.status, 'done', j.error);
    assert.strictEqual(read('sh', 'backup/logs/깊은/b.log'), 'b');
    assert.ok(fs.existsSync(at('sh', 'backup/logs/빈 폴더/.keep')));
    assert.deepStrictEqual(left(at('sh', 'backup')), []);
  });
  await t('같은 폴더에 다른 이름으로 (사본)', async () => {
    const j = await copy(F, '/app/설정 파일.yml', '/app', { as: '설정 파일 (1).yml' });
    assert.strictEqual(j.status, 'done', j.error); assert.strictEqual(j.savedAs, '설정 파일 (1).yml');
    assert.strictEqual(read('sh', 'app/설정 파일 (1).yml'), '원본\n');
  });
  await t('같은 이름이 있으면 over 일 때만 덮어씀', async () => {
    fs.writeFileSync(at('sh', 'app/있던것.txt'), '새것');
    const a = await copy(F, '/app/있던것.txt', '/backup');
    assert.strictEqual(a.status, 'error'); assert.strictEqual(read('sh', 'backup/있던것.txt'), '예전');
    const b = await copy(F, '/app/있던것.txt', '/backup', { over: true });
    assert.strictEqual(b.status, 'done', b.error); assert.strictEqual(read('sh', 'backup/있던것.txt'), '새것');
    assert.deepStrictEqual(left(at('sh', 'backup')), []);
  });
  await t('폴더를 자기 자신 안으로는 못 함', async () => {
    const j = await copy(F, '/app/logs', '/app/logs/깊은', { isDir: true });
    assert.strictEqual(j.status, 'error'); assert.match(j.error, /자기 자신/);
  });
  await t('원본이 없으면 이유를 알리고 아무것도 남기지 않음', async () => {
    const j = await copy(F, '/app/없는 파일.txt', '/backup');
    assert.strictEqual(j.status, 'error'); assert.match(j.error, /없는 파일\.txt/);
    assert.deepStrictEqual(left(at('sh', 'backup')), []);
  });
  await t('EUC-KR 서버의 한글 이름', async () => {
    await K.list('/app');
    const j = await copy(K, '/app/설정 파일.yml', '/backup');
    assert.strictEqual(j.status, 'done', j.error); assert.strictEqual(j.viaPc, false); assert.strictEqual(read('euckr', 'backup/설정 파일.yml'), '원본\n');
  });
  fs.writeFileSync(at('sh', 'app/큰것.bin'), Buffer.alloc(700 * 1024 * 1024));
  await t('취소: 서버의 cp 가 멈추고 만들던 것이 지워짐', async () => {
    const j = await copy(F, '/app/큰것.bin', '/backup', { size: 700 * 1024 * 1024 }, async (tm, id) => { await until(() => left(at('sh', 'backup')).some((n) => !n.endsWith('.d'))); tm.cancel(id); });
    assert.strictEqual(j.status, 'cancelled');
    assert.ok(!fs.existsSync(at('sh', 'backup/큰것.bin')));
    assert.ok(await until(() => !left(at('sh', 'backup')).length), String(left(at('sh', 'backup'))));
  });
  await t('취소한 뒤에도 같은 연결로 계속 쓸 수 있음', async () => {
    const j = await copy(F, '/app/설정 파일.yml', '/backup', { as: '다시.yml' }); assert.strictEqual(j.status, 'done', j.error);
  });
  await t('연결이 끊겨도 서버에 만들던 것이 남지 않음', async () => {
    const j = await copy(F, '/app/큰것.bin', '/backup', { size: 700 * 1024 * 1024 }, async () => { await until(() => left(at('sh', 'backup')).some((n) => !n.endsWith('.d'))); for (const c of W.sh.clients) c.end(); });
    assert.strictEqual(j.status, 'error'); assert.match(j.error, /연결이 끊/);
    assert.ok(await until(() => !left(at('sh', 'backup')).length), String(left(at('sh', 'backup'))));
  });
  fs.rmSync(at('sh', 'app/큰것.bin'));

  console.log('\n[내 PC 를 거쳐 복사]');
  await t('명령을 실행할 수 없는 계정', async () => {
    assert.strictEqual(await N.canCopy(), false);
    const j = await copy(N, '/app/logs', '/backup', { isDir: true });
    assert.strictEqual(j.status, 'done', j.error); assert.strictEqual(j.viaPc, true); assert.strictEqual(j.filesDone, 3);
    assert.strictEqual(read('nosh', 'backup/logs/a.log').length, 5000); assert.strictEqual(read('nosh', 'backup/logs/깊은/b.log'), 'b');
    assert.deepStrictEqual(left(at('nosh', 'backup')), []);
  });
  await t('셸과 SFTP 가 다른 폴더를 보면 서버 명령으로 복사하지 않음', async () => {
    const j = await copy(O, '/app/설정 파일.yml', '/backup');
    assert.strictEqual(j.status, 'done', j.error); assert.strictEqual(j.viaPc, true);
    assert.strictEqual(read('other', 'backup/설정 파일.yml'), '원본\n');
    assert.deepStrictEqual(fs.readdirSync(dirs.other + '-other/backup'), []); assert.deepStrictEqual(left(at('other', 'backup')), []);
  });
  await t('덮어쓰는 복사: 예전 내용을 먼저 보관하고, 보관하지 못하면 덮어쓰지 않음', async () => {
    for (const [f, k] of [[K, 'euckr'], [N, 'nosh']]) {
      fs.writeFileSync(at(k, 'backup/설정 파일.yml'), '덮어쓰기 전\n'); const kept = [];
      const bak = (fn) => ({ backups: { capture: fn, settings: () => ({ enabled: true }) } });
      const a = await copy(f, '/app/설정 파일.yml', '/backup', { over: true, size: 7 }, null, bak(async () => { throw new Error('자리가 없음'); }));
      assert.strictEqual(a.status, 'error'); assert.match(a.error, /보관하지 못해 덮어쓰지 않았습니다/); assert.strictEqual(read(k, 'backup/설정 파일.yml'), '덮어쓰기 전\n'); assert.deepStrictEqual(left(at(k, 'backup')), []);
      const b = await copy(f, '/app/설정 파일.yml', '/backup', { over: true, size: 7 }, null, bak(async (_f, p, o) => { kept.push([p, o.reason, read(k, 'backup/설정 파일.yml')]); return {}; }));
      assert.strictEqual(b.status, 'done', b.error); assert.deepStrictEqual(kept, [['/backup/설정 파일.yml', 'copy', '덮어쓰기 전\n']]); assert.strictEqual(read(k, 'backup/설정 파일.yml'), '원본\n');
    }
  });
  await t('취소하면 만들던 것이 지워짐', async () => {
    fs.writeFileSync(at('nosh', 'app/큰것.bin'), Buffer.alloc(60 * 1024 * 1024));
    const j = await copy(N, '/app/큰것.bin', '/backup', { size: 60 * 1024 * 1024 }, async (tm, id) => { await until(() => (tm.list()[0].doneBytes || 0) > 1e6); tm.cancel(id); });
    assert.strictEqual(j.status, 'cancelled'); assert.deepStrictEqual(left(at('nosh', 'backup')), []); assert.ok(!fs.existsSync(at('nosh', 'backup/큰것.bin')));
  });
  for (const [port, dir] of [[S.port(2121), 'ftp-utf8'], [S.port(2122), 'ftp-euckr']]) {
    const on = await new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
    if (!on) { console.log(`  - FTP ${port} 가 떠 있지 않아 건너뜀`); continue; }
    await t(`FTP (${dir}): 폴더와 파일, 취소`, async () => {
      const root = S.dir(dir), f = createRemoteFS(P(port, 'ftp'), ctx);
      try {
        await f.open(); await f.list('/'); await f.mkdir('/복사시험');
        const a = await copy(f, '/한글폴더', '/복사시험', { isDir: true });
        assert.strictEqual(a.status, 'done', a.error); assert.strictEqual(a.viaPc, true);
        assert.ok(fs.readFileSync(path.join(root, '복사시험/한글폴더/문서.txt')).equals(fs.readFileSync(path.join(root, '한글폴더/문서.txt'))));
        fs.writeFileSync(path.join(root, '복사시험/큰것.bin'), Buffer.alloc(80 * 1024 * 1024));
        const b = await copy(f, '/복사시험/큰것.bin', '/복사시험/한글폴더', { size: 80 * 1024 * 1024 }, async (tm, id) => { await until(() => tm.list()[0].doneBytes > 1e6); tm.cancel(id); });
        assert.strictEqual(b.status, 'cancelled'); assert.deepStrictEqual(left(path.join(root, '복사시험/한글폴더')), []);
      } finally { f.close(); fs.rmSync(path.join(root, '복사시험'), { recursive: true, force: true }); }
    });
  }

  console.log('\n[옮기기]');
  await t('깨진 이름도 서버의 바이트 그대로 옮김', async () => {
    const f = Object.assign(Object.create(Object.getPrototypeOf(N)), { encAuto: true, encoding: 'utf8', rawCache: new Map([['/', '/']]), dirEnc: new Map() });
    const raw = '/app/\xff\xfe\x81.txt', shown = '/app/' + f.fromRaw(raw.slice(5));
    f.remember(shown, raw);
    f.keepRawName(shown, '/backup/' + path.posix.basename(shown));
    assert.strictEqual(f.toRaw('/backup/' + path.posix.basename(shown)), '/backup/\xff\xfe\x81.txt');
  });

  for (const f of [F, N, O, K]) f.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${pass}개 통과, ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
