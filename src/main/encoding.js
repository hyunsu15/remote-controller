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

module.exports = { ENCODINGS, norm, rawToStr, strToRaw, encode, decode, streamDecoder };
