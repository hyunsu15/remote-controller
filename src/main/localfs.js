'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const DRIVES = '::drives';

function drives() {
  const out = [];
  for (let i = 65; i <= 90; i++) {
    const d = String.fromCharCode(i) + ':\\';
    try { fs.accessSync(d); out.push({ name: d, path: d, isDir: true, isLink: false, size: 0, mtime: 0, perm: '' }); } catch (_) {}
  }
  return out;
}

async function list(dir) {
  if (process.platform === 'win32' && (dir === DRIVES || !dir)) return drives();
  const ents = await fs.promises.readdir(dir, { withFileTypes: true });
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
    const r = path.parse(p).root;
    if (path.resolve(p) === r) return DRIVES; // 드라이브 루트 → 드라이브 목록
  }
  return path.dirname(p);
}

/** Windows 파일명으로 쓸 수 없는 문자 치환 (원격 → 로컬 다운로드 시) */
function safeLocalName(name) {
  if (process.platform !== 'win32') return name.replace(/\//g, '_');
  let s = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, (m) => '_'.repeat(m.length));
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = '_' + s;
  return s || '_';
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

module.exports = { DRIVES, list, parent, drives, safeLocalName, index, compact, home: () => os.homedir() };
