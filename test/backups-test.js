'use strict';
/** 서버 파일 되돌리기의 저장소 (backups.js). 시험 SFTP 서버(2441)는 스스로 띄운다 */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
require('../src/main/ssh2-patch');
const { startServer } = require('./sftp-server');
const { createRemoteFS } = require('../src/main/remotefs');
const { KnownHosts } = require('../src/main/ssh');
const { BackupStore } = require('../src/main/backups');
const DAY = 86400000;
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const root = mk('rm-bakroot-'), dir = mk('rm-bak-');
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log('  ✔ ' + n); } catch (e) { fail++; console.log('  ✘ ' + n + '\n' + e.stack); } };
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
  f.close();
  for (const d of [root, dir]) fs.rmSync(d, { recursive: true, force: true });
  console.log(`\n${pass}개 통과, ${fail}개 실패`); process.exit(fail ? 1 : 0);
})();
