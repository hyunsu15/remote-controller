'use strict';
/* 작은 파일을 여러 개 함께 보내기 (transfer.js): 서버 대신 느린 가짜 저장소로 몇 개가 겹치는지까지 본다 */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { TransferManager } = require('../src/main/transfer');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-together-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0, bad = 0;
async function test(name, fn) {
  try { await fn(); n++; console.log('PASS ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n' + e.stack); }
}

/** 메모리 안의 서버. most: 가장 많이 겹친 수, big: 큰 파일을 보내는 동안 겹친 수 */
class FakeFS {
  constructor(parallel) { Object.assign(this, { parallel, profile: { id: 'f', host: 'h', username: 'u' }, files: new Map(), now: 0, most: 0, big: 0, lists: 0, log: [], aborters: new Set(), ms: 5 }); }
  toRaw(p) { return p; }
  async xlist(dir) {
    this.lists++; await sleep(1);
    return [...this.files].filter(([p]) => path.posix.dirname(p) === dir).map(([p, b]) => ({ name: path.posix.basename(p), path: p, size: b.length, mtime: 1000, isDir: false }));
  }
  async xmkdir() {}
  async busy(size, fn, key) {
    assert(!this.log.includes('쓰는 중:' + key), '같은 파일에 겹쳐 씀: ' + key);
    this.log.push('쓰는 중:' + key);
    this.most = Math.max(this.most, ++this.now);
    if (size > 4 << 20) this.big = Math.max(this.big, this.now);
    let abort;
    const stop = new Promise((_, j) => { abort = () => j(new Error('cancelled')); });
    this.aborters.add(abort);
    try { await Promise.race([sleep(this.ms), stop]); return await fn(); } finally { this.now--; this.aborters.delete(abort); this.log.splice(this.log.indexOf('쓰는 중:' + key), 1); }
  }
  upload(local, remote, onProgress) {
    const b = fs.readFileSync(local);
    return this.busy(b.length, () => { if (this.fail && remote.endsWith(this.fail)) throw new Error('디스크가 가득 찼습니다'); onProgress(b.length); this.files.set(remote, b); }, remote);
  }
  download(remote, local, onProgress) { const b = this.files.get(remote); return this.busy(b.length, () => { onProgress(b.length); fs.writeFileSync(local, b); }, local.toLowerCase()); }
  async readRange(p, a, len) { return this.files.get(p).subarray(a, a + len); }
  abortTransfers() { this.aborted = (this.aborted || 0) + 1; for (const a of [...this.aborters]) a(); }
}

function folder(files) {
  const d = fs.mkdtempSync(path.join(TMP, 'd-'));
  for (const [k, v] of Object.entries(files)) fs.writeFileSync(path.join(d, k), v);
  return d;
}
const many = (count, size = 10) => Object.fromEntries([...Array(count)].map((_, i) => [`f${i}.txt`, `${i}`.padEnd(size, '.')]));
const picked = (d) => fs.readdirSync(d).map((name) => { const st = fs.statSync(path.join(d, name)); return { name, path: path.join(d, name), isDir: false, size: st.size, mtime: st.mtimeMs }; });

function manager(onAsk) {
  const asks = [], ends = [];
  const tm = new TransferManager((ch, x) => { if (ch === 'xfer:ask') { asks.push(x); if (onAsk) onAsk(x, tm); } if (ch === 'xfer:finished') ends.push(x); });
  return { tm, asks, ends };
}
const up = (tm, f, items) => tm.enqueue(f, { sessId: 's', direction: 'up', items, destDir: '/' });
const down = (tm, f, items, destDir) => tm.enqueue(f, { sessId: 's', direction: 'down', items, destDir });
async function over(tm, ids) {
  for (let i = 0; i < 2000; i++) { const j = tm.list().filter((x) => ids.includes(x.id)); if (j.every((x) => !['queued', 'running'].includes(x.status))) return j; await sleep(5); }
  throw new Error('끝나지 않음');
}
const until = async (fn) => { for (let i = 0; i < 1000; i++) { if (fn()) return; await sleep(2); } throw new Error('기다리던 일이 없음'); };

(async () => {
  await test('폴더 안의 작은 파일은 정해진 수까지만 함께, 내용과 진행률은 그대로', async () => {
    const f = new FakeFS(4), d = folder(many(30)), { tm } = manager();
    const [j] = await over(tm, up(tm, f, [{ name: 'd', path: d, isDir: true }]));
    assert.equal(j.status, 'done'); assert.equal(f.most, 4); assert.equal(f.files.size, 30);
    assert.equal(j.filesDone, 30); assert.equal(j.doneBytes, 300); assert.equal(j.totalBytes, 300);
    for (let i = 0; i < 30; i++) assert.equal(f.files.get(`/d/f${i}.txt`).toString(), `${i}`.padEnd(10, '.'));
    const back = fs.mkdtempSync(path.join(TMP, 'b-')); f.most = 0; f.xlist = async () => [...f.files].map(([p, b]) => ({ name: path.posix.basename(p), path: p, size: b.length, mtime: 1000 }));
    const [k] = await over(tm, down(tm, f, [{ name: 'd', path: '/d', isDir: true }], back));
    assert.equal(k.status, 'done'); assert.equal(f.most, 4); assert.equal(k.doneBytes, 300); assert.equal(fs.readFileSync(path.join(back, 'd', 'f7.txt'), 'utf8'), '7'.padEnd(10, '.'));
  });

  await test('낱개로 고른 파일도 함께, 받는 폴더 목록은 파일마다 다시 읽지 않음', async () => {
    const f = new FakeFS(4), { tm, ends } = manager(), jobs = await over(tm, up(tm, f, picked(folder(many(30)))));
    assert(jobs.every((j) => j.status === 'done' && j.doneBytes === 10)); assert.equal(f.most, 4); assert(f.lists < 4, '목록 ' + f.lists + '번');
    assert.equal(ends.length, 30); assert.equal(ends.filter((e) => !e.more).length, 1); assert.equal(ends[29].more, false);
  });

  await test('큰 파일은 혼자, FTP 처럼 연결이 하나인 서버는 하나씩', async () => {
    const f = new FakeFS(4), d = folder({ ...many(6), 'g.bin': Buffer.alloc((4 << 20) + 1), 'h.bin': Buffer.alloc(5 << 20) }), { tm } = manager();
    await over(tm, up(tm, f, [{ name: 'd', path: d, isDir: true }])); assert.equal(f.big, 1); assert(f.most > 1);
    f.big = 0; await over(tm, up(tm, f, picked(d).map((x) => ({ ...x, name: 'z' + x.name })))); assert.equal(f.big, 1);
    const one = new FakeFS(undefined); await over(tm, up(tm, one, [{ name: 'd', path: d, isDir: true }])); await over(tm, up(tm, one, picked(d))); assert.equal(one.most, 1);
  });

  await test('덮어쓸지 묻는 창은 한 번에 하나, "나머지에도 적용"은 모두에', async () => {
    for (const asFolder of [true, false]) {
      const f = new FakeFS(4), d = folder(many(10)), base = asFolder ? '/d/' : '/';
      for (let i = 0; i < 10; i++) f.files.set(`${base}f${i}.txt`, Buffer.from('옛것'));
      let open = 0;
      const { tm, asks } = manager(async (q, t) => { assert.equal(++open, 1); await sleep(20); open--; t.answer(q.askId, { action: 'overwrite', applyAll: asks.length === 3 }); });
      const jobs = await over(tm, up(tm, f, asFolder ? [{ name: 'd', path: d, isDir: true }] : picked(d)));
      assert(jobs.every((j) => j.status === 'done')); assert.equal(asks.length, 3); assert(![...f.files.values()].some((b) => b.toString() === '옛것'));
    }
  });

  await test('묻는 창에서 취소하면 나머지도 보내지 않음', async () => {
    const f = new FakeFS(4), d = folder(many(12)); f.files.set('/f0.txt', Buffer.from('옛것'));
    const { tm, asks } = manager(async (q, t) => { await sleep(30); t.answer(q.askId, { action: 'cancel' }); });
    const jobs = await over(tm, up(tm, f, picked(d)));
    assert.equal(asks.length, 1); assert.equal(asks[0].waiting, 11); assert(jobs.every((j) => j.status === 'cancelled')); assert.equal(f.files.size, 1);
  });

  await test('새 이름으로 저장한 것과 원래 그 이름인 파일이 서로 덮어쓰지 않음', async () => {
    const d = folder({ 'a.txt': '하나', 'a (1).txt': '둘' });
    for (const asFolder of [true, false]) {
      const f = new FakeFS(4), { tm } = manager(), base = asFolder ? '/d/' : '/'; tm.setPolicy('rename'); f.files.set(base + 'a.txt', Buffer.from('옛것'));
      const items = picked(d).reverse(); // a.txt 가 먼저
      await over(tm, up(tm, f, asFolder ? [{ name: 'd', path: d, isDir: true }] : items));
      const all = [...f.files.values()].map(String).sort(); assert.deepEqual(all, ['둘', '옛것', '하나']);
    }
  });

  await test('대소문자만 다른 이름을 받을 때 한 파일에 겹쳐 쓰지 않음', async () => {
    const f = new FakeFS(4), to = fs.mkdtempSync(path.join(TMP, 'c-')), { tm } = manager(); tm.setPolicy('rename');
    f.files.set('/d/Read.txt', Buffer.from('큰')); f.files.set('/d/read.txt', Buffer.from('작은'));
    const [j] = await over(tm, down(tm, f, [{ name: 'd', path: '/d', isDir: true }], to));
    assert.equal(j.status, 'done'); assert.equal(fs.readdirSync(path.join(to, 'd')).length, 2);
  });

  await test('함께 보내던 하나만 취소해도 다른 파일은 끊기지 않고, 모두 취소하면 바로 멈춤', async () => {
    const f = new FakeFS(3), { tm } = manager(); f.ms = 60;
    const ids = up(tm, f, picked(folder(many(6)))); await until(() => f.now === 3);
    tm.cancel(ids[0]); tm.cancel(ids[5]); assert(!f.aborted);
    let jobs = await over(tm, ids); assert.deepEqual(jobs.map((j) => j.status), ['done', 'done', 'done', 'done', 'done', 'cancelled']); assert.equal(f.files.size, 5);
    f.ms = 5000; const t = Date.now(), more = up(tm, f, picked(folder(many(6))).map((x) => ({ ...x, name: 'n' + x.name }))); await until(() => f.now === 3);
    tm.cancelSession('s'); jobs = await over(tm, more); assert(jobs.every((j) => j.status === 'cancelled')); assert(Date.now() - t < 2000); assert(f.aborted);
  });

  await test('폴더를 취소하면 함께 보내던 것 모두 바로 멈춤', async () => {
    const f = new FakeFS(4), { tm } = manager(); f.ms = 5000;
    const ids = up(tm, f, [{ name: 'd', path: folder(many(9)), isDir: true }]); await until(() => f.now === 4); tm.cancel(ids[0]);
    const [j] = await over(tm, ids); assert.equal(j.status, 'cancelled'); assert.equal(f.files.size, 0); assert.equal(f.now, 0);
  });

  await test('하나가 실패하면 하던 것만 마치고 멈춤, 다시 하면 남은 것만', async () => {
    const f = new FakeFS(4), { tm } = manager(); f.fail = 'f1.txt';
    const ids = up(tm, f, [{ name: 'd', path: folder(many(20)), isDir: true }]), [j] = await over(tm, ids);
    assert.equal(j.status, 'error'); assert.match(j.error, /가득/); assert.equal(f.now, 0); const sent = f.files.size; assert(sent >= 1 && sent < 8, sent + '개');
    f.fail = ''; const [k] = await over(tm, tm.retry(ids[0], f, 's')); assert.equal(k.status, 'done'); assert.equal(f.files.size, 20); assert.equal(k.skipped, sent);
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${n} 통과, ${bad} 실패`);
  process.exit(bad ? 1 : 0);
})();
