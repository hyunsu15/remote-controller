'use strict';
/**
 * 기다리는 시간을 겹친 것들이 하나씩 하던 때와 똑같은 결과를 내는지 (앱 없이).  node test/flow-test.js
 *  - sftpflow.js 읽기·쓰기·목록, lanes.js, calm.js(터미널 출력 모으기), 동기화 준비
 *  - 느린 시험 서버(2645)에서 폴더 지우기, 서버끼리 복사, 이어받기, 폴더 보내기: 실패·취소·끊김까지
 */
const { startServer } = require('./sftp-server'); // ssh2 를 고쳐 읽으므로 맨 먼저
const assert = require('assert'), fs = require('fs'), net = require('net'), os = require('os'), path = require('path'), crypto = require('crypto');
const flow = require('../src/main/sftpflow');
const { Lanes } = require('../src/main/lanes');
const { calm, MS, TYPING } = require('../src/main/calm');
const { SyncPlan } = require('../src/renderer/sync');
const { TransferManager } = require('../src/main/transfer');
const { createRemoteFS } = require('../src/main/remotefs');
const { KnownHosts } = require('../src/main/ssh');
const { CHUNK, AHEAD } = flow;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-flow-'));
const later = async (k) => { while (k-- > 0) await new Promise(setImmediate); }; // 순서만 뒤섞을 때 (타이머는 한 번에 15ms 라 느리다)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0, bad = 0;
async function t(name, fn) { const at = Date.now(); try { await fn(); n++; console.log(`  ✔ ${name} (${Date.now() - at}ms)`); } catch (e) { bad++; console.log('  ✘ ' + name + '\n     ' + e.stack.split('\n').slice(0, 14).join('\n     ')); } }
const fail = (code, msg = 'x') => Object.assign(new Error(msg), { code });

/** 가짜 SFTP: 요청마다 답이 뒤죽박죽 순서로 온다. short: 읽을 때 가끔 덜 준다 */
function fake(data = Buffer.alloc(0), o = {}) {
  const s = { data, on: 0, most: 0, count: {}, open: 0, log: [] };
  const act = {
    open: () => { s.open++; return 'h'; }, opendir: () => { s.open++; return 'd'; }, close: () => { s.open--; },
    read: (h, buf, off, len, pos) => {
      if (o.failAt != null && pos >= o.failAt) throw fail(4, '읽기 실패');
      if (o.grow && pos >= s.data.length && !s.grown) { s.grown = true; s.data = Buffer.concat([s.data, o.grow]); throw fail(1); }
      if (pos >= s.data.length) throw fail(1);
      const k = Math.min(len, s.data.length - pos, o.short && !off ? Math.max(1, len >> 1) : len); s.data.copy(buf, off, pos, pos + k); return k;
    },
    write: (h, b, off, len, pos) => {
      if (o.failAt != null && pos >= o.failAt) throw fail(4, '디스크가 가득 찼습니다');
      if (s.data.length < pos + len) s.data = Buffer.concat([s.data, Buffer.alloc(pos + len - s.data.length)]);
      b.copy(s.data, pos, off, off + len);
    },
    readdir: () => { const x = o.names.shift(); if (!x) throw fail(1); if (x instanceof Error) throw x; return x.map((filename) => ({ filename })); },
  };
  s.call = async (_s, m, ...a) => {
    s.count[m] = (s.count[m] || 0) + 1; s.most = Math.max(s.most, ++s.on);
    const hold = m === 'write' ? Buffer.from(a[1]) : null; if (hold) a[1] = hold; // 진짜 ssh2 처럼 부를 때의 내용을 보낸다
    try { if (m === 'readdir') { const r = (() => { try { return { v: act.readdir() }; } catch (e) { return { e }; } })(); await later(o.swap ? 6 - (s.count.readdir % 6) : 1); if (r.e) throw r.e; return r.v; } await later(1 + Math.random() * 4); return act[m](...a); } finally { s.on--; }
  };
  return s;
}
const all = async (it) => { const out = []; for await (const b of it) out.push(b); return Buffer.concat(out); };
const settle = async (s) => { for (let i = 0; i < 200 && (s.open || s.on); i++) await sleep(2); assert.strictEqual(s.open, 0, '연 파일을 닫지 않음'); };

(async () => {
  console.log('[읽기·쓰기]');
  await t('크기마다 앞에서부터 그대로, 아는 크기가 틀려도', async () => {
    for (const size of [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, CHUNK * 40 + 7]) for (const know of [undefined, size, size + 5, size * 3, Math.floor(size / 2)]) for (const start of [0, Math.floor(size / 3)]) {
      const b = crypto.randomBytes(size), s = fake(b, { short: size % 2 === 1 });
      assert.ok((await all(flow.readStream(s.call, null, 'f', { start, size: know }))).equals(b.subarray(start)), `${size} ${know} ${start}`); await settle(s);
    }
  });
  await t('작은 파일은 요청 두 번(내용, 끝), 큰 파일은 함께', async () => {
    let s = fake(Buffer.alloc(100)); await all(flow.readStream(s.call, null, 'f', { size: 100 })); assert.strictEqual(s.count.read, 2);
    s = fake(Buffer.alloc(CHUNK * 64)); await all(flow.readStream(s.call, null, 'f', { size: CHUNK * 64 })); assert.ok(s.most > 16 && s.most <= AHEAD + 1, s.most);
  });
  await t('일부만 읽기, 끝을 넘겨 달라고 하면 있는 만큼', async () => {
    const b = crypto.randomBytes(CHUNK * 3), s = fake(b);
    assert.ok((await flow.readBytes(s.call, null, 'f', 10, CHUNK * 2)).equals(b.subarray(10, 10 + CHUNK * 2)));
    assert.strictEqual((await flow.readBytes(s.call, null, 'f', CHUNK * 3 - 5, 100)).length, 5); await settle(s);
  });
  await t('읽는 사이에 파일이 커져도 가운데가 빠진 채로 이어지지 않음', async () => {
    const b = crypto.randomBytes(CHUNK * 2), s = fake(b, { grow: crypto.randomBytes(CHUNK * 4) });
    const got = await all(flow.readStream(s.call, null, 'f', {})); assert.ok(got.equals(s.data.subarray(0, got.length)) && got.length >= b.length, got.length);
  });
  await t('읽다가 실패하면 오류, 파일은 닫음', async () => { const s = fake(Buffer.alloc(CHUNK * 50), { failAt: CHUNK * 20 }); await assert.rejects(all(flow.readStream(s.call, null, 'f', { size: CHUNK * 50 })), /읽기 실패/); await settle(s); });
  await t('쓰기: 조각 크기가 제각각이어도 그대로, 자리부터 이어 쓰기', async () => {
    const b = crypto.randomBytes(CHUNK * 45 + 11), s = fake(Buffer.from(b.subarray(0, 1000)));
    const w = new flow.WriteAhead(s.call, null, 'f', { flags: 'r+', start: 1000 });
    for (let i = 1000; i < b.length;) { const k = 1 + Math.floor(Math.random() * CHUNK * 3); if (!w.write(b.subarray(i, i + k))) await new Promise((r) => w.once('drain', r)); i += k; }
    await new Promise((r, j) => { w.on('error', j); w.end(r); }); assert.ok(s.data.equals(b)); assert.ok(s.most > 8 && s.most <= AHEAD, s.most); assert.strictEqual(s.open, 0);
  });
  await t('쓰다가 실패하면 끝났다고 하지 않음', async () => {
    const s = fake(Buffer.alloc(0), { failAt: CHUNK * 9 }), w = new flow.WriteAhead(s.call, null, 'f');
    await assert.rejects(new Promise((r, j) => { w.on('error', j); w.on('finish', r); w.end(Buffer.alloc(CHUNK * 10)); }), /가득/); await settle(s);
  });
  await t('목록: 답이 뒤바뀌어 끝이 먼저 와도 빠짐없이', async () => {
    const names = Array.from({ length: 25 }, (_, i) => ['.', '..', `a${i}`, `b${i}`]), s = fake(null, { names, swap: true });
    const got = await flow.readNames(s.call, null, '/'); assert.strictEqual(new Set(got.map((x) => x.filename)).size, 50); await settle(s);
  });
  await t('목록: 둘이 넘는지만 볼 때는 조금만 읽음, 하나뿐이면 끝까지', async () => {
    let s = fake(null, { names: Array.from({ length: 50 }, () => ['.', '..', 'a', 'b', 'c']) }); await flow.readNames(s.call, null, '/', true); assert.strictEqual(s.count.readdir, 2);
    s = fake(null, { names: [['.', '..'], ['하나']] }); assert.strictEqual((await flow.readNames(s.call, null, '/', true)).length, 1);
    s = fake(null, { names: [['a'], fail(4, '읽지 못함')] }); await assert.rejects(flow.readNames(s.call, null, '/'), /읽지 못함/); await settle(s);
  });

  console.log('[함께 하기]');
  await t('정한 수와 크기까지만, 큰 것은 혼자', async () => {
    let on = 0, most = 0; const l = new Lanes(4, 100), job = (size) => l.run(async () => { most = Math.max(most, ++on); await sleep(2); on--; return size; }, size);
    assert.deepStrictEqual(await l.all([10, 10, 10, 10, 10, 10].map(job)), [10, 10, 10, 10, 10, 10]); assert.strictEqual(most, 4);
    most = 0; await l.all([500, 60, 60, 60].map(job)); assert.strictEqual(most, 1);
  });
  await t('하나가 실패하면 새로 시작하지 않고, 하던 것이 끝난 뒤 처음 오류', async () => {
    const l = new Lanes(2), done = []; let started = 0;
    await assert.rejects(l.all(Array.from({ length: 20 }, (_, i) => l.run(async () => { started++; if (started === 2) throw new Error('첫 오류'); await sleep(10); done.push(i); }))), /첫 오류/);
    assert.ok(started === 2 && done.length === 1, `${started} ${done}`);
  });

  console.log('[터미널 출력]');
  const term = () => { const got = []; let at = 1000; const c = calm((ch, id, s) => got.push(ch === 'term:data' ? s : ch), () => at); return { c, got, go: (ms) => { at += ms; } }; };
  await t('쉬다가 온 것은 바로, 이어지는 것은 모아서, 빠짐없이', async () => {
    const { c, got } = (() => { const g = []; return { c: calm((ch, id, s) => g.push(s)), got: g }; })();
    const t0 = Date.now(); let want = ''; for (let i = 0; i < 40; i++) { c.send('term:data', 'a', `${i} `); want += `${i} `; await sleep(5); }
    await sleep(MS * 2); assert.strictEqual(got.join(''), want); const most = (Date.now() - t0) / (MS - 5) + 1; // MS 마다 한 번까지 (PC 가 바쁘면 40번 보내는 데 더 걸린다)
    assert.ok(got[0] === '0 ' && got.length <= most && got.length < 40, `${got.length} > ${most}`);
  });
  await t('키를 친 뒤에는 모으지 않음', () => { const { c, got, go } = term(); c.send('term:data', 'a', '1'); c.typed('a'); for (const x of 'abc') { go(5); c.send('term:data', 'a', x); } assert.deepStrictEqual(got, ['1', 'a', 'b', 'c']); go(TYPING); c.send('term:data', 'a', 'd'); go(1); c.send('term:data', 'a', 'e'); assert.strictEqual(got.length, 5); c.drop('a'); });
  await t('모아 둔 출력이 끝났다는 알림보다 먼저, 다른 터미널과 섞이지 않음', () => {
    const { c, got, go } = term(); c.send('term:data', 'a', '1'); go(1); c.send('term:data', 'a', '2'); c.send('term:exit', 'b', '끝'); c.send('term:data', 'b', 'B'); c.send('term:exit', 'a', '끝');
    assert.deepStrictEqual(got, ['1', 'term:exit', 'B', '2', 'term:exit']);
  });
  await t('한꺼번에 많이 오면 기다리지 않음, 닫으면 버림', async () => {
    const { c, got, go } = term(); c.send('term:data', 'a', '1'); go(1); c.send('term:data', 'a', 'x'.repeat(300000)); assert.strictEqual(got.length, 2);
    go(1); c.send('term:data', 'a', '3'); c.drop('a'); await sleep(MS + 20); assert.strictEqual(got.length, 2);
  });

  console.log('[동기화 준비]');
  await t('폴더를 지울지 고르는 결과가 폴더마다 모두 훑던 때와 같음', () => {
    const under = (rel, dir) => rel === dir || rel.startsWith(dir + '/'), pick = (a) => a[Math.floor(Math.random() * a.length)];
    for (let k = 0; k < 60; k++) {
      const dirs = new Set(['a', 'a b', 'a/b']); for (let i = 0; i < 12; i++) dirs.add([...dirs][Math.floor(Math.random() * dirs.size)] + '/' + pick(['x', 'y', 'xy', '한글']));
      const ds = [...dirs].map((rel) => ({ rel, rpath: '/' + rel, lpath: rel })), rows = [], acts = [];
      for (let i = 0; i < 30; i++) { const rel = pick(ds).rel + '/f' + i; rows.push({ rel, kind: 'r', rpath: '/' + rel, lpath: rel, r: { path: '/' + rel, size: 1, mtime: 1 } }); acts.push(pick(['del', 'del', 'del', 'del', 'skip', null])); }
      const want = ds.filter((d) => { const a = rows.map((r, i) => (under(r.rel, d.rel) ? acts[i] : null)).filter(Boolean); return a.length && a.every((x) => x === 'del'); }).map((d) => d.rpath).sort();
      const got = SyncPlan.build({ rows, ldirs: [], rdirs: ds }, acts).up.dels.filter((x) => x.isDir).map((x) => x.path).sort();
      assert.deepStrictEqual(got, want);
    }
  });

  console.log('[느린 서버]');
  const root = path.join(TMP, 'srv'); fs.mkdirSync(root);
  startServer(2645, 'utf8', root);
  const socks = new Set();
  const lag = (a, b) => { const q = []; a.on('data', (d) => { q.push(d); setTimeout(() => { if (!b.destroyed) b.write(q.shift()); }, 5); }); a.on('close', () => b.destroy()); a.on('error', () => {}); };
  net.createServer((c) => { const s = net.connect(2645, '127.0.0.1'); c.setNoDelay(); s.setNoDelay(); socks.add(c); lag(c, s); lag(s, c); }).listen(2646, '127.0.0.1');
  const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'k.json')), askHostKey: async () => true }, password = '테스트pw';
  const con = async () => { const f = createRemoteFS({ id: 'p', host: '127.0.0.1', port: 2646, protocol: 'ssh', username: 'test', password, encoding: 'auto', candidates: [{ key: 'profile', password }] }, ctx); await f.open(); return f; };
  const cut = () => { for (const s of socks) s.destroy(); socks.clear(); };
  const tree = (at, wide = 4) => { const d = path.join(root, at); for (let i = 0; i < wide; i++) for (let j = 0; j < 3; j++) { fs.mkdirSync(path.join(d, `폴더${i}`, `e${j}`), { recursive: true }); fs.writeFileSync(path.join(d, `폴더${i}`, `한글 ${j}.txt`), `${i}${j}`); fs.writeFileSync(path.join(d, `폴더${i}`, `e${j}`, 'x.txt'), at); } fs.mkdirSync(path.join(d, '빈 폴더'), { recursive: true }); return d; };
  const list = (d, at = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [at + e.name + '/', ...list(path.join(d, e.name), at + e.name + '/')] : [at + e.name + '=' + fs.readFileSync(path.join(d, e.name), 'utf8')])).sort();
  const manager = () => { const tm = new TransferManager(() => {}); tm.setPolicy('overwrite'); return tm; };
  const end = async (tm, id, ms = 20000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(5)) { const j = tm.list().find((x) => x.id === id); if (j && !['queued', 'running'].includes(j.status)) return j; } throw new Error('끝나지 않음'); };
  let f = await con(), g = await con();

  await t('폴더 지우기: 모두 지워지고 바깥은 그대로', async () => {
    const d = tree('지울 것'); fs.writeFileSync(path.join(root, '남는 것.txt'), ''); const seen = []; await f.remove('/지울 것', true, (p) => seen.push(p));
    assert.ok(!fs.existsSync(d) && fs.existsSync(path.join(root, '남는 것.txt'))); assert.strictEqual(seen.length, 42); assert.strictEqual(seen[seen.length - 1], '/지울 것');
  });
  await t('지울 수 없는 것이 있으면 오류, 그 폴더는 남음', async () => {
    const d = tree('막힘'), un = fs.unlink; fs.unlink = (p, cb) => (/한글 1/.test(p) && /폴더2/.test(p) ? cb(Object.assign(new Error('no'), { code: 'EACCES' })) : un(p, cb));
    try { await assert.rejects(f.remove('/막힘', true), /권한/); } finally { fs.unlink = un; }
    assert.ok(fs.existsSync(path.join(d, '폴더2', '한글 1.txt'))); assert.ok((await f.list('/막힘/폴더2')).length); await f.remove('/막힘', true); assert.ok(!fs.existsSync(d));
  });
  await t('폴더 올리기·받기·서버끼리: 빈 폴더까지 똑같이', async () => {
    const d = tree('원본'), want = list(d), tm = manager(), pc = path.join(TMP, 'pc'); fs.mkdirSync(pc); fs.mkdirSync(path.join(root, '올림')); fs.mkdirSync(path.join(root, '옮김'));
    let [id] = tm.enqueue(f, { sessId: 's', direction: 'down', items: [{ name: '원본', path: '/원본', isDir: true }], destDir: pc }); let j = await end(tm, id); assert.strictEqual(j.status, 'done', j.error); assert.deepStrictEqual(list(path.join(pc, '원본')), want); assert.strictEqual(j.files, 24);
    let lists = 0; const x = f.xlist; f.xlist = function (p) { lists++; return x.call(this, p); };
    [id] = tm.enqueue(f, { sessId: 's', direction: 'up', items: [{ name: '원본', path: path.join(pc, '원본'), isDir: true }], destDir: '/올림' }); j = await end(tm, id); assert.strictEqual(j.status, 'done', j.error); assert.deepStrictEqual(list(path.join(root, '올림', '원본')), want); assert.strictEqual(lists, 0, '방금 만든 폴더의 목록을 읽음');
    fs.writeFileSync(path.join(pc, '원본', '폴더1', '한글 1.txt'), '고침'); [id] = tm.enqueue(f, { sessId: 's', direction: 'up', items: [{ name: '원본', path: path.join(pc, '원본'), isDir: true }], destDir: '/올림' }); j = await end(tm, id); assert.strictEqual(j.status, 'done', j.error);
    assert.deepStrictEqual(list(path.join(root, '올림', '원본')), list(path.join(pc, '원본'))); assert.strictEqual(lists, 16, '있던 폴더는 한 번씩'); delete f.xlist;
    [id] = tm.enqueue(g, { sessId: 'g', srcSessId: 's', srcFs: f, direction: 'relay', items: [{ name: '원본', path: '/원본', isDir: true }], destDir: '/옮김' }); j = await end(tm, id); assert.strictEqual(j.status, 'done', j.error); assert.deepStrictEqual(list(path.join(root, '옮김', '원본')), want);
  });
  const big = crypto.randomBytes(6 << 20); fs.writeFileSync(path.join(root, 'big.bin'), big);
  await t('이어받기·이어 올리기·서버끼리 이어 보내기: 내용이 같음', async () => {
    const l = path.join(TMP, 'big.bin'), cutAt = 2500001, same = (p) => assert.ok(fs.readFileSync(p).equals(big));
    fs.writeFileSync(l, big.subarray(0, cutAt)); await f.download('/big.bin', l, null, 0, cutAt, big.length); same(l);
    fs.writeFileSync(path.join(root, 'up.bin'), big.subarray(0, cutAt)); await f.upload(l, '/up.bin', null, 1e12, cutAt); same(path.join(root, 'up.bin')); assert.strictEqual(fs.statSync(path.join(root, 'up.bin')).mtimeMs, 1e12);
    fs.writeFileSync(path.join(root, 'to.bin'), big.subarray(0, cutAt)); await g.writeFrom(await f.readStream('/big.bin', cutAt, big.length), '/to.bin', 0, cutAt); same(path.join(root, 'to.bin'));
    const h = await f.readHead('/big.bin', 100000); assert.ok(h.size === big.length && h.buf.equals(big.subarray(0, 100000)));
  });
  await t('서버끼리 보내다 취소: 바로 멈추고, 이어서 보내면 내용이 같음', async () => {
    const tm = manager(); fs.rmSync(path.join(root, '옮김'), { recursive: true }); fs.mkdirSync(path.join(root, '옮김'));
    const [id] = tm.enqueue(g, { sessId: 'g', srcSessId: 's', srcFs: f, direction: 'relay', items: [{ name: 'big.bin', path: '/big.bin', isDir: false, size: big.length, mtime: 1e12 }], destDir: '/옮김' });
    while (!((tm.list()[0] || {}).doneBytes > 1 << 20) && !tm.list()[0].error) await sleep(2); const t0 = Date.now(); tm.cancel(id); assert.strictEqual((await end(tm, id)).status, 'cancelled'); assert.ok(Date.now() - t0 < 1000);
    await sleep(100); assert.ok(fs.statSync(path.join(root, '옮김', 'big.bin')).size < big.length); const re = tm.retry(id, g, 'g', () => f); const j = await end(tm, re && re.id ? re.id : Array.isArray(re) ? re[0] : typeof re === 'string' ? re : tm.list().slice(-1)[0].id);
    assert.strictEqual(j.status, 'done', j.error); assert.ok(fs.readFileSync(path.join(root, '옮김', 'big.bin')).equals(big));
  });
  await t('한꺼번에 묻는 것을 싫어하는 서버에서는 목록을 하나씩', async () => {
    const h = await con(), rd = h.sftp.readdir; let on = 0; h.sftp.readdir = function (w, o, cb) { if (typeof w === 'string') return rd.call(this, w, o, cb); if (typeof o === 'function') { cb = o; o = {}; } if (on++) { on--; return setTimeout(cb, 1, fail(4, 'busy')); } rd.call(this, w, o, (e, r) => { on--; cb(e, r); }); };
    assert.strictEqual((await h.list('/원본')).length, 5); assert.ok(h.oneByOne); assert.strictEqual((await h.list('/원본')).length, 5); await assert.rejects(h.list('/없음'), /없습니다/); h.close();
  });
  await t('지우는 중·보내는 중에 끊기면 끝없이 기다리지 않고 오류', async () => {
    tree('끊김', 30); const del = f.remove('/끊김', true).then(() => '끝', (e) => e.message), tm = manager();
    const [id] = tm.enqueue(g, { sessId: 'g', srcSessId: 's', srcFs: f, direction: 'relay', items: [{ name: 'big.bin', path: '/big.bin', isDir: false, size: big.length }], destDir: '/올림' });
    while (!((tm.list()[0] || {}).doneBytes > 0) && !tm.list()[0].error) await sleep(2); cut();
    assert.match(await Promise.race([del, sleep(5000).then(() => '기다림')]), /끊/); assert.strictEqual((await end(tm, id, 8000)).status, 'error');
  });

  console.log(`\n통과 ${n}, 실패 ${bad}`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
setTimeout(() => { console.log('  ✘ 시간 초과'); process.exit(1); }, 60000).unref();
