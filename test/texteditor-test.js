'use strict';
/** 내장 편집기의 메인 쪽 (texteditor.js): 인코딩·줄바꿈 지키기, 내용 변환 설정과 같은 바이트, 그사이 바뀜, 끊김. 시험 서버(2451)는 스스로 띄움 */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const iconv = require('iconv-lite');
const { startServer } = require('./sftp-server');
const { createRemoteFS } = require('../src/main/remotefs');
const { RemoteEdits } = require('../src/main/editor');
const { TextEdits, decodeText, encodeText, splitEol, keepEols } = require('../src/main/texteditor');
const { KnownHosts } = require('../src/main/ssh');
const PASS = '테스트pw', PORT = 2451;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const s = Date.now(); while (Date.now() - s < ms) { if (fn()) return true; await sleep(30); } return false; };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-tedit-'));
const kh = path.join(root, '..', path.basename(root) + '-kh.json');
const prof = { protocol: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', encoding: 'utf8' };
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log(`  ✔ ${n}`); } catch (e) { fail++; console.log(`  ✘ ${n}\n${e.stack}`); } };

(async () => {
  /* ---- 바이트 지키기 ---- */
  const BOM = { utf8: [0xef, 0xbb, 0xbf], 'utf-16le': [0xff, 0xfe], 'utf-16be': [0xfe, 0xff] };
  const bytes = (s, enc, bom) => Buffer.concat([Buffer.from(bom ? BOM[enc] : []), iconv.encode(s, enc)]);
  await t('인코딩·BOM·줄바꿈: 읽었다 그대로 쓰면 같은 바이트, 한 줄 고치면 그 줄만', () => {
    for (const [enc, bom] of [['utf8', false], ['utf8', true], ['cp949', false], ['utf-16le', true], ['utf-16be', true]]) {
      for (const eol of ['\n', '\r\n', '\r']) for (const end of ['', eol]) {
        const src = ['# 설정', '이름=값', '', '끝'].join(eol) + end, buf = bytes(src, enc, bom), d = decodeText(buf);
        assert.deepEqual([d.enc, d.bom, d.eol, d.mixed, d.lossy], [enc, bom, eol, false, false]);
        assert(!d.text.includes('\r')); assert(encodeText(d.text, d).buf.equals(buf));
        assert(encodeText(d.text.replace('이름=값', '이름=새 값\n더=함'), d).buf.equals(bytes(src.replace('이름=값', '이름=새 값' + eol + '더=함'), enc, bom)), `${enc} ${JSON.stringify(eol)}`);
      }
    }
  });
  await t('줄바꿈이 섞인 파일: 고치지 않은 줄은 원래대로', () => {
    const src = 'a\r\nb\nc\r\nd\re\r\nf';
    assert.deepEqual(splitEol(src), { text: 'a\nb\nc\nd\ne\nf', eol: '\r\n', mixed: true });
    for (const s of [src, src + '\n', src + '\r\n\n']) assert.equal(keepEols(splitEol(s).text, s, '\r\n'), s);
    assert.equal(keepEols('a\nB\nc\nd\ne\nf', src, '\r\n'), 'a\r\nB\nc\r\nd\re\r\nf');
    assert.equal(keepEols('a\nb\nnew\nc\nd\ne\nf\ng', src, '\r\n'), 'a\r\nb\nnew\r\nc\r\nd\re\r\nf\r\ng');
    assert.equal(keepEols('c\nd\ne\nf', src, '\r\n'), 'c\r\nd\re\r\nf');
    const big = Array.from({ length: 70000 }, (_, i) => 'l' + i + (i % 3 ? '\r\n' : '\n')).join('');
    assert.equal(keepEols(splitEol(big).text, big, '\r\n'), big);
    assert.equal(keepEols(splitEol(big).text.replace('l500\n', 'X\n'), big, '\r\n'), big.replace('l500\r', 'X\r'));
  });
  await t('인코딩에 없는 글자는 ? 로 바꾸지 않고 알려 준다', () => {
    const d = decodeText(iconv.encode('한글\n둘째\n', 'cp949'));
    assert.deepEqual(encodeText('한글\n둘째 😀 é 😀\n', d), { bad: [{ ch: '😀', line: 1, col: 3 }, { ch: 'é', line: 1, col: 6 }] });
    assert(encodeText('한글 뷁 € ①\n', d).buf); assert(encodeText('😀', decodeText(Buffer.from('한'))).buf.equals(Buffer.from('😀')));
    assert(encodeText('가', decodeText(Buffer.from('caf\xe9', 'latin1'), 'latin1')).bad);
  });
  await t('글자 파일이 아니거나 되살릴 수 없으면 구분', () => {
    assert.equal(decodeText(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2])), null);
    assert.equal(decodeText(Buffer.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0])), null, 'UTF-32');
    const broken = Buffer.concat([iconv.encode('한글 로그\n', 'cp949'), Buffer.from([0xff, 0x0a])]);
    assert.deepEqual([decodeText(broken).enc, decodeText(broken).lossy], ['cp949', true]);
    assert.equal(decodeText(broken, 'latin1').lossy, false); assert.equal(decodeText(iconv.encode('한글', 'cp949'), 'utf8').lossy, true);
    assert.deepEqual([decodeText(Buffer.alloc(0)).text, decodeText(Buffer.alloc(0)).enc], ['', 'utf8']);
  });

  /* ---- 서버 ---- */
  const watch = { clients: new Set(), ok: 0, bad: 0 };
  startServer(PORT, 'utf8', root, { watch });
  const sessions = new Map(), notes = [], asks = [], events = [];
  let answer = false, seq = 0, uploads = 0;
  const edits = new RemoteEdits({ sessions, send: (_c, n) => notes.push(n), alert() {}, ask: async (i) => { asks.push(i); return answer; } });
  const up = edits.upload; edits.upload = function (ed) { uploads++; return up.call(this, ed); }; // 백업이 끼어드는 자리
  const te = new TextEdits({ edits, send: (c, r) => events.push([c, r]) });
  const ctx = { knownHosts: new KnownHosts(kh), askHostKey: async () => true };
  const connect = async () => { const f = createRemoteFS({ ...prof, password: PASS, candidates: [{ key: null, password: PASS }] }, ctx); await f.open(); const id = 's' + (++seq); f.onClose = () => edits.onClosed(id); sessions.set(id, f); edits.onOpened(id); return id; };
  const drop = async (id) => { const f = sessions.get(id); f.close(); f.closed = true; edits.onClosed(id); await sleep(50); };
  const put = (n, b) => fs.writeFileSync(path.join(root, n), b), get = (n) => fs.readFileSync(path.join(root, n));
  const touch = (n, s) => { put(n, s); const d = new Date(Date.now() + 5000 + (++seq) * 1000); fs.utimesSync(path.join(root, n), d, d); };
  let id = await connect(), rev = 0, d;

  await t('열고 저장: RemoteEdits.upload 를 거쳐 같은 방식의 바이트로', async () => {
    put('설정.conf', bytes('가=1\r\n나=2\r\n', 'cp949')); d = await te.open(id, '/설정.conf', 0, null);
    assert.deepEqual([d.text, d.enc, d.eol, d.lossy], ['가=1\n나=2\n', 'cp949', '\r\n', false]);
    const r = await te.save(d.key, '가=1\n나=3\n', ++rev);
    assert.equal(r.state, 'sent'); assert.equal(uploads, 1); assert(get('설정.conf').equals(bytes('가=1\r\n나=3\r\n', 'cp949')));
    assert.deepEqual([events[0][0], events[0][1].state, events[0][1].rev], ['editor:state', 'sent', 1]); assert.equal(asks.length, 0);
    assert.equal((await te.save(d.key, '가=1\n나=4\n', ++rev)).state, 'sent'); assert.equal(asks.length, 0, '내가 올린 것은 묻지 않음');
  });
  await t('또 열면 새로 받지 않고, 두 번 겹쳐 열어도 하나', async () => {
    assert.deepEqual(await te.open(id, '/설정.conf', 0, null), { key: d.key, opened: true });
    put('겹.txt', 'x\n'); const [a, b] = await Promise.all([te.open(id, '/겹.txt', 0, null), te.open(id, '/겹.txt', 0, null)]); assert.equal(a, b); te.close(a.key); assert(!fs.existsSync(a.key));
  });
  await t('열자마자 같은 길이로 고쳐 저장해도 빠뜨리지 않음 (시계가 한 칸도 안 간 사이)', async () => {
    for (let i = 0; i < 40; i++) {
      put('빨리.txt', 'a=1\n'); const x = await te.open(id, '/빨리.txt', 0, null); assert.equal((await te.save(x.key, 'a=2\n', ++rev)).state, 'sent'); te.close(x.key);
      assert.equal(get('빨리.txt') + '', 'a=2\n', `${i}번째`);
    }
  });
  await t('EUC-KR 파일에 이모지: 서버 파일은 그대로', async () => {
    const was = get('설정.conf'), n = uploads, r = await te.save(d.key, '가=😀\n', ++rev);
    assert.equal(r.state, 'bad'); assert.equal(r.bad[0].ch, '😀'); assert.equal(uploads, n); assert(get('설정.conf').equals(was));
  });
  await t('그사이 바뀌었으면 묻고, 거절하면 그대로 / 받아들이면 덮어씀', async () => {
    touch('설정.conf', '남이 고침\n'); assert.equal((await te.save(d.key, '가=5\n', ++rev)).state, 'declined'); assert.equal(asks.length, 1); assert.equal(get('설정.conf') + '', '남이 고침\n');
    answer = true; assert.equal((await te.save(d.key, '가=5\n', ++rev)).state, 'sent'); assert.equal(asks.length, 2); assert(get('설정.conf').equals(bytes('가=5\r\n', 'cp949'))); answer = false;
    // 저장하기 전에 서버의 지금 내용을 보고 덮어쓰기로 했으면 또 묻지 않는다. 본 뒤에 또 바뀌면 묻는다
    assert.equal(await te.peek(d.key), null); touch('설정.conf', bytes('남이 또\r\n', 'cp949')); assert.equal((await te.peek(d.key)).text, '남이 또\n');
    assert.equal((await te.save(d.key, '가=6\n', ++rev, false, true)).state, 'sent'); assert.equal(asks.length, 2); touch('설정.conf', bytes('셋째\r\n', 'cp949')); await te.peek(d.key); touch('설정.conf', bytes('넷째 줄\r\n', 'cp949'));
    assert.equal((await te.save(d.key, '가=7\n', ++rev, false, true)).state, 'declined'); assert.equal(asks.length, 3); asks.pop(); answer = true; await te.save(d.key, '가=5\n', ++rev); asks.pop(); answer = false;
  });
  await t('다시 읽기: 바뀌었을 때만 / 언제나, 거절한 내용은 남지 않음', async () => {
    assert.equal(await te.reload(d.key, true), null); touch('설정.conf', 'new\n');
    await te.save(d.key, '버릴 것\n', ++rev); const r = await te.reload(d.key, true); assert.equal(r.text, 'new\n'); assert.equal(await te.reload(d.key, true), null);
    assert.equal((await te.save(d.key, 'new2\n', ++rev)).state, 'sent'); assert.equal(get('설정.conf') + '', 'new2\n');
  });
  await t('끊긴 동안 저장 → offline, 다시 연결되면 이어서 올리고 알림', async () => {
    await drop(id); const n = ++rev; assert.equal((await te.save(d.key, '끊김\n', n)).state, 'offline'); assert.equal(get('설정.conf') + '', 'new2\n'); assert(/못했습니다/.test(notes[notes.length - 1].text));
    id = await connect(); assert(await until(() => events.some(([, r]) => r.rev === n && r.state === 'sent'))); assert.equal(iconv.decode(get('설정.conf'), 'utf8'), '끊김\n');
  });
  await t('끊긴 동안 저장하고 탭을 닫으면(버리면) 다시 연결해도 올리지 않음', async () => {
    await drop(id); await te.save(d.key, '버림\n', ++rev); te.close(d.key); const n = uploads; id = await connect(); await sleep(400); assert.equal(uploads, n); assert.equal(get('설정.conf') + '', '끊김\n');
    await assert.rejects(() => te.save(d.key, 'x', ++rev), /찾을 수 없습니다/);
  });
  await t('외부 프로그램과 내장 편집기가 같은 파일을 열어도 서로 덮지 않음', async () => {
    put('같이.txt', 'v1\n'); const a = await te.open(id, '/같이.txt', 0, null), b = await edits.open(id, '/같이.txt', 0, null); assert.notEqual(a.key, b.local);
    assert.equal((await te.save(a.key, 'v2 내장\n', ++rev)).state, 'sent'); assert.equal(fs.readFileSync(b.local, 'utf8'), 'v1\n');
    const n = asks.length; fs.writeFileSync(b.local, 'v3 외부\n'); assert(await until(() => asks.length === n + 1)); await sleep(100); assert.equal(get('같이.txt') + '', 'v2 내장\n'); // SFTP 수정 시간은 초 단위라 크기도 달라야 알아챈다
    assert.deepEqual(edits.summary(), { unsaved: [], drafts: false, open: 1, unsent: ['같이.txt'] }); te.close(a.key); edits.stop(edits.map.get(b.local));
  });
  await t('내용 변환 설정이 있을 때 외부 프로그램으로 고친 것과 같은 바이트', async () => {
    const edit = (s) => s.replace('값', '새 값').replace('end', 'end 한글');
    const files = { 'kr.txt': bytes('값\r\nend\r\n', 'cp949'), 'u8.txt': Buffer.from('값\nend\n'), 'bom.txt': bytes('값\nend\n', 'utf8', true), 'ascii.txt': Buffer.from('x\nend\n'), 'ascii.dat': Buffer.from('x\nend\n') };
    // 저장을 알아채는 데 0.7초씩 걸리므로 파일들을 한꺼번에 (설정마다 폴더가 따로)
    const one = async (c, dir, base, b) => {
      const n = dir + '/' + base;
      put(n, b); const o = await edits.open(id, '/' + n, 0, c); // 예전 방식: PC 쪽 인코딩으로 받은 것을 그 인코딩으로 고쳐 저장
      const raw = fs.readFileSync(o.local), le = /[^\x00-\x7f]/.test(raw.toString('latin1')) ? (Buffer.from(raw.toString('utf8')).equals(raw) ? 'utf8' : 'cp949') : (c && /\.txt$/.test(n) ? c.local : 'utf8');
      fs.writeFileSync(o.local, iconv.encode(edit(iconv.decode(raw, le, { stripBOM: false })), le));
      assert(await until(() => !get(n).equals(b)), n); await until(() => !edits.map.get(o.local).busy); let want = get(n); edits.stop(edits.map.get(o.local));
      if (base === 'bom.txt' && c && c.remote === 'utf8') want = Buffer.concat([b.subarray(0, 3), want]); // 예전에는 PC 쪽이 EUC-KR 이면 BOM 이 없어졌다. 내장 편집기는 지킨다
      put(n, b); const x = await te.open(id, '/' + n, 0, c); assert.equal((await te.save(x.key, edit(x.text), ++rev)).state, 'sent'); te.close(x.key);
      assert.equal(get(n).toString('hex'), want.toString('hex'), `${n} ${JSON.stringify(c)}`);
    };
    const all = [];
    [null, { remote: 'euc-kr', local: 'utf8' }, { remote: 'cp949', local: 'utf8' }, { remote: 'utf8', local: 'euc-kr' }].forEach((c, i) => {
      fs.mkdirSync(path.join(root, 'conv' + i));
      for (const [n, b] of Object.entries(files)) if (c || n !== 'kr.txt') all.push(one(c, 'conv' + i, n, b)); // 변환이 없으면 외부 편집기 나름
    });
    await Promise.all(all); assert.equal(all.length, 19);
  });
  await t('다른 인코딩으로 다시 읽기: 저장도 그 인코딩으로, 되살릴 수 없으면 저장을 막음', async () => {
    put('l1.txt', Buffer.from('caf\xe9 \xff\n', 'latin1')); const x = await te.open(id, '/l1.txt', 0, null); assert.equal(x.lossy, true);
    await assert.rejects(() => te.save(x.key, 'x', ++rev), /인코딩/); const y = await te.reread(x.key, 'latin1'); assert.deepEqual([y.text, y.lossy], ['café ÿ\n', false]);
    assert.equal((await te.save(x.key, 'cafés ÿ\n', ++rev)).state, 'sent'); assert(get('l1.txt').equals(Buffer.from('caf\xe9s \xff\n', 'latin1'))); te.close(x.key);
  });
  await t('5MB 가 넘거나 글자 파일이 아니면 열지 않음', async () => {
    put('big.log', Buffer.alloc(5 * 1024 * 1024 + 1, 97)); put('bin', Buffer.from([1, 0, 2, 0xff])); assert.deepEqual(await te.open(id, '/big.log', 0, null), { skip: 'big' }); assert.deepEqual(await te.open(id, '/bin', 0, null), { skip: 'binary' });
    put('ok.log', Buffer.alloc(5 * 1024 * 1024, 'abc 한글\n')); const t0 = Date.now(), x = await te.open(id, '/ok.log', 0, null); assert(x.lossy || x.text); console.log(`    (5MB 여는 데 ${Date.now() - t0}ms)`); te.close(x.key);
  });
  edits.stopAll(); await drop(id);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(kh, { force: true });
  console.log(`\n통과 ${pass}, 실패 ${fail}`); process.exit(fail ? 1 : 0);
})();
