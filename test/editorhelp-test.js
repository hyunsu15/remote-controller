'use strict';
/** 내장 편집기의 메인 쪽 덧붙임: 임시 보관(drafts.js), 서버에서 실행(editrun.js). 시험 서버(2562)는 스스로 띄움 */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { startServer } = require('./sftp-server');
const { createRemoteFS } = require('../src/main/remotefs');
const { KnownHosts } = require('../src/main/ssh');
const { DraftStore } = require('../src/main/drafts');
const { startRun } = require('../src/main/editrun');
const PORT = 2562, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-edh-')), root = path.join(tmp, 'root');
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log(`  ✔ ${n}`); } catch (e) { fail++; console.log(`  ✘ ${n}\n${e.stack}`); } };

(async () => {
  let now = Date.now();
  const flip = (s) => [...s].reverse().join(''), dir = path.join(tmp, 'drafts');
  const open = () => new DraftStore({ dir, seal: flip, unseal: flip, now: () => now });
  const d = { profileId: 'a', path: '/srv/비밀.sh', name: '비밀.sh', text: 'PASSWORD=아주비밀\n', base: '3.1' };
  await t('임시 보관: 다시 켜도 그대로, 디스크에는 읽을 수 없게', async () => {
    await open().save(d);
    const g = await open().get('a', d.path);
    assert.equal(g.text, d.text); assert.equal(g.base, '3.1');
    for (const f of fs.readdirSync(dir)) { const raw = fs.readFileSync(path.join(dir, f)); assert(!raw.includes('PASSWORD') && !raw.includes(Buffer.from('비밀')), f); assert(!f.includes('비밀')); }
    const l = await open().list();
    assert.deepEqual([l.length, l[0].name, 'text' in l[0]], [1, '비밀.sh', false]);
  });
  await t('임시 보관: 지우기, 30일 지난 것·깨진 것은 저절로 없어짐', async () => {
    const s = open();
    await s.save({ ...d, path: '/b', name: 'b' }); await s.drop('a', d.path);
    assert.equal(await s.get('a', d.path), null);
    assert.deepEqual((await s.list()).map((x) => x.name), ['b']);
    now += 31 * 86400e3; await s.save({ ...d, path: '/c', name: 'c' });
    fs.writeFileSync(path.join(dir, 'f'.repeat(32) + '.bin'), 'x');
    assert.deepEqual((await open().list()).map((x) => x.name), ['c']);
    await s.clear(); assert.equal((await open().list()).length, 0);
  });

  fs.mkdirSync(path.join(root, '한글 폴더'), { recursive: true });
  fs.writeFileSync(path.join(root, '한글 폴더', 'a.txt'), 'x\n');
  const srv = startServer(PORT, 'utf8', root, {});
  const rfs = createRemoteFS({ protocol: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', encoding: 'utf8', password: '테스트pw', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(tmp, 'kh.json')), askHostKey: async () => true });
  await rfs.open();
  const run = async (cmd, dir = '/한글 폴더') => { let out = ''; const r = startRun(rfs, dir, cmd, (s) => { out += s; }); return { ...await r.done, out }; };
  await t('실행: 파일의 폴더에서, 오류 출력도 함께, 종료 코드 그대로', async () => {
    const r = await run(`ls; echo "따옴표 'x' \\"y\\" $((1+2))"; echo oops >&2; exit 3`);
    assert.equal(r.code, 3); assert.equal(r.stopped, false);
    assert.match(r.out, /a\.txt/); assert.match(r.out, /따옴표 'x' "y" 3/); assert.match(r.out, /oops/); assert(!/RMRUN/.test(r.out), r.out);
  });
  await t('실행: 여러 줄 명령, 없는 명령', async () => {
    assert.match((await run('echo 하나\necho 둘')).out, /하나\n둘/);
    assert.equal((await run('이런명령은없다')).code, 127);
  });
  await t('실행: 멈추기', async () => {
    let out = ''; const r = startRun(rfs, '/', 'echo 시작; sleep 30; echo 끝', (s) => { out += s; }), t0 = Date.now();
    while (!/시작/.test(out) && Date.now() - t0 < 10000) await new Promise((x) => setTimeout(x, 20));
    r.stop();
    const v = await r.done;
    assert(v.stopped && Date.now() - t0 < 12000 && !/끝/.test(out), JSON.stringify([v, out]));
  });
  try { rfs.close(); } catch (_) {}
  try { srv && srv.close && srv.close(); } catch (_) {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  console.log(`통과 ${pass}, 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
