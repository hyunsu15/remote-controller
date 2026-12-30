'use strict';
/** 내 PC 압축하기·풀기 (main/localarchive.js): 다른 프로그램이 만든 것을 풀고, 만든 것을 다른 프로그램으로 풀어 본다 */
const assert = require('assert'), os = require('os'), path = require('path'), fs = require('fs'), zlib = require('zlib'), { execFileSync, spawnSync } = require('child_process');
const iconv = require('iconv-lite');
const A = require('../src/main/localarchive'), N = require('../src/main/archivename'), T = require('../src/main/tarfile');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-arc-')), WIN = process.platform === 'win32';
const WTAR = 'C:\\Windows\\System32\\tar.exe', Z7 = path.join(__dirname, '../node_modules/electron-winstaller/vendor/7z-x64.exe');
let n = 0, bad = 0, seq = 0;
const only = process.argv[2];
const t = async (name, fn) => { if (only && !name.includes(only)) return; try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
const dir = () => { const d = path.join(TMP, 'd' + ++seq); fs.mkdirSync(d); return d; };
const job = (o = {}) => { const c = new AbortController(), j = { signal: c.signal, stopped: () => c.signal.aborted, stop: () => c.abort(), last: null, tell: (p) => { j.last = p; if (o.at && p.done >= o.at) c.abort(); } }; return j; };
/** 폴더 안 전부 { 이름: 내용 | null(폴더) } */
const tree = (d, pre = '') => Object.assign({}, ...fs.readdirSync(d, { withFileTypes: true }).map((x) => (x.isDirectory() ? { [pre + x.name + '/']: null, ...tree(path.join(d, x.name), pre + x.name + '/') } : { [pre + x.name]: fs.readFileSync(path.join(d, x.name)).toString('latin1') })));
const put = (d, files) => { for (const [k, v] of Object.entries(files)) { const p = path.join(d, k); if (v === null) fs.mkdirSync(p, { recursive: true }); else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); } } return d; };
const run = (cmd, args, cwd, input) => execFileSync(cmd, args, { cwd, input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1e9 });
const ex = (file, o = {}, j = job()) => A.extract({ file, dest: path.dirname(file), ...o }, j);
const pk = (d, items, name, o = {}, j = job()) => A.compress({ items: items.map((x) => path.join(d, x)), dest: d, name, ...o }, j);
const fails = async (p, re) => { let e = null; try { await p; } catch (x) { e = x; } assert(e && re.test(e.message), `예상: ${re}\n실제: ${e ? e.message : '오류 없음'}`); };
const left = (d) => fs.readdirSync(d).filter((x) => x.startsWith('.rm-arc'));

const LONG = '아주 긴 이름의 폴더입니다/'.repeat(5), big = require('crypto').randomBytes(700000);
const SRC = { 'app/보고서.txt': '가나다', 'app/😀 웃음.txt': 'emoji', 'app/똠방 é ü.txt': 'x', 'app/빈 폴더/': null, 'app/빈.txt': '', 'app/큰 것.bin': big, ['app/' + LONG + '끝.txt']: 'deep' };
const want = (() => { const d = put(dir(), SRC); return tree(d); })();
const zipName = (name, body, o = {}) => ({ name, body, ...o });
/** 이름 바이트를 마음대로 적은 zip (저장만) */
function rawZip(list, { over } = {}) {
  const L = [], C = []; let at = 0;
  for (const { name, body = '', flag = 0, attr = 0, host = 0 } of list) {
    const nb = Buffer.isBuffer(name) ? name : Buffer.from(name), b = Buffer.from(body), crc = zlib.crc32(b), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(flag, 6); h.writeUInt16LE(0x5a21, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(b.length, 18); h.writeUInt32LE(over || b.length, 22); h.writeUInt16LE(nb.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20 | (host << 8), 4); c.writeUInt16LE(20, 6); h.copy(c, 8, 6, 28); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(attr >>> 0, 38); c.writeUInt32LE(at, 42);
    L.push(h, nb, b); C.push(c, nb); at += 30 + nb.length + b.length;
  }
  const cd = Buffer.concat(C), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(list.length, 8); e.writeUInt16LE(list.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...L, cd, e]);
}
const rawTar = (list) => Buffer.concat([...list.flatMap(({ name, body = '', isDir, link }) => { const b = Buffer.from(body); return [T.header({ name, isDir, link, size: b.length, mtime: 1.6e12, mode: 0o644 }), b, Buffer.alloc(T.pad(b.length))]; }), T.END]);

/** Windows 의 tar 는 그 윈도우의 글자표(한국어 949)에 있는 이름만 안다. GitHub 의 영어 윈도우에서는 한글 이름을 못 읽는다 */
const KO = !WIN || /^(949|65001)$/.test((/ACP\s+REG_SZ\s+(\S+)/.exec(String(require('child_process').execFileSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP']))) || [])[1]);

(async () => {
  await t('이름 규칙', async () => {
    assert.deepEqual(['a.zip', 'a.tar.gz', 'a.TGZ', 'b.tar.xz', 'c.gz', 'd.xz', 'e.7z', 'f.txt', '.zip', 'zip'].map((x) => { const k = N.kindOf(x); return k && [k.type, k.z, k.server].filter(Boolean).join(); }), ['zip', 'tar,gz', 'tar,gz', 'tar,xz', 'one,gz', 'one,xz,true', '7z', null, null, null]);
    const has = new Set(['app (1).tar.gz']); assert.equal(N.freeName('app.tar.gz', false, (x) => has.has(x)), 'app (2).tar.gz'); assert.equal(N.freeName('v1.2', true, () => false), 'v1.2 (1)');
  });
  for (const name of ['백업.zip', '백업.tar', '백업.tar.gz']) {
    await t(`${name}: 만들고 다시 풀면 그대로, 원본도 그대로`, async () => {
      const d = put(dir(), SRC), old = new Date(2021, 4, 6, 7, 8, 10); fs.utimesSync(path.join(d, 'app/보고서.txt'), old, old);
      const j = job(), r = await pk(d, ['app'], name, {}, j); assert.equal(r.files, 6); assert.equal(j.last.done, j.last.total);
      const d2 = dir(); const r2 = await ex(path.join(d, name), { dest: d2 }); assert.deepEqual(tree(d2), want); assert.deepEqual(r2.paths, [path.join(d2, 'app')]); assert.equal(r2.lost, 0);
      assert(Math.abs(+fs.statSync(path.join(d2, 'app/보고서.txt')).mtime - +old) < 2000, '수정한 날짜'); assert.deepEqual([left(d), left(d2)], [[], []]);
    });
  }
  await t('만든 tar.gz 을 다른 프로그램으로: 리눅스 tar · 파이썬 · 7-Zip', async () => {
    const d = put(dir(), SRC); await pk(d, ['app'], 'a.tar.gz');
    const a = dir(); run('sh', ['-c', 'tar xzf - '], a, fs.readFileSync(path.join(d, 'a.tar.gz'))); assert.deepEqual(tree(a), want);
    const b = dir(); run('python', ['-c', 'import tarfile,sys;tarfile.open(sys.argv[1]).extractall(sys.argv[2],filter="data")', path.join(d, 'a.tar.gz'), b]); assert.deepEqual(tree(b), want);
    if (!WIN) return; const c = dir(), s = { ...SRC }; delete s['app/' + LONG + '끝.txt']; const d3 = put(dir(), s), w3 = tree(d3); await pk(d3, ['app'], 'a.tar');
    run(Z7, ['x', '-y', '-bd', path.join(d3, 'a.tar')], c); fs.rmSync(path.join(c, 'PaxHeader')); assert.deepEqual(tree(c), w3); // 시험에 쓰는 2016년판은 260자가 넘는 경로를 못 만들고, pax 머리를 파일로 꺼낸다
  });
  if (WIN && KO) await t('만든 tar.gz · zip 을 Windows 기본 tar 로: 한글 이름이 안 깨짐', async () => {
    const ko = { 'app/보고서.txt': '가나다', ['app/' + LONG + '끝.txt']: 'deep' }, d = put(dir(), ko); await pk(d, ['app'], 'a.tar.gz'); await pk(d, ['app'], 'a.zip');
    for (const f of ['a.tar.gz', 'a.zip']) { const c = dir(); run(WTAR, ['-xf', path.join(d, f)], c); assert.deepEqual(tree(c), tree(put(dir(), ko)), f); }
  });
  await t('만든 zip 을 다른 프로그램으로: 파이썬 · 7-Zip', async () => {
    const d = put(dir(), SRC); await pk(d, ['app'], 'a.zip');
    const b = dir(); run('python', ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;z.extractall(sys.argv[2])', path.join(d, 'a.zip'), b]); assert.deepEqual(tree(b), want);
    if (!WIN) return; const c = dir(); run(Z7, ['x', '-bd', path.join(d, 'a.zip')], c); assert.deepEqual(tree(c), want);
  });
  await t('암호 zip: 암호를 달라고 함 → 틀리면 다시 → 맞으면 풀림, 7-Zip 으로도 열림', async () => {
    const d = put(dir(), SRC); await pk(d, ['app'], 'a.zip', { password: '비밀 1234' }); const f = path.join(d, 'a.zip'), d2 = dir();
    assert.deepEqual(await ex(f, { dest: d2 }), { needPassword: true }); assert.deepEqual(await ex(f, { dest: d2, password: '아님' }), { needPassword: true, wrong: true }); assert.deepEqual(fs.readdirSync(d2), []);
    await ex(f, { dest: d2, password: '비밀 1234' }); assert.deepEqual(tree(d2), want); assert(!fs.readFileSync(f).includes('가나다'));
    if (WIN) { await pk(d, ['app'], 'b.zip', { password: 'abcd1234' }); const c = dir(); run(Z7, ['x', '-bd', '-pabcd1234', path.join(d, 'b.zip')], c); assert.deepEqual(tree(c), want); }
  });
  if (WIN) await t('7-Zip 이 만든 암호 zip (AES · 옛 방식)', async () => {
    for (const m of ['AES256', 'ZipCrypto']) { const d = put(dir(), SRC); run(Z7, ['a', '-tzip', '-bd', '-psecret', '-mem=' + m, 'a.zip', 'app'], d); const d2 = dir(); assert((await ex(path.join(d, 'a.zip'), { dest: d2, password: 'nope' })).wrong); await ex(path.join(d, 'a.zip'), { dest: d2, password: 'secret' }); assert.deepEqual(tree(d2), want, m); }
  });
  await t('옛 한글(CP949) 이름과 맥에서 만든 이름', async () => {
    const d = dir(); fs.writeFileSync(path.join(d, 'a.zip'), rawZip([zipName(iconv.encode('옛 문서/똠방각하.txt', 'cp949'), '1'), zipName(iconv.encode('옛 문서/펲시.txt', 'cp949'), '2')])); await ex(path.join(d, 'a.zip')); assert.deepEqual(tree(path.join(d, '옛 문서')), { '똠방각하.txt': '1', '펲시.txt': '2' });
    fs.writeFileSync(path.join(d, 'm.zip'), rawZip([zipName('맥/한글.txt'.normalize('NFD'), '3', { host: 3 }), zipName('맥/b.txt'.normalize('NFD'), '4', { host: 3 })])); await ex(path.join(d, 'm.zip')); if (process.platform !== 'darwin') assert(fs.existsSync(path.join(d, '맥', '한글.txt')));
    const h = Buffer.from(rawTar([{ name: 'XX/YY.txt', body: '5' }])); iconv.encode('가/나.txt', 'cp949').copy(h, 0); h[9] = 0; h.fill(32, 148, 156); let s = 0; for (let i = 0; i < 512; i++) s += h[i]; h.write(s.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
    fs.writeFileSync(path.join(d, 'o.tar'), h); await ex(path.join(d, 'o.tar')); assert(fs.existsSync(path.join(d, '가')), fs.readdirSync(d).join());
  });
  if (WIN) await t('7z · tar.xz · tar.bz2 · 단일 gz · zst', async () => {
    const ko = { [KO ? 'app/보고서.txt' : 'app/report.txt']: '가나다', 'app/a.bin': big }, k = tree(put(dir(), ko)), d = put(dir(), ko); run(Z7, ['a', '-bd', '한글 😀.7z', 'app'], d); let d2 = dir(); await ex(path.join(d, '한글 😀.7z'), { dest: d2 }); assert.deepEqual(tree(d2), k); assert.deepEqual(left(d2), []);
    const e = put(dir(), SRC); run(Z7, ['a', '-ttar', '-bd', 'a.tar', 'app'], e); run(Z7, ['a', '-txz', '-bd', 'a.tar.xz', 'a.tar'], e); run(Z7, ['a', '-tbzip2', '-bd', 'a.tar.bz2', 'a.tar'], e); fs.writeFileSync(path.join(e, 'a.tar.zst'), zlib.zstdCompressSync(fs.readFileSync(path.join(e, 'a.tar'))));
    for (const x of ['a.tar', 'a.tar.xz', 'a.tar.bz2', 'a.tar.zst']) { d2 = dir(); await ex(path.join(e, x), { dest: d2 }); assert.deepEqual(tree(d2), want, x); }
    fs.writeFileSync(path.join(e, '로그.log.gz'), zlib.gzipSync('로그')); assert.deepEqual((await ex(path.join(e, '로그.log.gz'))).paths, [path.join(e, '로그.log')]);
  });
  if (WIN) await t('7z 에 이모지 이름이 있으면 빠진 것을 알림, 암호 7z 는 안내', async () => {
    const d = put(dir(), { 'app/a.txt': '1', 'app/😀.txt': '2', 'app/한글.txt': '3' }); run(Z7, ['a', '-bd', 'a.7z', 'app'], d); const d2 = dir(), r = await ex(path.join(d, 'a.7z'), { dest: d2 }); assert(r.lost >= (KO ? 1 : 2), JSON.stringify(r)); assert.deepEqual(Object.keys(tree(d2)), ['app/', 'app/a.txt', ...(KO ? ['app/한글.txt'] : [])]);
    for (const m of ['on', 'off']) { run(Z7, ['a', '-bd', '-pabc', '-mhe=' + m, `p${m}.7z`, 'app'], d); await fails(ex(path.join(d, `p${m}.7z`)), /암호가 걸린 7z/); }
  });
  if (WIN) await t('윈도우가 못 읽는 이름뿐이면 깨졌다고 하지 않는다 (7z · pax tar.xz)', async () => {
    const d = put(dir(), { 'app/😀.txt': '1' }); run(Z7, ['a', '-bd', 'a.7z', 'app'], d); await pk(d, ['app'], 'a.tar'); run(Z7, ['a', '-txz', '-bd', 'a.tar.xz', 'a.tar'], d); const d2 = dir();
    for (const x of ['a.7z', 'a.tar.xz']) await fails(ex(path.join(d, x), { dest: d2 }), /읽지 못하는 이름/); assert.deepEqual(fs.readdirSync(d2), []);
    fs.writeFileSync(path.join(d, 'cut.tar.xz'), fs.readFileSync(path.join(d, 'a.tar.xz')).subarray(0, 100)); await fails(ex(path.join(d, 'cut.tar.xz'), { dest: d2 }), /깨졌/);
  });
  await t('덮어쓰지 않음: 같은 이름이 있으면 (1)', async () => {
    const d = put(dir(), { 'app/a.txt': '새것' }); await pk(d, ['app'], 'a.zip'); fs.writeFileSync(path.join(d, 'app/a.txt'), '고친 것');
    const r = await ex(path.join(d, 'a.zip')); assert.deepEqual(r.paths, [path.join(d, 'app (1)')]); assert.equal(fs.readFileSync(path.join(d, 'app/a.txt'), 'utf8'), '고친 것'); assert.equal((await pk(d, ['app'], 'a.zip')).paths[0], path.join(d, 'a (1).zip'));
  });
  await t('여러 개면 새 폴더 안에, "지금 폴더에"면 바로', async () => {
    const d = put(dir(), { 'a.txt': '1', 'b/c.txt': '2' }); await pk(d, ['a.txt', 'b'], '묶음.tar.gz');
    assert.deepEqual((await ex(path.join(d, '묶음.tar.gz'))).paths, [path.join(d, '묶음')]); assert.deepEqual(tree(path.join(d, '묶음')), { 'a.txt': '1', 'b/': null, 'b/c.txt': '2' });
    assert.deepEqual((await ex(path.join(d, '묶음.tar.gz'), { here: true })).paths.map((x) => path.basename(x)), ['a (1).txt', 'b (1)']);
  });
  await t('폴더 밖에 쓰지 않음: .. · 절대 경로 · 드라이브 · 링크', async () => {
    const evil = ['../나감.txt', '..\\나감2.txt', 'a/../../나감3.txt'], ok = { name: 'in/ok.txt', body: 'ok' };
    for (const [f, data] of [['e.zip', rawZip([...evil.map((x) => zipName(x, 'x')), ok, zipName('/abs.txt', 'y'), zipName('C:/drive.txt', 'z')])], ['e.tar', rawTar([...evil.map((name) => ({ name, body: 'x' })), ok, { name: '/abs.txt', body: 'y' }, { name: 'C:/drive.txt', body: 'z' }, { name: 'lnk', link: '../../' }, { name: 'lnk/pwn.txt', body: 'x' }, { name: 'l2', link: 'C:/Windows' }])]]) {
      const top = dir(), d = path.join(top, 'in', 'side'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, f), data); const r = await ex(path.join(d, f)); assert(r.lost >= (WIN ? 3 : 2), JSON.stringify(r));
      assert.deepEqual(fs.readdirSync(top), ['in']); assert.deepEqual(fs.readdirSync(path.join(top, 'in')), ['side']); assert.deepEqual(fs.readdirSync(d).sort(), ['e', f].sort()); assert(!fs.existsSync('C:/drive.txt')); assert.equal(fs.readFileSync(path.join(d, 'e/in/ok.txt'), 'utf8'), 'ok'); assert(fs.existsSync(path.join(d, 'e/abs.txt')));
    }
  });
  if (WIN) await t('Windows 에서 못 쓰는 이름과 대소문자만 다른 이름', async () => {
    const d = dir(); fs.writeFileSync(path.join(d, 'w.tar'), rawTar([{ name: 'a:b?.txt', body: '1' }, { name: 'con', body: '2' }, { name: 'Read.txt', body: '3' }, { name: 'READ.txt', body: '4' }, { name: 'D/x', body: '5' }, { name: 'd/y', body: '6' }])); await ex(path.join(d, 'w.tar'));
    assert.deepEqual(tree(path.join(d, 'w')), { 'D/': null, 'D/x': '5', 'D/y': '6', 'Read.txt': '3', 'READ (1).txt': '4', '_con': '2', 'a_b_.txt': '1' });
  });
  await t('깨진 것 · 끊긴 것 · 압축이 아닌 것: 오류를 알리고 아무것도 남기지 않음', async () => {
    const d = put(dir(), SRC); for (const x of ['a.zip', 'a.tar', 'a.tar.gz']) await pk(d, ['app'], x); const d2 = dir();
    for (const x of ['a.zip', 'a.tar', 'a.tar.gz']) { const b = fs.readFileSync(path.join(d, x)), cut = path.join(d, 'cut-' + x), no = path.join(d, 'no-' + x), flip = path.join(d, 'flip-' + x); fs.writeFileSync(cut, b.subarray(0, 300000)); fs.writeFileSync(no, '그냥 글입니다'.repeat(100)); const g = Buffer.from(b); for (let i = 200000; i < 200064; i++) g[i] ^= 0xff; fs.writeFileSync(flip, g);
      await fails(ex(cut, { dest: d2 }), /깨졌|끊겨/); await fails(ex(no, { dest: d2 }), /깨졌/); if (x !== 'a.tar') await fails(ex(flip, { dest: d2 }), /깨졌/); fs.writeFileSync(no, ''); await fails(ex(no, { dest: d2 }), /깨졌|끊겨/); }
    assert.deepEqual(fs.readdirSync(d2), []);
  });
  await t('풀면 디스크보다 커지는 zip 은 시작하지 않음', async () => {
    const d = dir(); fs.writeFileSync(path.join(d, 'b.zip'), rawZip(Array.from({ length: 3000 }, (_, i) => zipName('f' + i, 'x')), { over: 0xfffffff0 })); await fails(ex(path.join(d, 'b.zip')), /공간이 부족합니다/); assert.deepEqual(fs.readdirSync(d), ['b.zip']);
  });
  await t('취소하면 바로 멈추고 아무것도 남지 않음', async () => {
    const d = dir(); fs.writeFileSync(path.join(d, 'big.bin'), require('crypto').randomBytes(1.5e7));
    for (const x of ['b.zip', 'b.tar.gz']) { await fails(pk(d, ['big.bin'], x, {}, job({ at: 3e6 })), /cancelled/); assert.deepEqual(fs.readdirSync(d), ['big.bin']); }
    await pk(d, ['big.bin'], 'b.zip'); await pk(d, ['big.bin'], 'b.tar.gz'); const d2 = dir(); for (const x of ['b.zip', 'b.tar.gz']) await fails(ex(path.join(d, x), { dest: d2 }, job({ at: 3e6 })), /cancelled/);
    assert.deepEqual(fs.readdirSync(d2), []);
  });
  if (WIN) await t('다른 프로그램이 잠근 파일이 있으면 만들지 않고 이름을 알림', async () => {
    const d = put(dir(), { 'app/a.txt': '1', 'app/잠김.txt': '2' }), ps = require('child_process').spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${path.join(d, 'app/잠김.txt')}','Open','ReadWrite','None');'ok';[Console]::In.ReadLine();$f.Close()`]); await new Promise((r) => ps.stdout.once('data', r));
    try { for (const x of ['a.zip', 'a.tar.gz']) await fails(pk(d, ['app'], x), /잠김\.txt/); assert.deepEqual(fs.readdirSync(d), ['app']); } finally { ps.stdin.end('\n'); }
  });
  await t('파일이 많아도 화면이 멈추지 않음 (500개와 20MB)', async () => {
    const d = dir(); fs.mkdirSync(path.join(d, 'm')); for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(d, 'm', i + '.txt'), '내용' + i); fs.writeFileSync(path.join(d, 'm/big'), Buffer.alloc(2e7, 'abcdefg 가나다'));
    const h = require('perf_hooks').monitorEventLoopDelay({ resolution: 5 }), out = []; h.enable();
    // 다른 테스트와 함께 돌아 컴퓨터가 바쁘면 우리 탓이 아닌 멈춤이 섞인다 → 넘으면 다시 재어 가장 작은 것으로 본다 (정말 오래 붙잡으면 몇 번을 재도 넘는다)
    const stall = async (fn) => { let best = null; for (let i = 0; i < 3 && !(best && best[1] < 250); i++) { h.reset(); const s = Date.now(); await fn(); const r = [Date.now() - s, Math.round(h.max / 1e6)]; if (!best || r[1] < best[1]) best = r; } return best; };
    for (const [x, o] of [['m.zip', {}], ['p.zip', { password: 'abc' }], ['m.tar.gz', {}]]) { const a = await stall(async () => { fs.rmSync(path.join(d, x), { force: true }); await pk(d, ['m'], x, o); }), b = await stall(() => ex(path.join(d, x), { dest: dir(), ...o })); out.push(`${x} 만들기 ${a[0]}ms(멈춤 ${a[1]}) 풀기 ${b[0]}ms(멈춤 ${b[1]})`); assert(a[1] < 250 && b[1] < 250, out.join(', ')); }
    console.log('    ' + out.join(' · '));
  });
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }); } catch (_) { /* 임시 폴더 */ }
  console.log(`${bad ? '실패 ' + bad + '개, ' : ''}통과 ${n}개`);
  process.exit(bad ? 1 : 0);
})();
