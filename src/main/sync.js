'use strict';
/**
 * 폴더 비교: 내 PC 폴더와 서버 폴더를 하위까지 나란히 읽어 다른 것만 돌려준다. (아무것도 바꾸지 않음)
 *  - 못 읽은 폴더는 "비어 있음" 으로 보지 않고 그 아래를 통째로 비교에서 뺀다 (없는 줄 알고 지우는 일이 없게)
 *  - 바로가기(링크)·종류가 다른 것·PC 에서 이름이 겹치는 것은 건너뜀으로만 표시
 */
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const posix = path.posix;
const localfs = require('./localfs');
const conv = require('./convert');

const DEFAULT_EXCLUDE = '.git, .svn, .hg, node_modules, .idea, .gradle, Thumbs.db, desktop.ini, .DS_Store';

/** "*.log, tmp, .git" → (이름) => bool. 이름만 보고, 대소문자는 가리지 않는다 */
function excluder(s) {
  const res = String(s || '').split(/[,;\n]+/).map((x) => x.trim().replace(/[\\/]+$/, '')).filter(Boolean)
    .map((g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'));
  return (name) => res.some((r) => r.test(name));
}

/** Windows 에서 같은 파일이 되는 이름끼리 같은 열쇠 */
function keyOf(name) {
  const n = localfs.safeLocalName(name).normalize('NFC');
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

function hashLocal(p, isCancelled) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(p, { highWaterMark: 1024 * 1024 });
    s.on('data', (d) => { if (isCancelled()) s.destroy(new Error('cancelled')); else h.update(d); });
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * opts.by: 'time' 크기 + 수정 시간 | 'size' 크기만 | 'hash' 크기가 같은 파일은 체크섬으로 (SSH 만)
 * FTP 와 클라우드 저장소는 늘 크기만.
 * f 자리에 서버 대신 내 PC 의 다른 폴더도 온다 (localcompare.js 의 asSide). 그때는 체크섬 대신 두 파일을 직접 견준다(f.same).
 */
async function compare(f, lroot, rroot, opts = {}, onProgress, isCancelled = () => false) {
  if (!lroot || lroot === localfs.DRIVES || localfs.isUncServer(lroot)) throw new Error('내 PC 쪽에서 비교할 폴더를 먼저 여세요.');
  const isFtp = f.kind === 'ftp' || f.kind === 'ftps' || !!f.sizeOnly; // 클라우드 저장소도 수정 시간이 올린 시각이라 크기만 본다
  const by = isFtp ? 'size' : ['size', 'hash'].includes(opts.by) ? opts.by : 'time';
  const toHash = []; // 크기가 같아 체크섬으로 확인할 줄
  const tol = isFtp ? 60000 : 2000;
  const max = opts.maxEntries || 200000;
  const [LN, RN] = f.names || ['내 PC', '서버'], join = f.join || posix.join;
  const skipName = excluder(opts.exclude == null ? DEFAULT_EXCLUDE : opts.exclude);
  const convOn = conv.normPair(opts.convert);
  const exts = convOn ? conv.parseExts(opts.convert.exts) : null;
  // FTP 는 연결 하나를 차례로 쓰므로 전송용 연결로 읽어 화면의 폴더 이동을 막지 않는다
  const listR = (d) => (isFtp ? f.xlist(d) : f.list(d));

  const out = { rows: [], ldirs: [], rdirs: [], errors: [], same: 0, excluded: 0, truncated: false, by, isFtp, convert: !!convOn };
  let seen = 0, dirs = 0;
  const side = (e) => (e ? { path: e.path, size: e.size || 0, mtime: e.mtime || 0 } : null);

  const visit = async (d, push) => {
    let L = [], R = [];
    try {
      [L, R] = await Promise.all([d.l ? localfs.list(d.lpath) : [], d.r ? listR(d.rpath) : []]);
    } catch (e) {
      if (!d.rel) throw e; // 맨 위 폴더를 못 읽으면 비교할 수 없음
      out.errors.push(`${d.rel}: ${e.message}`);
      return;
    }
    dirs++; seen += L.length + R.length;
    const map = new Map();
    const put = (e, s) => {
      if (skipName(e.name)) { out.excluded++; return; }
      const k = keyOf(e.name);
      let m = map.get(k);
      if (!m) map.set(k, m = {});
      if (m[s]) m.dup = true; else m[s] = e;
    };
    for (const e of L) put(e, 'l');
    for (const e of R) put(e, 'r');
    let shown = 0;
    for (const { l, r, dup } of map.values()) {
      const name = (l || r).name;
      const c = {
        rel: d.rel ? d.rel + '/' + name : name,
        lpath: l ? l.path : path.join(d.lpath, localfs.safeLocalName(r.name)),
        rpath: r ? r.path : join(d.rpath, l.name),
      };
      const row = { ...c, isDir: false, l: side(l), r: side(r), newer: null };
      const skip = (why) => { shown++; out.rows.push({ ...row, isDir: !!(l || r).isDir, kind: 'skip', why }); };
      if (dup) { skip('대소문자만 다른 이름이 여러 개라 PC 에서 겹칩니다'); continue; }
      if ((l && l.isLink) || (r && r.isLink)) { skip(`바로가기(링크)는 ${f.same ? '비교' : '동기화'}하지 않습니다`); continue; }
      if (l && r && !!l.isDir !== !!r.isDir) { skip('한쪽은 폴더, 한쪽은 파일입니다'); continue; }
      if ((l || r).isDir) { shown++; push({ ...c, l: !!l, r: !!r, row }); continue; }
      if (l && !l.mtime) { skip(`${LN} 파일 정보를 읽을 수 없습니다`); continue; }
      if (f.same && r && !r.mtime) { skip(`${RN} 파일 정보를 읽을 수 없습니다`); continue; }
      if (l && r && r.sizeUnknown) { skip('서버가 크기를 알려 주지 않아 비교할 수 없습니다'); continue; }
      if (!l || !r) { shown++; out.rows.push({ ...row, kind: l ? 'l' : 'r' }); continue; }
      const dt = l.mtime && r.mtime ? l.mtime - r.mtime : 0;
      const near = Math.abs(dt) <= tol;
      // 내용 변환을 쓰는 텍스트 파일은 양쪽 크기가 원래 다르므로 시간으로만 본다
      const textConv = convOn && !isFtp && conv.isCandidate(name, exts);
      if (by === 'hash' && !textConv && l.size === r.size) {
        if (!l.size) { out.same++; continue; }
        shown++; toHash.push({ ...row, kind: 'diff', newer: near ? null : dt > 0 ? 'l' : 'r' });
        continue;
      }
      if (textConv ? near : (l.size === r.size && (by === 'size' || near))) { out.same++; continue; }
      shown++;
      out.rows.push({ ...row, kind: 'diff', newer: near ? null : dt > 0 ? 'l' : 'r' });
    }
    if (d.rel && d.l !== d.r) {
      (d.l ? out.ldirs : out.rdirs).push({ rel: d.rel, lpath: d.lpath, rpath: d.rpath });
      if (!shown && !L.length && !R.length) out.rows.push({ ...d.row, isDir: true, kind: d.l ? 'l' : 'r' }); // 빈 폴더
    }
  };

  // 여러 폴더를 동시에 (서버가 멀어도 빠르게)
  const queue = [{ rel: '', lpath: lroot, rpath: rroot, l: true, r: true }];
  let active = 0;
  await new Promise((resolve, reject) => {
    let failed = false;
    const fail = (e) => { if (!failed) { failed = true; reject(e); } };
    const next = () => {
      if (failed) return;
      if (isCancelled()) return fail(new Error('cancelled'));
      if (seen >= max && queue.length) { out.truncated = true; queue.length = 0; }
      if (!queue.length && !active) return resolve();
      while (queue.length && active < (isFtp ? 1 : 6)) {
        active++;
        visit(queue.shift(), (d) => queue.push(d)).then(() => { active--; onProgress && onProgress({ dirs, files: seen }); next(); }, fail);
      }
    };
    next();
  });

  if (toHash.length && f.same) {
    const q = toHash.slice(), total = toHash.length * 2;
    let n = 0, stop = false;
    const tell = () => onProgress && onProgress({ hash: n, total });
    tell();
    await Promise.all([0, 1].map(async () => {
      while (q.length && !stop) {
        const r = q.shift();
        try { if (await f.same(r.lpath, r.rpath, () => stop || isCancelled())) out.same++; else out.rows.push({ ...r, content: true }); } catch (e) {
          if (e.message === 'cancelled') { stop = true; throw e; }
          out.rows.push({ ...r, kind: 'skip', newer: null, why: '파일을 읽지 못해 확인하지 못했습니다' });
        }
        n += 2; tell();
      }
    }));
  } else if (toHash.length) {
    let n = 0;
    const total = toHash.length * 2;
    const step = (k) => { n += k; if (onProgress) onProgress({ hash: n, total }); };
    const stop = { on: false }; // 한쪽이 실패하면 다른 쪽도 멈춤
    const cancelled = () => stop.on || isCancelled();
    step(0);
    const local = new Map();
    const hashPc = async () => {
      const q = toHash.slice();
      await Promise.all([0, 1].map(async () => {
        while (q.length) {
          const r = q.shift();
          if (cancelled()) throw new Error('cancelled');
          try { local.set(r, await hashLocal(r.lpath, cancelled)); } catch (e) { if (e.message === 'cancelled') throw e; }
          step(1);
        }
      }));
    };
    const halt = (e) => { stop.on = true; throw e; };
    const res = await Promise.allSettled([
      f.hashFiles(toHash.map((r) => ({ path: r.rpath, size: r.r.size })), { isCancelled: cancelled, onProgress: step }).catch(halt),
      hashPc().catch(halt),
    ]);
    const bad = res.filter((x) => x.status === 'rejected').map((x) => x.reason);
    if (bad.length) throw bad.find((e) => e.message !== 'cancelled') || bad[0];
    const remote = res[0].value;
    for (const r of toHash) {
      const a = local.get(r), b = remote.get(r.rpath);
      if (a && b && a === b) { out.same++; continue; }
      if (a && b) out.rows.push({ ...r, content: true });
      else out.rows.push({ ...r, kind: 'skip', newer: null, why: `${a ? '서버' : '내 PC'}에서 파일을 읽지 못해 확인하지 못했습니다` });
    }
  }
  const { compare: order } = new Intl.Collator('ko', { numeric: true }); // localeCompare 는 부를 때마다 규칙을 새로 만들어 25배 느리다
  out.rows.sort((a, b) => order(a.rel, b.rel));
  return out;
}

module.exports = { compare, hashLocal, excluder, DEFAULT_EXCLUDE };
