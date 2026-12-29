'use strict';
/**
 * 터미널과 파일이 SSH 연결을 같이 쓰기, 함께 보내는 수 줄이기, 내 PC 함께 복사, 로그 모아 보내기 (앱 없이).  node test/share-test.js
 */
const { startServer, USER, PASS } = require('./sftp-server'); // ssh2 를 고쳐 읽으므로 맨 먼저
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createRemoteFS } = require('../src/main/remotefs');
const { KnownHosts, TerminalSession } = require('../src/main/ssh');
const { TransferManager } = require('../src/main/transfer');
const { TailSession } = require('../src/main/tail');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-share-')), root = path.join(TMP, 'root');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (fn()) return; throw new Error('기다리던 일이 없음: ' + fn); };
let n = 0, bad = 0;
async function t(name, fn) { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n     ' + e.stack.split('\n').slice(0, 14).join('\n     ')); } }

const W = {};
const serve = (port, opts) => { W[port] = { ok: 0, bad: 0, clients: new Set() }; startServer(port, 'utf8', root, { ...opts, watch: W[port] }); };
serve(2661, {}); serve(2662, { oneChannel: true }); serve(2663, { maxOpen: 8 });

const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'known.json')), askHostKey: async () => true };
const prof = (port) => ({ id: 'p' + port, protocol: 'ssh', host: '127.0.0.1', port, username: USER, password: PASS, encoding: 'utf8' });
const term = async (port) => { const said = [], x = new TerminalSession('t', prof(port), (ch, _id, ...a) => said.push([ch, ...a])); await x.open(ctx, 80, 24); x.said = said; return x; };
const files = async (port, shared) => { const f = createRemoteFS(prof(port), { ...ctx, shared }); await f.open(); return f; };
const folder = (name, count, size = 100) => { const d = path.join(TMP, name); fs.mkdirSync(d); for (let i = 0; i < count; i++) fs.writeFileSync(path.join(d, `f${i}.txt`), `${i}`.padEnd(size, '.')); return d; };
const manager = (send) => { const tm = new TransferManager(send || (() => {})); tm.setPolicy('overwrite'); return tm; };
const over = async (tm, ids) => { await until(() => tm.list().filter((j) => ids.includes(j.id)).every((j) => !['queued', 'running'].includes(j.status)), 20000); return tm.list().filter((j) => ids.includes(j.id)); };

(async () => {
  await sleep(100);
  await t('파일은 터미널의 연결을 같이 쓰고, 터미널이 끝나도 끊기지 않음', async () => {
    const a = await term(2661), f = await files(2661, a.conn);
    assert.strictEqual(W[2661].ok, 1); assert.ok(f.shared);
    let gone = false; f.onClose = () => { gone = true; };
    a.close(); await sleep(200);
    assert.ok(!gone && !f.closed); fs.writeFileSync(path.join(root, '남음.txt'), '1'); assert.ok((await f.list('/')).some((x) => x.name === '남음.txt'));
    f.close(); await until(() => !W[2661].clients.size); // 마지막까지 쓰던 쪽이 놓으면 끊는다
  });
  await t('파일을 닫아도 터미널은 그대로', async () => {
    const a = await term(2661), f = await files(2661, a.conn); f.close(); f.close(); await sleep(200);
    assert.strictEqual(W[2661].clients.size, 1); a.said.length = 0; a.write('echo 살아있음\r'); await until(() => a.said.some(([ch, s]) => ch === 'term:data' && s.includes('살아있음')));
    a.close(); await until(() => !W[2661].clients.size);
  });
  await t('연결이 끊기면 둘 다 알게 됨', async () => {
    const a = await term(2661), f = await files(2661, a.conn); let gone = 0; f.onClose = () => gone++;
    for (const c of W[2661].clients) c.end(); await until(() => gone === 1 && a.said.some(([ch, , why]) => ch === 'term:exit' && why === 'lost'));
  });
  await t('통로를 하나만 허용하는 서버: 따로 연결', async () => {
    const a = await term(2662), f = await files(2662, a.conn); assert.ok(!f.shared); assert.strictEqual(W[2662].ok, 2); await f.list('/');
    a.close(); f.close(); await until(() => !W[2662].clients.size);
  });
  await t('많이 보낼 때만 보내는 연결을 따로 열고, 닫으면 함께 끊음', async () => {
    const a = await term(2661), f = await files(2661, a.conn), was = W[2661].ok, tm = manager();
    fs.writeFileSync(path.join(TMP, 'small'), 'x'); fs.writeFileSync(path.join(TMP, 'big'), Buffer.alloc(3 << 20, 7));
    const up = (name, size) => over(tm, tm.enqueue(f, { sessId: 's', direction: 'up', items: [{ name, path: path.join(TMP, name), isDir: false, size, mtime: 1e12 }], destDir: '/' }));
    assert.strictEqual((await up('small', 1))[0].status, 'done'); assert.strictEqual(W[2661].ok, was);
    assert.strictEqual((await up('big', 3 << 20))[0].status, 'done'); assert.strictEqual(W[2661].ok, was + 1); assert.strictEqual(fs.statSync(path.join(root, 'big')).size, 3 << 20);
    f.close(); a.close(); await until(() => !W[2661].clients.size);
  });
  await t('작은 파일은 16개까지 함께, 거절하는 서버에서는 8개로 줄여 모두 보냄', async () => {
    const d = folder('many', 120);
    for (const [port, most] of [[2661, 16], [2663, 8]]) {
      fs.rmSync(path.join(root, 'many'), { recursive: true, force: true }); W[port].most = 0;
      const f = await files(port), tm = manager(), [j] = await over(tm, tm.enqueue(f, { sessId: 's', direction: 'up', items: [{ name: 'many', path: d, isDir: true }], destDir: '/' }));
      assert.strictEqual(j.status, 'done', j.error); assert.strictEqual(f.parallel, most); if (port === 2661) assert.ok(W[port].most > 8, '함께 연 수 ' + W[port].most);
      for (let i = 0; i < 120; i++) assert.strictEqual(fs.readFileSync(path.join(root, 'many', `f${i}.txt`), 'utf8'), `${i}`.padEnd(100, '.'));
      const back = path.join(TMP, 'back' + port); fs.mkdirSync(back); f.parallel = 16;
      const [k] = await over(tm, tm.enqueue(f, { sessId: 's', direction: 'down', items: [{ name: 'many', path: '/many', isDir: true }], destDir: back }));
      assert.strictEqual(k.status, 'done', k.error); assert.strictEqual(k.doneBytes, 12000); assert.strictEqual(fs.readFileSync(path.join(back, 'many', 'f77.txt'), 'utf8'), '77'.padEnd(100, '.')); f.close();
    }
  });
  await t('작은 파일 받기: 목록을 본 뒤 커졌거나 줄었어도 지금 내용 그대로', async () => {
    const f = await files(2661), to = path.join(TMP, 'one'); fs.writeFileSync(path.join(root, 'one'), 'abcdef');
    for (const size of [6, 3, 50, 0]) { await f.download('/one', to, null, 1e12, 0, size); assert.strictEqual(fs.readFileSync(to, 'utf8'), 'abcdef'); assert.strictEqual(fs.statSync(to).mtimeMs, 1e12); }
    await assert.rejects(f.download('/없음', to, null, 0, 0, 5), /없습니다/); f.close();
  });
  await t('내 PC 복사: 함께 해도 내용·진행률·되돌리기가 맞음', async () => {
    const d = folder('pc', 60), to = path.join(TMP, 'pc-to'); fs.mkdirSync(to); let now = 0, most = 0; const real = fs.promises.copyFile;
    fs.promises.copyFile = async (...a) => { most = Math.max(most, ++now); await sleep(3); try { return await real(...a); } finally { now--; } };
    try {
      const tm = manager(), ids = tm.enqueueLocal({ items: [{ name: 'pc', path: d, isDir: true }], destDir: to }), [j] = await over(tm, ids);
      assert.strictEqual(j.status, 'done', j.error); assert.strictEqual(most, 4); assert.deepStrictEqual([j.filesDone, j.doneBytes, j.totalBytes], [60, 6000, 6000]); assert.strictEqual(fs.readFileSync(path.join(to, 'pc', 'f9.txt'), 'utf8'), '9'.padEnd(100, '.'));
      fs.promises.copyFile = async (a, b) => { if (/f30\.txt$/.test(a)) throw Object.assign(new Error('x'), { code: 'EACCES' }); await sleep(2); return real(a, b); };
      const to2 = path.join(TMP, 'pc-to2'); fs.mkdirSync(path.join(to2, 'pc'), { recursive: true }); // 있던 폴더: 파일마다 기록한다
      const ids2 = tm.enqueueLocal({ items: [{ name: 'pc', path: d, isDir: true }], destDir: to2 }), [k] = await over(tm, ids2);
      assert.strictEqual(k.status, 'error'); assert.match(k.error, /권한/); assert.strictEqual(tm.jobs.get(ids2[0]).undo.created.length, fs.readdirSync(path.join(to2, 'pc')).length); // 만든 것은 모두 기록
    } finally { fs.promises.copyFile = real; }
  });
  await t('내 PC 이동: 함께 옮기고 되돌림', async () => {
    const d = folder('mv', 40), to = path.join(TMP, 'mv-to'); fs.mkdirSync(path.join(to, 'mv'), { recursive: true }); const tm = manager();
    const ids = tm.enqueueLocal({ move: true, items: [{ name: 'mv', path: d, isDir: true }], destDir: to }), [j] = await over(tm, ids);
    assert.strictEqual(j.status, 'done', j.error); assert.strictEqual(fs.readdirSync(path.join(to, 'mv')).length, 40); assert.ok(!fs.existsSync(d));
    await tm.undo(ids); assert.strictEqual(fs.readdirSync(d).length, 40);
  });
  await t('로그: 빠르게 와도 몇 번에 모아 순서대로, 끝나기 전에 모두', async () => {
    const got = [], x = new TailSession('a', prof(2661), '/l', { lines: 0, encoding: 'utf8' }, (ch, _id, s) => got.push([ch, s]));
    let all = ''; for (let i = 0; i < 300; i++) { all += `줄${i}\n`; x.push(Buffer.from(`줄${i}\n`)); if (i % 50 === 0) await sleep(5); }
    x.info('알림'); x.push(Buffer.from('마지막\n')); x.end('끝');
    const data = got.filter(([ch]) => ch === 'tail:data'); assert.strictEqual(data.map(([, s]) => s).join(''), all + '마지막\n'); assert.ok(data.length < 10, data.length + '번');
    assert.deepStrictEqual(got.slice(-3).map(([ch]) => ch), ['tail:info', 'tail:data', 'tail:end']);
  });

  console.log(`\n통과 ${n}, 실패 ${bad}`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
setTimeout(() => { console.log('  ✘ 시간 초과'); process.exit(1); }, 60000).unref();
