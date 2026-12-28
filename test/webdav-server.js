'use strict';
/**
 * 시험용 WebDAV 서버 (메모리에만 저장). 로그인은 basic / digest / none.
 * startDav(port, { auth, user, pass, base, tls, 그 밖의 버릇 }) → { files: Map(경로 → Buffer | null(폴더)), log, close }
 *  버릇: noSize · noDate(크기·날짜를 빼고 알려 줌), hrefHost(다른 이름의 전체 주소로), hrefBase(앞단이 바꾼 경로로), noRange, nonceUses(이만큼 쓰면 표가 만료),
 *        algorithm(MD5 | SHA-256 | MD5-sess), noQop, openRead(읽기는 누구나), both(Basic 도 함께 알려 줌), ntlm
 */
const http = require('http'), https = require('https'), crypto = require('crypto');

function startDav(port, opts = {}) {
  const o = { auth: 'basic', user: '홍길동', pass: '비밀 번호:1"', base: '/dav', realm: '시험 "서버"', algorithm: 'MD5', nonceUses: Infinity, ...opts };
  const files = new Map([['', null]]), times = new Map(), revs = new Map(), log = [], nonces = new Map();
  const srv = { files, times, log, opts: o, fault: null, headers: [] };
  const hash = (s) => crypto.createHash(/256/.test(o.algorithm) ? 'sha256' : 'md5').update(s, 'utf8').digest('hex');
  const encPath = (p) => p.split('/').map((s) => encodeURIComponent(s)).join('/');
  const parentOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const under = (p) => [...files.keys()].filter((k) => k === p || k.startsWith(p + '/'));
  srv.put = (p, buf, mtime) => { for (let d = parentOf(p); d; d = parentOf(d)) if (!files.has(d)) files.set(d, null); files.set(p, buf === null ? null : Buffer.from(buf)); revs.set(p, revs.size + Math.random()); times.set(p, mtime || Math.floor(Date.now() / 1000) * 1000); };

  const allowed = (req) => {
    if (o.auth === 'none' || (o.openRead && ['GET', 'HEAD', 'PROPFIND'].includes(req.method))) return true;
    const a = Buffer.from(req.headers.authorization || '', 'latin1').toString('utf8');
    if (o.auth === 'basic' && a.startsWith('Basic ')) return Buffer.from(a.slice(6), 'base64').toString('utf8') === `${o.user}:${o.pass}`;
    if (o.auth !== 'digest' || !a.startsWith('Digest ')) return false;
    const p = {};
    for (const m of a.slice(7).matchAll(/(\w+)=(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g)) p[m[1]] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3];
    if (p.username !== o.user || p.realm !== o.realm || p.uri !== req.url || p.opaque !== 'op"aque') return false;
    if (!nonces.has(p.nonce)) return 'stale';
    let ha1 = hash(`${o.user}:${o.realm}:${o.pass}`);
    if (/-sess/i.test(o.algorithm)) ha1 = hash(`${ha1}:${p.nonce}:${p.cnonce}`);
    const ha2 = hash(`${req.method}:${p.uri}`);
    if (p.response !== hash(o.noQop ? `${ha1}:${p.nonce}:${ha2}` : `${ha1}:${p.nonce}:${p.nc}:${p.cnonce}:auth:${ha2}`)) return false;
    const st = nonces.get(p.nonce);
    if (!o.noQop) { if (st.seen.has(p.nc)) return false; st.seen.add(p.nc); } // 같은 번호를 두 번 쓰면 안 된다
    if (++st.used > o.nonceUses) { nonces.delete(p.nonce); return 'stale'; }
    return true;
  };

  const handler = (req, res) => {
    srv.headers.push(req.headers);
    log.push(req.method + ' ' + decodeURIComponent(req.url));
    req.on('error', () => {});
    const send = (status, body = '', headers = {}) => { const b = Buffer.from(body); res.writeHead(status, { 'content-length': b.length, ...headers }); res.end(req.method === 'HEAD' ? undefined : b); };
    if (srv.fault && srv.fault({ req, res, send })) return;
    const ok = allowed(req);
    if (ok !== true) {
      const nonce = crypto.randomBytes(8).toString('hex');
      nonces.set(nonce, { used: 0, seen: new Set() });
      const q = (s) => Buffer.from(s.replace(/[\\"]/g, '\\$&'), 'utf8').toString('latin1');
      const basic = `Basic realm="${q(o.realm)}", charset="UTF-8"`;
      const digest = `Digest realm="${q(o.realm)}",${o.noQop ? '' : ' qop="auth-int,auth",'} algorithm=${o.algorithm}, nonce="${nonce}", opaque="op\\"aque"${ok === 'stale' ? ', stale=TRUE' : ''}`;
      req.resume();
      return send(401, '', { 'www-authenticate': o.ntlm ? ['Negotiate', 'NTLM'] : o.auth === 'digest' ? (o.both ? [basic + ', ' + digest] : digest) : basic });
    }
    let p = decodeURIComponent(req.url.replace(/\?.*$/, ''));
    if (!p.startsWith(o.base)) return send(200, '<html>다른 웹 페이지</html>', { 'content-type': 'text/html' });
    p = p.slice(o.base.length);
    const slash = p.endsWith('/'), path = p.replace(/\/+$/, '');
    const exists = files.has(path), dir = exists && files.get(path) === null;
    const chunks = [];

    if (req.method === 'PUT') {
      if (dir || (parentOf(path) && files.get(parentOf(path)) !== null)) { req.resume(); return send(dir ? 405 : 409); }
      if (req.headers['if-none-match'] === '*' && exists) { req.resume(); return send(412); }
      req.on('data', (d) => chunks.push(d));
      req.on('aborted', () => srv.put(path, Buffer.concat(chunks))); // 받다 만 것을 그대로 남기는 서버
      return req.on('end', () => { srv.put(path, Buffer.concat(chunks), +req.headers['x-oc-mtime'] * 1000 || 0); send(exists ? 204 : 201); });
    }
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const href = (k, d) => (o.hrefHost ? 'http://' + o.hrefHost : '') + encPath((o.hrefBase || o.base) + k) + (d ? '/' : '');
      if (req.method === 'PROPFIND') {
        if (!/propfind/.test(Buffer.concat(chunks).toString())) return send(400);
        if (!exists) return send(404);
        if (dir && !slash && o.slashRedirect) return send(301, '', { location: 'http://inner.invalid' + req.url + '/' });
        const list = [path, ...(req.headers.depth === '1' && dir ? [...files.keys()].filter((k) => k && k !== path && parentOf(k) === path) : [])];
        return send(207, `<?xml version="1.0" encoding="utf-8"?>\n<!-- 시험 --><d:multistatus xmlns:d="DAV:" xmlns:x="http://example.com/ns">${list.map((k) => {
          const v = files.get(k), isDir = v === null;
          return `<d:response><d:href>${href(k, isDir)}</d:href><d:propstat><d:prop><x:getcontentlength>777</x:getcontentlength>${isDir ? '<d:resourcetype><d:collection/></d:resourcetype>' : '<d:resourcetype/>'}` +
            `${isDir || o.noSize ? '' : `<d:getcontentlength>${v.length}</d:getcontentlength>`}${o.noDate ? '' : `<d:getlastmodified>${new Date(times.get(k) || 0).toUTCString()}</d:getlastmodified>`}${isDir ? '' : `<d:getetag>W/"${revs.get(k)}"</d:getetag>`}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>` +
            '<d:propstat><d:prop><d:getcontentlength/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>';
        }).join('')}</d:multistatus>`, { 'content-type': 'application/xml; charset="utf-8"' });
      }
      if (req.method === 'MKCOL') { if (exists) return send(405); if (files.get(parentOf(path)) !== null) return send(409); srv.put(path, null); return send(201); }
      if (!exists) return send(404);
      if (req.method === 'DELETE') { for (const k of under(path)) files.delete(k); return send(204); }
      if (req.method === 'MOVE') {
        const to = decodeURIComponent(new URL(req.headers.destination).pathname).slice(o.base.length).replace(/\/+$/, '');
        if (files.has(to)) { if (req.headers.overwrite === 'F') return send(412); for (const k of under(to)) files.delete(k); }
        if (files.get(parentOf(to)) !== null) return send(409);
        for (const k of under(path)) { files.set(to + k.slice(path.length), files.get(k)); times.set(to + k.slice(path.length), times.get(k)); files.delete(k); }
        return send(201);
      }
      if (dir) return send(405);
      const b = files.get(path), h = { 'last-modified': new Date(times.get(path)).toUTCString() };
      const r = !o.noRange && /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (!r) return send(200, b, h);
      if (+r[1] >= b.length) return send(416, '', { 'content-range': `bytes */${b.length}` });
      const end = Math.min(r[2] ? +r[2] : Infinity, b.length - 1);
      return send(206, b.subarray(+r[1], end + 1), { ...h, 'content-range': `bytes ${r[1]}-${end}/${b.length}` });
    });
  };
  const server = o.tls ? https.createServer(o.tls, handler) : http.createServer(handler);
  srv.close = () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); };
  return new Promise((resolve, reject) => { server.on('error', reject); server.listen(port, '127.0.0.1', () => resolve(srv)); });
}

module.exports = { startDav };
if (require.main === module) startDav(+process.argv[2] || 2490).then((s) => console.log('WebDAV 시험 서버', process.argv[2] || 2490, s.opts.user, s.opts.pass));
