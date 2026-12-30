'use strict';
/** 최근 바뀐 파일 (remotefs.recent): 기간, 로그·저장소 폴더 빼기, 새것부터, 한글 이름, 개수, 멈추기, -printf 가 없는 find */
require('../src/main/ssh2-patch');
const assert = require('assert'), os = require('os'), path = require('path'), fs = require('fs');
const { startServer } = require('./sftp-server'), { createRemoteFS } = require('../src/main/remotefs'), { KnownHosts } = require('../src/main/ssh');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-recent-')), root = path.join(TMP, 's'), MIN = 60000;
let n = 0, bad = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
const put = (p, ago, v = 'x') => { const f = path.join(root, p), at = new Date(Date.now() - ago * MIN); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); fs.utimesSync(f, at, at); };
put('app/a.jar', 5, '12345'); put('app/설정/운영 값.conf', 30); put('app/old.txt', 60 * 24 * 20); put('app/week.txt', 60 * 24 * 3); put('app/app.log', 1); put('app/app.log.1', 2); put('app/.git/index', 1); put('밖.txt', 1);
const mid = new Date(); mid.setHours(0, 0, 0, 0); const since0 = (Date.now() - mid) / MIN; put('app/yday.txt', since0 + 10);
startServer(2797, 'utf8', root, {});

(async () => {
  const f = createRemoteFS({ name: '시험', host: '127.0.0.1', port: 2797, username: 'test', encoding: 'auto', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(TMP, 'k.json')), askHostKey: async () => true }); await f.open();
  const names = async (o) => (await f.recent('/app', o)).files.map((x) => x.name).join();
  await t('1시간: 새것부터, 로그와 .git 은 빼고, 그 폴더 아래만', async () => {
    const r = await f.recent('/app', { since: '60' }); assert.deepEqual(r.files.map((x) => [x.path, x.dir, x.size]), [['/app/a.jar', '/app', 5], ['/app/설정/운영 값.conf', '/app/설정', 1]]);
    assert(Math.abs(r.files[0].mtime - (Date.now() - 5 * MIN)) < 60000); assert(r.files[0].owner); assert.deepEqual([r.total, r.cut, r.denied], [2, false, 0]);
  });
  await t('로그도', async () => { assert.equal(await names({ since: '60', logs: true }), 'app.log,app.log.1,a.jar,운영 값.conf'); });
  await t('오늘 · 어제부터 · 7일', async () => { const d0 = await names({ since: 'd0' }), d1 = await names({ since: 'd1' }); assert(!/yday/.test(d0), d0); assert(/yday/.test(d1) && !/week/.test(d1), d1); assert(/week/.test(await names({ since: '10080' }))); assert(!/old/.test(await names({ since: '10080' }))); });
  await t('500개까지만, 모두 몇 개인지는 알림', async () => { for (let i = 0; i < 30; i++) put(`many/f${i}`, i); const r = await f.recent('/many', { since: '60', max: 10 }); assert.equal(r.files.map((x) => x.name).join(), Array.from({ length: 10 }, (_, i) => 'f' + i).join()); assert.equal(r.total, 30); });
  await t('없는 폴더와 이상한 기간은 오류', async () => { await assert.rejects(f.recent('/none', {}), /열 수 없습니다/); await assert.rejects(f.recent('/app', { since: '1; rm' }), /기간/); });
  await t('-printf 가 없는 find: 이름만 받아 시각과 크기를 물어본다', async () => { const sh = f._sh; f._sh = (s, ...a) => sh.call(f, s.replace('-prune -printf x', '-prune -nope'), ...a); try { const r = await f.recent('/app', { since: '60' }); assert.deepEqual(r.files.map((x) => [x.path, x.size]), [['/app/a.jar', 5], ['/app/설정/운영 값.conf', 1]]); } finally { f._sh = sh; } });
  await t('시간이 다 되면 서버의 find 도 멈추고 그때까지 찾은 것을 준다', async () => { const sh = f._sh; f._sh = (s, ...a) => sh.call(f, s.replace(/find \. -xdev/, 'find() { command find "$@"; exec sleep 20; }; find . -xdev'), ...a); const at = Date.now(); try { const r = await f.recent('/app', { since: '60', ms: 1500 }); assert.equal(r.cut, true); assert.equal(r.files.length, 2); assert(Date.now() - at < 8000, String(Date.now() - at)); } finally { f._sh = sh; } });
  f.close(); console.log(`\n통과 ${n}, 실패 ${bad}`); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }); process.exit(bad ? 1 : 0);
})();
