'use strict';
/**
 * 폴더 비교/동기화 점검 (앱 없이).  node test/sync-test.js
 * SFTP 시험 서버(2267)는 스스로 띄운다. FTP 는 test/ftp-server.py 가 떠 있으면(2122) 함께 점검.
 */
require('../src/main/ssh2-patch');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const assert = require('assert');
const { startServer } = require('./sftp-server');
const { KnownHosts } = require('../src/main/ssh');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');
const { compare, excluder, DEFAULT_EXCLUDE } = require('../src/main/sync');
const { SyncPlan } = require('../src/renderer/sync');

const FTP = (+process.env.RM_FTP_PORT || 2121) + 1;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-sync-'));
const L = path.join(TMP, 'pc'), R = path.join(TMP, 'server');
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true };
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✔', name); } catch (e) { fail++; console.log('  ✘', name, '\n     ', e.stack.split('\n').slice(0, 14).join('\n      ')); }
}
const T0 = Date.now() - 86400000;
function put(root, rel, text, min = 0) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  fs.utimesSync(p, new Date(T0 + min * 60000), new Date(T0 + min * 60000));
}
const read = (root, rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch (_) { return null; } };
const tm = new TransferManager(() => {});
tm.discardLocal = async (p) => { trashed.push(path.basename(p)); fs.unlinkSync(p); }; // 휴지통 대신
let trashed = [];
async function finished(ids) {
  while (ids.some((id) => ['queued', 'running'].includes(tm.jobs.get(id).status))) await new Promise((r) => setTimeout(r, 20));
  return ids.map((id) => tm.jobs.get(id));
}
async function run(f, res, acts, rroot, convert) {
  const jobs = SyncPlan.build(res, acts), ids = [];
  for (const d of ['up', 'down']) {
    const j = jobs[d];
    if (j.plan.length || j.dirs.length || j.dels.length) ids.push(...tm.enqueue(f, { sessId: 's', direction: d, destDir: d === 'up' ? rroot : L, convert, items: [{ name: 'sync', path: L, isDir: false, size: 0, ...j }] }));
  }
  return finished(ids);
}
const acts = (res, dir, del) => res.rows.map((r) => SyncPlan.action(r, dir, del));
const view = (res, a) => Object.fromEntries(res.rows.map((r, i) => [r.rel, a ? a[i] : r.kind + (r.newer || '')]));

function seed() {
  for (const d of [L, R]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  put(L, '같음.txt', 'same'); put(R, '같음.txt', 'same');
  put(L, 'PC만.txt', 'pc'); put(R, '서버만.txt', 'server');
  put(L, 'PC가새것.txt', 'new-pc', 10); put(R, 'PC가새것.txt', 'old', 0);
  put(L, '서버가새것.txt', 'old', 0); put(R, '서버가새것.txt', 'new-server', 10);
  put(L, '새폴더/하위/a.txt', 'A'); put(R, '옛폴더/하위/b.txt', 'B');
  put(L, 'node_modules/x.js', 'x'); put(R, '.git/HEAD', 'ref');
  fs.mkdirSync(path.join(L, '빈폴더'));
}

async function suite(name, f, rroot, isFtp) {
  console.log(`\n[${name}]`);
  const opts = { by: 'time' };
  await t('비교: 다른 것만, 제외 이름은 빼고', async () => {
    seed();
    const res = await compare(f, L, rroot, opts);
    assert.strictEqual(res.same, 1);
    assert.deepStrictEqual(view(res), { 'PC가새것.txt': 'diffl', 'PC만.txt': 'l', '빈폴더': 'l', '새폴더/하위/a.txt': 'l', '서버가새것.txt': 'diffr', '서버만.txt': 'r', '옛폴더/하위/b.txt': 'r' });
    assert.strictEqual(res.excluded, 2);
  });
  await t('내 PC → 서버: 서버가 더 새 파일은 건너뛰고, 삭제는 안 함', async () => {
    seed();
    const res = await compare(f, L, rroot, opts);
    const [job] = await run(f, res, acts(res, 'up', false), rroot);
    assert.strictEqual(job.status, 'done', job.error);
    assert.deepStrictEqual([read(R, 'PC만.txt'), read(R, 'PC가새것.txt'), read(R, '서버가새것.txt'), read(R, '서버만.txt'), read(R, '새폴더/하위/a.txt')], ['pc', 'new-pc', 'new-server', 'server', 'A']);
    assert.ok(fs.existsSync(path.join(R, '빈폴더')) && !fs.existsSync(path.join(R, 'node_modules')));
    if (!isFtp) assert.deepStrictEqual(view(await compare(f, L, rroot, opts)), { '서버가새것.txt': 'diffr', '서버만.txt': 'r', '옛폴더/하위/b.txt': 'r' });
  });
  await t('내 PC → 서버 + 삭제: 서버에만 있던 것과 빈 폴더까지 지움, 제외한 것은 남김', async () => {
    seed(); put(R, '옛폴더2/.git/x', 'keep'); put(R, '옛폴더2/c.txt', 'C');
    const res = await compare(f, L, rroot, opts);
    const [job] = await run(f, res, acts(res, 'up', true), rroot);
    assert.strictEqual(job.status, 'done', job.error);
    assert.ok(!fs.existsSync(path.join(R, '서버만.txt')) && !fs.existsSync(path.join(R, '옛폴더')));
    assert.deepStrictEqual([read(R, '.git/HEAD'), read(R, '옛폴더2/.git/x'), read(R, '옛폴더2/c.txt')], ['ref', 'keep', null]);
  });
  await t('양쪽 최신으로', async () => {
    seed();
    const res = await compare(f, L, rroot, opts);
    const jobs = await run(f, res, acts(res, 'both', false), rroot);
    assert.deepStrictEqual(jobs.map((j) => j.status), ['done', 'done'], JSON.stringify(jobs.map((j) => j.error)));
    for (const d of [L, R]) assert.deepStrictEqual([read(d, 'PC만.txt'), read(d, '서버만.txt'), read(d, 'PC가새것.txt'), read(d, '서버가새것.txt'), read(d, '옛폴더/하위/b.txt')], ['pc', 'server', 'new-pc', 'new-server', 'B']);
    assert.deepStrictEqual((await compare(f, L, rroot, opts)).rows, []);
  });
  await t('서버 → 내 PC + 삭제: 내 PC 것은 휴지통으로', async () => {
    seed(); trashed = [];
    const res = await compare(f, L, rroot, opts);
    const [job] = await run(f, res, acts(res, 'down', true), rroot);
    assert.strictEqual(job.status, 'done', job.error);
    assert.deepStrictEqual(trashed.sort(), ['PC만.txt', 'a.txt']);
    assert.ok(!fs.existsSync(path.join(L, '새폴더')) && !fs.existsSync(path.join(L, '빈폴더')) && read(L, 'node_modules/x.js') === 'x');
    assert.strictEqual(read(L, 'PC가새것.txt'), 'new-pc');
  });
  await t('비교한 뒤 받는 쪽이 바뀌면 덮어쓰지도 지우지도 않음', async () => {
    seed();
    const res = await compare(f, L, rroot, opts);
    put(R, 'PC가새것.txt', 'edited meanwhile', 30); put(R, '서버만.txt', 'edited meanwhile', 30); put(R, 'PC만.txt', 'appeared', 30);
    const [job] = await run(f, res, acts(res, 'up', true), rroot);
    assert.deepStrictEqual([read(R, 'PC가새것.txt'), read(R, '서버만.txt'), read(R, 'PC만.txt')], ['edited meanwhile', 'edited meanwhile', 'appeared']);
    assert.strictEqual(job.changed, 3);
  });
  await t('하나가 실패해도 나머지는 하고, 삭제는 하지 않음. 다시 시도하면 마저 함', async () => {
    seed();
    const res = await compare(f, L, rroot, opts);
    fs.unlinkSync(path.join(L, 'PC만.txt'));
    const [job] = await run(f, res, acts(res, 'up', true), rroot);
    assert.strictEqual(job.status, 'error');
    assert.ok(/1개 실패 \(삭제는 하지 않았습니다\)/.test(job.error), job.error);
    assert.deepStrictEqual([read(R, 'PC가새것.txt'), read(R, '서버만.txt')], ['new-pc', 'server']);
    put(L, 'PC만.txt', 'pc');
    const [again] = await finished(tm.retry(job.id, f, 's'));
    assert.strictEqual(again.status, 'done', again.error);
    assert.deepStrictEqual([again.files, read(R, 'PC만.txt'), read(R, '서버만.txt')], [1, 'pc', null]);
  });
}

(async () => {
  const watch = { ok: 0, bad: 0, clients: new Set(), size: null };
  startServer(2267, 'utf8', R, { watch });
  startServer(2268, 'utf8', R, { noHash: true });
  const f = createRemoteFS({ protocol: 'ssh', host: '127.0.0.1', port: 2267, username: 'test', password: '테스트pw', encoding: 'utf8' }, ctx);
  await f.open();
  await suite('SFTP', f, '/', false);

  await t('못 읽은 폴더는 비교에서 빼고 지우지 않음', async () => {
    seed(); put(R, '잠김/x.txt', 'x');
    const list = f.list.bind(f);
    f.list = (d) => (d === '/잠김' ? Promise.reject(new Error('Permission denied')) : list(d));
    const res = await compare(f, L, '/', { by: 'time' });
    delete f.list;
    assert.ok(res.errors.length === 1 && !res.rows.some((r) => r.rel.startsWith('잠김')) && !res.rdirs.some((d) => d.rel === '잠김'));
  });
  await t('한쪽은 폴더 한쪽은 파일, 대소문자만 다른 이름은 건너뜀', async () => {
    seed(); put(L, '겹침', 'file'); put(R, '겹침/y.txt', 'y');
    const list = f.list.bind(f);
    f.list = async (d) => { const r = await list(d); return d === '/' ? [...r, { ...r.find((x) => x.name === '서버만.txt'), name: 'Dup.txt', path: '/Dup.txt' }, { ...r.find((x) => x.name === '서버만.txt'), name: 'dup.txt', path: '/dup.txt' }] : r; };
    const res = await compare(f, L, '/', { by: 'time' });
    delete f.list;
    const v = view(res);
    assert.strictEqual(v['겹침'], 'skip');
    if (process.platform === 'win32') assert.strictEqual(v['Dup.txt'], 'skip');
    assert.ok(!Object.keys(v).some((k) => k.startsWith('겹침/')));
  });
  await t('크기만 / 크기+시간, 시간이 같고 크기가 다르면 직접 고르게', async () => {
    seed(); put(L, 's.txt', 'aaaa', 5); put(R, 's.txt', 'bbbb', 0); put(L, 'q.txt', 'aa', 5); put(R, 'q.txt', 'bbbb', 5);
    assert.strictEqual(view(await compare(f, L, '/', { by: 'time' }))['s.txt'], 'diffl');
    const v = await compare(f, L, '/', { by: 'size' });
    assert.strictEqual(view(v)['s.txt'], undefined);
    assert.deepStrictEqual([view(v)['q.txt'], view(v, acts(v, 'both'))['q.txt'], view(v, acts(v, 'up'))['q.txt']], ['diff', 'skip', 'skip']);
  });
  await t('시간이 같고 크기만 다르면 어느 방향이든 건너뜀, 시간을 모르면 고른 방향대로', async () => {
    const row = (l, r, x = {}) => ({ kind: 'diff', newer: null, l: { size: 1, mtime: l }, r: { size: 2, mtime: r }, ...x });
    for (const dir of ['up', 'down']) assert.deepStrictEqual([SyncPlan.action(row(5, 5), dir), SyncPlan.action(row(5, 0), dir), SyncPlan.action(row(5, 5, { content: true }), dir)], ['skip', dir, dir]);
  });
  await t('체크섬: 시간만 다르면 같음, 시간·크기가 같아도 내용이 다르면 다름', async () => {
    seed();
    put(L, '시간만.txt', 'aaaa', 5); put(R, '시간만.txt', 'aaaa', 0);
    put(L, "sub/it's 내용.txt", 'aaaa', 5); put(R, "sub/it's 내용.txt", 'bbbb', 5);
    put(L, '고침.conf', 'port=8080', 5); put(R, '고침.conf', 'port=9090', 0);
    put(L, '빈.txt', '', 5); put(R, '빈.txt', '', 0);
    const time = view(await compare(f, L, '/', { by: 'time' }));
    assert.strictEqual(time['시간만.txt'], 'diffl'); assert.ok(!("sub/it's 내용.txt" in time));
    watch.hashCmds = 0;
    const seen = [];
    const res = await compare(f, L, '/', { by: 'hash' }, (p) => { if (p.total) seen.push(p.hash / p.total); });
    const v = view(res);
    assert.ok(!('시간만.txt' in v) && !('빈.txt' in v) && !('같음.txt' in v), JSON.stringify(v));
    assert.deepStrictEqual([v["sub/it's 내용.txt"], v['고침.conf'], v['PC만.txt']], ['diff', 'diffl', 'l']);
    assert.strictEqual(watch.hashCmds, 2); // 확인 1 + 묶음 1
    assert.strictEqual(seen.pop(), 1);
    const [job] = await run(f, res, acts(res, 'up', false), '/');
    assert.strictEqual(job.status, 'done', job.error);
    assert.deepStrictEqual([read(R, "sub/it's 내용.txt"), read(R, '고침.conf')], ['aaaa', 'port=8080']);
  });
  await t('체크섬: 서버에서 못 읽은 파일은 같다고 하지 않고 건너뜀', async () => {
    seed(); put(L, '못읽음.txt', 'aaaa', 5); put(R, '못읽음.txt', 'aaaa', 5);
    const h = f.hashFiles.bind(f);
    f.hashFiles = async (...a) => { const m = await h(...a); m.delete('/못읽음.txt'); return m; };
    const a = await compare(f, L, '/', { by: 'hash' });
    delete f.hashFiles;
    const row = a.rows.find((r) => r.rel === '못읽음.txt');
    assert.ok(row && row.kind === 'skip' && /서버에서 파일을 읽지 못해/.test(row.why), JSON.stringify(row));
  });
  await t('체크섬: 파일 수백 개는 나눠서, 멈추기', async () => {
    seed();
    for (let i = 0; i < 450; i++) { put(L, `많음/파일 ${i}.txt`, 'v' + (i % 10), 5); put(R, `많음/파일 ${i}.txt`, i === 7 ? 'xx' : 'v' + (i % 10), 0); }
    watch.hashCmds = 0;
    const res = await compare(f, L, '/', { by: 'hash' });
    assert.deepStrictEqual(res.rows.filter((r) => r.rel.startsWith('많음')).map((r) => r.rel), ['많음/파일 7.txt']);
    assert.ok(watch.hashCmds >= 3, String(watch.hashCmds));
    let stop = false;
    await assert.rejects(compare(f, L, '/', { by: 'hash' }, (p) => { if (p.total) stop = true; }, () => stop), /cancelled/);
  });
  await t('체크섬을 못 쓰는 서버는 이유를 알려 주고, 크기 + 시간은 그대로 됨', async () => {
    seed();
    const g = createRemoteFS({ protocol: 'ssh', host: '127.0.0.1', port: 2268, username: 'test', password: '테스트pw', encoding: 'utf8' }, ctx);
    await g.open();
    try {
      await assert.rejects(compare(g, L, '/', { by: 'hash' }), /체크섬을 구할 수 없습니다/);
      assert.strictEqual((await compare(g, L, '/', { by: 'time' })).same, 1);
    } finally { g.close(); }
  });
  await t('내용 변환을 켠 텍스트 파일: 올린 뒤에는 같은 것으로 봄', async () => {
    seed(); put(L, '변환.txt', '한글 내용입니다');
    const convert = { remote: 'euc-kr', local: 'utf8', exts: '' };
    const res = await compare(f, L, '/', { by: 'time', convert });
    await run(f, res, acts(res, 'up'), '/', convert);
    assert.strictEqual(fs.statSync(path.join(R, '변환.txt')).size, 15);
    assert.ok(!('변환.txt' in view(await compare(f, L, '/', { by: 'time', convert }))));
  });
  await t('멈추기, 잘못된 폴더, 제외 규칙', async () => {
    await assert.rejects(compare(f, L, '/', {}, null, () => true), /cancelled/);
    await assert.rejects(compare(f, '::drives', '/', {}), /폴더를 먼저/);
    await assert.rejects(compare(f, L, '/없는폴더', {}));
    const x = excluder(DEFAULT_EXCLUDE + ', *.log, a?c');
    assert.deepStrictEqual(['.git', 'thumbs.db', 'x.LOG', 'abc', 'xgit', 'log', 'abbc'].map(x), [true, true, true, true, false, false, false]);
  });
  f.close();

  const ftpUp = await new Promise((r) => { const s = net.connect(FTP, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
  if (ftpUp) {
    const R0 = path.join(__dirname, 'ftp-euckr', '동기화시험');
    const c = createRemoteFS({ protocol: 'ftp', host: '127.0.0.1', port: FTP, username: 'test', password: '테스트pw', encoding: 'euc-kr' }, ctx);
    await c.open();
    // 서버 폴더를 FTP 서버 안으로 이어 seed()/read() 를 그대로 쓴다
    fs.rmSync(R, { recursive: true, force: true }); fs.rmSync(R0, { recursive: true, force: true });
    fs.mkdirSync(R0, { recursive: true });
    const w = { rm: fs.rmSync, mk: fs.mkdirSync };
    const map = (p) => (String(p) === R || String(p).startsWith(R + path.sep) ? R0 + String(p).slice(R.length) : p);
    for (const k of ['rmSync', 'mkdirSync', 'writeFileSync', 'utimesSync', 'readFileSync', 'existsSync', 'unlinkSync']) { const o = fs[k]; fs[k] = (p, ...a) => o(map(p), ...a); }
    await suite('FTP (EUC-KR)', c, '/동기화시험', true);
    c.close();
    w.rm(R0, { recursive: true, force: true });
  } else console.log('\n(FTP 시험 서버가 없어 FTP 점검은 건너뜀)');

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
