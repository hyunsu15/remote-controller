'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';
const DRIVES = '::drives';

function drives() {
  if (!WIN) return [{ name: '/', path: '/', isDir: true, isLink: false, size: 0, mtime: 0, perm: '' }];
  const out = [];
  for (let i = 65; i <= 90; i++) {
    const d = String.fromCharCode(i) + ':\\';
    try { fs.accessSync(d); out.push({ name: d, path: d, isDir: true, isLink: false, size: 0, mtime: 0, perm: '' }); } catch (_) {}
  }
  return out;
}

async function list(dir) {
  if (dir === DRIVES || !dir) return drives();
  if (isUncServer(dir)) return listShares(dir);
  const ents = (await fs.promises.readdir(dir, { withFileTypes: true })).filter((d) => !/^\.rm-(down|arc)-[a-z0-9]+$/.test(d.name)); // 받거나 푸는 동안의 임시 이름
  const out = await Promise.all(ents.map(async (d) => {
    const p = path.join(dir, d.name);
    let st = null;
    try { st = await fs.promises.stat(p); } catch (_) {}
    return {
      name: d.name, path: p,
      isDir: st ? st.isDirectory() : d.isDirectory(),
      isLink: d.isSymbolicLink(),
      size: st ? st.size : 0,
      mtime: st ? st.mtimeMs : 0,
      perm: '',
      hidden: d.name.startsWith('.'),
    };
  }));
  return out;
}

function parent(p) {
  if (process.platform === 'win32') {
    if (p === DRIVES) return DRIVES;
    if (isUncServer(p)) return DRIVES; // \\서버 → 내 PC
    const u = /^(\\\\[^\\]+)\\[^\\]+\\?$/.exec(p);
    if (u) return u[1]; // \\서버\공유 → \\서버 (공유 목록)
    const r = path.parse(p).root;
    if (path.resolve(p) === r) return DRIVES; // 드라이브 루트 → 드라이브 목록
  }
  const d = path.dirname(p);
  return isUnc(d) ? d.replace(/\\+$/, '') : d; // UNC 루트는 끝 \ 없이 (\\서버\공유)
}

/** 이름 바꾸기·옮기기. 같은 이름이 있으면 덮어쓰지 않고 오류 (over: 사용자가 덮어쓰기를 골랐을 때만) */
async function rename(from, to, over) {
  if (!over && path.resolve(from) !== path.resolve(to)) {
    let st = null;
    try { st = await fs.promises.lstat(to); } catch (_) {}
    if (st && !(await sameFile(from, to, st))) throw nameTaken(st.isDirectory());
  }
  await fs.promises.rename(from, to);
}

/** 대소문자만 바꾸는 것은 자기 자신이라 괜찮다. 단, 대소문자를 가리는 곳(리눅스)에서는 서로 다른 파일일 수 있어 번호로 확인 */
async function sameFile(from, to, st) {
  if (path.resolve(from).toLowerCase() !== path.resolve(to).toLowerCase()) return false;
  if (process.platform === 'win32') return true;
  const a = await fs.promises.lstat(from);
  return a.ino === st.ino && a.dev === st.dev;
}

const nameTaken = (isDir) => new Error(`같은 이름의 ${isDir ? '폴더가' : '파일이'} 이미 있습니다. 다른 이름을 쓰세요.`);

/** Windows 파일명으로 쓸 수 없는 문자 치환 (원격 → 로컬 다운로드 시) */
function safeLocalName(name) {
  if (process.platform !== 'win32') return name.replace(/\//g, '_');
  let s = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, (m) => '_'.repeat(m.length));
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = '_' + s;
  return s || '_';
}

/** 잠깐 쓰는 파일(편집하려고 받은 서버 파일, 실행할 스크립트)을 두는 곳. 리눅스의 /tmp 는 여러 사람이 같이 쓰므로 나만 볼 수 있는 곳에 */
function tempDir(...sub) {
  const dir = path.join(...(WIN ? [os.tmpdir()] : [os.homedir(), '.cache']), 'RemoteManager', ...sub);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const SKIP = new Set(['.git', '.svn', '.hg', 'node_modules', '.idea', '.gradle', '$RECYCLE.BIN', 'System Volume Information']);

/** 빠른 찾기용 하위 항목 목록 (BFS) */
async function index(dir, { maxEntries = 100000, maxMs = 20000 } = {}) {
  const t0 = Date.now();
  const out = [];
  const queue = [dir];
  let truncated = false;
  while (queue.length) {
    if (out.length >= maxEntries || Date.now() - t0 > maxMs) { truncated = true; break; }
    const d = queue.shift();
    let ents;
    try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      if (e.isDirectory() && SKIP.has(e.name)) continue;
      const p = path.join(d, e.name);
      out.push({ p, d: e.isDirectory() });
      if (e.isDirectory()) queue.push(p);
    }
  }
  return { entries: out, truncated, method: 'local' };
}

/** IDE 방식 폴더 압축 표시 */
async function compact(dirs, { maxDepth = 25 } = {}) {
  const result = {};
  await Promise.all(dirs.slice(0, 500).map(async (d) => {
    let cur = d;
    const names = [path.basename(d)];
    for (let i = 0; i < maxDepth; i++) {
      let ents;
      try { ents = await fs.promises.readdir(cur, { withFileTypes: true }); } catch (_) { break; }
      if (ents.length !== 1 || !ents[0].isDirectory()) break;
      cur = path.join(cur, ents[0].name);
      names.push(ents[0].name);
    }
    if (cur !== d) result[d] = { path: cur, label: names.join('/') };
  }));
  return result;
}

/* ---------------- 네트워크 공유 폴더 (\\서버\공유) ---------------- */
const { execFile } = require('child_process');
const iconv = require('iconv-lite');
const { checkUtf8 } = require('./encoding');

const isUnc = (p) => WIN && /^\\\\[^\\]/.test(String(p || ''));
/** "\\서버" 또는 "\\서버\" (공유 이름 없음) */
const isUncServer = (p) => WIN && /^\\\\[^\\]+\\?$/.test(String(p || ''));

/** net.exe 실행. 출력은 콘솔 코드페이지(한글 Windows 는 CP949) */
function net(args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile('net', args, { encoding: 'buffer', windowsHide: true, timeout }, (err, out, errOut) => {
      const dec = (b) => (!b || !b.length ? '' : checkUtf8(b).ok ? b.toString('utf8') : iconv.decode(b, 'cp949'));
      resolve({ code: err ? (err.code ?? 1) : 0, timedOut: !!(err && err.killed), out: dec(out), err: dec(errOut) });
    });
  });
}

/** "System error 53" 같은 net 오류를 알아듣게 */
function netError(r, target) {
  const m = /(?:System error|시스템 오류)\s*(\d+)/i.exec(r.err + r.out);
  const code = m ? +m[1] : 0;
  const text = {
    5: '접근이 거부되었습니다 (권한 없음)',
    53: '네트워크 경로를 찾을 수 없습니다',
    67: '공유 이름을 찾을 수 없습니다',
    86: '비밀번호가 틀립니다',
    1219: '같은 서버에 다른 계정으로 이미 연결되어 있습니다',
    1326: '사용자 이름 또는 비밀번호가 틀립니다',
    1327: '계정 제한으로 로그인할 수 없습니다 (빈 비밀번호 금지 등)',
    1385: '이 PC 에서 이 서버로 로그인할 권한이 없습니다',
    2221: '사용자 이름을 찾을 수 없습니다',
  }[code];
  const e = new Error(r.timedOut ? `${target}: 응답이 없습니다 (시간 초과)` : `${target}: ${text || (r.err || r.out).trim().split(/\r?\n/).filter(Boolean).pop() || '알 수 없는 오류'}`);
  e.netCode = code;
  e.needLogin = [5, 86, 1326, 2221].includes(code);
  return e;
}

/** \\서버 의 공유 폴더 목록 */
async function listShares(server) {
  server = server.replace(/\\+$/, '');
  const r = await net(['view', server, '/all']); // /all: C$ 같은 관리 공유도
  if (r.code !== 0) throw netError(r, server);
  const out = [];
  let body = false;
  for (const line of r.out.split(/\r?\n/)) {
    if (/^-{10,}/.test(line)) { body = true; continue; }
    if (!body) continue;
    const m = /^(.+?)\s+(Disk|디스크)(\s|$)/i.exec(line);
    if (m) {
      const name = m[1].trim();
      out.push({ name, path: server + '\\' + name, isDir: true, isLink: false, size: 0, mtime: 0, perm: '', share: true });
    }
  }
  return out;
}

/** 연결된 네트워크 드라이브·공유 (net use) */
async function netUses() {
  if (!WIN) return [];
  const r = await net(['use'], 8000);
  const out = [];
  for (const line of r.out.split(/\r?\n/)) {
    const m = /^\s*(\S*)\s+([A-Z]:)?\s*(\\\\\S+)/.exec(line);
    if (m) out.push({ status: m[1] || '', drive: m[2] || '', remote: m[3] });
  }
  netDrives = new Set(out.filter((x) => x.drive).map((x) => x.drive.toUpperCase()));
  netLoadedAt = Date.now();
  return out;
}
let netDrives = new Set();
let netLoadedAt = 0;

/** 삭제 전에: 연결된 네트워크 드라이브 목록이 오래됐으면 다시 읽고 판단 */
async function isNetworkFresh(p) {
  if (isUnc(p)) return true;
  if (/^[a-z]:/i.test(String(p || '')) && Date.now() - netLoadedAt > 60000) { try { await netUses(); } catch (_) {} }
  return isNetwork(p);
}

/** 네트워크 위치인지 (휴지통이 없어 삭제가 영구적) */
function isNetwork(p) {
  if (isUnc(p)) return true;
  const m = /^([a-z]:)/i.exec(String(p || ''));
  return !!(m && netDrives.has(m[1].toUpperCase()));
}

/** 지운 것이 휴지통에 남는 곳인지. 공유 폴더, 휴지통이 없는 USB 등은 아니다 */
async function hasBin(p) {
  if (await isNetworkFresh(p)) return false;
  if (!WIN) return true;
  const root = path.parse(path.resolve(p)).root;
  return fs.promises.access(path.join(root, '$Recycle.Bin')).then(() => true, () => false);
}

/** 공유 폴더 로그인. remember: Windows 자격 증명 관리자에 저장 (다음부터 자동) */
async function connectShare({ path: target, user, password, remember }) {
  target = String(target || '').replace(/\\+$/, '');
  const m = /^\\\\([^\\]+)(\\[^\\]+)?/.exec(target);
  if (!m) throw new Error('\\\\서버\\공유 형식으로 넣어 주세요.');
  const host = m[1];
  const shareRoot = m[2] ? `\\\\${host}${m[2]}` : `\\\\${host}\\IPC$`;
  if (user && remember) {
    const c = await new Promise((resolve) => execFile('cmdkey', [`/add:${host}`, `/user:${user}`, `/pass:${password || ''}`], { windowsHide: true }, (err) => resolve(!err)));
    if (!c) throw new Error('Windows 자격 증명 관리자에 저장하지 못했습니다.');
  }
  const args = ['use', shareRoot];
  if (user) args.push(password || '', `/user:${user}`);
  args.push('/persistent:no');
  let r = await net(args);
  // 이미 같은 계정으로 연결되어 있으면 성공으로 봄
  if (r.code !== 0 && /\b(1219|85)\b/.test(r.err + r.out) && !user) r = { code: 0 };
  if (r.code !== 0) throw netError(r, shareRoot);
  return true;
}

/** 영구 삭제 (네트워크 위치용) */
async function removePermanent(paths) {
  for (const p of paths) await fs.promises.rm(p, { recursive: true, force: false });
}

module.exports = {
  DRIVES, list, rename, nameTaken, parent, drives, safeLocalName, index, compact, home: () => os.homedir(),
  isUnc, isUncServer, listShares, netUses, isNetwork, isNetworkFresh, hasBin, connectShare, removePermanent, tempDir,
};
