'use strict';
/**
 * 서버에서 지금 실행 중인 셸 스크립트: 목록, 멈추기, 출력 파일 찾기, 끝났는지 확인.
 * "sh 라는 글자가 있는 명령"이 아니라, 셸이 실행하고 있는 파일을 찾는다 (vi test.sh 는 빼고, 확장자 없는 스크립트는 넣는다).
 * 목록은 어느 유닉스에나 있는 ps 로, 시작 시각·한글 이름·출력 파일은 리눅스의 /proc 에서 읽는다 (없으면 없는 대로).
 */
const path = require('path').posix;
const q = (x) => "'" + x.replace(/'/g, "'\\''") + "'";

// 긴 java 명령줄이 수천 개면 그것만 몇 MB 라 앞부분만 받는다
const PS = (user) => `ps -e -o pid= -o ppid= -o uid= -o ${user}= -o etime= -o pcpu= -o args= 2>/dev/null | cut -c1-600`;
const LIST_SH = `UNIX95=; export UNIX95; echo "RMPS $$"; id; x=$(${PS('user:32')}); [ -n "$x" ] || x=$(${PS('user')}); printf '%s\\n' "$x"`;
/** st 번호 → v 에 시작 시각. 끝나고 뒷정리만 남은 것(Z)은 없는 것으로 친다. 같은 번호를 다른 프로그램이 받았는지는 이것으로 안다 */
const ST = 'st() { v=; { read -r s </proc/$1/stat; } 2>/dev/null || return 1; s=${s##*") "}; set -- $s; [ "$1" = Z ] || v=${20}; }; ';
/** same 번호:시각 → 아직 그 프로그램인지. 시각을 모르는 서버(리눅스가 아님)는 번호만 본다 */
const SAME = ST + 'same() { p=${1%%:*}; k=${1#*:}; if [ -n "$k" ]; then st $p; [ "$v" = "$k" ]; else ps -p $p >/dev/null 2>&1; fi; }; ';
// 프로세스마다 프로그램을 띄우지 않게 한꺼번에 읽는다. ls 는 "이름 -> 가리키는 곳" 으로 낸다
const LINKS = (files) => `ls -ld ${files.join(' ')} 2>/dev/null`;
const DETAIL_SH = (pids, files) => ST + `[ -r /proc/$$/stat ] || exit 0; for p in ${pids.join(' ')}; do st $p && echo "P $p $v"; done; echo RMLINK; `
  + LINKS([...pids.map((p) => `/proc/${p}/cwd`), ...files.flatMap((p) => [`/proc/${p}/fd/1`, `/proc/${p}/fd/2`])])
  + `; echo RMCMD; head -v -c 8000 ${pids.map((p) => `/proc/${p}/cmdline`).join(' ')} 2>/dev/null | tr '\\000' '\\001'`;
const STOP_SH = (items, sig) => SAME + `echo RMOK; for x in ${items.join(' ')}; do same $x && kill -${sig} \${x%%:*}; done; `
  + `n=0; while [ $n -lt 20 ]; do l=; for x in ${items.join(' ')}; do same $x && l="$l \${x%%:*}"; done; [ -z "$l" ] && break; sleep 0.2 2>/dev/null || { sleep 1; n=$((n+4)); }; n=$((n+1)); done; echo "RMLEFT$l"`;
const ALIVE_SH = (items) => SAME + `echo RMOK; for x in ${items.join(' ')}; do same $x && echo "A \${x%%:*}"; done`;
const FILES_SH = (pids) => `echo RMOK; ${LINKS(pids.flatMap((p) => [`/proc/${p}/fd/1`, `/proc/${p}/fd/2`]))}`;

const SHELLS = /^-?(sh|bash|dash|ash|zsh|csh|tcsh|[mp]?d?ksh\d*|rksh|rbash)(\.exe)?$/;
const base = (s) => s.slice(s.lastIndexOf('/') + 1);
const num = (x) => { const n = Number(x); if (!Number.isInteger(n) || n < 2) throw new Error('잘못된 프로세스 번호입니다.'); return n; };

/** 명령줄(낱말 배열)이 셸로 파일을 실행하는 것이면 그 파일, 아니면 null */
function scriptOf(argv) {
  let i = 0;
  if (/^busybox$/.test(base(argv[0] || ''))) i = 1;
  if (!SHELLS.test(base(argv[i] || ''))) return null;
  const csh = /csh/.test(base(argv[i]));
  for (i++; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') return argv[i + 1] || null;
    if (a === '--rcfile' || a === '--init-file') { i++; continue; }
    if (/^--/.test(a)) continue;
    if (/^[-+]./.test(a)) {
      if (/[cs]/.test(a.slice(1)) && a[0] === '-' && !(csh && !/c/.test(a))) return null; // -c 명령, -s 표준 입력
      if (/[oO]$/.test(a)) i++; // -o pipefail
      continue;
    }
    return a && a !== '-' ? a : null;
  }
  return null;
}

/** ps 의 걸린 시간 [[일-]시:]분:초 → 초 */
function seconds(t) {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(t);
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + m[3] * 60 + +m[4] : 0;
}

function parseList(out) {
  const at = out.indexOf('RMPS');
  if (at < 0) return null;
  const lines = out.slice(at).split('\n'), procs = new Map();
  let uid = -1;
  for (const l of lines) {
    const u = uid < 0 && /^uid=(\d+)/.exec(l);
    if (u) { uid = +u[1]; continue; }
    const m = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*?)\s*$/.exec(l);
    if (m) procs.set(+m[1], { pid: +m[1], ppid: +m[2], uid: +m[3], user: m[4], secs: seconds(m[5]), cpu: parseFloat(m[6].replace(',', '.')) || 0, line: m[7], argv: m[7].split(/\s+/) });
  }
  const me = +(/^RMPS (\d+)/.exec(lines[0]) || [])[1]; // 목록을 읽는 이 명령 자신은 뺀다
  if (me) for (const k of [{ pid: me }, ...kidsOf(me, procs)]) procs.delete(k.pid);
  return { uid, procs };
}

/** 누가 시작했는지: 위로 거슬러 올라가 처음 만나는 뜻있는 것 */
function startedBy(p, procs, rows) {
  const seen = new Set();
  for (let up = procs.get(p.ppid); up && !seen.has(up.pid); up = procs.get(up.ppid)) {
    seen.add(up.pid);
    if (up.pid === 1) break;
    if (rows.has(up.pid)) return { kind: 'script', name: base(rows.get(up.pid).script), pid: up.pid };
    const n = base(up.argv[0] || '').replace(/[:\]]*$/, '').replace(/^[-[]/, '');
    if (/^(cron|crond|anacron|fcron)$/i.test(n)) return { kind: 'cron' };
    if (/^atd$/.test(n)) return { kind: 'at' };
    if (/^sshd/.test(n)) return { kind: 'ssh' };
    if (/^(screen|tmux)/i.test(n)) return { kind: 'screen', name: n.toLowerCase().replace(/ .*/, '') };
    if (SHELLS.test(n) || /^(sudo|su|login|env|nohup|timeout|setsid|flock|nice|ionice|runuser|script|time)$/.test(n)) continue;
    return { kind: 'other', name: n };
  }
  return { kind: 'gone' };
}

/** pid 아래에 딸린 것 모두 (가까운 것부터) */
function kidsOf(pid, procs) {
  const under = new Map(), out = [];
  for (const p of procs.values()) { if (!under.has(p.ppid)) under.set(p.ppid, []); under.get(p.ppid).push(p); }
  const walk = [pid], seen = new Set(walk);
  while (walk.length) for (const k of under.get(walk.shift()) || []) if (!seen.has(k.pid)) { seen.add(k.pid); out.push(k); walk.push(k.pid); }
  return out;
}

/** 스크립트인 것만. 스크립트가 ( … ) 나 파이프로 갈라져 나온 자기 자신은 따로 세지 않는다 */
function pickScripts(procs) {
  const rows = new Map();
  for (const p of procs.values()) { p.script = scriptOf(p.argv); if (p.script) rows.set(p.pid, p); }
  for (const p of [...rows.values()]) { const up = procs.get(p.ppid); if (up && up.script && up.line === p.line) p.fork = true; }
  for (const [pid, p] of rows) if (p.fork) rows.delete(pid);
  return rows;
}

const isFile = (f) => f[0] === '/' && !/^\/(dev|proc)\//.test(f) && !/ \(deleted\)$/.test(f);
/** ls 로 읽은 /proc 의 연결: [{ pid, what: 'cwd' | 'fd/1' | 'fd/2', to }] */
const links = (out) => [...out.matchAll(/ \/proc\/(\d+)\/(cwd|fd\/[12]) -> (.*)$/gm)].map((m) => ({ pid: +m[1], what: m[2], to: m[3] }));

async function run(f, script, opts) {
  try { return await f._sh(script, [], { timeout: 15000, ...opts }); }
  catch (e) { throw /exec/i.test(e.message) ? new Error('이 서버는 명령 실행을 막아 두어 실행 중인 스크립트를 볼 수 없습니다.') : e; }
}

async function snapshot(f) {
  let got = null, said = null;
  // 서버가 몹시 바쁘면 프로그램을 띄우지 못해 빈 답이 오기도 한다: 한 번만 더
  for (let i = 0; i < 2 && !(got && got.procs.size); i++) got = parseList((said = await run(f, LIST_SH)).out);
  if (!got || !got.procs.size) {
    const why = f.fromRaw(said.err.trim() || said.out.trim()).slice(0, 300);
    throw new Error('이 서버에서는 실행 중인 프로그램 목록을 읽을 수 없습니다. 명령 실행이 막혀 있거나 ps 를 쓸 수 없습니다.\n서버의 답: ' + (why || '(없음)'));
  }
  return got;
}

/** 시작 시각, 정확한 명령줄, 폴더, 출력 파일을 채운다 */
async function detail(f, procs, pids, files = []) {
  if (!pids.length) return;
  const { out } = await run(f, DETAIL_SH(pids, files)), l = out.indexOf('RMLINK\n'), c = out.indexOf('RMCMD\n', l);
  if (l < 0 || c < 0) return;
  for (const m of out.slice(0, l).matchAll(/^P (\d+) (\d*)$/gm)) if (procs.has(+m[1])) procs.get(+m[1]).start = m[2];
  for (const x of links(out.slice(l, c))) {
    const p = procs.get(x.pid);
    if (!p) continue;
    if (x.what === 'cwd') p.cwd = x.to; else if (isFile(x.to)) (p.files = p.files || []).push(x.to);
  }
  const parts = out.slice(c + 6).split(/(?:^|\n)==> \/proc\/(\d+)\/cmdline <==\n/);
  for (let i = 1; i < parts.length; i += 2) {
    const a = parts[i + 1].replace(/\x01+\n?$/, '').split('\x01'), p = procs.get(+parts[i]);
    if (p && a[0]) p.argv = a.map((x) => x.replace(/\n/g, ' '));
  }
}

/** light: 개수와 파일 표시에 필요한 만큼만 (출력 파일은 찾지 않음) */
async function list(f, light) {
  const { uid, procs } = await snapshot(f);
  let rows = pickScripts(procs);
  const mine = light ? [] : [...rows.values()].filter((p) => p.uid === uid).flatMap((p) => [p.pid, ...kidsOf(p.pid, procs).filter((k) => k.uid === uid).slice(0, 10).map((k) => k.pid)]);
  const asked = [...new Set([...rows.keys(), ...mine])].slice(0, 300);
  await detail(f, procs, asked, mine.slice(0, 200));
  if (asked.some((pid) => procs.get(pid).start)) for (const pid of asked) if (!procs.get(pid).start) procs.delete(pid); // 그 사이 끝난 것
  rows = pickScripts(procs); // 정확한 명령줄로 다시
  const show = (raw) => f.fromRaw(raw), out = [];
  for (const p of rows.values()) {
    const kids = kidsOf(p.pid, procs), real = kids.filter((k) => !k.fork);
    const full = p.script[0] === '/' ? p.script : p.cwd && p.cwd[0] === '/' ? p.cwd + '/' + p.script : '';
    const logs = [...new Set([p, ...kids].flatMap((k) => k.files || []))].slice(0, 6);
    out.push({
      pid: p.pid, start: p.start || '', line: p.line, own: p.uid === uid, user: show(p.user), secs: p.secs,
      cpu: Math.round([p, ...kids].reduce((a, k) => a + k.cpu, 0) * 10) / 10,
      name: base(show(p.script)), path: full ? path.normalize(show(full)) : '', args: show(p.argv.slice(p.argv.indexOf(p.script) + 1).join(' ')),
      kids: real.map((k) => base(show(k.script || k.argv[0] || '')).replace(/^-/, '')), by: { ...startedBy(p, procs, rows) },
      logs: logs.map((raw) => ({ raw, path: show(raw) })),
    });
  }
  for (const r of out) { if (r.by.name) r.by.name = show(r.by.name); }
  // 같은 스크립트가 여럿이면 표시. 스크립트가 자기 자신을 다시 부른 것은 겹친 것이 아니다
  for (const r of out) {
    const same = out.filter((x) => x !== r && r.path && x.path === r.path && x.by.pid !== r.pid && r.by.pid !== x.pid);
    r.copies = same.length + 1; r.sameArgs = same.some((x) => x.args === r.args);
  }
  return out.sort((a, b) => b.own - a.own || (b.copies > 1) - (a.copies > 1) || a.path.localeCompare(b.path) || a.pid - b.pid);
}

/* ---- sudo: 설정에서 켰을 때만, 다른 계정이 돌리는 것에만 ---- */
const passwords = new WeakMap(); // 연결 → 이번 접속 동안만 기억하는 sudo 비밀번호. 저장하지 않는다
/** 관리자 권한으로 실행. 비밀번호가 필요하면 { state: 'password' } */
async function asRoot(f, script, password) {
  const cmd = (opt) => `LC_ALL=C sudo ${opt} sh -c ${q(script)}`;
  const why = (err) => {
    if (/not in the sudoers|not allowed|may not run/i.test(err)) return '이 계정은 이 서버에서 sudo 를 쓸 수 없습니다. 서버 관리자에게 문의하세요.';
    if (/must have a tty|no tty/i.test(err)) return '이 서버의 sudo 는 터미널에서만 쓸 수 있습니다 (requiretty). 터미널에서 직접 멈추세요.';
    if (/not found/i.test(err)) return '이 서버에 sudo 가 없습니다.';
    return 'sudo 를 실행하지 못했습니다: ' + f.fromRaw(err).trim().slice(0, 300);
  };
  let r = await run(f, cmd('-n'));
  if (r.out.includes('RMOK')) return r;
  if (!/password/i.test(r.err)) throw new Error(why(r.err));
  const pw = password || passwords.get(f.conn);
  if (!pw) return { state: 'password' };
  r = await run(f, cmd("-S -p ''"), { input: Buffer.from(pw + '\n') }); // 명령줄에 적으면 서버의 다른 사람에게 보인다
  if (r.out.includes('RMOK')) { passwords.set(f.conn, pw); return r; }
  passwords.delete(f.conn);
  if (/incorrect|try again|sorry|password/i.test(r.err) && !/sudoers|not allowed/i.test(r.err)) return { state: 'password', wrong: true };
  throw new Error(why(r.err));
}

/** 목록에서 본 그 스크립트가 아직 그것인지 확인하고, 딸린 것까지 { root, tree } */
async function target(f, t) {
  const pid = num(t.pid), { uid, procs } = await snapshot(f), root = procs.get(pid);
  if (!root || root.line !== t.line) return null;
  const tree = [root, ...kidsOf(pid, procs)].slice(0, 300);
  await detail(f, procs, tree.map((p) => p.pid));
  for (const p of tree) p.script = scriptOf(p.argv);
  if (t.start && root.start !== t.start) return null;
  return { uid, root, tree };
}

/** 딸린 것까지 멈춘다. 반환 { state: 'done' | 'gone' | 'left' | 'password', left: [이름] } */
async function stop(f, t, { force, sudo, password } = {}) {
  const x = await target(f, t);
  if (!x) return { state: 'gone' };
  const others = x.tree.some((p) => p.uid !== x.uid) && x.uid !== 0;
  if (x.root.uid !== x.uid && x.uid !== 0 && !sudo) throw new Error('다른 계정이 실행한 스크립트입니다. ⚙ 설정 → 연결 · 터미널에서 sudo 사용을 켜면 멈출 수 있습니다.');
  const script = STOP_SH(x.tree.map((p) => `${p.pid}:${p.start || ''}`), force ? 'KILL' : 'TERM'); // 스크립트를 먼저: 딸린 것이 죽었다고 다음 줄로 넘어가지 않게
  const r = others && sudo ? await asRoot(f, script, password) : await run(f, script);
  if (r.state) return r;
  const m = /RMLEFT([\d ]*)/.exec(r.out);
  if (!m) throw new Error('멈추지 못했습니다: ' + (f.fromRaw(r.err).trim() || '서버가 답하지 않습니다.'));
  const ids = new Set(m[1].split(' ').filter(Boolean).map(Number)), left = x.tree.filter((p) => ids.has(p.pid));
  return { state: left.length ? 'left' : 'done', left: left.map((p) => base(f.fromRaw(p.script || p.argv[0]))), foreign: left.some((p) => p.uid !== x.uid) && !sudo };
}

/** 다른 계정 스크립트의 출력 파일 (내 것은 목록에 이미 있다) */
async function logs(f, t, { sudo, password } = {}) {
  const x = await target(f, t);
  if (!x) return { state: 'gone' };
  const script = FILES_SH(x.tree.slice(0, 20).map((p) => p.pid)), r = sudo && x.root.uid !== x.uid && x.uid !== 0 ? await asRoot(f, script, password) : await run(f, script);
  return r.state ? r : { state: 'done', logs: [...new Set(links(r.out).map((l) => l.to).filter(isFile))].slice(0, 6).map((raw) => ({ raw, path: f.fromRaw(raw) })) };
}

/** 아직 돌고 있는 것의 번호 */
async function alive(f, items) {
  const r = await run(f, ALIVE_SH(items.map((t) => `${num(t.pid)}:${/^\d*$/.test(t.start) ? t.start : ''}`)));
  if (!r.out.includes('RMOK')) throw new Error('확인하지 못했습니다.');
  return [...r.out.matchAll(/^A (\d+)$/gm)].map((m) => +m[1]);
}

/** getShell(id): 파일 연결이나 터미널의 연결로 명령을 실행할 수 있는 것 */
function registerProcs({ handle, getShell }) {
  handle('procs:list', (id, light) => list(getShell(id), light));
  handle('procs:stop', (id, t, opts) => stop(getShell(id), t, opts));
  handle('procs:logs', (id, t, opts) => logs(getShell(id), t, opts));
  handle('procs:alive', (id, items) => alive(getShell(id), items));
}

module.exports = { registerProcs, list, stop, logs, alive, scriptOf, seconds, parseList, pickScripts, startedBy, kidsOf };
