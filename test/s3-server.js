'use strict';
/**
 * 시험용 S3 서버 (메모리에만 저장). 서명(SigV4)을 앱의 코드와 따로 만든 계산으로 확인한다.
 * startS3(port, { key, secret, region, buckets, page, minPart, tls, host }) → { store, uploads, log, fault, close }
 *   log: 요청마다 "GET /버킷/키?질의", fault: (정보) => true 면 그 요청은 직접 처리한 것으로 본다
 */
const http = require('http'), https = require('https'), crypto = require('crypto');

const enc = (s) => [...Buffer.from(s, 'utf8')].map((b) => (/[A-Za-z0-9\-_.~]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '%' + b.toString(16).toUpperCase().padStart(2, '0'))).join('');
const xesc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unx = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';

function startS3(port, opts = {}) {
  const o = { key: 'TESTKEY123', secret: '시험/secret+KEY=', region: 'us-east-1', page: 1000, minPart: 5 * 1024 * 1024, buckets: ['bucket'], ...opts };
  const store = new Map(o.buckets.map((b) => [b, new Map()]));
  const uploads = new Map(), log = [];
  const srv = { store, uploads, log, fault: null, headers: [], opts: o };

  const verify = (req, path, params, body) => {
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(req.headers.authorization || '');
    if (!m) return [403, 'AccessDenied'];
    if (m[1] !== o.key) return [403, 'InvalidAccessKeyId'];
    if (m[3] !== o.region) return [400, 'AuthorizationHeaderMalformed', `<Region>${o.region}</Region>`];
    const names = m[4].split(';');
    for (const must of ['host', 'x-amz-date', 'x-amz-content-sha256']) if (!names.includes(must)) return [403, 'AccessDenied'];
    if (Object.keys(req.headers).some((h) => h.startsWith('x-amz-') && !names.includes(h))) return [403, 'AccessDenied'];
    if (Math.abs(Date.now() - Date.parse(req.headers['x-amz-date'].replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'))) > 15 * 60000) return [403, 'RequestTimeTooSkewed'];
    const bodyHash = crypto.createHash('sha256').update(body).digest('hex');
    if (req.headers['x-amz-content-sha256'] !== bodyHash) return [400, 'XAmzContentSHA256Mismatch'];
    const cq = params.map(([k, v]) => enc(k) + '=' + enc(v)).sort().join('&');
    const canon = [req.method, path.split('/').map(enc).join('/'), cq, names.map((n) => n + ':' + String(req.headers[n]).trim() + '\n').join(''), names.join(';'), bodyHash].join('\n');
    const h = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
    const sk = h(h(h(h(Buffer.from('AWS4' + o.secret, 'utf8'), m[2]), m[3]), 's3'), 'aws4_request');
    const sig = h(sk, `AWS4-HMAC-SHA256\n${req.headers['x-amz-date']}\n${m[2]}/${m[3]}/s3/aws4_request\n${crypto.createHash('sha256').update(canon).digest('hex')}`).toString('hex');
    return sig === m[5] ? null : [403, 'SignatureDoesNotMatch'];
  };

  const handler = (req, res) => {
    const chunks = [];
    req.on('error', () => {});
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const qi = req.url.indexOf('?');
      const path = decodeURIComponent(qi < 0 ? req.url : req.url.slice(0, qi));
      const params = qi < 0 ? [] : req.url.slice(qi + 1).split('&').map((p) => { const i = p.indexOf('='); return (i < 0 ? [p, ''] : [p.slice(0, i), p.slice(i + 1)]).map(decodeURIComponent); });
      const q = Object.fromEntries(params);
      srv.headers.push(req.headers);
      // host 옵션: 버킷을 앞에 붙인 주소 (bucket.host)
      const host = req.headers.host.replace(/:\d+$/, '');
      let bucket, key;
      if (o.host && host.endsWith('.' + o.host)) { bucket = host.slice(0, -o.host.length - 1); key = path.slice(1); } else { const m = /^\/([^/]*)\/?([\s\S]*)$/.exec(path); bucket = m[1]; key = m[2]; }
      log.push(`${req.method} /${bucket}/${key}${qi < 0 ? '' : '?' + decodeURIComponent(req.url.slice(qi + 1))}`);
      const send = (status, text = '', headers = {}) => { const b = Buffer.isBuffer(text) ? text : Buffer.from(text); res.writeHead(status, { 'content-length': b.length, ...headers }); res.end(req.method === 'HEAD' ? undefined : b); };
      const fail = (status, code, extra = '', headers) => send(status, `${HEAD}<Error><Code>${code}</Code><Message>시험 ${code}</Message>${extra}</Error>`, { 'content-type': 'application/xml', ...headers });
      const xml = (s) => send(200, HEAD + s, { 'content-type': 'application/xml' });
      const bad = verify(req, path, params, body);
      if (bad) return fail(...bad);
      if (srv.fault && srv.fault({ req, res, method: req.method, bucket, key, q, send, fail })) return;

      if (!bucket) return xml(`<ListAllMyBucketsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Buckets>${[...store.keys()].map((b) => `<Bucket><Name>${b}</Name><CreationDate>2026-01-02T03:04:05.000Z</CreationDate></Bucket>`).join('')}</Buckets></ListAllMyBucketsResult>`);
      const B = store.get(bucket);
      if (!B) return fail(404, 'NoSuchBucket');
      const put = (k, buf, headers) => { const v = { buf, mtime: Math.floor(Date.now() / 1000) * 1000, etag: `"${md5(buf)}"`, headers }; B.set(k, v); return v; };
      const from = () => { const s = decodeURIComponent(req.headers['x-amz-copy-source']).replace(/^\//, ''), i = s.indexOf('/'); return (store.get(s.slice(0, i)) || new Map()).get(s.slice(i + 1)); };
      const meta = () => Object.fromEntries(Object.entries(req.headers).filter(([k]) => /^(content-type|cache-control|x-amz-meta-.*)$/.test(k)));

      if (!key && req.method === 'GET' && q['list-type'] === '2') {
        const pre = q.prefix || '', d = q.delimiter, max = Math.min(+q['max-keys'] || 1000, o.page);
        const after = q['continuation-token'] ? Buffer.from(q['continuation-token'], 'base64').toString('utf8') : '';
        const files = [], dirs = [];
        let last = '', more = false;
        const url = q['encoding-type'] === 'url' ? (s) => encodeURIComponent(s).replace(/%20/g, '+').replace(/%2F/g, '/') : xesc;
        for (const k of [...B.keys()].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
          if (!k.startsWith(pre)) continue;
          const i = d ? k.indexOf(d, pre.length) : -1;
          const item = i >= 0 ? k.slice(0, i + 1) : k;
          if (after && Buffer.compare(Buffer.from(item), Buffer.from(after)) <= 0) continue;
          if (i >= 0 && dirs.includes(item)) continue;
          if (files.length + dirs.length >= max) { more = true; break; }
          (i >= 0 ? dirs : files).push(item); last = item;
        }
        return xml(`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${bucket}</Name><Prefix>${url(pre)}</Prefix>${q['encoding-type'] ? '<EncodingType>url</EncodingType>' : ''}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${Buffer.from(last).toString('base64')}</NextContinuationToken>` : ''}` +
          files.map((k) => `<Contents><Key>${url(k)}</Key><LastModified>${new Date(B.get(k).mtime).toISOString()}</LastModified><ETag>${xesc(B.get(k).etag)}</ETag><Size>${B.get(k).buf.length}</Size></Contents>`).join('') +
          dirs.map((k) => `<CommonPrefixes><Prefix>${url(k)}</Prefix></CommonPrefixes>`).join('') + '</ListBucketResult>');
      }
      if (!key && req.method === 'POST' && 'delete' in q) {
        if (req.headers['content-md5'] !== crypto.createHash('md5').update(body).digest('base64')) return fail(400, 'InvalidDigest');
        for (const m of body.toString('utf8').matchAll(/<Key>([\s\S]*?)<\/Key>/g)) B.delete(unx(m[1]));
        return xml('<DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></DeleteResult>');
      }
      if (!key) return fail(400, 'InvalidRequest');

      if (req.method === 'POST' && 'uploads' in q) { const id = 'up+/' + (uploads.size + 1) + '-' + Date.now(); uploads.set(id, { bucket, key, parts: new Map(), headers: meta() }); return xml(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`); }
      if (q.uploadId !== undefined) {
        const u = uploads.get(q.uploadId);
        if (!u || u.key !== key) return fail(404, 'NoSuchUpload');
        if (req.method === 'DELETE') { uploads.delete(q.uploadId); return send(204); }
        if (req.method === 'PUT') {
          let b = body;
          if (req.headers['x-amz-copy-source']) { const s = from(), m = /^bytes=(\d+)-(\d+)$/.exec(req.headers['x-amz-copy-source-range']); if (!s || +m[2] >= s.buf.length) return fail(400, 'InvalidRange'); b = s.buf.subarray(+m[1], +m[2] + 1); }
          u.parts.set(+q.partNumber, b);
          return req.headers['x-amz-copy-source'] ? xml(`<CopyPartResult><ETag>&quot;${md5(b)}&quot;</ETag></CopyPartResult>`) : send(200, '', { etag: `"${md5(b)}"` });
        }
        const want = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([\s\S]*?)<\/ETag>/g)].map((m) => [+m[1], unx(m[2])]);
        const parts = want.map(([n, tag], i) => { const b = u.parts.get(n); return b && tag === `"${md5(b)}"` && n === i + 1 ? b : null; });
        if (!parts.length || parts.includes(null)) return fail(400, 'InvalidPart');
        if (parts.slice(0, -1).some((b) => b.length < o.minPart)) return fail(400, 'EntityTooSmall');
        const v = put(key, Buffer.concat(parts), u.headers);
        v.etag = `"${md5(Buffer.concat(parts.map((b) => Buffer.from(md5(b), 'hex'))))}-${parts.length}"`;
        uploads.delete(q.uploadId);
        return xml(`<CompleteMultipartUploadResult><ETag>${xesc(v.etag)}</ETag></CompleteMultipartUploadResult>`);
      }
      if (req.method === 'PUT') {
        if (req.headers['x-amz-copy-source']) { const s = from(); if (!s) return fail(404, 'NoSuchKey'); put(key, s.buf, s.headers); return xml('<CopyObjectResult></CopyObjectResult>'); }
        const v = put(key, body, meta());
        return send(200, '', { etag: v.etag });
      }
      if (req.method === 'DELETE') { B.delete(key); return send(204); }
      const v = B.get(key);
      if (!v) return fail(404, 'NoSuchKey');
      const h = { ...v.headers, etag: v.etag, 'last-modified': new Date(v.mtime).toUTCString(), 'accept-ranges': 'bytes' };
      const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (!r || req.method === 'HEAD') return send(200, v.buf, h);
      if (+r[1] >= v.buf.length) return fail(416, 'InvalidRange', '', { 'content-range': `bytes */${v.buf.length}` });
      const end = Math.min(r[2] ? +r[2] : Infinity, v.buf.length - 1);
      return send(206, v.buf.subarray(+r[1], end + 1), { ...h, 'content-range': `bytes ${r[1]}-${end}/${v.buf.length}` });
    });
  };
  const server = o.tls ? https.createServer(o.tls, handler) : http.createServer(handler);
  srv.close = () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); };
  return new Promise((resolve, reject) => { server.on('error', reject); server.listen(port, '127.0.0.1', () => resolve(srv)); });
}

module.exports = { startS3 };
if (require.main === module) startS3(+process.argv[2] || 2480).then((s) => console.log('S3 시험 서버', process.argv[2] || 2480, s.opts.key, s.opts.secret));
