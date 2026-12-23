'use strict';
/**
 * 내 PC 터미널: PowerShell / 명령 프롬프트 / Git Bash 를 이 PC 에서 실행한다 (ConPTY, node-pty).
 * 서버 터미널(ssh.js TerminalSession)과 같은 메서드(write/resize/close …)를 가져 같은 IPC 로 쓴다.
 * 셸마다 프롬프트를 띄울 때 현재 폴더를 OSC 9;9 로 알려 주게 해서, 지금 폴더와 "명령이 실행 중인지"를 안다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findBash } = require('./scripts');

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

/** 이 PC 에 있는 셸 목록. 맨 앞이 기본값. short: 탭에 쓰는 짧은 이름, desc: 고르는 메뉴에 붙는 설명 */
function shells() {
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
function cdCommand(shellId, dir) {
  if (shellId === 'cmd') return isUnc(dir) ? `pushd "${dir}"` : `cd /d "${dir}"`; // cmd 는 공유 폴더로 cd 할 수 없다
  if (shellId === 'bash') return `cd '${dir.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  // PowerShell 은 둥근 작은따옴표(‘ ’ ‚ ‛)도 따옴표로 읽는다
  return `cd -LiteralPath '${dir.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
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
    let pty;
    try { pty = require('node-pty'); } catch (e) { throw new Error('이 PC 에서 터미널을 열 수 없습니다: ' + e.message.split('\n')[0]); }
    const list = shells();
    const sh = list.find((x) => x.id === shellId) || list[0];
    let dir = os.homedir(), later = null;
    try { if (cwd && fs.statSync(cwd).isDirectory()) dir = cwd; } catch (_) {}
    if (sh.id === 'cmd' && isUnc(dir)) { later = dir; dir = os.homedir(); }
    try {
      this.pty = pty.spawn(sh.file, sh.args, {
        name: 'xterm-256color', cols: cols || 120, rows: rows || 30, cwd: dir, env: { ...process.env, ...sh.env },
      });
    } catch (e) { throw new Error(`${sh.label} 을(를) 실행하지 못했습니다: ${e.message}`); }
    noLateKill(this.pty);
    this.shell = sh;
    let tail = '';
    this.pty.onData((s) => {
      const t = tail + s; // 표시가 두 번에 나뉘어 올 수 있다
      if (t.includes(PROMPT_MARK)) { this.prompted = true; this.setBusy(false); }
      tail = t.slice(-(PROMPT_MARK.length - 1));
      this.send('term:data', this.id, s);
    });
    this.pty.onExit(({ exitCode }) => {
      if (this.closed) return;
      const ok = this.endedByUser(exitCode);
      this.closed = true;
      this.busy = false;
      if (exitCode === undefined) try { this.pty.kill(); } catch (_) {} // 셸은 살아 있는데 출력 통로만 끊김: 남겨 두지 않는다
      this.send('term:exit', this.id, ok ? `${sh.label} 을(를) 끝냈습니다.` : this.exitNote(exitCode), ok ? 'exit' : 'crash');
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
  exitNote(code) {
    const min = this.inputAt ? Math.floor((Date.now() - this.inputAt) / 60000) : 0;
    const c = code === undefined ? '코드 없음, 출력이 끊김' : `코드 ${code > 255 || code < 0 ? '0x' + (code >>> 0).toString(16) : code}`;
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

module.exports = { LocalTerminal, shells, cdCommand };
