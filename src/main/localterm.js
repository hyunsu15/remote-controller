'use strict';
/**
 * 내 PC 터미널: PowerShell / 명령 프롬프트 / Git Bash (맥·리눅스는 zsh / bash / fish) 를 이 PC 에서 실행한다 (node-pty).
 * 서버 터미널(ssh.js TerminalSession)과 같은 메서드(write/resize/close …)를 가져 같은 IPC 로 쓴다.
 * 셸마다 프롬프트를 띄울 때 현재 폴더를 OSC 9;9 로 알려 주게 해서, 지금 폴더와 "명령이 실행 중인지"를 안다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findBash } = require('./scripts');

const WIN = process.platform === 'win32';

// 사용자의 프로필($PROFILE)이 만든 프롬프트는 그대로 두고 앞에 폴더 알림만 붙인다
const PS_PROMPT = '$global:__rmPrompt = $function:prompt; function global:prompt { $o = & $global:__rmPrompt; '
  + '$l = $ExecutionContext.SessionState.Path.CurrentLocation; '
  + 'if ($l.Provider.Name -eq \'FileSystem\') { "$([char]27)]9;9;$($l.ProviderPath)$([char]7)$o" } else { "$([char]27)]9;9;$([char]7)$o" } }';
const PROMPT_MARK = '\x1b]9;9;';

const psArgs = ['-NoLogo', '-NoExit', '-Command', PS_PROMPT];
const isUnc = (p) => /^\\\\/.test(p || '');

function findPwsh() {
  const c = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'pwsh.exe'),
  ];
  // WindowsApps 의 실행 별칭은 existsSync 로 안 잡혀 lstat 으로 본다
  return c.find((p) => { try { fs.lstatSync(p); return true; } catch (_) { return false; } });
}

// 셸이 직접 읽는 파일이라 asar 밖에 있어야 한다 (package.json 의 asarUnpack)
const SHELL_DIR = path.join(__dirname, 'shell').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);

/** 맥·리눅스의 셸. 사용자의 기본 셸($SHELL)이 맨 앞. 사용자의 설정 파일은 그대로 읽고 폴더 알림만 붙인다 (shell/) */
function posixShells() {
  const mac = process.platform === 'darwin'; // 맥의 터미널 앱은 로그인 셸로 연다. 앱에는 PATH 가 짧게만 넘어와서 필요하다
  const defs = {
    zsh: { args: mac ? ['-l', '-i'] : ['-i'], env: { ZDOTDIR: path.join(SHELL_DIR, 'zsh'), RM_ZDOTDIR: process.env.ZDOTDIR || '' } },
    bash: { args: ['--rcfile', path.join(SHELL_DIR, 'bashrc'), '-i'], env: mac ? { RM_LOGIN: '1' } : {} },
    fish: { args: [...(mac ? ['-l'] : []), '-i', '-C', 'function __rm_cwd --on-event fish_prompt; printf "\\033]9;9;%s\\007" "$PWD"; end'] },
  };
  const user = path.basename(process.env.SHELL || '');
  const ids = [user, mac ? 'zsh' : 'bash', ...Object.keys(defs)].filter((id, i, a) => defs[id] && a.indexOf(id) === i);
  const dirs = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'];
  return ids.map((id) => {
    const file = [id === user && process.env.SHELL, ...dirs.map((d) => path.posix.join(d, id))].find((f) => f && fs.existsSync(f));
    return file && { id, label: id, short: id, desc: id === user ? '이 PC 의 기본 셸' : '', file, ...defs[id] };
  }).filter(Boolean);
}

/** 셸에 넘길 환경 변수. AppImage 가 자기 실행용으로 바꿔 둔 것은 되돌린다 (ARGV0 이 남으면 zsh 에서 명령 이름이 모두 바뀐다) */
function shellEnv(extra) {
  const env = { ...process.env, ...extra };
  if (WIN) return env;
  if (!env.LC_ALL && !env.LC_CTYPE && !env.LANG) env.LANG = process.platform !== 'darwin' ? 'C.UTF-8' : /^ko/.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'ko_KR.UTF-8' : 'en_US.UTF-8'; // 없으면 한글이 깨진다
  const app = env.APPDIR;
  if (app) {
    for (const k of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
      if (!env[k]) continue;
      env[k] = env[k].split(':').filter((x) => x && !x.startsWith(app)).join(':');
      if (!env[k]) delete env[k];
    }
    for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete env[k];
  }
  return env;
}

/** 이 PC 에 있는 셸 목록. 맨 앞이 기본값. short: 탭에 쓰는 짧은 이름, desc: 고르는 메뉴에 붙는 설명 */
function shells() {
  if (!WIN) return posixShells();
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const pwsh = findPwsh(), bash = findBash();
  return [
    { id: 'powershell', label: 'PowerShell', short: 'PowerShell', desc: '잘 모르면 이것', file: path.join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: psArgs },
    pwsh && { id: 'pwsh', label: 'PowerShell 7', short: 'PowerShell 7', desc: '새 버전 PowerShell', file: pwsh, args: psArgs },
    { id: 'cmd', label: '명령 프롬프트 (cmd)', short: 'cmd', desc: '.bat 파일, 예전 명령', file: process.env.ComSpec || path.join(sys, 'cmd.exe'), args: [], env: { PROMPT: `$e]9;9;$P$e\\${process.env.PROMPT || '$P$G'}` } },
    path.isAbsolute(bash) && { id: 'bash', label: 'Git Bash', short: 'Git Bash', desc: '리눅스 명령 (ls, grep)', file: bash, args: ['--login', '-i'], env: { CHERE_INVOKING: '1', PROMPT_COMMAND: 'printf \'\\e]9;9;%s\\a\' "$(pwd -W)"' } },
  ].filter(Boolean);
}

/** 셸에 칠 폴더 이동 명령. 폴더 이름에 든 글자가 명령으로 읽히지 않게 셸마다 맞게 감싼다 */
function cdCommand(shellId, dir, win = WIN) {
  if (!win) return `cd '${shellId === 'fish' ? dir.replace(/[\\']/g, '\\$&') : dir.replace(/'/g, "'\\''")}'`;
  if (shellId === 'cmd') return isUnc(dir) ? `pushd "${dir}"` : `cd /d "${dir}"`; // cmd 는 공유 폴더로 cd 할 수 없다
  if (shellId === 'bash') return `cd '${dir.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  // PowerShell 은 둥근 작은따옴표(‘ ’ ‚ ‛)도 따옴표로 읽고, 영문 윈도우에서는 입력하는 도중에 사라진다 → 글자 번호로 넣는다
  const q = `'${dir.replace(/'/g, "''").replace(/[\u2018-\u201b]/g, (c) => `'+[char]0x${c.charCodeAt(0).toString(16)}+'`)}'`;
  return `cd -LiteralPath ${q.includes('[char]') ? `(${q})` : q}`;
}

/**
 * node-pty 는 터미널을 닫을 때 콘솔을 닫은 뒤, 딸린 프로세스 목록을 못 읽으면(이미 닫혔으니 늘 못 읽는다) 5초 뒤에 셸의 PID 를
 * process.kill 한다. 그사이 Windows 가 그 번호를 새 프로세스에 주면 엉뚱한 터미널이나 프로그램이 죽는다.
 * 콘솔을 닫는 것(ClosePseudoConsole)만으로 딸린 프로그램까지 끝나므로 이 단계를 건너뛴다. (test/localterm-test.js)
 */
function noLateKill(p) {
  const a = p._agent;
  if (a && typeof a._getConsoleProcessList === 'function') a._getConsoleProcessList = () => Promise.resolve([]);
}

/**
 * node-pty 는 출력을 따로 도는 스레드(worker)로 읽는데, 출력이 나오는 중에 터미널이 닫히면 그 스레드가 드물게 EPIPE 로 끝난다.
 * 아무도 받지 않으면 앱 전체의 오류가 되어 오류 창이 뜬다. 이미 닫는 중이라 할 일은 없다. (test/localterm-test.js)
 */
function quietWorker(p) {
  const w = p._agent && p._agent._conoutSocketWorker && p._agent._conoutSocketWorker._worker;
  if (w && typeof w.on === 'function') w.on('error', () => {});
}

/**
 * 셸이 끝났다는 알림이 앱이 꺼지는 중에 오면 node-pty 가 앱을 강제로 죽인다 (conpty.cc 의 Napi::Error::Fatal).
 * 그래서 끌 때는 닫은 셸들이 끝날 때까지 기다린다. 보통 0.1초쯤이고, 끝나지 않는 셸이 있어도 ms 까지만.
 */
const alive = new Set();
function watchExit(p) {
  alive.add(p);
  p.onExit(() => alive.delete(p));
}
async function settled(ms = 1500) {
  if (!alive.size) return;
  const end = Date.now() + ms;
  while (alive.size && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 30)); // 알린 스레드가 마저 끝나게
}

/** 화면이 있는 것처럼 프로그램을 실행한다 (위의 세 가지를 챙겨서) */
function spawnPty(file, args, opts) {
  const p = require('node-pty').spawn(file, args, { name: 'xterm-256color', ...opts });
  noLateKill(p);
  quietWorker(p);
  watchExit(p);
  return p;
}

const EXIT_WAIT = 10000; // 입력한 지 이 안에 끝나면 그 입력(exit)으로 끝낸 것으로 본다

class LocalTerminal {
  constructor(id, send) {
    this.id = id;
    this.send = send;
    this.local = true;
    this.closed = false;
    this.busy = false; // 프롬프트가 아닌 상태 (명령 실행 중)
    this.prompted = false; // 프롬프트가 한 번이라도 떴는지
    this.inputAt = 0; // 마지막 입력 시각
    this.ctrlD = false; // 마지막 입력이 Ctrl+D 인지
  }

  /** 바뀔 때만 화면에 알린다 (탭의 "실행 중" 표시) */
  setBusy(v) {
    if (this.busy === v) return;
    this.busy = v;
    this.send('localterm:busy', this.id, v);
  }

  open(shellId, cols, rows, cwd) {
    try { require('node-pty'); } catch (e) { throw new Error('이 PC 에서 터미널을 열 수 없습니다: ' + e.message.split('\n')[0]); }
    const list = shells();
    const sh = list.find((x) => x.id === shellId) || list[0];
    if (!sh) throw new Error('이 PC 에서 쓸 셸(zsh, bash, fish)을 찾지 못했습니다.');
    let dir = os.homedir(), later = null;
    try { if (cwd && fs.statSync(cwd).isDirectory()) dir = cwd; } catch (_) {}
    if (sh.id === 'cmd' && isUnc(dir)) { later = dir; dir = os.homedir(); }
    try {
      this.pty = spawnPty(sh.file, sh.args, { cols: cols || 120, rows: rows || 30, cwd: dir, env: shellEnv(sh.env) });
    } catch (e) { throw new Error(`${sh.label} 을(를) 실행하지 못했습니다: ${e.message}`); }
    this.shell = sh;
    let tail = '';
    this.pty.onData((s) => {
      const t = tail + s; // 표시가 두 번에 나뉘어 올 수 있다
      if (t.includes(PROMPT_MARK)) { this.prompted = true; this.setBusy(false); }
      tail = t.slice(-(PROMPT_MARK.length - 1));
      this.send('term:data', this.id, s);
    });
    this.pty.onExit(({ exitCode, signal }) => { // signal: 맥·리눅스에서 밖에서 죽었을 때
      if (this.closed) return;
      const ok = !signal && this.endedByUser(exitCode);
      this.closed = true;
      this.busy = false;
      if (exitCode === undefined) try { this.pty.kill(); } catch (_) {} // 셸은 살아 있는데 출력 통로만 끊김: 남겨 두지 않는다
      this.send('term:exit', this.id, ok ? `${sh.label} 을(를) 끝냈습니다.` : this.exitNote(exitCode, signal), ok ? 'exit' : 'crash');
    });
    if (later) this.write(cdCommand(sh.id, later) + '\r');
    return { shell: sh.id, label: sh.label, build: +os.release().split('.')[2] || 0 };
  }

  /**
   * 사람이 끝낸 것인지(exit, Ctrl+D). 종료 코드만으로는 모른다: exit 는 마지막 명령의 코드로 끝나고, 밖에서 강제로 끝내도 1 이다.
   * 프롬프트에서 쉬는 중에 끝났으면 사람이 한 것이 아니다. 헷갈리면 아닌 쪽으로 (탭을 닫지 않고 이유를 남긴다)
   */
  endedByUser(code) {
    if (!this.prompted || !(code >= 0 && code <= 255)) return false;
    const recent = Date.now() - this.inputAt < EXIT_WAIT;
    return this.busy ? recent || code === 0 : this.ctrlD && recent;
  }

  /** 저절로 끝났을 때 남기는 말: 언제, 쉰 지 얼마 만에, 종료 코드 */
  exitNote(code, signal) {
    const min = this.inputAt ? Math.floor((Date.now() - this.inputAt) / 60000) : 0;
    const c = signal ? `신호 ${signal}` : code === undefined ? '코드 없음, 출력이 끊김' : `코드 ${code > 255 || code < 0 ? '0x' + (code >>> 0).toString(16) : code}`;
    return `${this.shell.label} 이(가) 예기치 않게 끝났습니다 · ${new Date().toTimeString().slice(0, 8)}${min ? ` · 마지막 입력 ${min}분 뒤` : ''} · ${c}`;
  }

  cd(dir) { this.write(cdCommand(this.shell.id, dir) + '\r'); }

  write(s) {
    if (this.closed) return;
    this.inputAt = Date.now();
    this.ctrlD = s === '\x04';
    if (/[\r\n]/.test(s)) this.setBusy(true);
    this.pty.write(s);
  }

  resize(cols, rows) {
    if (this.closed || !(cols > 0 && rows > 0)) return;
    try { this.pty.resize(cols, rows); } catch (_) {}
  }

  // 서버 터미널에만 있는 기능 (ConPTY 는 언제나 UTF-8)
  setEncoding() {}
  encInfo() { return { encoding: 'utf8', detected: 'utf8' }; }
  stopAutomation() {}

  close() {
    if (this.closed) return;
    this.closed = true;
    this.busy = false;
    try { this.pty.kill(); } catch (_) {}
  }
}

module.exports = { LocalTerminal, spawnPty, settled, shells, cdCommand };
