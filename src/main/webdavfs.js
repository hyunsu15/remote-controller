'use strict';
/**
 * WebDAV 저장소 (Nextcloud · ownCloud · NAS · Apache/IIS 등).
 *  - '/' 는 서버 정보에 적은 주소의 폴더. raw 경로는 서버가 알려 준 퍼센트 인코딩 그대로 들고 다녀, 인코딩이 다른 이름도 정확히 조작한다
 *  - 로그인은 서버가 요구하는 방식(Basic / Digest)으로. 비밀번호는 서버가 물어본 뒤에만 보내고, 다른 주소로는 보내지 않는다
 */
const fs = require('fs');
const crypto = require('crypto');
const posix = require('path').posix;
const { normRemote } = require('./remotefs');
const { CloudFS, readBody, eachLimit, contentType, notFound, cancelled } = require('./cloudhttp');
const { nameTaken } = require('./localfs');
const enc = require('./encoding');
const { parseXml, kids, kid, text } = require('./xml');

const LONG = 10 * 60 * 1000; // 서버가 큰 폴더를 옮기거나 지우는 동안 기다리는 시간
const PROPS = Buffer.from('<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:getlastmodified/><D:getetag/></D:prop></D:propfind>');

/** 퍼센트 인코딩 풀기. UTF-8 이 아니면 CP949 로 (한글 윈도우 서버) */
function decodeSeg(s) {
  try { return decodeURIComponent(s); } catch (_) {}
  return enc.rawToStr(s.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'cp949');
}
const encodeSeg = (n) => encodeURIComponent(n).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const segsOf = (p) => p.split('/').filter(Boolean).map(decodeSeg);

/** WWW-Authenticate 값들 → [{ scheme, 이름: 값 }] */
function challenges(list) {
  const out = [];
  for (const line of list) {
    for (const m of line.matchAll(/([A-Za-z][\w-]*)(?:\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+)))?/g)) {
      const isParam = m[2] !== undefined || m[3] !== undefined;
      if (!isParam) out.push({ scheme: m[1].toLowerCase() });
      else if (out.length) out[out.length - 1][m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3];
    }
  }
  return out;
}
const HASH = { MD5: 'md5', 'SHA-256': 'sha256', 'SHA-512-256': 'sha512-256' };

class WebDavFS extends CloudFS {
  constructor(profile, ctx) {
    super(profile, ctx);
    this.kind = 'webdav';
    this.label = 'WebDAV';
    this.base = String(profile.basePath || '').split('/').filter(Boolean).map((s) => '/' + encodeSeg(s)).join('');
    this.auth = null; // 서버가 알려 준 로그인 방식
  }

  encSeg(n) { return encodeSeg(n); }
  url(raw, isDir) { return (this.base + raw + (isDir ? '/' : '')) || '/'; }

  /* ---------------- 로그인 ---------------- */
  authHeader(method, uri, a = this.auth) {
    const bytes = (s) => Buffer.from(s, 'utf8').toString('latin1'); // 헤더는 바이트 그대로 오간다 (한글이 든 realm 도 받은 대로 돌려준다)
    if (!a) return null;
    const user = bytes(this.profile.username || ''), pass = bytes(this.password);
    if (a.scheme === 'basic') return 'Basic ' + Buffer.from(`${user}:${pass}`, 'latin1').toString('base64');
    const alg = String(a.algorithm || 'MD5').toUpperCase(), sess = alg.endsWith('-SESS');
    const H = (s) => crypto.createHash(HASH[alg.replace(/-SESS$/, '')]).update(s, 'latin1').digest('hex');
    const cnonce = crypto.randomBytes(12).toString('hex'), nc = (++a.count).toString(16).padStart(8, '0');
    let ha1 = H(`${user}:${a.realm || ''}:${pass}`);
    if (sess) ha1 = H(`${ha1}:${a.nonce}:${cnonce}`);
    const ha2 = H(`${method}:${uri}`);
    const response = H(a.useQop ? [ha1, a.nonce, nc, cnonce, 'auth', ha2].join(':') : [ha1, a.nonce, ha2].join(':'));
    const q = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;
    const parts = [`username=${q(user)}`, `realm=${q(a.realm || '')}`, `nonce=${q(a.nonce)}`, `uri=${q(uri)}`, `response="${response}"`];
    if (a.algorithm) parts.push(`algorithm=${a.algorithm}`);
    if (a.opaque !== undefined) parts.push(`opaque=${q(a.opaque)}`);
    if (a.useQop || sess) parts.push(`cnonce="${cnonce}"`);
    if (a.useQop) parts.push('qop=auth', `nc=${nc}`);
    return 'Digest ' + parts.join(', ');
  }

  /** 서버가 받아 주는 방식 중 비밀번호를 그대로 보내지 않는 Digest 를 먼저 고른다 */
  pickAuth(res) {
    const all = challenges(res.headersDistinct['www-authenticate'] || []);
    for (const c of all) {
      const qop = c.qop === undefined ? null : c.qop.split(',').map((s) => s.trim().toLowerCase());
      if (c.scheme !== 'digest' || !c.nonce || !HASH[String(c.algorithm || 'MD5').toUpperCase().replace(/-SESS$/, '')] || (qop && !qop.includes('auth'))) continue;
      return { ...c, useQop: !!qop, count: 0 };
    }
    const basic = all.find((c) => c.scheme === 'basic');
    if (basic) return basic;
    const names = [...new Set(all.map((c) => c.scheme))].slice(0, 4).join(', ');
    throw new Error(`이 서버의 로그인 방식${names ? `(${names})` : ''}은 지원하지 않습니다. Basic 이나 Digest 방식이어야 합니다.`);
  }

  /**
   * 본문을 다시 보낼 수 없거나 큰 올리기 전에: 이 요청만 쓸 새 로그인 표를 받는다 (쓰던 표는 언제 만료될지 모른다).
   * 읽기는 누구나 되고 쓰기만 로그인하는 서버면, 이미 있는 폴더를 만들어 보는 것으로 로그인 방식을 알아낸다
   */
  async ticket(dir, signal) {
    if (!this.auth && this.profile.username) {
      // 여러 전송이 함께 와도 한 번만 알아보고, 나머지는 그 답을 기다린다
      if (!this.probing) this.probing = this.req('MKCOL', this.url(this.toRaw(dir), true), { signal, allow: [403, 405, 409] }).then((r) => { r.res.resume(); })
        .catch((e) => { this.probing = signal && signal.aborted ? null : Promise.resolve(); throw e; }); // 못 알아냈으면 다음에는 그냥 보내 본다
      await this.probing;
    }
    if (!this.auth || this.auth.scheme !== 'digest') return null;
    const r = await this.http.send({ method: 'PROPFIND', path: this.url(this.toRaw(dir), true), headers: { depth: '0', 'content-type': 'application/xml; charset=utf-8' }, body: PROPS, signal, retry: true });
    r.res.resume();
    return r.status === 401 ? this.pickAuth(r.res) : null;
  }

  loginFailed() {
    return Object.assign(new Error('로그인 실패: 서버가 사용자 이름이나 비밀번호를 받아 주지 않았습니다. (401)'), { auth: true, status: 401 });
  }

  /* ---------------- 요청 ---------------- */
  /** o: { headers, body, signal, timeout, onSent, allow: 오류로 보지 않을 상태, once: 본문을 두 번 만들 수 없음, what: 오류에 적을 경로 } */
  async req(method, path, o = {}) {
    const safe = ['GET', 'HEAD', 'PROPFIND', 'OPTIONS'].includes(method);
    for (let tries = 0, hops = 0; ;) {
      const used = tries ? this.auth : o.auth || this.auth, a = this.authHeader(method, path, used);
      const r = await this.http.send({
        method, path, headers: { ...o.headers, ...(a && { authorization: a }) }, body: o.body, signal: o.signal, timeout: o.timeout, onSent: o.onSent,
        retry: safe || (method === 'PUT' && !o.once), fresh: !safe && (method !== 'PUT' || o.once),
      });
      if (r.status === 401) {
        const next = this.pickAuth(r.res);
        r.res.resume();
        // 로그인된 적이 있으면 Digest 표(nonce)가 오래된 것일 수 있다: 새 표로 다시. 처음부터 거절이면 틀린 것
        const again = !used || (next.scheme === 'digest' && (this.authOk || /^true$/i.test(next.stale || '')));
        if (!again || tries++ >= 2 || (!this.profile.username && !this.password)) throw this.loginFailed();
        this.auth = next;
        if (o.onRetry) o.onRetry();
        if (o.once) throw new Error('서버가 로그인을 다시 요구해 전송을 멈췄습니다. 다시 시도하세요.');
        continue;
      }
      if (used) this.authOk = true;
      if ([301, 302, 307, 308].includes(r.status) && !(o.allow || []).includes(r.status)) {
        r.res.resume();
        let to = null;
        try { to = new URL(r.headers.location, this.http.origin() + path); } catch (_) {}
        // 폴더 주소 끝에 / 를 붙이라는 것이면 앞단 서버가 http·이름을 잘못 적었어도 같은 곳에 그대로 다시 묻는다
        if (safe && to && !path.endsWith('/') && to.pathname === path + '/') { path += '/'; continue; }
        if (safe && to && to.origin === new URL(this.http.origin()).origin && ++hops <= 3) { path = to.pathname; continue; }
        throw new Error(`서버가 다른 주소로 돌려보냈습니다${to ? `: ${to.origin}${to.pathname}` : ''}. 비밀번호를 보내지 않으려고 따라가지 않았습니다. 맞는 주소라면 서버 편집에서 주소를 바꾸세요. (${r.status})`);
      }
      if ((r.status < 300 && r.status !== 207) || (r.status === 207 && method === 'PROPFIND') || (o.allow || []).includes(r.status)) return r;
      if (r.status === 207) await this.partial(r, o.what); else r.res.destroy();
      if (r.status < 300) return r;
      throw this.error(r.status, o.what || decodeSeg(path));
    }
  }

  error(status, what) {
    const say = {
      403: '권한이 없습니다', 404: '파일이나 폴더가 없습니다', 405: '서버가 이 작업을 허용하지 않습니다', 409: '상위 폴더가 없습니다',
      411: '서버가 크기를 모르는 파일은 받지 않습니다', 413: '서버가 받을 수 있는 크기보다 큰 파일입니다', 423: '다른 사람이 쓰는 중이라 잠긴 파일입니다',
      502: '서버가 이 주소로 옮기는 것을 거절했습니다', 507: '저장 공간(할당량)이 부족합니다',
    }[status] || '서버가 요청을 거절했습니다';
    const e = new Error(`${say}: ${what} (HTTP ${status})`);
    e.status = status;
    if (status === 404) e.code = 'ENOENT';
    return e;
  }

  /** 지우기·옮기기가 일부만 됐을 때 서버는 207 로 실패한 것만 알려 준다 */
  async partial(r, what) {
    const x = this.parse(await readBody(r.res), r);
    const bad = kids(x, 'response').map((n) => ({ href: text(n, 'href'), status: +((/\s(\d{3})\b/.exec(text(n, 'status')) || [])[1] || 0) })).filter((b) => b.status >= 400);
    if (!bad.length) return;
    const e = this.error(bad[0].status, bad.slice(0, 3).map((b) => segsOf(b.href.replace(/^https?:\/\/[^/]+/i, '')).pop() || what).join(', '));
    e.message = `일부만 처리됐습니다 (${bad.length}개 실패). 새로고침해서 남은 것을 확인하세요. ${e.message}`;
    throw e;
  }

  parse(buf, r) {
    const m = /charset="?([\w-]+)/i.exec(r.headers['content-type'] || '') || /^[^>]*encoding=["']([\w-]+)/.exec(buf.subarray(0, 100).toString('latin1'));
    const iconv = require('iconv-lite');
    const x = parseXml(iconv.decode(buf, m && iconv.encodingExists(m[1]) ? m[1] : 'utf8'));
    if (x.name !== 'multistatus' || x.ns !== 'DAV:') throw new Error('WebDAV 서버가 아닌 곳에서 답했습니다. 주소에 폴더(예: /webdav, /remote.php/dav/files/사용자)까지 적었는지 확인하세요.');
    const dav = (n) => { n.kids = n.kids.filter((k) => k.ns === 'DAV:'); n.kids.forEach(dav); }; // 서버가 덧붙인 다른 이름 공간의 같은 이름은 보지 않는다
    dav(x);
    return x;
  }

  /** PROPFIND → [{ segs: 풀어 읽은 경로, rawName, isDir, size, mtime, etag }], 없으면 null */
  async props(raw, depth, isDir, signal) {
    const path = this.url(raw, isDir);
    const r = await this.req('PROPFIND', path, { headers: { depth: String(depth), 'content-type': 'application/xml; charset=utf-8' }, body: PROPS, signal, allow: [404], what: segsOf(raw).join('/') || '/' });
    if (r.status === 404) { r.res.resume(); return null; }
    if (r.status !== 207) { r.res.destroy(); throw new Error(`WebDAV 서버가 아닌 곳에서 답했습니다. 주소를 확인하세요. (HTTP ${r.status})`); }
    const out = [];
    for (const n of kids(this.parse(await readBody(r.res), r), 'response')) {
      if (/\s404\b/.test(text(n, 'status'))) continue;
      // 주소가 통째로 오기도 하고(앞단 서버의 이름이 다르기도 함) 경로만 오기도 한다 → 경로만 본다
      const href = text(n, 'href').trim().replace(/^[a-z][\w+.-]*:\/\/[^/]*/i, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
        .replace(/[^\x21-\x7e]+|%(?![0-9a-f]{2})/gi, encodeURIComponent).replace(/%[0-9a-f]{2}/gi, (h) => h.toUpperCase()); // 인코딩을 빼먹은 서버도 있다
      const ok = kids(n, 'propstat').find((p) => !kid(p, 'status') || /\s2\d\d\b/.test(text(p, 'status')));
      const prop = kid(ok, 'prop'), len = text(prop, 'getcontentlength').trim();
      const get = kids(kid(prop, 'resourcetype'), 'collection').length > 0;
      out.push({
        segs: segsOf(href), rawName: href.slice(href.lastIndexOf('/') + 1), isDir: get,
        size: /^\d+$/.test(len) ? +len : null, mtime: Date.parse(text(prop, 'getlastmodified')) || 0, etag: text(prop, 'getetag').trim(),
      });
    }
    return out;
  }

  /** 하나만. 없으면 null */
  async one(p, signal) {
    const raw = this.toRaw(p), l = await this.props(raw, 0, false, signal);
    return l && l.length ? l[0] : null;
  }

  /* ---------------- 접속 · 목록 ---------------- */
  async open() {
    await this.login(async () => {
      this.auth = null; this.authOk = false;
      const l = await this.props('', 0, true);
      if (!l) throw new Error('주소에 적은 폴더가 없습니다. 주소를 확인하세요. (HTTP 404)');
    });
    this.home = '/';
    return '/';
  }

  async _list(dir, signal) {
    const raw = this.toRaw(dir);
    const all = await this.props(raw, 1, true, signal);
    if (!all) throw notFound(dir);
    // 자기 자신도 함께 온다. 앞단 서버가 경로를 바꿔 주면 주소가 달라 보이므로, 그때는 나머지의 상위 폴더인 것을 자신으로 본다
    const same = (a, b) => a.length === b.length && a.every((s, i) => s === b[i]);
    const me = segsOf(this.url(raw));
    let self = all.find((x) => same(x.segs, me));
    if (!self) self = all.find((x) => x.isDir && all.every((y) => y === x || same(y.segs.slice(0, -1), x.segs)));
    if (self && !self.isDir) throw new Error(`폴더가 아닙니다: ${dir}`);
    const items = all.filter((x) => x !== self && x.segs.length);
    // 크기를 빼고 알려 주는 서버: 파일마다 따로 묻는다
    await eachLimit(items.filter((x) => !x.isDir && x.size == null), 6, async (x) => { x.size = await this.sizeOf(`${raw}/${x.rawName}`, signal); });
    return items.map((x) => this.entry(dir, raw, x.segs[x.segs.length - 1], x.rawName, { isDir: x.isDir, size: x.size || 0, mtime: x.mtime, ...(x.size == null && !x.isDir && { sizeUnknown: true }) }));
  }

  async sizeOf(raw, signal) {
    try {
      const r = await this.req('HEAD', this.url(raw), { signal });
      r.res.resume();
      return r.headers['content-length'] != null ? +r.headers['content-length'] : null;
    } catch (e) { if (signal && signal.aborted) throw e; return null; }
  }

  async statFile(p) {
    const { signal } = this.stop, x = await this.one(p, signal);
    if (!x) return null;
    if (x.size == null && !x.isDir) x.size = await this.sizeOf(this.toRaw(p), signal);
    return { size: x.size || 0, mtime: x.mtime, etag: x.etag.replace(/^W\//, '') };
  }

  _fetch(p, headers, signal) { return this.req('GET', this.url(this.toRaw(p)), { headers, signal, allow: [416], what: p }); }

  /* ---------------- 만들기 · 올리기 ---------------- */
  async mkdir(p) {
    const r = await this.req('MKCOL', this.url(this.toRaw(p), true), { allow: [405], what: p });
    r.res.resume();
    if (r.status !== 405) return;
    const x = await this.one(p);
    throw x ? nameTaken(x.isDir) : this.error(405, p);
  }
  async xmkdir(p) {
    const { signal } = this.stop;
    if (normRemote(p) === '/') return;
    const x = await this.one(p, signal);
    if (x && x.isDir) return false;
    if (x) throw nameTaken(false);
    (await this.req('MKCOL', this.url(this.toRaw(p), true), { signal, what: p })).res.resume();
    return true; // 새로 만듦
  }

  async createFile(p) {
    const x = await this.one(p);
    if (x) throw nameTaken(x.isDir);
    const r = await this.req('PUT', this.url(this.toRaw(p)), { headers: { 'if-none-match': '*', 'content-type': contentType(p) }, body: Buffer.alloc(0), allow: [412], what: p });
    r.res.resume();
    if (r.status === 412) throw nameTaken(false);
  }

  /** offset 은 받지 않은 것으로 본다: 내 PC 파일이 있으니 늘 처음부터 온전히 올린다 */
  async upload(local, remote, onProgress, mtime) {
    const { signal } = this.stop, { size } = await fs.promises.stat(local);
    const auth = size > 1024 * 1024 ? await this.ticket(posix.dirname(normRemote(remote)), signal) : null;
    let n = 0;
    await this.put(remote, {
      body: { open: () => { n = 0; return fs.createReadStream(local, { highWaterMark: 256 * 1024 }); }, size },
      onSent: (k) => { n += k; if (onProgress) onProgress(n); }, signal, mtime, auth,
    });
  }

  async writeFrom(readable, remote, mtime, offset = 0, size) {
    if (offset > 0) this.noResume(readable);
    const { signal } = this.stop;
    readable.on('error', () => {}); // 보내기 전에 실패해도 프로세스가 죽지 않게 (보낼 때 다시 받는다)
    try {
      const auth = await this.ticket(posix.dirname(normRemote(remote)), signal);
      if (readable.errored) throw readable.errored;
      await this.put(remote, { body: { open: () => readable, size: size || null }, once: true, signal, mtime, auth });
    } catch (e) { readable.destroy(); throw signal.aborted ? cancelled() : e; }
  }

  async put(remote, { mtime, ...o }) {
    const headers = { 'content-type': contentType(remote) };
    if (mtime) headers['x-oc-mtime'] = String(Math.floor(mtime / 1000)); // Nextcloud·ownCloud 는 원래 수정 시간을 남겨 준다
    (await this.req('PUT', this.url(this.toRaw(remote)), { ...o, headers, timeout: 3 * 60 * 1000, what: remote })).res.resume();
  }

  /* ---------------- 지우기 · 이름 바꾸기 ---------------- */
  notRoot(p) { if (normRemote(p) === '/') throw new Error('맨 위 폴더는 지우거나 이름을 바꿀 수 없습니다.'); }

  async remove(p, isDir, onItem) {
    this.notRoot(p);
    (await this.req('DELETE', this.url(this.toRaw(p), isDir), { timeout: LONG, what: p })).res.resume();
    if (onItem) onItem(p);
  }

  rename(from, to, over) {
    this.notRoot(from); this.notRoot(to);
    return this.safeRename(from, to, over, {
      find: async (p, sameFold) => (sameFold ? (await this._list(posix.dirname(p))).find((x) => x.path === p) : this.one(p)),
      move: async (a, b) => {
        const x = await this.one(a);
        if (!x) throw notFound(a);
        // Overwrite: F — 확인한 뒤에 다른 사람이 만든 같은 이름의 파일도 덮지 않는다
        const r = await this.req('MOVE', this.url(this.toRaw(a), x.isDir), { headers: { destination: this.http.origin() + this.url(this.toRaw(b), x.isDir), overwrite: 'F' }, timeout: LONG, allow: [412], what: a });
        r.res.resume();
        if (r.status === 412) throw nameTaken(false);
      },
      unlink: (p) => this.remove(p, false),
    });
  }
}

module.exports = { WebDavFS, challenges };
