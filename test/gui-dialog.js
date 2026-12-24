'use strict';
/**
 * GUI 점검: 확인 창의 Enter/Esc, 입력하던 내용 보호, 칸 아래 오류, 작은 창 배치, 호스트 키, 설정 탭, 버튼 이름.
 *   npx electron test/gui-dialog.js <출력폴더>
 * 시험 서버(2281)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-dialog.js')) || path.join(os.tmpdir(), 'rm-gui-dialog');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // 다른 창에 가려져도 화면을 그대로 그림
fs.mkdirSync(path.join(root, 'logs'));
for (const f of ['보고서.txt', 'a.txt', 'b.txt', 'c.txt', 'd.txt']) fs.writeFileSync(path.join(root, f), '서버 내용\n');
fs.writeFileSync(path.join(local, '보고서.txt'), '내 PC 의 다른 내용\n');

const PW = '테스트pw';
startServer(2281, 'utf8', root, {});
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [
  { id: 'main', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2281, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') },
] }));
const asked = [];
let answer = 0;
dialog.showMessageBox = async (_w, o) => { asked.push(o); return { response: answer }; };
dialog.showMessageBoxSync = () => 0;

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(60); } return false; };
    const shot = async (n) => {
      await sleep(200);
      for (let i = 0; i < 4; i++) {
        try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); }
      }
      log.push('(화면을 찍지 못함: ' + n + ')');
    };
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.files?.state==='open' && App.active.dock.files.remote.cwd && App.active.dock.files.remote.view.length && App.active.dock.files.local.view.length`;
    const open = () => js(`document.querySelector('.profile[data-id="main"]').dispatchEvent(new MouseEvent('dblclick', {bubbles:true})); true`);
    const closeAll = () => js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`);
    const key = async (keyCode) => { win.webContents.focus(); for (const type of ['rawKeyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode }); await sleep(250); };
    const click = async (x, y) => { for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }); await sleep(250); };
    const btn = async (t) => { const ok = await js(`(() => { const b = [...document.querySelectorAll('.modal-back:last-child .modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`); await sleep(200); return ok; };
    const modals = () => js(`document.querySelectorAll('.modal-back').length`);
    const title = () => js(`document.querySelector('.modal-back:last-child .modal-title')?.textContent || ''`);
    const focus = () => js(`document.activeElement.textContent || document.activeElement.className`);
    const field = (label) => `[...document.querySelectorAll('.modal-back:last-child .form-row')].find(r => r.querySelector('.form-label')?.textContent === '${label}')`;
    const fill = (label, v) => js(`(() => { const i = ${field(label)}.querySelector('input'); i.focus(); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', {bubbles:true})); i.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
    const onServer = () => fs.readFileSync(path.join(root, '보고서.txt'), 'utf8').trim();
    const upload = async () => {
      await js(`(() => { const f = App.active.dock.files; f.local.sel.clear(); f.local.sel.add(f.local.view.find(x => x.name === '보고서.txt').path); f.local.transferSelected(); return true; })()`);
      await until(`document.querySelector('.modal-back')`); await sleep(150);
    };
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 1`);

      // 1. 호스트 키: 처음은 묻지 않음
      await open(); check('처음 접속: 묻지 않고 바로 연결', await until(both) && asked.length === 0, asked);
      const khFile = path.join(ud, 'known_hosts.json');
      const kh = JSON.parse(fs.readFileSync(khFile, 'utf8'));
      check('호스트 키를 기억함', /^SHA256:/.test(kh['127.0.0.1:2281'] || ''), kh);

      // 2. 같은 이름 창
      await upload();
      check('같은 이름 창: 초점은 건너뛰기', await focus() === '건너뛰기', await focus()); await shot('01-conflict');
      await key('Return'); await sleep(300);
      check('Enter: 덮어쓰지 않음', onServer() === '서버 내용' && !(await modals()), [onServer(), await modals()]);
      await upload(); await click(1200, 300);
      check('바깥 클릭으로 닫히지 않음', await modals() === 1);
      await key('Escape'); await sleep(200);
      check('Esc: 작업 취소', !(await modals()) && await until(`[...Transfers.jobs.values()].pop().status === 'cancelled'`) && onServer() === '서버 내용', await js(`[...Transfers.jobs.values()].map(j => j.status)`));
      await upload(); await btn('덮어쓰기');
      check('버튼을 직접 누르면 덮어씀', await until(`[...Transfers.jobs.values()].pop().status === 'done'`) && onServer() === '내 PC 의 다른 내용', onServer());

      // 3. 삭제 확인 창
      await until(both);
      const row = await js(`(() => { const r = [...App.active.dock.files.remote.el.querySelectorAll('[draggable=true]')].find(x => x.textContent.includes('logs')).getBoundingClientRect(); return { x: r.left + 60, y: r.top + 10 }; })()`);
      await click(row.x, row.y); await key('Delete');
      check('삭제 창: 초점은 취소', await title() === '서버에서 영구 삭제' && await focus() === '취소', [await title(), await focus()]);
      await key('Return');
      check('Enter: 취소되고 뒤쪽 폴더도 그대로', !(await modals()) && fs.existsSync(path.join(root, 'logs')) && await js(`App.active.dock.files.remote.cwd`) === '/', await js(`App.active.dock.files.remote.cwd`));
      await key('Delete'); await js(`App.active.dock.files.remote.listEl.focus(); true`); await key('Return');
      check('뒤로 간 초점은 창으로 돌아옴 (폴더가 열리지 않음)', await js(`App.active.dock.files.remote.cwd`) === '/');
      while (await modals()) await btn('취소');
      await js(`App.active.dock.files.remote.listEl.focus(); true`); await key('Delete'); await btn('영구 삭제');
      check('삭제를 누르면 지워짐', await until(`!App.active.dock.files.remote.view.some(x => x.name === 'logs')`) && !fs.existsSync(path.join(root, 'logs')));

      // 4. 작은 창
      const H = () => js(`(() => { const d = App.active.dock, r = (e) => e.getBoundingClientRect(); return { list: Math.round(Math.min(r(d.files.remote.listEl).height, r(d.files.local.listEl).height)), term: Math.round(r(d.term.box).height), bottom: Math.round(r(d.term.box).bottom - r(document.querySelector('#tabviews')).bottom) }; })()`);
      for (const mode of ['both', 'files']) {
        if (mode === 'files') { await closeAll(); await js(`Settings.set('openMode', 'files'); true`); await open(); await until(`App.active?.state === 'open'`); await js(`App.active.dock.toggle(true); true`); await until(both); }
        for (const [w, h] of [[1000, 640], [900, 600]]) {
          win.setSize(w, h);
          for (const x of ['접힘', '펼침']) {
            await js(`Transfers.collapse(${x === '접힘'}); true`); await sleep(300);
            const g = await H();
            check(`${mode} ${w}×${h} 전송 창 ${x}: 파일 3줄 이상, 터미널도 보임`, g.list >= 66 && g.term >= 36 && g.bottom <= 1, g);
            if (h === 600 && x === '펼침') await shot('02-small-' + mode);
          }
        }
        await js(`Transfers.collapse(true); true`); win.setSize(1280, 800); await sleep(250);
      }
      await js(`Settings.set('openMode', 'both'); true`);

      // 5. 버튼 이름 / 사이드바
      const names = await js(`[...document.querySelectorAll('.tabview.active .more-btn')].filter(b => b.offsetParent).map(b => b.textContent).sort()`);
      check('더보기 이름이 구별됨', names.join() === '⋯ 터미널 더보기,⋯ 파일 더보기', names);
      const side = await js(`[...document.querySelectorAll('.side-foot button')].map(b => b.textContent)`);
      check('왼쪽 아래 버튼', side.join() === '⚡ 일괄 명령,📜 스크립트,💻 내 PC 파일·터미널', side);
      await js(`document.querySelector('#btnProfileMenu').click(); true`);
      check('가져오기/내보내기는 ⋯ 메뉴에', await js(`/다른 프로그램에서 가져오기[^]*내보낸 파일[^]*서버 목록 내보내기/.test(document.querySelector('#ctxMenu').textContent)`)); await js(`hideMenu(); true`);
      await closeAll();

      // 6. 호스트 키가 바뀐 서버
      startServer(2282, 'utf8', root, {});
      await js(`api.call('profiles:save', { name: '바뀐 서버', protocol: 'ssh', host: '127.0.0.1', port: 2282, username: 'test', password: ${JSON.stringify(PW)}, encoding: 'utf8' }).then(p => { window.__chg = p; return Profiles.reload(); }).then(() => true)`);
      module.exports.swapKey('127.0.0.1:2282', 'SHA256:예전키');
      await js(`App.openServer(Profiles.byId(__chg.id), 'term'); true`);
      await until(`App.active?.state === 'closed'`);
      check('키가 바뀌면 묻고, 기본은 접속 안 함', asked.length === 1 && asked[0].type === 'warning' && asked[0].defaultId === 0 && asked[0].buttons[0] === '접속 안 함', asked);
      answer = 1; await js(`App.active.reconnect(); true`);
      check('새 키로 바꾸면 접속', await until(`App.active.state === 'open'`) && asked.length === 2, asked.length);
      await closeAll();

      // 7. 서버 추가 창
      const add = async () => { await js(`document.querySelector('#btnAddProfile').click(); true`); await until(`document.querySelector('.modal-back')`); await sleep(150); };
      await add(); await key('Escape'); check('입력이 없으면 Esc 로 바로 닫힘', !(await modals()));
      await add(); await btn('저장하고 연결');
      check('서버 주소가 비면 그 칸 아래에 표시', await js(`${field('서버 주소')}.querySelector('.field-err')?.textContent === '서버 주소를 입력하세요.' && document.activeElement.classList.contains('invalid') && !document.querySelector('.toast')`)); await shot('03-field-error');
      await fill('서버 주소', '10.1.2.3'); check('고치면 표시가 사라짐', await js(`!document.querySelector('.field-err') && !document.querySelector('.invalid')`));
      await click(1200, 300); check('바깥 클릭: 버릴지 물음', await title() === '입력한 내용 버리기' && await focus() === '계속 입력', [await title(), await focus()]); await shot('04-discard');
      await key('Return'); check('Enter: 계속 입력, 내용 그대로', await title() === '새 서버 추가' && await js(`${field('서버 주소')}.querySelector('input').value`) === '10.1.2.3', await title());
      await key('Escape'); await key('Escape'); check('Esc 두 번이어도 내용이 남음', await title() === '새 서버 추가', await title());
      await key('Escape'); await btn('버리고 닫기'); check('버리고 닫기', !(await modals()));
      await js(`Profiles.edit(Profiles.byId('main')); true`); await sleep(200); await js(`${field('비밀번호')}.querySelector('.pw-field button').click(); true`); await sleep(300);
      check('저장된 비밀번호를 보기만 하면 묻지 않음', await js(`${field('비밀번호')}.querySelector('input').value`) === PW); await key('Escape'); check('… 바로 닫힘', !(await modals()), await title());

      // 8. 설정
      await js(`Settings.open(); true`); await sleep(300);
      const vis = () => js(`[...document.querySelectorAll('.settings-grid .form-label')].filter(x => x.offsetParent && x.textContent).map(x => x.textContent)`);
      const tab = async (t) => { await js(`[...document.querySelectorAll('.set-tabs button')].find(b => b.textContent === '${t}').click(); true`); return vis(); };
      check('설정: 화면 탭', (await vis()).join() === '테마,화면 글자 크기,터미널 글자 크기,터미널 글꼴', await vis()); await shot('05-settings-view');
      const fl = await tab('파일'); check('설정: 파일 탭', fl.includes('다운로드 위치') && fl.includes('기본 편집 프로그램') && !fl.includes('테마'), fl); await shot('06-settings-files');
      const tl = await tab('연결 · 터미널'); check('설정: 연결 · 터미널 탭', tl.includes('서버를 열 때') && tl.includes('터미널 단축키'), tl); await shot('07-settings-term');
      check('설정: 보안 탭', (await tab('보안')).join() === '서버 확인 정보'); await tab('화면');
      const fonts = await js(`[...document.querySelectorAll('.set-page select')][0] ? [...[...document.querySelectorAll('.set-page select')][0].options].map(o => o.textContent) : []`);
      check('글꼴 목록: 자동 · 설치된 글꼴 · 직접 입력', fonts[0] === '자동 (권장)' && fonts.includes('Consolas') && fonts[fonts.length - 1] === '직접 입력…', fonts);
      await key('Escape'); check('바꾼 것이 없으면 바로 닫힘', !(await modals()), await title());
      await js(`Settings.open(); true`); await sleep(200);
      await js(`(() => { const s = document.querySelector('.set-page select'); s.value = [...s.options].find(o => o.textContent === 'Consolas').value; s.dispatchEvent(new Event('change')); return true; })()`);
      await key('Escape'); check('바꾸고 Esc: 버릴지 물음', await title() === '입력한 내용 버리기', await title()); await key('Return');
      await btn('저장'); check('글꼴 저장', /^"Consolas"/.test(await js(`Settings.get('termFont')`)), await js(`Settings.get('termFont')`));

      // 9. 스크립트 첫 예제 / 인증 실패 창
      await js(`App.openScripts(); true`); await until(`App.active.items?.length`); await sleep(200);
      check('첫 예제는 쉬운 것', await js(`App.active.items[0].name === '예제) 서버 상태 보기' && !/@expect/.test(App.active.items[0].content)`), await js(`App.active.items.map(x => x.name)`)); await shot('08-scripts');
      await closeAll();
      await js(`quickConnect('term', 'test:틀림@127.0.0.1:2281'); true`); await until(`document.querySelector('.modal-back')`);
      check('인증 실패 창 문구', await js(`document.querySelector('.modal-back .pw-field input').placeholder`) === '비밀번호 다시 입력'); await btn('다시 연결');
      check('비밀번호가 비면 칸 아래에 표시', await js(`document.querySelector('.modal-back .field-err')?.textContent`) === '비밀번호를 입력하세요.'); await shot('09-authfail'); await btn('취소');

      const errs = await js(`JSON.stringify(__errors)`);
      check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await shot('99-error'); } catch (_) {} }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    console.log(log.join('\n'));
    for (const d of [root, local]) fs.rmSync(d, { recursive: true, force: true });
    win.destroy();
    app.exit(failed ? 1 : 0);
  });
});

// 앱이 쓰는 KnownHosts 를 잡아 두어 "예전 키"를 심는다 (파일은 시작할 때만 읽으므로)
const ssh = require('../src/main/ssh');
const seen = [];
ssh.KnownHosts = class extends ssh.KnownHosts { constructor(f) { super(f); seen.push(this); } };
module.exports.swapKey = (hp, fp) => seen[0].set(hp, fp);
require('../src/main/main.js');
