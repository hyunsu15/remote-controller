'use strict';
/**
 * S3 호환 저장소 (AWS · MinIO · R2 · 네이버/KT 클라우드 등).
 *  - 폴더는 없고 "a/b.txt" 같은 이름(키)만 있다. 폴더는 이름을 / 로 나눠 보여 주고, 빈 폴더는 "a/" 라는 0바이트 파일로 표시한다
 *  - 버킷을 정했으면 '/' 가 그 버킷, 비웠으면 맨 위에 버킷들이 폴더로 보인다. 버킷 자체는 만들거나 지우거나 바꾸지 않는다
 *  - 큰 파일은 조각으로 나눠 올린다. 마지막에 합치기 전에는 파일이 생기지 않으므로, 끊기거나 취소해도 반쪽 파일이 남지 않는다
 *  - 이름 바꾸기가 없어 복사한 뒤 원본을 지운다
 */
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const { normRemote, SKIP_DIRS } = require('./remotefs');
const { CloudFS, readBody, eachLimit, contentType, notFound, netError, cancelled, newStop } = require('./cloudhttp');
const { authorization, encodePath, queryString, amzDate, sha256 } = require('./sigv4');
const { nameTaken } = require('./localfs');
const { parseXml, kids, kid, text, escape } = require('./xml');

const MB = 1024 * 1024;
const PART = 8 * MB; // 이보다 크면 조각으로 (S3 의 조각 최소 크기는 5MB, 개수는 10000개까지)
const COPY_MAX = 5 * 1024 * MB; // 한 번에 복사할 수 있는 크기
const PARALLEL = 3;
const LONG = 10 * 60 * 1000; // 서버가 합치거나 복사하는 동안 기다리는 시간

/** 오류 코드 → 우리말 (해결 방법은 errors.js) */
const SAY = {
  InvalidAccessKeyId: '로그인 실패: 등록되지 않은 액세스 키입니다',
  SignatureDoesNotMatch: '로그인 실패: 비밀 키가 맞지 않습니다',
  AuthorizationHeaderMalformed: '지역(region)이 맞지 않습니다',
  AccessDenied: '이 키로는 권한이 없습니다',
  AllAccessDisabled: '이 키로는 권한이 없습니다',
  NoSuchBucket: '버킷이 없습니다',
  InvalidBucketName: '버킷 이름이 올바르지 않습니다',
  NoSuchKey: '파일이나 폴더가 없습니다',
  RequestTimeTooSkewed: '이 PC 의 시계가 저장소와 15분 넘게 다릅니다',
  EntityTooLarge: '저장소가 받을 수 있는 크기보다 큰 파일입니다',
  InvalidObjectState: '보관용(Glacier)으로 옮긴 파일이라 바로 읽을 수 없습니다. 저장소 관리 화면에서 먼저 복원하세요',
  SlowDown: '저장소가 요청이 너무 많다며 거절했습니다. 잠시 뒤 다시 하세요',
  QuotaExceeded: '저장 공간(할당량)이 부족합니다',
  XMinioStorageFull: '저장 공간(디스크)이 부족합니다',
};
const AUTH = new Set(['InvalidAccessKeyId', 'SignatureDoesNotMatch']);

/** 스트림을 정확히 size 바이트씩 모아 내놓는다 (마지막만 작다) */
async function* blocks(src, size) {
  let buf = [], n = 0;
  for await (let c of src) {
    while (n + c.length >= size) {
      const k = size - n;
      yield Buffer.concat([...buf, c.subarray(0, k)], size);
      c = c.subarray(k); buf = []; n = 0;
    }
    if (c.length) { buf.push(c); n += c.length; }
  }
  if (n) yield Buffer.concat(buf, n);
}

class S3FS extends CloudFS {
  constructor(profile, ctx) {
    super(profile, ctx);
    this.kind = 's3';
    this.label = 'S3 저장소';
    this.region = String(profile.region || '').trim() || 'us-east-1';
    this.key = String(profile.username || '').trim();
    this.known = new Set(); // 이번에 본 폴더 (raw). 마지막 파일을 지워 저절로 사라져도 "빈 폴더"로 보여 준다
    this.cleanups = new Set();
    this.part = PART;
    this.copyMax = COPY_MAX;
  }

  encSeg(n) { return n; }

  /* ---------------- 요청 ---------------- */
  /** raw 경로 → 버킷과 키. 키가 '' 이면 버킷 자체 */
  loc(raw) {
    if (this.profile.bucket) return { bucket: this.profile.bucket, key: raw.slice(1) };
    const i = raw.indexOf('/', 1);
    return i < 0 ? { bucket: raw.slice(1), key: '' } : { bucket: raw.slice(1, i), key: raw.slice(i + 1) };
  }
  /** 파일·폴더를 바꾸는 일에 쓴다: 버킷 자체는 건드리지 않는다 */
  target(p) {
    const l = this.loc(this.toRaw(p));
    if (!l.key) throw new Error('버킷은 여기서 만들거나 지우거나 이름을 바꿀 수 없습니다. 저장소 관리 화면에서 하세요.');
    return l;
  }

  /** 주소에 버킷을 앞에 붙일지(bucket.host) 경로에 넣을지(host/bucket) */
  pathStyle(bucket) {
    const h = this.profile.host;
    return !!this.profile.pathStyle || net.isIP(h) > 0 || !h.includes('.') || (this.http.secure && bucket.includes('.')); // 점이 든 버킷은 앞에 붙이면 인증서가 맞지 않는다
  }

  /** o: { bucket, key, query: [[k, v]], headers, body: Buffer, signal, timeout, retry, onSent, onRetry, allow: 오류로 보지 않을 상태 } */
  async req(method, o = {}) {
    const inPath = !o.bucket || this.pathStyle(o.bucket);
    const host = inPath ? this.profile.host : `${o.bucket}.${this.profile.host}`;
    const path = encodePath((o.bucket && inPath ? '/' + o.bucket : '') + '/' + (o.key || ''));
    const query = queryString(o.query || []);
    const bodyHash = sha256(o.body || '');
    const headers = { host: this.http.hostHeader(host), 'x-amz-date': amzDate(), 'x-amz-content-sha256': bodyHash, ...o.headers };
    headers.authorization = authorization({ method, path, query, headers, bodyHash, region: this.region, service: 's3', key: this.key, secret: this.password.trim() });
    const body = o.body || (method === 'PUT' || method === 'POST' ? Buffer.alloc(0) : undefined);
    const r = await this.http.send({ method, host, path: query ? `${path}?${query}` : path, headers, body, signal: o.signal, timeout: o.timeout, onSent: o.onSent, onRetry: o.onRetry, retry: o.retry !== false });
    if (r.status < 300 || (o.allow || []).includes(r.status)) return r;
    throw this.error(r, await readBody(r.res, 64 * 1024, true).catch(() => Buffer.alloc(0)), o);
  }

  /** 응답 본문까지. 합치기·복사는 200 으로 시작해 놓고 본문에 오류를 적어 보내기도 한다 */
  async xml(method, o) {
    const r = await this.req(method, o);
    const buf = await readBody(r.res);
    if (!buf.length) return null;
    const x = parseXml(buf.toString('utf8'));
    if (x.name === 'Error') throw this.error(r, buf, o);
    return x;
  }

  error(r, buf, o) {
    let x = null;
    try { x = parseXml(buf.toString('utf8')); } catch (_) {}
    if (x && x.name !== 'Error') x = null;
    // HEAD 는 본문이 없어 상태 코드로 짐작한다
    const code = text(x, 'Code') || { 403: 'AccessDenied', 404: o.key ? 'NoSuchKey' : 'NoSuchBucket', 507: 'QuotaExceeded' }[r.status] || '';
    const region = r.headers['x-amz-bucket-region'] || text(x, 'Region');
    let msg;
    if (region && region !== this.region && ([301, 307].includes(r.status) || r.status === 400)) msg = `지역(region)이 맞지 않습니다. 이 버킷은 "${String(region).slice(0, 40)}" 지역에 있습니다`;
    else if (r.status >= 300 && r.status < 400) msg = '저장소가 다른 주소로 돌려보냈습니다. 키를 보내지 않으려고 따라가지 않았습니다. 서비스 주소와 지역이 맞는지 확인하세요';
    else if (SAY[code]) msg = SAY[code] + (code === 'NoSuchBucket' && o.bucket ? `: ${o.bucket}` : '');
    else msg = `저장소가 요청을 거절했습니다${text(x, 'Message') ? ': ' + text(x, 'Message').replace(/\s+/g, ' ').slice(0, 200) : ''}`;
    if (this.password && msg.includes(this.password)) msg = '저장소가 요청을 거절했습니다';
    const e = new Error(`${msg} (${[code.slice(0, 60), r.status].filter(Boolean).join(', ')})`);
    e.code = code; e.status = r.status; e.auth = AUTH.has(code);
    return e;
  }

  /* ---------------- 접속 ---------------- */
  async open() {
    this.home = '/';
    await this.login(async () => {
      if (!this.key || !this.password.trim()) throw Object.assign(new Error('로그인 실패: 액세스 키와 비밀 키가 필요합니다.'), { auth: true });
      if (!this.profile.bucket) {
        try { await this.buckets(); } catch (e) {
          if (e.code === 'AccessDenied') throw new Error(`이 키로는 버킷 목록을 볼 수 없습니다. (${e.code})`);
          throw e;
        }
        return;
      }
      try { await this.page({ bucket: this.profile.bucket, prefix: '', max: 1 }); } catch (e) {
        // 정해진 폴더만 볼 수 있는 키: 시작 폴더가 보이면 거기서 시작한다
        const dir = this.profile.remoteDir && normRemote(this.profile.remoteDir);
        if (e.code !== 'AccessDenied' || !dir || dir === '/') throw e;
        await this.page({ bucket: this.profile.bucket, prefix: this.toRaw(dir).slice(1) + '/', max: 1 });
        this.home = dir;
      }
    });
    return this.home;
  }

  /* ---------------- 목록 ---------------- */
  async buckets(signal) {
    const x = await this.xml('GET', { signal });
    return kids(kid(x, 'Buckets'), 'Bucket').map((b) => ({ name: text(b, 'Name'), mtime: Date.parse(text(b, 'CreationDate')) || 0 }));
  }

  /** 목록 한 쪽(1000개까지). delimiter 를 주면 바로 아래만, 안 주면 하위 전부 */
  async page({ bucket, prefix, delimiter, token, max, signal }) {
    const query = [['list-type', 2], ['encoding-type', 'url'], ['prefix', prefix]];
    if (delimiter) query.push(['delimiter', delimiter]);
    if (token) query.push(['continuation-token', token]);
    if (max) query.push(['max-keys', max]);
    const x = await this.xml('GET', { bucket, query, signal });
    if (!x || x.name !== 'ListBucketResult') throw new Error('S3 저장소가 아닌 곳에서 답했습니다. 서비스 주소를 확인하세요.');
    const dec = text(x, 'EncodingType') === 'url' ? (s) => decodeURIComponent(s.replace(/\+/g, ' ')) : (s) => s;
    const next = text(x, 'IsTruncated') === 'true' ? text(x, 'NextContinuationToken') : '';
    if (next && next === token) throw new Error('저장소가 같은 목록을 되풀이해 보내 멈췄습니다.');
    return {
      files: kids(x, 'Contents').map((c) => ({ key: dec(text(c, 'Key')), size: +text(c, 'Size') || 0, mtime: Date.parse(text(c, 'LastModified')) || 0 })),
      dirs: kids(x, 'CommonPrefixes').map((c) => dec(text(c, 'Prefix'))),
      next,
    };
  }

  /** prefix 아래 전부를 쪽마다 */
  async* pages(opts) {
    for (let token = ''; ;) {
      const r = await this.page({ ...opts, token });
      yield r;
      if (!(token = r.next)) return;
    }
  }

  async _list(dir, signal) {
    const raw = this.toRaw(dir);
    if (!this.profile.bucket && !raw) return (await this.buckets(signal)).map((b) => this.entry(dir, raw, b.name, b.name, { isDir: true, mtime: b.mtime }));
    const { bucket, key } = this.loc(raw);
    const prefix = key ? key + '/' : '';
    const out = [];
    let seen = !key || this.known.has(raw);
    for await (const { files, dirs } of this.pages({ bucket, prefix, delimiter: '/', signal })) {
      if (files.length || dirs.length) seen = true;
      for (const d of dirs) { const n = d.slice(prefix.length, -1); out.push(this.entry(dir, raw, n, n, { isDir: true })); }
      for (const f of files) {
        if (f.key === prefix) continue; // 이 폴더 자신을 나타내는 표시
        const n = f.key.slice(prefix.length);
        out.push(this.entry(dir, raw, n, n, { isDir: false, size: f.size, mtime: f.mtime }));
      }
    }
    if (!seen) throw notFound(dir);
    this.known.add(raw);
    return out;
  }

  /** 이름으로 찾기: 하위 전부를 한 번에 받는다 */
  async index(dir, { maxEntries = 50000, maxMs = 25000, onProgress } = {}) {
    const t0 = Date.now(), base = normRemote(dir), raw = this.toRaw(base), out = [], seen = new Set();
    if (!this.profile.bucket && !raw) return this.bfsIndex(dir, { maxEntries, maxMs, onProgress });
    const { bucket, key } = this.loc(raw), prefix = key ? key + '/' : '';
    let truncated = false;
    scan: for await (const { files } of this.pages({ bucket, prefix })) {
      for (const f of files) {
        const segs = f.key.slice(prefix.length).split('/');
        if (segs.slice(0, -1).some((s) => SKIP_DIRS.has(s))) continue;
        let p = base, r = raw;
        segs.forEach((s, i) => {
          const isDir = i < segs.length - 1;
          if (!isDir && !s) return; // 폴더 표시
          const e = this.entry(p, r, s, s); // 화면에 쓸 수 없는 이름은 여기서 기억된다
          p = e.path; r += '/' + s;
          if (isDir && seen.has(p)) return;
          if (isDir) seen.add(p);
          out.push({ p, d: isDir });
        });
        if (out.length >= maxEntries) { truncated = true; break scan; }
      }
      if (onProgress) onProgress(out.length);
      if (Date.now() - t0 > maxMs) { truncated = true; break; }
    }
    return { entries: out, truncated, method: 'list' };
  }

  /* ---------------- 있는지 ---------------- */
  async head({ bucket, key }, signal) {
    const r = await this.req('HEAD', { bucket, key, allow: [404], signal });
    r.res.resume();
    if (r.status === 404) return null;
    return { size: +r.headers['content-length'] || 0, mtime: Date.parse(r.headers['last-modified']) || 0, etag: r.headers.etag || '', headers: r.headers };
  }
  async hasDir({ bucket, key }, signal) {
    const r = await this.page({ bucket, prefix: key + '/', max: 1, signal });
    return r.files.length > 0 || r.dirs.length > 0;
  }
  /** 같은 이름의 파일과 폴더가 함께 있을 수 있다 → [파일 | null, 폴더인지] */
  look(l, signal) { return Promise.all([this.head(l, signal), this.hasDir(l, signal)]); }

  async statFile(p) {
    const l = this.loc(this.toRaw(p));
    if (!l.key) return null;
    const h = await this.head(l, this.stop.signal);
    return h && { size: h.size, mtime: h.mtime, etag: h.etag };
  }

  _fetch(p, headers, signal) {
    const l = this.loc(this.toRaw(p));
    if (!l.key) throw notFound(p);
    return this.req('GET', { ...l, headers, signal, allow: [416] });
  }

  /* ---------------- 만들기 ---------------- */
  async mkdir(p) {
    const l = this.target(p);
    const [f, d] = await this.look(l);
    if (f || d) throw nameTaken(!f);
    await this.mark(l);
  }
  async xmkdir(p) {
    const raw = this.toRaw(p), { signal } = this.stop;
    if (!this.loc(raw).key) return void await this.page({ bucket: this.loc(raw).bucket, prefix: '', max: 1, signal }); // 버킷은 있는지만 본다
    const l = this.target(p);
    const [f, d] = await this.look(l, signal);
    if (d) return false;
    if (f) throw nameTaken(false);
    await this.mark(l, signal);
    return true; // 새로 만듦
  }
  /** 빈 폴더 표시 */
  async mark({ bucket, key }, signal) { (await this.req('PUT', { bucket, key: key + '/', headers: { 'content-type': 'application/x-directory' }, signal })).res.resume(); }

  async createFile(p) {
    const l = this.target(p);
    const [f, d] = await this.look(l);
    if (f || d) throw nameTaken(!f);
    (await this.req('PUT', { ...l, headers: { 'content-type': contentType(p) } })).res.resume();
  }

  /* ---------------- 올리기 ---------------- */
  /** offset 은 받지 않은 것으로 본다: 내 PC 파일이 있으니 늘 처음부터 온전히 올린다 */
  async upload(local, remote, onProgress) {
    const { size } = await fs.promises.stat(local);
    await this.put(remote, fs.createReadStream(local, { highWaterMark: MB }), size, onProgress);
  }

  async writeFrom(readable, remote, _mtime, offset = 0, size) {
    if (offset > 0) this.noResume(readable);
    await this.put(remote, readable, size);
  }

  /** 스트림을 파일 하나로. 메모리에는 조각 몇 개만 든다 */
  async put(p, src, size, onProgress) {
    const { signal } = this.stop;
    src.on('error', () => {}); // 읽기 전에 실패해도 프로세스가 죽지 않게 (아래에서 다시 받는다)
    let it = null;
    try {
      const l = this.target(p);
      const unit = Math.max(this.part, Math.ceil((size || 0) / 9000 / MB) * MB);
      it = blocks(src, unit);
      const first = await it.next();
      const second = first.done ? first : await it.next();
      if (signal.aborted) throw cancelled();
      if (second.done) await this.putOne(l, first.done ? Buffer.alloc(0) : first.value, contentType(p), size, onProgress, signal);
      else await this.putParts(l, [first.value, second.value], it, contentType(p), size, onProgress, signal);
    } catch (e) {
      src.destroy();
      throw signal.aborted ? cancelled() : netError(e);
    }
  }

  /** 끝까지 읽지 못한 원본으로 온전한 파일을 덮지 않게 */
  whole(got, size) { if (size && got < size) throw new Error('보내는 파일을 끝까지 읽지 못했습니다. 전송하는 동안 파일이 바뀌었을 수 있습니다.'); }

  async putOne(l, body, type, size, onProgress, signal) {
    this.whole(body.length, size);
    let n = 0;
    const r = await this.req('PUT', { ...l, body, headers: { 'content-type': type }, signal, onSent: (k) => { n += k; if (onProgress) onProgress(n); }, onRetry: () => { n = 0; } });
    r.res.resume();
  }

  async putParts(l, ready, it, type, size, onProgress, signal) {
    const x = await this.xml('POST', { ...l, query: [['uploads', '']], headers: { 'content-type': type }, signal });
    const id = text(x, 'UploadId');
    if (!id) throw new Error('저장소가 나눠 올리기를 받아 주지 않았습니다.');
    const own = newStop(); // 조각 하나가 실패하면 나머지도 바로 멈춘다
    const both = AbortSignal.any([signal, own.signal]);
    require('events').setMaxListeners(0, both);
    const tags = [], sent = [], running = new Set();
    let err = null, total = 0;
    const push = (body) => {
      const i = tags.length;
      if (i >= 10000) throw new Error('파일이 너무 커서 올릴 수 없습니다 (조각 10000개 초과).');
      tags.push(''); sent.push(0); total += body.length;
      const job = this.req('PUT', {
        ...l, query: [['partNumber', i + 1], ['uploadId', id]], body, signal: both,
        onSent: (k) => { sent[i] += k; if (onProgress) onProgress(sent.reduce((a, b) => a + b, 0)); }, onRetry: () => { sent[i] = 0; },
      }).then((r) => { r.res.resume(); tags[i] = r.headers.etag || ''; if (!tags[i]) throw new Error('저장소가 조각을 받았다는 표시(ETag)를 보내지 않았습니다.'); })
        .catch((e) => { err = err || e; own.abort(); }).finally(() => running.delete(job));
      running.add(job);
    };
    try {
      for (;;) {
        const body = ready.length ? ready.shift() : await it.next().then((r) => (r.done ? null : r.value));
        if (!body) break;
        while (running.size >= PARALLEL && !err) await Promise.race(running);
        if (err) break;
        push(body);
      }
      await Promise.all(running);
      if (err) throw err;
      if (signal.aborted) throw cancelled();
      this.whole(total, size);
      await this.complete(l, id, tags, signal);
    } catch (e) {
      own.abort();
      await Promise.all(running);
      const left = await this.dropUpload(l, id);
      if (left && !signal.aborted) e.message += ' — 올리다 만 조각이 저장소에 남아 있을 수 있습니다';
      throw e;
    }
  }

  async complete(l, id, tags, signal) {
    const body = Buffer.from(`<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${tags.map((t, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${escape(t)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`);
    try { await this.xml('POST', { ...l, query: [['uploadId', id]], body, headers: { 'content-type': 'application/xml' }, timeout: LONG, signal }); } catch (e) {
      if (e.code !== 'NoSuchUpload') throw e;
      // 합쳐졌는데 답만 못 받고 다시 보낸 경우: 저장된 파일의 표시가 우리 조각들로 만든 것인지 본다
      const want = crypto.createHash('md5').update(Buffer.concat(tags.map((t) => Buffer.from(t.replace(/"/g, ''), 'hex')))).digest('hex') + '-' + tags.length;
      const h = await this.head(l, signal);
      if (!h || h.etag.replace(/"/g, '') !== want) throw e;
    }
  }

  /** 올리다 만 조각을 지운다 (남겨 두면 보이지 않는 채로 요금이 나간다). 못 지웠으면 true */
  dropUpload(l, id) {
    const job = this.req('DELETE', { ...l, query: [['uploadId', id]], timeout: 10000, allow: [404] }).then((r) => { r.res.resume(); return false; }, () => true);
    this.cleanups.add(job);
    return job.finally(() => this.cleanups.delete(job));
  }

  /* ---------------- 지우기 ---------------- */
  async remove(p, isDir, onItem) {
    const l = this.target(p);
    if (!isDir) { (await this.req('DELETE', l)).res.resume(); this.keep(p); }
    else for await (const { files } of this.pages({ bucket: l.bucket, prefix: l.key + '/' })) await this.removeKeys(l.bucket, files.map((f) => f.key));
    if (isDir) this.forget(this.toRaw(p));
    if (onItem) onItem(p);
  }
  /** 마지막 파일이 없어진 폴더도 이번 접속 동안은 "빈 폴더"로 남긴다 */
  keep(p) { const raw = this.toRaw(p); this.known.add(raw.slice(0, raw.lastIndexOf('/'))); }
  /** 지우거나 옮긴 폴더는 더는 "빈 폴더"로 보여 주지 않는다 */
  forget(raw) { for (const d of this.known) if (d === raw || d.startsWith(raw + '/')) this.known.delete(d); }

  /** 1000개씩 한 번에. 한꺼번에 지우기를 모르는 저장소면 하나씩 */
  async removeKeys(bucket, keys) {
    const one = async (key) => { (await this.req('DELETE', { bucket, key })).res.resume(); };
    const odd = keys.filter((k) => /[\x00-\x1f\ufffe\uffff]/.test(k)); // XML 에 적을 수 없는 이름
    const rest = this.noBatch ? [] : keys.filter((k) => !odd.includes(k));
    if (this.noBatch) return eachLimit(keys, 8, one);
    if (rest.length) {
      const body = Buffer.from(`<Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Quiet>true</Quiet>${rest.map((k) => `<Object><Key>${escape(k)}</Key></Object>`).join('')}</Delete>`);
      let x;
      try {
        x = await this.xml('POST', { bucket, query: [['delete', '']], body, headers: { 'content-type': 'application/xml', 'content-md5': crypto.createHash('md5').update(body).digest('base64') } });
      } catch (e) {
        if (e.code !== 'NotImplemented' && ![405, 501].includes(e.status)) throw e;
        this.noBatch = true;
        return eachLimit(keys, 8, one);
      }
      const bad = kids(x, 'Error');
      if (bad.length) {
        const code = text(bad[0], 'Code');
        throw Object.assign(new Error(`${bad.length}개를 지우지 못했습니다 (${SAY[code] || code}): ${bad.slice(0, 3).map((b) => text(b, 'Key')).join(', ')}`), { code, left: bad.length });
      }
    }
    await eachLimit(odd, 4, one);
  }

  /* ---------------- 이름 바꾸기 · 옮기기 ---------------- */
  async rename(from, to, over) {
    from = normRemote(from); to = normRemote(to);
    if (from === to) return;
    if ((to + '/').startsWith(from + '/')) throw new Error('폴더를 자기 자신 안으로 옮길 수 없습니다.');
    this.keepRawName(from, to);
    const a = this.target(from), b = this.target(to);
    const [[file, dir], [toFile, toDir]] = await Promise.all([this.look(a), this.look(b)]);
    if (!file && !dir) throw notFound(from);
    if (file && dir) throw new Error('같은 이름의 파일과 폴더가 함께 있어 어느 쪽인지 알 수 없습니다. 하나를 지운 뒤 다시 하세요.');
    if (toDir || (toFile && (dir || !over))) throw nameTaken(toDir);
    if (dir) return this.renameDir(from, to, a, b);
    await this.copy(a, b, file.size); // 받는 쪽에 같은 이름이 있으면 복사가 끝나는 순간 한 번에 바뀐다
    try { (await this.req('DELETE', a)).res.resume(); this.keep(from); } catch (e) { throw new Error(`새 이름으로 복사했지만 옛 파일을 지우지 못해 두 곳에 있습니다. 옛 파일 ${from} 을(를) 지우세요: ${e.message}`); }
  }

  /** 모두 복사한 뒤에만 원본을 지운다. 중간에 실패하면 복사한 것을 치워 원래대로 둔다 */
  async renameDir(from, to, a, b) {
    const all = [];
    for await (const { files } of this.pages({ bucket: a.bucket, prefix: a.key + '/' })) all.push(...files);
    const dst = (k) => b.key + k.slice(a.key.length);
    const done = [];
    try {
      await eachLimit(all, 6, async (f) => { await this.copy({ bucket: a.bucket, key: f.key }, { bucket: b.bucket, key: dst(f.key) }, f.size); done.push(dst(f.key)); });
    } catch (e) {
      let left = '';
      try { for (let i = 0; i < done.length; i += 1000) await this.removeKeys(b.bucket, done.slice(i, i + 1000)); } catch (_) { left = ` 새 이름 쪽(${to})에 복사하다 만 파일이 남아 있습니다.`; }
      throw new Error(`폴더 이름을 바꾸지 못했습니다. 원래 폴더는 그대로 있습니다.${left} (${done.length}/${all.length}개 복사 후 중단) ${e.message}`);
    }
    try { for (let i = 0; i < all.length; i += 1000) await this.removeKeys(a.bucket, all.slice(i, i + 1000).map((f) => f.key)); } catch (e) {
      throw new Error(`새 이름으로 ${all.length}개를 모두 복사했지만 옛 폴더를 다 지우지 못해 일부가 두 곳에 있습니다. 옛 폴더 ${from} 을(를) 지우세요: ${e.message}`);
    }
    this.forget(this.toRaw(from));
  }

  async copy(a, b, size) {
    const source = encodePath(`/${a.bucket}/${a.key}`);
    if (size <= this.copyMax) return void await this.xml('PUT', { ...b, headers: { 'x-amz-copy-source': source }, timeout: LONG });
    // 5GB 가 넘으면 저장소 안에서 조각으로 복사한다. 이때는 파일 정보가 따라오지 않아 직접 옮긴다
    const h = (await this.head(a)).headers, keep = {};
    for (const [k, v] of Object.entries(h)) if (/^(x-amz-meta-.+|content-type|content-encoding|content-disposition|content-language|cache-control)$/.test(k)) keep[k] = v;
    const id = text(await this.xml('POST', { ...b, query: [['uploads', '']], headers: keep }), 'UploadId');
    try {
      const unit = Math.max(Math.min(512 * MB, this.copyMax), Math.ceil(size / 9000)), tags = Array(Math.ceil(size / unit)).fill('');
      await eachLimit(tags.slice(), 4, async (_, i) => {
        const x = await this.xml('PUT', { ...b, query: [['partNumber', i + 1], ['uploadId', id]], timeout: LONG, headers: { 'x-amz-copy-source': source, 'x-amz-copy-source-range': `bytes=${i * unit}-${Math.min(size, (i + 1) * unit) - 1}` } });
        tags[i] = text(x, 'ETag');
      });
      await this.complete(b, id, tags);
    } catch (e) { await this.dropUpload(b, id); throw e; }
  }
}

module.exports = { S3FS };
