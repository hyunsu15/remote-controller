'use strict';
/**
 * 텍스트 파일 "내용" 인코딩 변환 (예: 서버 EUC-KR ↔ PC UTF-8)
 * 안전장치:
 *  - 확장자 목록에 있는 파일만 ('*' 이면 모든 파일 대상, 바이너리 판별만 적용)
 *  - NUL 바이트가 있으면 바이너리로 보고 건너뜀
 *  - 원본 인코딩이 맞지 않아 보이면 건너뜀 (예: EUC-KR→UTF-8 변환인데 이미 UTF-8 인 파일)
 *  - 64MB 초과 파일은 건너뜀
 */
const fs = require('fs');
const iconv = require('iconv-lite');
const { norm, checkUtf8 } = require('./encoding');

const DEFAULT_EXTS = 'txt,log,csv,tsv,md,ini,conf,cfg,properties,xml,html,htm,jsp,asp,php,js,ts,css,json,yml,yaml,sql,sh,bash,ksh,csh,bat,cmd,ps1,py,java,kt,c,h,cpp,hpp,cs,go,rb,pl,vb,vue,env';
const MAX = 64 * 1024 * 1024;
const utf8Strict = new TextDecoder('utf-8', { fatal: true });

function parseExts(exts) {
  const s = String(exts == null || exts === '' ? DEFAULT_EXTS : exts).toLowerCase();
  return new Set(s.split(/[\s,;]+/).map((x) => x.replace(/^\*?\./, '')).filter(Boolean));
}

function isCandidate(name, extSet) {
  if (extSet.has('*')) return true;
  const base = String(name).split(/[\\/]/).pop().toLowerCase();
  const i = base.lastIndexOf('.');
  const ext = i >= 0 ? base.slice(i + 1) : '';
  return extSet.has(ext) || (!ext && extSet.has('(none)'));
}

function isAscii(buf) {
  for (let i = 0; i < buf.length; i++) if (buf[i] > 0x7f) return false;
  return true;
}

function isValidUtf8(buf) {
  try { utf8Strict.decode(buf); return true; } catch (_) { return false; }
}

/** return { buf, changed, reason } */
function convertBuffer(buf, from, to) {
  from = norm(from); to = norm(to);
  if (from === to) return { buf, changed: false, reason: 'same-encoding' };
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return { buf, changed: false, reason: 'binary' };
  let body = buf;
  let bom = false;
  if (body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) { bom = true; body = body.subarray(3); }
  if (isAscii(body)) return { buf, changed: false, reason: 'ascii' };
  const fromIsKr = from === 'euc-kr' || from === 'cp949';
  if (from === 'utf8' && !isValidUtf8(body)) return { buf, changed: false, reason: 'not-utf8' };
  if (fromIsKr && (bom || isValidUtf8(body))) return { buf, changed: false, reason: 'already-utf8' };
  const text = iconv.decode(body, from);
  if (fromIsKr && text.includes('�')) return { buf, changed: false, reason: 'decode-error' };
  let out = iconv.encode(text, to);
  if (to === 'utf8' && bom) out = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), out]);
  return { buf: out, changed: true, reason: 'converted' };
}

/**
 * 내용이 어떤 인코딩인지: 'utf8' | 'kr'(EUC-KR/CP949) | 'ascii'(한글 없음) | 'binary' | null(모름)
 * partial: buf 가 파일 앞부분만일 때 (끝에서 잘린 글자 허용)
 */
function contentKind(buf, partial) {
  if (!buf) return null;
  if (buf.subarray(0, 8192).includes(0)) return 'binary';
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf8';
  if (isAscii(buf)) return 'ascii';
  if (checkUtf8(buf, partial).ok) return 'utf8';
  let b = buf;
  if (partial && b.length && b[b.length - 1] >= 0x81) b = b.subarray(0, b.length - 1);
  return iconv.decode(b, 'cp949').includes('\ufffd') ? null : 'kr';
}

/**
 * 올릴 때 변환하지 말아야 하는지: 서버의 원래 파일이 이미 PC 쪽과 같은 인코딩이었으면 그대로 올린다.
 * (내용 인코딩이 섞인 서버에서 원래 UTF-8 이던 파일이 EUC-KR 로 바뀌어 깨지는 것을 막음)
 */
function keepAsIs(origKind, c) {
  if (!origKind || !c) return false;
  const local = norm(c.local);
  if (origKind === 'utf8') return local === 'utf8';
  if (origKind === 'kr') return local === 'euc-kr' || local === 'cp949';
  return false;
}

/** 파일을 변환해 dst 에 쓴다 (src===dst 가능). return { changed, reason, size, kind(변환 전 내용 종류) } */
function convertFile(src, dst, from, to) {
  const st = fs.statSync(src);
  if (st.size > MAX) return { changed: false, reason: 'too-large', size: st.size };
  const orig = fs.readFileSync(src);
  const kind = contentKind(orig);
  const r = convertBuffer(orig, from, to);
  if (r.changed) {
    fs.writeFileSync(dst, r.buf);
    try { fs.utimesSync(dst, st.atime, st.mtime); } catch (_) {}
  } else if (src !== dst) {
    fs.copyFileSync(src, dst);
  }
  return { changed: r.changed, reason: r.reason, size: r.changed ? r.buf.length : st.size, kind };
}

/** 변환 설정이 실제로 의미 있는지 (서로 다른 인코딩) */
function normPair(c) {
  return !!c && norm(c.remote) !== norm(c.local);
}

module.exports = { normPair, DEFAULT_EXTS, parseExts, isCandidate, convertBuffer, convertFile, contentKind, keepAsIs };
