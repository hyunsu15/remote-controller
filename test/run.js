'use strict';
/**
 * 테스트를 한 번에 실행하고 실패와 요약만 보여 준다. 자세한 출력은 test/out/<이름>.log
 *   npm test                     모두
 *   npm run test:changed         고친 파일과 관련된 것만 (기준 커밋을 주면 그 뒤로 바뀐 것: -- --changed main)
 *   npm test -- edit gui-xfer    이름에 그 글자가 들어간 것만
 *   옵션: --node  --gui  --shard 1/3  --list  --accept(지금 화면을 새 기준으로)  --strict(건너뛴 것도 실패로)  --no-retry
 * 시험용 SSH·FTP 서버(2222~2227, 2121·2122)는 필요할 때 스스로 띄우고 끝나면 끈다.
 */
const { spawn, spawnSync, execFileSync } = require('child_process');
const fs = require('fs'), net = require('net'), path = require('path');
const { select, deps } = require('./lib/select');

const ROOT = path.join(__dirname, '..'), OUT = path.join(__dirname, 'out');
const WIN = process.platform === 'win32';
const LIMIT = 240000;      // 테스트 하나의 제한 시간
const PARALLEL = 3;        // 시험 서버를 같이 쓰지 않는 Node 테스트를 동시에 몇 개까지

function parseArgs(argv) {
  const o = { names: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = argv[i + 1];
    if (a === '--changed') { o.changed = true; if (next && !next.startsWith('-')) { o.base = next; i++; } }
    else if (a === '--shard') { const m = /^(\d+)\/(\d+)$/.exec(next || ''); if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Error('--shard 는 1/3 처럼 씁니다.'); o.shard = [+m[1], +m[2]]; i++; }
    else if (['--node', '--gui', '--list', '--accept', '--strict', '--no-retry'].includes(a)) o[a.slice(2)] = true;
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
      ssh: /\b222[2-7]\b/.test(text), ftp: /\b212[12]\b/.test(text.replace(/files\.example\.com\D{1,3}212[12]/g, '')),
    };
  });
}

function changedFiles(base) {
  const git = (...a) => execFileSync('git', ['-c', 'core.quotepath=false', ...a], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const from = base ? git('merge-base', base, 'HEAD')[0] : 'HEAD';
  return [...new Set([...git('diff', '--name-only', from), ...git('ls-files', '--others', '--exclude-standard')])];
}

/** 출력에서 실패한 줄과 그 설명만 */
function failures(text) {
  const out = [], lines = text.split(/\r?\n/);
  const bad = /^\s*(FAIL\b|ERROR\b|✘)/, end = /^\s*(PASS\b|✔|FAIL\b|ERROR\b|✘|SHOT\b|실패|통과|결과|모두)|^\s*$/;
  for (let i = 0; i < lines.length; i++) {
    if (!bad.test(lines[i])) continue;
    out.push(lines[i].trim().slice(0, 500));
    for (let k = 1; k <= 3 && i + k < lines.length && !end.test(lines[i + k]); k++) out.push('    ' + lines[i + k].trim().slice(0, 200));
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

const kids = new Set();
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
async function server(label, ports, cmd, args, again = 3) {
  for (let t = 0; ; t++) {
    const used = []; for (const p of ports) if (await portOpen(p)) used.push(p);
    if (!used.length) break;
    if (t >= 60) throw new Error(`${label}: 포트 ${used.join(', ')} 을(를) 다른 프로그램이 쓰고 있습니다. 켜 둔 시험 서버를 끄고 다시 실행하세요.`);
    if (!t) console.log(`${label}: 포트를 쓰는 다른 테스트가 끝나기를 기다립니다…`);
    await sleep(2000);
  }
  const p = start(cmd, args, path.join(OUT, label + '.log'));
  for (let i = 0; i < 100; i++) {
    if (p.exitCode !== null) break;
    let up = true; for (const x of ports) up = up && await portOpen(x);
    if (up) return p;
    await sleep(100);
  }
  killTree(p);
  // 다른 실행이 같은 순간에 띄웠으면 서로 부딪친다. 조금씩 다르게 쉬었다가 다시
  if (again) { await sleep(500 + Math.random() * 3000); return server(label, ports, cmd, args, again - 1); }
  throw new Error(`${label} 을(를) 띄우지 못했습니다: ${fs.readFileSync(path.join(OUT, label + '.log'), 'utf8').trim().split('\n').pop()}`);
}

const python = () => ['python', 'python3', 'py'].find((c) => { const r = spawnSync(c, ['-c', 'import pyftpdlib'], { windowsHide: true }); return !r.error && r.status === 0; });

function runOne(t, opts) {
  return new Promise((resolve) => {
    const t0 = Date.now(), logFile = path.join(OUT, t.name + '.log');
    const args = t.electron ? [require.resolve('electron/cli.js'), t.file, ...(t.gui ? [path.join(OUT, t.name)] : [])] : [t.file];
    const p = start(process.execPath, args, logFile, opts.accept ? { RM_ACCEPT_SHOTS: '1' } : {});
    let late = false;
    const timer = setTimeout(() => { late = true; killTree(p); }, LIMIT);
    const done = (code) => {
      clearTimeout(timer);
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let tests = discover();
  if (opts.names.length) tests = tests.filter((t) => opts.names.some((n) => t.name === n || t.name.includes(n)));
  if (opts.changed) { const s = select(ROOT, tests, changedFiles(opts.base)); tests = tests.filter((t) => s.has(t.name)); }
  if (opts.node !== opts.gui) tests = tests.filter((t) => t.gui === !!opts.gui);
  if (opts.shard) tests = tests.filter((_, i) => i % opts.shard[1] === opts.shard[0] - 1);
  if (opts.list) return console.log(tests.map((t) => t.name).join('\n') || '(없음)');
  if (!tests.length) { console.log(opts.changed ? '바뀐 파일과 관련된 테스트가 없습니다.' : '맞는 테스트가 없습니다.'); process.exitCode = opts.changed ? 0 : 1; return; }

  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now(), results = [], notes = [], servers = [];
  /** 시험 서버는 쓰는 테스트가 도는 동안만 띄워 둔다 (다른 작업 폴더에서도 같은 포트를 쓴다) */
  const withServers = async (list, fn) => { try { await fn(await serve(list)); } finally { for (const p of servers.splice(0)) killTree(p); } };
  const serve = async (list) => {
    if (list.some((t) => t.ssh)) servers.push(await server('시험 SSH 서버', [2222, 2223, 2224, 2225, 2226, 2227], process.execPath, [path.join(__dirname, 'sftp-server.js')]));
    if (list.some((t) => t.ftp)) {
      const py = python();
      if (py) servers.push(await server('시험 FTP 서버', [2121, 2122], py, [path.join(__dirname, 'ftp-server.py')]));
      else {
        notes.push('FTP 점검을 하지 못했습니다 (python 과 pyftpdlib 필요: pip install pyftpdlib).');
        // FTP 가 꼭 있어야 하는 것은 돌려도 실패만 한다. 있을 때만 점검하는 것은 그대로 돌린다
        list = list.filter((t) => !(t.ftp && t.ssh) || (notes.push('  실행하지 않음: ' + t.name), false));
      }
    }
    return list;
  };
  const lane = async (list, n = 1) => { const q = [...list]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) results.push(await runOne(q.shift(), opts)); })); };
  const shared = (t) => t.ssh || t.ftp;
  // 화면 테스트는 PC 사정으로 틀릴 수 있어 한 번 더. 두 번째에 통과해도 숨기지 않고 알린다
  const guiLane = async (list) => {
    const from = results.length;
    await lane(list);
    if (!opts['no-retry']) for (const r of results.slice(from).filter((x) => !x.ok)) {
      const again = await runOne(list.find((t) => t.name === r.name), opts);
      if (again.ok) { notes.push(`가끔 실패: ${r.name} (처음엔 실패, 다시 하니 통과) ${r.fails[0]}`); Object.assign(r, again); }
    }
  };
  const of = (gui, own) => tests.filter((t) => t.gui === gui && shared(t) !== own);
  // 시험 서버를 같이 쓰는 것과 화면 테스트(초점을 다툰다)는 하나씩
  await Promise.all([withServers(of(false, false), (l) => lane(l)), lane(of(false, true), PARALLEL)]);
  await guiLane(of(true, true));
  await withServers(of(true, false), guiLane);

  const bad = results.filter((r) => !r.ok);
  for (const r of bad) console.log(`✘ ${r.name}  (test/out/${r.name}.log)\n${r.fails.slice(0, 12).map((x) => '  ' + x).join('\n')}${r.fails.length > 12 ? `\n  … ${r.fails.length - 12}줄 더` : ''}`);
  for (const r of results.filter((x) => x.shots.length)) console.log(`◪ ${r.name}: 화면이 달라짐 — ${r.shots.join(', ')}  (test/out/${r.name}/*.before.png, *.after.png)`);
  for (const r of results.filter((x) => x.skipped)) notes.push(`일부 건너뜀: ${r.name}`);
  for (const n of notes) console.log('※ ' + n);
  fs.writeFileSync(path.join(OUT, 'last.json'), JSON.stringify(results.sort((a, b) => b.ms - a.ms), null, 1));
  console.log(`${bad.length ? '실패' : '통과'}: 테스트 ${results.length - bad.length}/${results.length}, 확인 ${results.reduce((n, r) => n + r.passed, 0)}개, ${Math.round((Date.now() - t0) / 1000)}초`);
  if (bad.length || (opts.strict && notes.some((n) => /하지 못했|실행하지 않음|건너뜀/.test(n)))) process.exitCode = 1;
}

module.exports = { parseArgs, failures, countPass, discover };
if (require.main === module) {
  const stop = () => { for (const p of kids) killTree(p); process.exit(130); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
