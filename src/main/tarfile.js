'use strict';
/**
 * tar 읽기·쓰기 (내 PC 의 압축하기·풀기용).
 * Windows 에 들어 있는 tar 는 이모지가 든 이름에서 멈추므로 직접 다룬다.
 */
const enc = require('./encoding');

const B = 512;
const BAD = () => new Error('압축 파일이 깨졌거나 형식이 맞지 않습니다.');
const CUT = () => new Error('압축 파일이 중간에 끊겨 있습니다. 끝까지 받지 못한 파일일 수 있습니다.');
const pad = (n) => (B - (n % B)) % B;
const sumOf = (h) => { let s = 0; for (let i = 0; i < B; i++) s += i >= 148 && i < 156 ? 32 : h[i]; return s; };

/** 이름 바이트 → 글자. UTF-8 이 아니면 옛 한글(CP949) */
const text = (buf) => enc.rawToStrAuto(buf.toString('latin1'));
const cstr = (h, at, len) => { const s = h.subarray(at, at + len), z = s.indexOf(0); return z < 0 ? s : s.subarray(0, z); };
function num(h, at, len) {
  if (h[at] & 0x80) { let v = h[at] & 0x7f; for (let i = 1; i < len; i++) v = v * 256 + h[at + i]; return v; } // 8GB 가 넘는 크기
  const s = cstr(h, at, len).toString('latin1').trim();
  if (s && !/^[0-7]+$/.test(s)) throw BAD();
  return s ? parseInt(s, 8) : 0;
}

/** 조각조각 오는 것을 원하는 만큼씩 꺼낸다 */
class Take {
  constructor(src) { this.it = src[Symbol.asyncIterator](); this.buf = Buffer.alloc(0); }
  async more() { const r = await this.it.next(); if (r.done) return false; this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value; return true; }
  /** 꼭 n 바이트. 아무것도 남지 않았으면 null, 모자라면 오류 */
  async exact(n) {
    while (this.buf.length < n) if (!(await this.more())) { if (!this.buf.length) return null; throw CUT(); }
    const r = this.buf.subarray(0, n); this.buf = this.buf.subarray(n); return r;
  }
  async* body(n) {
    while (n > 0) {
      if (!this.buf.length && !(await this.more())) throw CUT();
      const r = this.buf.subarray(0, n); this.buf = this.buf.subarray(r.length); n -= r.length; yield r;
    }
  }
  async drain() { this.buf = Buffer.alloc(0); while (!(await this.it.next()).done); }
}

function paxOf(buf) {
  const out = {};
  for (let i = 0; i < buf.length;) {
    const sp = buf.indexOf(32, i), len = parseInt(buf.subarray(i, sp).toString(), 10);
    if (sp < 0 || !(len > sp - i) || i + len > buf.length) break;
    const rec = buf.subarray(sp + 1, i + len - 1), eq = rec.indexOf(61);
    out[rec.subarray(0, eq).toString()] = rec.subarray(eq + 1);
    i += len;
  }
  return out;
}

/**
 * src(풀린 tar 바이트)를 읽으며 항목마다 { name, type, size, mtime, mode, link, body } 를 내준다.
 * type: file | dir | link(심볼릭) | hard | other. body 를 읽지 않으면 건너뛴다.
 */
async function* read(src) {
  const t = new Take(src);
  let pax = {}, long = null, longLink = null, first = true;
  for (;;) {
    const h = await t.exact(B);
    if (!h) { if (first) throw BAD(); return; }
    if (h.every((b) => !b)) return t.drain(); // 끝 표시. 남은 것도 읽어야 압축이 깨졌는지 끝까지 확인된다
    const head = Buffer.from(h);
    if (num(head, 148, 8) !== sumOf(head)) throw BAD();
    first = false;
    let size = num(head, 124, 12);
    const flag = String.fromCharCode(head[156] || 48);
    if ('xgLK'.includes(flag)) {
      if (size > 4 * 1024 * 1024) throw BAD();
      const b = size ? Buffer.from(await t.exact(size + pad(size)) || (() => { throw CUT(); })()).subarray(0, size) : Buffer.alloc(0);
      if (flag === 'x') pax = paxOf(b); else if (flag === 'L') long = cstr(b, 0, b.length); else if (flag === 'K') longLink = cstr(b, 0, b.length);
      continue;
    }
    if (pax.size) size = parseInt(pax.size.toString(), 10);
    if (!(size >= 0)) throw BAD();
    let name = pax.path || long;
    if (!name) {
      const pre = head.subarray(257, 263).toString('latin1') === 'ustar\0' ? cstr(head, 345, 155) : null, n = cstr(head, 0, 100);
      name = pre && pre.length ? Buffer.concat([pre, Buffer.from('/'), n]) : n;
    }
    name = text(name);
    const sparse = flag === 'S' || Object.keys(pax).some((k) => k.startsWith('GNU.sparse'));
    const type = sparse ? 'other' : flag === '5' || (flag === '0' && name.endsWith('/')) ? 'dir' : flag === '0' || flag === '7' ? 'file' : flag === '2' ? 'link' : flag === '1' ? 'hard' : 'other';
    if (type === 'link' || type === 'hard' || type === 'dir') size = 0;
    const mtime = pax.mtime ? parseFloat(pax.mtime.toString()) : num(head, 136, 12);
    let left = size;
    const body = (async function* () { for await (const c of t.body(size)) { left -= c.length; yield c; } }());
    yield { name, type, size, mtime: mtime * 1000, mode: num(head, 100, 8) & 0o777, link: text(pax.linkpath || longLink || cstr(head, 157, 100)), body };
    if (left) for await (const _ of t.body(left)); // eslint-disable-line no-unused-vars
    if (size && pad(size) && !(await t.exact(pad(size)))) throw CUT();
    pax = {}; long = longLink = null;
  }
}

const oct = (n, len) => Math.floor(n).toString(8).padStart(len - 1, '0') + '\0';
function raw(name, { size = 0, mtime = 0, mode = 0o644, flag = '0', link }) {
  const h = Buffer.alloc(B);
  name.copy(h, 0, 0, 100);
  h.write(oct(mode, 8), 100, 'latin1'); h.write(oct(0, 8), 108, 'latin1'); h.write(oct(0, 8), 116, 'latin1');
  h.write(oct(size < 8 ** 11 ? size : 0, 12), 124, 'latin1');
  h.write(oct(Math.max(0, mtime / 1000), 12), 136, 'latin1');
  h.write(flag, 156, 'latin1');
  if (link) link.copy(h, 157, 0, 100);
  h.write('ustar\0' + '00', 257, 'latin1');
  h.write(sumOf(h).toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  return h;
}
const paxRec = (k, v) => { const b = Buffer.from(` ${k}=${v}\n`); let n = b.length; while (String(n).length + b.length !== n) n = String(n).length + b.length; return Buffer.concat([Buffer.from(String(n)), b]); };
const extra = (flag, name, body) => Buffer.concat([raw(Buffer.from(name), { size: body.length, flag }), body, Buffer.alloc(pad(body.length))]);

/** 항목 하나의 머리. e: { name, isDir, size, mtime, mode, link } */
function header(e) {
  const name = Buffer.from(e.isDir ? e.name + '/' : e.name), link = e.link == null ? null : Buffer.from(e.link), out = [], pax = [];
  // 한글 이름은 pax 로도 적는다: Windows 의 tar 와 탐색기는 이것이 있어야 UTF-8 로 읽는다
  if (name.some((b) => b > 127)) pax.push(paxRec('path', name));
  if (link && link.some((b) => b > 127)) pax.push(paxRec('linkpath', link));
  if (e.size >= 8 ** 11) pax.push(paxRec('size', e.size));
  if (name.length > 100) out.push(extra('L', '././@LongLink', Buffer.concat([name, Buffer.alloc(1)])));
  if (link && link.length > 100) out.push(extra('K', '././@LongLink', Buffer.concat([link, Buffer.alloc(1)])));
  if (pax.length) out.push(extra('x', 'PaxHeader', Buffer.concat(pax))); // 꼭 L 다음에: 거꾸로면 Windows 의 tar 가 이름을 잃는다
  out.push(raw(name, { size: e.isDir || link ? 0 : e.size, mtime: e.mtime, mode: e.mode, flag: e.isDir ? '5' : link ? '2' : '0', link }));
  return Buffer.concat(out);
}
const END = Buffer.alloc(B * 2);

module.exports = { read, header, pad, END, BAD, CUT };
