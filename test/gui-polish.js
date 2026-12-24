'use strict';
/**
 * GUI 점검: 헤매지 않게 — 주소를 따라가는 서버 이름, 틀린 사용자 이름 고치기, Ctrl+Z, 버튼 뒤 단축키, 넘친 탭, 같은 이름 탭 번호,
 *          평소 말로 도움말 찾기, 미리보기에서 찾기, 스크립트 [실행] 자리, 일괄 명령 순서, 그룹 옮기기, 알림과 메뉴.
 *   npx electron test/gui-polish.js <출력폴더>
 * 시험 서버(2311~2313)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-polish.js')) || path.join(os.tmpdir(), 'rm-gui-polish');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const put = (d, n, s) => fs.writeFileSync(path.join(d, n), s);
const get = (d, n) => { try { return fs.readFileSync(path.join(d, n), 'utf8'); } catch (_) { return null; } };
for (const [n, s] of [['가.txt', '가\n'], ['나.txt', '나나\n'], ['다.txt', '다다다\n'], ['라.txt', '라라라라\n']]) { put(root, n, s); put(local, n, '내것 ' + s); }
fs.mkdirSync(path.join(root, '폴더')); put(root, '폴더/가.txt', '폴더 안 가\n'); put(root, '폴더/나.txt', '폴더 안 나\n');

const PW = '테스트pw';
for (const p of [2311, 2312, 2313]) startServer(p, 'utf8', root, {});
const P = (id, name, port) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ ...P('z', '하나', 2311), group: '하 그룹' }, P('n', '그룹 없는 서버', 2313), { ...P('a', 'tset@127.0.0.1', 2312), username: 'tset', group: '가 그룹' }, { ...P('b', '둘', 2313), group: '가 그룹' }] }));
put(root, '긴 글.log', Array.from({ length: 3000 }, (_, i) => `${i + 1} 줄 ${i % 1000 === 999 ? 'Error (a+b)' : 'ok'}${i === 1999 ? ' ' + '.'.repeat(400) + ' 끝표시' : ''}`).join('\n'));
fs.writeFileSync(path.join(root, '그림.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
dialog.showMessageBox = async () => ({ response: 0 });

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(60); } return false; };
    const shot = async (n) => { await sleep(200); for (let i = 0; i < 4; i++) { try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); } } };
    const key = async (keyCode, modifiers) => { win.webContents.focus(); for (const type of ['rawKeyDown', ...(keyCode === 'Return' ? ['char'] : []), 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(250); };
    const clickAt = async (sel, n = 1) => { const [x, y] = await js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x + Math.min(50, r.width / 2), r.y + r.height / 2]; })()`); for (let i = 1; i <= n; i++) for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: i }); await sleep(200); };
    const btn = (t) => js(`(() => { const b = [...document.querySelectorAll('.modal-back:last-child .modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`);
    const modal = () => js(`document.querySelector('.modal-back:last-child .modal-title')?.textContent || ''`);
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.term.ready && App.active.dock.files?.state==='open' && App.active.dock.files.remote.view.length && App.active.dock.files.local.view.length`;
    const top = `document.querySelector('.modal-back:last-child')`;
    const names = () => js(`[...${top}.querySelectorAll('.modal-btns button')].map(b => b.textContent)`);
    const typeIn = (sel, v) => js(`(() => { const i = ${top}.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const err = () => js(`${top}?.querySelector('.field-err')?.textContent || ''`);
    const F = `App.active.dock.files`;
    const pick = (k, a) => js(`(() => { const p = ${F}.${k}; p.sel = new Set(p.view.filter(e => ${JSON.stringify(a)}.includes(e.name)).map(e => e.path)); p.anchor = [...p.sel][0]; p.paintSel(); return p.sel.size; })()`);
    const opened = (t) => until(`document.querySelector('.modal-back:last-child .modal-title')?.textContent.includes('${t}')`);
    const gone = () => until(`!document.querySelector('.modal-back')`);
    const jobs = () => js(`[...Transfers.jobs.values()].map(j => j.name + ':' + j.status + (j.savedAs ? ':' + j.savedAs : ''))`);
    const settled = () => until(`[...Transfers.jobs.values()].every(j => !['running', 'queued'].includes(j.status))`);
    const chars = async (s) => { win.webContents.focus(); for (const c of s) win.webContents.sendInputEvent({ type: 'char', keyCode: c }); await sleep(200); };
    const menu = () => js(`[...document.querySelectorAll('#ctxMenu .ctx-item > span:first-child')].map(x => x.textContent)`);
    const focusIn = (sel) => js(`!!document.activeElement.closest(${JSON.stringify(sel)})`);
    const bar = (id) => js(`(() => { const t = App.active.btn.getBoundingClientRect(), b = document.querySelector('#tabbar').getBoundingClientRect(); return t.left >= b.left - 1 && t.right <= b.right + 1; })()`);
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 4`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 800, y: 600 }); await sleep(100);

      // 이름을 짓지 않은 서버: 사용자를 고치면 이름도
      const nameOf = (id) => js(`Profiles.byId('${id}').name`), save = (o) => js(`api.call('profiles:save', ${JSON.stringify(o)}).then(() => Profiles.reload()).then(() => true)`);
      await save({ id: 'a', username: 'admin' }); check('이름 = 사용자@주소 면 사용자를 고칠 때 따라감', await nameOf('a') === 'admin@127.0.0.1', await nameOf('a'));
      await save({ id: 'b', username: 'admin' }); check('지은 이름은 그대로', await nameOf('b') === '둘', await nameOf('b')); await save({ id: 'b', username: 'test' });
      await js(`Profiles.edit(Profiles.byId('a')); true`); await opened('서버 편집');
      const fld = (label) => `[...${top}.querySelectorAll('.form-row')].find(r => r.querySelector('.form-label')?.textContent === '${label}').querySelector('input')`;
      check('편집 창: 짓지 않은 이름은 빈칸', await js(`${fld('이름')}.value`) === '', await js(`${fld('이름')}.value`));
      await js(`(() => { const i = ${fld('사용자')}; i.value = 'tset'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await btn('저장'); await gone(); await until(`Profiles.byId('a').username === 'tset'`);
      check('편집 창에서 사용자를 고쳐도 따라감', await nameOf('a') === 'tset@127.0.0.1' && (await js(`document.querySelector('.profile[data-id="a"] .pname').textContent`)) === 'tset@127.0.0.1', await nameOf('a'));

      // 인증 실패: 저장된 사용자 이름도 그 자리에서 고친다 (서버는 test 만 받음)
      const userSel = 'input:not([type=password]):not([type=checkbox])';
      await js(`App.goServer(Profiles.byId('a')); true`); await opened('인증 실패'); await sleep(100);
      check('인증 실패 창에 저장된 사용자 이름', await js(`${top}.querySelector('${userSel}').value`) === 'tset' && await js(`document.activeElement.type`) === 'password'); await shot('01-authfail');
      await typeIn(userSel, ''); await typeIn('input[type=password]', PW); await btn('다시 연결'); check('사용자를 비우면 알려 줌', /사용자 이름/.test(await err()), await err());
      await typeIn(userSel, 'test'); await btn('다시 연결'); check('고친 이름으로 터미널·파일 모두 연결', await until(both), await modal()); await sleep(300);
      check('접속되면 저장하고 목록·탭 이름도 바뀜', await js(`Profiles.byId('a').username`) === 'test' && await nameOf('a') === 'test@127.0.0.1' && await js(`App.active.titleEl.textContent`) === 'test@127.0.0.1' && await js(`App.tabsOf(Profiles.byId('a')).length`) === 1, [await nameOf('a'), await js(`App.active.titleEl.textContent`), await js(`App.tabsOf(Profiles.byId('a')).length`)]);

      // 바로 연결도 같은 창에서
      await js(`quickConnect(undefined, 'tset@127.0.0.1:2311'); true`); await opened('비밀번호'); await typeIn('input[type=password]', PW); await btn('연결'); await opened('인증 실패');
      check('바로 연결: 할 수 있는 일로 안내', /서버 목록에 저장/.test(await js(`${top}.querySelector('.auth-msg').textContent`)) && !/서버 편집 →/.test(await js(`${top}.textContent`)), await js(`${top}.querySelector('.auth-msg').textContent`));
      await typeIn(userSel, 'test'); await typeIn('input[type=password]', PW); await btn('다시 연결'); await until(both); await sleep(300);
      check('바로 연결: 탭 이름이 바뀌고 서버 목록에는 안 생김', await js(`App.active.titleEl.textContent`) === 'test@127.0.0.1:2311' && await js(`State.profiles.length`) === 4, [await js(`App.active.titleEl.textContent`), await js(`State.profiles.length`)]);
      await js(`quickConnect(undefined, 'test@127.0.0.1:2311'); true`); await sleep(200); check('고친 주소로 다시 치면 그 탭으로', await js(`App.tabs.length`) === 2, await js(`App.tabs.length`));
      await js(`App.closeTab(App.active, { noConfirm: true }).then(() => true)`);

      // Ctrl+Z: 서버 찾기 칸을 건드리지 않는다
      await js(`document.querySelector('#profileSearch').focus(); true`); await chars('ab'); const typed = await js(`document.querySelector('#profileSearch').value`); await key('Backspace'); await key('Backspace');
      for (const k of ['remote', 'local']) {
        await js(`document.querySelector('#toasts').innerHTML = ''; ${F}.${k}.listEl.focus(); true`); await key('Z', ['control']);
        check(`${k} 목록의 Ctrl+Z: 찾기 칸은 그대로, 안내만`, typed === 'ab' && await js(`document.querySelector('#profileSearch').value`) === '' && await focusIn('.flist') && /되돌/.test(await js(`document.querySelector('#toasts').textContent`)), [typed, await js(`document.querySelector('#profileSearch').value`), await js(`document.querySelector('#toasts').textContent`)]);
      }
      await js(`document.querySelector('.more-btn').focus(); true`); await key('Z', ['control']); check('버튼 위의 Ctrl+Z 도', await js(`document.querySelector('#profileSearch').value`) === '');
      await js(`document.querySelector('#profileSearch').focus(); true`); await key('Z', ['control']); check('찾기 칸 안에서는 되돌리기가 됨', await js(`document.querySelector('#profileSearch').value`) !== ''); await js(`(() => { const q = document.querySelector('#profileSearch'); q.value = ''; q.dispatchEvent(new Event('input')); return true; })()`);

      // 버튼·경로 조각을 마우스로 누른 뒤에도 목록 단축키
      const R = '.tabview.active .pane.remote';
      await js(`${F}.remote.go('/폴더').then(() => true)`); await js(`document.body.focus(); document.activeElement.blur(); true`);
      await clickAt(`${R} .pane-head button[title^="상위"]`); await until(`${F}.remote.cwd === '/'`); await sleep(150);
      check('↑ 를 누르면 초점은 목록에', await focusIn('.pane.remote .flist')); await key('F2'); check('이어서 F2', await opened('이름 바꾸기')); await btn('취소'); await gone();
      await js(`${F}.remote.go('/폴더').then(() => true)`); await js(`document.activeElement.blur(); true`); await clickAt(`${R} .crumb`); await until(`${F}.remote.cwd === '/'`); check('경로 조각을 눌러도', await focusIn('.pane.remote .flist'));
      await clickAt(`${R} .crumb.cur`); check('지금 폴더 조각은 그대로 직접 입력', await focusIn('.path-input')); await key('Escape');

      // 미리보기에서 찾기
      await pick('remote', ['긴 글.log']); await js(`${F}.remote.listEl.focus(); true`); await key('Space'); await until(`document.querySelector('.pv-text')`); await sleep(100);
      const cnt = () => js(`document.querySelector('.pv-find .find-count').textContent`), pv = (s) => js(`document.querySelector('.pv-content').${s}`);
      await key('F', ['control']); check('Ctrl+F: 찾기 칸', await focusIn('.pv-find')); await typeIn('.pv-find input', 'error (A+b)'); check('대소문자·기호 그대로 찾고 그 줄로', await cnt() === '1 / 3' && await pv('scrollTop') > 1000, [await cnt(), await pv('scrollTop')]); await shot('02-find');
      const y1 = await pv('scrollTop'); await key('Return'); check('Enter: 다음 (창은 그대로)', await cnt() === '2 / 3' && await pv('scrollTop') > y1 && /미리보기/.test(await modal()), [await cnt(), await modal()]);
      await key('Return', ['shift']); check('Shift+Enter: 이전', await cnt() === '1 / 3', await cnt());
      await typeIn('.pv-find input', '끝표시'); check('옆으로 긴 줄도 보이게', await cnt() === '1 / 1' && await pv('scrollLeft') > 500, [await cnt(), await pv('scrollLeft')]);
      await typeIn('.pv-find input', '없는말'); check('없으면 없음', await cnt() === '없음', await cnt());
      await key('Escape'); check('Esc: 찾기만 닫힘', /미리보기/.test(await modal()) && !(await js(`document.querySelector('.pv-find').offsetParent`)) && await js(`CSS.highlights.size`) === 0); await key('Escape'); check('한 번 더 Esc: 창', !(await modal()));
      await pick('remote', ['그림.png']); await js(`Preview.openFromPane(${F}.remote, ${F}.remote.current()); true`); await until(`document.querySelector('.pv-img')`); await key('F', ['control']); check('그림에서는 찾기 칸이 뜨지 않음', !(await focusIn('.pv-find'))); await key('Escape'); await gone();

      // 알림보다 메뉴가 위
      await js(`document.querySelector('#toasts').innerHTML = ''; App.active.dock.term.pasteHint(); showMenu(innerWidth, innerHeight - 60, Array.from({ length: 8 }, (_, i) => ({ label: '메뉴 항목 ' + i, action() {} }))); true`); await sleep(150);
      check('메뉴가 알림에 가리지 않음', await js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].every(x => { const r = x.getBoundingClientRect(); return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('#ctxMenu'); }) && document.querySelector('.paste-hint').getBoundingClientRect().bottom > document.querySelector('#ctxMenu').getBoundingClientRect().top`)); await shot('03-menu'); await key('Escape'); await js(`document.querySelector('#toasts').innerHTML = ''; true`);

      // 그룹 옮기기
      const grp = async () => { await js(`document.querySelector('.profile[data-id="z"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 120 })); [...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent.startsWith('그룹 옮기기')).click(); true`); await sleep(100); };
      const sub = () => js(`[...document.querySelectorAll('.ctx-sub .ctx-item > span:first-child')].map(x => x.textContent)`), subPick = (t) => js(`[...document.querySelectorAll('.ctx-sub .ctx-item')].find(x => x.textContent === '${t}').click(); true`);
      await js(`Profiles.collapsed.add('가 그룹'); Profiles.render(); true`); await grp(); let m = await sub(); check('그룹 옮기기 메뉴', m.join() === '○ 가 그룹,● 하 그룹,○ 그룹 없음,＋ 새 그룹…', m); await shot('04-group');
      await subPick('○ 가 그룹'); check('있는 그룹으로 (접혀 있으면 펼침)', await until(`Profiles.byId('z').group === '가 그룹' && document.querySelector('.profile[data-id="z"]')`));
      await grp(); await subPick('＋ 새 그룹…'); await opened('새 그룹'); await typeIn('input', '나 그룹'); await btn('확인'); check('새 그룹으로', await until(`Profiles.byId('z').group === '나 그룹'`));
      await grp(); await subPick('○ 그룹 없음'); check('그룹에서 빼기', await until(`Profiles.byId('z').group === ''`)); await save({ id: 'z', group: '하 그룹' });

      // 일괄 명령: 왼쪽 목록과 같은 순서
      await js(`App.openBatch(); true`); await sleep(150);
      const side = await js(`[...document.querySelectorAll('#profileList .group-head')].map(x => x.childNodes[1].textContent)`), bat = await js(`[...document.querySelectorAll('.batch-group')].map(x => x.textContent.trim())`);
      check('일괄 명령의 그룹 순서', bat.join() === side.join() && bat.join() === '가 그룹,하 그룹,(그룹 없음)', [side, bat]); await shot('05-batch');

      // 스크립트: 실행하기 전에는 결과 칸을 접고, [실행] 은 늘 보인다
      const seen = () => js(`(() => { const b = [...document.querySelectorAll('.sc-actions .btn')][0], r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + 10, r.y + r.height / 2) === b; })()`);
      const outOn = () => js(`!!document.querySelector('.sc-out').offsetParent`);
      win.setSize(1100, 640); await sleep(200); await js(`App.openScripts(); true`); await until(`App.active.cur`); await js(`App.active.newScript('local').then(() => true)`); await sleep(150);
      check('내 PC 스크립트: 결과 칸은 접혀 있고 [실행] 이 보임', await seen() && !(await outOn())); check('편집 칸에 맞춤법 표시 없음', await js(`document.querySelector('.sc-content').spellcheck`) === false); await shot('06-script');
      await js(`(() => { const t = document.querySelector('.sc-content'); t.value = '@echo off\\r\\necho HELLO-RUN\\r\\n'; t.dispatchEvent(new Event('input', { bubbles: true })); App.active.run(); return true; })()`);
      const outText = `(() => { const b = App.active.term?.buffer.active; let s = ''; for (let i = 0; b && i < b.length; i++) s += b.getLine(i).translateToString(true) + '\\n'; return s; })()`;
      check('실행하면 결과 칸이 나오고 출력이 보임', await until(`${outText}.includes('HELLO-RUN')`) && await until(`!App.active.runId`) && await outOn() && await seen(), await js(outText)); await shot('07-script-run');
      check('결과 칸 글자 폭이 정상', await js(`App.active.term.cols`) > 40, await js(`App.active.term.cols`));
      await js(`[...document.querySelectorAll('.sc-run-head .btn')].find(b => b.textContent === '지우기').click(); true`); check('지우면 다시 접힘', !(await outOn()));

      // 같은 이름 탭에 번호, 스크립트 이름
      const sid = await js(`api.call('scripts:save', { name: '점검 스크립트', kind: 'remote', content: 'echo hi', targets: ['b'], useDefault: true, responders: [] }).then(s => s.id)`);
      await js(`App.openTerminal(Profiles.byId('b')); true`); await until(`App.active.state === 'open'`);
      await js(`(async () => { const s = App.tabs.find(t => t.kind === 'scripts'); App.activate(s); await s.reload('${sid}'); s.run(); return true; })()`); await until(`App.active.kind === 'term' && App.active.scriptName`);
      const tabsB = () => js(`App.tabs.filter(t => t.profile?.id === 'b').map(t => t.titleEl.textContent + '|' + (t.noEl.offsetParent ? t.noEl.textContent : '') + '|' + t.btn.title)`);
      let tb = await tabsB(); check('같은 이름 탭은 둘째부터 번호, 설명에 스크립트 이름', tb[0] === '둘||둘' && tb[1] === '둘|2|둘 (2)\n▶ 스크립트: 점검 스크립트', tb); await shot('08-tabs');
      await js(`App.closeTab(App.tabs.filter(t => t.profile?.id === 'b')[0], { noConfirm: true }).then(() => true)`); tb = await tabsB(); check('하나만 남으면 번호가 없어짐', tb.length === 1 && tb[0].startsWith('둘||둘'), tb);

      // 넘친 탭: 지금 탭이 보인다
      win.setSize(900, 600); await sleep(200); for (let i = 0; i < 7; i++) await js(`App.openTerminal(Profiles.byId('n')); true`); await sleep(200);
      check('새로 연 탭이 보임', await bar()); await js(`App.activate(App.tabs[0]); true`); await sleep(100); check('첫 탭으로 옮기면 그 탭이 보임', await bar());
      await key('9', ['alt']); await sleep(100); check('Alt+9', await js(`App.active === App.tabs[8]`) && await bar()); win.setSize(860, 600); await sleep(250); check('창을 줄여도', await bar()); await shot('09-overflow');
      await js(`for (const t of [...App.tabs]) if (t.kind === 'term' && t.profile.id !== 'a') App.closeTab(t, { noConfirm: true }); true`); await sleep(200); win.setSize(1280, 800); await sleep(200);
      await js(`App.openLocal(); App.splitWith(App.tabs[0]); true`); await sleep(300); await shot('10-split'); await js(`App.tabMenu(App.active, { clientX: 500, clientY: 60 }); true`); await sleep(100); await shot('11-tabmenu'); await key('Escape'); await js(`App.unsplit(); true`);

      // 도움말: 평소에 쓰는 말로
      await js(`Help.open(); true`); await opened('도움말'); const found = async (q) => { await typeIn('.help-find', q); return js(`[...${top}.querySelectorAll('.help-set:not(.hidden) .help-set-row > span')].map(x => x.textContent)`); };
      for (const [q, want] of [['글자 크게', '화면 › 화면 글자 크기'], ['글씨를 크게', '화면 › 화면 글자 크기'], ['폰트', '화면 › 터미널 글꼴'], ['다크', '화면 › 테마'], ['다크 모드', '화면 › 테마'], ['화면 어둡게', '화면 › 테마']]) { const r = await found(q); check(`"${q}" → ${want}`, r.includes(want), r); if (q === '다크 모드') await shot('12-help'); }
      check('화면에 적힌 말 그대로 있으면 그것이 먼저', (await found('글꼴'))[0] === '화면 › 터미널 글꼴', await found('글꼴')); check('없는 말은 그대로 없음', (await found('아무말대잔치')).length === 0);
      await typeIn('.help-find', '연결 끊기'); check('연결 끊기 안내가 메뉴와 같은 말', /파일 더보기 → ⏏ 파일 연결 끊기/.test(await js(`[...${top}.querySelectorAll('li:not(.hidden)')].map(x => x.textContent).join()`))); await btn('닫기'); await gone();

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

require('../src/main/main.js');
