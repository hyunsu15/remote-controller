'use strict';
/**
 * 서버 파일 되돌리기: 저장소(backups.js)와, 고치기·업로드·서버 간 전송·동기화·삭제·옮기기 직전의 보관.
 * 시험 SFTP 서버(2441, 2470 UTF-8, 2471 EUC-KR)는 스스로 띄운다. FTP(2472)는 python 에 pyftpdlib 가 있으면 함께.
 */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
require('../src/main/ssh2-patch');
const { startServer } = require('./sftp-server');
const { createRemoteFS } = require('../src/main/remotefs');
const { KnownHosts } = require('../src/main/ssh');
const { BackupStore } = require('../src/main/backups');
const { RemoteEdits } = require('../src/main/editor');
const { TransferManager } = require('../src/main/transfer');
const ops = require('../src/main/backup-ipc');
const iconv = require('iconv-lite'), net = require('net'), { spawn } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const s = Date.now(); while (Date.now() - s < ms) { if (await fn()) return true; await sleep(5); } return false; };
const DAY = 86400000;
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const root = mk('rm-bakroot-'), dir = mk('rm-bak-');
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log('  ✔ ' + n); } catch (e) { fail++; console.log('  ✘ ' + n + '\n' + e.stack); } };
const pf = (protocol, port, name) => ({ name, protocol, host: '127.0.0.1', port, username: 'test', encoding: 'auto', candidates: [{ key: null, password: '테스트pw' }] });
const connect = async (p) => { const f = createRemoteFS(p, { knownHosts: new KnownHosts(path.join(dir, 'kh.json')), askHostKey: async () => true }); await f.open(); return f; };

/** 목록 파일: 수천 개를 보관해도 매번 전체를 다시 쓰지 않고, 쓰다가 꺼져도 멀쩡한지 */
async function indexSuite(f) {
  const o = { dir: path.join(dir, 'idx'), seal: (s) => s, unseal: (s) => s };
  const fake = { profile: f.profile, statFile: async () => ({ size: 5, mtime: 1000 }), download: async (_r, l) => fs.promises.writeFile(l, 'hello') };
  let b = new BackupStore(o), persists = 0, n0 = 0;
  await t('이미 20,000개가 있어도 보관이 느려지지 않고, 목록 전체를 다시 쓰지 않음', async () => {
    const p0 = b.persist, N = 100; b.persist = function () { persists++; return p0.call(this); };
    const run = async (from) => { const t0 = process.cpuUsage(); for (let i = from; i < from + N; i++) await b.capture(fake, `/웹/폴더${i % 50}/파일${i}.txt`, { reason: 'sync' }); const c = process.cpuUsage(t0); return Math.round((c.user + c.system) / 1000); }; // PC 가 바빠도 같도록 쓴 CPU 시간으로
    const empty = await run(0); assert.equal(persists, 1); // 열쇠를 처음 만들 때 한 번
    const one = b.data.items[0]; for (let i = 0; i < 20000; i++) b.data.items.push({ ...one, id: 'old' + i, path: `/var/www/html/폴더/파일${i}.txt` }); b.persist(); persists = 0;
    const full = await run(N); console.log(`    ${N}개 보관: 비어 있을 때 ${empty}ms, 20,000개 있을 때 ${full}ms`);
    assert.equal(persists, 0); assert(full < empty * 3 + 500, `${empty} → ${full}ms`); assert.equal(b.settings().count, 20000 + 2 * N);
    b.data.items.splice(2000); b.persist(); n0 = b.settings().count; assert.equal(n0, 2000); // 아래 점검은 많을 필요가 없다
  });
  await t('다시 켜면 순서까지 그대로, 쓰다 만 줄은 무시', async () => {
    const ids = b.list().map((x) => x.id); fs.appendFileSync(path.join(o.dir, 'index.log'), '{"gen":1,"item":{"id":"반쪽');
    b = new BackupStore(o); assert.deepEqual(b.list().map((x) => x.id), ids); assert(!fs.existsSync(path.join(o.dir, 'index.log')));
  });
  await t('지운 항목이 남은 기록 때문에 되살아나지 않음', async () => {
    const x = await b.capture(fake, '/a', {}), log = fs.readFileSync(path.join(o.dir, 'index.log')); b.remove([x.id]); fs.writeFileSync(path.join(o.dir, 'index.log'), log);
    b = new BackupStore(o); assert.equal(b.list({ path: '/a' }).length, 0); assert.equal(b.settings().count, n0);
  });
  await t('꺼지면서 남은 임시 파일은 정리, 모두 지우면 목록만 남음', async () => {
    fs.writeFileSync(path.join(o.dir, 'tmp-dead'), 'x'); b.prune(); assert(!fs.existsSync(path.join(o.dir, 'tmp-dead'))); assert.equal(b.settings().count, n0);
    const t0 = Date.now(); assert.equal(b.clear(), n0); assert(Date.now() - t0 < 60000, `지우기 ${Date.now() - t0}ms`); assert.deepEqual(fs.readdirSync(o.dir), ['index.json']);
  });
}

/** 서버 파일을 바꾸는 곳마다 직전 내용이 남는지 */
async function hooks(label, proto, port, enc, extra) {
  const L = mk('rm-bakpc-'), R = proto === 'ftp' ? ftpRoot : mk('rm-baksrv-'), R2 = mk('rm-baksrv2-');
  if (proto === 'ssh') startServer(port, enc, R);
  const p = pf(proto, port, label), f = await connect(p);
  const b = new BackupStore({ dir: path.join(dir, 'h' + port), seal: (s) => s, unseal: (s) => s });
  const T = (n, fn) => t(`${label}: ${n}`, fn);
  const BIG = (proto === 'ftp' ? 60 : 24) * 1024 * 1024; // 보관하는 도중을 볼 수 있을 만큼. FTP 는 진행률이 0.5초마다 와서, 시험 서버가 1초에 20MB 까지만 보낸다 (빠른 컴퓨터에서 그 전에 끝나지 않게)
  const put = (d, rel, x, min = -60) => { const q = path.join(d, rel); fs.mkdirSync(path.dirname(q), { recursive: true }); fs.writeFileSync(q, x); const at = new Date(Date.now() + min * 60000); fs.utimesSync(q, at, at); return q; };
  const get = (d, rel) => { try { return fs.readFileSync(path.join(d, rel), 'utf8'); } catch (_) { return null; } };
  const kept = async (rp) => Promise.all(b.list({ path: rp }).map(async (x) => x.reason + ':' + (await b.read(x.id)).toString()));
  const real = b.capture.bind(b), broken = (re) => { b.capture = async (g, q, i) => { if (re.test(q)) throw new Error('디스크가 꽉 찼습니다'); return real(g, q, i); }; }, fixed = () => { b.capture = real; };
  const updates = [], tm = new TransferManager((c, j) => { if (c === 'xfer:update') updates.push(j); }, { backups: b });
  const wait = async (ids) => { await until(() => ids.every((i) => !['queued', 'running'].includes(tm.jobs.get(i).status)), 60000); return ids.map((i) => tm.jobs.get(i)); };
  const it = (d, n) => { const st = fs.statSync(path.join(d, n)); return { path: path.join(d, n), name: n, isDir: st.isDirectory(), size: st.size, mtime: st.mtimeMs }; };
  const up = (names, o = {}) => wait(tm.enqueue(f, { sessId: 's', direction: 'up', destDir: '/', items: names.map((n) => it(L, n)), ...o }));
  const junk = () => fs.readdirSync(b.dir).filter((n) => !/^index\.|\.bin$/.test(n));
  tm.setPolicy('overwrite');

  await T('고쳐서 저장하기 전 내용', async () => {
    put(R, '설정.txt', 'v1\n'); await f.list('/');
    const sessions = new Map([['s', f]]), asks = []; let answer = false;
    const ed = new RemoteEdits({ sessions, send() {}, alert() {}, ask: async (i) => { asks.push(i); return answer; }, backups: b });
    const { local } = await ed.open('s', '/설정.txt', 0, null);
    fs.writeFileSync(local, 'v2\n'); assert(await until(() => get(R, '설정.txt') === 'v2\n')); assert.deepEqual(await kept('/설정.txt'), ['edit:v1\n']); await sleep(200);
    broken(/설정/); fs.writeFileSync(local, 'v3\n'); assert(await until(() => asks.length === 1)); await sleep(200);
    assert.match(asks[0].backup, /꽉 찼/); assert.equal(get(R, '설정.txt'), 'v2\n');
    answer = true; fs.writeFileSync(local, 'v4\n'); assert(await until(() => get(R, '설정.txt') === 'v4\n')); fixed(); await sleep(200);
    ed.stopAll(); assert.equal((await kept('/설정.txt')).length, 1);
  });
  await T('올리다 끊긴 조각은 이전 버전으로 남기지 않음 (고치기)', async () => {
    put(R, '조각.txt', '원래'); await f.list('/');
    const g = Object.create(f); g.upload = async () => { put(R, '조각.txt', 'new content'.slice(0, 4)); throw new Error('끊김'); };
    const s = new Map([['s', g]]), ed = new RemoteEdits({ sessions: s, send() {}, alert() {}, ask: async () => true, backups: b });
    const { local } = await ed.open('s', '/조각.txt', 0, null); fs.writeFileSync(local, 'new content');
    assert(await until(() => get(R, '조각.txt') === 'new ')); await sleep(200); g.upload = f.upload.bind(f); fs.writeFileSync(local, 'new content 2');
    assert(await until(() => get(R, '조각.txt') === 'new content 2')); ed.stopAll(); assert.deepEqual(await kept('/조각.txt'), ['edit:원래']);
  });
  await T('업로드로 덮어쓰기 전 내용, 새 파일은 보관하지 않음', async () => {
    put(L, '한글 파일.txt', 'new'); put(L, '새것.txt', 'x'); put(R, '한글 파일.txt', 'old'); put(L, '.env', 'A=2'); put(R, '.env', 'A=1');
    const js = await up(['한글 파일.txt', '새것.txt', '.env']); assert(js.every((j) => j.status === 'done'), js.map((j) => j.error).join());
    assert.deepEqual(await kept('/한글 파일.txt'), ['upload:old']); assert.deepEqual(await kept('/새것.txt'), []); assert.deepEqual(await kept('/.env'), ['upload:A=1']); assert.equal(get(R, '한글 파일.txt'), 'new');
  });
  await T('끄면 보관하지 않고, 이미 보관한 것은 남음', async () => {
    const n = b.settings().count; b.setSettings({ enabled: false }); put(L, '한글 파일.txt', 'new2'); await up(['한글 파일.txt']); assert.equal(get(R, '한글 파일.txt'), 'new2'); assert.equal(b.settings().count, n);
    assert.equal((await ops.planDelete(b, f, [])).enabled, false); b.setSettings({ enabled: true });
  });
  await T('큰 파일은 보관하지 않고 묶음에서 한 번만 알림', async () => {
    b.data.maxSize = 5; for (const n of ['큰1.bin', '큰2.bin']) { put(L, n, '0123456789'); put(R, n, 'abcdefghij'); }
    const js = await up(['큰1.bin', '큰2.bin']); b.data.maxSize = 1e8;
    assert(js.every((j) => j.status === 'done')); assert.equal(js.filter((j) => j.bigNote).length, 1); assert.deepEqual(await kept('/큰1.bin'), []); assert.equal(get(R, '큰2.bin'), '0123456789');
  });
  await T('보관하지 못한 파일만 실패, 다시 시도하면 크기가 같아도 올라감', async () => {
    for (const n of ['가.txt', '나.txt', '다.txt']) { put(L, '묶음/' + n, 'NEW'); put(R, '묶음/' + n, 'old'); }
    broken(/나\.txt/); let [j] = await up(['묶음']);
    assert.equal(j.status, 'error'); assert.match(j.error, /이전 내용을 보관하지 못해 덮어쓰지 않았습니다: \/묶음\/나\.txt .*꽉 찼/); assert.equal(j.bakFailed, 1);
    assert.deepEqual(['가', '나', '다'].map((n) => get(R, `묶음/${n}.txt`)), ['NEW', 'old', 'NEW']);
    [j] = await wait(tm.retry(j.id, f, 's', () => f)); assert.equal(j.status, 'error'); assert.equal(get(R, '묶음/나.txt'), 'old');
    fixed(); [j] = await wait(tm.retry(j.id, f, 's', () => f)); assert.equal(j.status, 'done', j.error); assert.equal(get(R, '묶음/나.txt'), 'NEW'); assert.deepEqual(await kept('/묶음/나.txt'), ['upload:old']);
  });
  await T('보관하지 않고 다시 시도', async () => {
    put(R, '묶음/나.txt', 'old2'); broken(/나\.txt/); let [j] = await up(['묶음']); assert.equal(j.status, 'error');
    [j] = await wait(tm.retry(j.id, f, 's', () => f, { noBackup: true })); fixed(); assert.equal(j.status, 'done', j.error); assert.equal(get(R, '묶음/나.txt'), 'NEW'); assert.equal((await kept('/묶음/나.txt')).length, 1);
  });
  await T('보관하는 중에 취소: 멈추고 서버는 그대로, 임시 파일 없음', async () => {
    const big = Buffer.alloc(BIG, 7); put(R, '크다.bin', big); put(L, '크다.bin', 'small'); updates.length = 0;
    const ids = tm.enqueue(f, { sessId: 's', direction: 'up', destDir: '/', items: [it(L, '크다.bin')] }), j = tm.jobs.get(ids[0]);
    assert(await until(() => updates.some((u) => u.backing && /보관 중 \d+%/.test(u.current)))); tm.cancel(ids[0]); await wait(ids);
    assert.equal(j.status, 'cancelled'); assert.equal(fs.statSync(path.join(R, '크다.bin')).size, big.length); assert.deepEqual(await kept('/크다.bin'), []); await until(() => !junk().length); assert.deepEqual(junk(), []);
    assert.equal(j.backing, false); assert.equal((await up(['크다.bin']))[0].status, 'done'); assert.equal(b.list({ path: '/크다.bin' })[0].size, big.length); b.remove([b.list({ path: '/크다.bin' })[0].id]);
  });
  await T('이어 올리기는 반쪽 파일을 보관하지 않음', async () => {
    const body = Buffer.from('0123456789'.repeat(30000)); put(L, '이어.bin', body); put(R, '이어.bin', body.subarray(0, 100000)); tm.setPolicy('resume');
    const [j] = await up(['이어.bin']); tm.setPolicy('overwrite'); assert.equal(j.status, 'done', j.error); assert.equal(j.resumed, 1); assert(fs.readFileSync(path.join(R, '이어.bin')).equals(body)); assert.deepEqual(await kept('/이어.bin'), []);
  });
  await T('덮어쓰다 끊긴 뒤 처음부터 다시 올려도 원래 것만 남음', async () => {
    const body = Buffer.from('abcdefghij'.repeat(30000)); put(L, '끊김.bin', body); put(R, '끊김.bin', '좋은 버전');
    const g = Object.create(f); g.upload = async () => { put(R, '끊김.bin', body.subarray(0, 50000)); throw new Error('끊김'); };
    const [j] = await wait(tm.enqueue(g, { sessId: 's', direction: 'up', destDir: '/', items: [it(L, '끊김.bin')] })); assert.equal(j.status, 'error');
    const [k] = await up(['끊김.bin']); assert.equal(k.status, 'done', k.error); assert.deepEqual(await kept('/끊김.bin'), ['upload:좋은 버전']);
  });
  await T('폴더 동기화: 덮어쓰기와 삭제 전 내용, 보관 못 하면 지우지 않음', async () => {
    const sync = require('../src/main/sync'), { SyncPlan } = require('../src/renderer/sync');
    const l = path.join(L, '동기'); put(L, '동기/바뀜.txt', 'pc 새것', 0); put(R, '동기/바뀜.txt', '서버 옛것'); put(R, '동기/서버만.txt', '지울 것');
    const run = async () => { const res = await sync.compare(f, l, '/동기', { by: 'time' }), up = SyncPlan.build(res, res.rows.map((r) => (r.kind === 'r' ? 'del' : 'up'))).up; return (await wait(tm.enqueue(f, { sessId: 's', direction: 'up', destDir: '/동기', items: [{ name: 'sync', path: l, isDir: false, size: 0, ...up }] })))[0]; };
    broken(/서버만/); let j = await run(); fixed(); assert.equal(j.status, 'error'); assert.match(j.error, /지우지 않았습니다/); assert.equal(j.bakFailed, 1); assert.equal(get(R, '동기/서버만.txt'), '지울 것');
    assert.deepEqual(await kept('/동기/바뀜.txt'), ['sync:서버 옛것']); assert.equal(get(R, '동기/바뀜.txt'), 'pc 새것');
    [j] = await wait(tm.retry(j.id, f, 's', () => f)); assert.equal(j.status, 'done', j.error); assert.equal(get(R, '동기/서버만.txt'), null); assert.deepEqual(await kept('/동기/서버만.txt'), ['sync:지울 것']);
  });
  await T('지우기: 파일·폴더를 보관하고, 폴더째 되돌림', async () => {
    put(R, '지움/하위/가나다.txt', '한글 내용'); put(R, '지움/a.sh', '#!/bin/sh\n'); put(R, '홀로.txt', '하나');
    const items = [{ path: '/지움', isDir: true }, { path: '/홀로.txt', isDir: false, size: 6 }]; await f.list('/');
    const plan = await ops.planDelete(b, f, items); assert.equal(plan.dirFiles, 2); assert.equal(plan.over, '');
    assert.deepEqual((await ops.removeItems(b, f, items, { keepDirs: true })).unkept, []); assert.equal(get(R, '홀로.txt'), null); assert(!fs.existsSync(path.join(R, '지움')));
    const g = await ops.under(b, f, '/'), gone = g.filter((x) => x.there === false).map((x) => x.path); assert(['/지움/하위/가나다.txt', '/지움/a.sh', '/홀로.txt'].every((q) => gone.includes(q)), gone.join()); assert.equal(g.find((x) => x.path === '/설정.txt').there, true);
    f.rawCache.clear(); // 다시 연결한 것처럼: 이름 바이트는 보관할 때 적어 둔 것으로
    const r = await b.restore(f, b.list({ path: '/지움/하위/가나다.txt' })[0].id); assert.equal(r.before.existed, false); assert.equal(get(R, '지움/하위/가나다.txt'), '한글 내용');
  });
  await T('폴더 한도를 넘으면 세지 않고, 보관 못 하면 지우지 않음', async () => {
    for (let i = 0; i < 6; i++) put(R, `많음/${i}.txt`, 'x'); await f.list('/'); const d = [{ path: '/많음', isDir: true }];
    assert.equal((await ops.planDelete(b, f, d, { files: 5 })).over, 'many');
    broken(/3\.txt/); const r = await ops.removeItems(b, f, d, { keepDirs: true }); fixed(); assert.equal(r.unkept.length, 1); assert.match(r.unkept[0].error, /3\.txt.*꽉/); assert.equal(fs.readdirSync(path.join(R, '많음')).length, 6);
    await ops.removeItems(b, f, d, { noBackup: true }); assert(!fs.existsSync(path.join(R, '많음')));
  });
  await T('옮기며 덮어쓰기 전 내용', async () => {
    put(R, '원본.txt', '새'); put(R, '자리.txt', '옛'); await f.list('/'); broken(/자리/); assert.match((await ops.renameItem(b, f, '/원본.txt', '/자리.txt', true)).unkept, /꽉/); fixed(); assert.equal(get(R, '자리.txt'), '옛');
    await ops.renameItem(b, f, '/원본.txt', '/자리.txt', true); assert.equal(get(R, '자리.txt'), '새'); assert.deepEqual(await kept('/자리.txt'), ['move:옛']);
  });
  await T('비교: 인코딩, 글자 파일이 아님, 지워짐, 큰 파일, 늘 새로 읽음', async () => {
    const w = (x) => put(R, '비교.txt', x); w(iconv.encode('한글 줄\n', 'cp949')); await f.list('/');
    const { id } = await b.capture(f, '/비교.txt', {}); w('한글 줄\n'); let c = await ops.compare(b, f, id);
    assert.deepEqual([c.kind, c.same, c.old.enc, c.now.enc, c.old.text === c.now.text], ['text', false, 'EUC-KR', 'UTF-8', true]);
    w('또 바뀜'); assert.equal((await ops.compare(b, f, id)).now.text, '또 바뀜'); w(Buffer.from([1, 0, 2])); assert.equal((await ops.compare(b, f, id)).kind, 'binary');
    w(Buffer.alloc(3 * 1024 * 1024, 65)); c = await ops.compare(b, f, id); assert.deepEqual([c.kind, c.same], ['big', false]); fs.unlinkSync(path.join(R, '비교.txt')); c = await ops.compare(b, f, id); assert.deepEqual([c.kind, c.now, c.old.text], ['gone', null, '한글 줄\n']);
  });
  // 서버 간 전송은 받는 쪽이 이 서버일 때. 보내는 쪽은 처음 연 시험 서버(2441)
  await T('서버 간 전송으로 덮어쓰기 전 내용, 보관하는 중 취소', async () => {
    const src = await connect(pf('ssh', 2441, '보내는 쪽')); put(root, '전달.txt', '보낸 것'); put(R, '전달.txt', '받는 쪽 원래');
    const send = () => tm.enqueue(f, { sessId: 's', srcSessId: 'x', srcFs: src, direction: 'relay', destDir: '/', items: [{ path: '/전달.txt', name: '전달.txt', isDir: false, size: 10, mtime: Date.now() }] });
    broken(/전달/); let [j] = await wait(send()); fixed(); assert.equal(j.status, 'error'); assert.match(j.error, /덮어쓰지 않았습니다/); assert.equal(get(R, '전달.txt'), '받는 쪽 원래');
    [j] = await wait(tm.retry(j.id, f, 's', () => src)); assert.equal(j.status, 'done', j.error); assert.equal(get(R, '전달.txt'), '보낸 것'); assert.deepEqual(await kept('/전달.txt'), ['upload:받는 쪽 원래']);
    put(R, '전달.txt', Buffer.alloc(BIG, 9)); updates.length = 0; const ids = send(); assert(await until(() => updates.some((u) => u.backing && /보관 중 \d+%/.test(u.current)))); tm.cancel(ids[0]); [j] = await wait(ids);
    assert.equal(j.status, 'cancelled'); assert.equal(fs.statSync(path.join(R, '전달.txt')).size, BIG); src.close(); await until(() => !junk().length); assert.deepEqual(junk(), []);
  });
  if (enc === 'euc-kr' || proto === 'ftp') { extra.push(() => { f.close(); for (const d of [L, R, R2]) fs.rmSync(d, { recursive: true, force: true }); }); return; }
  await T('폴더 100개 파일 덮어쓰기', async () => {
    for (let i = 0; i < 100; i++) { put(L, `백개/${i % 10}/${i}.txt`, 'new' + i); put(R, `백개/${i % 10}/${i}.txt`, 'old' + i); }
    let t0 = Date.now(); b.setSettings({ enabled: false }); await up(['백개']); const off = Date.now() - t0; for (let i = 0; i < 100; i++) put(R, `백개/${i % 10}/${i}.txt`, 'old' + i);
    b.setSettings({ enabled: true }); t0 = Date.now(); const [j] = await up(['백개']); console.log(`    보관하지 않으면 ${off}ms, 보관하면 ${Date.now() - t0}ms`); assert.equal(j.filesDone, 100, j.error); assert.equal(b.list().filter((x) => x.path.startsWith('/백개/')).length, 100);
  });
  extra.push(() => { f.close(); for (const d of [L, R, R2]) fs.rmSync(d, { recursive: true, force: true }); });
}

const ftpRoot = mk('rm-bakftp-');
/** pyftpdlib 로 시험 FTP 서버. 없으면 false */
async function startFtp(extra) {
  const py = `import sys
from pyftpdlib.authorizers import DummyAuthorizer
from pyftpdlib.handlers import FTPHandler, ThrottledDTPHandler
from pyftpdlib.servers import FTPServer
a = DummyAuthorizer(); a.add_user("test", "\ud14c\uc2a4\ud2b8pw", sys.argv[1], perm="elradfmwMT")
class Slow(ThrottledDTPHandler): write_limit = 20 * 1048576
FTPHandler.dtp_handler = Slow; FTPHandler.authorizer = a; FTPHandler.encoding = "utf8"
FTPServer(("127.0.0.1", 2472), FTPHandler).serve_forever()`;
  const c = spawn(process.platform === 'win32' ? 'python' : 'python3', ['-c', py, ftpRoot], { stdio: 'ignore' });
  let dead = false; c.on('error', () => { dead = true; }); c.on('exit', () => { dead = true; });
  extra.push(() => c.kill());
  const ok = () => new Promise((r) => { const s = net.connect(2472, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
  return until(async () => dead || await ok(), 8000).then(() => !dead);
}

(async () => {
  startServer(2441, 'utf8', root);
  const f = createRemoteFS({ name: '시험', host: '127.0.0.1', port: 2441, username: 'test', password: '테스트pw', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(dir, 'kh.json')), askHostKey: async () => true });
  await f.open();
  let now = Date.now();
  const opts = { dir: path.join(dir, 'b'), seal: (s) => 'x' + s, unseal: (s) => s.slice(1), now: () => now };
  let b = new BackupStore(opts);
  const file = path.join(root, '설정.conf'), R = '/설정.conf';
  fs.writeFileSync(file, 'password=비밀\n');
  let id;
  await t('보관하고 되돌리기, 되돌리기 전 내용도 남음', async () => {
    id = (await b.capture(f, R, { reason: 'edit' })).id;
    fs.writeFileSync(file, 'v2\n');
    const r = await b.restore(f, id);
    assert.equal(fs.readFileSync(file, 'utf8'), 'password=비밀\n');
    assert.equal((await b.read(r.before.id)).toString(), 'v2\n');
  });
  await t('내용은 암호화되어 있음', () => { for (const n of fs.readdirSync(opts.dir)) assert(!fs.readFileSync(path.join(opts.dir, n)).includes(Buffer.from('비밀')), n); });
  await t('다시 켜도 열림, 화면용 목록에 암호화 값 없음', async () => { b = new BackupStore(opts); assert.equal((await b.read(id)).toString(), 'password=비밀\n'); assert(!('iv' in b.list({ path: R })[0])); });
  await t('없는 파일 / 큰 파일 / 끔 / force', async () => {
    assert.deepEqual(await b.capture(f, '/없음', {}), { existed: false });
    b.data.maxSize = 3; assert.equal((await b.capture(f, R, {})).skipped, 'size'); assert((await b.capture(f, R, { force: true, runId: 'r1' })).id); b.data.maxSize = 1e8;
    b.setSettings({ enabled: false }); assert.equal((await b.capture(f, R, {})).skipped, 'off'); assert.equal(b.list({ runId: 'r1' }).length, 1); b.setSettings({ enabled: true });
  });
  await t('다른 서버로는 되돌리지 않음', async () => { await assert.rejects(b.restore({ profile: { host: 'other' } }, id), /다른 서버/); });
  await t('손상된 백업은 서버에 쓰지 않음', async () => {
    const x = await b.capture(f, R, {}); fs.writeFileSync(b.blob(x.id), Buffer.alloc(20)); fs.writeFileSync(file, '그대로');
    await assert.rejects(b.restore(f, x.id), /손상/); assert.equal(fs.readFileSync(file, 'utf8'), '그대로');
  });
  await t('30일이 지나면 지움', async () => {
    now += 29 * DAY; assert.equal(b.prune(), 0); const keep = await b.capture(f, R, {}); now += 1.5 * DAY; assert(b.prune() > 0);
    assert.deepEqual(b.list().map((x) => x.id), [keep.id]); assert.deepEqual(fs.readdirSync(opts.dir).sort(), [keep.id + '.bin', 'index.json'].sort());
  });
  await t('열쇠를 못 풀면 새로 만들지 않고 알림', async () => { const c = new BackupStore({ ...opts, unseal: () => '' }); await assert.rejects(c.capture(f, R, {}), /열쇠/); });
  await indexSuite(f);
  f.close();
  const extra = [];
  // 서버와 폴더가 따로라서 한꺼번에 돌린다
  const ftp = await startFtp(extra);
  await Promise.all([hooks('SFTP', 'ssh', 2470, 'utf8', extra), hooks('SFTP EUC-KR', 'ssh', 2471, 'euc-kr', extra), ftp && hooks('FTP', 'ftp', 2472, 'utf8', extra)]);
  if (!ftp) console.log('  - FTP: python 의 pyftpdlib 가 없어 건너뜀');
  for (const fn of extra) await fn();
  for (const d of [root, dir]) fs.rmSync(d, { recursive: true, force: true });
  console.log(`\n${pass}개 통과, ${fail}개 실패`); process.exit(fail ? 1 : 0);
})();
