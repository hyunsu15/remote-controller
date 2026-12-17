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
    console.log('PROFILE TESTS OK');
  } catch (e) { console.log('PROFILE TESTS FAIL', e.stack); }
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) {}
  app.exit(0);
});
