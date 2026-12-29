'use strict';
/**
 * 서버 자동화 스크립트의 배포 단계 문법 (@local @upload @backup @check @log)
 * 접속하지 않고 알 수 있는 잘못(문법, 내 PC 에 없는 파일)은 모두 여기서, 첫 서버를 건드리기 전에 찾는다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cdTarget, resolveDir } = require('./localstep');

const DEPLOY_CMDS = ['local', 'upload', 'backup', 'check', 'log'];
/** 터미널에 입력하는 단계. @log 는 업로드 뒤 이 가운데 첫 단계를 시작하기 직전부터 쌓인 줄을 본다 */
const SHELL_STEPS = ['cmd', 'send', 'type', 'key', 'check'];

const USAGE = {
  local: '@local 내PC명령',
  upload: '@upload 내PC경로 => 서버경로',
  backup: '@backup 서버파일',
  check: '@check 명령',
  log: '@log 서버파일 => 성공 패턴  (실패 패턴도 볼 때는 뒤에 !! 실패 패턴)',
};

const SECRET = /\{(password|(pw|vault|ask):[^}]*)\}/;

/** 앞뒤 빈칸과, 전체를 감싼 큰따옴표를 뗀다 (탐색기의 "경로로 복사" 는 따옴표를 붙인다) */
function unquote(s) {
  s = s.trim();
  const m = /^"([^"]*)"$/.exec(s);
  return m ? m[1] : s;
}

/** "왼쪽 => 오른쪽". 왼쪽 이름에 => 가 들어 있으면 큰따옴표로 감싼다 */
function splitArrow(arg) {
  const m = /^\s*("[^"]*")\s*=>(.*)$/.exec(arg) || /^(.*?)=>(.*)$/.exec(arg);
  return m ? [unquote(m[1]), m[2].trim()] : null;
}

/** 배포 단계 한 줄. 배포 단계가 아니면 null, 잘못되면 줄 번호가 든 오류 */
function parseDeploy(cmd, arg, line) {
  if (!DEPLOY_CMDS.includes(cmd)) return null;
  const bad = (why) => new Error(`${line}번째 줄: ${why}\n형식: ${USAGE[cmd]}`);
  // 경로는 실행 기록에 남으므로 비밀번호를 넣을 수 없다
  const noSecret = (...v) => { if (v.some((x) => SECRET.test(x))) throw bad('경로에는 비밀번호 치환을 쓸 수 없습니다. {user} {host} {port} 는 쓸 수 있습니다.'); };
  const serverPath = (p, what) => {
    if (!p) throw bad(`${what} 경로가 없습니다.`);
    if (!/^(\/|~\/|~$)/.test(p)) throw bad(`${what} 경로는 / 나 ~/ 로 시작하는 전체 경로로 적으세요: ${p}`);
  };
  const s = { t: cmd, arg: arg.trim(), line };

  if (cmd === 'check' || cmd === 'local') {
    if (!s.arg) throw bad('실행할 명령이 없습니다.');
    if (cmd === 'local' && SECRET.test(s.arg)) throw bad('내 PC 명령에는 비밀번호 치환을 쓸 수 없습니다. 명령이 비밀번호를 물으면 앞줄에 @expect 물음 => {ask:이름} 을 적으세요.');
    return s;
  }
  if (cmd === 'backup') {
    s.remote = unquote(arg);
    serverPath(s.remote, '서버 파일');
    if (/(\/|^~)$/.test(s.remote)) throw bad('폴더는 백업할 수 없습니다. 파일을 적으세요.');
    noSecret(s.remote);
    return s;
  }
  const two = splitArrow(arg);
  if (!two) throw bad('=> 가 없습니다.');
  if (cmd === 'upload') {
    s.local = two[0]; s.remote = unquote(two[1]);
    if (!s.local) throw bad('내 PC 경로가 없습니다.');
    if (!/^~[\\/]/.test(s.local) && !path.isAbsolute(s.local)) throw bad(`내 PC 경로는 전체 경로로 적으세요: ${s.local}`);
    serverPath(s.remote, '서버');
    noSecret(s.local, s.remote);
    return s;
  }
  // log
  s.remote = two[0];
  serverPath(s.remote, '서버 로그 파일');
  if (/(\/|^~)$/.test(s.remote)) throw bad('폴더가 아니라 로그 파일을 적으세요.');
  const m = /^(.*?)(?:^|\s)!!(?:\s+(.*)|)$/.exec(two[1]);
  s.ok = (m ? m[1] : two[1]).trim();
  s.fail = m ? (m[2] || '').trim() : '';
  if (!s.ok) throw bad('기다릴 성공 패턴이 없습니다.');
  if (m && !s.fail) throw bad('!! 뒤에 실패 패턴이 없습니다.');
  noSecret(s.remote, s.ok, s.fail);
  return s;
}

const isDeploy = (steps) => steps.some((s) => DEPLOY_CMDS.includes(s.t));

/** 이 @log(i) 가 보기 시작할 곳을 기억할 단계: 앞선 마지막 @upload 뒤의 첫 터미널 단계 (없으면 @log 자신) */
function logMark(steps, i) {
  let from = 0;
  for (let k = 0; k < i; k++) if (steps[k].t === 'upload') from = k + 1;
  for (let k = from; k < i; k++) if (SHELL_STEPS.includes(steps[k].t)) return k;
  return i;
}

/* ---------------- @local ---------------- */
const LOCAL_LIMIT = 30 * 60000; // 빌드는 오래 걸린다. @timeout 을 따로 적지 않았을 때

/** 서버에 접속하기 전에 한 번만 하는 앞부분의 길이. 맨 앞에 이어진 @local 까지 (서버마다 다른 {host} 등을 쓰면 거기서부터는 서버마다) */
function prepCount(steps) {
  let n = 0;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.t === 'local' && !/\{(user|host|port)\}/.test(s.arg)) n = i + 1;
    else if (!['timeout', 'echo', 'expect', 'idle', 'prompt'].includes(s.t)) break;
  }
  return n;
}

/** i 번째 @local 을 실행할 폴더: 앞의 "@local cd 폴더" 들을 따라간다 (없으면 홈 폴더) */
function localCwd(steps, i, resolve = (s) => s) {
  let cwd = os.homedir();
  for (const s of steps.slice(0, i)) if (s.t === 'local') { const to = cdTarget(resolve(s.arg)); if (to) cwd = resolveDir(cwd, to); }
  return cwd;
}

function localLimit(steps, i) {
  const t = steps.slice(0, i).filter((s) => s.t === 'timeout').pop();
  return t ? Math.max(1, parseFloat(t.arg) || 120) * 1000 : LOCAL_LIMIT;
}

/**
 * i 번째 @local 이 물으면 답할 것: 앞에 적은 @expect 들. 서버 비밀번호({password} {pw:})로 답하는 것은 서버 것이라 뺀다.
 * 반대로 맨 앞 @local 들 앞에 적은 {ask:} 답은 내 PC 것이라 서버에는 쓰지 않는다 (isLocalAnswer)
 */
const localRules = (steps, i) => steps.slice(0, i).filter((s) => s.t === 'expect' && !/\{(?!ask:)\w+(:[^}]*)?\}/.test(s.response)).reverse();
const isLocalAnswer = (steps, i) => i < prepCount(steps) && /\{ask:/.test(steps[i].response || '');

/** 파일을 만들 수 있는 첫 내 PC 명령 (cd 는 빼고). 그 뒤의 @upload 는 아직 없는 파일일 수 있다 */
const firstBuild = (steps) => { const i = steps.findIndex((s) => s.t === 'local' && !cdTarget(s.arg)); return i < 0 ? Infinity : i; };

/** 시작하기 전에: 옮겨 갈 내 PC 폴더가 있는지 (앞의 명령이 만들 수 있으면 보지 않는다) */
function checkDirs(steps) {
  steps.forEach((s, i) => {
    if (s.t !== 'local' || !cdTarget(s.arg) || i > firstBuild(steps) || /\{(user|host|port)\}/.test(s.arg)) return;
    const d = localCwd(steps, i + 1);
    if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new Error(`${s.line}번째 줄: 내 PC 에 이 폴더가 없습니다: ${d}`);
  });
}

const localPath = (p) => path.normalize(/^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p);

/**
 * 올릴 내 PC 파일 목록: { local, dir, files: [{ local, rel, size }], dirs: [rel], bytes }
 * 폴더면 그 안의 내용 전부. 링크된 폴더는 순환 위험이 있어 건너뛴다 (일반 전송과 같음)
 */
async function scanLocal(p, line) {
  const root = localPath(p);
  const at = line ? `${line}번째 줄: ` : '';
  let st;
  try { st = await fs.promises.stat(root); } catch (e) {
    throw new Error(e.code === 'ENOENT' ? `${at}내 PC 에 이 파일·폴더가 없습니다: ${root}` : `${at}내 PC 의 ${root} 을(를) 읽을 수 없습니다: ${e.message}`);
  }
  if (!st.isDirectory()) {
    await fs.promises.access(root, fs.constants.R_OK).catch((e) => { throw new Error(`${at}내 PC 의 ${root} 을(를) 읽을 수 없습니다: ${e.message}`); });
    return { local: root, dir: false, files: [{ local: root, rel: path.basename(root).normalize('NFC'), size: st.size }], dirs: [], bytes: st.size };
  }
  const out = { local: root, dir: true, files: [], dirs: [], bytes: 0 };
  const walk = async (dir, rel) => {
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const lp = path.join(dir, e.name);
      const r = (rel ? rel + '/' : '') + e.name.normalize('NFC');
      const s = await fs.promises.stat(lp);
      if (s.isDirectory()) { if (!e.isSymbolicLink()) { out.dirs.push(r); await walk(lp, r); } } else { out.files.push({ local: lp, rel: r, size: s.size }); out.bytes += s.size; }
    }
  };
  try { await walk(root, ''); } catch (e) { throw new Error(`${at}내 PC 폴더를 읽을 수 없습니다: ${e.message}`); }
  if (!out.files.length) throw new Error(`${at}올릴 파일이 없는 빈 폴더입니다: ${root}`);
  return out;
}

const EXAMPLE = {
  name: '예제) 배포 (백업 → 올리기 → 재시작 → 로그 확인)', kind: 'remote', useDefault: true, responders: [],
  content: [
    '# 경로와 명령을 내 것으로 바꾸고, 아래에서 대상 서버를 고른 뒤 실행하세요.',
    '# 덮어쓰는 파일은 먼저 백업합니다. 실패하면 거기서 멈추고, 이전 버전으로 되돌릴 수 있습니다.',
    '',
    '# 서버 폴더가 있는지 확인 (종료 코드가 0 이 아니면 멈춤)',
    '@check test -d /opt/myapp',
    '# 내 PC 파일 => 서버 파일. 폴더를 적으면 그 안의 내용이 서버 폴더 안에 들어갑니다',
    `@upload ${process.platform === 'win32' ? 'C:\\배포\\myapp.war' : '~/deploy/myapp.war'} => /opt/myapp/myapp.war`,
    'sudo systemctl restart myapp',
    '# 새로 쌓이는 로그에 Started 가 나올 때까지 기다림 (ERROR 가 나오면 실패)',
    '@timeout 180',
    '@log /opt/myapp/logs/myapp.log => Started !! ERROR',
    '@check systemctl is-active myapp',
  ].join('\n'),
};

const W = process.platform === 'win32';
const BUILD_EXAMPLE = {
  name: '예제) 빌드 → 접속 → 배포 (내 PC 에서 빌드부터)', kind: 'remote', useDefault: true, responders: [],
  content: [
    '# 경로와 명령을 내 것으로 바꾸고, 아래에서 대상 서버를 고른 뒤 실행하세요.',
    '',
    '# 1) 내 PC 에서 빌드. 서버에 접속하기 전에 한 번만 하고, 실패하면 서버는 건드리지 않습니다',
    `@local cd ${W ? 'C:\\work\\myapp' : '~/work/myapp'}`,
    `@local ${W ? '.\\gradlew.bat' : './gradlew'} clean build`,
    '',
    '# 2) 서버에 접속해서 빌드한 파일 올리기. 덮어쓰는 파일은 먼저 백업합니다',
    '@check test -d /opt/myapp',
    `@upload ${W ? 'C:\\work\\myapp\\build\\libs\\myapp.jar' : '~/work/myapp/build/libs/myapp.jar'} => /opt/myapp/myapp.jar`,
    '',
    '# 3) 서버에서 배포 명령. 터미널에 치던 그대로 한 줄에 하나씩 (비밀번호를 물으면 저장된 것을 자동으로 넣습니다)',
    'cd /opt/myapp',
    'chmod 644 myapp.jar',
    'sudo systemctl restart myapp',
    'sudo systemctl status myapp --no-pager',
    '',
    '# 4) 제대로 켜졌는지 확인 (ERROR 가 나오면 실패, 이전 버전으로 되돌릴 수 있음)',
    '@timeout 180',
    '@log /opt/myapp/logs/myapp.log => Started !! ERROR',
    '@check systemctl is-active myapp',
  ].join('\n'),
};

const SQL_EXAMPLE = {
  name: '예제) SQL*Plus 실행 → 결과 파일을 서버로 보내기', kind: 'remote', useDefault: true, responders: [],
  content: [
    '# 경로·DB 주소·계정을 내 것으로 바꾸고, 아래에서 결과를 받을 서버를 고른 뒤 실행하세요.',
    '#',
    `# 먼저 ${W ? 'C:\\work\\report' : '~/work/report'} 폴더에 report.sql 을 만들어 두세요. 내용 예 (줄 앞의 # 은 빼고):`,
    '#   whenever sqlerror exit failure rollback',
    '#   whenever oserror exit failure',
    '#   set markup csv on',
    '#   set pagesize 50000 feedback off',
    '#   spool result.csv',
    '#   select * from orders where order_date >= trunc(sysdate) - 1;',
    '#   spool off',
    '#   exit',
    '# 결과가 아주 많으면 set termout off 를 넣으면 빨라집니다 (대신 오류 내용도 안 보임).',
    '# 마지막 exit 가 없으면 끝나지 않고 기다립니다. set markup csv 는 SQL*Plus 12.2 부터 됩니다.',
    '',
    '# 1) 내 PC 에서 SQL 실행. sqlplus 가 비밀번호를 물으면, 실행할 때 입력한 것을 넣습니다 (저장하지 않음)',
    '@timeout 600',
    '@expect (?i)(password|비밀번호|암호).*: => {ask:DB 비밀번호}',
    `@local cd ${W ? 'C:\\work\\report' : '~/work/report'}`,
    '# 지난번 결과를 지워 두어야, 실패했을 때 옛 파일을 보내지 않습니다',
    W ? '@local if exist result.csv del result.csv' : '@local rm -f result.csv',
    W ? '@local type report.sql' : '@local cat report.sql',
    '@local sqlplus -L scott@//10.0.0.5:1521/ORCL @report.sql',
    '',
    '# 2) 서버에 접속해서 결과 파일 보내기. SQL 이 실패했으면 여기까지 오지 않습니다',
    '@check test -d /data/report',
    `@upload ${W ? 'C:\\work\\report\\result.csv' : '~/work/report/result.csv'} => /data/report/result.csv`,
    '',
    '# 3) 서버에서 확인',
    'ls -l /data/report/result.csv',
    '@check test -s /data/report/result.csv',
  ].join('\n'),
};

module.exports = { SQL_EXAMPLE, localRules, isLocalAnswer, DEPLOY_CMDS, SHELL_STEPS, parseDeploy, isDeploy, logMark, scanLocal, prepCount, localCwd, localLimit, firstBuild, checkDirs, EXAMPLE, BUILD_EXAMPLE };
