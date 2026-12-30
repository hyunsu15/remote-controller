'use strict';
/**
 * 내장 편집기의 메인 쪽: 서버 파일을 글자로 읽고, 고친 글자를 원래와 같은 방식(인코딩·BOM·줄바꿈)의 바이트로 되돌려 올린다.
 * - 올리기는 모두 RemoteEdits.flush → upload 를 거친다 (그사이 바뀜 확인, 끊겼으면 다시 연결된 뒤 이어서 올리기).
 * - 서버 바이트를 그대로 읽으므로 "파일 내용 변환"은 따로 하지 않는다. 한글이 없던 파일에 한글을 넣을 때만 그 설정의 서버 쪽 인코딩을 쓴다.
 * - 인코딩에 없는 글자(CP949 의 이모지 등)가 있으면 '?' 로 바꾸지 않고 올리지 않는다.
 */
const fs = require('fs');
const path = require('path');
const iconv = require('iconv-lite');
const DMP = require('diff-match-patch');
const conv = require('./convert');
const { norm, checkUtf8 } = require('./encoding');
const { serverKey, differs, sig } = require('./editor');

const MAX = 5 * 1024 * 1024; // renderer/editor.js 의 EDITOR_MAX 와 같게
const BOMS = [['utf8', [0xef, 0xbb, 0xbf]], ['utf-16le', [0xff, 0xfe]], ['utf-16be', [0xfe, 0xff]]].map(([enc, b]) => [enc, Buffer.from(b)]);
const ENCS = ['utf8', 'cp949', 'utf-16le', 'utf-16be', 'latin1'];
const dec = (buf, enc) => iconv.decode(buf, enc, { stripBOM: false });
const canon = (e) => (norm(e) === 'euc-kr' ? 'cp949' : norm(e)); // EUC-KR 도 CP949 표로 읽고 쓴다

/* ---------------- 줄바꿈 ---------------- */
/** 줄바꿈을 모두 \n 으로. return { text, eol: 가장 많은 줄바꿈, mixed: 섞여 있는지 } */
function splitEol(raw) {
  const n = { '\r\n': 0, '\n': 0, '\r': 0 };
  const text = raw.replace(/\r\n|\r|\n/g, (m) => { n[m]++; return '\n'; });
  const used = Object.keys(n).filter((k) => n[k]);
  return { text, eol: used.length ? used.reduce((a, b) => (n[b] > n[a] ? b : a)) : '\n', mixed: used.length > 1 };
}

/** 줄바꿈이 섞인 파일: 고치지 않은 줄은 원래 줄바꿈 그대로, 새 줄은 eol 로 */
function keepEols(text, ref, eol) {
  const was = [];
  ref.replace(/([^\r\n]*)(\r\n|\r|\n|$)/g, (_m, s, e) => { was.push([s, e]); return ''; });
  if (was.length > 1 && !was[was.length - 1][0] && !was[was.length - 1][1] && was[was.length - 2][1] === '') was.pop(); // 끝에서 한 번 더 맞은 빈 것
  const now = text.split('\n');
  const ids = new Map();
  const code = (s) => { if (!ids.has(s)) ids.set(s, ids.size + 1); return ids.get(s); };
  const a = was.map(([s]) => code(s)), b = now.map(code);
  let ops;
  if (ids.size < 60000) {
    const str = (l) => { let s = ''; for (let i = 0; i < l.length; i += 8192) s += String.fromCharCode(...l.slice(i, i + 8192)); return s; };
    ops = new DMP().diff_main(str(a), str(b), false).map(([op, s]) => [op, s.length]);
  } else { // 줄 종류가 너무 많으면 앞뒤로 같은 줄만 맞춘다
    let head = 0, tail = 0;
    while (head < Math.min(a.length, b.length) && a[head] === b[head]) head++;
    while (tail < Math.min(a.length, b.length) - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    ops = [[0, head], [-1, a.length - head - tail], [1, b.length - head - tail], [0, tail]];
  }
  const out = [];
  let i = 0, j = 0, g = 0, gone = []; // gone: 지운 줄의 줄바꿈 (그 자리에 새로 쓴 줄이 이어받는다)
  for (const [op, n] of ops) {
    if (op < 0) { for (let k = 0; k < n; k++) gone.push(was[i++][1]); continue; }
    for (let k = 0; k < n; k++, j++) {
      const e = op === 0 ? was[i++][1] : gone[g++];
      out.push(now[j]);
      if (j < now.length - 1) out.push(e || eol);
    }
    if (op === 0) { gone = []; g = 0; }
  }
  return out.join('');
}

/* ---------------- 읽기 / 쓰기 ---------------- */
/** 내용을 보고 인코딩을 정한다. return { enc, ascii } | null(글자 파일이 아님) */
function detect(buf) {
  const bom = BOMS.find(([, b]) => buf.subarray(0, b.length).equals(b));
  if (bom) return dec(buf, bom[0]).includes('\0') ? null : { enc: bom[0] };
  if (buf.includes(0)) return null;
  const u = checkUtf8(buf);
  if (u.ok) return { enc: 'utf8', ascii: !u.multi };
  // 둘 다 맞지 않으면 덜 깨지는 쪽으로 보여 준다 (읽기 전용). 제어 문자가 많으면 글자 파일이 아님
  const bad = (e) => dec(buf, e).split('\ufffd').length - 1;
  const kr = bad('cp949');
  if (!kr) return { enc: 'cp949' };
  let ctl = 0;
  for (const b of buf) if (b < 0x20 && b !== 9 && b !== 10 && b !== 12 && b !== 13 && b !== 27) ctl++;
  if (ctl > buf.length / 100) return null;
  return { enc: bad('utf8') < kr ? 'utf8' : 'cp949' };
}

/**
 * 바이트 → 글자. enc 를 주면 그 인코딩으로, 없으면 내용을 보고 정한다. ascii: 한글이 없을 때 쓸 인코딩
 * return { text, enc, bom, eol, mixed, lossy, raw } | null(글자 파일이 아님)
 * lossy: 이 인코딩으로 다시 쓰면 원래 바이트와 달라짐 → 고치지 못하게 한다
 */
function decodeText(buf, enc, ascii) {
  if (!enc) {
    const d = detect(buf);
    if (!d) return null;
    enc = d.ascii && ascii ? ascii : d.enc;
  }
  if (!ENCS.includes(enc)) throw new Error('쓸 수 없는 인코딩입니다: ' + enc);
  const mark = BOMS.find(([e]) => e === enc);
  const bom = !!mark && buf.subarray(0, mark[1].length).equals(mark[1]);
  const body = bom ? buf.subarray(mark[1].length) : buf;
  const raw = dec(body, enc);
  return { ...splitEol(raw), enc, bom, raw, lossy: !iconv.encode(raw, enc).equals(body) };
}

/** 이 인코딩에 없는 글자들 (다섯 개까지): [{ ch, line, col }] — line·col 은 0부터 */
function badChars(text, enc) {
  const ok = new Map(), out = [];
  let line = 0, col = 0;
  for (const ch of text) {
    if (!ok.has(ch)) {
      ok.set(ch, dec(iconv.encode(ch, enc), enc) === ch);
      if (!ok.get(ch) && out.push({ ch, line, col }) >= 5) break;
    }
    if (ch === '\n') { line++; col = 0; } else col += ch.length;
  }
  return out;
}

/** 글자 → 원래와 같은 방식의 바이트. was: decodeText 결과. return { buf } | { bad } */
function encodeText(text, was) {
  const raw = was.mixed ? keepEols(text, was.raw, was.eol) : was.eol === '\n' ? text : text.replace(/\n/g, was.eol);
  const body = iconv.encode(raw, was.enc);
  if (dec(body, was.enc) !== raw) return { bad: badChars(text, was.enc) };
  return { buf: was.bom ? Buffer.concat([BOMS.find(([e]) => e === was.enc)[1], body]) : body };
}

/* ---------------- 열린 파일 ---------------- */
class TextEdits {
  /** opts: { edits: RemoteEdits, send(channel, ...) } */
  constructor(opts) {
    Object.assign(this, opts);
    this.opening = new Map(); // 받는 중인 파일: 자리 → Promise (빠르게 두 번 열어도 한 번만 받는다)
  }

  get(key) {
    const ed = this.edits.map.get(key);
    if (!ed || !ed.text) throw new Error('편집하던 파일을 찾을 수 없습니다. 내용을 복사해 두고 파일을 다시 여세요.');
    return ed;
  }

  /** 화면에 보낼 내용 */
  doc(ed) {
    const { text, enc, bom, eol, mixed, lossy } = ed.text;
    return { key: ed.local, text, enc, bom, eol, mixed, lossy };
  }

  async fetch(f, remotePath, local, mtime) {
    const tmp = local + '.rmdown';
    fs.mkdirSync(path.dirname(local), { recursive: true });
    try { await f.download(remotePath, tmp, null, mtime); return fs.readFileSync(tmp); } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
  }

  /** return doc | { key, opened: true }(이미 열려 있음) | { skip: 'big' | 'binary' } */
  open(id, remotePath, mtime, convert) {
    const f = this.edits.sessions.get(id);
    const local = this.edits.localPath(serverKey(f.profile), remotePath, 'text');
    if (this.edits.map.has(local)) return { key: local, opened: true };
    if (!this.opening.has(local)) this.opening.set(local, this._open(id, f, remotePath, local, mtime, convert).finally(() => this.opening.delete(local)));
    return this.opening.get(local);
  }

  async _open(id, f, remotePath, local, mtime, convert) {
    const base = await this.edits.stat(f, remotePath); // 받기 전에 봐야 받는 사이 바뀐 것도 알 수 있다
    if (base && base.size > MAX) return { skip: 'big' };
    const buf = await this.fetch(f, remotePath, local, mtime);
    if (buf.length > MAX) return { skip: 'big' };
    const useConv = convert && conv.normPair(convert) && conv.isCandidate(local, conv.parseExts(convert.exts));
    const ascii = useConv ? canon(convert.remote) : null;
    const text = decodeText(buf, null, ascii);
    if (!text) return { skip: 'binary' };
    fs.writeFileSync(local, buf);
    const ed = this.edits.track(local, id, f, remotePath, base, { text, ascii, bytes: buf, rev: 0 });
    ed.onDone = () => this.done(ed);
    return this.doc(ed);
  }

  /** 이 계정에 고칠 권한이 없는 것이 확실하면 true. 알 수 없으면(명령을 쓸 수 없는 서버 등) false */
  async locked(key) {
    const ed = this.get(key), on = this.edits.live(ed);
    if (!on || !on[1].cannotWrite) return false;
    return this.edits.guard(on[0], on[1].cannotWrite(ed.remote)).catch(() => false);
  }

  /** 올리기를 한 번 마침 (저장했을 때, 다시 연결되어 이어서 올렸을 때) */
  done(ed) {
    if (this.state(ed) === 'sent' && ed.next) {
      ed.bytes = ed.next;
      ed.next = null;
      ed.text = decodeText(ed.bytes, ed.text.enc);
    }
    this.send('editor:state', this.result(ed));
  }

  state(ed) { return sig(ed.local) === ed.sent ? 'sent' : !ed.failed ? 'declined' : this.edits.live(ed) ? 'error' : 'offline'; }
  result(ed) { return { key: ed.local, rev: ed.rev, state: this.state(ed), eol: ed.text.eol, mixed: ed.text.mixed }; }

  async idle(ed) { while (ed.busy && !ed.dead) await new Promise((r) => setTimeout(r, 50)); }

  /** 받아 둔 파일을 buf 로 되돌리고 새로 읽는다 (올리지 못한 수정은 버린다) */
  reset(ed, buf, enc) {
    const text = decodeText(buf, enc, ed.ascii);
    if (!text) throw new Error('서버 파일이 글자 파일이 아닌 것으로 바뀌었습니다.');
    fs.writeFileSync(ed.local, buf);
    ed.sent = ed.tried = sig(ed.local);
    ed.failed = false;
    Object.assign(ed, { text, bytes: buf, next: null });
    return this.doc(ed);
  }

  /** 서버 내용을 다시 읽는다. ifChanged: 그사이 바뀌었을 때만 (아니면 null) */
  async reload(key, ifChanged) {
    const ed = this.get(key);
    await this.idle(ed);
    const on = this.edits.live(ed);
    if (!on) throw new Error('서버와 연결되어 있지 않습니다. 이 서버를 다시 연결한 뒤 하세요.');
    const [id, f] = on;
    f.remember(ed.remote, ed.raw);
    const base = await this.edits.guard(id, this.edits.stat(f, ed.remote));
    if (ifChanged && (!base || !differs(ed.base, base))) return null;
    if (base === null) throw new Error('서버에 이 파일이 없습니다. 지워졌거나 이름이 바뀌었습니다.');
    if (base && base.size > MAX) throw new Error('파일이 커져서 내장 편집기로 열 수 없습니다.');
    const buf = await this.edits.guard(id, this.fetch(f, ed.remote, ed.local));
    ed.fsId = id;
    const doc = this.reset(ed, buf, ed.picked);
    ed.base = base;
    return doc;
  }

  /**
   * 저장하기 전에: 파일을 연 뒤에 서버 쪽이 바뀌었으면 지금 내용 { text, size }. 그대로이거나 알 수 없으면 null
   * (연결이 끊겼거나, 지워졌거나, 글자 파일이 아니게 된 것은 올릴 때 따로 묻는다)
   */
  async peek(key) {
    const ed = this.get(key);
    ed.seen = null;
    await this.idle(ed);
    const on = this.edits.live(ed);
    if (!on || ed.dead) return null;
    const [id, f] = on;
    try {
      f.remember(ed.remote, ed.raw);
      const base = await this.edits.guard(id, this.edits.stat(f, ed.remote));
      if (!base || !differs(ed.base, base) || base.size > MAX) return null;
      const buf = await this.edits.guard(id, this.fetch(f, ed.remote, ed.local));
      if (ed.bytes && buf.equals(ed.bytes)) { ed.base = base; return null; } // 시각만 바뀌었다
      const now = decodeText(buf, ed.text.enc);
      ed.seen = base;
      return { text: now.text, size: base.size };
    } catch (_) { return null; }
  }

  /** 다른 인코딩으로 다시 읽는다 (저장할 때도 그 인코딩으로) */
  async reread(key, enc) {
    const ed = this.get(key);
    await this.idle(ed);
    const doc = this.reset(ed, ed.bytes, enc);
    ed.picked = enc;
    return doc;
  }

  /** return { state: 'sent' | 'declined' | 'offline' | 'error' | 'bad', bad?, rev }. check: 쓸 수 있는 글자인지만 본다. seen: peek 로 본 서버 내용을 덮어쓰기로 했다 */
  async save(key, text, rev, check, seen) {
    const ed = this.get(key);
    if (ed.text.lossy) throw new Error('지금 고른 인코딩으로는 저장할 수 없습니다. 다른 인코딩을 고르세요.');
    const r = encodeText(text, ed.text);
    if (r.bad) return { state: 'bad', bad: r.bad, rev };
    if (check) return { state: 'ok', rev };
    await this.idle(ed);
    if (ed.dead) return { state: 'declined', rev };
    fs.mkdirSync(path.dirname(ed.local), { recursive: true });
    if (seen && ed.seen) ed.base = ed.seen; // 그 뒤에 또 바뀌었으면 다시 묻는다
    ed.seen = null;
    ed.next = r.buf;
    ed.rev = rev;
    fs.writeFileSync(ed.local, r.buf);
    ed.sent = null; // 크기와 시각이 우연히 같아도 안 바뀐 것으로 보고 건너뛰지 않게
    await this.edits.flush(ed);
    return this.result(ed);
  }

  close(key) {
    const ed = this.edits.map.get(key);
    if (!ed || !ed.text) return;
    this.edits.stop(ed);
    if (!ed.busy) fs.rmSync(path.dirname(ed.local), { recursive: true, force: true });
  }
}

function registerTextEditor({ handle, edits, send, getFs }) {
  const te = new TextEdits({ edits, send });
  handle('editor:open', (id, remotePath, mtime, convert) => { getFs(id); return te.open(id, remotePath, mtime, convert); });
  handle('editor:stat', (id, p) => getFs(id).statFile(p));
  handle('editor:locked', (key) => te.locked(key));
  handle('editor:reload', (key, ifChanged) => te.reload(key, ifChanged));
  handle('editor:reread', (key, enc) => te.reread(key, enc));
  handle('editor:save', (key, text, rev, check, seen) => te.save(key, text, rev, check, seen));
  handle('editor:peek', (key) => te.peek(key));
  handle('editor:close', (key) => te.close(key));
  /** 저장하지 않은 파일 이름들 (프로그램을 끌 때 물어보려고) */
  handle('editor:unsaved', (names, drafts) => { edits.unsaved = names; edits.drafts = !!drafts; });
}

module.exports = { registerTextEditor, TextEdits, decodeText, encodeText, splitEol, keepEols };
