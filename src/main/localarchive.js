'use strict';
/**
 * 내 PC 에서 압축하기·압축 풀기.
 *  - zip 은 zip.js, tar·tar.gz·tar.zst 는 tarfile.js 로 직접, tar.bz2·tar.xz·7z 은 컴퓨터에 들어 있는 tar 의 도움을 받는다.
 *  - 숨긴 임시 폴더에 다 만든 다음 제자리로 옮긴다. 실패하거나 취소하면 아무것도 남지 않는다.
 *  - 있던 파일은 덮어쓰지 않는다. 같은 이름이 있으면 "이름 (1)" 로 만든다.
 * job: { stopped(), signal, tell({done,total}), note(글) }
 */
const fs = require('fs'), path = require('path'), zlib = require('zlib'), { spawn } = require('child_process');
const { Readable } = require('stream');
const { safeLocalName, rename } = require('./localfs');
const enc = require('./encoding');
const tar = require('./tarfile');
const { kindOf, baseOf, freeName, spaceError } = require('./archivename');

const WIN = process.platform === 'win32', FOLD = WIN || process.platform === 'darwin'; // 대소문자를 가리지 않는 곳
const CHUNK = 256 * 1024;
let zipLib = null;
function zip() {
  if (!zipLib) { zipLib = require('@zip.js/zip.js'); zipLib.configure({ useWebWorkers: false, maxWorkers: 1, chunkSize: CHUNK }); }
  return zipLib;
}
const stop = (job) => { if (job.stopped()) throw new Error('cancelled'); };
const live = new Set(); // 만들고 있는 임시 폴더

async function withTemp(dir, fn) {
  const t = await fs.promises.mkdtemp(path.join(dir, '.rm-arc-'));
  live.add(t);
  try { return await fn(t); } finally {
    await fs.promises.rm(t, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
    live.delete(t);
  }
}
/** 앱을 끌 때: 만들다 만 것을 지운다 */
function cleanup() { for (const t of live) try { fs.rmSync(t, { recursive: true, force: true }); } catch (_) { /* 다음에 직접 지울 수 있다 */ } }

/** 겹치지 않는 이름으로 옮기기. 방금 만든 것은 백신이 잠시 잡고 있을 수 있어 조금 기다려 본다 */
async function moveIn(from, dir, name, isDir) {
  for (let i = 0; ; i++) {
    const have = new Set((await fs.promises.readdir(dir)).map((x) => (FOLD ? x.toLowerCase() : x)));
    const to = path.join(dir, have.has(FOLD ? name.toLowerCase() : name) ? freeName(name, isDir, (n) => have.has(FOLD ? n.toLowerCase() : n)) : name);
    try { await rename(from, to); return to; } catch (e) {
      if (i > 15 || !(/^(EPERM|EBUSY|EACCES)$/.test(e.code) || /이미 있습니다/.test(e.message))) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

/* ---------------- 풀기 ---------------- */

/** 압축 파일에 적힌 이름대로 root 안에만 쓴다 */
class Sink {
  constructor(root, job) { Object.assign(this, { root, job, map: new Map(), made: new Set([root]), links: [], skipped: [], files: 0 }); }

  /** 적힌 이름 → 실제로 쓸 경로. 폴더 밖을 가리키면 null */
  where(name, isDir) {
    let segs = (WIN ? name.replace(/\\/g, '/') : name).split('/').filter((s) => s && s !== '.');
    if (segs.includes('..')) return null;
    if (process.platform !== 'darwin') segs = segs.map((s) => (/[\u1100-\u11ff]/.test(s) ? s.normalize('NFC') : s)); // 맥에서 만든 한글 이름 (ㅎㅏㄴ → 한)
    let cur = this.root;
    segs.forEach((seg, i) => {
      const dir = isDir || i < segs.length - 1, safe = safeLocalName(seg), key = (n) => path.join(cur, FOLD ? n.toLowerCase() : n);
      let use = safe;
      // Windows 에서는 같은 이름이 되는 것들 (A.txt 와 a.txt): 서로 덮어쓰지 않게
      for (let n = 1, x; (x = this.map.get(key(use))) && !(x.dir && dir) && !(x.seg === seg && x.dir === dir); n++) use = freeName(safe, dir, () => false, n);
      const k = key(use);
      if (!this.map.has(k)) this.map.set(k, { seg, dir, use });
      cur = path.join(cur, this.map.get(k).use);
    });
    return cur === this.root ? null : cur;
  }

  async mkdir(p) { if (this.made.has(p)) return; await fs.promises.mkdir(p, { recursive: true }); this.made.add(p); }

  async dir(name) { const p = this.where(name, true); if (p) await this.mkdir(p); else this.lost(name); }

  /** write(fh): 내용을 쓰는 함수 */
  async file(name, { mtime, mode }, write) {
    const p = this.where(name, false);
    if (!p) return this.lost(name);
    await this.mkdir(path.dirname(p));
    const fh = await fs.promises.open(p, 'w');
    try { await write(fh); if (mtime > 0) await fh.utimes(new Date(), new Date(mtime)).catch(() => {}); } finally { await fh.close(); }
    if (!WIN && mode) await fs.promises.chmod(p, mode | 0o600);
    this.files++;
  }

  lost(name) { if (/[^./\\]/.test(name) || name.includes('..')) this.skipped.push(name); }

  /** 링크는 맨 나중에: 링크를 따라 폴더 밖에 쓰는 일이 없게 */
  async finish() {
    for (const { name, target, hard } of this.links) {
      stop(this.job);
      const p = this.where(name, false), base = hard ? this.root : p && path.dirname(p);
      const to = p && !path.isAbsolute(target) && !/^[\\/]/.test(target) && path.resolve(base, target), rel = to && path.relative(this.root, to);
      if (!to || !rel || rel.startsWith('..') || path.isAbsolute(rel)) { this.lost(name); continue; }
      await this.mkdir(path.dirname(p));
      const st = await fs.promises.lstat(to).catch(() => null);
      try {
        if (hard || WIN) { if (!st || !st.isFile()) throw new Error('no'); await fs.promises.copyFile(to, p); } else await fs.promises.symlink(target, p);
        this.files++;
      } catch (_) { this.lost(name); }
    }
  }
}

/** 옛 한글 이름까지 읽는 zip 목록 열기 */
const openZip = (src) => new (zip().ZipReader)(src, {
  filenameValidation: 'tolerant', // 폴더 밖을 가리키는 이름은 푸는 쪽이 거른다
  decodeText: (v, how) => (/utf-?8/i.test(how) ? undefined : enc.rawToStrAuto(Buffer.from(v).toString('latin1'))),
});
/** read(시작, 길이) 로 읽는 zip 원본 */
const zipSource = (size, read) => new (class extends zip().Reader {
  async init() { this.size = size; if (super.init) await super.init(); }
  async readUint8Array(at, len) { return new Uint8Array(await read(at, len)); }
})();

/** 풀지 않고 목록만 (서버에 있는 zip 을 살펴볼 때) */
async function zipList(size, read) {
  const zr = openZip(zipSource(size, read)), l = await zr.getEntries();
  await zr.close();
  return l.map((e) => ({ name: e.filename, isDir: e.directory, locked: !!e.encrypted, size: e.uncompressedSize || 0 }));
}

async function unzip(file, sink, job, password) {
  const Z = zip(), fh = await fs.promises.open(file, 'r');
  try {
    const zr = openZip(zipSource((await fh.stat()).size, async (at, len) => { const b = Buffer.alloc(len), { bytesRead } = await fh.read(b, 0, len, at); return b.subarray(0, bytesRead); }));
    const list = await zr.getEntries();
    const total = list.reduce((a, e) => a + (e.uncompressedSize || 0), 0);
    const st = await fs.promises.statfs(sink.root).catch(() => null);
    if (st && total > st.bavail * st.bsize) throw spaceError(total, st.bavail * st.bsize);
    let pw = {};
    const locked = list.find((e) => e.encrypted && !e.directory);
    if (locked) {
      if (!password) return { needPassword: true };
      // 옛 프로그램은 한글 비밀번호를 CP949 로 적는다
      const tries = [{ rawPassword: new Uint8Array(Buffer.from(password)) }, ...(/[^\x00-\x7f]/.test(password) ? [{ rawPassword: new Uint8Array(enc.encode(password, 'cp949')) }] : [])];
      pw = null;
      for (const x of tries) {
        try { await locked.getData(new Z.Uint8ArrayWriter(), { ...x, checkPasswordOnly: true }); pw = x; break; }
        catch (e) { if (e.message !== Z.ERR_INVALID_PASSWORD) throw e; }
      }
      if (!pw) return { needPassword: true, wrong: true };
    }
    let done = 0;
    for (const e of list) {
      stop(job);
      if (e.directory) { await sink.dir(e.filename); continue; }
      const mtime = e.lastModDate ? +e.lastModDate : 0;
      if (e.symlink) { if (e.uncompressedSize > 65536) { sink.lost(e.filename); continue; } sink.links.push({ name: e.filename, target: Buffer.from(await e.getData(new Z.Uint8ArrayWriter(), pw)).toString() }); continue; }
      await sink.file(e.filename, { mtime, mode: e.unixMode ? e.unixMode & 0o777 : 0 }, async (out) => {
        const how = { ...pw, checkCrc32: true, signal: job.signal };
        if (e.uncompressedSize <= CHUNK && e.compressedSize <= CHUNK * 2) { const b = await e.getData(new Z.Uint8ArrayWriter(), how); await out.writeFile(b); done += b.length; job.tell({ done, total }); return; }
        const w = new WritableStream({ async write(b) { stop(job); await out.writeFile(b); done += b.length; job.tell({ done, total }); } });
        await e.getData(w, how);
      });
    }
    await zr.close();
  } finally { await fh.close(); }
}

/** 컴퓨터에 들어 있는 tar. Windows 10 (2018년) 이후와 맥에는 기본으로 있다 */
const SYS = WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : process.platform === 'darwin' ? '/usr/bin/tar' : null;
const envC = () => (WIN ? process.env : { ...process.env, LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' });

/** 압축은 멀쩡한데 Windows 의 tar 가 못 읽는 이름이 든 것 (이모지, 한글 윈도우가 아니면 한글도) */
const badNames = () => new Error('압축 파일 안에 이 윈도우가 읽지 못하는 이름(이모지 등)이 있어 풀 수 없습니다. 반디집이나 7-Zip 으로 풀어 주세요.');

/** 도우미 프로그램. return { p, end: 끝날 때까지 (끝 번호, 오류 글) } */
function helper(cmd, args, job, opt) {
  const p = spawn(cmd, args, { windowsHide: true, env: envC(), ...opt });
  const kill = () => p.kill(); job.signal.addEventListener('abort', kill);
  let err = '';
  p.stderr.on('data', (d) => { if (err.length < 65536) err += d.toString('latin1'); });
  const end = new Promise((ok, no) => {
    p.on('error', (e) => no(e.code === 'ENOENT' ? new Error(`이 컴퓨터에 ${path.basename(cmd)} 프로그램이 없어 이 형식은 풀 수 없습니다.`) : e));
    p.on('close', (code) => { job.signal.removeEventListener('abort', kill); ok({ code, err: enc.rawToStrAuto(err) }); });
  });
  end.catch(() => {});
  return { p, end };
}

/** 압축만 푼 바이트. 읽은 만큼 진행률로 알린다 */
async function* inflate(file, z, job) {
  const total = (await fs.promises.stat(file)).size;
  let done = 0;
  const src = fs.createReadStream(file, { highWaterMark: CHUNK });
  src.on('data', (d) => { done += d.length; job.tell({ done, total }); });
  src.pause();
  try {
    if (!z) { yield* src; return; }
    if (z === 'gz' || z === 'zst') {
      const un = z === 'gz' ? zlib.createGunzip({ chunkSize: CHUNK }) : zlib.createZstdDecompress({ chunkSize: CHUNK });
      src.on('error', (e) => un.destroy(e)); src.pipe(un);
      try { yield* un; } finally { un.destroy(); }
      return;
    }
    const h = SYS ? helper(SYS, ['-cf', '-', '--format', 'gnutar', '@-'], job) : helper(z === 'xz' ? 'xz' : 'bzip2', ['-dc'], job);
    h.p.stdin.on('error', () => {}); src.on('error', () => h.p.kill()); src.pipe(h.p.stdin);
    try {
      yield* h.p.stdout;
      const r = await h.end;
      stop(job);
      // 못 읽는 이름을 만나면 Windows 의 tar 는 알리거나, 그대로 죽는다 (0xC0000005)
      if (r.code) throw WIN && (r.code > 255 || /convert|unreadable filename/i.test(r.err)) ? badNames() : tar.BAD();
    } finally { h.p.kill(); }
  } finally { src.destroy(); }
}

async function untar(file, z, sink, job) {
  for await (const e of tar.read(inflate(file, z, job))) {
    stop(job);
    if (e.type === 'dir') await sink.dir(e.name);
    else if (e.type === 'file') await sink.file(e.name, e, async (out) => { for await (const c of e.body) { stop(job); await out.writeFile(c); } });
    else if (e.type === 'other') sink.lost(e.name);
    else sink.links.push({ name: e.name, target: e.link, hard: e.type === 'hard' });
  }
}

/** 7z: 이름 바꾸기나 걸러내기까지 tar 에 맡긴다 (밖을 가리키는 경로는 tar 가 거절한다) */
async function un7z(file, temp, sink, job) {
  const near = path.join(temp, 'a.7z');
  // tar 에 넘기는 경로에 이모지가 있으면 열지 못하므로 영문 이름으로 가리킨다
  await fs.promises.link(file, near).catch(() => fs.promises.copyFile(file, near));
  const h = SYS ? helper(SYS, ['-xf', '../a.7z'], job, { cwd: sink.root }) : helper('7z', ['x', '-y', '-bd', '../a.7z'], job, { cwd: sink.root });
  h.p.stdout.resume(); if (h.p.stdin) h.p.stdin.end();
  const { code, err } = await h.end;
  stop(job);
  const count = async (d) => { for (const x of await fs.promises.readdir(d, { withFileTypes: true })) if (x.isDirectory()) await count(path.join(d, x.name)); else sink.files++; };
  await count(sink.root);
  if (!code) return;
  if (/encrypt|password/i.test(err) || (!sink.files && /\(null\)/.test(err))) throw new Error('암호가 걸린 7z 는 여기서 풀 수 없습니다. 반디집이나 7-Zip 으로 풀어 주세요.');
  if (/No space|not enough space/i.test(err)) throw spaceError();
  const bad = err.split(/\r?\n/).filter((x) => /pathname|Can't|Invalid|empty or unreadable/i.test(x));
  if (!bad.length || /truncated|damaged|CRC|Error reading|Unrecognized/i.test(err)) throw tar.BAD();
  if (!sink.files) throw badNames();
  sink.partial = bad.length;
}

/** o: { file, dest, here, password } → { paths, files, skipped } 또는 { needPassword } */
async function extract(o, job) {
  const name = path.basename(o.file), k = kindOf(name);
  if (!k || k.server) throw new Error('이 형식은 내 PC 에서 풀 수 없습니다.');
  return withTemp(o.dest, async (temp) => {
    const root = path.join(temp, 'x'), sink = new Sink(root, job);
    await fs.promises.mkdir(root);
    try {
      if (k.type === 'zip') { const r = await unzip(o.file, sink, job, o.password); if (r) return r; }
      else if (k.type === 'tar') await untar(o.file, k.z, sink, job);
      else if (k.type === '7z') await un7z(o.file, temp, sink, job);
      else await sink.file(baseOf(name), {}, async (out) => { for await (const c of inflate(o.file, k.z, job)) { stop(job); await out.writeFile(c); } });
      await sink.finish();
    } catch (e) { stop(job); throw plain(e); }
    stop(job);
    const tops = await fs.promises.readdir(root, { withFileTypes: true });
    if (!tops.length && sink.skipped.length) throw new Error(`풀 수 있는 것이 없습니다: ${sink.skipped[0]}`);
    const paths = [];
    // 하나만 들어 있으면 폴더를 한 겹 더 만들지 않는다 (app/app 이 되지 않게)
    if (o.here || tops.length === 1) for (const t of tops) paths.push(await moveIn(path.join(root, t.name), o.dest, t.name, t.isDirectory()));
    else paths.push(await moveIn(root, o.dest, baseOf(name), true));
    return { paths, files: sink.files, skipped: sink.skipped.slice(0, 5), lost: sink.skipped.length + (sink.partial || 0) };
  });
}

/** 라이브러리와 zlib 의 오류를 알아듣게 */
function plain(e) {
  const m = String((e && e.message) || e);
  if (/[가-힣]/.test(m)) return e;
  if (e.code === 'ENOSPC') return spaceError();
  if (/^Z_|^ZSTD/.test(e.code || '')) return e.code === 'Z_BUF_ERROR' ? tar.CUT() : tar.BAD();
  const Z = zipLib;
  if (!Z) return e;
  if (m === Z.ERR_UNSUPPORTED_COMPRESSION || m === Z.ERR_UNSUPPORTED_ENCRYPTION) return new Error('이 zip 이 쓰는 방식은 지원하지 않습니다. 반디집이나 7-Zip 으로 풀어 주세요.');
  if (m === Z.ERR_SPLIT_ZIP_FILE) return new Error('여러 조각으로 나뉜 zip 은 풀 수 없습니다. 반디집이나 7-Zip 으로 풀어 주세요.');
  return e.code ? e : tar.BAD();
}

/* ---------------- 압축하기 ---------------- */

/** 넣을 것들. 폴더를 가리키는 링크는 끝없이 돌 수 있어 넣지 않고 알린다 */
async function gather(items, job, keepLinks) {
  const out = [], skipped = [];
  const add = async (abs, name) => {
    stop(job);
    let st = await fs.promises.lstat(abs), link = null;
    if (st.isSymbolicLink()) {
      const to = await fs.promises.readlink(abs);
      if (keepLinks && !path.isAbsolute(to)) link = to;
      else { st = await fs.promises.stat(abs).catch(() => null); if (!st || st.isDirectory()) { skipped.push(name); return; } }
    }
    if (!link && !st.isDirectory() && !st.isFile()) { skipped.push(name); return; }
    const isDir = !link && st.isDirectory();
    out.push({ abs, name: process.platform === 'darwin' ? name.normalize('NFC') : name, isDir, link, size: isDir || link ? 0 : st.size, mtime: st.mtimeMs, mode: WIN ? (isDir ? 0o755 : 0o644) : st.mode & 0o777 });
    if (isDir) for (const n of (await fs.promises.readdir(abs)).sort()) await add(path.join(abs, n), name + '/' + n);
  };
  for (const p of items) await add(p, path.basename(p));
  return { list: out, skipped, total: out.reduce((a, e) => a + e.size, 0) };
}

/** 원본을 읽는다. 읽는 동안 크기가 바뀌면 오류 */
async function* reading(e, tell) {
  const fh = await fs.promises.open(e.abs, 'r');
  try {
    for (let at = 0; at < e.size;) {
      const b = Buffer.allocUnsafe(Math.min(CHUNK, e.size - at)), { bytesRead } = await fh.read(b, 0, b.length, at);
      if (!bytesRead) throw new Error(`압축하는 동안 파일이 줄어들었습니다: ${e.name}`);
      at += bytesRead; tell(bytesRead);
      yield b.subarray(0, bytesRead);
    }
  } finally { await fh.close(); }
}

/** o: { items: [경로], dest, name: 만들 파일 이름, password } → { paths, files, skipped } */
async function compress(o, job) {
  const k = kindOf(o.name);
  if (!k || !(k.type === 'zip' || (k.type === 'tar' && (!k.z || k.z === 'gz')))) throw new Error('만들 수 없는 형식입니다.');
  return withTemp(o.dest, async (temp) => {
    const { list, skipped, total } = await gather(o.items, job, !WIN && k.type === 'tar'), out = path.join(temp, 'out');
    let done = 0;
    const tell = (n) => { stop(job); done += n; job.tell({ done, total }); };
    tell(0);
    const fh = await fs.promises.open(out, 'w');
    let now = null;
    try {
      if (k.type === 'zip') {
        const Z = zip(), zw = new Z.ZipWriter(new WritableStream({ write: (b) => fh.writeFile(b) }), { signal: job.signal }); // 빈 파일은 암호를 걸지 않는다 (7-Zip 과 같게. 걸면 옛 7-Zip 이 틀린 암호라고 한다)
        for (const e of list) {
          now = e; stop(job);
          const opt = { ...(o.password && e.size && { password: o.password, encryptionStrength: 3 }), directory: e.isDir, lastModDate: new Date(Math.max(e.mtime, Date.UTC(1980, 0, 2))), unixMode: (e.isDir ? 0o040000 : 0o100000) | e.mode };
          if (e.isDir) { await zw.add(e.name + '/', undefined, opt); continue; }
          if (e.size <= CHUNK) { // 작은 파일은 한 번에 (수천 개일 때 훨씬 빠르다)
            const all = []; for await (const c of reading(e, tell)) all.push(c);
            await zw.add(e.name, new Z.Uint8ArrayReader(new Uint8Array(Buffer.concat(all))), opt);
            continue;
          }
          const src = Readable.from(reading(e, tell), { objectMode: false });
          try { await zw.add(e.name, Readable.toWeb(src), opt); } finally { if (!src.closed) { const shut = new Promise((r) => src.once('close', r)); src.on('error', () => {}); src.destroy(); await shut; } }
        }
        now = null;
        await zw.close();
      } else {
        const bytes = async function* () { for (const e of list) { now = e; stop(job); yield tar.header(e); if (e.size) { yield* reading(e, tell); yield Buffer.alloc(tar.pad(e.size)); } } now = null; yield tar.END; };
        const src = Readable.from(bytes(), { objectMode: false, highWaterMark: CHUNK });
        let last = src;
        if (k.z) { last = zlib.createGzip({ chunkSize: CHUNK }); src.on('error', (e) => last.destroy(e)); src.pipe(last); }
        try { for await (const c of last) { stop(job); await fh.writeFile(c); } } finally { src.destroy(); last.destroy(); }
      }
    } catch (e) {
      stop(job);
      if (e.code === 'ENOSPC') throw spaceError();
      throw now && e.code ? new Error(`읽지 못한 파일이 있어 압축하지 않았습니다: ${now.name}\n${e.code === 'EBUSY' ? '다른 프로그램이 쓰고 있습니다.' : /EPERM|EACCES/.test(e.code) ? '권한이 없거나 다른 프로그램이 쓰고 있습니다.' : e.message}`) : e;
    } finally { await fh.close(); }
    stop(job);
    const p = await moveIn(out, o.dest, o.name, false);
    return { paths: [p], files: list.filter((e) => !e.isDir).length, size: (await fs.promises.stat(p)).size, skipped: skipped.slice(0, 5), lost: skipped.length };
  });
}

module.exports = { extract, compress, cleanup, zipList };
