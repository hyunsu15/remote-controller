'use strict';
/**
 * 배포 스크립트의 @local: 내 PC 에서 명령 한 줄을 실행한다 (빌드 등).
 * 윈도우는 cmd, 맥·리눅스는 로그인 셸로 실행한다. 보통은 입력을 받지 않는다 (묻는 명령이 멈춰 있지 않게).
 * 물음에 답할 것(@expect)이 있으면 진짜 터미널처럼 실행한다: sqlplus 같은 프로그램은 화면이 없으면
 * 비밀번호를 묻지 않거나, 로그인에 실패해도 성공으로 끝난다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const enc = require('./encoding');

const WIN = process.platform === 'win32';

/** 한 줄씩 읽는다. 빌드 도구마다 달라서 UTF-8 이 아니면 한글 윈도우 글자(CP949)로 */
function decodeLine(buf) {
  const u = buf.toString('utf8');
  return u.includes('\ufffd') && WIN ? enc.decode(buf, 'cp949') : u;
}

/** "cd 폴더" 한 가지만 하는 줄이면 그 폴더, 아니면 null (cd a && b 는 셸에 맡긴다) */
function cdTarget(cmd) {
  const m = /^cd\s+(?:\/d\s+)?("[^"]+"|[^"&|<>;]+)$/i.exec(cmd.trim());
  return m ? m[1].replace(/^"|"$/g, '').trim() : null;
}

/** 지금 폴더 cwd 에서 cd to 한 결과 */
function resolveDir(cwd, to) {
  if (WIN) to = to.replace(/%([^%]+)%/g, (all, k) => process.env[k] ?? all);
  else to = to.replace(/\$(\w+)|\$\{(\w+)\}/g, (all, a, b) => process.env[a || b] ?? all);
  if (to === '~' || /^~[\\/]/.test(to)) to = path.join(os.homedir(), to.slice(2));
  return path.resolve(cwd, to);
}

/**
 * 실행. { done: Promise<종료 코드>, stop() }. onLine(글) 은 줄마다.
 * 시간이 지나거나 stop() 하면 딸린 프로그램까지 끝낸다. answer(지금까지의 글) → 입력할 글 또는 null
 */
function runLocal(cmd, { cwd, timeoutMs, onLine, answer }) {
  if (!fs.existsSync(cwd)) return { done: Promise.reject(new Error(`내 PC 에 이 폴더가 없습니다: ${cwd}`)), stop() {} };
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (answer) return runTty(cmd, { cwd, env, timeoutMs, onLine, answer });
  const child = WIN
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], { cwd, env, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(process.env.SHELL || '/bin/sh', ['-lc', cmd], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const kill = () => {
    if (child.exitCode != null || !child.pid) return;
    if (WIN) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { child.kill('SIGKILL'); } }
  };
  let stopped = false;
  const done = new Promise((resolve, reject) => {
    const rest = new Map([[child.stdout, Buffer.alloc(0)], [child.stderr, Buffer.alloc(0)]]);
    for (const st of rest.keys()) {
      st.on('data', (d) => {
        let buf = Buffer.concat([rest.get(st), d]);
        for (let i; (i = buf.findIndex((b) => b === 10 || b === 13)) >= 0; buf = buf.subarray(i + 1)) if (i) onLine(decodeLine(buf.subarray(0, i)));
        if (buf.length > 65536) { onLine(decodeLine(buf)); buf = Buffer.alloc(0); }
        rest.set(st, Buffer.from(buf));
      });
    }
    let over = false;
    const timer = setTimeout(() => { end(null, new Error(`내 PC 명령이 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않아 멈췄습니다: ${cmd}`)); kill(); }, timeoutMs);
    const end = (code, err) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      for (const b of rest.values()) if (b.length) onLine(decodeLine(b));
      if (stopped) reject(new Error('stopped')); else if (err) reject(err); else resolve(code);
    };
    child.on('error', (e) => end(null, new Error(`내 PC 에서 명령을 시작하지 못했습니다: ${e.message}`)));
    child.on('close', (code, sig) => end(code == null ? `신호 ${sig}` : code));
    // 빌드 도구가 뒤에 남긴 프로그램(데몬)이 출력을 잡고 있어도 끝난 것으로 본다
    child.on('exit', (code, sig) => setTimeout(() => end(code == null ? `신호 ${sig}` : code), 1000));
  });
  return { done, stop() { stopped = true; kill(); } };
}

/** 터미널이 보낸 한 줄 → 글자만. 윈도우는 줄바꿈 대신 커서를 옮기기도 한다 */
function plain(s) {
  return s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[(\d*)C/g, (_, n) => ' '.repeat(Math.min(500, +n || 1)))
    .replace(/\x1b\[\d*(;\d*)?H/g, '\n').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b[()][A-Z0-9]/g, '');
}

function runTty(cmd, { cwd, env, timeoutMs, onLine, answer }) {
  const { spawnPty } = require('./localterm');
  const opt = { cwd, env, cols: 500, rows: 50 }; // 긴 줄이 꺾이지 않게 넓게
  let p, stopped = false;
  try {
    p = WIN ? spawnPty(process.env.ComSpec || 'cmd.exe', `/d /s /c "${cmd}"`, opt) : spawnPty(process.env.SHELL || '/bin/sh', ['-lc', cmd], opt);
  } catch (e) { return { done: Promise.reject(new Error(`내 PC 에서 명령을 시작하지 못했습니다: ${e.message.split('\n')[0]}`)), stop() {} }; }
  const kill = () => { try { p.kill(); } catch (_) {} };
  const done = new Promise((resolve, reject) => {
    let rest = '', tail = '', over = false;
    const show = (s) => { for (const l of plain(s).split(/[\r\n]+/)) if (l.trim()) onLine(l.trimEnd()); };
    const timer = setTimeout(() => { end(null, new Error(`내 PC 명령이 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않아 멈췄습니다: ${cmd}`)); kill(); }, timeoutMs);
    const end = (code, err) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      show(rest);
      if (stopped) reject(new Error('stopped')); else if (err) reject(err); else resolve(code);
    };
    p.onData((d) => {
      if (over) return;
      rest += d;
      const nl = rest.lastIndexOf('\n');
      if (nl >= 0) { show(rest.slice(0, nl)); rest = rest.slice(nl + 1); }
      tail = (tail + d).slice(-4000);
      const a = answer(plain(tail));
      if (a != null) { tail = ''; setTimeout(() => { try { if (!over) p.write(a); } catch (_) {} }, 80); }
    });
    p.onExit(({ exitCode, signal }) => end(signal ? `신호 ${signal}` : exitCode));
  });
  return { done, stop() { stopped = true; kill(); } };
}

module.exports = { runLocal, cdTarget, resolveDir };
