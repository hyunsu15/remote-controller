'use strict';
/**
 * 클라우드 저장소(S3 · WebDAV) 점검.  node test/cloud-test.js
 * 시험 서버(S3 2480~2483, WebDAV 2484~2488, SFTP 2489)는 스스로 띄운다. 진짜 저장소에는 접속하지 않는다.
 */
require('../src/main/ssh2-patch');
const { startServer } = require('./sftp-server'); // ssh2 를 서버용으로도 고치므로 앱의 코드보다 먼저
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto'), http = require('http');
const { Readable } = require('stream');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');
const { compare } = require('../src/main/sync');
const { KnownHosts } = require('../src/main/ssh');
const { RemoteEdits, serverKey } = require('../src/main/editor');
const { BackupStore } = require('../src/main/backups');
const { withHint } = require('../src/main/errors');
const { parseXml, kid, kids } = require('../src/main/xml');
const V4 = require('../src/main/sigv4');
const { challenges } = require('../src/main/webdavfs');
const { startS3 } = require('./s3-server');
const { startDav } = require('./webdav-server');
const tls = require('./tls-cert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-cloud-'));
const MB = 1024 * 1024, SECRET = '시험/secret+KEY=', DAVPASS = '비밀 번호:1"';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const localFile = (n, d) => { const p = path.join(TMP, n); fs.writeFileSync(p, d); return p; };
let pass = 0, fail = 0;
const servers = []; // 한 점검이 실패해도 그 흉내(fault)가 다음 점검에 남지 않게
async function t(name, fn) {
  let timer; const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('60초 안에 끝나지 않음')), 60000); });
  try { await Promise.race([fn(), late]); pass++; console.log('  ✔', name); } catch (e) { fail++; console.log('  ✘', name, '\n     ', (e.stack || String(e)).split('\n').slice(0, 14).join('\n      ')); } finally { clearTimeout(timer); for (const s of servers) s.fault = null; }
}
const rejects = async (p, re) => { let e; try { await p; } catch (x) { e = x; } assert.ok(e, '오류가 나야 함'); assert.ok(re.test(e.message), e.message); return e; };
const until = async (fn, ms = 20000) => { const s = Date.now(); while (Date.now() - s < ms) { if (await fn()) return true; await sleep(10); } return false; };

const s3prof = (port, o = {}) => ({ protocol: 's3', secure: false, host: '127.0.0.1', port, username: 'TESTKEY123', password: SECRET, bucket: 'bucket', region: '', pathStyle: true, ...o });
const davprof = (port, o = {}) => ({ protocol: 'webdav', secure: false, host: '127.0.0.1', port, username: '홍길동', password: DAVPASS, basePath: '/dav', ...o });
const opened = async (p) => { const f = createRemoteFS(p, {}); await f.open(); return f; };

/** 작업을 넣고 끝날 때까지. on(채널, 내용, tm) 으로 질문에 답한다 */
function run(fsys, opts, on = () => {}) {
  return new Promise((resolve) => {
    const tm = new TransferManager((ch, x) => { on(ch, x, tm); if (ch === 'xfer:finished') setTimeout(() => resolve({ job: tm.list()[0], tm }), 0); });
    tm.setPolicy(opts.policy || 'overwrite');
    tm.enqueue(fsys, { sessId: 's', ...opts });
  });
}
const item = (p, isDir) => { const st = fs.statSync(p); return { path: p, name: path.basename(p), isDir: !!isDir, size: st.size, mtime: st.mtimeMs }; };

/** 두 저장소가 똑같이 지켜야 하는 것. disk: { get(경로) → Buffer | undefined, dir(경로) → bool } */
async function common(label, f, disk) {
  const T = (n, fn) => t(`${label}: ${n}`, fn);
  const names = async (d) => (await f.list(d)).map((x) => (x.isDir ? '[' + x.name + ']' : x.name)).sort();
  const odd = ['보고서 2026 (최종)+#%?&=.txt', "it's a 'quote' [x] ~!*;,@$.txt", '100% 완료.txt', '이모지 😀.txt', '%ED%95%9C.txt', 'a<b>&"c".txt'];
  await T('폴더 만들기 · 빈 폴더 · 같은 이름', async () => {
    await f.mkdir('/한글 폴더'); assert.deepStrictEqual(await names('/한글 폴더'), []); assert.ok(disk.dir('/한글 폴더'));
    assert.ok((await names('/')).includes('[한글 폴더]'));
    await rejects(f.mkdir('/한글 폴더'), /같은 이름의 폴더가 이미/);
    await f.xmkdir('/한글 폴더'); await f.xmkdir('/한글 폴더/안쪽'); assert.ok(disk.dir('/한글 폴더/안쪽'));
  });
  await T('한글·특수문자 이름 올리고, 목록에서 보고, 받기', async () => {
    for (const n of odd) await f.upload(localFile('up.bin', '내용 ' + n), '/한글 폴더/' + n, null, Date.now());
    const l = await f.list('/한글 폴더');
    for (const n of odd) {
      const e = l.find((x) => x.name === n); assert.ok(e, n + ' 이 목록에 없음: ' + l.map((x) => x.name));
      assert.strictEqual(e.size, Buffer.byteLength('내용 ' + n)); assert.ok(Math.abs(e.mtime - Date.now()) < 60000, String(e.mtime)); assert.ok(!e.isDir);
      assert.strictEqual(disk.get('/한글 폴더/' + n).toString(), '내용 ' + n);
      const out = path.join(TMP, 'down.bin'); await f.download(e.path, out, null, e.mtime);
      assert.strictEqual(fs.readFileSync(out, 'utf8'), '내용 ' + n); assert.ok(Math.abs(fs.statSync(out).mtimeMs - e.mtime) < 1000);
    }
  });
  await T('statFile: 있으면 크기·시간, 없으면 null, 다른 오류는 던짐', async () => {
    const st = await f.statFile('/한글 폴더/' + odd[0]); assert.strictEqual(st.size, Buffer.byteLength('내용 ' + odd[0])); assert.ok(st.mtime > 0);
    assert.strictEqual(await f.statFile('/한글 폴더/없음.txt'), null);
    assert.strictEqual(await f.statFile('/없는 폴더/없음.txt'), null);
  });
  await T('앞부분·중간만 읽기, 빈 파일', async () => {
    await f.upload(localFile('r.bin', '0123456789'), '/r.bin');
    let h = await f.readHead('/r.bin', 4); assert.strictEqual(h.buf.toString(), '0123'); assert.strictEqual(h.size, 10);
    h = await f.readHead('/r.bin', 100); assert.strictEqual(h.buf.toString(), '0123456789'); assert.strictEqual(h.size, 10);
    assert.strictEqual((await f.readRange('/r.bin', 3, 4)).toString(), '3456'); assert.strictEqual((await f.readRange('/r.bin', 50, 4)).length, 0);
    await f.createFile('/빈.txt'); h = await f.readHead('/빈.txt', 10); assert.strictEqual(h.size, 0); assert.strictEqual(h.buf.length, 0);
    await f.download('/빈.txt', path.join(TMP, 'e'), null, 0); assert.strictEqual(fs.statSync(path.join(TMP, 'e')).size, 0);
    await rejects(f.createFile('/빈.txt'), /같은 이름의 파일이 이미/); await rejects(f.createFile('/한글 폴더'), /같은 이름의 폴더가 이미/);
    await rejects(f.readHead('/없음', 10), /파일이나 폴더가 없습니다/);
  });
  await T('이어받기: 뒷부분만 받아 붙임', async () => {
    const out = path.join(TMP, 'part'); fs.writeFileSync(out, '0123'); let n = 0;
    await f.download('/r.bin', out, (x) => { n = x; }, 0, 4); assert.strictEqual(fs.readFileSync(out, 'utf8'), '0123456789'); assert.strictEqual(n, 10);
    const s = await f.readStream('/r.bin', 7); let b = ''; for await (const c of s) b += c; assert.strictEqual(b, '789');
  });
  await T('이어 올리기는 거절하고 파일을 건드리지 않음', async () => {
    await rejects(f.writeFrom(Readable.from([Buffer.from('789')]), '/r.bin', 0, 7, 10), /처음부터/);
    assert.strictEqual(disk.get('/r.bin').toString(), '0123456789');
  });
  await T('이름 바꾸기: 같은 이름은 거절, 고르면 덮어쓰기, 대소문자만, 자기 자신', async () => {
    for (const [n, d] of [['a.txt', 'A'], ['b.txt', 'B']]) await f.upload(localFile('x', d), '/' + n);
    await rejects(f.rename('/a.txt', '/b.txt'), /같은 이름의 파일이 이미/); assert.strictEqual(disk.get('/b.txt').toString(), 'B');
    await rejects(f.rename('/a.txt', '/한글 폴더', true), /같은 이름의 폴더가 이미/);
    await f.rename('/a.txt', '/b.txt', true); assert.strictEqual(disk.get('/b.txt').toString(), 'A'); assert.ok(!disk.get('/a.txt'));
    await f.rename('/b.txt', '/B.txt'); assert.ok(disk.get('/B.txt') && !disk.get('/b.txt')); await f.rename('/B.txt', '/B.txt'); assert.ok(disk.get('/B.txt'));
    await rejects(f.rename('/없음', '/z'), /없습니다/);
    assert.ok(!(await names('/')).some((n) => /rm-old/.test(n)));
  });
  await T('폴더 이름 바꾸기와 옮기기, 하위까지 지우기', async () => {
    await f.upload(localFile('x', 'deep'), '/한글 폴더/안쪽/깊은.txt');
    await f.rename('/한글 폴더', '/새 이름'); assert.strictEqual(disk.get('/새 이름/안쪽/깊은.txt').toString(), 'deep'); assert.ok(!disk.get('/한글 폴더/안쪽/깊은.txt'));
    assert.strictEqual((await f.list('/새 이름')).length, odd.length + 1);
    await rejects(f.list('/한글 폴더'), /파일이나 폴더가 없습니다/);
    await f.mkdir('/받는 곳'); await f.rename('/새 이름', '/받는 곳/새 이름'); assert.ok(disk.get('/받는 곳/새 이름/' + odd[1]));
    const ix = await f.index('/받는 곳'); const ps = ix.entries.map((x) => x.p + (x.d ? '/' : ''));
    assert.ok(ps.includes('/받는 곳/새 이름/안쪽/') && ps.includes('/받는 곳/새 이름/안쪽/깊은.txt'), ps.join('\n')); assert.strictEqual(new Set(ps).size, ps.length);
    await f.remove('/받는 곳', true); assert.ok(!disk.get('/받는 곳/새 이름/안쪽/깊은.txt')); assert.ok(disk.get('/r.bin'));
    await rejects(f.list('/받는 곳'), /파일이나 폴더가 없습니다/);
    await f.remove('/B.txt', false); assert.ok(!disk.get('/B.txt'));
    await rejects((async () => f.remove('/', true))(), /버킷|맨 위/); assert.ok(disk.get('/r.bin'));
  });
  await T('없는 기능은 분명히 알림', async () => {
    assert.strictEqual(f.canChmod, false); await rejects(f.chmod('/r.bin', 0o644), /권한.*없습니다/); await rejects(f.grep('/', { pattern: 'x' }), /찾을 수 없습니다/);
  });
  await T('전송 대기열: 폴더 올리고 내려받기, 같은 이름 · 이어받기', async () => {
    const d = path.join(TMP, 'tree-' + label); fs.mkdirSync(path.join(d, '안', '빈'), { recursive: true });
    fs.writeFileSync(path.join(d, '하나.txt'), '하나'); fs.writeFileSync(path.join(d, '안', '둘.bin'), crypto.randomBytes(200000));
    const name = path.basename(d);
    let { job } = await run(f, { direction: 'up', items: [item(d, true)], destDir: '/' }); assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(job.filesDone, 2);
    assert.ok(disk.dir(`/${name}/안/빈`));
    const back = path.join(TMP, 'back-' + label); fs.mkdirSync(back);
    ({ job } = await run(f, { direction: 'down', items: [{ path: '/' + name, name, isDir: true }], destDir: back })); assert.strictEqual(job.status, 'done', job.error);
    assert.ok(fs.readFileSync(path.join(back, name, '안', '둘.bin')).equals(fs.readFileSync(path.join(d, '안', '둘.bin')))); assert.ok(fs.existsSync(path.join(back, name, '안', '빈')));
    // 받다 만 파일 이어받기
    const two = path.join(back, name, '안', '둘.bin'); fs.truncateSync(two, 90000);
    ({ job } = await run(f, { direction: 'down', policy: 'resume', items: [{ path: `/${name}/안/둘.bin`, name: '둘.bin', size: 200000, mtime: 0 }], destDir: path.dirname(two) }));
    assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(job.resumed, 1); assert.ok(fs.readFileSync(two).equals(fs.readFileSync(path.join(d, '안', '둘.bin'))));
    // 저장소 쪽이 앞부분만 든 파일이면 이어 쓰지 않고 처음부터 온전히 올린다
    await f.upload(localFile('half', fs.readFileSync(two).subarray(0, 90000)), `/${name}/안/둘.bin`);
    ({ job } = await run(f, { direction: 'up', policy: 'resume', items: [item(two)], destDir: `/${name}/안` }));
    assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(job.resumed, 0); assert.ok(disk.get(`/${name}/안/둘.bin`).equals(fs.readFileSync(two)));
    // 물어볼 때도 "이어서" 를 권하지 않는다
    await f.upload(localFile('half', fs.readFileSync(two).subarray(0, 90000)), `/${name}/안/둘.bin`); let ask;
    ({ job } = await run(f, { direction: 'up', policy: 'ask', items: [item(two)], destDir: `/${name}/안` }, (ch, x, tm) => { if (ch === 'xfer:ask') { ask = x; tm.answer(x.askId, { action: 'resume' }); } }));
    assert.strictEqual(ask.canResume, false); assert.ok(disk.get(`/${name}/안/둘.bin`).equals(fs.readFileSync(two)));
    // 폴더 비교: 크기로만
    const r = await compare(f, d, '/' + name, { by: 'time' }); assert.strictEqual(r.by, 'size'); assert.deepStrictEqual(r.rows, []); assert.strictEqual(r.same, 2);
    fs.writeFileSync(path.join(d, '셋.txt'), '3'); const r2 = await compare(f, d, '/' + name, {}); assert.deepStrictEqual(r2.rows.map((x) => x.rel + x.kind), ['셋.txtl']);
    await f.remove('/' + name, true);
  });
  await T('열어서 고치기: 저장하면 올라가고, 그사이 바뀌면 묻는다. 되돌리기 보관', async () => {
    const sessions = new Map([['s1', f]]), notes = [], asks = [];
    const ed = new RemoteEdits({ sessions, send: (_c, n) => notes.push(n), alert() {}, ask: async (i) => { asks.push(i); return false; } });
    await f.upload(localFile('x', 'v1'), '/설정.txt'); const { local } = await ed.open('s1', '/설정.txt', 0, null);
    fs.writeFileSync(local, 'v2 고침'); assert.ok(await until(() => String(disk.get('/설정.txt')) === 'v2 고침')); await until(() => notes.length); await sleep(100); assert.strictEqual(asks.length, 0);
    await f.upload(localFile('x', 'zz 다름'), '/설정.txt'); // 같은 초, 다른 내용
    fs.writeFileSync(local, 'v3'); assert.ok(await until(() => asks.length === 1), '바뀐 것을 알아채지 못함'); assert.strictEqual(String(disk.get('/설정.txt')), 'zz 다름');
    ed.stopAll();
    const bk = new BackupStore({ dir: path.join(TMP, 'bk-' + label), seal: (s) => s, unseal: (s) => s });
    const b = await bk.capture(f, '/설정.txt', { reason: 'edit' }); await f.upload(localFile('x', '망침'), '/설정.txt'); await bk.restore(f, b.id); assert.strictEqual(String(disk.get('/설정.txt')), 'zz 다름');
    const other = { ...f, profile: { ...f.profile, bucket: '다른곳', basePath: '/다른곳' } }; await rejects(bk.restore(other, b.id), /다른 서버의 파일/);
    assert.deepStrictEqual(await bk.capture(f, '/없음', {}), { existed: false }); await f.remove('/설정.txt', false);
  });
}

(async () => {
  console.log('\n[서명 · XML · 열쇠]');
  await t('SigV4: AWS 가 공개한 시험값과 같음 (get-vanilla, S3 문서 예제 4개)', () => {
    const sig = (o) => V4.authorization(o).slice(-64), none = V4.sha256('');
    assert.strictEqual(V4.authorization({ method: 'GET', path: '/', headers: { Host: 'example.amazonaws.com', 'X-Amz-Date': '20150830T123600Z' }, bodyHash: none, region: 'us-east-1', service: 'service', key: 'AKIDEXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' }),
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
    const b = { region: 'us-east-1', service: 's3', key: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
    const h = (hash, more) => ({ host: 'examplebucket.s3.amazonaws.com', 'x-amz-date': '20130524T000000Z', 'x-amz-content-sha256': hash, ...more });
    assert.strictEqual(sig({ ...b, method: 'GET', path: '/test.txt', headers: h(none, { range: 'bytes=0-9' }), bodyHash: none }), 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    const body = V4.sha256('Welcome to Amazon S3.');
    assert.strictEqual(sig({ ...b, method: 'PUT', path: V4.encodePath('/test$file.text'), headers: h(body, { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' }), bodyHash: body }), '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
    assert.strictEqual(sig({ ...b, method: 'GET', path: '/', query: V4.queryString([['lifecycle', '']]), headers: h(none), bodyHash: none }), 'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
    assert.strictEqual(sig({ ...b, method: 'GET', path: '/', query: V4.queryString([['prefix', 'J'], ['max-keys', 2]]), headers: h(none), bodyHash: none }), '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
  });
  await t('XML: 외부 엔티티·DTD 거절, 이름 공간, 끊긴 응답', () => {
    for (const bad of ['<!DOCTYPE a [<!ENTITY x SYSTEM "file:///c:/windows/win.ini">]><a>&x;</a>', '<a><b></a>', '<a>', 'hello', '<a><b/>', '']) assert.throws(() => parseXml(bad), undefined, bad);
    const x = parseXml('<?xml version="1.0"?><z:a xmlns:z="DAV:" xmlns="u:1"><b q=">">1 &lt;&#44032;&unknown;</b><z:b><![CDATA[<x>]]></z:b></z:a>');
    assert.deepStrictEqual([x.ns, ...kids(x, 'b').map((k) => k.ns + k.text)], ['DAV:', 'u:11 <가&unknown;', 'DAV:<x>']); assert.strictEqual(kid(x, 'none'), undefined);
  });
  await t('serverKey: 예전 방식은 그대로, 버킷·주소가 다르면 다른 곳', () => {
    assert.strictEqual(serverKey({ protocol: 'ssh', host: 'H.com', port: 22, username: 'u' }), 'ssh|h.com|22|u'); assert.strictEqual(serverKey({ host: 'h' }), 'ssh|h|22|');
    assert.strictEqual(serverKey({ protocol: 'ftps', host: 'h', username: 'a', bucket: 'x', basePath: '/y' }), 'ftps|h|21|a');
    const ks = [s3prof(1), s3prof(1, { bucket: 'other' }), s3prof(1, { bucket: '' }), s3prof(1, { secure: true }), davprof(1), davprof(1, { basePath: '/dav2' })].map(serverKey); assert.strictEqual(new Set(ks).size, ks.length, ks.join());
  });
  await t('WWW-Authenticate 읽기: 한 줄에 여러 방식', () => {
    const c = challenges(['Basic realm="a, Digest b", charset="UTF-8", Digest realm="r\\"x", nonce="n", qop="auth"', 'Negotiate']);
    assert.deepStrictEqual(c.map((x) => x.scheme), ['basic', 'digest', 'negotiate']); assert.strictEqual(c[1].realm, 'r"x'); assert.strictEqual(c[0].realm, 'a, Digest b');
  });

  /* ================= S3 ================= */
  console.log('\n[S3]');
  const s3 = await startS3(2480, { page: 3, buckets: ['bucket', 'other'] });
  servers.push(s3); const B = s3.store.get('bucket');
  const s3disk = { get: (p) => (B.get(p.slice(1)) || {}).buf, dir: (p) => [...B.keys()].some((k) => k.startsWith(p.slice(1) + '/')) };
  const f = await opened(s3prof(2480));
  await common('S3', f, s3disk);
  const put = (k, d = 'x') => B.set(k, { buf: Buffer.from(d), mtime: Date.now(), etag: '"e"', headers: {} });

  await t('쪽 나눔: 목록이 여러 쪽이어도 모두, 표시 파일은 숨김', async () => {
    for (let i = 0; i < 10; i++) put(`many/${i}.txt`); for (let i = 0; i < 5; i++) put(`many/d${i}/x`); put('many/', '');
    const l = await f.list('/many'); assert.strictEqual(l.length, 15); assert.strictEqual(l.filter((x) => x.isDir).length, 5);
    await f.remove('/many', true); assert.ok(![...B.keys()].some((k) => k.startsWith('many')));
  });
  await t('경로로 쓸 수 없는 키: 다른 파일로 착각하지 않음', async () => {
    put('odd//b', '빈이름'); put('odd/b', '진짜b'); put('odd/../c', '점점'); put('odd/x\\y', '역슬래시'); put('odd/x/y', '슬래시'); put('odd/ctl\u0001.txt', '제어');
    const l = await f.list('/odd'); const bs = l.find((x) => x.name === 'x＼y'); assert.strictEqual((await f.readHead(bs.path, 99)).buf.toString(), '역슬래시');
    const sub = await f.list(l.find((x) => x.name === '(이름 없음)').path); assert.strictEqual((await f.readHead(sub[0].path, 99)).buf.toString(), '빈이름');
    assert.strictEqual((await f.readHead((await f.list(l.find((x) => x.name === '(..)').path))[0].path, 99)).buf.toString(), '점점');
    await f.remove(bs.path, false); assert.ok(B.has('odd/x/y') && !B.has('odd/x\\y'));
    await f.rename('/odd', '/odd2'); assert.ok(B.has('odd2//b') && B.has('odd2/../c') && B.has('odd2/ctl\u0001.txt')); await f.remove('/odd2', true); assert.ok(![...B.keys()].some((k) => k.startsWith('odd')));
  });
  await t('같은 이름의 파일과 폴더: 지우기는 고른 것만, 이름 바꾸기는 거절', async () => {
    put('dup', '파일'); put('dup/in', '안'); await rejects(f.rename('/dup', '/dup9'), /어느 쪽인지/);
    await f.remove('/dup', false); assert.ok(!B.has('dup') && B.has('dup/in')); await f.remove('/dup', true); assert.ok(!B.has('dup/in'));
  });
  await t('큰 파일: 조각으로 나눠 올리고(진행률 정확) 내용이 같음, 종류 표시', async () => {
    const big = crypto.randomBytes(20 * MB + 12345), src = localFile('큰 파일.html', big); let n = 0, max = 0;
    s3.log.length = 0; await f.upload(src, '/큰 파일.html', (x) => { n = x; max = Math.max(max, x); });
    assert.strictEqual(s3.log.filter((x) => /partNumber/.test(x)).length, 3); assert.strictEqual(n, big.length); assert.strictEqual(max, big.length); assert.strictEqual(sha(s3disk.get('/큰 파일.html')), sha(big));
    assert.strictEqual(B.get('큰 파일.html').headers['content-type'], 'text/html'); assert.strictEqual(s3.uploads.size, 0);
    await f.download('/큰 파일.html', path.join(TMP, 'big'), null, 0); assert.strictEqual(sha(fs.readFileSync(path.join(TMP, 'big'))), sha(big));
    await f.upload(localFile('딱', big.subarray(0, 8 * MB)), '/딱'); assert.strictEqual(s3disk.get('/딱').length, 8 * MB); await f.remove('/딱', false);
  });
  await t('잠깐의 오류(500·끊김)는 다시 보냄', async () => {
    let bad = 0; s3.fault = ({ q, fail, req }) => { if (q.partNumber !== '2' || bad >= 2) return false; bad++; if (bad === 1) fail(500, 'InternalError'); else req.socket.destroy(); return true; };
    let n = 0; await f.upload(path.join(TMP, 'big'), '/again', (x) => { n = x; }); s3.fault = null; assert.strictEqual(bad, 2); assert.strictEqual(n, fs.statSync(path.join(TMP, 'big')).size); assert.strictEqual(sha(s3disk.get('/again')), sha(fs.readFileSync(path.join(TMP, 'big'))));
  });
  await t('올리다 실패: 옛 파일 그대로, 조각은 지움', async () => {
    put('keep', '옛 내용'); s3.fault = ({ q, fail }) => q.partNumber === '3' && (fail(403, 'AccessDenied'), true);
    await rejects(f.upload(path.join(TMP, 'big'), '/keep'), /권한이 없습니다/); s3.fault = null; assert.strictEqual(String(s3disk.get('/keep')), '옛 내용'); assert.strictEqual(s3.uploads.size, 0);
    // 합치기가 200 으로 시작해 놓고 본문에 오류를 적는 경우
    s3.fault = ({ method, q, send }) => method === 'POST' && q.uploadId && (send(200, '<?xml version="1.0"?>\n\n<Error><Code>InternalError</Code><Message>x</Message></Error>'), true);
    await rejects(f.upload(path.join(TMP, 'big'), '/keep'), /InternalError/); s3.fault = null; assert.strictEqual(String(s3disk.get('/keep')), '옛 내용'); assert.strictEqual(s3.uploads.size, 0);
  });
  await t('조각도 못 지우면 남아 있을 수 있다고 알림', async () => {
    s3.fault = ({ method, q, fail }) => (q.partNumber === '1' || (method === 'DELETE' && q.uploadId)) && (fail(403, 'AccessDenied'), true);
    await rejects(f.upload(path.join(TMP, 'big'), '/keep'), /조각이 저장소에 남아/); s3.fault = null; s3.uploads.clear();
  });
  await t('합쳐졌는데 답을 못 받은 경우: 성공으로 알아봄', async () => {
    let step = 0; s3.fault = ({ method, q, req, res }) => { if (method !== 'POST' || !q.uploadId || step++) return false; res.end = () => { req.socket.destroy(); }; return false; };
    await f.upload(path.join(TMP, 'big'), '/lost'); s3.fault = null; assert.ok(step >= 2); assert.strictEqual(sha(s3disk.get('/lost')), sha(fs.readFileSync(path.join(TMP, 'big'))));
  });
  await t('취소: 바로 멈추고, 반쪽 파일도 조각도 남지 않고, 다음 작업은 된다', async () => {
    const hold = []; s3.fault = ({ q, res }) => q.partNumber && (hold.push(res), true);
    const r = run(f, { direction: 'up', items: [item(path.join(TMP, 'big'))], destDir: '/' }, (ch, x, tm) => { if (ch === 'xfer:update' && hold.length >= 2 && x.status === 'running' && !tm.done) { tm.done = 1; tm.cancel(x.id); } });
    const t0 = Date.now(); assert.ok(await until(() => hold.length >= 2)); const tick = setInterval(() => {}, 50); const { job, tm } = await Promise.race([r, (async () => { await sleep(300); })().then(() => null)]) || { job: null };
    clearInterval(tick); let j = job; if (!j) { s3.fault = null; } // 진행 알림이 없으면 아래에서 직접 취소
    if (!j) { f.abortTransfers(); j = (await r).job; }
    assert.ok(['cancelled', 'error'].includes(j.status), j.status); assert.ok(Date.now() - t0 < 20000); s3.fault = null; assert.ok(!B.has('big')); assert.strictEqual(s3.uploads.size, 0); void tm;
    await f.upload(localFile('x', '다음'), '/after'); assert.strictEqual(String(s3disk.get('/after')), '다음');
  });
  await t('전송 목록의 취소', async () => {
    s3.fault = ({ q }) => !!q.partNumber; // 조각에 답하지 않는다
    let ref; const done = run(f, { direction: 'up', items: [item(path.join(TMP, 'big'))], destDir: '/' }, (_c, _x, tm) => { ref = tm; });
    assert.ok(await until(() => s3.uploads.size === 1 && ref)); await sleep(100); ref.cancel(ref.list()[0].id); const { job } = await done; s3.fault = null;
    assert.strictEqual(job.status, 'cancelled'); assert.ok(!B.has('big')); assert.strictEqual(s3.uploads.size, 0);
  });
  await t('받는 중 끊기면 오류 (짧은 파일을 성공으로 보지 않음)', async () => {
    s3.fault = ({ method, key, res, req }) => { if (method !== 'GET' || key !== 'again') return false; res.writeHead(200, { 'content-length': 5 * MB }); res.write(Buffer.alloc(MB)); setTimeout(() => req.socket.destroy(), 30); return true; };
    await rejects(f.download('/again', path.join(TMP, 'cut'), null, 0), /끊겼습니다/);
    const { job } = await run(f, { direction: 'relay', srcFs: f, items: [{ path: '/again', name: 'again', size: 5 * MB }], destDir: '/relay' }); s3.fault = null;
    assert.strictEqual(job.status, 'error'); assert.ok(!B.has('relay/again'));
  });
  await t('끝까지 못 읽은 원본으로는 만들지 않음', async () => { await rejects(f.writeFrom(Readable.from([Buffer.from('짧음')]), '/short', 0, 0, 1000), /끝까지 읽지 못/); assert.ok(!B.has('short')); });
  await t('폴더 이름 바꾸기 중 실패: 원래 폴더 그대로, 복사본은 치움', async () => {
    for (let i = 0; i < 8; i++) put(`src/${i}`, String(i)); s3.fault = ({ req, key, fail }) => req.headers['x-amz-copy-source'] && key.endsWith('/5') && (fail(403, 'AccessDenied'), true);
    const e = await rejects(f.rename('/src', '/dst'), /원래 폴더는 그대로/); assert.ok(!/남아 있습니다/.test(e.message)); assert.ok(![...B.keys()].some((k) => k.startsWith('dst'))); assert.strictEqual([...B.keys()].filter((k) => k.startsWith('src/')).length, 8);
    s3.fault = ({ method, q, req, fail, key }) => (('delete' in q) || (method === 'PUT' && key.endsWith('/5') && req.headers['x-amz-copy-source'])) && (fail(403, 'AccessDenied'), true); await rejects(f.rename('/src', '/dst'), /새 이름 쪽\(\/dst\)에 복사하다 만/);
    s3.fault = null; await f.remove('/dst', true); s3.fault = ({ q, fail }) => ('delete' in q) && (fail(403, 'AccessDenied'), true); await rejects(f.rename('/src', '/dst'), /모두 복사했지만.*두 곳에/s); s3.fault = null; assert.strictEqual([...B.keys()].filter((k) => k.startsWith('dst/')).length, 8);
    await f.remove('/src', true); await f.remove('/dst', true);
  });
  await t('한꺼번에 지우기를 모르는 저장소 · 일부만 지워짐', async () => {
    for (let i = 0; i < 5; i++) put(`del/${i}`); s3.fault = ({ q, send }) => ('delete' in q) && (send(200, '<DeleteResult><Error><Key>del/1</Key><Code>AccessDenied</Code></Error></DeleteResult>'), true); await rejects(f.remove('/del', true), /1개를 지우지 못했습니다.*del\/1/);
    s3.fault = ({ q, fail }) => ('delete' in q) && (fail(501, 'NotImplemented'), true); await f.remove('/del', true); s3.fault = null; assert.ok(![...B.keys()].some((k) => k.startsWith('del/'))); f.noBatch = false;
  });
  await t('5GB 넘는 파일의 이름 바꾸기 (한도를 줄여 확인): 조각으로 복사, 파일 정보 유지', async () => {
    const small = await startS3(2481, { minPart: 1 }), g = await opened(s3prof(2481)); g.copyMax = 1000; const d = crypto.randomBytes(3500);
    small.store.get('bucket').set('원본', { buf: d, mtime: Date.now(), etag: '"x"', headers: { 'content-type': 'image/png', 'x-amz-meta-a': 'b' } }); await g.rename('/원본', '/사본');
    const v = small.store.get('bucket').get('사본'); assert.ok(v.buf.equals(d)); assert.strictEqual(v.headers['x-amz-meta-a'], 'b'); assert.strictEqual(v.headers['content-type'], 'image/png'); assert.strictEqual(small.uploads.size, 0); g.close(); await small.close();
  });
  await t('버킷을 비우면 버킷이 맨 위 폴더로, 버킷 자체는 바꾸지 않음', async () => {
    const g = await opened(s3prof(2480, { bucket: '' })); assert.deepStrictEqual((await g.list('/')).map((x) => x.name + x.isDir), ['buckettrue', 'othertrue']);
    await g.upload(localFile('x', '다른 버킷'), '/other/폴더/a.txt'); assert.strictEqual(String(s3.store.get('other').get('폴더/a.txt').buf), '다른 버킷'); assert.ok(!B.has('폴더/a.txt'));
    await g.rename('/other/폴더/a.txt', '/bucket/옮김.txt'); assert.ok(B.has('옮김.txt') && !s3.store.get('other').has('폴더/a.txt')); assert.deepStrictEqual(await g.list('/other/폴더'), []);
    await rejects(g.mkdir('/newbucket'), /버킷은 여기서/); await rejects(g.remove('/other', true), /버킷은 여기서/); await rejects(g.rename('/other', '/o2'), /버킷은 여기서/); await rejects(g.upload(localFile('x', 'y'), '/loose.txt'), /버킷은 여기서/);
    assert.ok((await g.index('/')).entries.some((x) => x.p === '/bucket/옮김.txt')); assert.strictEqual(await g.statFile('/other'), null); g.close();
  });
  await t('버킷 분리: 다른 버킷 연결로는 고친 파일이 올라가지 않음', async () => {
    const g = await opened(s3prof(2480, { bucket: 'other' })), sessions = new Map([['a', f]]), notes = [];
    put('같은이름.txt', '버킷1'); s3.store.get('other').set('같은이름.txt', { buf: Buffer.from('버킷2'), mtime: Date.now(), etag: '"q"', headers: {} });
    const ed = new RemoteEdits({ sessions, send: (_c, n) => notes.push(n), alert() {}, ask: async () => true }); const { local } = await ed.open('a', '/같은이름.txt', 0, null);
    sessions.delete('a'); sessions.set('b', g); ed.onOpened('b'); fs.writeFileSync(local, '고침'); assert.ok(await until(() => notes.some((n) => /아직 서버에 올리지 못/.test(n.text)))); assert.strictEqual(String(s3.store.get('other').get('같은이름.txt').buf), '버킷2');
    sessions.set('c', f); ed.onOpened('c'); assert.ok(await until(() => String(s3disk.get('/같은이름.txt')) === '고침')); await sleep(100); ed.stopAll(); g.close();
  });
  await t('로그인 오류와 안내: 틀린 키, 비밀번호 후보, 없는 버킷, 목록 권한', async () => {
    let e = await rejects(opened(s3prof(2480, { password: '틀림' })), /로그인 실패: 비밀 키가 맞지/); assert.ok(!e.message.includes('틀림') && /액세스 키와 비밀 키를/.test(withHint(e.message)));
    await rejects(opened(s3prof(2480, { username: 'NOPE' })), /등록되지 않은 액세스 키/); await rejects(opened(s3prof(2480, { password: '' })), /로그인 실패/);
    e = await rejects(opened(s3prof(2480, { bucket: 'nobucket' })), /버킷이 없습니다: nobucket/); assert.ok(/철자/.test(withHint(e.message)));
    let used; const c = createRemoteFS({ ...s3prof(2480), candidates: [{ key: 'list:1', password: 'x' }, { key: 'list:2', password: SECRET + ' ' }] }, { onAuth: (_p, k) => { used = k.key; } }); await c.open(); assert.strictEqual(used, 'list:2'); c.close();
    s3.fault = ({ key, q, fail }) => !key && !String(q.prefix || '').startsWith('나만/') && (fail(403, 'AccessDenied'), true); put('나만/a', '1');
    e = await rejects(opened(s3prof(2480, { bucket: '' })), /버킷 목록을 볼 수 없습니다/); assert.ok(/버킷 이름을 적으면/.test(withHint(e.message))); await rejects(opened(s3prof(2480)), /권한이 없습니다/);
    const g = createRemoteFS(s3prof(2480, { remoteDir: '/나만' })); assert.strictEqual(await g.open(), '/나만'); assert.strictEqual((await g.list('/나만')).length, 1); s3.fault = null; g.close();
  });
  await t('지역이 다르면 맞는 지역을 알려 주고, 다른 주소로 따라가지 않음', async () => {
    const seoul = await startS3(2482, { region: 'ap-northeast-2' }); let e = await rejects(opened(s3prof(2482)), /지역\(region\)이 맞지 않습니다.*"ap-northeast-2"/); assert.ok(/지역을 위에 적힌 값으로/.test(withHint(e.message)));
    const g = await opened(s3prof(2482, { region: 'ap-northeast-2' })); g.close();
    let leaked = 0; const trap = http.createServer((q, r) => { leaked++; r.end(); }); await new Promise((r) => trap.listen(2483, '127.0.0.1', r));
    s3.fault = ({ fail }) => { fail(301, 'PermanentRedirect', '<Endpoint>x</Endpoint>', { location: 'http://127.0.0.1:2483/', 'x-amz-bucket-region': 'eu-west-1' }); return true; }; await rejects(opened(s3prof(2480)), /"eu-west-1"/);
    s3.fault = ({ fail }) => { fail(307, 'TemporaryRedirect', '', { location: 'http://127.0.0.1:2483/' }); return true; }; await rejects(opened(s3prof(2480)), /다른 주소로 돌려보냈습니다/); s3.fault = null; assert.strictEqual(leaked, 0); trap.close(); await seoul.close();
  });
  await t('버킷을 주소 앞에 붙이는 방식 (AWS 기본)', async () => {
    const v = await startS3(2481, { host: 's3.test' }), g = createRemoteFS(s3prof(2481, { host: 's3.test', pathStyle: false }), {}); const req = g.http.request.bind(g.http), hosts = new Set(); g.http.request = (o) => { hosts.add(o.host); return req({ ...o, host: '127.0.0.1' }); };
    await g.open(); await g.upload(localFile('x', 'vh'), '/한 글.txt'); assert.strictEqual(String(v.store.get('bucket').get('한 글.txt').buf), 'vh'); await g.rename('/한 글.txt', '/두 글.txt'); assert.ok(v.store.get('bucket').has('두 글.txt')); assert.deepStrictEqual([...hosts], ['bucket.s3.test']); assert.ok(v.log.every((x) => !/bucket\/bucket/.test(x)));
    assert.strictEqual(g.pathStyle('a.b'), false); g.http.secure = true; assert.strictEqual(g.pathStyle('a.b'), true); g.close(); await v.close();
  });
  await t('https: 인증서 검증, 끄는 것은 그 연결에만', async () => {
    const v = await startS3(2481, { tls }), P = s3prof(2481, { secure: true }); const e = await rejects(opened(P), /TLS 인증서 검증 실패/); assert.ok(/사내에서/.test(withHint(e.message)));
    const g = await opened({ ...P, ftpsInsecure: true }); await g.upload(localFile('x', 'tls'), '/t'); await rejects(opened(P), /TLS 인증서 검증 실패/); assert.strictEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined);
    await rejects(opened(s3prof(2481)), /./); await rejects(opened(s3prof(2480, { secure: true })), /https 로 답하지 않습니다/); g.close(); await v.close(); await rejects(opened(P), /연결 거부됨/);
  });
  await t('비밀 키가 요청 어디에도 그대로 나가지 않음', () => { const all = JSON.stringify([s3.log, s3.headers]); assert.ok(!all.includes(SECRET) && !all.includes(encodeURIComponent(SECRET))); });

  /* ================= WebDAV ================= */
  console.log('\n[WebDAV]');
  const dav = await startDav(2484), dg = await startDav(2485, { auth: 'digest', both: true, nonceUses: 7 });
  servers.push(dav, dg); const davDisk = (s) => ({ get: (p) => s.files.get(p) || undefined, dir: (p) => s.files.get(p) === null });
  const w = await opened(davprof(2484)), d = await opened(davprof(2485));
  await common('WebDAV Basic', w, davDisk(dav));
  await common('WebDAV Digest', d, davDisk(dg));
  await t('Digest 서버에는 비밀번호를 그대로 보내지 않음, Basic 은 요구받은 뒤에만', () => {
    assert.ok(!dg.headers.some((h) => /^Basic/.test(h.authorization || ''))); assert.ok(!dav.headers[0].authorization);
    assert.ok(!JSON.stringify([dav.log, dg.log]).includes('비밀 번호'));
  });
  await t('Digest 다른 꼴: SHA-256, MD5-sess, 옛 방식(qop 없음)', async () => {
    for (const o of [{ algorithm: 'SHA-256' }, { algorithm: 'MD5-sess' }, { noQop: true }]) { const s = await startDav(2486, { auth: 'digest', ...o }), g = await opened(davprof(2486)); await g.upload(localFile('x', 'ok'), '/한글.txt'); assert.strictEqual(String(s.files.get('/한글.txt')), 'ok', JSON.stringify(o)); g.close(); await s.close(); }
  });
  await t('틀린 비밀번호 · 후보 · 지원하지 않는 로그인 방식', async () => {
    for (const port of [2484, 2485]) {
      await rejects(opened(davprof(port, { password: 'x' })), /로그인 실패/); await rejects(opened(davprof(port, { username: '', password: '' })), /로그인 실패/); let used;
      const g = createRemoteFS({ ...davprof(port), candidates: [{ key: 'list:1', password: 'x' }, { key: 'list:2', password: DAVPASS }] }, { onAuth: (_p, k) => { used = k.key; } }); await g.open(); assert.strictEqual(used, 'list:2'); g.close();
    }
    const s = await startDav(2486, { ntlm: true }); await rejects(opened(davprof(2486)), /negotiate, ntlm.*지원하지 않습니다/); await s.close();
  });
  await t('주소가 틀림: 폴더 없음, WebDAV 아님', async () => { await rejects(opened(davprof(2484, { basePath: '/dav/없음' })), /주소에 적은 폴더가 없습니다/); await rejects(opened(davprof(2484, { basePath: '/web' })), /WebDAV 서버가 아닌 곳/); });
  await t('시작 주소 아래만 보고, 한글이 든 주소도 됨', async () => { dav.put('/한 글/안/a.txt', 'A'); const g = await opened(davprof(2484, { basePath: '/dav/한 글' })); assert.deepStrictEqual((await g.list('/')).map((x) => x.path), ['/안']); await g.rename('/안/a.txt', '/b.txt'); assert.ok(dav.files.has('/한 글/b.txt')); g.close(); });
  await t('서버마다 다른 답: 크기·날짜 없음, 전체 주소, 앞단이 바꾼 경로, 범위를 모름, / 붙이라는 안내', async () => {
    const s = await startDav(2486, { auth: 'none', noSize: true, noDate: true, hrefHost: 'inner.example:8080', noRange: true, slashRedirect: true }); s.put('/폴더/파일.txt', '0123456789'); s.put('/폴더/빈폴더', null);
    const g = await opened(davprof(2486, { username: '', password: '' })); let l = await g.list('/폴더'); assert.deepStrictEqual(l.map((x) => [x.name, x.isDir, x.size, x.mtime]).sort(), [['빈폴더', true, 0, 0], ['파일.txt', false, 10, 0]]);
    assert.deepStrictEqual(await g.list('/폴더/빈폴더'), []); assert.strictEqual((await g.statFile('/폴더/파일.txt')).size, 10); await g.xmkdir('/폴더'); assert.strictEqual((await g.readRange('/폴더/파일.txt', 3, 2)).toString(), '34'); const h = await g.readHead('/폴더/파일.txt', 3); assert.deepStrictEqual([h.buf.toString(), h.size], ['012', 10]);
    const out = path.join(TMP, 'nr'); fs.writeFileSync(out, '0123'); await g.download('/폴더/파일.txt', out, null, 0, 4); assert.strictEqual(fs.readFileSync(out, 'utf8'), '0123456789');
    s.opts.hrefBase = '/inner/files'; l = await g.list('/폴더'); assert.deepStrictEqual(l.map((x) => x.name).sort(), ['빈폴더', '파일.txt']); assert.strictEqual((await g.readHead('/폴더/파일.txt', 99)).buf.toString(), '0123456789'); assert.deepStrictEqual(await g.list('/폴더/빈폴더'), []); g.close(); await s.close();
  });
  await t('다른 주소로 돌려보내면 비밀번호를 보내지 않고 멈춤', async () => {
    let got = []; const trap = http.createServer((q, r) => { got.push(q.headers); r.end(); }); await new Promise((r) => trap.listen(2487, '127.0.0.1', r));
    dav.fault = ({ req, send }) => { if (!req.headers.authorization) return false; send(302, '', { location: 'http://127.0.0.1:2487/dav/?token=abc' }); return true; }; const e = await rejects(opened(davprof(2484)), /돌려보냈습니다: http:\/\/127\.0\.0\.1:2487\/dav\//); assert.ok(!/token/.test(e.message)); dav.fault = null; assert.deepStrictEqual(got, []); trap.close();
  });
  await t('취소: 올리기와 받기', async () => {
    let ref, go = 0; dav.fault = ({ req }) => { if (req.method !== 'PUT') return false; go++; req.on('data', () => {}); return true; };
    const done = run(w, { direction: 'up', items: [item(path.join(TMP, 'big'))], destDir: '/' }, (_c, _x, tm) => { ref = tm; }); assert.ok(await until(() => go)); ref.cancel(ref.list()[0].id); assert.strictEqual((await done).job.status, 'cancelled'); dav.fault = null;
    dav.put('/slow', Buffer.alloc(100)); dav.fault = ({ req, res }) => { if (req.method !== 'GET') return false; res.writeHead(200, { 'content-length': 100 }); res.write('abc'); go = 9; return true; }; const p = w.download('/slow', path.join(TMP, 'slow'), null, 0); await until(() => go === 9); await sleep(50); w.abortTransfers(); await rejects(p, /^cancelled$/); dav.fault = null; assert.ok((await w.list('/')).length);
  });
  await t('잠김·공간 부족·일부 실패를 알림', async () => {
    dav.put('/lock.txt', 'x'); const once = (m, st, body = '') => { dav.fault = ({ req, send }) => req.method === m && (req.resume(), send(st, body, { 'content-type': 'application/xml' }), true); };
    once('PUT', 423); assert.ok(/닫은 뒤/.test(withHint((await rejects(w.upload(localFile('x', 'y'), '/lock.txt'), /잠긴 파일/)).message))); once('PUT', 507); await rejects(w.upload(localFile('x', 'y'), '/lock.txt'), /저장 공간/); once('PUT', 403); await rejects(w.upload(localFile('x', 'y'), '/lock.txt'), /권한이 없습니다/);
    once('DELETE', 207, '<D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/d/%ED%95%9C.txt</D:href><D:status>HTTP/1.1 423 Locked</D:status></D:response></D:multistatus>'); await rejects(w.remove('/lock.txt', false), /일부만 처리됐습니다 \(1개 실패\).*한\.txt/); dav.fault = null; assert.ok(dav.files.has('/lock.txt'));
  });
  await t('큰 파일을 표(nonce)가 만료된 뒤에 올려도 됨', async () => { for (let i = 0; i < 3; i++) await d.upload(path.join(TMP, 'big'), '/big' + i); assert.strictEqual(sha(dg.files.get('/big2')), sha(fs.readFileSync(path.join(TMP, 'big')))); });

  /* ================= 서버 간 전송 ================= */
  console.log('\n[서버 간 전송]');
  const root = path.join(TMP, 'sftp'); fs.mkdirSync(path.join(root, '보낼 폴더', '안'), { recursive: true }); fs.writeFileSync(path.join(root, '보낼 폴더', '큰.bin'), fs.readFileSync(path.join(TMP, 'big'))); fs.writeFileSync(path.join(root, '보낼 폴더', '안', '글.txt'), '안녕'); fs.writeFileSync(path.join(root, '보낼 폴더', '빈.txt'), '');
  startServer(2489, 'utf8', root, {}); const sftp = createRemoteFS({ protocol: 'ssh', host: '127.0.0.1', port: 2489, username: 'test', password: '테스트pw', encoding: 'utf8' }, { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true }); await sftp.open();
  const bigSha = sha(fs.readFileSync(path.join(TMP, 'big'))), relay = (from, to, p, dest = '/', isDir = true, more = {}) => run(to, { direction: 'relay', srcFs: from, items: [{ path: p, name: path.posix.basename(p), isDir, ...more }], destDir: dest });
  await t('SFTP → S3 폴더째', async () => { const { job } = await relay(sftp, f, '/보낼 폴더'); assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(sha(s3disk.get('/보낼 폴더/큰.bin')), bigSha); assert.strictEqual(String(s3disk.get('/보낼 폴더/안/글.txt')), '안녕'); assert.strictEqual(s3disk.get('/보낼 폴더/빈.txt').length, 0); assert.strictEqual(s3.uploads.size, 0); });
  await t('S3 → WebDAV, WebDAV → SFTP, S3 → S3 다른 버킷', async () => {
    let { job } = await relay(f, d, '/보낼 폴더'); assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(sha(dg.files.get('/보낼 폴더/큰.bin')), bigSha); assert.strictEqual(dg.files.get('/보낼 폴더/빈.txt').length, 0);
    fs.mkdirSync(path.join(root, '받음')); ({ job } = await relay(d, sftp, '/보낼 폴더', '/받음')); assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(sha(fs.readFileSync(path.join(root, '받음', '보낼 폴더', '큰.bin'))), bigSha);
    const g = await opened(s3prof(2480, { bucket: 'other' })); ({ job } = await relay(f, g, '/보낼 폴더')); assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(sha(s3.store.get('other').get('보낼 폴더/큰.bin').buf), bigSha); g.close();
  });
  await t('읽기는 누구나 되는 WebDAV 로 보내기: 첫 파일부터 로그인해서', async () => {
    for (const auth of ['basic', 'digest']) { const s = await startDav(2486, { auth, openRead: true }), g = await opened(davprof(2486)); const { job } = await relay(f, g, '/보낼 폴더/큰.bin', '/', false, { size: fs.statSync(path.join(TMP, 'big')).size }); assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(sha(s.files.get('/큰.bin')), bigSha); g.close(); await s.close(); }
  });
  await t('S3 로 보내다 취소: 반쪽 파일도 조각도 없음', async () => {
    s3.fault = ({ q }) => !!q.partNumber; let ref; const done = run(f, { direction: 'relay', srcFs: sftp, items: [{ path: '/보낼 폴더/큰.bin', name: '취소.bin', size: fs.statSync(path.join(TMP, 'big')).size }], destDir: '/' }, (_c, _x, tm) => { ref = tm; });
    assert.ok(await until(() => s3.uploads.size === 1), JSON.stringify([[...s3.uploads].map(([id, u]) => [id, u.key, u.parts.size]), ref && ref.list()[0]])); await sleep(100); ref.cancel(ref.list()[0].id); assert.strictEqual((await done).job.status, 'cancelled'); s3.fault = null; assert.ok(!B.has('취소.bin')); assert.strictEqual(s3.uploads.size, 0);
  });
  await t('끊긴 서버 간 전송 다시 하기: 이어 쓰지 않고 처음부터', async () => {
    const size = fs.statSync(path.join(TMP, 'big')).size; put('다시.bin', fs.readFileSync(path.join(TMP, 'big')).subarray(0, 3 * MB)); fs.copyFileSync(path.join(TMP, 'big'), path.join(root, '다시.bin'));
    const { job } = await run(f, { direction: 'relay', srcFs: sftp, policy: 'resume', items: [{ path: '/다시.bin', name: '다시.bin', size }], destDir: '/' }); assert.strictEqual(job.status, 'done', job.error); assert.strictEqual(job.resumed, 0); assert.strictEqual(sha(s3disk.get('/다시.bin')), bigSha);
  });

  sftp.close(); for (const x of [f, w, d]) x.close();
  await sleep(200);
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n통과 ${pass}, 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
process.on('unhandledRejection', (e) => { console.log('처리하지 않은 오류:', e); fail++; });
