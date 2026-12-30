'use strict';
/**
 * 내 PC 안에서 비교 (읽기만 한다). 두 파일의 내용, 또는 두 폴더(하위까지, sync.js 를 함께 쓴다).
 */
const fs = require('fs');
const path = require('path');
const localfs = require('./localfs');
const { decode } = require('./backup-ipc');
const sync = require('./sync');

const TEXT_MAX = 2 * 1024 * 1024; // 나란히 보여 주는 크기
const CHUNK = 1024 * 1024;

/** 처음 다른 곳이 나올 때까지만 읽는다 */
async function sameBytes(a, b, isCancelled = () => false) {
  const [x, y] = await Promise.all([a, b].map((p) => fs.promises.open(p, 'r').catch((e) => e)));
  try {
    for (const h of [x, y]) if (h instanceof Error) throw h;
    const A = Buffer.allocUnsafe(CHUNK), B = Buffer.allocUnsafe(CHUNK);
    /** 한 번에 다 주지 않는 곳(네트워크 드라이브)도 있어 채워질 때까지 읽는다 */
    const fill = async (h, buf, at) => { let n = 0; while (n < CHUNK) { const { bytesRead } = await h.read(buf, n, CHUNK - n, at + n); if (!bytesRead) break; n += bytesRead; } return n; };
    for (let at = 0; ; at += CHUNK) {
      if (isCancelled()) throw new Error('cancelled');
      const [n, m] = await Promise.all([fill(x, A, at), fill(y, B, at)]);
      if (n !== m || !A.subarray(0, n).equals(B.subarray(0, m))) return false;
      if (n < CHUNK) return true;
    }
  } finally { for (const h of [x, y]) if (!(h instanceof Error)) await h.close().catch(() => {}); }
}

/** 반환: { kind: 'text'|'binary'|'big', same, a: {size, mtime, text?, enc?}, b } */
async function files(a, b, isCancelled) {
  const st = await Promise.all([a, b].map((p) => fs.promises.stat(p)));
  st.forEach((s, i) => { if (s.isDirectory()) throw new Error(`폴더입니다: ${[a, b][i]}`); });
  const [x, y] = st.map((s) => ({ size: s.size, mtime: s.mtimeMs }));
  if (Math.max(x.size, y.size) > TEXT_MAX) return { kind: 'big', same: x.size === y.size && await sameBytes(a, b, isCancelled), a: x, b: y };
  const [p, q] = await Promise.all([fs.promises.readFile(a), fs.promises.readFile(b)]);
  Object.assign(x, decode(p)); Object.assign(y, decode(q));
  return { kind: x.text == null || y.text == null ? 'binary' : 'text', same: p.equals(q), a: x, b: y };
}

/** 내 PC 파일(a)과 서버 파일(b). 반환은 files() 와 같다. 커서 내용을 확인할 수 없으면 same: null */
async function withServer(f, local, remote, isCancelled = () => false) {
  const st = await fs.promises.stat(local), far = await f.statFile(remote);
  if (st.isDirectory()) throw new Error(`폴더입니다: ${local}`);
  if (!far) throw new Error('서버에 파일이 없습니다. 지워졌거나 이름이 바뀌었습니다: ' + remote);
  const x = { size: st.size, mtime: st.mtimeMs }, y = { size: far.size, mtime: far.mtime };
  const check = () => { if (isCancelled()) throw new Error('cancelled'); };
  if (Math.max(x.size, y.size) > TEXT_MAX) {
    let same = x.size === y.size ? null : false;
    if (same === null && f.hashFiles) {
      try {
        const [mine, all] = await Promise.all([sync.hashLocal(local, isCancelled), f.hashFiles([{ path: remote, size: y.size }], { isCancelled })]), theirs = all.get(remote);
        if (theirs) same = mine === theirs;
      } catch (_) { check(); /* 체크섬을 구할 수 없는 서버 */ }
    }
    return { kind: 'big', same, a: x, b: y };
  }
  const [p, { buf: q }] = await Promise.all([fs.promises.readFile(local), f.readHead(remote, TEXT_MAX + 1)]);
  check();
  Object.assign(x, decode(p)); Object.assign(y, decode(q));
  return { kind: x.text == null || y.text == null ? 'binary' : 'text', same: p.equals(q), a: x, b: y };
}

/** sync.compare 에 서버 대신 넣는 내 PC 폴더 */
const asSide = { kind: 'local', names: ['왼쪽', '오른쪽'], join: path.join, list: (d) => localfs.list(d), same: sameBytes };

async function folders(left, right, opts, onProgress, isCancelled) {
  for (const d of [left, right]) if (!d || d === localfs.DRIVES || localfs.isUncServer(d)) throw new Error('양쪽에 비교할 폴더를 먼저 여세요.');
  return sync.compare(asSide, left, right, opts, onProgress, isCancelled);
}

module.exports = { files, withServer, folders, sameBytes };
