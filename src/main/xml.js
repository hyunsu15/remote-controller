'use strict';
/**
 * 클라우드 저장소(S3 · WebDAV) 응답에 필요한 만큼만 읽는 XML 해석기.
 *  - DTD(<!DOCTYPE …>)가 든 응답은 읽지 않는다: 외부 엔티티로 내 PC 파일을 읽게 하거나 엔티티를 불려 멈추게 하는 일이 없게
 *  - 이름 앞의 접두어(D:, d:, ns0: …)는 서버마다 다르므로 이름 공간(ns)으로 구분한다
 */
const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const MAX_DEPTH = 100;

const unescape = (s) => (s.includes('&') ? s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return Object.prototype.hasOwnProperty.call(NAMED, e) ? NAMED[e] : m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
}) : s);

/** 태그의 끝(>) 자리. 따옴표 안의 > 는 건너뛴다 */
function tagEnd(s, i) {
  for (let q = ''; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '>') return i;
  }
  throw new Error('XML 이 중간에 끊겼습니다.');
}

/** → { name, ns, kids, text } (맨 위 요소) */
function parseXml(text) {
  const top = { name: '', ns: '', kids: [], text: '', scope: { '': '' } };
  const stack = [top];
  let i = 0;
  const skipTo = (mark, from) => { const j = text.indexOf(mark, from); if (j < 0) throw new Error('XML 이 중간에 끊겼습니다.'); return j; };
  while (i < text.length) {
    const cur = stack[stack.length - 1];
    if (text[i] !== '<') {
      let j = text.indexOf('<', i);
      if (j < 0) j = text.length;
      cur.text += unescape(text.slice(i, j));
      i = j;
    } else if (text.startsWith('<!--', i)) i = skipTo('-->', i + 4) + 3;
    else if (text.startsWith('<![CDATA[', i)) { const j = skipTo(']]>', i); cur.text += text.slice(i + 9, j); i = j + 3; }
    else if (text.startsWith('<!', i)) throw new Error('DTD 가 든 XML 응답은 안전하지 않아 읽지 않습니다.');
    else if (text.startsWith('<?', i)) i = skipTo('?>', i) + 2;
    else if (text[i + 1] === '/') {
      const j = skipTo('>', i), raw = text.slice(i + 2, j).trim();
      if (stack.length < 2 || cur.raw !== raw) throw new Error('XML 의 짝이 맞지 않습니다.');
      stack.pop();
      i = j + 1;
    } else {
      const j = tagEnd(text, i), self = text[j - 1] === '/';
      const inner = text.slice(i + 1, self ? j - 1 : j);
      const raw = /^[^\s/>]+/.exec(inner);
      if (!raw) throw new Error('XML 을 읽을 수 없습니다.');
      let scope = cur.scope;
      for (const a of inner.slice(raw[0].length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const m = /^xmlns(?::(.+))?$/.exec(a[1]);
        if (!m) continue;
        if (scope === cur.scope) scope = { ...scope };
        scope[m[1] || ''] = unescape(a[2] !== undefined ? a[2] : a[3]);
      }
      const c = raw[0].indexOf(':');
      const n = { raw: raw[0], name: raw[0].slice(c + 1), ns: scope[c < 0 ? '' : raw[0].slice(0, c)] || '', kids: [], text: '', scope };
      cur.kids.push(n);
      if (!self) { if (stack.length > MAX_DEPTH) throw new Error('XML 이 너무 깊습니다.'); stack.push(n); }
      i = j + 1;
    }
  }
  if (stack.length > 1) throw new Error('XML 이 중간에 끊겼습니다.');
  if (top.kids.length !== 1) throw new Error('XML 응답이 아닙니다.');
  return top.kids[0];
}

const kids = (n, name) => (n ? n.kids.filter((k) => k.name === name) : []);
const kid = (n, name) => (n ? n.kids.find((k) => k.name === name) : undefined);
const text = (n, name) => { const k = kid(n, name); return k ? k.text : ''; };
const escape = (s) => String(s).replace(/[&<>"'\r]/g, (c) => `&#${c.charCodeAt(0)};`);

module.exports = { parseXml, kids, kid, text, escape };
