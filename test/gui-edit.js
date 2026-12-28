'use strict';
/**
 * GUI 점검: 서버 파일 고치기(그사이 바뀜 확인, 재연결 뒤 이어서 올리기, 탭 닫기 안내), 호스트 칸에 주소를 치고 바로 Enter,
 *          새 서버 창의 첫 커서, 좁은 목록에서 이름이 먼저 보이는지.
 *   npx electron test/gui-edit.js <출력폴더>
 * 시험 서버(2431)와 폴더를 스스로 만들어 쓴다. 편집 프로그램은 띄우지 않는다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog, shell } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { startServer } = require('./sftp-server');
const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-edit.js')) || path.join(os.tmpdir(), 'rm-gui-edit');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const file = path.join(root, 'application-config.properties');
fs.writeFileSync(file, 'v1\n'); fs.writeFileSync(path.join(local, '내것.txt'), 'l\n');
const W = { ok: 0, bad: 0, clients: new Set() };
startServer(2431, 'utf8', root, { watch: W });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '시험 서버', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2431, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));
const opened = [], boxes = [];
shell.openPath = async (p) => { opened.push(p); return ''; };
dialog.showMessageBox = async () => ({ response: 0 });
dialog.showMessageBoxSync = (_w, o) => { boxes.push(o); return 1; }; // 종료 확인에서 [취소]
const log = []; let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = () => fs.readFileSync(file, 'utf8');
const wait = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(50); } return false; };

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = (c, ms = 9000) => wait(() => js(`!!(${c})`), ms);
    const shot = async (n) => { await sleep(200); try { fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) {} };
    const key = async (keyCode) => { win.webContents.focus(); for (const type of ['rawKeyDown', ...(keyCode === 'Return' ? ['char'] : []), 'keyUp']) win.webContents.sendInputEvent({ type, keyCode }); await sleep(200); };
    const type = async (s) => { win.webContents.focus(); for (const ch of s) win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(150); };
    const btn = (t) => js(`(() => { const b = [...document.querySelectorAll('.modal-back:last-child .modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`);
    const title = () => js(`document.querySelector('.modal-back:last-child .modal-title')?.textContent || ''`);
    const body = () => js(`document.querySelector('.modal-back:last-child .modal-body')?.textContent || ''`);
    const toasts = () => js(`document.querySelector('#toasts').textContent`);
    const clear = () => js(`document.querySelector('#toasts').innerHTML = ''; true`);
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.term.ready && App.active.dock.files?.state==='open' && App.active.dock.files.remote.view.length`;
    const F = `App.active.dock.files`;
    try {
      win.setSize(1280, 800); win.show(); win.focus(); await until(`document.querySelectorAll('.profile').length === 1`);
      await js(`Settings.set('editorDefault', 'external'); true`); // 여기서는 외부 프로그램으로 고치는 흐름을 본다 (내장 편집기는 gui-editor.js)

      // 새 서버: 첫 커서, 주소 치고 바로 Enter
      await js(`document.querySelector('#btnAddProfile').click(); true`); await sleep(400);
      check('새 서버 창: 커서가 호스트 칸에', await js(`/192/.test(document.activeElement.placeholder || '')`), await js(`document.activeElement.outerHTML.slice(0, 80)`));
      await type('kim@127.0.0.1:2439'); await js(`[...document.querySelectorAll('.modal-btns button')].find(b => b.textContent === '저장하고 연결').textContent`);
      await key('Return'); await until(`State.profiles.length === 2`, 3000); await sleep(400);
      const p = await js(`(() => { const p = State.profiles.find(p => p.id !== 'a') || {}; return [p.name, p.host, p.port, p.username].join('|'); })()`);
      check('주소를 치고 바로 Enter: 호스트·포트·사용자로 나뉨', p === 'kim@127.0.0.1|127.0.0.1|2439|kim', p);
      if (await title()) await key('Escape');
      await js(`(async () => { while (App.tabs.length) await App.closeTab(App.tabs[0], { noConfirm: true }); return true; })()`);

      // 목록: 좁으면 소유자·권한부터 뺀다
      await js(`App.goServer(Profiles.byId('a')); true`); await until(both); await js(`document.querySelector('.srv-tip button')?.click(); true`);
      const cols = () => js(`(() => { const l = ${F}.remote.listEl, r = l.querySelector('.frow:not(.parent)'), n = r.querySelector('.fname'), s = (c) => r.querySelector(c).offsetParent !== null; return { cut: n.scrollWidth > n.clientWidth, perm: s('.c-perm'), owner: s('.c-owner'), hs: l.scrollWidth > l.clientWidth, title: r.querySelector('.c-name').title }; })()`);
      await sleep(300); let c = await cols();
      check('1280: 이름이 잘리지 않고 가로 스크롤도 없음', !c.cut && !c.hs, c);
      check('뺀 소유자는 이름에 마우스를 올리면 나옴', /소유자: test/.test(c.title), c.title); await shot('01-list');
      win.setSize(1700, 800); await sleep(400); c = await cols(); check('넓으면 권한·소유자 모두 보임', c.perm && c.owner && !c.cut && !c.hs, c);
      win.setSize(1280, 800); await sleep(300);

      // 서버 파일 고치기
      const edit = async () => { const n = opened.length; await js(`${F}.remote.refresh().then(() => { ${F}.editRemote(${F}.remote.view.find(e => /config/.test(e.name))); return true; })`); await wait(() => opened.length > n, 4000); await sleep(200); return opened[opened.length - 1]; };
      const l = await edit(); await clear();
      fs.writeFileSync(l, 'v2\n'); check('저장하면 올라감', await wait(() => read() === 'v2\n') && await until(`/업로드했습니다/.test(document.querySelector('#toasts').textContent)`, 3000) && !(await title())); await sleep(300);
      fs.writeFileSync(file, '다른 사람이 고침\n'); fs.writeFileSync(l, 'v3\n');
      check('그사이 바뀌었으면 물어봄', await until(`document.querySelector('.modal-back')`, 4000) && /그사이 바뀌었습니다/.test(await title()), await title()); await shot('02-conflict');
      await key('Return'); check('Enter 는 올리지 않기', !(await title()) && read() === '다른 사람이 고침\n', read());
      await js(`${F}.editRemote(${F}.remote.view.find(e => /config/.test(e.name))); true`); await until(`document.querySelector('.modal-back')`, 3000);
      check('다시 열면 고친 내용을 버릴지 물어봄', /올리지 않은 수정/.test(await title()) && fs.readFileSync(l, 'utf8') === 'v3\n', await title()); await btn('취소'); await sleep(200);
      win.close(); await sleep(300); check('종료할 때 올리지 못한 수정을 알림', boxes.length === 1 && /올리지 못한 수정.*config/.test(boxes[0].detail), boxes);
      fs.writeFileSync(l, 'v4\n'); await until(`document.querySelector('.modal-back')`, 4000); await btn('덮어쓰기'); check('덮어쓰기를 누르면 올라감', await wait(() => read() === 'v4\n')); await sleep(300);

      // 재연결
      await clear(); for (const x of W.clients) x.end(); await until(`${F}.state === 'closed'`, 3000);
      fs.writeFileSync(l, 'v5 끊긴 동안\n'); check('끊긴 동안 저장하면 알림', await until(`/아직 서버에 올리지 못했습니다/.test(document.querySelector('#toasts').textContent)`, 3000), await toasts()); await shot('03-offline');
      check('다시 연결되면 이어서 올라감', await until(both, 12000) && await wait(() => read() === 'v5 끊긴 동안\n')); await sleep(400);
      fs.writeFileSync(l, 'v6 재연결 뒤\n'); check('재연결 뒤 저장도 올라감', await wait(() => read() === 'v6 재연결 뒤\n')); await sleep(400);

      // 탭 닫기
      await js(`App.closeTab(App.active); true`); await until(`document.querySelector('.modal-back')`, 3000);
      check('탭 닫기 확인 창에 연 파일 안내', /탭 닫기/.test(await title()) && /application-config.properties/.test(await body()), await body()); await shot('04-close');
      await clear(); await btn('닫기'); await until(`!App.tabs.length`, 3000); check('확인 창에서 알렸으면 또 알리지 않음', !/편집하려고/.test(await toasts()), await toasts());
      fs.writeFileSync(l, 'v7 닫은 뒤\n'); check('탭을 닫은 뒤 저장하면 알림', await until(`/아직 서버에 올리지 못했습니다/.test(document.querySelector('#toasts').textContent)`, 3000)); await clear();
      await js(`App.goServer(Profiles.byId('a')); true`); check('서버를 다시 열면 이어서 올라감', await until(both) && await wait(() => read() === 'v7 닫은 뒤\n')); await sleep(300); await clear();
      await js(`App.closeTab(App.active, { noConfirm: true }); true`); check('확인 창 없이 닫으면 알림으로', await until(`/편집하려고 연 파일 1개/.test(document.querySelector('#toasts').textContent)`, 3000), await toasts());
      const errs = await js(`JSON.stringify(__errors)`); check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); await shot('99-error'); }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n'); console.log(log.join('\n'));
    for (const d of [root, local]) fs.rmSync(d, { recursive: true, force: true });
    win.destroy(); app.exit(failed ? 1 : 0);
  });
});
require('../src/main/main.js');
