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

/** 이 PC 에 있는 셸 목록. 맨 앞이 기본값 */
function shells() {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const pwsh = findPwsh(), bash = findBash();
  return [
    { id: 'powershell', label: 'PowerShell', file: path.join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: psArgs },
    pwsh && { id: 'pwsh', label: 'PowerShell 7', file: pwsh, args: psArgs },
    { id: 'cmd', label: '명령 프롬프트 (cmd)', file: process.env.ComSpec || path.join(sys, 'cmd.exe'), args: [], env: { PROMPT: `$e]9;9;$P$e\\${process.env.PROMPT || '$P$G'}` } },
    path.isAbsolute(bash) && { id: 'bash', label: 'Git Bash', file: bash, args: ['--login', '-i'], env: { CHERE_INVOKING: '1', PROMPT_COMMAND: 'printf \'\\e]9;9;%s\\a\' "$(pwd -W)"' } },
  ].filter(Boolean);
}

/** 셸에 칠 폴더 이동 명령. 폴더 이름에 든 글자가 명령으로 읽히지 않게 셸마다 맞게 감싼다 */
function cdCommand(shellId, dir) {
  if (shellId === 'cmd') return isUnc(dir) ? `pushd "${dir}"` : `cd /d "${dir}"`; // cmd 는 공유 폴더로 cd 할 수 없다
  if (shellId === 'bash') return `cd '${dir.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
  // PowerShell 은 둥근 작은따옴표(‘ ’ ‚ ‛)도 따옴표로 읽는다
  return `cd -LiteralPath '${dir.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
}

class LocalTerminal {
  constructor(id, send) {
    this.id = id;
    this.send = send;
    this.local = true;
    this.closed = false;
    this.busy = false; // 프롬프트가 아닌 상태 (명령 실행 중)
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
    this.shell = sh;
    let tail = '';
    this.pty.onData((s) => {
      const t = tail + s; // 표시가 두 번에 나뉘어 올 수 있다
      if (t.includes(PROMPT_MARK)) this.busy = false;
      tail = t.slice(-(PROMPT_MARK.length - 1));
      this.send('term:data', this.id, s);
    });
    this.pty.onExit(() => {
      if (this.closed) return;
      this.closed = true;
      this.busy = false;
      this.send('term:exit', this.id, `${sh.label} 을(를) 끝냈습니다.`, 'exit');
    });
    if (later) this.write(cdCommand(sh.id, later) + '\r');
    return { shell: sh.id, label: sh.label, build: +os.release().split('.')[2] || 0 };
  }

  cd(dir) { this.write(cdCommand(this.shell.id, dir) + '\r'); }

  write(s) {
    if (this.closed) return;
    if (/[\r\n]/.test(s)) this.busy = true;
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
