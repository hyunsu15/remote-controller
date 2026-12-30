'use strict';
/** 서버에 있던 파일을 올려 바꾸다가 끊기거나 취소해도 있던 파일이 그대로인지, 다시 시도하면 묻지 않고 이어지는지 (main/transfer.js swapRemote, main/leftovers.js) */
require('../src/main/ssh2-patch');
const assert = require('assert'), os = require('os'), path = require('path'), fs = require('fs'), crypto = require('crypto');
const { startServer } = require('./sftp-server'), { createRemoteFS } = require('../src/main/remotefs'), { KnownHosts } = require('../src/main/ssh');
const { TransferManager } = require('../src/main/transfer'), { Leftovers } = require('../src/main/leftovers');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-over-')), root = path.join(TMP, 's'), PORT = 2790, MB = 1024 * 1024;
let n = 0, bad = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
fs.mkdirSync(root); startServer(PORT, 'utf8', root, {});
const open = async (L) => { const f = createRemoteFS({ name: '시험', host: '127.0.0.1', port: PORT, username: 'test', encoding: 'auto', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(TMP, 'k.json')), askHostKey: async () => true }); await f.open(); f.leftovers = L; return f; };
const old = crypto.randomBytes(3 * MB), next = crypto.randomBytes(9 * MB), local = path.join(TMP, 'app.jar'); fs.writeFileSync(local, next);
const srv = path.join(root, 'app.jar'), temps = () => fs.readdirSync(root).filter((x) => x.includes('rm-up')), file = path.join(TMP, 'left.json');
/** 보관은 세기만 한다 */
const backups = () => { const b = { n: 0, capture: async () => { b.n++; return {}; } }; return b; };
function manager(more = {}) {
  const asks = [], ends = [], L = new Leftovers(file), b = backups();
  const tm = new TransferManager((ch, x) => { if (ch === 'xfer:ask') { asks.push(x); setImmediate(() => tm.answer(x.askId, { action: 'overwrite' })); } if (ch === 'xfer:finished') ends.shift()?.(); }, { backups: b, leftovers: L, ...more });
  const wait = (go) => new Promise((ok) => { ends.push(ok); go(); }).then(() => tm.list()[tm.list().length - 1]);
  return { tm, asks, L, b, put: (f, o = {}) => wait(() => tm.enqueue(f, { sessId: 's', direction: 'up', destDir: '/', items: [{ path: local, name: 'app.jar', size: next.length }], ...o })), again: (f, id) => wait(() => tm.retry(id, f, 's')) };
}
/** 이만큼 올렸을 때 한 번 do */
const at = (f, bytes, act) => { const up = f.upload.bind(f); let done = false; f.upload = (l, r, p, m, o) => up(l, r, (x) => { p(x); if (!done && x > bytes) { done = true; act(); } }, m, o); };
const same = (p, buf) => fs.readFileSync(p).equals(buf);

(async () => {
  await t('끊기면 있던 파일은 그대로, 다시 시도하면 묻지 않고 이어서', async () => {
    fs.writeFileSync(srv, old); fs.chmodSync(srv, 0o666); const m = manager(); let f = await open(m.L); at(f, 4 * MB, () => f.conn._sock.destroy());
    let j = await m.put(f); assert.equal(j.status, 'error'); assert(same(srv, old), '있던 파일이 바뀜'); assert.match(j.error, /끊겼습니다[^]*app\.jar 은\(는\) 그대로입니다/); assert.equal(j.broken, ''); assert.equal(temps().length, 1); assert.equal(m.asks.length, 1);
    f = await open(m.L); assert(m.tm.keeps(f, '/' + temps()[0])); assert.deepEqual(await m.L.clean(f, (p) => m.tm.keeps(f, p)), [], '이어 올릴 것을 지움');
    j = await m.again(f, j.id); assert.equal(j.status, 'done', j.error); assert(same(srv, next)); assert.deepEqual([j.resumed, m.asks.length, m.b.n, temps()], [1, 1, 1, []]); assert.deepEqual(new Leftovers(file).items, []); f.close();
  });
  await t('취소해도 있던 파일은 그대로이고 임시 파일도 없음', async () => {
    fs.writeFileSync(srv, old); const m = manager(), f = await open(m.L); at(f, 4 * MB, () => m.tm.cancel(m.tm.list()[0].id));
    const j = await m.put(f); assert.equal(j.status, 'cancelled'); assert(same(srv, old)); assert.deepEqual([j.broken, temps()], ['', []]); f.close();
  });
  await t('앱을 껐다 켜도 남은 임시 파일을 다음 연결 때 지운다 (쓰는 중인 것과 남의 것은 두고)', async () => {
    fs.writeFileSync(srv, old); let m = manager(), f = await open(m.L); at(f, 4 * MB, () => f.conn._sock.destroy()); await m.put(f); assert.equal(temps().length, 1);
    fs.writeFileSync(path.join(root, '.rm-up-mine'), 'x'); m = manager(); f = await open(m.L); m.L.begin(f, '/.rm-arc-live1'); fs.mkdirSync(path.join(root, '.rm-arc-live1'));
    assert.equal((await m.L.clean(f)).length, 1); assert.deepEqual(fs.readdirSync(root).filter((x) => x.startsWith('.rm-')).sort(), ['.rm-arc-live1', '.rm-up-mine']); fs.rmdirSync(path.join(root, '.rm-arc-live1')); fs.unlinkSync(path.join(root, '.rm-up-mine')); f.close();
  });
  await t('바꿔 끼울 수 없는 파일은 바로 쓰고, 끊기면 중간까지만 바뀌었다고 알림. 다시 시도하면 묻지 않음', async () => {
    fs.writeFileSync(srv, old); const m = manager(); let f = await open(m.L); f.swapFile = async () => false; at(f, 4 * MB, () => f.conn._sock.destroy());
    let j = await m.put(f); assert.equal(j.status, 'error'); assert.equal(j.broken, '/app.jar'); assert.match(j.error, /중간까지만 바뀌었습니다/); assert(!same(srv, old));
    f = await open(m.L); f.swapFile = async () => false; j = await m.again(f, j.id); assert.equal(j.status, 'done', j.error); assert(same(srv, next)); assert.equal(m.asks.length, 1); f.close();
  });
  await t('쓸 권한이 없으면 바뀌었다고 하지 않는다', async () => {
    fs.writeFileSync(srv, old); const m = manager(), f = await open(m.L); f.swapFile = async () => false; f.upload = async () => { throw new Error('권한이 없습니다'); };
    const j = await m.put(f); assert.deepEqual([j.status, j.error, j.broken], ['error', '권한이 없습니다', '']); f.close();
  });
  await t('크기가 같은 새 파일로 바꾸다 끊겨도 건너뛰지 않음, 서버끼리 보낼 때도 그대로', async () => {
    const eq = crypto.randomBytes(next.length); fs.writeFileSync(srv, eq); const m = manager(); let f = await open(m.L); at(f, 4 * MB, () => f.conn._sock.destroy()); let j = await m.put(f); assert(same(srv, eq));
    f = await open(m.L); j = await m.again(f, j.id); assert.equal(j.status, 'done'); assert(same(srv, next));
    fs.mkdirSync(path.join(root, 'to')); fs.writeFileSync(path.join(root, 'to/app.jar'), old); const from = await open(m.L), w = f.writeFrom.bind(f); f.writeFrom = (rs, ...a) => { let b = 0; rs.on('data', (d) => { b += d.length; if (b > 3 * MB) f.conn._sock.destroy(); }); return w(rs, ...a); };
    j = await m.put(f, { direction: 'relay', srcFs: from, srcSessId: 'x', destDir: '/to', items: [{ path: '/app.jar', name: 'app.jar', size: next.length }] }); assert.equal(j.status, 'error'); assert(same(path.join(root, 'to/app.jar'), old)); from.close();
  });
  console.log(`\n통과 ${n}, 실패 ${bad}`); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }); process.exit(bad ? 1 : 0);
})();
