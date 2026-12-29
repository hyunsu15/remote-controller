'use strict';
/**
 * 추가 기능 통합 테스트: 비밀번호 모음 순환, 내용 인코딩 변환, 빠른 찾기, 폴더 압축, 스크립트
 *   (테스트 서버 실행 후) node test/integration2.js
 */
require('../src/main/ssh2-patch');
const S = require('./lib/servers');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const iconv = require('iconv-lite');
const { KnownHosts, TerminalSession, execOnce } = require('../src/main/ssh');
const { createRemoteFS } = require('../src/main/remotefs');
const { TransferManager } = require('../src/main/transfer');
const { Automation, LocalRun, makeResolver, parseSteps } = require('../src/main/scripts');
const conv = require('../src/main/convert');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-it2-'));
const authLog = [];
const ctx = { knownHosts: new KnownHosts(path.join(TMP, 'kh.json')), askHostKey: async () => true, onAuth: (p, c) => authLog.push(c.key) };
const PASS = '테스트pw';
const base = { host: '127.0.0.1', username: 'test' };
const cands = (...pws) => pws.map((p, i) => ({ key: 'list:v' + i, password: p, label: 'v' + i }));
const fakeStore = {};

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✔', name); }
  catch (e) { fail++; console.log('  ✘', name, '\n     ', e && e.stack ? e.stack.split('\n').slice(0, 14).join('\n      ') : e); }
}
function runJobs(fsys, opts) {
  return new Promise((resolve) => {
    const tm = new TransferManager((ch, p) => { if (ch === 'xfer:finished') resolve(tm.list()); });
    tm.setPolicy('overwrite');
    tm.enqueue(fsys, { sessId: 's', ...opts });
  });
}

const ROOT_U = S.dir('root-utf8');
const ROOT_K = S.dir('root-euckr');
const FTP_K = S.dir('ftp-euckr');

(async () => {
  // 테스트 데이터
  for (const r of [ROOT_K, FTP_K]) {
    fs.rmSync(path.join(r, 'conv'), { recursive: true, force: true });
    fs.mkdirSync(path.join(r, 'conv'), { recursive: true });
    fs.writeFileSync(path.join(r, 'conv', 'euc.txt'), iconv.encode('한글 내용입니다\n둘째 줄', 'euc-kr'));
    fs.writeFileSync(path.join(r, 'conv', 'utf.txt'), '이미 UTF-8 입니다');
    fs.writeFileSync(path.join(r, 'conv', 'bin.dat'), Buffer.from([0xb0, 0xa1, 0, 1, 2, 0xc7, 0xd1]));
    fs.writeFileSync(path.join(r, 'conv', 'img.png'), iconv.encode('한글', 'euc-kr'));
  }
  fs.mkdirSync(path.join(ROOT_U, 'deep', 'com', 'example', 'app', 'service'), { recursive: true });
  fs.writeFileSync(path.join(ROOT_U, 'deep', 'com', 'example', 'app', 'service', 'UserServiceImpl.java'), 'class X {}');
  fs.writeFileSync(path.join(ROOT_U, 'deep', 'com', 'example', 'app', 'service', 'OrderService.java'), 'class Y {}');

  console.log('\n[비밀번호 모음 순환]');
  await t('SSH: 틀린 후보 4개 후 맞는 후보 (서버가 3회 실패 시 끊어도 재접속해서 계속)', async () => {
    authLog.length = 0;
    const r = await execOnce({ ...base, port: S.port(2222), encoding: 'utf8', candidates: cands('a', 'b', 'c', 'd', PASS) }, ctx, 'uptime');
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(authLog, ['list:v4']);
  });
  await t('SSH: 모든 후보 실패 → 안내 메시지', async () => {
    await assert.rejects(execOnce({ ...base, port: S.port(2222), candidates: cands('a', 'b', 'c', 'd') }, ctx, 'x'), /후보 4개/);
  });
  await t('SSH: 첫 후보가 맞으면 한 번에 성공', async () => {
    authLog.length = 0;
    await execOnce({ ...base, port: S.port(2223), encoding: 'euc-kr', candidates: cands(PASS, 'x') }, ctx, 'x');
    assert.deepStrictEqual(authLog, ['list:v0']);
  });
  await t('FTP: 틀린 후보 후 성공, 전송 채널도 같은 비밀번호로 로그인', async () => {
    authLog.length = 0;
    const f = createRemoteFS({ ...base, protocol: 'ftp', port: S.port(2122), encoding: 'euc-kr', candidates: cands('x', 'y', PASS) }, ctx);
    await f.open();
    assert.deepStrictEqual(authLog, ['list:v2']);
    const d = path.join(TMP, 'ftpdl'); fs.mkdirSync(d);
    const jobs = await runJobs(f, { direction: 'down', destDir: d, items: [{ path: '/보고서_2026.txt', name: '보고서_2026.txt', size: 5 }] });
    assert.strictEqual(jobs[0].status, 'done', JSON.stringify(jobs[0]));
    f.close();
  });
  await t('FTP: 모든 후보 실패', async () => {
    const f = createRemoteFS({ ...base, protocol: 'ftp', port: S.port(2121), candidates: cands('x', 'y') }, ctx);
    await assert.rejects(f.open(), /후보 2개/);
  });

  console.log('\n[파일 내용 인코딩 변환]');
  await t('convertBuffer: EUC-KR→UTF-8 / 이미 UTF-8 / 바이너리 / ASCII', () => {
    const a = conv.convertBuffer(iconv.encode('가나다', 'euc-kr'), 'euc-kr', 'utf8');
    assert.ok(a.changed); assert.strictEqual(a.buf.toString('utf8'), '가나다');
    assert.strictEqual(conv.convertBuffer(Buffer.from('가나다'), 'euc-kr', 'utf8').reason, 'already-utf8');
    assert.strictEqual(conv.convertBuffer(Buffer.from([0xb0, 0, 0xa1]), 'euc-kr', 'utf8').reason, 'binary');
    assert.strictEqual(conv.convertBuffer(Buffer.from('abc'), 'euc-kr', 'utf8').reason, 'ascii');
    const b = conv.convertBuffer(Buffer.from('﻿한글', 'utf8'), 'utf8', 'cp949');
    assert.strictEqual(iconv.decode(b.buf, 'cp949'), '한글');
  });
  for (const s of [{ label: 'SFTP', protocol: 'ssh', port: S.port(2223), root: ROOT_K }, { label: 'FTP', protocol: 'ftp', port: S.port(2122), root: FTP_K }]) {
    await t(`${s.label} EUC-KR 서버: 폴더 다운로드 시 텍스트만 UTF-8 로 변환, 업로드 시 EUC-KR 로 복원`, async () => {
      const f = createRemoteFS({ ...base, ...s, encoding: 'euc-kr', password: PASS }, ctx);
      await f.open();
      const d = path.join(TMP, 'conv-' + s.label); fs.mkdirSync(d);
      const convert = { remote: 'euc-kr', local: 'utf8', exts: '' };
      let jobs = await runJobs(f, { direction: 'down', destDir: d, convert, items: [{ path: '/conv', name: 'conv', isDir: true }] });
      assert.strictEqual(jobs[0].status, 'done', JSON.stringify(jobs[0]));
      assert.strictEqual(jobs[0].converted, 1, JSON.stringify(jobs[0]));
      assert.strictEqual(fs.readFileSync(path.join(d, 'conv', 'euc.txt'), 'utf8'), '한글 내용입니다\n둘째 줄');
      assert.strictEqual(fs.readFileSync(path.join(d, 'conv', 'utf.txt'), 'utf8'), '이미 UTF-8 입니다');
      assert.deepStrictEqual([...fs.readFileSync(path.join(d, 'conv', 'bin.dat'))], [0xb0, 0xa1, 0, 1, 2, 0xc7, 0xd1]);
      assert.strictEqual(iconv.decode(fs.readFileSync(path.join(d, 'conv', 'img.png')), 'euc-kr'), '한글', 'png 는 확장자 목록에 없어 그대로');
      // 업로드: 로컬 UTF-8 → 서버 EUC-KR
      fs.writeFileSync(path.join(d, '올림.txt'), '업로드 한글');
      jobs = await runJobs(f, { direction: 'up', destDir: '/conv', convert, items: [{ path: path.join(d, '올림.txt'), name: '올림.txt' }] });
      assert.strictEqual(jobs[0].converted, 1);
      assert.strictEqual(iconv.decode(fs.readFileSync(path.join(s.root, 'conv', '올림.txt')), 'euc-kr'), '업로드 한글');
      // 받은 파일을 다시 올리기: 원래 EUC-KR 이던 것만 EUC-KR 로, 원래 UTF-8 이던 것은 그대로 (내용 인코딩이 섞인 서버)
      for (const n of ['euc.txt', 'utf.txt']) {
        jobs = await runJobs(f, { direction: 'up', destDir: '/conv', convert, items: [{ path: path.join(d, 'conv', n), name: n }] });
        assert.strictEqual(jobs[0].status, 'done', JSON.stringify(jobs[0]));
      }
      assert.strictEqual(iconv.decode(fs.readFileSync(path.join(s.root, 'conv', 'euc.txt')), 'euc-kr'), '한글 내용입니다\n둘째 줄');
      assert.strictEqual(fs.readFileSync(path.join(s.root, 'conv', 'utf.txt'), 'utf8'), '이미 UTF-8 입니다');
      f.close();
      // 새로 연결해 기억이 없어도: 서버에 있는 원래 파일을 보고 판단
      const f2 = createRemoteFS({ ...base, ...s, encoding: 'euc-kr', password: PASS }, ctx);
      await f2.open();
      fs.writeFileSync(path.join(d, 'conv', 'utf.txt'), '이미 UTF-8 입니다 (고침)');
      jobs = await runJobs(f2, { direction: 'up', destDir: '/conv', convert, items: [{ path: path.join(d, 'conv', 'utf.txt'), name: 'utf.txt' }] });
      assert.strictEqual(jobs[0].converted, 0, JSON.stringify(jobs[0]));
      assert.strictEqual(fs.readFileSync(path.join(s.root, 'conv', 'utf.txt'), 'utf8'), '이미 UTF-8 입니다 (고침)');
      f2.close();
    });
  }

  console.log('\n[빠른 찾기 / 폴더 압축]');
  await t('SFTP index: find 사용, 깊은 파일까지 수집', async () => {
    const f = createRemoteFS({ ...base, protocol: 'ssh', port: S.port(2222), encoding: 'utf8', password: PASS }, ctx);
    await f.open();
    const r = await f.index('/');
    assert.strictEqual(r.method, 'find');
    const m = new Map(r.entries.map((e) => [e.p, e.d]));
    assert.strictEqual(m.get('/deep/com/example/app/service/UserServiceImpl.java'), false);
    assert.strictEqual(m.get('/한글폴더/하위 폴더'), true);
    // 결과 경로는 바로 조작 가능해야 함
    const l = await f.list('/deep/com/example/app/service');
    assert.strictEqual(l.length, 2);
    const c = await f.compact(['/deep', '/한글폴더']);
    assert.deepStrictEqual(c['/deep'], { path: '/deep/com/example/app/service', label: 'deep/com/example/app/service' });
    assert.ok(!c['/한글폴더']);
    f.close();
  });
  await t('FTP(EUC-KR) index: 목록 조회 방식으로 수집', async () => {
    const f = createRemoteFS({ ...base, protocol: 'ftp', port: S.port(2122), encoding: 'euc-kr', password: PASS }, ctx);
    await f.open();
    const r = await f.index('/');
    assert.strictEqual(r.method, 'list');
    assert.ok(r.entries.some((e) => e.p === '/한글폴더/하위 폴더/깊은파일.log' && !e.d), JSON.stringify(r.entries.slice(0, 20)));
    f.close();
  });

  console.log('\n[스크립트]');
  await t('스크립트 문법 파싱', () => {
    const st = parseSteps('# c\n@expect Password: => {password}\nsu -\n@wait 성공\n@sleep 0.1\nls');
    assert.deepStrictEqual(st.map((x) => x.t), ['expect', 'cmd', 'wait', 'sleep', 'cmd']);
    assert.throws(() => parseSteps('@nope x'), /알 수 없는/);
  });
  for (const [port, encoding] of [[S.port(2222), 'utf8'], [S.port(2223), 'euc-kr']]) {
    await t(`원격 자동화 (${encoding}): su 비밀번호 자동 입력 → 명령 실행`, async () => {
      let out = '';
      const states = [];
      const prof = { ...base, protocol: 'ssh', port, encoding, candidates: cands('wrong', PASS) };
      const ts = new TerminalSession('t', prof, (ch, id, s) => { if (ch === 'term:data') out += s; });
      await ts.open(ctx, 100, 30);
      assert.strictEqual(ts.password, PASS, '실제 로그인에 성공한 비밀번호를 기억');
      const resolve = makeResolver({ profile: prof, password: ts.password, store: fakeStore });
      const auto = new Automation(ts, { content: 'su - root\n@wait 인증\nwhoami {user}\nexit', useDefault: true }, resolve, (st, info) => states.push([st, info.message]));
      await ts.runAutomation(auto);
      ts.close();
      assert.ok(out.includes('인증 성공'), out);
      assert.ok(out.includes('입력한 명령: whoami test'), out);
      assert.ok(!out.includes(PASS), '비밀번호가 화면에 보이면 안 됨');
      assert.strictEqual(states[states.length - 1][0], 'done', JSON.stringify(states));
    });
  }
  await t('원격 자동화: 틀린 비밀번호 반복 시 자동 응답 중단 + 시간 초과 처리', async () => {
    const states = [];
    const prof = { ...base, protocol: 'ssh', port: S.port(2222), encoding: 'utf8', password: PASS };
    const ts = new TerminalSession('t', prof, () => {});
    await ts.open(ctx, 100, 30);
    const auto = new Automation(ts, { content: '@timeout 2\n@expect 없는패턴 => x\n@wait 절대안나옴', useDefault: true }, makeResolver({ profile: prof, password: PASS, store: fakeStore }), (st, info) => states.push([st, info.message]));
    await ts.runAutomation(auto);
    ts.close();
    const last = states[states.length - 1];
    assert.strictEqual(last[0], 'error');
    assert.ok(/기다렸지만/.test(last[1]), last[1]);
  });

  const runLocal = (script, profile, password) => new Promise((resolve) => {
    let out = '';
    const info = [];
    const r = new LocalRun('r' + Math.random().toString(36).slice(2), script, {
      profile, password, store: fakeStore,
      onData: (s) => { out += s; }, onInfo: (m) => info.push(m), onExit: (code) => resolve({ out, code, info }),
    });
    r.start();
  });
  const prof = { host: '10.0.0.5', port: 22, username: 'admin', protocol: 'ssh' };
  await t('로컬 cmd: 한글 출력(CP949) + set /p 비밀번호 자동 응답 + 환경변수', async () => {
    const r = await runLocal({
      interp: 'cmd', useDefault: true,
      content: '@echo off\r\necho 대상: %RM_USER%@%RM_HOST%:%RM_PORT%\r\nset /p PW=Password: \r\nif "%PW%"=="%RM_PASSWORD%" (echo 자동입력성공) else (echo 불일치 [%PW%])\r\n',
    }, prof, PASS);
    assert.ok(r.out.includes('대상: admin@10.0.0.5:22'), r.out);
    assert.ok(r.out.includes('자동입력성공'), r.out);
    assert.strictEqual(r.code, 0);
  });
  await t('로컬 PowerShell: 사용자 정의 응답 규칙({pw:목록이름}) + 목록 환경변수', async () => {
    const lp = { ...prof, candidates: [{ key: 'list:a', label: '작년', password: 'old' }, { key: 'list:b', label: '운영', password: PASS }] };
    const r = await runLocal({
      interp: 'powershell', useDefault: false, vaultEnv: true, responders: [{ pattern: '코드 입력', response: '{pw:운영}' }],
      content: '$c = Read-Host "코드 입력"\nif ($c -eq $env:RM_PW_2 -and $env:RM_PW_1_LABEL -eq "작년") { Write-Output "PS성공 한글" } else { Write-Output "PS실패 [$c]" }',
    }, lp, PASS);
    assert.ok(r.out.includes('PS성공 한글'), r.out + r.info.join('\n'));
  });
  await t('로컬 Python: input() 프롬프트 자동 응답', async () => {
    const r = await runLocal({ interp: 'python', useDefault: true, content: 'import os\npw = input("비밀번호: ")\nprint("PY", "OK" if pw == os.environ["RM_PASSWORD"] else "NG", "한글")' }, prof, PASS);
    assert.ok(r.out.includes('PY OK 한글'), r.out + r.info.join('\n'));
  });
  await t('로컬 파일 실행(.bat) + 인자 전달', async () => {
    const f = path.join(TMP, '배치 테스트.bat');
    fs.writeFileSync(f, iconv.encode('@echo off\r\necho 인자=%1\r\n', 'cp949'));
    const r = await runLocal({ filePath: f, args: '안녕', useDefault: false }, null, '');
    assert.ok(r.out.includes('인자=안녕'), r.out + r.info.join('\n'));
    // 명령 창의 코드 페이지, 빈칸이 든 인자, 종료 코드
    fs.writeFileSync(f, iconv.encode('@echo off\r\nchcp\r\necho 인자=%~1/%~2\r\nexit /b 7\r\n', 'cp949'));
    const r2 = await runLocal({ filePath: f, args: '"가 나" 다', useDefault: false }, null, '');
    assert.ok(/949/.test(r2.out) && r2.out.includes('인자=가 나/다'), r2.out + r2.info.join('\n')); assert.strictEqual(r2.code, 7);
  });

  // 정리
  for (const r of [ROOT_K, FTP_K]) fs.rmSync(path.join(r, 'conv'), { recursive: true, force: true });
  fs.rmSync(path.join(ROOT_U, 'deep'), { recursive: true, force: true });
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})();
