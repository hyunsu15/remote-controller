'use strict';
/**
 * 클라우드 저장소(S3 · WebDAV)가 함께 쓰는 부분: 한 서버에만 보내는 HTTP 클라이언트와 파일 어댑터의 공통 몸통.
 *  - 다른 주소로 돌려보내도(redirect) 저절로 따라가지 않는다. 따라갈지는 어댑터가 정한다 (비밀번호가 다른 곳으로 새지 않게)
 *  - 인증서 검증을 끄는 것은 이 연결에만 적용된다
 *  - 오류 문구에는 상태 코드와 이유만 넣고, 보낸 헤더(서명·비밀번호)는 넣지 않는다
 */
const fs = require('fs');
const net = require('net');
const http = require('http');
const https = require('https');
const posix = require('path').posix;
const { setMaxListeners } = require('events');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { BaseFS, normRemote } = require('./remotefs');

const CONNECT_MS = 15000;
const IDLE_MS = 60000;
const MAX_XML = 128 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cancelled = () => new Error('cancelled');
const RETRY_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED']) /* 마지막 것: Windows 에서 쓰는 중에 끊겼을 때 */;
const RETRY_STATUS = new Set([500, 502, 503, 504]);

function netError(e) {
  const m = String((e && e.message) || (e && e.code) || e), code = (e && e.code) || '';
  const say = (t) => { const x = new Error(`${t}: ${m.includes(code) ? m : code + ' ' + m}`); x.code = code; return x; };
  if (m === 'cancelled') return e;
  if (/CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS/.test(code)) { const x = new Error(`TLS 인증서 검증 실패. 서버 편집 → 고급 설정의 "서버 인증서 검증 안 함" 옵션을 확인하세요. (${code})`); x.code = code; return x; }
  if (code === 'EPROTO' || /wrong version number/i.test(m)) return new Error('이 포트는 https 로 답하지 않습니다. 주소가 http:// 인지, 포트가 맞는지 확인하세요. (EPROTO)');
  if (/^HPE_/.test(code)) return new Error(`웹(HTTP) 방식으로 답하지 않는 서버입니다. 주소와 포트를 확인하세요. (${code})`);
  if (code === 'ECONNREFUSED') return say('연결 거부됨 (주소/포트 확인)');
  if (code === 'ETIMEDOUT') return say('연결 시간 초과');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return say('서버 주소를 찾을 수 없습니다');
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return say('서버에 닿지 않습니다');
  if (RETRY_CODES.has(code) || code === 'ERR_STREAM_PREMATURE_CLOSE') return say('주고받는 중에 연결이 끊겼습니다');
  return e instanceof Error ? e : new Error(m);
}

class HttpClient {
  /** opts: { secure, host, port, insecure } */
  constructor(opts) {
    Object.assign(this, opts);
    this.mod = this.secure ? https : http;
    this.port = +this.port || (this.secure ? 443 : 80);
    this.tls = this.secure ? { rejectUnauthorized: !this.insecure } : {};
    this.agent = new this.mod.Agent({ keepAlive: true, maxSockets: 12, ...this.tls });
  }

  /** Host 헤더 값. 서명에도 들어가므로 직접 만든다 */
  hostHeader(host = this.host) {
    return (net.isIPv6(host) ? `[${host}]` : host) + (this.port === (this.secure ? 443 : 80) ? '' : ':' + this.port);
  }
  origin() { return (this.secure ? 'https://' : 'http://') + this.hostHeader(); }

  /**
   * 한 번 보내고 응답 머리까지 기다린다 → { status, headers, res }. res 는 부른 쪽이 끝까지 읽거나 없앤다.
   * o: { method, path, host?, headers, body: Buffer | { open: () → Readable, size: 수 | null }, signal, timeout, onSent(바이트), fresh }
   * fresh: 새 연결로 보낸다. 두 번 보내면 안 되는 요청이 "이미 끊긴 재사용 연결" 때문에 실패하지 않게
   */
  request(o) {
    return new Promise((resolve, reject) => {
      const { signal, body } = o;
      if (signal && signal.aborted) return reject(cancelled());
      const headers = { host: this.hostHeader(o.host), ...o.headers };
      if (Buffer.isBuffer(body)) headers['content-length'] = body.length;
      else if (body) { if (body.size != null) headers['content-length'] = body.size; else headers['transfer-encoding'] = 'chunked'; }
      const req = this.mod.request({ host: o.host || this.host, port: this.port, method: o.method, path: o.path, headers, agent: o.fresh ? false : this.agent, ...this.tls });
      let res = null, src = null, timer = null;
      const stop = (e) => { if (src) src.destroy(e); if (res) res.destroy(e); req.destroy(e); };
      const onAbort = () => stop(cancelled());
      const off = () => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      req.on('socket', (s) => {
        if (!s.connecting) return;
        timer = setTimeout(() => stop(Object.assign(new Error(`ETIMEDOUT ${o.host || this.host}:${this.port}`), { code: 'ETIMEDOUT' })), CONNECT_MS);
        s.once(this.secure ? 'secureConnect' : 'connect', () => clearTimeout(timer));
      });
      const idle = o.timeout || IDLE_MS;
      req.setTimeout(idle);
      req.on('timeout', () => {
        // 받는 쪽이 느려 잠시 멈춘 것(서버 간 전송)은 응답이 없는 것이 아니다
        if (res && (res.isPaused() || res.readableLength > 0)) { if (req.socket) req.socket.setTimeout(idle); return; }
        stop(Object.assign(new Error(`ETIMEDOUT ${Math.round(idle / 1000)}초 동안 응답이 없습니다`), { code: 'ETIMEDOUT' }));
      });
      req.on('error', (e) => { off(); if (src) src.destroy(); reject(signal && signal.aborted ? cancelled() : e); });
      req.on('response', (r) => {
        res = r;
        clearTimeout(timer);
        res.on('error', () => {}); // 읽기 전에 끊겨도 프로세스가 죽지 않게 (읽는 쪽은 따로 오류를 받는다)
        res.on('close', off);
        if (src && !src.readableEnded) { src.destroy(); res.on('end', () => req.destroy()); } // 다 보내기 전에 거절함
        resolve({ status: r.statusCode, headers: r.headers, res: r });
      });

      const sent = (n) => { if (o.onSent) o.onSent(n); };
      if (Buffer.isBuffer(body)) {
        const pump = (i) => {
          while (i < body.length) {
            const c = body.subarray(i, i + 65536);
            i += c.length;
            const ok = req.write(c);
            sent(c.length);
            if (!ok) { const at = i; req.once('drain', () => pump(at)); return; }
          }
          req.end();
        };
        pump(0);
      } else if (body) {
        src = body.open();
        let n = 0;
        src.on('data', (c) => {
          // 알려 준 크기만 보낸다: 보내는 동안 늘어난 파일(로그 등)은 처음 크기까지만
          if (body.size != null && n + c.length > body.size) c = c.subarray(0, body.size - n);
          n += c.length;
          if (!c.length) return;
          sent(c.length);
          if (!req.write(c)) { src.pause(); req.once('drain', () => src.resume()); }
        });
        src.on('error', (e) => stop(e));
        src.on('close', () => { if (!src.readableEnded && !res) stop(Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' })); });
        src.on('end', () => {
          if (body.size != null && n < body.size) stop(new Error('보내는 파일을 끝까지 읽지 못했습니다. 전송하는 동안 파일이 바뀌었을 수 있습니다.'));
          else req.end();
        });
      } else req.end();
    });
  }

  /** 잠깐의 오류(끊김, 5xx)면 몇 번 더. retry 는 두 번 보내도 결과가 같은 요청에만 켠다 */
  async send(o) {
    for (let i = 0; ; i++) {
      const last = !o.retry || i >= 3;
      try {
        const r = await this.request(o);
        if (last || !RETRY_STATUS.has(r.status)) return r;
        r.res.resume();
      } catch (e) {
        if (last || !RETRY_CODES.has(e.code) || (o.signal && o.signal.aborted)) throw netError(e);
      }
      if (o.onRetry) o.onRetry();
      await sleep(200 * 3 ** i);
    }
  }

  /** 새 연결은 남기지 않되, 하고 있던 정리(올리다 만 조각 지우기 등)는 끝나게 둔다 */
  close() {
    this.agent.keepAlive = false;
    for (const list of Object.values(this.agent.freeSockets)) for (const s of [...list]) s.destroy();
  }
}

/** 응답 본문을 max 바이트까지. 넘치면 cut 이면 거기서 끊고, 아니면 오류 */
async function readBody(res, max = MAX_XML, cut = false) {
  const out = [];
  let n = 0;
  try {
    for await (const c of res) {
      out.push(c);
      n += c.length;
      if (n > max && !cut) throw new Error('서버 응답이 너무 큽니다.');
      if (n >= max && cut) break;
    }
  } catch (e) { throw netError(e); }
  return Buffer.concat(out).subarray(0, max);
}

/** 앞의 n 바이트를 버린다 (이어받을 자리를 모르고 처음부터 보내는 서버) */
function dropBytes(res, n) {
  if (!n) return res;
  const t = new Transform({ transform(c, _e, cb) { const k = Math.min(n, c.length); n -= k; cb(null, k ? c.subarray(k) : c); } });
  pipeline(res, t).catch(() => {}); // 끊기면 t 도 오류로 끝난다
  return t;
}

/** 화면에서 경로로 쓸 수 없는 이름을 보이는 이름으로. 진짜 이름은 rawCache 에 따로 기억한다 */
const shownName = (n) => (n === '' ? '(이름 없음)' : n === '.' || n === '..' ? `(${n})` : n.replace(/\//g, '／').replace(/\\/g, '＼'));

/** 전송을 한꺼번에 멈추는 손잡이. 여러 요청이 함께 듣는다 */
function newStop() { const c = new AbortController(); setMaxListeners(0, c.signal); return c; }

const NOT_FOUND = '파일이나 폴더가 없습니다';
const notFound = (p) => Object.assign(new Error(`${NOT_FOUND}: ${p}`), { code: 'ENOENT' });

/**
 * 하위 클래스가 만드는 것: encSeg(이름) → raw 이름, _list(dir, signal), _fetch(p, headers, signal) → 200/206/416 응답
 * raw 경로는 맨 위가 '' 이고 '/a/b' 모양
 */
class CloudFS extends BaseFS {
  constructor(profile, ctx) {
    super({ ...profile, encoding: 'utf8' }); // 이름은 늘 UTF-8
    this.profile = profile;
    this.ctx = ctx || {};
    this.canChmod = false;
    this.parallel = 4; // 작은 파일을 한 번에 몇 개까지 (transfer.js)
    this.noAppend = true; // 올리던 파일을 이어 쓸 수 없다 (transfer.js 가 처음부터 다시 올린다)
    this.sizeOnly = true; // 수정 시간이 올린 시각이 되므로 폴더 비교는 크기로만 (sync.js)
    this.stop = newStop();
    this.http = new HttpClient({ secure: profile.secure !== false, host: profile.host, port: profile.port, insecure: !!profile.ftpsInsecure });
  }

  setEncoding() {}
  encInfo() { return { encoding: 'utf8', detected: 'utf8' }; }

  toRaw(p) {
    const rest = [];
    let cur = normRemote(p);
    while (cur !== '/' && !this.rawCache.has(cur)) { rest.unshift(posix.basename(cur)); cur = posix.dirname(cur); }
    return [cur === '/' ? '' : this.rawCache.get(cur), ...rest.map((n) => this.encSeg(n))].join('/');
  }

  /** 목록 항목 하나. rawName 이 화면 이름과 다르게 적히는 것만 기억해 둔다 */
  entry(dir, rawDir, name, rawName, more) {
    const shown = shownName(name), p = posix.join(dir, shown);
    if (this.encSeg(shown) !== rawName) this.remember(p, `${rawDir}/${rawName}`);
    return { name: shown, path: p, isLink: false, size: 0, mtime: 0, perm: '', mode: null, owner: '', group: '', badName: false, nameEnc: null, ...more };
  }

  /** 비밀번호 후보를 차례로. check() 는 로그인이 틀렸으면 e.auth = true 인 오류를 던진다 */
  async login(check) {
    const p = this.profile;
    const list = Array.isArray(p.candidates) && p.candidates.length ? p.candidates : [{ key: null, password: p.password || '' }];
    let last;
    for (const cand of list) {
      this.password = cand.password || '';
      try { await check(); } catch (e) { if (!e.auth) throw e; last = e; continue; }
      this.authCandidate = cand;
      if (cand.key && this.ctx.onAuth) { try { this.ctx.onAuth(p, cand); } catch (_) {} }
      return;
    }
    if (list.length > 1) throw new Error(`로그인 실패: 비밀번호 후보 ${list.length}개를 모두 시도했지만 맞는 것이 없습니다.`);
    throw last;
  }

  list(dir) { return this._list(normRemote(dir)); }
  xlist(dir) { return this._list(normRemote(dir), this.stop.signal); }

  async grep() { throw new Error(`${this.label}에서는 명령을 실행할 수 없어 내용으로 찾을 수 없습니다.`); }
  async chmod() { throw new Error(`${this.label}에는 파일 권한(chmod)이 없습니다.`); }

  /* ---- 읽기 ---- */
  /** start 부터 (len 이 있으면 그만큼만) → { res, size: 전체 크기 | null, drop }. 파일이 거기까지 없으면 res 가 null */
  async _range(p, start, len, signal) {
    const headers = start > 0 || len != null ? { range: `bytes=${start}-${len != null ? start + len - 1 : ''}` } : {};
    const { status, headers: h, res } = await this._fetch(p, headers, signal);
    const m = /^bytes (?:(\d+)-\d+|\*)\/(\d+|\*)$/.exec(h['content-range'] || '');
    if (status === 416) { res.resume(); return { res: null, size: m && m[2] !== '*' ? +m[2] : null, drop: 0 }; }
    if (status === 206) {
      if (!m || +m[1] !== start) { res.destroy(); throw new Error('서버가 요청한 자리와 다른 부분을 보냈습니다.'); }
      return { res, size: m[2] === '*' ? null : +m[2], drop: 0 };
    }
    return { res, size: h['content-length'] != null ? +h['content-length'] : null, drop: start }; // 범위를 모르는 서버: 처음부터 온다
  }

  /** 미리보기용: 앞부분 max 바이트만 */
  async readHead(p, max) {
    const { res, size } = await this._range(p, 0, max);
    if (!res) return { buf: Buffer.alloc(0), size: size || 0 };
    const buf = await readBody(res, max, true);
    return { buf, size: size != null ? size : buf.length < max ? buf.length : null };
  }

  async readRange(p, start, len) {
    if (len <= 0) return Buffer.alloc(0);
    const { res, drop } = await this._range(p, start, len, this.stop.signal);
    return res ? readBody(dropBytes(res, drop), len, true) : Buffer.alloc(0);
  }

  /** offset > 0 이면 이어받기 (로컬 파일의 offset 위치부터 이어 씀) */
  async download(remote, local, onProgress, mtime, offset = 0) {
    const { signal } = this.stop;
    const { res, drop } = await this._range(remote, offset, null, signal);
    if (!res && offset) throw new Error('서버 파일이 받던 것보다 짧아졌습니다. 처음부터 다시 받으세요.');
    let n = offset;
    const count = new Transform({ transform(c, _e, cb) { n += c.length; if (onProgress) onProgress(n); cb(null, c); } });
    const out = fs.createWriteStream(local, offset > 0 ? { flags: 'r+', start: offset } : {});
    try {
      if (res) await pipeline(dropBytes(res, drop), count, out);
      else await new Promise((resolve, reject) => { out.on('error', reject); out.end(resolve); });
    } catch (e) { throw signal.aborted ? cancelled() : netError(e); }
    if (mtime) { try { fs.utimesSync(local, new Date(), new Date(mtime)); } catch (_) {} }
  }

  /** 서버 간 전송: offset 부터 읽는 스트림 */
  async readStream(remote, offset = 0) {
    const { res, drop } = await this._range(remote, offset, null, this.stop.signal);
    if (!res) throw new Error('보내는 쪽 파일이 짧아졌습니다. 처음부터 다시 보내세요.');
    return dropBytes(res, drop);
  }

  /** 이어 올리기는 만들 수 없으므로 거절한다 (뒷부분만 든 파일이 생기지 않게) */
  noResume(readable) {
    const e = new Error(`${this.label}에서는 올리던 파일을 이어서 쓸 수 없습니다. 처음부터 다시 보내세요.`);
    if (readable) { readable.on('error', () => {}); readable.destroy(); }
    throw e;
  }

  abortTransfers() {
    this.stop.abort();
    this.stop = newStop();
  }

  close() {
    this.closed = true;
    this.abortTransfers();
    this.http.close();
  }
}

/** 같은 일을 여러 개 동시에. 하나라도 실패하면 새로 시작하지 않고, 하던 것이 끝난 뒤 첫 오류를 던진다 */
async function eachLimit(items, limit, fn) {
  let i = 0, err = null;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!err && i < items.length) { const at = i++; try { await fn(items[at], at); } catch (e) { err = err || e; } }
  }));
  if (err) throw err;
}

// 올릴 때 알려 주는 파일 종류. 알려 주지 않으면 저장소에 올린 웹 페이지·그림이 브라우저에서 열리지 않고 내려받아진다
const TYPES = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', xml: 'application/xml',
  txt: 'text/plain', log: 'text/plain', csv: 'text/csv', md: 'text/markdown', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', pdf: 'application/pdf', zip: 'application/zip', mp4: 'video/mp4', mp3: 'audio/mpeg',
  woff: 'font/woff', woff2: 'font/woff2', wasm: 'application/wasm',
};
const contentType = (p) => TYPES[posix.extname(p).slice(1).toLowerCase()] || 'application/octet-stream';

module.exports = { newStop, HttpClient, CloudFS, readBody, eachLimit, contentType, notFound, netError, cancelled };
