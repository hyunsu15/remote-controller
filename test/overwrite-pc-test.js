'use strict';
/** 내 PC 파일을 덮어쓸 때: 있던 것은 휴지통으로, 끊기거나 취소해도 그대로, 휴지통이 없는 곳은 바로 (main/transfer.js swapLocal · placeLocal) */
require('../src/main/ssh2-patch');
const assert = require('assert'), os = require('os'), path = require('path'), fs = require('fs'), crypto = require('crypto');
const { startServer } = require('./sftp-server'), { createRemoteFS } = require('../src/main/remotefs'), { KnownHosts } = require('../src/main/ssh');
const { TransferManager } = require('../src/main/transfer'), { Leftovers, PC } = require('../src/main/leftovers'), localfs = require('../src/main/localfs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-overpc-')), root = path.join(TMP, 's'), PORT = 2791, MB = 1024 * 1024;
let n = 0, bad = 0, seq = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
fs.mkdirSync(root); startServer(PORT, 'utf8', root, {});
const open = async () => { const f = createRemoteFS({ name: '시험', host: '127.0.0.1', port: PORT, username: 'test', encoding: 'auto', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(TMP, 'k.json')), askHostKey: async () => true }); await f.open(); return f; };
const big = crypto.randomBytes(9 * MB), old = Buffer.from('내가 고친 것'), file = path.join(TMP, 'left.json');
fs.writeFileSync(path.join(root, 'big.bin'), big); fs.writeFileSync(path.join(root, 'a.txt'), '서버 것'); fs.writeFileSync(path.join(root, 'kr.txt'), '가나다\r\n');
const temps = (d) => fs.readdirSync(d).filter((x) => x.startsWith('.rm-')), get = (...p) => fs.readFileSync(path.join(...p));
/** 휴지통은 시험용 폴더로 */
function setup(bin = {}) {
  const dir = path.join(TMP, 'd' + ++seq), can = path.join(TMP, 'bin' + seq), asks = [], ends = []; fs.mkdirSync(dir); fs.mkdirSync(can);
  const L = new Leftovers(file), tm = new TransferManager((ch, x) => { if (ch === 'xfer:ask') { asks.push(x); setImmediate(() => tm.answer(x.askId, { action: 'overwrite', applyAll: true })); } if (ch === 'xfer:finished') ends.shift()?.(); }, { leftovers: L, bin: { move: async (p) => fs.renameSync(p, path.join(can, path.basename(p))), has: async () => true, ...bin } });
  const wait = (go) => new Promise((ok) => { ends.push(ok); go(); }).then(() => tm.list()[tm.list().length - 1]);
  const down = (f, name, o = {}) => { const s = fs.statSync(path.join(root, name)); return wait(() => tm.enqueue(f, { sessId: 's', direction: 'down', destDir: dir, items: [{ path: '/' + name, name, size: s.size, mtime: +s.mtime, isDir: s.isDirectory() }], ...o })); };
  return { dir, can, asks, L, tm, down, again: (f, id, o) => wait(() => tm.retry(id, f, 's', null, o)), copy: (items, move) => wait(() => tm.enqueueLocal({ items, destDir: dir, move })), binned: () => fs.readdirSync(can).sort() };
}
const cutAt = (f, bytes, act) => { const d = f.download.bind(f); let done = false; f.download = (r, l, p, m, o, s) => d(r, l, (x) => { p(x); if (!done && x > bytes) { done = true; act(); } }, m, o, s); };

(async () => {
  await t('내려받아 덮어쓰면 있던 것은 휴지통에', async () => {
    const s = setup(), f = await open(); fs.writeFileSync(path.join(s.dir, 'a.txt'), old); const j = await s.down(f, 'a.txt');
    assert.equal(j.status, 'done', j.error); assert.equal(j.binned, 1); assert.equal(get(s.dir, 'a.txt') + '', '서버 것'); assert(get(s.can, 'a.txt').equals(old)); assert.deepEqual(temps(s.dir), []); assert.equal(Math.round(fs.statSync(path.join(s.dir, 'a.txt')).mtimeMs / 2000), Math.round(fs.statSync(path.join(root, 'a.txt')).mtimeMs / 2000));
    const k = await s.down(f, 'a.txt'); assert.deepEqual([k.status, k.binned, s.binned()], ['done', 0, ['a.txt']], '같은 내용은 휴지통에 또 넣지 않는다'); f.close();
  });
  await t('끊겨도 그대로, 다시 시도하면 묻지 않고 이어서 받은 뒤에 바꿈. 받는 동안 목록에 임시 이름이 안 보임', async () => {
    const s = setup(); let f = await open(); fs.writeFileSync(path.join(s.dir, 'big.bin'), old); cutAt(f, 4 * MB, () => f.conn._sock.destroy());
    let j = await s.down(f, 'big.bin'); assert.equal(j.status, 'error'); assert(get(s.dir, 'big.bin').equals(old)); assert.deepEqual([temps(s.dir).length, s.binned().length], [1, 0]); assert.deepEqual((await localfs.list(s.dir)).map((e) => e.name), ['big.bin']);
    f = await open(); j = await s.again(f, j.id); assert.equal(j.status, 'done', j.error); assert(get(s.dir, 'big.bin').equals(big)); assert.deepEqual([j.resumed, s.asks.length, temps(s.dir), s.binned()], [1, 1, [], ['big.bin']]); assert.deepEqual(new Leftovers(file).items, []); f.close();
  });
  await t('취소하면 그대로. 끊긴 채 목록을 비우거나 앱이 꺼져도 임시 파일이 남지 않음', async () => {
    const s = setup(); let f = await open(); fs.writeFileSync(path.join(s.dir, 'big.bin'), old); cutAt(f, 2 * MB, () => s.tm.cancel(s.tm.list()[0].id));
    let j = await s.down(f, 'big.bin'); assert.equal(j.status, 'cancelled'); assert(get(s.dir, 'big.bin').equals(old)); assert.deepEqual([temps(s.dir), s.binned()], [[], []]); f.close();
    f = await open(); cutAt(f, 2 * MB, () => f.conn._sock.destroy()); await s.down(f, 'big.bin'); assert.equal(temps(s.dir).length, 1); s.tm.clearFinished(); assert.deepEqual(temps(s.dir), []);
    f = await open(); cutAt(f, 2 * MB, () => f.conn._sock.destroy()); await s.down(f, 'big.bin'); assert.equal(temps(s.dir).length, 1); const L = new Leftovers(file); assert.equal((await L.clean(PC)).length, 1); assert.deepEqual([temps(s.dir), get(s.dir, 'big.bin').equals(old)], [[], true]);
  });
  await t('휴지통으로 옮기지 못하면 덮어쓰지 않고, 보관하지 않고 다시 하면 덮어씀 (다시 받지 않음)', async () => {
    const s = setup({ move: async () => { throw new Error('사용 중'); } }), f = await open(); fs.writeFileSync(path.join(s.dir, 'big.bin'), old); let got = 0; const d = f.download.bind(f); f.download = (...a) => { got++; return d(...a); };
    let j = await s.down(f, 'big.bin'); assert.equal(j.status, 'error'); assert.match(j.error, /휴지통으로 옮기지 못해 덮어쓰지 않았습니다/); assert.equal(j.bakFailed, 1); assert(get(s.dir, 'big.bin').equals(old));
    j = await s.again(f, j.id); assert.equal(j.status, 'error'); assert(get(s.dir, 'big.bin').equals(old)); j = await s.again(f, j.id, { noBackup: true }); assert.equal(j.status, 'done', j.error); assert(get(s.dir, 'big.bin').equals(big)); assert.deepEqual([got, temps(s.dir)], [1, []]); f.close();
  });
  await t('휴지통이 없는 곳은 전처럼 바로, 폴더째 받을 때, 내용 변환', async () => {
    const s = setup({ has: async () => false }), f = await open(); fs.writeFileSync(path.join(s.dir, 'a.txt'), old); const j = await s.down(f, 'a.txt'); assert.deepEqual([j.status, j.binned, get(s.dir, 'a.txt') + '', s.binned()], ['done', 0, '서버 것', []]);
    fs.mkdirSync(path.join(root, 'web')); for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(root, 'web', i + '.txt'), 'new' + i); const w = setup(); fs.mkdirSync(path.join(w.dir, 'web')); for (let i = 0; i < 15; i++) fs.writeFileSync(path.join(w.dir, 'web', i + '.txt'), i < 5 ? 'new' + i : 'old' + i);
    const k = await w.down(f, 'web'); assert.equal(k.status, 'done', k.error); assert.deepEqual([k.binned, w.binned().length, w.asks.length, fs.readdirSync(path.join(w.dir, 'web')).length, get(w.dir, 'web/9.txt') + '', temps(path.join(w.dir, 'web'))], [10, 10, 1, 20, 'new9', []]);
    const c = setup(); fs.writeFileSync(path.join(c.dir, 'kr.txt'), old); const v = await c.down(f, 'kr.txt', { convert: { remote: 'utf8', local: 'cp949', exts: 'txt' } }); assert.equal(v.status, 'done', v.error); assert.equal(require('iconv-lite').decode(get(c.dir, 'kr.txt'), 'cp949'), '가나다\r\n'); assert.deepEqual(c.binned(), ['kr.txt']); f.close();
  });
  await t('내 PC 안에서 복사·이동해 덮어쓸 때도, 되돌리면 어디에 있는지', async () => {
    for (const move of [false, true]) {
      const s = setup(), from = path.join(TMP, 'from' + seq); fs.mkdirSync(from); fs.writeFileSync(path.join(from, 'a.txt'), '새 것'); fs.writeFileSync(path.join(s.dir, 'a.txt'), old); const m = +new Date('2025-03-04T05:06:07Z'); fs.utimesSync(path.join(from, 'a.txt'), new Date(m), new Date(m));
      const j = await s.copy([{ path: path.join(from, 'a.txt'), name: 'a.txt', size: 8, mtime: m }], move); assert.equal(j.status, 'done', j.error); assert.equal(get(s.dir, 'a.txt') + '', '새 것'); assert(get(s.can, 'a.txt').equals(old)); assert.equal(fs.existsSync(path.join(from, 'a.txt')), !move); assert.equal(+fs.statSync(path.join(s.dir, 'a.txt')).mtime, m); assert.deepEqual(temps(s.dir), []);
      const J = s.tm.jobs.get(j.id); assert.deepEqual([J.undo.binned, J.undo.overwritten, J.undo.moved.length], [1, 0, move ? 1 : 0]);
    }
    const s = setup({ move: async () => { throw new Error('x'); } }), src = path.join(TMP, 'b.txt'); fs.writeFileSync(src, 'n'); fs.writeFileSync(path.join(s.dir, 'b.txt'), old); let j = await s.copy([{ path: src, name: 'b.txt', size: 1 }]); assert.equal(j.status, 'error'); assert.deepEqual([get(s.dir, 'b.txt').equals(old), temps(s.dir)], [true, []]);
    j = await s.again(null, j.id, { noBackup: true }); assert.equal(j.status, 'done', j.error); assert.equal(get(s.dir, 'b.txt') + '', 'n');
  });
  await t('휴지통이 있는 곳인지', async () => {
    assert.equal(await localfs.hasBin('\\\\server\\share\\a'), process.platform !== 'win32'); if (process.platform === 'win32') assert.equal(await localfs.hasBin(path.join(process.env.SystemRoot, 'x')), fs.existsSync(path.parse(process.env.SystemRoot).root + '$Recycle.Bin'));
  });
  console.log(`\n통과 ${n}, 실패 ${bad}`); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }); process.exit(bad ? 1 : 0);
})();
