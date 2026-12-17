'use strict';
/**
 * 미리보기(앞부분 읽기) / 내용 검색 / 전송 이어받기 / 예약 실행 통합 테스트
 *   (테스트 서버 실행 후) node test/integration3.js
 */
require('../src/main/ssh2-patch');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const iconv = require('iconv-lite');
const { KnownHosts } = require('../src/main/ssh');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');
const search = require('../src/main/search');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-it3-'));
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true };
const PASS = '테스트pw';
const P = (port, protocol, encoding) => ({ id: 'p' + port, host: '127.0.0.1', port, protocol, username: 'test', password: PASS, encoding, candidates: [{ key: 'profile', password: PASS }] });

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e); }
}
function runJob(fsys, opts, policy) {
  return new Promise((resolve) => {
    const tm = new TransferManager((ch) => { if (ch === 'xfer:finished') resolve(tm.list()[0]); });
    tm.setPolicy(policy || 'overwrite');
    tm.enqueue(fsys, { sessId: 's', ...opts });
  });
}

const ROOT_U = path.join(__dirname, 'root-utf8');
const ROOT_K = path.join(__dirname, 'root-euckr');
const FTP_K = path.join(__dirname, 'ftp-euckr');
const BIG = 3 * 1024 * 1024 + 123;
const bigBuf = Buffer.alloc(BIG);
for (let i = 0; i < BIG; i++) bigBuf[i] = (i * 31 + (i >> 9)) & 0xff;

(async () => {
  // 테스트 데이터
  for (const r of [ROOT_U, ROOT_K, FTP_K]) {
    fs.rmSync(path.join(r, 'it3'), { recursive: true, force: true });
    fs.mkdirSync(path.join(r, 'it3', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(r, 'it3', 'big.bin'), bigBuf);
  }
  fs.writeFileSync(path.join(ROOT_U, 'it3', 'a.java'), 'class A {\n  // 한글 주석 검색대상\n  int x;\n}\n');
  fs.writeFileSync(path.join(ROOT_U, 'it3', 'sub', 'b.xml'), '<a>\n<b>검색대상 XML</b>\n</a>\n');
  fs.writeFileSync(path.join(ROOT_U, 'it3', 'sub', 'c.txt'), 'nothing here\nSEARCH upper\n');
  fs.writeFileSync(path.join(ROOT_K, 'it3', '한글.txt'), iconv.encode('첫 줄\n둘째 줄 MARK 검색대상\n', 'euc-kr'));

  const su = createRemoteFS(P(2222, 'ssh', 'utf8'), ctx); await su.open();
  const sk = createRemoteFS(P(2223, 'ssh', 'euc-kr'), ctx); await sk.open();
  const fk = createRemoteFS(P(2122, 'ftp', 'euc-kr'), ctx); await fk.open();

  console.log('\n[미리보기: 앞부분만 읽기]');
  await t('SFTP: 앞 1000바이트만, 전체 크기와 잘림 여부', async () => {
    const r = await su.readHead('/it3/big.bin', 1000);
    assert.strictEqual(r.buf.length, 1000);
    assert.strictEqual(r.size, BIG);
    assert.ok(r.buf.equals(bigBuf.subarray(0, 1000)));
  });
  await t('SFTP EUC-KR 서버: 한글 파일명 파일 읽기', async () => {
    const r = await sk.readHead('/it3/한글.txt', 1 << 20);
    assert.strictEqual(iconv.decode(r.buf, 'euc-kr'), '첫 줄\n둘째 줄 MARK 검색대상\n');
  });
  await t('FTP: 앞부분만 읽고 끊은 뒤에도 전송 채널 계속 사용 가능', async () => {
    const r = await fk.readHead('/it3/big.bin', 50000);
    assert.ok(r.buf.length === 50000 && r.buf.equals(bigBuf.subarray(0, 50000)));
    const r2 = await fk.readHead('/it3/big.bin', 10);
    assert.ok(r2.buf.equals(bigBuf.subarray(0, 10)));
    const l = await fk.xlist('/it3');
    assert.ok(l.some((x) => x.name === 'big.bin'));
  });

  console.log('\n[내용 검색]');
  await t('SSH grep: 한글 검색어, 하위 폴더, 줄 번호', async () => {
    const r = await su.grep('/it3', { pattern: '검색대상' });
    const got = r.results.map((x) => `${x.path}:${x.line}`).sort();
    assert.deepStrictEqual(got, ['/it3/a.java:2', '/it3/sub/b.xml:2']);
    assert.ok(r.results.find((x) => x.path.endsWith('a.java')).text.includes('한글 주석'));
  });
  await t('SSH grep: 파일 패턴(*.xml)', async () => {
    const r = await su.grep('/it3', { pattern: '검색대상', include: '*.xml' });
    assert.deepStrictEqual(r.results.map((x) => x.path), ['/it3/sub/b.xml']);
  });
  await t('SSH grep: 대소문자 무시 / 구분', async () => {
    assert.strictEqual((await su.grep('/it3', { pattern: 'search', ignoreCase: true })).results.length, 1);
    assert.strictEqual((await su.grep('/it3', { pattern: 'search', ignoreCase: false })).results.length, 0);
  });
  await t('SSH grep: EUC-KR 서버에서 한글 파일명/내용', async () => {
    // (테스트 서버는 exec 명령을 UTF-8 로만 받아서 검색어는 영문. 실제 서버에는 EUC-KR 바이트로 보냄)
    const r = await sk.grep('/it3', { pattern: 'MARK' });
    assert.strictEqual(r.results.length, 1);
    assert.strictEqual(r.results[0].path, '/it3/한글.txt');
    assert.ok(r.results[0].text.includes('검색대상'));
  });
  await t('FTP 는 내용 검색 불가 안내', async () => {
    await assert.rejects(() => fk.grep('/it3', { pattern: 'x' }), /FTP/);
  });
  await t('grep 출력 파싱 (-Z 있음/없음)', async () => {
    const r = search.parseGrep('/a/b.txt\x0012:hello\n/a/c:d.txt:3:x:y\n', 10);
    assert.deepStrictEqual(r.map((x) => [x.rawPath, x.line, x.rawText]), [['/a/b.txt', 12, 'hello'], ['/a/c:d.txt', 3, 'x:y']]);
  });
  await t('로컬 검색: UTF-8 / CP949 파일, 정규식, 패턴', async () => {
    const d = path.join(TMP, 'loc');
    fs.mkdirSync(path.join(d, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(d, 'u.txt'), '가나다\n찾을값 123\n');
    fs.writeFileSync(path.join(d, 'k.log'), iconv.encode('라마바\n찾을값 456\n', 'cp949'));
    fs.writeFileSync(path.join(d, 'node_modules', 'x.txt'), '찾을값 무시');
    let r = await search.localGrep(d, { pattern: '찾을값' });
    assert.deepStrictEqual(r.results.map((x) => path.basename(x.path) + ':' + x.line).sort(), ['k.log:2', 'u.txt:2']);
    r = await search.localGrep(d, { pattern: '찾을값 \\d{3}', regex: true, include: '*.log' });
    assert.deepStrictEqual(r.results.map((x) => x.text), ['찾을값 456']);
  });

  console.log('\n[전송 이어받기]');
  for (const [label, fsys, root] of [['SFTP', su, ROOT_U], ['FTP', fk, FTP_K]]) {
    await t(`${label} 다운로드: 받다 만 파일 이어받기`, async () => {
      const dst = path.join(TMP, 'dl-' + label);
      fs.mkdirSync(dst, { recursive: true });
      fs.writeFileSync(path.join(dst, 'big.bin'), bigBuf.subarray(0, 1234567));
      const j = await runJob(fsys, { direction: 'down', items: [{ path: '/it3/big.bin', name: 'big.bin', size: BIG }], destDir: dst }, 'resume');
      assert.strictEqual(j.status, 'done', j.error);
      assert.strictEqual(j.resumed, 1);
      assert.ok(fs.readFileSync(path.join(dst, 'big.bin')).equals(bigBuf));
      // 다시 하면 크기가 같으니 건너뜀
      const j2 = await runJob(fsys, { direction: 'down', items: [{ path: '/it3/big.bin', name: 'big.bin', size: BIG }], destDir: dst }, 'resume');
      assert.strictEqual(j2.skipped, 1);
    });
    await t(`${label} 업로드: 올리다 만 파일 이어 올리기`, async () => {
      const src = path.join(TMP, 'up-' + label + '.bin');
      fs.writeFileSync(src, bigBuf);
      fs.writeFileSync(path.join(root, 'it3', 'sub', path.basename(src)), bigBuf.subarray(0, 777777));
      const j = await runJob(fsys, { direction: 'up', items: [{ path: src, name: path.basename(src), size: BIG }], destDir: '/it3/sub' }, 'resume');
      assert.strictEqual(j.status, 'done', j.error);
      assert.strictEqual(j.resumed, 1);
      const fp = path.join(root, 'it3', 'sub', path.basename(src));
      for (let i = 0; i < 20 && fs.statSync(fp).size !== BIG; i++) await new Promise((r) => setTimeout(r, 100)); // 서버가 파일 닫을 때까지
      assert.ok(fs.readFileSync(fp).equals(bigBuf));
    });
  }
  await t('실패한 작업 다시 하기: 폴더 안에서 다 받은 파일은 건너뛰고 받다 만 파일은 이어받기', async () => {
    const dst = path.join(TMP, 'retry');
    fs.mkdirSync(path.join(dst, 'it3', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dst, 'it3', 'big.bin'), bigBuf.subarray(0, 100000));
    fs.copyFileSync(path.join(ROOT_U, 'it3', 'a.java'), path.join(dst, 'it3', 'a.java'));
    const done = await new Promise((resolve) => {
      let n = 0;
      const tm = new TransferManager((ch) => { if (ch === 'xfer:finished' && ++n === 1) resolve(tm); });
      tm.setPolicy('skip');
      const [id] = tm.enqueue(su, { sessId: 's', direction: 'down', items: [{ path: '/it3', name: 'it3', isDir: true }], destDir: dst });
      tm._firstId = id;
    });
    // 첫 실행은 skip 정책 → 받다 만 big.bin 도 건너뜀. 실패한 것처럼 표시하고 다시 하기
    const first = done.jobs.get(done._firstId);
    first.status = 'error';
    const fin = new Promise((resolve) => { done.send = (ch) => { if (ch === 'xfer:finished') resolve(done.list()[0]); }; });
    done.retry(done._firstId, su, 's');
    const j = await fin;
    assert.strictEqual(j.status, 'done', j.error);
    assert.ok(j.resumed >= 1, JSON.stringify(j));
    assert.ok(fs.readFileSync(path.join(dst, 'it3', 'big.bin')).equals(bigBuf));
  });

  su.close(); sk.close(); fk.close();
  for (const r of [ROOT_U, ROOT_K, FTP_K]) fs.rmSync(path.join(r, 'it3'), { recursive: true, force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
