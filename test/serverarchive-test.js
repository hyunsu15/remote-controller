'use strict';
/** 서버 안에서 압축하기·풀기 (main/serverarchive.js): SSH 서버 흉내에서 진짜 sh · tar · unzip 으로 */
require('../src/main/ssh2-patch');
const assert = require('assert'), os = require('os'), path = require('path'), fs = require('fs'), zlib = require('zlib'), { execFileSync } = require('child_process');
const { startServer } = require('./sftp-server');
const { createRemoteFS } = require('../src/main/remotefs');
const { KnownHosts } = require('../src/main/ssh');
const S = require('../src/main/serverarchive'), L = require('../src/main/localarchive');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-sarc-')), Z7 = path.join(__dirname, '../node_modules/electron-winstaller/vendor/7z-x64.exe').replace(/\\/g, '/');
let n = 0, bad = 0, port = 2720, seq = 0;
const only = process.argv[2];
const t = async (name, fn) => { if (only && !name.includes(only)) return; try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
const job = () => { const c = new AbortController(), j = { signal: c.signal, stopped: () => c.signal.aborted, tell: (p) => { j.last = p; }, hold: (fn) => { j.end = fn; if (j.onHold) j.onHold(); }, stop: () => { c.abort(); if (j.end) j.end(); } }; return j; };
const tree = (d, pre = '') => Object.assign({}, ...fs.readdirSync(d, { withFileTypes: true }).map((x) => (x.isDirectory() ? { [pre + x.name + '/']: null, ...tree(path.join(d, x.name), pre + x.name + '/') } : { [pre + x.name]: fs.readFileSync(path.join(d, x.name)).toString('latin1') })));
const put = (d, files) => { for (const [k, v] of Object.entries(files)) { const p = path.join(d, k); if (v === null) fs.mkdirSync(p, { recursive: true }); else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); } } };
const fails = async (p, re) => { let e = null; try { await p; } catch (x) { e = x; } assert(e && re.test(e.message), `예상: ${re}\n실제: ${e ? e.message : '오류 없음'}`); };
/** 서버에만 있는 프로그램: zip 은 파이썬으로, 7z 은 시험용 7-Zip 으로 */
const bin = path.join(TMP, 'bin'); fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'zip'), '#!/bin/sh\nwhile :; do case $1 in -*) shift;; *) break;; esac; done\no=$1; shift; exec python -m zipfile -c "$o" "$@"\n'); fs.writeFileSync(path.join(bin, '7z'), `#!/bin/sh\nexec "${Z7}" "$@"\n`); fs.writeFileSync(path.join(bin, 'python3'), '#!/bin/sh\nexec python "$@"\n');
// 리눅스에서는 있는 그대로 쓴다
const with_ = process.platform !== 'win32' ? {} : { PATH: bin + path.delimiter + process.env.PATH };
async function make(opts = { sh: { env: with_ } }, encd = 'utf8') {
  const p = ++port, root = path.join(TMP, 's' + ++seq); fs.mkdirSync(root); const srv = startServer(p, encd, root, opts);
  const f = createRemoteFS({ name: '시험', host: '127.0.0.1', port: p, username: 'test', encoding: encd === 'utf8' ? 'auto' : encd, candidates: [{ key: null, password: '테스트pw' }] }, { knownHosts: new KnownHosts(path.join(TMP, 'k.json')), askHostKey: async () => true }); await f.open(); return { f, root, srv };
}
const SRC = { 'w/app/보고서.txt': '가나다', "w/app/it's 100% $HOME `x`.txt": 'q', 'w/app/빈 폴더/': null, 'w/app/깊은/곳/a.bin': require('crypto').randomBytes(300000), 'w/-rf.txt': 'dash', 'w/두 번째.txt': '2' };
const hid = (d) => fs.readdirSync(d).filter((x) => x.startsWith('.rm-arc'));

(async () => {
  const { f, root } = await make(), w = path.join(root, 'w'); put(root, SRC); const app = tree(path.join(w, 'app'));
  for (const x of ['백업.tar.gz', '백업.tar', '백업.zip']) await t(`${x}: 만들고 다시 풀면 그대로`, async () => {
    const r = await S.compress(f, { items: ['/w/app', '/w/-rf.txt', '/w/두 번째.txt'], dest: '/w', name: x }, job()); assert.deepEqual(r.paths, ['/w/' + x]); assert.equal(r.size, fs.statSync(path.join(w, x)).size);
    const e = await S.extract(f, { file: '/w/' + x, dest: '/w' }, job()), top = path.join(root, e.paths[0]); assert.equal(e.paths[0], x === '백업.tar.gz' ? '/w/백업' : e.paths[0]); assert.deepEqual(tree(path.join(top, 'app')), app); assert.equal(fs.readFileSync(path.join(top, '-rf.txt'), 'utf8'), 'dash'); assert.equal(fs.readFileSync(path.join(top, '두 번째.txt'), 'utf8'), '2'); assert.deepEqual(hid(w), []);
  });
  await t('두 번째부터는 (1), 있던 것은 그대로', async () => {
    fs.writeFileSync(path.join(w, '백업/두 번째.txt'), '고친 것'); const r = await S.extract(f, { file: '/w/백업.tar.gz', dest: '/w' }, job()); assert(/^\/w\/백업 \(\d\)$/.test(r.paths[0]), r.paths[0]); assert.equal(fs.readFileSync(path.join(w, '백업/두 번째.txt'), 'utf8'), '고친 것');
    assert.deepEqual((await S.compress(f, { items: ['/w/app'], dest: '/w', name: '백업.tar.gz' }, job())).paths, ['/w/백업 (1).tar.gz']);
    // 하나만 들어 있으면 한 겹 더 만들지 않고, 지금 폴더에 바로 풀기
    assert.deepEqual((await S.extract(f, { file: '/w/백업 (1).tar.gz', dest: '/w' }, job())).paths, ['/w/app (1)']); assert.deepEqual((await S.extract(f, { file: '/w/백업.tar.gz', dest: '/w', here: true }, job())).paths.sort(), ['/w/-rf (1).txt', '/w/app (2)', '/w/두 번째 (1).txt']);
  });
  await t('내 PC 에서 만든 것을 서버에서, 서버에서 만든 것을 내 PC 에서', async () => {
    const pc = path.join(TMP, 'pc'); fs.mkdirSync(pc); put(pc, SRC);
    for (const x of ['pc.zip', 'pc.tar.gz']) { await L.compress({ items: [path.join(pc, 'w', 'app')], dest: pc, name: x }, job()); fs.mkdirSync(path.join(root, x + 'd')); fs.copyFileSync(path.join(pc, x), path.join(root, x + 'd', x)); const r = await S.extract(f, { file: `/${x}d/${x}`, dest: `/${x}d` }, job()); assert.deepEqual(r.paths, [`/${x}d/app`]); assert.deepEqual(tree(path.join(root, x + 'd', 'app')), app); }
    for (const x of ['백업.zip', '백업.tar.gz', '백업.tar']) { const d = path.join(TMP, 'b' + x); fs.mkdirSync(d); const r = await L.extract({ file: path.join(w, x), dest: d }, job()); assert.deepEqual(tree(path.join(r.paths[0], 'app')), app, x); }
  });
  await t('bz2 · xz · 단일 gz · 7z, 이름에 [ ] 가 있는 zip', async () => {
    const d = path.join(root, 'k'); fs.mkdirSync(d); const has = await S.tools(f);
    for (const [x, c] of [['a.tar.bz2', 'bzip2'], ['a.tar.xz', 'xz']]) if (has.has(c)) { fs.writeFileSync(path.join(d, x), execFileSync('sh', ['-c', c + ' -c'], { input: fs.readFileSync(path.join(w, '백업 (1).tar.gz')).length && zlib.gunzipSync(fs.readFileSync(path.join(w, '백업 (1).tar.gz'))) })); const r = await S.extract(f, { file: '/k/' + x, dest: '/k' }, job()); assert.deepEqual(tree(path.join(root, r.paths[0])), app); } else console.log('    (시험 환경에 ' + c + ' 없음)');
    fs.writeFileSync(path.join(d, '로그 1.log.gz'), zlib.gzipSync('로그')); assert.deepEqual((await S.extract(f, { file: '/k/로그 1.log.gz', dest: '/k' }, job())).paths, ['/k/로그 1.log']);
    fs.copyFileSync(path.join(w, '백업.zip'), path.join(d, 'a[1].zip')); assert.deepEqual((await S.extract(f, { file: '/k/a[1].zip', dest: '/k' }, job())).paths, ['/k/a[1]']);
    if (process.platform === 'win32') { execFileSync(Z7, ['a', '-bd', path.join(d, 's.7z'), path.join(w, 'app')]); const r = await S.extract(f, { file: '/k/s.7z', dest: '/k' }, job()); assert.deepEqual(tree(path.join(root, r.paths[0])), app); }
    assert.deepEqual(hid(d), []);
  });
  await t('깨진 것 · 압축이 아닌 것 · 암호 zip: 알리고 아무것도 남기지 않음', async () => {
    const d = path.join(root, 'b'); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'no.tar.gz'), '그냥 글'); fs.writeFileSync(path.join(d, 'no.zip'), '그냥 글'); const g = fs.readFileSync(path.join(w, '백업.tar.gz')); fs.writeFileSync(path.join(d, 'cut.tar.gz'), g.subarray(0, 100000)); fs.writeFileSync(path.join(d, 'cut.gz'), g.subarray(0, 100000));
    for (const [x, re] of [['no.tar.gz', /깨졌/], ['no.zip', /깨졌|끊겨/], ['cut.tar.gz', /끊겨/], ['cut.gz', /끊겨/]]) await S.extract(f, { file: '/b/' + x, dest: '/b' }, job()).then(() => assert.fail(x + ' 가 풀림'), (e) => { assert(re.test(e.message) && !/\.\.\/s\./.test(e.message) && e.viaPc, `${x}\n예상: ${re}, 임시 이름 없이\n실제: ${e.message}`); });
    await L.compress({ items: [path.join(w, 'app')], dest: d, name: 'pw.zip', password: 'abc' }, job()); await fails(S.extract(f, { file: '/b/pw.zip', dest: '/b' }, job()), /암호가 걸린 zip/);
    await fails(S.extract(f, { file: '/b/없음.zip', dest: '/b' }, job()), /./); assert.deepEqual(fs.readdirSync(d).sort(), ['cut.gz', 'cut.tar.gz', 'no.tar.gz', 'no.zip', 'pw.zip']);
  });
  await t('윈도우에서 만든 옛 한글 zip: 이름이 살아 있고, 못 살리는 서버면 알림', async () => {
    const iconv = require('iconv-lite'), d = path.join(root, 'z'), nb = iconv.encode('옛 문서/똠방.txt', 'cp949'), h = Buffer.alloc(30), c = Buffer.alloc(46), e = Buffer.alloc(22); fs.mkdirSync(d);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x5a21, 12); h.writeUInt32LE(zlib.crc32('1'), 14); h.writeUInt32LE(1, 18); h.writeUInt32LE(1, 22); h.writeUInt16LE(nb.length, 26); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); h.copy(c, 8, 6, 28); c.writeUInt16LE(nb.length, 28);
    e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + nb.length, 12); e.writeUInt32LE(31 + nb.length, 16); fs.writeFileSync(path.join(d, 'o.zip'), Buffer.concat([h, nb, Buffer.from('1'), c, nb, e]));
    const r = await S.extract(f, { file: '/z/o.zip', dest: '/z' }, job()); assert.deepEqual([r.paths, r.garbled], [['/z/옛 문서'], false]); assert.deepEqual(tree(path.join(d, '옛 문서')), { '똠방.txt': '1' });
    if (f.arcTools.has('unzipO') || !f.arcTools.has('unzip')) return; f.arcTools.delete('python3'); const g = await S.extract(f, { file: '/z/o.zip', dest: '/z' }, job()); f.arcTools.add('python3'); assert.equal(g.garbled, true);
  });
  await t('푼 뒤에 바뀌었는지 (서버, 내 PC)', async () => {
    const M = require('../src/main/archivemark'), d = path.join(root, 'm'); put(d, { "app/it's.txt": '1', 'app/속/b.txt': '22' });
    for (const [side, get] of [['서버', () => M.server(f, ['/m/app'])], ['내 PC', () => M.pc([path.join(d, 'app')])]]) {
      const a = await get(); assert(a, side); assert.equal(await get(), a, side + ': 그대로면 같음'); fs.writeFileSync(path.join(d, 'app/속/b.txt'), '333'); const b = await get(); assert.notEqual(b, a, side + ': 고침'); fs.writeFileSync(path.join(d, 'app/속/c.txt'), ''); assert.notEqual(await get(), b, side + ': 넣음'); fs.rmSync(path.join(d, 'app/속/c.txt')); fs.writeFileSync(path.join(d, 'app/속/b.txt'), '22');
    }
    assert.equal(await M.pc([path.join(d, '없음')]), null); assert.equal(await M.server(f, ['/m/없음']), null);
  });
  await t('취소하면 서버의 명령도 멈추고 아무것도 남지 않음', async () => {
    const d = path.join(root, 'c'); fs.mkdirSync(d); const fd = fs.openSync(path.join(d, 'big'), 'w'), b = require('crypto').randomBytes(1e7); for (let i = 0; i < 15; i++) fs.writeSync(fd, b); fs.closeSync(fd);
    const j = job(); j.onHold = () => setTimeout(j.stop, 200); const sh = f._sh, outs = []; f._sh = async (...a) => { const r = await sh.apply(f, a); outs.push(r.out); return r; }; await fails(S.compress(f, { items: ['/c/big'], dest: '/c', name: 'x.tar.gz' }, j), /cancelled/); delete f._sh; assert(outs.some((x) => /^RMEND 1[2-9]\d$/m.test(x)), '신호를 받아 멈춰야 함: ' + outs.map((x) => x.trim()).join(' / ')); assert.deepEqual(fs.readdirSync(d), ['big']);
    await S.compress(f, { items: ['/c/big'], dest: '/c', name: 'x.tar' }, job()); fs.mkdirSync(path.join(d, 'o')); const k = job(); k.onHold = () => setTimeout(k.stop, 150); await S.extract(f, { file: '/c/x.tar', dest: '/c/o' }, k).then(() => console.log('    (취소하기 전에 끝남)'), (e) => { assert.equal(e.message, 'cancelled'); assert.deepEqual(fs.readdirSync(path.join(d, 'o')), []); });
  });
  await t('EUC-KR 서버에서도 한글 이름이 그대로', async () => {
    const e = await make({ sh: { env: with_ } }, 'euc-kr'); put(e.root, { 'app/a.txt': '1', 'app/b.txt': '2' }); const r = await S.compress(e.f, { items: ['/app'], dest: '/', name: '한글.tar.gz' }, job()); assert.deepEqual(r.paths, ['/한글.tar.gz']); assert(fs.existsSync(path.join(e.root, '한글.tar.gz'))); assert.deepEqual((await S.extract(e.f, { file: '/한글.tar.gz', dest: '/' }, job())).paths, ['/app (1)']); e.f.close();
  });
  await t('할 수 없는 서버: 명령 거부 · 다른 폴더를 보는 셸 · 프로그램 없음', async () => {
    const a = await make({ noExec: true }); put(a.root, { 'a.txt': '1' }); await fails(S.compress(a.f, { items: ['/a.txt'], dest: '/', name: 'a.tar.gz' }, job()), /명령을 실행할 수 없어/); a.f.close();
    const b = await make({ noExec: 'other' }); put(b.root, { 'a.txt': '1' }); fs.mkdirSync(b.root + '-other'); await fails(S.compress(b.f, { items: ['/a.txt'], dest: '/', name: 'a.tar.gz' }, job()), /파일이 보이는 곳이 달라/); assert.deepEqual([fs.readdirSync(b.root), fs.readdirSync(b.root + '-other')], [['a.txt'], []]); b.f.close();
    const c = await make({ sh: { env: { PATH: '/nowhere' } } }); put(c.root, { 'a.txt': '1', 'a.zip': 'x' }); c.f.arcTools = new Set(['tar', 'gzip', 'tarsafe']); await fails(S.compress(c.f, { items: ['/a.txt'], dest: '/', name: 'a.zip' }, job()), /tar\.gz 로 고르세요/); await fails(S.extract(c.f, { file: '/a.zip', dest: '/' }, job()), /unzip 프로그램이 없어/); c.f.close();
  });
  await t('폴더 밖을 가리키는 tar: 옛 tar 여도 쓰지 않음', async () => {
    const T = require('../src/main/tarfile'), d = path.join(root, 'v', 'in'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'e.tar'), Buffer.concat([T.header({ name: '../../나감.txt', size: 1, mtime: 0, mode: 0o644 }), Buffer.from('x'), Buffer.alloc(511), T.END]));
    await fails(S.extract(f, { file: '/v/in/e.tar', dest: '/v/in' }, job()), /./); f.arcTools.delete('tarsafe'); await fails(S.extract(f, { file: '/v/in/e.tar', dest: '/v/in' }, job()), /폴더 밖에/); f.arcTools.add('tarsafe'); assert.deepEqual([fs.readdirSync(path.join(root, 'v')), fs.readdirSync(d)], [['in'], ['e.tar']]);
  });
  f.close();
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }); } catch (_) { /* 임시 폴더 */ }
  console.log(`${bad ? '실패 ' + bad + '개, ' : ''}통과 ${n}개`);
  process.exit(bad ? 1 : 0);
})();
