'use strict';
/** 끊기거나 취소한 전송을 다시 시도할 때: 끝낸 것만 건너뛰고, 처음에 고른 답을 지키고, 고르지 않았으면 다시 묻는지 (main/transfer.js retry) */
require('../src/main/ssh2-patch');
const assert = require('assert'), os = require('os'), path = require('path'), fs = require('fs');
const { startServer } = require('./sftp-server'), { createRemoteFS } = require('../src/main/remotefs'), { KnownHosts } = require('../src/main/ssh'), { TransferManager } = require('../src/main/transfer');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-retry-')), PORT = 2796, MB = 1024 * 1024;
let n = 0, bad = 0, seq = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
const root = path.join(TMP, 's'); fs.mkdirSync(root); startServer(PORT, 'utf8', root, {});
const open = async () => { const f = createRemoteFS({ name: '시험', host: '127.0.0.1', port: PORT, username: 'test', encoding: 'auto', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(TMP, 'k.json')), askHostKey: async () => true }); await f.open(); return f; };
const put = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); }, get = (p) => fs.readFileSync(p, 'utf8');
/** answers: 물을 때마다 차례로 줄 답 */
function manager(answers) {
  const asks = [], ends = [], tm = new TransferManager((ch, x) => { if (ch === 'xfer:ask') { asks.push(x.dst); setImmediate(() => tm.answer(x.askId, answers.shift() || { action: 'skip' })); } if (ch === 'xfer:finished') ends.shift()?.(); });
  const wait = (go) => new Promise((ok) => { ends.push(ok); go(); }).then(() => tm.list()[tm.list().length - 1]);
  return { tm, asks, send: (f, o) => wait(() => tm.enqueue(f, { sessId: 's', ...o })), again: (f, id) => wait(() => tm.retry(id, f, 's')), local: (o) => wait(() => tm.enqueueLocal(o)), redo: (id) => wait(() => tm.retry(id)) };
}
const cutUp = (f, name) => { const u = f.upload.bind(f); f.upload = (l, r, p, m, o) => (r.endsWith(name) ? u(l, r, (x) => { p(x); if (x > MB) f.conn._sock.destroy(); }, m, o) : u(l, r, p, m, o)); };
/** 폴더: 01 보냄, 02 큰 것(여기서 끊김), 03 크기가 같은 옛것 */
const make = () => { const d = 'rel' + ++seq, L = path.join(TMP, 'pc', d), R = path.join(root, d); put(path.join(L, '01.txt'), 'new-1'); put(path.join(L, '02.bin'), Buffer.alloc(6 * MB, 7)); put(path.join(L, '03.txt'), 'build=102'); put(path.join(R, '01.txt'), 'old-1'); put(path.join(R, '03.txt'), 'build=101'); return { d, L, R, up: { direction: 'up', destDir: '/', items: [{ path: L, name: d, isDir: true }] } }; };

(async () => {
  await t('나머지에도 바꾸기를 골랐으면 다시 시도할 때도: 크기가 같은 옛 파일이 남지 않는다', async () => {
    const x = make(), m = manager([{ action: 'overwrite', applyAll: true }]); let f = await open(); cutUp(f, '02.bin'); let j = await m.send(f, x.up); assert.equal(j.status, 'error', j.error);
    f = await open(); j = await m.again(f, j.id); assert.equal(j.status, 'done', j.error); assert.deepEqual([get(x.R + '/01.txt'), get(x.R + '/03.txt'), fs.statSync(x.R + '/02.bin').size], ['new-1', 'build=102', 6 * MB]); assert.equal(m.asks.length, 1); assert.deepEqual([j.already, j.skipped], [1, 1]); f.close();
  });
  await t('하나씩 답했으면 끝낸 것은 묻지 않고, 아직 묻지 않은 것은 묻는다', async () => {
    const x = make(), m = manager([{ action: 'skip' }, { action: 'overwrite' }]); let f = await open(); cutUp(f, '02.bin'); let j = await m.send(f, x.up); assert.equal(j.status, 'error');
    f = await open(); j = await m.again(f, j.id); assert.equal(j.status, 'done', j.error); assert.deepEqual(m.asks.map((p) => path.posix.basename(p)), ['01.txt', '03.txt']); assert.deepEqual([get(x.R + '/01.txt'), get(x.R + '/03.txt')], ['old-1', 'build=102']); f.close();
  });
  await t('묻는 창에서 취소한 것을 다시 시도하면 또 묻는다 (올리기, 받기, 내 PC 안)', async () => {
    const f = await open(), pc = path.join(TMP, 'pc', 'conf.txt'), sv = path.join(root, 'conf.txt');
    for (const dir of ['up', 'down']) {
      put(pc, dir === 'up' ? '짧다' : '내 PC 의 긴 내용입니다'); put(sv, dir === 'up' ? '서버의 긴 내용입니다' : '짧다'); const was = get(dir === 'up' ? sv : pc);
      const m = manager([{ action: 'cancel' }, { action: 'skip' }]), it = { path: dir === 'up' ? pc : '/conf.txt', name: 'conf.txt', size: 6 }; let j = await m.send(f, { direction: dir, destDir: dir === 'up' ? '/' : path.dirname(pc), items: [it] }); assert.equal(j.status, 'cancelled');
      j = await m.again(f, j.id); assert.equal(m.asks.length, 2, dir); assert.equal(j.status, 'skipped'); assert.equal(get(dir === 'up' ? sv : pc), was);
    }
    f.close(); const m = manager([{ action: 'cancel' }, { action: 'overwrite' }]), to = path.join(TMP, 'to'); put(path.join(to, 'conf.txt'), '있던 것'); let j = await m.local({ items: [{ path: pc, name: 'conf.txt', size: 6 }], destDir: to }); assert.equal(j.status, 'cancelled'); assert.equal(get(path.join(to, 'conf.txt')), '있던 것'); j = await m.redo(j.id); assert.equal(m.asks.length, 2); assert.equal(get(path.join(to, 'conf.txt')), get(pc));
  });
  await t('새 이름으로 저장한 것은 다시 만들지 않고, 끊긴 뒤 고친 파일은 다시 보낸다', async () => {
    const x = make(), m = manager([{ action: 'rename' }, { action: 'overwrite' }, { action: 'overwrite' }]); let f = await open(); cutUp(f, '02.bin'); let j = await m.send(f, x.up); assert(fs.existsSync(x.R + '/01 (1).txt'));
    f = await open(); j = await m.again(f, j.id); assert.equal(j.status, 'done', j.error); assert.deepEqual(fs.readdirSync(x.R).sort(), ['01 (1).txt', '01.txt', '02.bin', '03.txt']); f.close();
    const y = make(), k = manager([{ action: 'overwrite', applyAll: true }]); f = await open(); cutUp(f, '02.bin'); j = await k.send(f, y.up); put(path.join(y.L, '01.txt'), 'fix-1'); fs.utimesSync(path.join(y.L, '01.txt'), new Date(), new Date(Date.now() + 5000)); f = await open(); j = await k.again(f, j.id); assert.equal(j.status, 'done', j.error); assert.equal(get(y.R + '/01.txt'), 'fix-1'); f.close();
  });
  await t('새 파일을 보내다 취소하면 남은 앞부분을 알리고, 지우거나 이어서 보낸다 (올리기, 받기)', async () => {
    const big = Buffer.alloc(40 * MB, 5), f = await open(), pc = path.join(TMP, 'pc', 'cut'), sv = path.join(root, 'cut');
    for (const dir of ['up', 'down']) {
      fs.rmSync(pc, { recursive: true, force: true }); fs.rmSync(sv, { recursive: true, force: true }); fs.mkdirSync(pc, { recursive: true }); fs.mkdirSync(sv, { recursive: true });
      const up = dir === 'up', to = path.join(up ? sv : pc, 'b.bin'); put(path.join(up ? pc : sv, 'b.bin'), big);
      let id, stop = true; const seen = [], tm = new TransferManager((ch, x) => { if (ch === 'xfer:update') { seen.push(x); if (stop && x.status === 'running' && x.doneBytes > MB) { stop = false; tm.cancel(x.id); } } }, { bin: { has: async () => true, move: async (p) => fs.unlinkSync(p) } });
      const end = async () => { for (let i = 0; i < 600; i++) { const j = tm.list()[tm.list().length - 1]; if (!['queued', 'running'].includes(j.status)) return j; await new Promise((r) => setTimeout(r, 20)); } throw new Error('끝나지 않음'); };
      const go = () => { stop = true; [id] = tm.enqueue(f, { sessId: 's', direction: dir, destDir: up ? '/cut' : pc, items: [{ path: up ? path.join(pc, 'b.bin') : '/cut/b.bin', name: 'b.bin', size: big.length }] }); return end(); };
      let j = await go(); assert.equal(j.status, 'cancelled', dir); const want = [{ path: up ? '/cut/b.bin' : to, pc: !up, size: fs.statSync(to).size }]; assert.deepEqual(j.left, want, `${dir}: 예상 ${JSON.stringify(want)} 실제 ${JSON.stringify(j.left)}`); assert(j.left[0].size < big.length); assert.deepEqual(seen.at(-1).left, j.left); assert.equal(j.broken, '');
      [id] = tm.retry(j.id, f, 's'); j = await end(); assert.equal(j.status, 'done', j.error); assert.equal(j.left.length, 0); assert(fs.readFileSync(to).equals(big), dir + ': 이어서 보낸 내용'); fs.unlinkSync(to);
      j = await go(); assert.equal(j.left.length, 1); await tm.dropPart(j.id); assert(!fs.existsSync(to), dir + ': 지움'); assert.equal(tm.list().at(-1).left.length, 0);
      j = await go(); fs.appendFileSync(to, '누가 더 씀'); await assert.rejects(tm.dropPart(j.id), /바뀌어/); assert(fs.existsSync(to), dir + ': 바뀐 것은 두기');
      put(to, '원래 있던 것'); tm.setPolicy('overwrite'); j = await go(); assert.equal(j.status, 'cancelled'); assert.deepEqual([j.left.length, get(to)], [0, '원래 있던 것'], dir + ': 있던 파일을 바꾸다 취소하면 그대로');
    }
    f.close();
  });
  console.log(`\n통과 ${n}, 실패 ${bad}`); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }); process.exit(bad ? 1 : 0);
})();
