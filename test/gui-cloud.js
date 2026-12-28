'use strict';
/**
 * GUI 점검: 클라우드 저장소(S3 · WebDAV) — 서버 추가 창에서 방식마다 보이는 칸, 주소 나누기, 암호화 경고, 연결 테스트, 저장,
 *          서버 목록·탭·메뉴·폴더 비교의 글, 파일 주고받기, 키 다시 묻기, 바로 연결.
 *   npx electron test/gui-cloud.js <출력폴더>
 * 시험 서버(S3 2490, WebDAV 2491)는 스스로 띄운다. 진짜 저장소에는 접속하지 않는다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog, shell, clipboard } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { startS3 } = require('./s3-server');
const { startDav } = require('./webdav-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-cloud.js')) || path.join(os.tmpdir(), 'rm-gui-cloud');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
fs.writeFileSync(path.join(local, '올릴 파일.txt'), '올릴 내용');
const KEY = 'TESTKEY123', SECRET = '시험/secret+KEY=', DAVPASS = '비밀 번호:1"';
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [
  { id: 'ssh', name: '운영 서버', protocol: 'ssh', host: '10.0.0.1', port: 22, username: 'root' },
  { id: 'aws', name: '백업-버킷', protocol: 's3', host: 's3.ap-northeast-2.amazonaws.com', port: 443, username: 'AKIATEST', region: 'ap-northeast-2', bucket: '백업-버킷' },
  { id: '틀린키', name: '틀린키', protocol: 's3', host: '127.0.0.1', port: 2490, secure: false, username: KEY, bucket: 'bucket', pathStyle: true, localDir: local, passwordEnc: 'plain:' + Buffer.from('틀림').toString('base64') },
] }));
dialog.showMessageBox = async () => ({ response: 0 });
shell.openPath = async () => '';
let copied = null;
clipboard.writeText = (t) => { copied = t; }; // 쓰는 사람의 클립보드는 건드리지 않는다

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors = []; window.addEventListener('error', e => __errors.push(e.message)); window.addEventListener('unhandledrejection', e => __errors.push(String(e.reason && e.reason.message || e.reason))); true`));
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c, true);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (typeof c === 'string' ? await js(`!!(${c})`) : c()) return true; await sleep(60); } return false; };
    const shot = async (n) => { await sleep(250); try { fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) {} };
    const J = JSON.stringify, top = `document.querySelector('.modal-back:last-child')`;
    const btn = (t) => js(`(() => { const b = [...${top}.querySelectorAll('button')].find(b => b.textContent.trim() === ${J(t)}); if (b) b.click(); return !!b; })()`);
    /** 지금 보이는 칸의 이름들 (고급 설정은 펼친 것으로 본다) */
    const rows = () => js(`(() => { const d = ${top}.querySelector('details.adv'); d.open = true; return [...${top}.querySelectorAll('.form-row')].filter(r => r.offsetParent).map(r => r.querySelector('.form-label').textContent || r.querySelector('label.check, button')?.textContent.trim()); })()`);
    const row = (l) => `[...${top}.querySelectorAll('.form-row')].find(r => r.offsetParent && r.querySelector('.form-label').textContent === ${J(l)})`;
    const get = (l) => js(`${row(l)}?.querySelector('input,select')?.value`);
    const set = (l, v) => js(`(() => { const i = ${row(l)}.querySelector('input,select'); i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const warn = () => js(`(() => { const w = ${top}.querySelector('.plain-http'); return w.offsetParent ? w.textContent : ''; })()`);
    /** 창의 내용이 옆으로 넘치거나 글자가 잘리지 않는지: 넘친 것들 */
    const spill = () => js(`(() => { const m = ${top}.querySelector('.modal'), b = m.getBoundingClientRect(); return [...m.querySelectorAll('*')].filter(e => e.offsetParent && !e.closest('datalist')).filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > b.right + 1 || r.left < b.left - 1); }).map(e => e.className + ':' + e.textContent.slice(0, 30)).concat([...m.querySelectorAll('.form-label')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)); })()`);
    const test = async () => { await js(`${top}.querySelector('.conn-test-out').textContent = ''; true`); await btn('🔌 연결 테스트'); await until(`/^[✔✘]/.test(${top}.querySelector('.conn-test-out').textContent)`); return js(`${top}.querySelector('.conn-test-out').textContent`); };
    const prof = (n) => js(`State.profiles.find(p => p.name === ${J(n)})`);
    const card = (n) => js(`(() => { const e = [...document.querySelectorAll('#profileList .profile')].find(e => e.querySelector('.pname')?.textContent === ${J(n)}); return e && { sub: e.querySelector('.psub').textContent, badge: e.querySelector('.badge.s3, .badge.webdav')?.textContent, bg: getComputedStyle(e.querySelector('.badge.s3, .badge.webdav') || e).backgroundColor, over: e.scrollWidth > e.clientWidth + 1 }; })()`);
    const labels = (items) => js(`(${items}).filter(x => x && x.label).map(x => x.label)`);
    const opened = `App.active?.kind === 'files' && App.active.state === 'open' && App.active.remote.view`;
    const names = () => js(`App.active.remote.view.map(e => e.name)`);
    const toasts = () => js(`document.querySelector('#toasts').innerText`);
    const closeAll = () => js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); document.querySelector('#toasts').innerHTML = ''; return true; })()`);
    const status = () => js(`App.active.statusEl.textContent`);
    try {
      const s3 = await startS3(2490, { buckets: ['bucket', 'other'] }), dav = await startDav(2491, { auth: 'digest' });
      const B = s3.store.get('bucket');
      B.set('문서/보고서.txt', { buf: Buffer.from('S3 내용'), mtime: Date.now(), etag: '"1"', headers: {} });
      dav.put('/자료/메모.txt', 'DAV 내용');
      win.setSize(1280, 860); win.show();
      await until(`document.querySelectorAll('#profileList .profile').length === 3`);

      // ---- 방식마다 보이는 칸 ----
      js(`Profiles.edit(null); true`); await until(top);
      const COMMON = ['이름', '그룹', '🔌 연결 테스트', '서버 시작 폴더', '즐겨찾기 폴더', '파일 내용 변환', '내 PC 시작 폴더'];
      const WANT = {
        ssh: ['연결 방식', '서버 주소', '사용자', '비밀번호 방식', '비밀번호', '이름', '그룹', '🔌 연결 테스트', '개인키', '키 암호', '인코딩', '서버 시작 폴더', '즐겨찾기 폴더', '파일 내용 변환', '내 PC 시작 폴더', '접속 후 명령'],
        ftp: ['연결 방식', '서버 주소', '사용자', '비밀번호 방식', '비밀번호', '이름', '그룹', '🔌 연결 테스트', '인코딩', '서버 시작 폴더', '즐겨찾기 폴더', '파일 내용 변환', '내 PC 시작 폴더'],
        ftps: ['연결 방식', '서버 주소', '사용자', '비밀번호 방식', '비밀번호', '이름', '그룹', '🔌 연결 테스트', '인코딩', '서버 시작 폴더', '즐겨찾기 폴더', '파일 내용 변환', '내 PC 시작 폴더', '서버 인증서 검증 안 함 (자체 서명 인증서)'],
        s3: ['연결 방식', '서비스 주소', '지역 (region)', '버킷', '액세스 키', '비밀 키', ...COMMON], // 비우면 AWS
        webdav: ['연결 방식', '주소', '사용자', '비밀번호 방식', '비밀번호', ...COMMON, '서버 인증서 검증 안 함 (자체 서명 인증서)'],
      };
      for (const v of Object.keys(WANT)) { await set('연결 방식', v); const r = await rows(); check(`${v}: 맞는 칸만 보임`, J(r) === J(WANT[v]), r); const o = await spill(); check(`${v}: 창 밖으로 넘치지 않음`, !o.length, o); }
      await set('연결 방식', 'ssh'); check('SSH 로 돌아오면 포트 22', await js(`${top}.querySelector('input.port').value`) === '22');
      await set('연결 방식', 'ftp'); check('FTP 는 21', await js(`${top}.querySelector('input.port').value`) === '21');

      // ---- S3 추가: http 경고, 주소 나누기, 연결 테스트 ----
      await set('연결 방식', 's3'); await set('서비스 주소', 'https://minio.test:9000');
      let r = await rows(); check('직접 적은 주소: 버킷 붙이는 방식과 인증서 옵션이 나옴', r.some((x) => /path-style/.test(x)) && r.some((x) => /인증서/.test(x)), r); check('https 는 경고 없음', await warn() === '', await warn());
      await set('서비스 주소', 'http://127.0.0.1:2490/bucket');
      check('주소에 적은 버킷을 나눔', await get('서비스 주소') === 'http://127.0.0.1:2490' && await get('버킷') === 'bucket', [await get('서비스 주소'), await get('버킷')]);
      check('http 는 암호화되지 않는다고 알림', /암호화되지 않아 파일 내용/.test(await warn()), await warn()); r = await rows(); check('http 면 인증서 옵션이 없음', !r.some((x) => /인증서/.test(x)), r);
      const o1 = await spill(); check('S3: 경고가 나와도 넘치지 않음', !o1.length, o1);
      await btn('저장'); check('액세스 키가 비면 저장하지 않음', await js(`!!${top}`) && await js(`document.activeElement === ${row('액세스 키')}.querySelector('input')`));
      await set('액세스 키', KEY); await set('비밀 키', '틀림'); let out = await test(); check('틀린 키: 이유와 해결 방법', /^✘ 로그인 실패: 비밀 키가 맞지/.test(out) && /다시 복사해/.test(out) && !out.includes('틀림'), out);
      await set('비밀 키', SECRET); await set('버킷', '없는버킷'); out = await test(); check('없는 버킷', /버킷이 없습니다: 없는버킷/.test(out), out);
      await set('버킷', 'bucket'); out = await test(); check('연결 테스트 성공', /^✔ 연결 성공/.test(out), out); await shot('01-s3-dialog');
      const o2 = await spill(); check('S3: 결과가 나와도 넘치지 않음', !o2.length, o2);
      await set('내 PC 시작 폴더', local); await btn('저장하고 연결');
      check('S3 연결됨', await until(`${opened} && App.active.remote.view.length`), [await status(), await toasts()]);
      check('목록', (await names()).includes('문서'), await names());
      let p = await prof('bucket'); check('저장된 값: 이름은 버킷, 비밀 키는 목록에 없음', !!p && p.secure === false && p.port === 2490 && p.pathStyle === true && p.host === '127.0.0.1' && p.encoding === 'auto' && p.has_password && !J(p).includes('secret'), p);
      check('디스크에도 비밀 키 평문이 없음', !fs.readFileSync(path.join(ud, 'profiles.json'), 'utf8').includes('secret+KEY'));

      // ---- 서버 목록 · 탭 · 메뉴 ----
      let c = await card('bucket'); check('서버 목록: 배지와 주소 (액세스 키는 없음)', c && c.badge === 'S3' && c.sub === '127.0.0.1:2490' && !c.over, c);
      c = await card('백업-버킷'); check('AWS: 기본 포트는 적지 않음', c && c.sub === 's3.ap-northeast-2.amazonaws.com', c);
      check('배지 색이 있음', c.bg !== 'rgba(0, 0, 0, 0)', c.bg);
      let m = await labels(`Profiles.openItems(Profiles.byId('aws'))`); check('여는 메뉴에 터미널이 없음', m.length && !m.some((x) => /터미널/.test(x)), m);
      m = await labels(`Profiles.editItems(Profiles.byId('aws'))`); check('비밀번호 변경이 없음', !m.some((x) => /비밀번호 변경/.test(x)), m);
      check('상태: S3 와 버킷', /S3\s+bucket/.test(await status()) && !(await status()).includes(KEY), await status());
      check('터미널 칸·인코딩 고르기가 없음', await js(`!App.active.dock && !App.active.remote.encSel && !App.active.view?.querySelector?.('.pane-status .enc-select')`));
      const ev = `{ clientX: 300, clientY: 200, preventDefault() {}, stopPropagation() {} }`, menuText = () => js(`[...document.querySelectorAll('.ctx')].map(x => x.innerText).join('\\n')`);
      await js(`(() => { const p = App.active.remote; p.sel = new Set([p.view[0].path]); p.menu(${ev}); return true; })()`); await sleep(100);
      m = await menuText(); check('파일 메뉴에 권한 변경·터미널·실시간 보기가 없음', m.length > 10 && !/chmod|터미널|tail/.test(m), m); 
      await js(`App.openServer(Profiles.byId(App.active.profile.id), 'term'); true`); await sleep(300); check('터미널로 열라고 해도 파일로', await js(`App.active.kind`) === 'files'); await js(`App.closeTab(App.active, { noConfirm: true }); true`); await until(opened);
      await js(`App.tabMenu(App.active, ${ev}); [...document.querySelectorAll('.ctx-item')].find(x => /주소 복사/.test(x.textContent)).click(); true`); await sleep(200);
      check('탭의 주소 복사: 주소와 버킷만', copied === 'http://127.0.0.1:2490/bucket', copied);

      // ---- 올리기, 폴더 비교 ----
      const id = await js(`App.active.fsId`);
      await js(`api.call('fs:mkdir', ${J(id)}, '/새 폴더')`); check('폴더 만들기', B.has('새 폴더/'), [...B.keys()]);
      await js(`(() => { const t = App.active; const i = t.local.view.findIndex(e => e.name === '올릴 파일.txt'); return api.call('xfer:enqueue', { sessId: ${J(id)}, direction: 'up', items: [t.local.view[i]], destDir: '/' }); })()`).catch((e) => log.push('올리기 호출: ' + e.message));
      check('올리기', await until(() => B.has('올릴 파일.txt') && String(B.get('올릴 파일.txt').buf) === '올릴 내용'), [...B.keys()]);
      js(`Sync.open(App.active); true`); await until(`${top}?.querySelector('.sync-row, .hint')`); await until(`/올린 시각/.test(${top}.innerText)`);
      check('폴더 비교: 크기만 비교한다고 알림', await js(`(() => { const s = [...${top}.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'size')); return s.value === 'size' && s.disabled && /S3 는 수정 시간이 올린 시각/.test(${top}.innerText); })()`), await js(`${top}.innerText`));
      await btn('닫기') || await btn('취소'); await sleep(150); await closeAll();

      // ---- 틀린 키 다시 묻기 ----
      await js(`App.openServer(Profiles.byId('틀린키')); true`); await until(`${top}?.querySelector('.pw-field')`);
      const ask = await js(`${top}.innerText`); check('다시 물을 때도 키라고 부름', /액세스 키/.test(ask) && /비밀 키를 입력/.test(ask) && !/비밀번호/.test(ask), ask); await shot('02-retry');
      await js(`(() => { const i = ${top}.querySelector('.pw-field input'); i.value = ${J(SECRET)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await btn('다시 연결'); check('맞는 키로 접속', await until(opened), await toasts()); await closeAll();

      // ---- 편집 창: 저장한 값이 그대로 ----
      js(`Profiles.edit(Profiles.byId('aws')); true`); await until(top); r = await rows();
      check('AWS 편집: 주소는 비어 있고 지역·버킷이 채워짐', await get('서비스 주소') === '' && await get('지역 (region)') === 'ap-northeast-2' && await get('버킷') === '백업-버킷' && await get('이름') === '' && !r.some((x) => /path-style|인증서/.test(x)), [r, await get('이름')]);
      await set('지역 (region)', 'eu-west-1'); await btn('저장'); await until(`!${top}`); p = await prof('백업-버킷'); check('지역을 바꾸면 주소도 따라감', p && p.host === 's3.eu-west-1.amazonaws.com' && p.port === 443 && p.secure === true && p.pathStyle === false, p);
      js(`Profiles.edit(Profiles.byId('aws')); true`); await until(top); await set('연결 방식', 'ssh'); await set('서버 주소', '10.0.0.7'); await btn('저장'); await until(`!${top}`); p = await js(`Profiles.byId('aws')`); check('SSH 로 바꾸면 저장소 값이 남지 않음', p.protocol === 'ssh' && p.port === 22 && !p.bucket && !p.region && !p.basePath, p);

      // ---- WebDAV 추가 ----
      js(`Profiles.edit(null); true`); await until(top); await set('서버 주소', `http://${encodeURIComponent('홍길동')}@127.0.0.1:2491/dav/%EC%9E%90%EB%A3%8C/`);
      check('WebDAV 주소를 붙여넣으면 방식·사용자까지 나눔', await get('연결 방식') === 'webdav' && await get('주소') === 'http://127.0.0.1:2491/dav/자료' && await get('사용자') === '홍길동', [await get('연결 방식'), await get('주소'), await get('사용자')]);
      check('WebDAV http 경고', /비밀번호와 파일 내용이 그대로/.test(await warn()), await warn()); await set('비밀번호', DAVPASS); out = await test(); check('WebDAV 연결 테스트', /^✔/.test(out), out); await shot('03-webdav-dialog'); await btn('저장하고 연결');
      check('WebDAV 연결됨', await until(`${opened} && App.active.remote.view.some(e => e.name === '메모.txt')`), [await status(), await toasts()]);
      check('연결되면 창이 닫힘', await js(`!document.querySelector('.modal-back')`));
      c = await card('홍길동@127.0.0.1'); check('WebDAV 목록: 포트와 폴더', c && c.badge === 'WebDAV' && c.sub === ':2491/dav/자료' && !c.over, c); check('WebDAV 상태', /WebDAV\s+홍길동@127\.0\.0\.1/.test(await status()), await status()); await shot('04-webdav-files'); await closeAll();

      // ---- 바로 연결 ----
      const find = (v) => js(`(() => { const i = document.querySelector('#profileSearch'); i.value = ${J(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await find(`http://${encodeURIComponent('홍길동')}@127.0.0.1:2491/dav`); await sleep(100); check('바로 연결 줄: 방식을 따로 묻지 않음', await js(`(() => { const q = document.querySelector('.quick-row'); return !!q && !q.querySelector('select'); })()`));
      await js(`Finder.enter(); true`); await until(`${top}?.querySelector('.pw-field')`); await js(`(() => { const i = ${top}.querySelector('.pw-field input'); i.value = ${J(DAVPASS)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await btn('연결');
      check('바로 연결됨 (다른 폴더의 저장된 서버로 가지 않음)', await until(`${opened} && App.active.remote.view.some(e => e.name === '자료')`), [await status(), await toasts()]);
      check('최근 기록에 비밀번호가 없음', await js(`localStorage.getItem('quickHistory')`).then((h) => /http:\/\/.*127\.0\.0\.1:2491\/dav/.test(h) && !h.includes('비밀'))); await closeAll();
      await find('s3://bucket/a'); await js(`Finder.enter(); true`); await sleep(100); check('s3:// 는 서버 추가로 안내', /서버 추가에서/.test(await toasts()), await toasts()); await find('');

      // ---- 일괄 명령 · 스크립트 대상에서 빠짐 / 밝은 화면 / 좁은 창 ----
      await js(`document.querySelector('#btnBatch').click(); true`); await sleep(400); m = await js(`(App.active.view || App.active.root || App.active.el || document.querySelector('#tabviews')).innerText`); check('일괄 명령 대상에 없음', /운영 서버/.test(m) && !/홍길동@127|틀린키/.test(m), m.slice(0, 400)); await closeAll();
      win.setSize(900, 620); await sleep(300); js(`Profiles.edit(State.profiles.find(p => p.protocol === 'webdav')); true`); await until(top); const o3 = await spill(); check('좁은 창에서도 넘치지 않음', !o3.length, o3);
      check('좁은 창에서도 저장 단추가 보임', await js(`(() => { const b = [...${top}.querySelectorAll('.modal-btns button')].pop().getBoundingClientRect(); return b.bottom <= innerHeight && b.right <= innerWidth; })()`)); await btn('취소');

      const errs = await js(`JSON.stringify(__errors)`);
      check('화면 오류 없음', errs === '[]', errs);
      await s3.close(); await dav.close();
    } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await shot('99-error'); } catch (_) {} }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    console.log(log.join('\n'));
    fs.rmSync(local, { recursive: true, force: true });
    win.destroy();
    app.exit(failed ? 1 : 0);
  });
});

require('../src/main/main.js');
