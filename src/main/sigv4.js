'use strict';
/** AWS Signature Version 4: 요청에 비밀 키를 싣지 않고, 비밀 키로 만든 서명만 싣는다 */
const crypto = require('crypto');

const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d, 'utf8').digest();

/** RFC 3986: 영문·숫자·-_.~ 만 그대로 둔다 (encodeURIComponent 가 남겨 두는 !'()* 도 바꾼다) */
const encode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
/** 경로: / 는 그대로 */
const encodePath = (s) => s.split('/').map(encode).join('/');
/** [[이름, 값]] → 서명과 요청에 똑같이 쓰는 질의 문자열 (이름순) */
const queryString = (q) => q.map(([k, v]) => [encode(k), encode(v == null ? '' : String(v))])
  .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map((x) => x.join('=')).join('&');

/** 20260101T000000Z */
const amzDate = (d = new Date()) => d.toISOString().replace(/[-:]|\.\d+/g, '');

/**
 * Authorization 헤더 값. headers 는 모두 서명에 들어간다 (host 와 x-amz-date 가 있어야 함)
 * o: { method, path: 인코딩된 경로, query: queryString() 결과, headers, bodyHash, region, service, key, secret }
 */
function authorization(o) {
  const h = Object.entries(o.headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const signed = h.map((x) => x[0]).join(';');
  const date = h.find((x) => x[0] === 'x-amz-date')[1], day = date.slice(0, 8);
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  const canonical = [o.method, o.path, o.query || '', ...h.map(([k, v]) => `${k}:${v}`), '', signed, o.bodyHash].join('\n');
  const k = ['aws4_request', o.service, o.region, day].reduceRight((a, x) => hmac(a, x), 'AWS4' + o.secret);
  const sig = hmac(k, ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n')).toString('hex');
  return `AWS4-HMAC-SHA256 Credential=${o.key}/${scope}, SignedHeaders=${signed}, Signature=${sig}`;
}

module.exports = { authorization, encode, encodePath, queryString, amzDate, sha256 };
