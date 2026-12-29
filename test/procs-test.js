'use strict';
/**
 * 실행 중인 스크립트: 무엇을 스크립트로 보는지, 겹친 것·딸린 것·시작한 곳, 멈추기, 출력 파일, sudo.
 * 시험 서버(2563)에서 진짜 셸 스크립트를 돌린다. 리눅스에서는 진짜 ps 로, 윈도우에서는 Git Bash 의 /proc 으로 (test/lib/fakebin).
 */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawn } = require('child_process');
require('../src/main/ssh2-patch');
const { startServer, shPath } = require('./sftp-server');
const { createRemoteFS } = require('../src/main/remotefs');
const { KnownHosts } = require('../src/main/ssh');
const P = require('../src/main/procs');
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rm-procs-'))), root = path.join(tmp, 'root'), work = path.join(root, '배치 폴더');
fs.mkdirSync(work, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log('  ✔ ' + n); } catch (e) { fail++; console.log('  ✘ ' + n + '\n' + e.stack); } };
const until = async (fn, ms = 15000) => { const s = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - s > ms) return null; await sleep(100); } };
const put = (n, s) => fs.writeFileSync(path.join(work, n), s);
const sudoLog = path.join(tmp, 'sudo.log'), env = { RM_SUDO: 'sudo비번', RM_SUDO_LOG: sudoLog, PATH: path.join(__dirname, 'lib', 'fakebin') + path.delimiter + process.env.PATH };

(async () => {
  await t('셸이 실행하는 파일만 스크립트로 본다', () => {
    const S = (s) => P.scriptOf(s.split(' '));
    assert.equal(S('/bin/bash /app/a.sh x y'), '/app/a.sh'); assert.equal(S('sh -x ./run'), './run'); assert.equal(S('/bin/ksh -o pipefail /a/b'), '/a/b'); assert.equal(S('bash --norc -- -이상.sh'), '-이상.sh');
    assert.equal(S('/usr/bin/ksh93 /a.ksh'), '/a.ksh'); assert.equal(S('busybox sh /a.sh'), '/a.sh'); assert.equal(S('-csh -f /a.csh'), '/a.csh');
    for (const x of ['vi test.sh', '-bash', 'bash -c /app/a.sh', 'sh -lc ls', 'bash -s', 'tail -f a.sh', 'python3 a.py', 'bash', 'grep .sh', '[bash] <defunct>', 'sshd: a@pts/0']) assert.equal(S(x), null, x);
    assert.equal(P.seconds('05:07'), 307); assert.equal(P.seconds('2-03:00:01'), 2 * 86400 + 10801); assert.equal(P.seconds('1:00:00'), 3600);
  });
  await t('갈라져 나온 자기 자신은 세지 않고, 시작한 곳을 찾는다', () => {
    const L = ['RMPS', 'uid=500(test) gid=500', '1 0 0 root 9-00:00:00 0.0 /sbin/init', '10 1 0 root 01:00 0.0 /usr/sbin/crond -n', '11 10 500 test 01:00 0.0 /bin/sh -c /b/daily.sh', '12 11 500 test 01:00 0.0 /bin/bash /b/daily.sh',
      '13 12 500 test 00:50 1.5 /bin/bash /b/daily.sh', '14 13 500 test 00:50 2,5 sqlplus -s /', '15 12 500 test 00:50 0.0 sh /b/step.sh', '20 1 0 root 01:00 0.0 sshd: test@pts/0', '21 20 500 test 01:00 0.0 -bash', '22 21 500 test 01:00 0.0 bash hand.sh',
      '30 1 0 root 01:00 0.0 /bin/sh /svc/start', '40 1 500 test 01:00 0.0 java -jar jenkins.war', '41 40 500 test 01:00 0.0 sh /j/build.sh', '50 21 500 test 00:01 0.0 vi daily.sh'];
    const { uid, procs } = P.parseList(L.join('\n')), rows = P.pickScripts(procs), by = (n) => P.startedBy(procs.get(n), procs, rows);
    assert.equal(uid, 500); assert.deepEqual([...rows.keys()], [12, 15, 22, 30, 41]); assert.deepEqual(P.kidsOf(12, procs).map((x) => x.pid), [13, 15, 14]);
    assert.equal(by(12).kind, 'cron'); assert.deepEqual(by(15), { kind: 'script', name: 'daily.sh', pid: 12 }); assert.equal(by(22).kind, 'ssh'); assert.equal(by(30).kind, 'gone'); assert.deepEqual(by(41), { kind: 'other', name: 'java' });
    assert.equal(procs.get(14).cpu, 2.5); assert.equal(P.parseList('This service allows sftp connections only.'), null);
  });

  await t('이름에 띄어쓰기가 있어도, 갈라져 나온 것과 그 사이 끝난 것을 세지 않는다', async () => {
    const out = ['RMPS 900\nuid=500(test)\n10 1 500 test 01:00 0.0 sh my job.sh\n11 10 500 test 00:00 0.0 sh my job.sh\n12 1 500 test 00:01 0.0 sh gone.sh\n900 1 500 test 00:00 0.0 sh list.sh\n',
      'P 10 77\nRMLINK\nlrwxrwxrwx 1 test test 0 Jan 1 00:00 /proc/10/cwd -> /b\nRMCMD\n==> /proc/10/cmdline <==\nsh\x01my job.sh\x01'];
    const r = await P.list({ _sh: async () => ({ out: out.shift(), err: '' }), fromRaw: (x) => x }); assert.deepEqual(r.map((x) => [x.pid, x.name, x.path, x.args, x.copies]), [[10, 'my job.sh', '/b/my job.sh', '', 1]]);
  });

  await t('도는 것이 없으면 오류가 아니라 빈 목록, 읽지 못하면 서버의 답을 알린다', async () => {
    const f = (out, err = '') => ({ _sh: async () => ({ out, err }), fromRaw: (x) => x });
    assert.deepEqual(await P.list(f('RMPS 558\nuid=500(test)\n558 1 500 test 00:00:00 0.5 sh -c ps\n559 558 500 test 00:00:00 0.0 ps -e\n')), []);
    await assert.rejects(P.list(f('RMPS 558\nuid=500(test)\n', 'ps: 권한 없음')), /읽을 수 없습니다[^]*서버의 답: ps: 권한 없음/);
  });

  startServer(2563, 'utf8', root, { sh: { env } });
  const f = createRemoteFS({ name: 's', host: '127.0.0.1', port: 2563, username: 'test', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(tmp, 'kh.json')), askHostKey: async () => true });
  await f.open();
  // 이름 끝의 -n: 함께 도는 gui-procs 가 이 스크립트들을 자기 것과 헷갈리지 않게 (같은 컴퓨터의 프로세스라 서로 보인다)
  put('daily-n.sh', '( while :; do sleep 60; done ) &\nwhile :; do echo 줄; sleep 60; done\n'); // 갈라져 나온 자기 자신이 하나 딸린다
  put('이름 띄움-n.sh', 'sleep 300\necho 다음 줄로 넘어감 > next.txt\n'); put('고집-n.sh', "trap '' TERM\nwhile :; do sleep 0.2; done\n"); put('root전용-n.sh', 'sleep 300\n'); put('금방-n.sh', 'while [ -f 잡기 ]; do sleep 0.2; done\n'); put('잡기', '');
  const kids = [], go = (n, ...a) => { const out = fs.openSync(path.join(work, n + '.log'), 'w'), c = spawn(shPath(), [n, ...a], { cwd: work, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, PATH: path.dirname(shPath()) + path.delimiter + process.env.PATH } }); fs.closeSync(out); kids.push(c); return c; };
  const list0 = P.list, slow = []; P.list = async (...a) => { const s = Date.now(), v = await list0(...a); slow.push(Date.now() - s); return v; };
  const find = async (n) => (await P.list(f)).filter((x) => x.name === n), gone = (c) => until(() => c.exitCode != null || c.signalCode != null);
  try {
    let two;
    await t('목록: 한글·띄어쓴 이름, 폴더, 인수, 출력 파일, 겹친 것', async () => {
      go('daily-n.sh', '1월'); go('daily-n.sh', '1월'); go('이름 띄움-n.sh', 'a b');
      two = await until(async () => { const r = await find('daily-n.sh'); return r.length === 2 && r.every((x) => x.kids.length) && r; });
      assert(two, JSON.stringify(await P.list(f))); assert(two.every((x) => x.own && x.copies === 2 && x.sameArgs && x.args === '1월' && /배치 폴더\/daily-n\.sh$/.test(x.path) && x.start), JSON.stringify(two));
      assert(two[0].logs.some((l) => /배치 폴더\/daily-n\.sh\.log$/.test(l.path)), JSON.stringify(two[0].logs)); assert(two[0].kids.every((k) => /^sleep/.test(k)), JSON.stringify(two[0].kids));
      const [b] = await find('이름 띄움-n.sh'); assert(b && b.copies === 1 && b.args === 'a b', JSON.stringify(b)); assert.deepEqual(b.kids.map((k) => k.replace('.exe', '')), ['sleep']);
      const light = (await P.list(f, true)).filter((x) => x.name === 'daily-n.sh'); assert.equal(light.length, 2); assert.equal(light[0].path, two[0].path);
    });
    await t('멈추기: 고른 것과 딸린 것만, 스크립트가 다음 줄로 넘어가지 않게', async () => {
      const r = await P.stop(f, two[0]); assert.equal(r.state, 'done', JSON.stringify(r)); assert(await until(async () => (await find('daily-n.sh')).length === 1)); assert.equal((await find('daily-n.sh'))[0].pid, two[1].pid);
      assert.equal((await P.stop(f, two[0])).state, 'gone');
      const [b] = await find('이름 띄움-n.sh'); assert.equal((await P.stop(f, b)).state, 'done'); assert(await gone(kids[2])); await sleep(300); assert(!fs.existsSync(path.join(work, 'next.txt')));
    });
    await t('번호가 같아도 시작 시각이나 명령이 다르면 멈추지 않는다', async () => {
      const [x] = await find('daily-n.sh'); assert.equal((await P.stop(f, { ...x, start: '1' })).state, 'gone'); assert.equal((await P.stop(f, { ...x, line: 'sh other.sh' })).state, 'gone'); assert.equal((await find('daily-n.sh')).length, 1);
      await assert.rejects(P.stop(f, { ...x, pid: '1; rm -rf /' }), /번호/); await assert.rejects(P.stop(f, { ...x, pid: 1 }), /번호/);
      assert.equal((await P.stop(f, x)).state, 'done');
    });
    await t('멈추라는 신호를 무시하면 알려 주고, 강제로 멈춘다', async () => {
      go('고집-n.sh'); const [x] = await until(async () => { const r = await find('고집-n.sh'); return r.length && r; });
      const r = await P.stop(f, x); assert.equal(r.state, 'left'); assert(r.left.includes('고집-n.sh'), JSON.stringify(r)); assert.equal((await P.stop(f, x, { force: true })).state, 'done'); assert(await until(async () => !(await find('고집-n.sh')).length));
    });
    await t('끝났는지 확인', async () => {
      go('금방-n.sh'); const [x] = await until(async () => { const r = await find('금방-n.sh'); return r.length && r; });
      assert.deepEqual(await P.alive(f, [x]), [x.pid]); assert.deepEqual(await P.alive(f, [{ ...x, start: '1' }]), []); fs.unlinkSync(path.join(work, '잡기')); assert(await until(async () => !(await P.alive(f, [x])).length, 20000));
    });
    await t('다른 계정 것: sudo 를 켜야 멈추고, 비밀번호는 명령에 적지 않는다', async () => {
      go('root전용-n.sh'); const [x] = await until(async () => { const r = await find('root전용-n.sh'); return r.length && r; });
      assert.equal(x.own, false); assert.equal(x.user, 'root'); assert.deepEqual(x.logs, []);
      await assert.rejects(P.stop(f, x), /sudo 사용을 켜면/); assert(!fs.existsSync(sudoLog), 'sudo 를 켜지 않았는데 실행함');
      assert.deepEqual(await P.stop(f, x, { sudo: true }), { state: 'password' }); assert.deepEqual(await P.stop(f, x, { sudo: true, password: '틀림' }), { state: 'password', wrong: true });
      const l = await P.logs(f, x, { sudo: true, password: 'sudo비번' }); assert(l.logs.some((y) => /root전용-n\.sh\.log$/.test(y.path)), JSON.stringify(l));
      env.RM_SUDO = 'none'; await assert.rejects(P.stop(f, x, { sudo: true }), /sudo 를 쓸 수 없습니다/); env.RM_SUDO = 'sudo비번';
      assert.equal((await P.stop(f, x, { sudo: true })).state, 'done'); // 이번 접속 동안은 다시 묻지 않는다
      assert(!/sudo비번|틀림/.test(fs.readFileSync(sudoLog, 'utf8')));
    });
  } finally {
    for (const x of await P.list(f).catch(() => [])) if (x.path.includes(path.basename(tmp))) await P.stop(f, x, { force: true, sudo: true, password: 'sudo비번' }).catch(() => {});
    for (const c of kids) if (c.exitCode == null) c.kill('SIGKILL');
  }
  await t('명령을 막아 둔 서버: 까닭을 알려 준다', async () => {
    startServer(2564, 'utf8', root, { noExec: true });
    const g = createRemoteFS({ name: 'n', host: '127.0.0.1', port: 2564, username: 'test', candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(tmp, 'kh2.json')), askHostKey: async () => true });
    await g.open(); await assert.rejects(P.list(g), /명령 실행/); g.close();
  });
  f.close();
  console.log(`    목록 읽기 ${slow.length}번, 보통 ${slow.sort((a, b) => a - b)[slow.length >> 1]}ms`);
  console.log(`통과 ${pass}, 실패 ${fail}`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  process.exit(fail ? 1 : 0);
})();
