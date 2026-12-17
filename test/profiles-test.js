'use strict';
// npx electron test/profiles-test.js  — 프로파일 저장소(DPAPI 암호화, 내보내기/가져오기) 점검
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-prof-'));
app.setPath('userData', ud);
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
    s.save({ id: m.id, pwList: [{ id: ids[2], label: '2분기(수정)' }, { id: ids[1], label: '1분기' }, { label: '3분기', password: 'q3' }] });
    full = s.getFull(m.id);
    assert.deepStrictEqual(full.candidates.map((c) => c.password), ['q2', 'q1', 'q3']);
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
    assert.ok(!fs.readFileSync(f2, 'utf8').includes('q3'));
    const before = s.list().length;
    s.importFrom(f2, '암호2');
    const imp = s.list()[before + s.list().slice(before).findIndex((x) => x.name === '목록')];
    assert.deepStrictEqual(s.getFull(imp.id).candidates.map((c) => c.password), ['q2', 'q1', 'q3', 'q4'], '가져오기 후 목록/최근 성공 순서 유지');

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
    console.log('PROFILE TESTS OK');
  } catch (e) { console.log('PROFILE TESTS FAIL', e.stack); }
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) {}
  app.exit(0);
});
