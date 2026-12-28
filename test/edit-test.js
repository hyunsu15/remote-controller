'use strict';
/** 서버 파일 열어서 고치기 (editor.js). SFTP 서버는 스스로 띄우고, FTP 는 test/ftp-server.py 가 떠 있을 때만 */
const S = require('./lib/servers');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), assert = require('assert');
const { startServer } = require('./sftp-server');
const { createRemoteFS } = require('../src/main/remotefs');
const { RemoteEdits } = require('../src/main/editor');
const { KnownHosts } = require('../src/main/ssh');
const iconv = require('iconv-lite');
const PASS = '테스트pw', FTP = S.port(2121);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-edit-'));
const ctx = { knownHosts: new KnownHosts(path.join(root, '..', path.basename(root) + '-kh.json')), askHostKey: async () => true };
let pass = 0, fail = 0;

async function suite(label, prof, dir, rdir) {
  const t = async (n, fn) => { try { await fn(); pass++; console.log(`  ✔ ${label}: ${n}`); } catch (e) { fail++; console.log(`  ✘ ${label}: ${n}\n${e.stack}`); } };
  const sessions = new Map(), notes = [], asks = [];
  let answer = false, seq = 0;
  const ed = new RemoteEdits({ sessions, send: (_c, n) => notes.push(n), alert() {}, ask: async (i) => { asks.push(i); return typeof answer === 'function' ? answer() : answer; } });
  const connect = async () => { const f = createRemoteFS({ ...prof, password: PASS, candidates: [{ key: null, password: PASS }] }, ctx); await f.open(); const id = 's' + (++seq); f.onClose = () => ed.onClosed(id); sessions.set(id, f); ed.onOpened(id); return id; };
  const drop = async (id) => { const f = sessions.get(id); f.close(); f.closed = true; ed.onClosed(id); await sleep(50); };
  const until = async (fn, ms = 20000) => { const s = Date.now(); while (Date.now() - s < ms) { if (fn()) return true; await sleep(30); } return false; };
  const idle = () => until(() => ![...ed.map.values()].some((e) => e.busy)); // 서버 파일은 바뀌었어도 그 뒤에 기준을 다시 재는 일이 남아 있을 수 있다
  const file = path.join(dir, '설정.txt'), rfile = rdir + '/설정.txt';
  const read = () => fs.readFileSync(file, 'utf8');
  const change = (s) => { fs.writeFileSync(file, s); const d = new Date(Date.now() + 5000 + seq * 1000); fs.utimesSync(file, d, d); };
  const last = () => (notes[notes.length - 1] || {});
  fs.writeFileSync(file, 'v1\n');
  let id = await connect(); await sessions.get(id).list(rdir);
  const { local } = await ed.open(id, rfile, 0, null);

  await t('저장하면 묻지 않고 올라감 (두 번)', async () => {
    fs.writeFileSync(local, 'v2\n'); assert(await until(() => read() === 'v2\n')); await until(() => last().type === 'ok'); await sleep(50); await idle();
    fs.writeFileSync(local, 'v3 더 길게\n'); assert(await until(() => read() === 'v3 더 길게\n')); assert.equal(asks.length, 0); await sleep(50); await idle();
  });
  await t('서버 파일이 바뀌었으면 묻고, 거절하면 그대로', async () => {
    change('다른 사람\n'); fs.writeFileSync(local, 'v4\n'); assert(await until(() => asks.length === 1)); await sleep(400);
    assert.equal(read(), '다른 사람\n'); assert.equal(asks[0].gone, false); assert.deepEqual(ed.summary().unsent, ['설정.txt']);
  });
  await t('올리지 않은 수정이 있으면 새로 받아 덮지 않음', async () => {
    assert.equal((await ed.open(id, rfile, 0, null)).unsent, true); assert.equal(fs.readFileSync(local, 'utf8'), 'v4\n');
  });
  await t('묻는 동안 또 저장하면 마지막 내용이 한 번만 올라감', async () => {
    answer = async () => { fs.writeFileSync(local, 'v6 마지막\n'); await sleep(900); return true; };
    fs.writeFileSync(local, 'v5\n'); assert(await until(() => read() === 'v6 마지막\n')); await sleep(1000); assert.equal(asks.length, 2); assert.deepEqual(ed.summary().unsent, []); answer = false;
  });
  await t('끊긴 동안 저장 → 알림, 다시 연결되면 이어서 올라감', async () => {
    await drop(id); fs.writeFileSync(local, 'v7 끊긴 동안\n'); assert(await until(() => /아직 서버에 올리지 못했습니다/.test(last().text))); assert.equal(read(), 'v6 마지막\n');
    id = await connect(); assert(await until(() => read() === 'v7 끊긴 동안\n')); assert.equal(asks.length, 2); await sleep(50); await idle();
  });
  await t('끊긴 동안 서버도 바뀌었으면 다시 연결될 때 물음', async () => {
    await drop(id); fs.writeFileSync(local, 'v8\n'); await until(() => /못했습니다/.test(last().text)); change('서버도 바뀜\n');
    id = await connect(); assert(await until(() => asks.length === 3)); await sleep(50); await idle(); assert.equal(read(), '서버도 바뀜\n');
  });
  await t('같은 서버의 다른 연결이 있으면 그쪽으로', async () => {
    await ed.open(id, rfile, 0, null, true); const id2 = await connect(); assert.deepEqual(ed.affected(id, prof), []); await drop(id);
    fs.writeFileSync(local, 'v9 다른 연결\n'); assert(await until(() => read() === 'v9 다른 연결\n')); assert.deepEqual(ed.affected(id2, prof), ['설정.txt']); id = id2; await sleep(50); await idle();
  });
  await t('다른 서버 연결로는 올리지 않음', async () => {
    await drop(id); const other = { profile: { ...prof, host: 'localhost' }, closed: false }; sessions.set('x', other); ed.onOpened('x');
    fs.writeFileSync(local, 'v10\n'); await until(() => /못했습니다/.test(last().text)); assert.equal(read(), 'v9 다른 연결\n'); sessions.delete('x');
    id = await connect(); assert(await until(() => read() === 'v10\n')); await sleep(50); await idle();
  });
  await t('서버에서 지워졌으면 묻고 다시 만듦', async () => {
    fs.unlinkSync(file); answer = true; const n = asks.length; fs.writeFileSync(local, 'v11\n'); assert(await until(() => fs.existsSync(file) && read() === 'v11\n')); assert.equal(asks[n].gone, true); await sleep(50); await idle();
  });
  await t('EUC-KR 변환해서 고치기도 그대로', async () => {
    fs.writeFileSync(file, iconv.encode('한글\n', 'cp949')); const r = await ed.open(id, rfile, 0, { remote: 'euc-kr', local: 'utf8' });
    assert.equal(r.converted, true); assert.equal(fs.readFileSync(r.local, 'utf8'), '한글\n');
    fs.writeFileSync(r.local, '한글 고침\n'); assert(await until(() => iconv.decode(fs.readFileSync(file), 'cp949') === '한글 고침\n'));
  });
  ed.stopAll(); await sleep(50); await idle(); await drop(id); try { fs.unlinkSync(file); } catch (_) {}
}
const up = (port) => new Promise((r) => { const s = net.connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
(async () => {
  startServer(2421, 'utf8', root, {});
  const ftpDir = S.dir('ftp-utf8', 'edit-test');
  const jobs = [suite('SFTP', { protocol: 'ssh', host: '127.0.0.1', port: 2421, username: 'test', encoding: 'auto' }, root, '')];
  if (await up(FTP)) { fs.mkdirSync(ftpDir, { recursive: true }); jobs.push(suite('FTP', { protocol: 'ftp', host: '127.0.0.1', port: FTP, username: 'test', encoding: 'auto' }, ftpDir, '/edit-test')); } else console.log('FTP: 시험 서버가 없어 건너뜀');
  try { await Promise.all(jobs); } finally { fs.rmSync(ftpDir, { recursive: true, force: true }); }
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n통과 ${pass}, 실패 ${fail}`); process.exit(fail ? 1 : 0);
})();
