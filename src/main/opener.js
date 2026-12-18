'use strict';
/**
 * 파일을 지정한 프로그램으로 열기
 * opener:
 *   null | { kind: 'system' }  → Windows 기본 연결 프로그램 (shell.openPath)
 *   { kind: 'ask' }            → Windows "연결 프로그램" 선택 창
 *   { program, args }          → 지정 프로그램 실행. args 의 %f 는 파일 경로로 바뀌고, 없으면 맨 뒤에 붙인다.
 */
const { shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

/** "a \"b c\" d" → ['a', 'b c', 'd'] */
function splitArgs(s) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(s || '')))) out.push(m[1] != null ? m[1] : m[2]);
  return out;
}

function buildArgs(argStr, file) {
  const args = splitArgs(argStr);
  let used = false;
  const r = args.map((a) => (a.includes('%f') ? ((used = true), a.split('%f').join(file)) : a));
  if (!used) r.push(file);
  return r;
}

function launch(cmd, args) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false }); } catch (e) { return reject(e); }
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

async function openWith(file, opener) {
  if (!opener || opener.kind === 'system') {
    const err = await shell.openPath(file);
    if (err) throw new Error(err + '\n(우클릭 → "열기 프로그램 선택…" 이나 ⚙ 설정에서 열 프로그램을 지정할 수 있습니다)');
    return;
  }
  if (opener.kind === 'ask') {
    if (process.platform !== 'win32') { await shell.openPath(file); return; }
    return launch('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', file]);
  }
  const prog = String(opener.program || '').trim();
  if (!prog) throw new Error('열 프로그램이 지정되지 않았습니다.');
  if (!path.isAbsolute(prog) || !fs.existsSync(prog)) throw new Error('프로그램을 찾을 수 없습니다: ' + prog);
  try { await launch(prog, buildArgs(opener.args, file)); }
  catch (e) { throw new Error(`${path.basename(prog)} 실행 실패: ${e.message}`); }
}

/** 이 PC 에 설치된 흔한 편집기 찾기 */
function detectEditors() {
  if (process.platform !== 'win32') return [];
  const env = process.env;
  const PF = env.ProgramFiles || 'C:\\Program Files';
  const PF86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const LAD = env.LOCALAPPDATA || '';
  const WIN = env.windir || env.SystemRoot || 'C:\\Windows';
  const cands = [
    ['VS Code', [path.join(LAD, 'Programs', 'Microsoft VS Code', 'Code.exe'), path.join(PF, 'Microsoft VS Code', 'Code.exe')]],
    ['Cursor', [path.join(LAD, 'Programs', 'cursor', 'Cursor.exe')]],
    ['Notepad++', [path.join(PF, 'Notepad++', 'notepad++.exe'), path.join(PF86, 'Notepad++', 'notepad++.exe')]],
    ['Sublime Text', [path.join(PF, 'Sublime Text', 'sublime_text.exe'), path.join(PF, 'Sublime Text 3', 'sublime_text.exe')]],
    ['EditPlus', [path.join(PF, 'EditPlus', 'editplus.exe'), path.join(PF86, 'EditPlus', 'editplus.exe'), path.join(PF, 'EditPlus 3', 'editplus.exe'), path.join(PF86, 'EditPlus 3', 'editplus.exe')]],
    ['UltraEdit', [path.join(PF, 'IDM Computer Solutions', 'UltraEdit', 'uedit64.exe'), path.join(PF86, 'IDM Computer Solutions', 'UltraEdit', 'uedit32.exe')]],
    ['AcroEdit', [path.join(PF, 'AcroSoft', 'AcroEdit', 'AcroEdit.exe'), path.join(PF86, 'AcroSoft', 'AcroEdit', 'AcroEdit.exe')]],
    ['메모장', [path.join(WIN, 'notepad.exe'), path.join(WIN, 'System32', 'notepad.exe')]],
  ];
  const out = [];
  for (const [name, list] of cands) {
    const p = list.find((x) => { try { return x && fs.statSync(x).isFile(); } catch (_) { return false; } });
    if (p) out.push({ name, program: p });
  }
  return out;
}

module.exports = { openWith, detectEditors, splitArgs, buildArgs };
