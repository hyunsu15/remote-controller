'use strict';
/**
 * 배포 도우미 (@local @upload @backup @check @log, 한 서버씩, 되돌리기)
 *   node test/deploy-test.js   — 시험 서버(2510: UTF-8, 2511: UTF-8, 2512: EUC-KR)와 폴더는 스스로 만든다
 */
require('../src/main/ssh2-patch');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { startServer } = require('./sftp-server');
const { KnownHosts, TerminalSession } = require('../src/main/ssh');
const { Automation, makeResolver, asksOf, parseSteps, ScriptStore } = require('../src/main/scripts');
const { Scheduler } = require('../src/main/scheduler');
const { BackupStore } = require('../src/main/backups');
const { DeployRuns } = require('../src/main/deploy');
const { localRules, isLocalAnswer } = require('../src/main/deploysteps');
const { settled } = require('../src/main/localterm');

const PASS = '테스트pw', DAY = 86400000;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-dep-'));
const L = path.join(TMP, '내 PC'), roots = { a: path.join(TMP, 'a'), b: path.join(TMP, 'b'), k: path.join(TMP, 'k') };
for (const d of [L, ...Object.values(roots)]) fs.mkdirSync(d);
const put = (r, p, s) => { const f = path.join(roots[r] || r, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const get = (r, p) => { try { return fs.readFileSync(path.join(roots[r] || r, p), 'utf8'); } catch (_) { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log('  ✔ ' + n); } catch (e) { fail++; console.log('  ✘ ' + n + '\n     ' + (e.stack || e).split('\n').slice(0, 14).join('\n     ')); } };

const onCmd = { a: null, b: null };
const watch = { a: { ok: 0, bad: 0, clients: new Set() }, b: { ok: 0, bad: 0, clients: new Set() } };
startServer(2510, 'utf8', roots.a, { watch: watch.a, onCmd: (c) => onCmd.a && onCmd.a(c) });
startServer(2511, 'utf8', roots.b, { watch: watch.b, onCmd: (c) => onCmd.b && onCmd.b(c) });
startServer(2512, 'euc-kr', roots.k);

let now = Date.now();
const P = (id, name, port, encoding = 'auto') => ({ id, name, host: '127.0.0.1', port, protocol: 'ssh', username: 'test', password: PASS, encoding, candidates: [{ key: 'profile', password: PASS }] });
const profiles = { a: P('a', '웹1', 2510), b: P('b', '웹2', 2511), k: P('k', '한글', 2512, 'euc-kr'), down: P('down', '꺼짐', 2519) };
const store = { getFull: (id) => { if (!profiles[id]) throw new Error('없음'); return JSON.parse(JSON.stringify(profiles[id])); } };
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => { throw new Error('대화상자가 뜨면 안 됨'); } };
const bakOpts = { dir: path.join(TMP, 'backups'), seal: (s) => 'x' + s, unseal: (s) => s.slice(1), now: () => now };
const backups = new BackupStore(bakOpts);
const sent = [];
const mkRuns = (o = {}) => new DeployRuns({ dir: path.join(TMP, 'deploys'), backups, store, sshCtx: () => ({ ...ctx, askHostKey: async ({ previous }) => !previous }), send: (ch, x) => sent.push([ch, x]), pollMs: 100, ...o });
let runs = mkRuns();
const scriptStore = { items: [], list() { return this.items; }, persist() {} };
const mkSched = (d = runs) => new Scheduler({ scriptStore, store, sshCtx: () => ({ ...ctx }), logFile: path.join(TMP, 'slog.json'), deploys: d });
let seq = 0;
/** 예약 실행과 똑같은 경로(백그라운드)로 실행 */
const deploy = async (content, targets = ['a'], extra = {}, d = runs) => {
  const sc = { id: 's' + ++seq, name: '배포' + seq, kind: 'remote', useDefault: true, responders: [], content, targets, idleMs: 60, ...extra };
  const e = await mkSched(d).run(sc, 'schedule');
  return { e, run: e.deployId ? d.runs.get(e.deployId) : null, view: d.list(sc.id)[0] };
};
const undo = async (run, pids, choose = (f) => f.act === 'restore' || f.act === 'delete') => {
  const plan = await runs.plan(run.id, pids);
  const res = await runs.rollback(plan.id, Object.fromEntries(plan.servers.map((s) => [s.pid, s.files.filter(choose).map((f) => f.path)])));
  return { plan, res };
};

(async () => {
  const war = path.join(L, '앱 v2.war');
  put(L, '앱 v2.war', 'WAR v2 '.repeat(20000));

  console.log('\n[문법]');
  await t('잘못된 줄은 줄 번호와 함께, 접속하기 전에', async () => {
    const bad = {
      '@upload C:/x': /2번째 줄: => 가 없습니다/, '@upload => /b': /2번째 줄: 내 PC 경로가 없/, '@upload 상대/경로 => /b': /2번째 줄: 내 PC 경로는 전체 경로/,
      '@upload C:/x => opt/b': /2번째 줄: 서버 경로는/, '@upload C:/{password} => /b': /2번째 줄: 경로에는 비밀번호/, '@backup': /2번째 줄/, '@backup /opt/': /2번째 줄: 폴더는/,
      '@check': /2번째 줄: 실행할 명령/, '@log /a.log': /2번째 줄: => 가/, '@log /a.log => !! x': /2번째 줄: 기다릴 성공/, '@log /a.log => x !!': /2번째 줄: !! 뒤에/, '@uplod a => b': /2번째 줄: 알 수 없는/,
    };
    const n = watch.a.ok;
    for (const [l, re] of Object.entries(bad)) {
      if (process.platform !== 'win32') { if (/C:/.test(l)) continue; }
      assert.throws(() => parseSteps('ls\n' + l), re, l);
      const { e, run } = await deploy('ls\n' + l);
      assert(!run && e.status === 'error' && re.test(e.runs[0].message), e.runs[0].message);
    }
    assert.equal(watch.a.ok, n, '접속하지 않음');
  });
  await t('빈칸·한글·따옴표 경로, 성공/실패 패턴', () => {
    const [u, q, l, l2, c] = parseSteps(`@upload ${war} => /opt/내 앱/a b.war\n  @UPLOAD "${war}" => "/opt/a b"\n@log /l/앱 로그.log => 시작 => 됨 !! ERROR|오류\n@log ~/a.log => ok!!\n@check test a => b`);
    assert.deepEqual([u.t, u.local, u.remote, u.line], ['upload', war, '/opt/내 앱/a b.war', 1]);
    assert.deepEqual([q.local, q.remote, q.line], [war, '/opt/a b', 2]);
    assert.deepEqual([l.remote, l.ok, l.fail], ['/l/앱 로그.log', '시작 => 됨', 'ERROR|오류']);
    assert.deepEqual([l2.remote, l2.ok, l2.fail], ['~/a.log', 'ok!!', '']);
    assert.equal(c.arg, 'test a => b');
  });
  await t('예전 문법은 전과 똑같이 읽음', () => {
    const src = '# c\n@expect (?i)password.*: => {password}\n@wait 완료\n@send a\n@type b\n@sleep 0.1\n@timeout 5\n@key ctrl-c\n@echo 안녕\n@prompt SQL>\n@idle 1\n  ls -al  \necho @upload x => y';
    assert.deepEqual(parseSteps(src), [
      { t: 'expect', pattern: '(?i)password.*:', response: '{password}', line: 2 }, { t: 'wait', arg: '완료', line: 3 }, { t: 'send', arg: 'a', line: 4 }, { t: 'type', arg: 'b', line: 5 },
      { t: 'sleep', arg: '0.1', line: 6 }, { t: 'timeout', arg: '5', line: 7 }, { t: 'key', arg: 'ctrl-c', line: 8 }, { t: 'echo', arg: '안녕', line: 9 }, { t: 'prompt', arg: 'SQL>', line: 10 },
      { t: 'idle', arg: '1', line: 11 }, { t: 'cmd', arg: '  ls -al', line: 12 }, { t: 'cmd', arg: 'echo @upload x => y', line: 13 }]);
  });
  await t('예제는 처음 쓰는 사람에게만, 문법이 맞고, 있던 목록은 그대로', () => {
    const f = path.join(TMP, 'scripts.json');
    const fresh = new ScriptStore(f).list().find((x) => /@upload/.test(x.content));
    assert(parseSteps(fresh.content).some((s) => s.t === 'log'));
    const ex = new ScriptStore(f).list().find((x) => /^@local /m.test(x.content)), kinds = parseSteps(ex.content).map((s) => s.t);
    assert(kinds[0] === 'local' && kinds.indexOf('upload') < kinds.indexOf('cmd'), kinds.join());
    fs.writeFileSync(f, JSON.stringify([{ id: '1', name: '내 것', kind: 'remote', content: 'ls' }]));
    assert.deepEqual(new ScriptStore(f).list().map((x) => x.name), ['내 것']);
  });
  await t('내 PC 에 없는 파일은 첫 서버를 건드리기 전에, 빈 폴더도', async () => {
    const n = watch.a.ok + watch.b.ok;
    let r = await deploy(`@upload ${war} => /a.war\n@upload ${path.join(L, '없음')} => /b`, ['a', 'b']);
    assert(/2번째 줄: 내 PC 에 이 파일·폴더가 없습니다/.test(r.e.runs[0].message), r.e.runs[0].message);
    // {host} 처럼 서버마다 다른 경로도 모든 서버 것을 먼저 확인
    put(L, '설정-2510.conf', 'x');
    r = await deploy(`@upload ${path.join(L, '설정-{port}.conf')} => /c.conf`, ['a', 'b']); assert(/설정-2511\.conf/.test(r.e.runs[0].message), r.e.runs[0].message);
    fs.mkdirSync(path.join(L, '빈')); r = await deploy(`@upload ${path.join(L, '빈')} => /c`); assert(/빈 폴더/.test(r.e.runs[0].message));
    assert.equal(watch.a.ok + watch.b.ok, n); assert(!runs.list().length && get('a', 'a.war') === null);
  });

  console.log('\n[배포]');
  await t('있던 파일은 백업하고 덮어쓰기, 새 파일, 한글 이름 (백업을 꺼 두어도)', async () => {
    backups.setSettings({ enabled: false });
    put('a', 'opt/내 앱/app.war', 'v1'); fs.mkdirSync(path.join(roots.a, 'opt/새 곳'));
    const { e, run, view } = await deploy(`@upload ${war} => /opt/내 앱/app.war\n@upload ${war} => /opt/새 곳/\nsystemctl restart app\n@check systemctl is-active app`);
    backups.setSettings({ enabled: true });
    assert.equal(e.status, 'ok', e.runs[0].message);
    assert.equal(get('a', 'opt/내 앱/app.war'), get(L, '앱 v2.war')); assert.equal(get('a', 'opt/새 곳/앱 v2.war'), get(L, '앱 v2.war'));
    const [f1, f2] = run.servers[0].files;
    assert(f1.backupId && !f1.created && !f2.backupId && f2.created && f1.sent.size === fs.statSync(war).size);
    assert.equal((await backups.read(f1.backupId)).toString(), 'v1');
    assert.deepEqual([view.status, view.trigger, view.servers[0].sent, view.servers[0].created, view.servers[0].canUndo], ['ok', 'schedule', 2, 1, true]);
    assert(/\[배포\] 올렸습니다: .*이전 파일 1개 백업/.test(e.runs[0].output) && /입력한 명령: systemctl restart app/.test(e.runs[0].output), e.runs[0].output);
    const { plan, res } = await undo(run);
    assert.deepEqual(plan.servers[0].files.map((f) => [f.act, f.changed]), [['restore', null], ['delete', null]]);
    assert.deepEqual([res[0].restored, res[0].deleted, res[0].left, res[0].error], [1, 1, 0, null]);
    assert.equal(get('a', 'opt/내 앱/app.war'), 'v1'); assert.equal(get('a', 'opt/새 곳/앱 v2.war'), null); assert(fs.existsSync(path.join(roots.a, 'opt/새 곳')));
    assert(!runs.list()[0].servers[0].canUndo);
  });
  await t('폴더 올리기: 안의 내용이 서버 폴더 안으로, 되돌려도 폴더는 남고 원래 있던 파일은 그대로', async () => {
    put(L, '화면/index.html', 'new'); put(L, '화면/그림/로고.png', 'PNG'); put(L, '화면/js/앱.js', 'js2');
    put('a', 'www/index.html', 'old'); put('a', 'www/js/앱.js', 'js1'); put('a', 'www/js/남.js', '남의 것');
    const { e, run } = await deploy(`@upload ${path.join(L, '화면')} => /www`);
    assert.equal(e.status, 'ok', e.runs[0].message);
    assert.deepEqual(['www/index.html', 'www/그림/로고.png', 'www/js/앱.js', 'www/js/남.js'].map((p) => get('a', p)), ['new', 'PNG', 'js2', '남의 것']);
    assert.deepEqual(run.servers[0].dirs, ['/www/그림']);
    await undo(run);
    assert.deepEqual(['www/index.html', 'www/그림/로고.png', 'www/js/앱.js', 'www/js/남.js'].map((p) => get('a', p)), ['old', null, 'js1', '남의 것']);
    assert(fs.statSync(path.join(roots.a, 'www/그림')).isDirectory());
  });
  await t('EUC-KR 서버: 이름과 명령을 EUC-KR 로, 쓸 수 없는 이름은 쓰기 전에 거부', async () => {
    put('k', '앱/설정.conf', '옛것');
    let r = await deploy(`@upload ${path.join(L, '화면')} => /앱\n@upload ${war} => /앱/설정.conf`, ['k']);
    assert.equal(r.e.status, 'ok', r.e.runs[0].message);
    assert.deepEqual([get('k', '앱/그림/로고.png'), get('k', '앱/설정.conf')], ['PNG', get(L, '앱 v2.war')]);
    await undo(r.run); assert.deepEqual([get('k', '앱/그림/로고.png'), get('k', '앱/설정.conf')], [null, '옛것']);
    put(L, '못씀/가.txt', '1'); put(L, '못씀/😀.txt', '1');
    r = await deploy(`@upload ${path.join(L, '못씀')} => /앱`, ['k']); assert(/쓸 수 없는 이름/.test(r.e.runs[0].message), r.e.runs[0].message); assert.equal(get('k', '앱/가.txt'), null);
    const s = new TerminalSession('x', store.getFull('k'), () => {});
    await s.open({ ...ctx }, 80, 24);
    let bytes; const exec = s.conn.exec.bind(s.conn); s.conn.exec = (c, cb) => { bytes = c; return exec(c, cb); };
    const sc = { name: 'x', content: '@check echo 한글' }, res = makeResolver({ profile: s.profile, password: s.password });
    const dep = runs.target({ script: sc, profile: s.profile, session: s, resolve: res, ctx, trigger: 'terminal' });
    await s.runAutomation(new Automation(s, sc, res, dep.report(() => {}), dep)); s.close();
    assert.equal(bytes.toString('hex'), Buffer.concat([Buffer.from('echo '), Buffer.from('c7d1b1db', 'hex')]).toString('hex'));
  });
  await t('서버 경로가 틀리면 첫 파일도 올리지 않음', async () => {
    put('a', 'opt/one.txt', '1'); fs.mkdirSync(path.join(roots.a, 'opt/dir'));
    for (const [l, re] of [[`@upload ${war} => /없는곳/x`, /2번째 줄: 서버에 폴더가 없습니다: \/없는곳/], [`@upload ${war} => /opt/dir`, /2번째 줄: .*폴더입니다.*끝에 \//], ['@backup /opt/없음.txt', /2번째 줄: 백업할 파일이 서버에 없습니다/], [`@upload ${path.join(L, '화면')} => /opt/one.txt`, /2번째 줄: .*파일이라/]]) {
      const { e, run } = await deploy(`@upload ${war} => /opt/one.txt\n${l}\necho 실행되면안됨`);
      assert(re.test(e.runs[0].message), e.runs[0].message); assert.equal(get('a', 'opt/one.txt'), '1'); assert(!/실행되면안됨/.test(e.runs[0].output)); assert(!runs.view(run).servers[0].canUndo);
    }
  });
  await t('@check 가 실패하면 멈춤, 비밀번호는 기록·출력에 남지 않음', async () => {
    const { e, run } = await deploy(`echo {password}\n@check fail --pw {password}\necho 실행되면안됨`);
    assert(e.status === 'error' && /종료 코드 3/.test(e.runs[0].message), e.runs[0].message);
    assert(!/실행되면안됨/.test(e.runs[0].output) && /오류 발생/.test(e.runs[0].output), e.runs[0].output);
    assert(!JSON.stringify(e).includes(PASS) && !fs.readFileSync(runs.file(run.id), 'utf8').includes(PASS) && !fs.readFileSync(path.join(TMP, 'slog.json'), 'utf8').includes(PASS) && !JSON.stringify(sent).includes(PASS));
  });
  await t('백업하지 못하면 쓰지 않음', async () => {
    fs.writeFileSync(path.join(TMP, 'notdir'), ''); put('a', 'opt/one.txt', '1');
    const broken = mkRuns({ dir: path.join(TMP, 'deploys2'), backups: new BackupStore({ ...bakOpts, dir: path.join(TMP, 'notdir', 'x') }) });
    let r = await deploy(`@upload ${war} => /opt/one.txt`, ['a'], {}, broken);
    assert(/백업하지 못해 멈췄습니다/.test(r.e.runs[0].message), r.e.runs[0].message); assert.equal(get('a', 'opt/one.txt'), '1');
    // 폴더: 하나라도 백업이 안 되면 새 파일도 올리지 않는다
    put(L, '둘/가.txt', 'n'); put(L, '둘/one.txt', 'n');
    r = await deploy(`@upload ${path.join(L, '둘')} => /opt`, ['a'], {}, broken); assert(/백업하지 못해/.test(r.e.runs[0].message)); assert.equal(get('a', 'opt/가.txt'), null); assert.equal(get('a', 'opt/one.txt'), '1');
    // 실행 기록을 남길 수 없어도 시작하지 않는다
    const n = watch.a.ok; r = await deploy(`@upload ${war} => /opt/one.txt`, ['a'], {}, mkRuns({ dir: path.join(TMP, 'notdir', 'y') })); assert(r.e.status === 'error' && watch.a.ok === n && get('a', 'opt/one.txt') === '1');
  });

  console.log('\n[로그 기다리기]');
  const log = path.join(roots.a, 'app.log');
  await t('예전 줄은 무시하고, 재시작 명령이 끝나기 전에 찍힌 줄도 찾음, 다음 @log 는 그 뒤부터', async () => {
    fs.writeFileSync(log, 'Started 예전\nREADY 예전\n');
    onCmd.a = (c) => { if (/restart/.test(c)) fs.appendFileSync(log, 'boot\nStarted 새것\n중간\nREADY 1\n'); };
    let r = await deploy(`@upload ${war} => /opt/one.txt\n@timeout 4\nrestart app\n@log /app.log => Started\n@log /app.log => READY`);
    assert.equal(r.e.status, 'ok', r.e.runs[0].message); assert(/찾았습니다: Started 새것/.test(r.e.runs[0].output) && /찾았습니다: READY 1/.test(r.e.runs[0].output));
    onCmd.a = null;
    r = await deploy('@timeout 1\nrestart\n@log /app.log => Started'); assert(/1초 동안 새 로그에서 "Started".*새로 쌓인 줄이 없습니다/.test(r.e.runs[0].message), r.e.runs[0].message);
  });
  await t('나중에 찍히는 한글 줄, 줄바꿈 없는 마지막 줄, 실패 패턴', async () => {
    onCmd.a = () => setTimeout(() => fs.appendFileSync(log, '서버 시작 완료'), 1000);
    let r = await deploy('restart\n@timeout 6\n@log /app.log => 시작 완료$'); assert.equal(r.e.status, 'ok', r.e.runs[0].message);
    onCmd.a = () => fs.appendFileSync(log, '\nERROR 포트 사용 중\nStarted\n');
    r = await deploy('restart\n@log /app.log => Started !! ERROR|FATAL'); assert(/실패 패턴이 나왔습니다: ERROR 포트 사용 중/.test(r.e.runs[0].message), r.e.runs[0].message);
  });
  await t('로그 교체(비움, 새 파일)와 아직 없는 로그', async () => {
    fs.writeFileSync(log, 'x'.repeat(5000) + '\n');
    onCmd.a = () => fs.writeFileSync(log, 'Started A\n'); let r = await deploy('restart\n@timeout 4\n@log /app.log => Started A'); assert.equal(r.e.status, 'ok', r.e.runs[0].message);
    onCmd.a = () => fs.writeFileSync(log, 'Started B\n' + 'y'.repeat(9000) + '\n'); r = await deploy('restart\n@timeout 4\n@log /app.log => Started B'); assert.equal(r.e.status, 'ok', '더 큰 새 파일로 바뀜: ' + r.e.runs[0].message);
    onCmd.a = () => put('a', 'logs/새 로그.log', 'Started C\n'); fs.mkdirSync(path.join(roots.a, 'logs')); r = await deploy('restart\n@timeout 4\n@log /logs/새 로그.log => Started C'); assert.equal(r.e.status, 'ok', r.e.runs[0].message);
    onCmd.a = null;
  });

  console.log('\n[내 PC 에서 빌드]');
  // 빌드 흉내: 셋째 인자 파일에 결과를 쓰고, 넷째가 fail 이면 실패, hang 이면 끝나지 않는다
  const proj = path.join(TMP, '내 프로젝트'); fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'build.js'), `const fs = require('fs'), [out, how] = process.argv.slice(2);
    fs.appendFileSync('count.txt', 'x'); console.log('컴파일 중 ' + process.cwd());
    if (how === 'hang') { fs.writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000); }
    else if (how === 'fail') { console.error('오류: 세미콜론'); process.exitCode = 3; }
    else fs.writeFileSync(out, 'BUILD ' + (how || '') + fs.readFileSync('count.txt', 'utf8').length);`);
  const node = `"${process.execPath}"`, count = () => (get(proj, 'count.txt') || '').length;
  const built = path.join(proj, '결과.jar'); fs.mkdirSync(path.join(roots.b, 'opt'), { recursive: true });
  await t('빌드 → 올리기 → 명령: 여러 서버여도 빌드는 접속하기 전에 한 번만', async () => {
    const cmds = []; onCmd.a = (c) => cmds.push(c); const n = watch.a.ok; let at = null;
    const seen = sent.length;
    const r = await deploy(`@local cd ${proj}\n@local ${node} build.js 결과.jar\n@upload ${built} => /opt/app.jar\ncd /opt\nrestart app\n@check ok`, ['a', 'b']);
    onCmd.a = null;
    assert.equal(r.e.status, 'ok', JSON.stringify(r.e.runs.map((x) => x.message))); assert.equal(count(), 1, '한 번만');
    assert.equal(get('a', 'opt/app.jar'), 'BUILD 1'); assert.equal(get('b', 'opt/app.jar'), 'BUILD 1'); assert(cmds.some((c) => /restart app/.test(c)), cmds.join());
    assert.equal(r.run.local.status, 'ok'); assert(r.run.local.out.includes('컴파일 중 ' + proj), r.run.local.out);
    at = sent.slice(seen).find(([ch, x]) => ch === 'deploy:update' && x.local && x.local.status === 'ok'); assert(at && watch.a.ok > n);
    assert(r.run.servers[0].startedAt >= r.run.local.endedAt, '빌드가 끝난 뒤에 접속');
  });
  await t('빌드가 실패하거나 결과 파일이 없으면 서버에 접속하지 않음', async () => {
    const n = watch.a.ok, old = get('a', 'opt/app.jar');
    let r = await deploy(`@local cd ${proj}\n@local ${node} build.js x.jar fail\n@local ${node} build.js y.jar\n@upload ${built} => /opt/app.jar`);
    assert.equal(r.e.status, 'error'); assert(/종료 코드 3/.test(r.e.runs[0].message) && /오류: 세미콜론/.test(r.e.runs[0].message), r.e.runs[0].message); assert(/오류: 세미콜론/.test(r.e.runs[0].output));
    assert.equal(count(), 2, '실패한 뒤의 명령은 하지 않음'); assert.deepEqual([r.view.status, r.view.servers[0].status, r.view.local.status], ['error', 'skipped', 'error']);
    r = await deploy(`@local cd ${proj}\n@local ${node} build.js x.jar\n@upload ${path.join(proj, '안생김.jar')} => /opt/app.jar`); assert(/3번째 줄: 내 PC 에 이 파일·폴더가 없습니다/.test(r.e.runs[0].message), r.e.runs[0].message);
    r = await deploy(`@local cd ${path.join(proj, '없는폴더')}\n@local ${node} build.js x.jar`); assert(!r.run && /1번째 줄: 내 PC 에 이 폴더가 없습니다/.test(r.e.runs[0].message), r.e.runs[0].message);
    r = await deploy(`@timeout 1\n@local cd ${proj}\n@local ${node} build.js x hang`); assert(/1초 안에/.test(r.e.runs[0].message), r.e.runs[0].message);
    assert.equal(watch.a.ok, n, '접속하지 않음'); assert.equal(get('a', 'opt/app.jar'), old);
  });
  await t('서버마다 다른 빌드({port})는 그 순서에 서버마다', async () => {
    const r = await deploy(`@local cd ${proj}\n@check ok\n@local ${node} build.js 결과.jar {port}-\n@upload ${built} => /opt/app.jar`, ['a', 'b']);
    assert.equal(r.e.status, 'ok', JSON.stringify(r.e.runs.map((x) => x.message))); assert(/^BUILD 2510-/.test(get('a', 'opt/app.jar')) && /^BUILD 2511-/.test(get('b', 'opt/app.jar')), get('b', 'opt/app.jar'));
  });
  await t('접속하기 전 빌드를 멈추기: 서버는 시작 안 함', async () => {
    const sc = { name: 'x', content: `@local cd ${proj}\n@local ${node} build.js x hang\n@upload ${built} => /opt/app.jar` }, ps = [store.getFull('a')];
    try { fs.unlinkSync(path.join(proj, 'pid.txt')); } catch (_) {}
    const v = runs.begin({ script: sc, profiles: ps, trigger: 'window' }), p = runs.prepare(runs.get(v.id), sc, ps);
    for (let i = 0; i < 100 && !get(proj, 'pid.txt'); i++) await sleep(50);
    runs.stopLocal(v.id); await assert.rejects(p, /stopped/); const e = runs.finish(v.id);
    assert.deepEqual([e.status, e.local.status, e.servers[0].status], ['stopped', 'stopped', 'skipped']);
    assert.throws(() => process.kill(+get(proj, 'pid.txt'), 0), '빌드 프로그램이 남아 있음');
  });
  // sqlplus 흉내: 화면(터미널)이 없으면 비밀번호를 묻지 못하고도 성공(0)으로 끝난다. 실제 sqlplus 도 그럴 수 있다
  fs.writeFileSync(path.join(proj, 'sqlplus.js'), `const fs = require('fs');
    if (!process.stdin.isTTY) { console.log('Enter password: '); process.exit(0); }
    process.stdout.write('SQL*Plus: Release 19\\n\\nEnter password: '); process.stdin.setRawMode(true);
    let s = ''; process.stdin.on('data', (d) => { s += d; if (!/[\\r\\n]/.test(s)) return;
      if (s.trim() !== 'tiger!&%1') { console.log('\\nERROR:\\nORA-01017: ' + s.trim()); process.exit(1); }
      fs.writeFileSync('result.csv', 'ID,이름\\n1,홍길동\\n'); console.log('\\n연결되었습니다. ' + s.trim()); process.exit(0); });`);
  const sql = `@expect (?i)(password|비밀번호).*: => {ask:DB 비밀번호}\n@local cd ${proj}\n@local ${node} -e "require('fs').rmSync('result.csv',{force:true})"\n@local ${node} sqlplus.js\n@upload ${path.join(proj, 'result.csv')} => /opt/result.csv\necho 끝`;
  const viaWindow = async (content, answers) => {
    const sc = { name: 'sql', content, answers }, ps = [store.getFull('a')], v = runs.begin({ script: sc, profiles: ps, trigger: 'window' });
    let err = null; try { await runs.prepare(runs.get(v.id), sc, ps); } catch (e) { err = e.message; }
    return { err, end: runs.finish(v.id), file: fs.readFileSync(runs.file(v.id), 'utf8') };
  };
  await t('비밀번호를 묻는 명령(sqlplus): 실행할 때 입력한 값으로 답하고, 어디에도 남기지 않음', async () => {
    let r = await viaWindow(sql, { 'DB 비밀번호': 'tiger!&%1' });
    assert.equal(r.err, null); assert.equal(get(proj, 'result.csv'), 'ID,이름\n1,홍길동\n'); assert(/연결되었습니다/.test(r.end.local.out) && /Enter password/.test(r.end.local.out), r.end.local.out);
    assert(!r.file.includes('tiger') && !JSON.stringify(sent).includes('tiger'), '비밀번호가 남음');
    r = await viaWindow(sql, { 'DB 비밀번호': '틀린비번' }); assert(/종료 코드 1/.test(r.err) && /ORA-01017/.test(r.err) && !r.err.includes('틀린비번'), r.err); assert.equal(get(proj, 'result.csv'), null, '지난 결과가 남아 있지 않음');
    r = await viaWindow(sql.split('\n').slice(1).join('\n')); assert(/result.csv/.test(r.err), r.err); // 답할 것이 없으면: 파일이 안 생겨 멈춤
  });
  await t('실행할 때 묻는 값: 예약에서는 시작하지 않고 알림, 서버에는 그 답을 쓰지 않음', async () => {
    const n = watch.a.ok, { e, run } = await deploy(sql); assert(!run && /DB 비밀번호/.test(e.runs[0].message) && /예약/.test(e.runs[0].message), e.runs[0].message); assert.equal(watch.a.ok, n);
    assert.deepEqual(asksOf({ content: '# {ask:주석}\n@expect a => {ask:가}\n@expect b => {ask:나}\n@expect c => {ask:가}', responders: [{ pattern: 'x', response: '{ask:다}' }] }), ['가', '나', '다']);
    assert.throws(() => parseSteps('@local x {ask:가}'), /@expect/);
    const s = parseSteps(sql + '\n@expect d => {ask:라}'), on = s.map((x, i) => (x.t === 'expect' ? isLocalAnswer(s, i) : null)).filter((x) => x !== null); assert.deepEqual(on, [true, false]);
    assert.equal(localRules(parseSteps('@expect a => {password}\n@expect b => {pw:x}\n@expect c => y\n@local z'), 3).map((x) => x.pattern).join(), 'c');
  });
  await t('미리 보기: 무엇이 언제 실행되는지, 아직 없는 파일은 빌드한 뒤에 확인', async () => {
    const c = await runs.check({ content: `@local cd ${proj}\n@local a\n@upload ${path.join(proj, '아직.jar')} => /x\n@local b` });
    assert.deepEqual(c.locals, [{ cmd: 'a', once: true }, { cmd: 'b', once: false }]); assert.equal(c.uploads[0].late, true); assert(c.deploy);
    await assert.rejects(runs.check({ content: `@upload ${path.join(proj, '아직.jar')} => /x\n@local b` }), /1번째 줄/);
    assert.throws(() => parseSteps('@local'), /실행할 명령/); assert.throws(() => parseSteps('@local x {password}'), /비밀번호 치환/); assert.throws(() => parseSteps('@local x {pw:a}'), /비밀번호 치환/);
  });

  console.log('\n[여러 서버]');
  await t('한 서버씩, 실패하면 남은 서버는 시작하지 않음', async () => {
    put('a', 'app.txt', 'A1'); put('b', 'app.txt', 'B1');
    const n = watch.b.ok;
    let r = await deploy(`@upload ${war} => /app.txt\n@check fail`, ['a', 'b']);
    assert.deepEqual(r.view.servers.map((s) => s.status), ['error', 'skipped']); assert.deepEqual(r.e.runs.map((x) => x.status), ['error', 'skipped']);
    assert.equal(r.view.status, 'error'); assert.equal(get('b', 'app.txt'), 'B1'); assert.equal(watch.b.ok, n, '둘째 서버에는 접속도 안 함'); assert.equal(get('a', 'app.txt'), get(L, '앱 v2.war'));
    assert(sent.some(([ch, x]) => ch === 'deploy:done' && x.id === r.run.id)); await undo(r.run); assert.equal(get('a', 'app.txt'), 'A1');
    r = await deploy(`@upload ${war} => /app.txt`, ['down', 'a']); assert.deepEqual(r.view.servers.map((s) => s.status), ['error', 'skipped']); assert(/연결/.test(r.view.servers[0].message)); assert.equal(get('a', 'app.txt'), 'A1');
    r = await deploy(`@upload ${war} => /app.txt`, ['a', 'b']); assert.deepEqual(r.view.servers.map((s) => s.status), ['ok', 'ok']);
    const [sa, sb] = r.view.servers; assert(sb.startedAt >= sa.endedAt, '차례로');
    await undo(r.run, ['b']); assert.deepEqual([get('a', 'app.txt') === 'A1', get('b', 'app.txt')], [false, 'B1'], '서버 하나만 되돌리기'); await undo(r.run); assert.equal(get('a', 'app.txt'), 'A1');
  });
  await t('한꺼번에를 고르면 서로 멈추지 않음, 배포가 아니면 전처럼 동시에, 한 서버씩도 고를 수 있음', async () => {
    let r = await deploy(`@upload ${war} => /app.txt`, ['down', 'a'], { oneByOne: false }); assert.deepEqual(r.view.servers.map((s) => s.status), ['error', 'ok']); await undo(r.run);
    r = await deploy('uptime', ['down', 'a']); assert(!r.run); assert.deepEqual(r.e.runs.map((x) => x.status), ['error', 'ok']);
    r = await deploy('uptime', ['down', 'a'], { oneByOne: true }); assert.deepEqual(r.e.runs.map((x) => x.status), ['error', 'skipped']); assert(!fs.existsSync(runs.file(r.run.id)), '배포가 아니면 파일로 남기지 않음');
  });

  console.log('\n[되돌리기]');
  await t('다시 켜도 되돌릴 수 있음, 배포한 뒤 바뀐 파일은 알려 주고 고르지 않으면 그대로', async () => {
    for (const n of ['1', '2', '3', '4']) put('a', `cfg/${n}.txt`, 'old' + n);
    for (const n of ['1', '2', '3', '새1', '새2']) put(L, `cfg/${n}.txt`, 'new' + n);
    const { run } = await deploy(`@upload ${path.join(L, 'cfg')} => /cfg`);
    put('a', 'cfg/2.txt', 'NEW2'); put('a', 'cfg/새2.txt', '누가 길게 고침'); fs.unlinkSync(path.join(roots.a, 'cfg/3.txt'));
    runs = mkRuns();
    let plan = await runs.plan(run.id);
    const by = Object.fromEntries(plan.servers[0].files.map((f) => [path.posix.basename(f.path), f]));
    assert.equal(by['1.txt'].changed, null); assert(/내용이 다름/.test(by['2.txt'].changed)); assert(/지워졌/.test(by['3.txt'].changed)); assert.equal(by['새1.txt'].changed, null); assert(/크기가 다름/.test(by['새2.txt'].changed));
    assert.equal(get('a', 'cfg/1.txt'), 'new1', '확인만으로는 바뀌지 않음');
    let [res] = await runs.rollback(plan.id, { a: plan.servers[0].files.filter((f) => !f.changed).map((f) => f.path) });
    assert.deepEqual([res.restored, res.deleted, res.left], [1, 1, 3]); assert.deepEqual(['1', '2', '3', '4', '새1', '새2'].map((n) => get('a', `cfg/${n}.txt`)), ['old1', 'NEW2', null, 'old4', null, '누가 길게 고침']);
    ({ plan, res: [res] } = await undo(run)); assert.equal(plan.servers[0].files.length, 3); assert.deepEqual(['2', '3', '새2'].map((n) => get('a', `cfg/${n}.txt`)), ['old2', 'old3', null]);
    assert(backups.list({ path: '/cfg/새2.txt' }).some((x) => x.reason === 'restore'), '삭제한 파일도 한 부 보관');
  });
  await t('크기와 수정 시간이 배포 전과 같아도 내용이 다르면 "이미 이전 내용" 이 아님', async () => {
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 60000), same = (n, s) => { put('a', `cfg3/${n}.txt`, s); fs.utimesSync(path.join(roots.a, `cfg3/${n}.txt`), at, at); };
    for (const n of ['1', '2']) { same(n, 'old' + n); put(L, `cfg3/${n}.txt`, 'new' + n); }
    const { run } = await deploy(`@upload ${path.join(L, 'cfg3')} => /cfg3`);
    same('1', 'old1'); same('2', 'NEW2');
    const by = Object.fromEntries((await runs.plan(run.id)).servers[0].files.map((f) => [path.posix.basename(f.path), f]));
    assert.equal(by['1.txt'].why, '이미 이전 내용입니다'); assert.equal(by['2.txt'].act, 'restore'); assert(/내용이 다름/.test(by['2.txt'].changed));
  });
  await t('확인하는 사이에 또 바뀌면 그 서버는 손대지 않음', async () => {
    put('a', 'cfg/1.txt', 'old1');
    const { run } = await deploy(`@upload ${path.join(L, 'cfg')} => /cfg`);
    const plan = await runs.plan(run.id); put('a', 'cfg/새2.txt', '그사이 바뀜');
    const [res] = await runs.rollback(plan.id, { a: plan.servers[0].files.map((f) => f.path) });
    assert(/또 바뀌어 아무것도/.test(res.error), res.error); assert.equal(get('a', 'cfg/1.txt'), 'new1');
    await assert.rejects(runs.rollback(plan.id, {}), /다시 확인/); await undo(run);
  });
  await t('@backup 한 파일을 명령이 바꾼 것도 되돌림, 이어서 올려도 처음 내용으로', async () => {
    put('a', 'etc/app.conf', 'conf1'); put('a', 'etc/same.conf', '그대로');
    onCmd.a = (c) => { if (/sed/.test(c)) put('a', 'etc/app.conf', 'sed 로 바꿈'); };
    const { e, run } = await deploy(`@backup /etc/app.conf\n@backup /etc/same.conf\nsed -i x\n@upload ${war} => /etc/app.conf`); onCmd.a = null;
    assert.equal(e.status, 'ok', e.runs[0].message);
    const { plan } = await undo(run); assert.deepEqual(plan.servers[0].files.map((f) => f.act), ['restore', 'none']); assert.equal(get('a', 'etc/app.conf'), 'conf1');
    onCmd.a = (c) => { if (/sed/.test(c)) put('a', 'etc/app.conf', '또 바꿈'); };
    const r2 = await deploy('@backup /etc/app.conf\nsed'); onCmd.a = null; let p2 = await runs.plan(r2.run.id); assert.equal(p2.servers[0].files[0].changed, null, '명령이 바꾼 것은 배포 뒤 바뀐 게 아님');
    put('a', 'etc/app.conf', '나중에 사람이'); p2 = await runs.plan(r2.run.id); assert(p2.servers[0].files[0].changed);
  });
  await t('보관 기간이 지난 백업: 아무것도 바꾸기 전에 알림', async () => {
    put('a', 'opt/one.txt', '1');
    const { run } = await deploy(`@upload ${war} => /opt/one.txt\n@upload ${war} => /opt/two.txt`);
    const early = await runs.plan(run.id);
    now += 31 * DAY; backups.prune();
    const [r1] = await runs.rollback(early.id, { a: early.servers[0].files.map((f) => f.path) });
    assert(/백업이 없어 아무것도/.test(r1.error), r1.error); assert(get('a', 'opt/two.txt'), '새로 만든 파일도 지우지 않음');
    const p = await runs.plan(run.id); assert(p.servers[0].files[0].act === 'missing' && /보관 기간/.test(p.servers[0].files[0].why), JSON.stringify(p.servers[0].files[0]));
  });
  await t('서버 정보가 바뀌었거나 목록에서 지운 서버', async () => {
    const { run } = await deploy(`@upload ${war} => /opt/three.txt`);
    profiles.a.port = 2511; let p = await runs.plan(run.id); assert(/서버 정보.*바뀌어/.test(p.servers[0].error), p.servers[0].error); profiles.a.port = 2510;
    const keep = profiles.a; delete profiles.a; p = await runs.plan(run.id); assert(/삭제된 서버/.test(p.servers[0].error)); profiles.a = keep; await undo(run);
  });

  console.log('\n[중지·끊김·터미널]');
  const term = async (content, o = {}) => {
    const s = new TerminalSession('t1', store.getFull('a'), (ch, _i, d) => { if (ch === 'term:data' && o.out) o.out.push(d); });
    await s.open({ ...ctx }, 80, 24); const states = [];
    const sc = { id: 'q', name: '터미널', content, answers: o.answers }, res = makeResolver({ profile: s.profile, password: s.password, answers: o.answers });
    const dep = runs.target({ script: sc, profile: s.profile, session: s, resolve: res, ctx, trigger: 'terminal' });
    const auto = new Automation(s, sc, res, dep.report((st, i) => { states.push([st, i.message]); if (o.on) o.on(st, i, s, auto); }), dep);
    const done = s.runAutomation(auto).then(() => { s.close(); return { states, run: dep.run }; });
    return { s, auto, done };
  };
  const deployWith = async (pw) => { profiles.a.candidates = pw; const { run } = await deploy(`@upload ${war} => /opt/one.txt`); profiles.a.candidates = []; runs.creds.clear(); return run; };
  await t('열린 터미널에서 실행, 저장하지 않은 비밀번호로도 되돌리기, 같은 서버에 겹쳐 실행하지 않음', async () => {
    put('a', 'opt/one.txt', '1');
    const { done } = await term(`@upload ${war} => /opt/one.txt\n@sleep 0.5`);
    await assert.rejects(term('@check x'), /다른 배포/);
    const { states, run } = await done; assert.equal(states[states.length - 1][0], 'done', JSON.stringify(states)); assert.equal(run.status, 'ok'); assert.equal(run.trigger, 'terminal');
    const pw = profiles.a.candidates; profiles.a.candidates = []; profiles.a.password = '';
    await undo(run); assert.equal(get('a', 'opt/one.txt'), '1');
    runs.creds.clear(); const r2 = await runs.plan((await deployWith(pw)).id); assert(r2.servers[0].auth, JSON.stringify(r2.servers[0])); // 물어봐야 하는 경우를 알려 준다
    const r3 = await runs.plan(r2.runId, ['a'], { a: { password: PASS } }); assert(!r3.servers[0].error, r3.servers[0].error);
    profiles.a.candidates = pw; profiles.a.password = PASS;
  });
  await t('올리는 도중 중지: 어디까지 썼는지 남고 되돌릴 수 있음', async () => {
    fs.writeFileSync(path.join(L, 'big.bin'), Buffer.alloc(40 * 1024 * 1024, 7)); put('a', 'opt/one.txt', '1');
    const { done } = await term(`@upload ${path.join(L, 'big.bin')} => /opt/one.txt\necho 실행되면안됨`, { on: (st, i, s, auto) => { if (/올리는 중.* [1-9]\d?%/.test(i.message)) auto.stop(); } });
    const { states, run } = await done; assert.equal(states[states.length - 1][0], 'stopped', JSON.stringify(states.slice(-2)));
    assert.equal(run.servers[0].files[0].state, 'writing'); assert(get('a', 'opt/one.txt') !== '1'); await undo(run); assert.equal(get('a', 'opt/one.txt'), '1');
  });
  await t('터미널에서 바로 실행: 빌드 출력이 터미널에 보이고, 중지하면 빌드도 끝냄', async () => {
    let r = await term(`@local cd ${proj}\n@local ${node} build.js 결과.jar\n@upload ${built} => /opt/app.jar`); let d = await r.done;
    assert.equal(d.run.status, 'ok', JSON.stringify(d.states.slice(-1))); assert(/^BUILD/.test(get('a', 'opt/app.jar')));
    try { fs.unlinkSync(path.join(proj, 'pid.txt')); } catch (_) {}
    r = await term(sql, { answers: { 'DB 비밀번호': 'tiger!&%1' } }); d = await r.done; assert.equal(d.run.status, 'ok', JSON.stringify(d.states.slice(-1))); assert(/홍길동/.test(get('a', 'opt/result.csv')));
    r = await term(`@local cd ${proj}\n@local ${node} build.js x hang`);
    for (let i = 0; i < 100 && !get(proj, 'pid.txt'); i++) await sleep(50);
    const pid = +get(proj, 'pid.txt'); assert(pid); r.auto.stop(); d = await r.done; assert.equal(d.states[d.states.length - 1][0], 'stopped');
    let alive = true; for (let i = 0; i < 40 && alive; i++) { try { process.kill(pid, 0); await sleep(50); } catch (_) { alive = false; } } assert(!alive, '빌드 프로그램이 남아 있음');
  });
  await t('탭을 닫거나 연결이 끊기면 멈추고 기록에 남음', async () => {
    let r = await term('@sleep 1\n@log /app.log => 안나옴'); await sleep(1800); r.s.close(); let d = await r.done; assert.equal(d.run.status, 'stopped');
    r = await term('@sleep 0.2\n@log /app.log => 안나옴'); await sleep(1500); for (const c of watch.a.clients) c.end(); d = await r.done; assert(d.run.status !== 'ok' && /끊/.test(d.run.servers[0].message), JSON.stringify(d.run.servers[0].message)); assert(!runs.active.size);
  });
  await t('배포 중에 앱이 꺼진 기록: 다시 켜면 중단으로, 건드린 파일은 되돌릴 수 있음', async () => {
    put('a', 'opt/one.txt', '1'); const { run } = await deploy(`@upload ${war} => /opt/one.txt`, ['a', 'b']);
    const f = runs.file(run.id), j = JSON.parse(fs.readFileSync(f, 'utf8')); j.status = 'running'; j.servers[0].status = 'running'; j.servers[1].status = 'waiting'; j.servers[0].files[0].state = 'writing'; delete j.servers[0].files[0].sent; fs.writeFileSync(f, JSON.stringify(j));
    fs.writeFileSync(path.join(TMP, 'deploys', '깨짐.json'), '{'); runs = mkRuns();
    const v = runs.list().find((x) => x.id === run.id); assert.deepEqual(v.servers.map((s) => s.status), ['stopped', 'skipped']);
    const { plan } = await undo(runs.get(run.id)); assert(/알 수 없/.test(plan.servers[0].files[0].unknown)); assert.equal(get('a', 'opt/one.txt'), '1');
  });

  await settled();
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 });
  console.log(`\n${pass}개 통과, ${fail}개 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
