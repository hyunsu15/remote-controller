'use strict';
/**
 * 테스트를 한 번에 실행하고 실패와 요약만 보여 준다. 자세한 출력은 test/out/<이름>.log
 *   npm test                     모두
 *   npm run test:changed         지난번에 통과한 뒤로 관련된 파일이 바뀐 것만 (기준 커밋을 주면 그 뒤로 바뀐 것: -- --changed main)
 *   npm test -- edit gui-xfer    이름에 그 글자가 들어간 것만
 *   옵션: --node  --gui  --shard 1/3  --list  --accept(지금 화면을 새 기준으로)  --strict(건너뛴 것도 실패로)  --no-retry
 *         --jobs 2(동시에 몇 개까지)  --show(화면 테스트의 창을 보면서, 하나씩)
 * 실패하면 예상값과 실제값이 함께 나온다 (lib/explain.js). 테스트 하나만 볼 때도 node test/이름.js 대신 npm test -- 이름 으로 돌린다.
 * 여러 개를 동시에, 다른 프로그램보다 낮은 순위로 돌린다. 남은 메모리가 적으면 알아서 줄인다.
 * 시험용 SSH·FTP 서버는 쓰는 테스트마다 따로 띄우고(포트와 폴더도 따로, test/lib/servers.js) 끝나면 끈다.
 */
const { spawn, spawnSync, execFileSync } = require('child_process');
const crypto = require('crypto'), fs = require('fs'), net = require('net'), os = require('os'), path = require('path');
const { select, stale, snapshot, deps } = require('./lib/select'), { fresh } = require('./lib/servers');

const EXPLAIN = path.join(__dirname, 'lib', 'explain.js');
const ROOT = path.join(__dirname, '..'), OUT = path.join(__dirname, 'out');
const WIN = process.platform === 'win32';
const LIMIT = 240000;      // 테스트 하나의 제한 시간
const MOST = Math.max(1, Math.min(4, os.cpus().length - 2)); // 동시에 몇 개까지. PC 를 쓰는 사람 몫으로 코어 두 개는 남긴다
const ROOM = 250 * 1024 * 1024; // 남은 메모리가 이보다 적으면 하나 더 시작하지 않는다 (화면 테스트 하나가 최대 370MB 쯤)
const PASSED = path.join(OUT, 'passed.json'); // 테스트마다 마지막으로 통과했을 때의 파일들
const TIMES = path.join(OUT, 'times.json'); // 테스트마다 지난번에 걸린 시간

function parseArgs(argv) {
  const o = { names: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = argv[i + 1];
    if (a === '--changed') { o.changed = true; if (next && !next.startsWith('-')) { o.base = next; i++; } }
    else if (a === '--shard') { const m = /^(\d+)\/(\d+)$/.exec(next || ''); if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Error('--shard 는 1/3 처럼 씁니다.'); o.shard = [+m[1], +m[2]]; i++; }
    else if (a === '--jobs') { if (!/^[1-9]\d?$/.test(next || '')) throw new Error('--jobs 는 2 처럼 씁니다.'); o.jobs = +next; i++; }
    else if (['--node', '--gui', '--list', '--accept', '--strict', '--no-retry', '--show'].includes(a)) o[a.slice(2)] = true;
    else if (a.startsWith('-')) throw new Error('모르는 옵션: ' + a);
    else o.names.push(a);
  }
  return o;
}

/** test 폴더의 테스트들 */
function discover() {
  return fs.readdirSync(__dirname).filter((n) => /^(gui-.+|integration\d*|.+-test)\.js$/.test(n)).sort().map((n) => {
    const file = path.join(__dirname, n), text = fs.readFileSync(file, 'utf8');
    return {
      name: n.slice(0, -3), file, gui: n.startsWith('gui-'), electron: /require\('electron'\)|lib\/gui'/.test(text), deps: deps(file),
      ssh: /S\.port\(222[2-7]\)/.test(text), ftp: /S\.port\(212[12]\)/.test(text),
    };
  });
}

function changedFiles(base) {
  const git = (...a) => execFileSync('git', ['-c', 'core.quotepath=false', ...a], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const from = base ? git('merge-base', base, 'HEAD')[0] : 'HEAD';
  return [...new Set([...git('diff', '--name-only', from), ...git('ls-files', '--others', '--exclude-standard')])];
}

const allFiles = () => execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

/** 출력에서 실패한 줄과 그 설명만 */
function failures(text) {
  const out = [], lines = text.split(/\r?\n/);
  const bad = /^\s*(FAIL\b|ERROR\b|✘)/, end = /^\s*(PASS\b|✔|FAIL\b|ERROR\b|✘|SHOT\b|실패|통과|결과|모두)|^\s*$/;
  for (let i = 0; i < lines.length; i++) {
    if (!bad.test(lines[i])) continue;
    out.push(lines[i].trim().slice(0, 500));
    let at = 0; // 부른 곳은 둘까지만
    for (let k = 1; k <= 20 && i + k < lines.length && !end.test(lines[i + k]); k++) {
      const l = lines[i + k].trim();
      if (!/^at /.test(l) || ++at <= 2) out.push('    ' + l.slice(0, /^(예상|실제|다른 곳|기다린 것|화면|참고): /.test(l) ? 1600 : 200));
    }
  }
  return out;
}

const countPass = (text) => (text.match(/^\s*(PASS\b|✔)/gm) || []).length;
const portOpen = (port) => new Promise((res) => { const s = net.connect({ host: '127.0.0.1', port }); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); s.setTimeout(1000, () => { s.destroy(); res(false); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killTree(p) {
  if (p.exitCode !== null || p.signalCode) return;
  if (WIN) spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-p.pid, 'SIGKILL'); } catch (_) { p.kill('SIGKILL'); } }
}

const kids = new Set(), wiping = [];
/** 테스트가 쓰는 시험 서버의 포트와 폴더. gui-main 은 화면에 포트가 나오므로 기본 포트 그대로 */
const SERVED = ['gui-main', 'integration', 'integration2', 'integration3', 'integration4', 'edit-test', 'sync-test', 'servercopy-test'];
const servedEnv = (t) => ({ RM_SERVER_SHIFT: String((SERVED.indexOf(t.name) < 0 ? SERVED.length : SERVED.indexOf(t.name)) * 200), RM_SERVER_DIR: path.join(fs.realpathSync.native(os.tmpdir()), 'rm-srv-' + crypto.createHash('md5').update(ROOT).digest('hex').slice(0, 6), t.name) });

/** 테스트마다 따로 쓰는 임시 폴더. 끝난 뒤에 여기서 지운다 (테스트가 스스로 지우면 프로그램이 아직 잡고 있어 남는다) */
const TMP = path.join(fs.realpathSync.native(os.tmpdir()), 'rm-test-' + crypto.createHash('md5').update(ROOT).digest('hex').slice(0, 6));
const wipe = (dir) => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});

function start(cmd, args, logFile, env) {
  const fd = fs.openSync(logFile, 'w');
  const p = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', fd, fd], windowsHide: true, detached: !WIN, env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...env } });
  fs.closeSync(fd);
  kids.add(p);
  p.on('exit', () => kids.delete(p));
  p.on('error', () => kids.delete(p));
  return p;
}

/** 시험 서버. 이미 다른 것이 쓰는 포트면 잠시 기다려 본다 (다른 작업 폴더의 테스트가 끝나기를) */
async function server(label, ports, cmd, args, env, again = 3) {
  for (let t = 0; ; t++) {
    const used = []; for (const p of ports) if (await portOpen(p)) used.push(p);
    if (!used.length) break;
    if (t >= 60) throw new Error(`${label}: 포트 ${used.join(', ')} 을(를) 다른 프로그램이 쓰고 있습니다. 켜 둔 시험 서버를 끄고 다시 실행하세요.`);
    if (!t) console.log(`${label}: 포트를 쓰는 다른 테스트가 끝나기를 기다립니다…`);
    await sleep(2000);
  }
  const p = start(cmd, args, path.join(OUT, label + '.log'), env);
  for (let i = 0; i < 100; i++) {
    if (p.exitCode !== null) break;
    let up = true; for (const x of ports) up = up && await portOpen(x);
    if (up) return p;
    await sleep(100);
  }
  killTree(p);
  // 다른 실행이 같은 순간에 띄웠으면 서로 부딪친다. 조금씩 다르게 쉬었다가 다시
  if (again) { await sleep(500 + Math.random() * 3000); return server(label, ports, cmd, args, env, again - 1); }
  throw new Error(`${label} 을(를) 띄우지 못했습니다: ${fs.readFileSync(path.join(OUT, label + '.log'), 'utf8').trim().split('\n').pop()}`);
}

let py; // 한 번만 찾는다
const python = () => (py !== undefined ? py : py = ['python', 'python3', 'py'].find((c) => { const r = spawnSync(c, ['-c', 'import pyftpdlib'], { windowsHide: true }); return !r.error && r.status === 0; }) || null);

function runOne(t, opts) {
  return new Promise((resolve) => {
    const t0 = Date.now(), logFile = path.join(OUT, t.name + '.log');
    const args = ['-r', EXPLAIN, t.file, ...(t.gui ? [path.join(OUT, t.name)] : [])];
    // 화면 테스트는 폴더 이름이 화면에 나오므로 스스로 정한다 (lib/gui.js)
    const tmp = path.join(TMP, t.gui ? t.name.slice(4) : t.name);
    if (!t.gui) fs.mkdirSync(tmp, { recursive: true });
    const p = start(t.electron ? require('electron') : process.execPath, args, logFile, { ...(!t.gui && { TEMP: tmp, TMP: tmp, TMPDIR: tmp }), ...(served(t) && servedEnv(t)), ...(opts.accept && { RM_ACCEPT_SHOTS: '1' }), ...(opts.show && { RM_SHOW: '1' }) });
    let late = false;
    const timer = setTimeout(() => { late = true; killTree(p); }, LIMIT);
    const done = (code) => {
      clearTimeout(timer);
      wiping.push(wipe(tmp));
      const text = fs.readFileSync(logFile, 'utf8'), fails = failures(text);
      if (late) fails.push(`${LIMIT / 1000}초 안에 끝나지 않아 멈췄습니다.`);
      const ok = code === 0 && !fails.length;
      if (!ok && !fails.length) fails.push(`종료 코드 ${code}: ` + text.trim().split('\n').slice(-4).join('\n    '));
      resolve({ name: t.name, ok, fails, passed: countPass(text), ms: Date.now() - t0, shots: [...text.matchAll(/^SHOT (.+)$/gm)].map((m) => m[1]), skipped: /^\s*\(.*건너뜀.*\)\s*$/m.test(text) });
    };
    p.on('exit', done);
    p.on('error', () => done(-1));
  });
}

const served = (t) => t.ssh || t.ftp;
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return {}; } };

const readPassed = () => { const { snaps = [], tests = {} } = readJson(PASSED); return Object.fromEntries(Object.entries(tests).map(([k, i]) => [k, snaps[i]])); };

/** 앞에서부터 차례로, 동시에 most 개까지. 메모리가 모자라면 도는 것이 끝나기를 기다린다 (하나는 늘 돈다) */
async function pool(jobs, most, { free = os.freemem, gap = 1500, room = ROOM } = {}) {
  const q = [...jobs], running = new Set(); let failed = null;
  while (q.length || running.size) {
    if (q.length && !failed && running.size < most && (!running.size || free() > room)) {
      const p = q.shift()().catch((e) => { failed = failed || e; }).finally(() => running.delete(p));
      running.add(p);
      await sleep(q.length ? gap : 0); // 방금 켠 것이 메모리를 차지한 뒤에 다시 재고, 한꺼번에 켜지지 않게
    } else if (failed && !running.size) break;
    else await Promise.race([...running, ...(q.length && running.size < most ? [sleep(1000)] : [])]);
  }
  if (failed) throw failed;
}

/** GitHub 에서는 실패한 까닭을 실행 화면 위에 적는다 (기록 전체는 로그인해야 볼 수 있다) */
const annotate = (title, text) => `::error title=${title.replace(/[,:\r\n]/g, ' ')}::${text.slice(0, 3000).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A')}`;
const onGithub = (title, text) => { if (process.env.GITHUB_ACTIONS) console.log(annotate(title, text)); };

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let tests = discover();
  if (opts.names.length) tests = tests.filter((t) => opts.names.some((n) => t.name === n || t.name.includes(n)));
  let now = null; try { now = snapshot(ROOT, allFiles()); } catch (_) { /* git 이 없으면 기록하지 않는다 */ }
  if (opts.changed) { const s = opts.base || !now ? select(ROOT, tests, changedFiles(opts.base)) : stale(ROOT, tests, readPassed(), now); tests = tests.filter((t) => s.has(t.name)); }
  if (opts.node !== opts.gui) tests = tests.filter((t) => t.gui === !!opts.gui);
  if (opts.shard) tests = tests.filter((_, i) => i % opts.shard[1] === opts.shard[0] - 1);
  if (opts.list) return console.log(tests.map((t) => t.name).join('\n') || '(없음)');
  if (!tests.length) { console.log(opts.changed ? '바뀐 파일과 관련된 테스트가 없습니다.' : '맞는 테스트가 없습니다.'); process.exitCode = opts.changed ? 0 : 1; return; }

  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now(), results = [], notes = [];
  /** 시험 서버를 띄우고 fn 을 부른 뒤 끈다. 서버가 필요 없는 테스트면 fn 만 */
  const withServers = async (t, fn) => {
    if (!served(t)) return fn();
    const env = servedEnv(t), at = (n) => n + +env.RM_SERVER_SHIFT, up = [];
    fresh(env.RM_SERVER_DIR);
    try {
      if (t.ssh) up.push(server(`시험 SSH 서버 (${t.name})`, [2222, 2223, 2224, 2225, 2226, 2227].map(at), process.execPath, [path.join(__dirname, 'sftp-server.js')], env));
      if (t.ftp && python()) up.push(server(`시험 FTP 서버 (${t.name})`, [2121, 2122].map(at), python(), [path.join(__dirname, 'ftp-server.py')], env));
      await Promise.all(up);
      return await fn();
    } finally {
      for (const p of await Promise.allSettled(up)) if (p.value) killTree(p.value);
      try { fs.rmSync(env.RM_SERVER_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) {}
    }
  };
  if (tests.some((t) => t.ftp) && !python()) {
    notes.push('FTP 점검을 하지 못했습니다 (python 과 pyftpdlib 필요: pip install pyftpdlib).');
    // FTP 가 꼭 있어야 하는 것은 돌려도 실패만 한다. 있을 때만 점검하는 것은 그대로 돌린다
    tests = tests.filter((t) => !(t.ftp && t.ssh) || (notes.push('  실행하지 않음: ' + t.name), false));
  }
  // 지난번에 오래 걸린 것부터 시작해야 마지막에 하나만 남아 기다리지 않는다. 처음이면 파일이 큰 것부터
  const took = readJson(TIMES), cost = (t) => took[t.name] || fs.statSync(t.file).size / 1000;
  const longest = (list) => [...list].sort((a, b) => cost(b) - cost(a));
  const jobs = (list) => longest(list).map((t) => () => withServers(t, async () => { results.push(await runOne(t, opts)); }));
  const gui = jobs(tests.filter((t) => t.gui)), node = jobs(tests.filter((t) => !t.gui));
  if (opts.jobs || opts.show) await pool([...gui, ...node], opts.show ? 1 : opts.jobs);
  // Node 테스트는 메모리와 CPU 를 거의 안 쓰고 대부분 기다리기만 하므로 화면 테스트와 따로 센다
  else await Promise.all([pool(gui, MOST, { gap: 700 }), pool(node, 3, { gap: 100 })]);

  // 화면 테스트는 PC 사정으로 틀릴 수 있어, 다른 것이 다 끝난 뒤 한 번 더. 두 번째에 통과해도 숨기지 않고 알린다
  if (!opts['no-retry']) for (const r of results.filter((x) => !x.ok)) {
    const t = tests.find((x) => x.name === r.name); if (!t.gui) continue;
    fs.copyFileSync(path.join(OUT, r.name + '.log'), path.join(OUT, r.name + '.first.log')); // 처음 실패한 까닭을 볼 수 있게
    let again; await withServers(t, async () => { again = await runOne(t, opts); });
    if (again.ok) { notes.push(`가끔 실패: ${r.name} (처음엔 실패, 다시 하니 통과, 까닭은 test/out/${r.name}.first.log) ${r.fails.slice(0, 5).map((x) => x.trim()).join(' / ')}`); Object.assign(r, again); }
  }
  for (const r of results) if (r.ok) took[r.name] = r.ms;
  if (now && !opts.accept) { // --accept 는 확인을 건너뛰므로 통과로 치지 않는다
    const p = readPassed(); for (const r of results) if (r.ok) p[r.name] = now; else delete p[r.name];
    const snaps = [...new Set(Object.values(p))]; fs.writeFileSync(PASSED, JSON.stringify({ snaps, tests: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, snaps.indexOf(v)])) }));
  }
  fs.writeFileSync(TIMES, JSON.stringify(took, null, 1));

  await Promise.all(wiping);
  const bad = results.filter((r) => !r.ok);
  for (const r of bad) console.log(`✘ ${r.name}  (test/out/${r.name}.log)\n${r.fails.slice(0, 40).map((x) => '  ' + x).join('\n')}${r.fails.length > 40 ? `\n  … ${r.fails.length - 40}줄 더` : ''}`);
  for (const r of results.filter((x) => x.shots.length)) console.log(`◪ ${r.name}: 화면이 달라짐 — ${r.shots.join(', ')}  (test/out/${r.name}/*.before.png, *.after.png)`);
  for (const r of results.filter((x) => x.skipped)) notes.push(`일부 건너뜀: ${r.name}`);
  for (const r of bad) onGithub(r.name, r.fails.slice(0, 40).join('\n'));
  if (opts.strict && notes.length) onGithub('건너뛴 점검', notes.join('\n'));
  for (const n of notes) console.log('※ ' + n);
  fs.writeFileSync(path.join(OUT, 'last.json'), JSON.stringify(results.sort((a, b) => b.ms - a.ms), null, 1));
  console.log(`${bad.length ? '실패' : '통과'}: 테스트 ${results.length - bad.length}/${results.length}, 확인 ${results.reduce((n, r) => n + r.passed, 0)}개, ${Math.round((Date.now() - t0) / 1000)}초`);
  if (bad.length || (opts.strict && notes.some((n) => /하지 못했|실행하지 않음|건너뜀/.test(n)))) process.exitCode = 1;
}

module.exports = { annotate, parseArgs, failures, countPass, discover, pool };
if (require.main === module) {
  const stop = () => { for (const p of kids) killTree(p); process.exit(130); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) {} // 띄운 테스트도 물려받는다
  main().catch((e) => { console.error(e.message); onGithub('테스트를 돌리지 못함', e.stack || e.message); process.exitCode = 1; });
}
