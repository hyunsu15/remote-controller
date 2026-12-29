'use strict';
/**
 * 이전 버전(backups.js) 화면과 이어지는 부분: 목록, 비교, 되돌리기, 내 PC 에 저장, 설정.
 * 그리고 전송 대기열을 거치지 않는 서버 파일 지우기·옮기기를 "먼저 보관하고 나서" 한다.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const iconv = require('iconv-lite');
const conv = require('./convert');
const { Lanes } = require('./lanes');
const { serverKey } = require('./editor');
const { MAX_SIZE } = require('./backups');
const posix = path.posix;

const DIR_FILES = 1000;               // 폴더를 지울 때 안의 파일을 보관하는 한도: 개수,
const DIR_BYTES = 300 * 1024 * 1024;  // 합친 크기,
const DIR_MS = 15000;                 // 세어 보는 시간
const TEXT_MAX = 2 * 1024 * 1024;     // 나란히 비교해 보여 주는 크기
const TOGETHER = 8 * 1024 * 1024;     // 함께 보관하는 작은 파일들의 합친 크기
const HASH_MAX = 20 * 1024 * 1024;    // 내용이 같은지까지 확인하는 크기
const GONE = Symbol('gone');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** 폴더를 지울 때 보관할 것: 안의 파일 목록. 한도를 넘거나 다 읽지 못하면 over 에 까닭 */
async function walk(f, dirs, big, limits = {}) {
  const max = { files: DIR_FILES, bytes: DIR_BYTES, ms: DIR_MS, ...limits };
  const out = { files: [], bytes: 0, big: 0, over: '' };
  const queue = [...dirs], t0 = Date.now();
  let seen = 0;
  while (queue.length) {
    let lists;
    try { lists = await Promise.all(queue.splice(0, f.parallel || 1).map((d) => f.list(d))); } catch (e) { if (f.closed) throw e; out.over = 'read'; return out; }
    for (const k of lists.flat()) {
      if (k.isLink) continue; // 링크만 지워지고 가리키는 파일은 그대로
      if (k.isDir) { queue.push(k.path); seen++; continue; }
      if (k.size > big) { out.big++; continue; }
      out.files.push({ path: k.path, mode: k.mode, size: k.size });
      out.bytes += k.size || 0;
    }
    if (out.files.length > max.files || seen > max.files || out.bytes > max.bytes || Date.now() - t0 > max.ms) { out.over = 'many'; return out; }
  }
  return out;
}

const folders = (items) => items.filter((x) => x.isDir && !x.isLink);

/** 지우기 전 확인 창에 보여 줄 것: 무엇이 보관되고 무엇이 안 되는지 */
async function planDelete(b, f, items, limits) {
  const { enabled, keepDays, maxSize } = b.settings();
  if (!enabled) return { enabled };
  const single = items.filter((x) => !x.isDir && !x.isLink), dirs = folders(items);
  const w = await walk(f, dirs.map((x) => x.path), maxSize, limits);
  return {
    enabled, keepDays, maxSize, dirs: dirs.length, dirFiles: w.files.length, dirBytes: w.bytes, over: w.over,
    big: single.filter((x) => x.size > maxSize).length + (w.over ? 0 : w.big), links: items.filter((x) => x.isLink).length,
    maxFiles: DIR_FILES, maxBytes: DIR_BYTES,
  };
}

/**
 * 서버 파일·폴더 지우기. 먼저 모두 보관하고 나서 지운다.
 * opts: { keepDirs: 폴더 안의 파일도 보관(확인 창에서 그렇게 알렸을 때), noBackup: 보관하지 않고 지움 }
 * 반환: { unkept: 보관하지 못해 지우지 않은 것 [{...item, error}] }
 */
async function removeItems(b, f, items, opts = {}, onProgress = () => {}, limits) {
  const unkept = [], go = [];
  const on = !opts.noBackup && b.settings().enabled;
  for (const it of items) {
    const dir = it.isDir && !it.isLink;
    if (!on || it.isLink || (dir && !opts.keepDirs)) { go.push(it); continue; }
    try {
      let files = [it];
      if (dir) {
        const w = await walk(f, [it.path], b.settings().maxSize, limits);
        if (w.over) throw new Error('폴더 안의 파일이 확인한 뒤에 바뀌어 모두 보관할 수 없습니다');
        files = w.files;
      }
      const lanes = new Lanes(f.parallel, TOGETHER);
      let n = 0;
      await lanes.all(files.map((x) => lanes.run(async () => {
        onProgress({ path: x.path, n: ++n, of: files.length });
        try { await b.capture(f, x.path, { reason: 'delete', mode: x.mode }); }
        catch (e) { throw dir ? new Error(`${x.path}: ${e.message}`) : e; }
      }, x.size || 0)));
      go.push(it);
    } catch (e) {
      if (f.closed) throw e;
      unkept.push({ ...it, error: e.message === 'cancelled' ? '보관하던 중에 멈췄습니다' : e.message });
    }
  }
  onProgress(null);
  // 낱개 파일은 여러 개를 함께, 폴더는 하나씩 (폴더 안에서 함께 지운다)
  const one = (it) => f.remove(it.path, it.isDir && !it.isLink), lanes = new Lanes(f.parallel);
  try {
    await lanes.all(go.filter((x) => !x.isDir || x.isLink).map((it) => lanes.run(() => one(it))));
    for (const it of folders(go)) await one(it);
  } catch (e) {
    throw unkept.length ? new Error(`${e.message}\n(이전 내용을 보관하지 못해 지우지 않은 것 ${unkept.length}개)`) : e;
  }
  return { unkept };
}

/** 이름 바꾸기·옮기기. 덮어쓸 파일은 먼저 보관한다. 보관하지 못하면 옮기지 않고 { unkept: 까닭 } */
async function renameItem(b, f, from, to, over, noBackup) {
  let big = false;
  if (over && from !== to && !noBackup) {
    try { big = (await b.capture(f, to, { reason: 'move' })).skipped === 'size'; }
    catch (e) { if (f.closed) throw e; return { unkept: e.message }; }
  }
  await f.rename(from, to, over);
  return { big };
}

/** 글자 파일이면 인코딩을 가려 읽는다. 아니면 text 가 없다 */
function decode(buf) {
  const bom = buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : buf[0] === 0xfe && buf[1] === 0xff ? 'utf-16be' : null;
  if (bom) return { text: iconv.decode(buf, bom), enc: bom.toUpperCase() };
  const kind = conv.contentKind(buf);
  if (kind === 'binary') return { enc: '' };
  if (kind === 'utf8' || kind === 'ascii') return { text: iconv.decode(buf, 'utf8'), enc: kind === 'ascii' ? '' : 'UTF-8' };
  return { text: iconv.decode(buf, 'cp949'), enc: kind === 'kr' ? 'EUC-KR' : '알 수 없는 인코딩' };
}

/**
 * 보관한 것과 지금 서버 파일을 견준다. 서버 파일은 늘 새로 읽는다 (목록을 보는 동안 바뀌었을 수 있으므로).
 * 반환: { kind: 'text'|'binary'|'big'|'gone', same: true|false|null(모름), old: {size, text?, enc?}, now: {size, mtime, text?, enc?}|null }
 */
async function compare(b, f, id) {
  const x = b.find(id);
  b.rememberRaw(f, x);
  const st = await f.statFile(x.path);
  const out = { old: { size: x.size, at: x.at }, now: st && { size: st.size, mtime: st.mtime } };
  const max = Math.max(x.size, st ? st.size : 0);
  const sizeSame = st ? (st.size === x.size ? null : false) : false;
  if (max > HASH_MAX) return { ...out, kind: st ? 'big' : 'gone', same: sizeSame };
  const old = await b.read(id);
  Object.assign(out.old, max > TEXT_MAX ? {} : decode(old));
  if (!st) return { ...out, kind: 'gone', same: false };
  const tmp = b.tmp();
  let cur;
  try { await f.download(x.path, tmp, null, 0); cur = fs.readFileSync(tmp); } finally { b.drop(tmp); }
  out.now.size = cur.length;
  const same = cur.length === old.length && sha(cur) === sha(old);
  if (Math.max(cur.length, old.length) > TEXT_MAX) return { ...out, kind: 'big', same };
  Object.assign(out.now, decode(cur));
  return { ...out, kind: out.old.text == null || out.now.text == null ? 'binary' : 'text', same };
}

/** 폴더(하위 포함) 안에서 보관한 파일들. 파일마다 한 줄, 서버에 아직 있는지도 (there: true|false|null 모름) */
async function under(b, f, dir, ms = 8000) {
  const pre = dir === '/' ? '/' : dir + '/';
  const by = new Map();
  for (const v of b.list({ server: serverKey(f.profile) })) {
    if (!v.path.startsWith(pre)) continue;
    const g = by.get(v.path);
    if (g) g.count++; else by.set(v.path, { path: v.path, count: 1, last: v });
  }
  const dirs = new Map(), t0 = Date.now();
  const names = async (d) => {
    if (dirs.has(d)) return dirs.get(d);
    let r = null;
    if (Date.now() - t0 < ms) {
      try { r = new Set((await f.list(d)).map((e) => e.name)); } catch (e) {
        if (f.closed) throw e;
        if (d !== '/') { const up = await names(posix.dirname(d)); if (up === GONE || (up && !up.has(posix.basename(d)))) r = GONE; }
      }
    }
    dirs.set(d, r);
    return r;
  };
  const out = [...by.values()];
  for (const g of out) {
    const name = posix.basename(g.path), s = await names(posix.dirname(g.path));
    g.there = s === GONE ? false : s ? s.has(name) : null;
    // FTP 는 숨김 파일을 목록에 보여 주지 않는 서버가 있다
    if (g.there === false && s !== GONE && name.startsWith('.')) { try { g.there = !!(await f.statFile(g.path)); } catch (_) { g.there = null; } }
  }
  return out;
}

/** ctx: { handle, send, backups, getFs(id), save(defaultName) → 고른 경로 | null } */
function register({ handle, send, backups: b, getFs, save }) {
  handle('backup:settings', () => b.settings());
  handle('backup:setSettings', (s) => b.setSettings({ enabled: s.enabled }));
  handle('backup:clear', () => b.clear());
  handle('backup:list', async (fsId, p) => {
    const f = getFs(fsId), items = b.list({ server: serverKey(f.profile), path: p });
    if (items[0]) b.rememberRaw(f, b.find(items[0].id));
    let now;
    try { now = await f.statFile(p); } catch (_) { now = undefined; } // undefined: 모름
    return { items, now };
  });
  handle('backup:under', (fsId, dir) => under(b, getFs(fsId), dir));
  handle('backup:compare', (fsId, id) => compare(b, getFs(fsId), id));
  handle('backup:restore', async (fsId, id) => {
    const r = await b.restore(getFs(fsId), id);
    return { path: r.path, created: r.before.existed === false };
  });
  handle('backup:saveAs', async (id) => {
    const x = b.find(id), ext = posix.extname(x.path), d = new Date(x.at), p = (n) => String(n).padStart(2, '0');
    const name = `${posix.basename(x.path, ext)} (${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())})${ext}`;
    const to = await save(name.replace(/[\\/:*?"<>|]/g, '_'));
    if (!to) return null;
    // 손상된 백업이면 고른 자리에 있던 파일까지 망가지지 않게, 다 푼 다음에 옮긴다
    const tmp = b.tmp();
    try { await b.extract(id, tmp); await fs.promises.copyFile(tmp, to); } finally { b.drop(tmp); }
    return to;
  });
  handle('backup:planDelete', (fsId, items) => planDelete(b, getFs(fsId), items));
  handle('fs:remove', (fsId, items, opts) => {
    let last = 0;
    return removeItems(b, getFs(fsId), items, opts || {}, (p) => {
      if (p && Date.now() - last < 150) return;
      last = Date.now();
      send('backup:progress', fsId, p);
    });
  });
  handle('fs:rename', (fsId, from, to, over, noBackup) => renameItem(b, getFs(fsId), from, to, over, noBackup));
}

module.exports = { register, planDelete, removeItems, renameItem, compare, under, decode, DIR_FILES, DIR_BYTES, MAX_SIZE };
