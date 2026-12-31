'use strict';
const iconv = require('iconv-lite');

/** UI 에서 선택 가능한 인코딩 목록 */
const ENCODINGS = [
  { id: 'utf8', label: 'UTF-8' },
  { id: 'euc-kr', label: 'EUC-KR' },
  { id: 'cp949', label: 'CP949 (MS949)' },
];

function norm(enc) {
  const e = String(enc || 'utf8').toLowerCase().replace(/[_\s]/g, '');
  if (e === 'utf8' || e === 'utf-8') return 'utf8';
  if (e === 'euckr' || e === 'euc-kr' || e === 'ksc5601') return 'euc-kr';
  if (e === 'cp949' || e === 'ms949' || e === 'windows949' || e === 'uhc') return 'cp949';
  return iconv.encodingExists(e) ? e : 'utf8';
}

/** latin1 바이트 문자열 → 유니코드 문자열 */
function rawToStr(raw, enc) {
  if (raw == null) return raw;
  const buf = Buffer.from(raw, 'latin1');
  return iconv.decode(buf, norm(enc));
}

/** 유니코드 문자열 → latin1 바이트 문자열 */
function strToRaw(str, enc) {
  if (str == null) return str;
  return iconv.encode(str, norm(enc)).toString('latin1');
}

function encode(str, enc) {
  return iconv.encode(str, norm(enc));
}

/** 멀티바이트가 청크 경계에서 잘려도 안전한 스트리밍 디코더 */
function streamDecoder(enc) {
  return iconv.getDecoder(norm(enc));
}

function decode(buf, enc) {
  return iconv.decode(buf, norm(enc));
}

/** 'auto' (자동 감지) 인지. 값이 없으면 자동 */
function isAuto(e) { return !e || String(e).toLowerCase() === 'auto'; }

/**
 * UTF-8 검사. partial 이면 끝에 잘린 멀티바이트 시퀀스는 허용 (스트림 청크 경계)
 * return { ok, multi } — multi: 멀티바이트 문자가 하나라도 있었는지
 */
function checkUtf8(buf, partial) {
  let i = 0, multi = false;
  const n = buf.length;
  while (i < n) {
    const b = buf[i];
    if (b < 0x80) { i++; continue; }
    let len = 0, min = 0;
    if (b >= 0xc2 && b <= 0xdf) { len = 1; min = 0x80; }
    else if (b >= 0xe0 && b <= 0xef) { len = 2; min = 0x800; }
    else if (b >= 0xf0 && b <= 0xf4) { len = 3; min = 0x10000; }
    else return { ok: false, multi };
    if (i + len > n - 1) {
      // 끝에서 잘림
      if (partial) { for (let k = i + 1; k < n; k++) if ((buf[k] & 0xc0) !== 0x80) return { ok: false, multi }; return { ok: true, multi }; }
      return { ok: false, multi };
    }
    let cp = b & (0x3f >> len);
    for (let k = 1; k <= len; k++) {
      const c = buf[i + k];
      if ((c & 0xc0) !== 0x80) return { ok: false, multi };
      cp = (cp << 6) | (c & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return { ok: false, multi };
    multi = true;
    i += len + 1;
  }
  return { ok: true, multi };
}

/**
 * 한글 인코딩 추정: 'utf8' | 'cp949' | null(판단 불가: ASCII 뿐이거나 애매함)
 * CP949 로 읽었을 때 깨진 글자가 없고 대부분이 한글 음절이어야 CP949 로 본다 (바이너리 오탐 방지)
 */
function detectKorean(buf, partial) {
  if (!buf || !buf.length) return null;
  let high = false;
  for (const b of buf) if (b >= 0x80) { high = true; break; }
  if (!high) return null;
  const u = checkUtf8(buf, partial);
  if (u.ok) return u.multi ? 'utf8' : null;
  let b = buf;
  if (partial && b.length && b[b.length - 1] >= 0x81) b = b.subarray(0, b.length - 1); // 잘린 2바이트 앞부분
  const s = iconv.decode(b, 'cp949');
  if (s.includes('\ufffd')) return null;
  let hangul = 0, other = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c < 0x80) continue;
    if (c >= 0xac00 && c <= 0xd7a3) hangul++; else other++;
  }
  return hangul >= 2 && hangul >= (hangul + other) * 0.6 ? 'cp949' : null;
}

const HANGUL = /[\uac00-\ud7a3]/g, count = (s, re) => (s.match(re) || []).length;

/**
 * 줄마다 인코딩을 판단하는 디코더 (자동 감지로 보는 로그). 여러 프로그램이 한 로그에 쓰면 UTF-8 줄과 EUC-KR 줄이 섞인다.
 * write(바이트) 는 줄바꿈까지 끝난 줄과, 뒤에 한글이 잘릴 걱정이 없는 나머지를 돌려준다. rest(끝) 는 줄바꿈을 기다리던 것을 내놓는다.
 */
class LineDecoder {
  constructor() { this.buf = Buffer.alloc(0); this.utf8 = this.cp949 = false; }
  /** 지금까지 본 것: null(한글 없음) | 'utf8' | 'cp949' | 'mixed' */
  get seen() { return this.utf8 ? (this.cp949 ? 'mixed' : 'utf8') : this.cp949 ? 'cp949' : null; }

  write(b) {
    const all = this.buf.length ? Buffer.concat([this.buf, b]) : b, nl = all.lastIndexOf(10) + 1;
    this.buf = all.subarray(nl);
    let s = nl ? this.lines(all.subarray(0, nl)) : '';
    if (this.buf.length && !this.buf.some((x) => x >= 0x80)) { s += this.buf.toString('latin1'); this.buf = Buffer.alloc(0); }
    return s;
  }
  /** end 가 아니면 끝에 잘린 글자는 남겨 둔다 */
  rest(end) {
    const n = end ? this.buf.length : whole(this.buf), b = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return n ? this.line(b) : '';
  }
  lines(b) {
    const u = checkUtf8(b);
    if (u.ok && (this.utf8 || !this.cp949)) { if (u.multi) this.utf8 = true; return b.toString('utf8'); }
    const out = [];
    for (let at = 0; at < b.length;) { const e = b.indexOf(10, at) + 1; out.push(this.line(b.subarray(at, e))); at = e; }
    return out.join('');
  }
  line(b) {
    const u = checkUtf8(b), s = b.toString('utf8');
    if (u.ok && !u.multi) return s;
    const k = iconv.decode(b, 'cp949'), ko = !k.includes('\ufffd') && count(k, HANGUL) > 0;
    // 짧은 EUC-KR 글자가 우연히 UTF-8 로도 맞을 때가 있다: EUC-KR 만 나오던 로그이고 UTF-8 로는 한글이 아니면 EUC-KR
    if (u.ok ? !(ko && this.cp949 && !this.utf8 && !count(s, HANGUL)) : count(s, HANGUL) > count(s, /\ufffd/g)) { this.utf8 = true; return s; } // 뒤: 한두 글자만 깨진 UTF-8 줄
    if (ko) this.cp949 = true;
    return ko || (this.cp949 && !this.utf8) ? k : s;
  }
}
/** 끝에 잘린 글자를 뺀 길이 */
function whole(b) {
  if (checkUtf8(b, true).ok) { let n = b.length; while (n && !checkUtf8(b.subarray(0, n)).ok) n--; return n; }
  let i = 0;
  while (i < b.length) { const w = b[i] >= 0x81 ? 2 : 1; if (i + w > b.length) break; i += w; }
  return i;
}

/**
 * 이름 한 조각(경로의 / 사이)의 인코딩: null(ASCII 뿐) | 'utf8' | 'cp949'
 * 서버 하나에 UTF-8 이름과 EUC-KR(CP949) 이름이 섞여 있을 때 이름마다 따로 판단하려고 쓴다.
 */
function segEnc(rawSeg) {
  if (!/[\x80-\xff]/.test(rawSeg)) return null;
  return checkUtf8(Buffer.from(rawSeg, 'latin1')).ok ? 'utf8' : 'cp949';
}

/** 경로(latin1 바이트 문자열)를 조각마다 알맞은 인코딩으로 읽는다. fallback: 판단이 안 될 때 */
function rawToStrAuto(raw, fallback = 'utf8') {
  if (raw == null) return raw;
  if (!/[\x80-\xff]/.test(raw)) return raw;
  return raw.split('/').map((seg) => {
    const e = segEnc(seg);
    return e ? iconv.decode(Buffer.from(seg, 'latin1'), e) : seg;
  }).join('/');
}

module.exports = { ENCODINGS, norm, rawToStr, strToRaw, encode, decode, streamDecoder, LineDecoder, isAuto, checkUtf8, detectKorean, segEnc, rawToStrAuto };
