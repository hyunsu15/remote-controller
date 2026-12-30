'use strict';
// npx electron test/profiles-test.js  — 프로파일 저장소(DPAPI 암호화, 내보내기/가져오기) 점검
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-prof-'));
app.setPath('userData', ud);
let code = 0;
app.whenReady().then(() => {
  const { ProfileStore } = require('../src/main/profiles');
  try {
    const s = new ProfileStore();
    const p = s.save({ name: '서버', protocol: 'ssh', host: 'h', port: 22, username: 'u', password: '비번123!', encoding: 'euc-kr' });
    const raw = fs.readFileSync(path.join(ud, 'profiles.json'), 'utf8');
    assert.ok(!raw.includes('비번123!'), '평문 저장됨');
    assert.ok(raw.includes('dpapi:'), 'DPAPI 미사용: ' + raw);
    assert.strictEqual(s.getFull(p.id).password, '비번123!');
    assert.strictEqual(s.list()[0].has_password, true);
    assert.ok(!('passwordEnc' in s.list()[0]));
    s.save({ id: p.id, name: '서버2' });           // 비밀번호 미지정 → 유지
    assert.strictEqual(s.getFull(p.id).password, '비번123!');
    const f = path.join(ud, 'exp.json');
    s.exportTo(f, true, '내보내기암호');
    assert.ok(!fs.readFileSync(f, 'utf8').includes('비번123!'));
    assert.throws(() => s.importFrom(f, '틀림'), /암호/);
    s.importFrom(f, '내보내기암호');
    assert.strictEqual(s.list().length, 2);
    assert.strictEqual(s.getFull(s.list()[1].id).password, '비번123!');
    s.save({ id: p.id, password: '' });            // 삭제
    assert.strictEqual(s.getFull(p.id).password, '');

    // ---- 프로파일별 비밀번호 목록 ----
    const m = s.save({ name: '목록', host: 'm', password: '단일pw', pwMode: 'multi', pwList: [{ label: '1분기', password: 'q1' }, { label: '2분기', password: 'q2' }] });
    assert.deepStrictEqual(m.pwList.map((x) => x.label), ['기존 비밀번호', '1분기', '2분기'], '단일 비밀번호가 목록 맨 앞으로');
    assert.ok(!JSON.stringify(s.list()).includes('q1'), '목록 비밀번호가 화면용 데이터에 노출됨');
    assert.strictEqual(m.has_password, false);
    let full = s.getFull(m.id);
    assert.deepStrictEqual(full.candidates.map((c) => c.password), ['단일pw', 'q1', 'q2']);
    const k2 = full.candidates[2].key;
    s.markWorking(m.id, k2);
    assert.strictEqual(s.getFull(m.id).candidates[0].password, 'q2', '성공한 비밀번호를 먼저');
    // 순서 변경 + 이름 변경 + 하나 삭제 + 새로 추가 (id 만 주면 비밀번호 유지)
    const ids = s.list().find((x) => x.id === m.id).pwList.map((x) => x.id);
    s.save({ id: m.id, pwList: [{ id: ids[2], label: '2분기(수정)' }, { id: ids[1], label: '1분기' }, { label: '3분기', password: 'q3-long-secret' }] });
    full = s.getFull(m.id);
    assert.deepStrictEqual(full.candidates.map((c) => c.password), ['q2', 'q1', 'q3-long-secret']);
    assert.strictEqual(s.revealPw(m.id, ids[2]), 'q2');
    const r1 = s.save({ name: 'r', host: 'r', password: '단일보기', passphrase: '키암호' });
    assert.strictEqual(s.revealPw(r1.id, 'profile'), '단일보기');
    assert.strictEqual(s.revealPw(r1.id, 'passphrase'), '키암호');
    assert.strictEqual(s.revealPw('없는id', 'profile'), '');
    s.addPw(m.id, { label: '4분기', password: 'q4' });
    s.addPw(m.id, { label: '중복', password: 'q4' });
    assert.strictEqual(s.getFull(m.id).candidates.length, 4, '같은 비밀번호는 한 번만');
    // 목록이 다른 프로파일에 섞이지 않음
    assert.strictEqual(s.getFull(p.id).candidates.length, 0);
    // 내보내기/가져오기에 목록 포함
    const f2 = path.join(ud, 'exp2.json');
    s.exportTo(f2, true, '암호2');
    assert.ok(!fs.readFileSync(f2, 'utf8').includes('q3-long-secret'));
    const before = s.list().length;
    s.importFrom(f2, '암호2');
    const imp = s.list()[before + s.list().slice(before).findIndex((x) => x.name === '목록')];
    assert.deepStrictEqual(s.getFull(imp.id).candidates.map((c) => c.password), ['q2', 'q1', 'q3-long-secret', 'q4'], '가져오기 후 목록/최근 성공 순서 유지');

    // ---- v2 공용 모음 → 프로파일 목록 이전 ----
    const f3 = path.join(ud, 'v2.json');
    const sealP = (x) => 'plain:' + Buffer.from(x).toString('base64');
    fs.writeFileSync(f3, JSON.stringify({ version: 2,
      vault: [{ id: 'va', label: '가', secretEnc: sealP('pa') }, { id: 'vb', label: '나', secretEnc: sealP('pb') }],
      profiles: [
        { id: 'x1', name: '전체', host: 'a', pwMode: 'vault', lastPwKey: 'vault:vb' },
        { id: 'x2', name: '선택', host: 'b', pwMode: 'vault', vaultIds: ['va'] },
        { id: 'x3', name: '단일', host: 'c', passwordEnc: sealP('pc') },
      ] }));
    const s3 = new ProfileStore(f3);
    assert.ok(fs.existsSync(f3 + '.before-v3'), '이전 전 백업');
    assert.deepStrictEqual(s3.getFull('x1').candidates.map((c) => c.password), ['pb', 'pa'], '최근 성공 유지');
    assert.deepStrictEqual(s3.getFull('x2').candidates.map((c) => c.password), ['pa']);
    assert.deepStrictEqual(s3.getFull('x3').candidates.map((c) => c.password), ['pc']);
    const saved3 = JSON.parse(fs.readFileSync(f3, 'utf8'));
    assert.strictEqual(saved3.version, 3);
    assert.ok(!('vault' in saved3) && saved3.profiles.every((x) => x.pwMode !== 'vault' && !x.vaultIds));
    // ---- 골라서 내보내기 / 미리보기 / 덮어쓰기 / 틀린 암호 ----
    const io = new ProfileStore(path.join(ud, 'io.json'));
    const a1 = io.save({ name: 'A', group: 'G', host: 'ha', username: 'ua', password: 'pa' });
    const a2 = io.save({ name: 'B', group: 'G', host: 'hb', username: 'ub', pwMode: 'multi', pwList: [{ label: 'x', password: 'px' }] });
    io.save({ name: 'C', host: 'hc' });
    const fx = path.join(ud, 'sel.json');
    assert.strictEqual(io.exportTo(fx, true, '암호', [a1.id, a2.id]), 2, '고른 것만');
    const pk = io.peekImport(fx);
    assert.strictEqual(pk.encrypted, true);
    assert.deepStrictEqual(pk.items.map((x) => [x.name, !!x.dup, x.pwCount, x.hasPassword]), [['A', true, 0, true], ['B', true, 1, false]]);
    const n0 = io.list().length;
    assert.throws(() => io.importFrom(fx, '틀린암호', null, 'replace'), /암호/);
    assert.strictEqual(io.list().length, n0, '틀린 암호면 아무것도 안 바뀜');
    io.save({ id: a1.id, password: '바뀐pw', name: 'A-수정' });
    let res = io.importFrom(fx, '암호', [0], 'replace');
    assert.deepStrictEqual(res, { added: 0, replaced: 1, total: 1 });
    assert.strictEqual(io.list().length, n0, '덮어쓰기는 개수 그대로');
    assert.strictEqual(io.getFull(a1.id).password, 'pa', '파일의 비밀번호로 덮어씀');
    assert.strictEqual(io.getFull(a1.id).name, 'A');
    res = io.importFrom(fx, '암호', [1], 'new');
    assert.strictEqual(res.added, 1);
    assert.strictEqual(io.list().length, n0 + 1);
    assert.deepStrictEqual(io.getFull(io.list()[n0].id).candidates.map((c) => c.password), ['px']);
    // 비밀번호 없이 내보낸 파일로 덮어쓰면 기존 비밀번호 유지
    const fy = path.join(ud, 'nopw.json');
    io.exportTo(fy, false, '', [a1.id]);
    assert.strictEqual(io.peekImport(fy).encrypted, false);
    io.importFrom(fy, '', null, 'replace');
    assert.strictEqual(io.getFull(a1.id).password, 'pa', '비밀번호 없는 파일이면 기존 유지');
    assert.throws(() => io.exportTo(fy, false, '', ['없음']), /없습니다/);

    // ---- 즐겨찾기(이름·로컬 폴더 짝) 가 내보내기/가져오기에 함께 ----
    const bmP = io.save({ name: 'BM', host: 'hbm', username: 'u', bookmarks: ['/old/string', { path: '/var/log', label: '로그', local: 'D:\\logs' }] });
    const fbm = path.join(ud, 'bm.json');
    io.exportTo(fbm, false, '', [bmP.id]);
    const ioB = new ProfileStore(path.join(ud, 'io-b.json'));
    ioB.importFrom(fbm, '', null, 'new');
    assert.deepStrictEqual(ioB.list()[0].bookmarks, ['/old/string', { path: '/var/log', label: '로그', local: 'D:\\logs' }]);

    // ---- 클라우드 저장소: 새 항목이 저장·복제·내보내기에 함께, 기본 포트·이름, 버킷이 다르면 다른 서버 ----
    {
      const cf = path.join(ud, 'cloud.json'), cs = new ProfileStore(cf);
      const c1 = cs.save({ name: 'b1', protocol: 's3', host: 's3.ap-northeast-2.amazonaws.com', username: 'AKIDTEST', password: '비밀키+/', region: 'ap-northeast-2', bucket: 'b1', pathStyle: false });
      assert.deepStrictEqual([c1.port, c1.name], [443, 'b1']);
      const c2 = cs.save({ name: 'u@dav.test', protocol: 'webdav', host: 'dav.test', username: 'u', password: 'p', secure: false, basePath: '/한 글' });
      assert.deepStrictEqual([c2.port, c2.name], [80, 'u@dav.test']);
      assert.ok(!fs.readFileSync(cf, 'utf8').includes('비밀키'), '비밀 키가 평문으로 저장됨');
      assert.ok(!JSON.stringify(cs.list()).includes('비밀키'));
      const same = { protocol: 's3', host: 's3.ap-northeast-2.amazonaws.com', username: 'AKIDTEST', bucket: 'b1' };
      assert.strictEqual(cs.findSame(same).id, c1.id);
      assert.ok(!cs.findSame({ ...same, bucket: 'b2' }) && !cs.findSame({ ...same, bucket: '' }));
      assert.ok(!cs.findSame({ protocol: 'webdav', host: 'dav.test', port: 80, username: 'u' }), '시작 주소가 다르면 다른 서버');
      const fc = path.join(ud, 'cloud-out.json'), ct = new ProfileStore(path.join(ud, 'cloud2.json'));
      cs.exportTo(fc, true, '암호', [c1.id, c2.id]);
      assert.ok(!fs.readFileSync(fc, 'utf8').includes('비밀키'));
      ct.importFrom(fc, '암호', null, 'new');
      const [i1, i2] = ct.list().map((x) => ct.getFull(x.id));
      assert.deepStrictEqual([i1.region, i1.bucket, i1.pathStyle, i1.password], ['ap-northeast-2', 'b1', false, '비밀키+/']);
      assert.deepStrictEqual([i2.secure, i2.basePath, i2.port], [false, '/한 글', 80]);
      assert.strictEqual(ct.peekImport(fc).items.filter((x) => x.dup).length, 2);
      cs.save({ id: c1.id, bucket: 'b9' });
      assert.strictEqual(cs.getFull(c1.id).name, 'b9', '자동으로 지은 이름은 버킷을 따라감');
    }

    // ---- 스크립트 내보내기 / 가져오기 ----
    const { ScriptStore } = require('../src/main/scripts');
    const iconv = require('iconv-lite');
    const ss = new ScriptStore(path.join(ud, 'scripts.json'));
    const profs = io.list();
    const s1 = ss.save({ name: '원격1', kind: 'remote', content: 'whoami', targets: [a1.id, a2.id] });
    const s2 = ss.save({ name: '로컬1', kind: 'local', interp: 'cmd', content: '@echo off\necho 한글', target: a1.id });
    ss.save({ id: s1.id, schedule: { enabled: true, type: 'daily', time: '09:00' } });
    assert.ok(ss.list().find((x) => x.id === s1.id).schedule.since, '예약 기준 시각');
    const fs1 = path.join(ud, 'sc.json');
    assert.strictEqual(ss.exportTo(fs1, [s1.id, s2.id], profs), 2);
    const exp = JSON.parse(fs.readFileSync(fs1, 'utf8'));
    assert.ok(!JSON.stringify(exp).includes(a1.id), '프로파일 id 대신 서버 정보로 저장');
    assert.strictEqual(exp.scripts[0].targetRefs[0].host, 'ha');
    assert.throws(() => ss.peekImport(fx), /서버 목록 파일/);
    assert.throws(() => io.peekImport(fs1), /스크립트 파일/);
    // 다른 PC 흉내: 프로파일 하나만 있는 상태
    const ss2 = new ScriptStore(path.join(ud, 'scripts2.json'));
    const pkS = ss2.peekImport(fs1);
    assert.deepStrictEqual(pkS.items.map((x) => x.name), ['원격1', '로컬1']);
    const other = [{ id: 'P-HA', protocol: 'ssh', host: 'ha', port: 22, username: 'ua', name: 'A' }];
    const ir = ss2.importFrom(fs1, { indices: [0, 1] }, other);
    assert.strictEqual(ir.count, 2);
    assert.strictEqual(ir.unmatched, 1, 'hb 는 없음');
    const g1 = ss2.list().find((x) => x.id === ir.ids[0]);
    assert.deepStrictEqual(g1.targets, ['P-HA']);
    assert.strictEqual(g1.schedule.enabled, false, '가져온 예약은 꺼짐');
    assert.strictEqual(g1.schedule.time, '09:00');
    assert.ok(!exp.scripts[0].schedule.since, '실행 기록은 내보내지 않음');
    assert.strictEqual(ss2.list().find((x) => x.id === ir.ids[1]).target, 'P-HA');
    ss2.importFrom(fs1, { indices: [0] }, other);
    assert.ok(ss2.list().some((x) => x.name === '원격1 (2)'), '같은 이름은 (2)');
    // 스크립트 파일 하나 (CP949 .bat / UTF-8 BOM .ps1)
    const bat = path.join(ud, '배치.bat');
    fs.writeFileSync(bat, iconv.encode('@echo off\r\necho 안녕하세요\r\n', 'cp949'));
    assert.strictEqual(ss2.peekImport(bat).interp, 'cmd');
    const rb = ss2.importFrom(bat, { kind: 'local' }, other);
    const gb = ss2.list().find((x) => x.id === rb.ids[0]);
    assert.ok(gb.content.includes('안녕하세요') && gb.interp === 'cmd' && gb.kind === 'local', gb.content);
    const ps = path.join(ud, 'a.ps1');
    fs.writeFileSync(ps, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Write-Output "한글"', 'utf8')]));
    const rp = ss2.importFrom(ps, { kind: 'remote' }, other);
    const gp = ss2.list().find((x) => x.id === rp.ids[0]);
    assert.strictEqual(gp.content, 'Write-Output "한글"');
    assert.strictEqual(gp.kind, 'remote');
    // 원본 파일로 저장: cmd 는 CP949 + CRLF
    const outBat = path.join(ud, 'out.cmd');
    ss.saveRaw(s2.id, outBat);
    assert.strictEqual(iconv.decode(fs.readFileSync(outBat), 'cp949'), '@echo off\r\necho 한글');
    assert.strictEqual(ss.rawExt(s2.id), '.cmd');
    assert.strictEqual(ss.rawExt(s1.id), '.txt');

    // ---- 서버 비밀번호 변경: 보내기 전에 저장(pending) → 성공/실패/모름 ----
    {
      const ps = new ProfileStore();
      const one = ps.save({ name: '단일', host: 'c1', username: 'u', password: 'old1' });
      const mul = ps.save({ name: '목록2', host: 'c2', username: 'u', pwMode: 'multi', pwList: [{ label: 'a', password: 'old1' }, { label: 'b', password: 'other' }] });
      const ftp = ps.save({ name: 'ftp', host: 'c3', protocol: 'ftp', username: 'u', password: 'old1' });
      // 같은 비밀번호를 쓰는 SSH 프로파일 (FTP 제외)
      assert.deepStrictEqual(ps.peersWithPassword(one.id, 'old1').map((x) => x.id), [mul.id]);
      // 실패 → 버림
      ps.beginPwChange(one.id, 'new1', '새');
      assert.strictEqual(ps.getFull(one.id).candidates[0].key, 'pending', '결과 모르는 새 비밀번호가 맨 앞');
      assert.ok(!JSON.stringify(ps.list()).includes('pendingPwEnc'));
      assert.strictEqual(ps.list().find((x) => x.id === one.id).has_pending, true);
      ps.finishPwChange(one.id, false);
      assert.strictEqual(ps.getFull(one.id).candidates[0].key, 'profile');
      assert.strictEqual(ps.getFull(one.id).password, 'old1');
      // 성공 (단일 방식) + 같은 비밀번호 쓰던 목록 프로파일에도
      const two = ps.save({ name: '단일2', host: 'c4', username: 'u', password: 'old1' });
      ps.beginPwChange(one.id, 'new1', '2026-12 변경');
      const r = ps.finishPwChange(one.id, true, [mul.id, two.id]);
      assert.strictEqual(r.peers, 2);
      // 단일 비밀번호였던 다른 프로파일: 목록 방식으로 바뀌고 예전 비밀번호도 남음
      assert.deepStrictEqual(ps.getFull(two.id).candidates.map((c) => c.password), ['new1', 'old1']);
      assert.strictEqual(ps.list().find((x) => x.id === two.id).pwMode, 'multi');
      assert.strictEqual(ps.getFull(one.id).password, 'new1');
      const m2 = ps.getFull(mul.id);
      assert.strictEqual(m2.candidates[0].password, 'new1', '목록 맨 앞 + 최근 성공으로');
      assert.deepStrictEqual(ps.list().find((x) => x.id === mul.id).pwList.map((x) => x.label), ['2026-12 변경', 'a', 'b'], '예전 비밀번호는 남김');
      // 모름(도중에 끊김) → 남아 있다가 그 비밀번호로 접속되면 확정
      ps.beginPwChange(mul.id, 'new2', '셋째');
      assert.strictEqual(ps.getFull(mul.id).candidates[0].key, 'pending');
      assert.ok(ps.markWorking(mul.id, 'pending'));
      const m3 = ps.list().find((x) => x.id === mul.id);
      assert.strictEqual(m3.pwList[0].label, '셋째');
      assert.strictEqual(m3.has_pending, false);
      // 복제·내보내기에는 pending 이 따라가지 않음
      ps.beginPwChange(one.id, 'new9', 'x');
      const dup = ps.duplicate(one.id);
      assert.ok(!ps.list().find((x) => x.id === dup.id).has_pending);
      ps.finishPwChange(one.id, false);
      // 직접 passwd 로 바꾼 비밀번호를 맨 앞에
      ps.addPwFront(mul.id, { label: '직접', password: 'manual1' });
      assert.strictEqual(ps.getFull(mul.id).candidates[0].password, 'manual1');
      // 목록에 있는 것으로 바꾸면 자리는 그대로, 지금 것 바로 다음부터 한 바퀴
      const rot = ps.save({ name: '돌려쓰기', host: 'h', username: 'u', pwMode: 'multi', pwList: [{ label: 'A', password: 'pA' }, { label: 'B', password: 'pB' }, { label: 'C', password: 'pC' }] });
      const next = (cur) => ps.otherPws(rot.id, cur).map((x) => x.label).join('');
      assert.deepStrictEqual([next('pA'), next('pB'), next('pC'), next('없는 것')], ['BC', 'CA', 'AB', 'ABC']);
      ps.beginPwChange(rot.id, 'pB', 'B'); ps.finishPwChange(rot.id, true);
      assert.strictEqual(ps.getFull(rot.id).candidates[0].password, 'pB');
      assert.strictEqual(ps.list().find((x) => x.id === rot.id).pwList.map((x) => x.label + (x.lastOk ? '*' : '')).join(''), 'AB*C');
      assert.deepStrictEqual(ps.otherPws(one.id, 'x'), [], '목록 방식이 아니면 없음');
      void ftp;
    }

    console.log('PROFILE TESTS OK');
  } catch (e) { code = 1; console.log('PROFILE TESTS FAIL', e.stack); }
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) {}
  app.exit(code);
});
