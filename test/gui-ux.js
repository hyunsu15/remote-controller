'use strict';
/**
 * GUI 점검: 처음 쓰는 사람 기준 화면 (연결 점, 전송 창 접기, 더보기 메뉴, 다시 연결 하나, 용어, 한 칸 검색, 열린 탭으로 이동, 다른 프로그램에서 가져오기).
 *   npx electron test/gui-ux.js <출력폴더>
 * 시험 서버(2251~2253)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-ux.js')) || path.join(os.tmpdir(), 'rm-gui-ux');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-'), appData = mk('rm-appdata-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // 다른 창에 가려져도 화면을 그대로 그림
fs.writeFileSync(path.join(root, '안내.txt'), '안녕하세요\n');
fs.writeFileSync(path.join(local, '보낼파일.txt'), '보낼 내용\n');
// 다른 프로그램의 목록 (이 폴더에만 만든다)
process.env.APPDATA = appData;
fs.mkdirSync(path.join(appData, 'FileZilla'));
fs.writeFileSync(path.join(appData, 'FileZilla', 'sitemanager.xml'), `<?xml version="1.0"?><FileZilla3><Servers><Folder>웹<Server><Host>127.0.0.1</Host><Port>2253</Port><Protocol>1</Protocol><User>test</User><Pass encoding="base64">${Buffer.from('테스트pw').toString('base64')}</Pass><Name>FZ 웹서버</Name></Server></Folder>
<Server><Host>127.0.0.1</Host><Port>2251</Port><Protocol>1</Protocol><User>test</User><Name>이미 있는 것</Name></Server></Servers></FileZilla3>`);
fs.writeFileSync(path.join(appData, 'WinSCP.ini'), '[Sessions\\WS]\r\nHostName=10.9.9.9\r\nUserName=ws\r\n[Sessions\\dav]\r\nHostName=d\r\nFSProtocol=6\r\n');

const PW = '테스트pw';
const W = { main: { ok: 0, bad: 0, clients: new Set(), size: null } };
startServer(2251, 'utf8', root, { watch: W.main });
startServer(2253, 'utf8', root, {});
const P = (id, name, host, port) => ({ id, name, group: '', protocol: 'ssh', host, port, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('main', '운영', '127.0.0.1', 2251), P('down', '꺼진 서버', '127.0.0.1', 2252), P('far', '먼 서버', '10.0.0.50', 22)] }));
dialog.showMessageBox = async () => ({ response: 0 });

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(80); } return false; };
    // 다른 창에 가려져 있으면 가끔 화면을 못 찍는다 — 다시 해 보고, 그래도 안 되면 점검은 계속
    const shot = async (n) => {
      await sleep(200); // 방금 바뀐 화면이 그려질 때까지
      for (let i = 0; i < 4; i++) {
        try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); }
      }
      log.push('(화면을 찍지 못함: ' + n + ')');
    };
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.files?.state==='open' && App.active.dock.files.remote.cwd`;
    const dbl = (id) => js(`document.querySelector('.profile[data-id="${id}"]').dispatchEvent(new MouseEvent('dblclick', {bubbles:true})); true`);
    const dot = (id) => js(`document.querySelector('.profile[data-id="${id}"] .conn-dot').title`);
    const type = (v) => js(`(() => { const q = document.querySelector('#profileSearch'); q.focus(); q.value = ${JSON.stringify(v)}; q.dispatchEvent(new Event('input')); return [...document.querySelectorAll('#profileList .profile')].map(r => (r.dataset.id || '바로') + (r.classList.contains('enter-target') ? '*' : '')).join(); })()`);
    const enter = () => js(`document.querySelector('#profileSearch').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); true`);
    const menu = (sel) => js(`(() => { document.querySelector('.tabview.active ${sel} .more-btn').click(); return [...document.querySelectorAll('#ctxMenu .ctx-item > span:first-child')].map(x => x.textContent); })()`);
    const pick = (t) => js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent.includes(${JSON.stringify(t)})).click(); true`);
    const seen = (sel) => js(`[...document.querySelectorAll('.tabview.active ${sel}')].filter(x => x.offsetParent !== null).map(x => x.textContent)`);
    const closeAll = () => js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`);
    const btn = (t) => js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='${t}').click(); true`);
    const folded = () => js(`document.querySelector('#xferPanel').classList.contains('collapsed')`);
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await js(`window.removeEventListener('blur', hideMenu); true`); // 다른 창이 앞으로 나와도 메뉴 점검이 흔들리지 않게
      await until(`document.querySelectorAll('.profile').length === 3`);
      // 1. 색 띠 / 연결 점
      check('연결 전 점은 "연결 안 됨"', await dot('main') === '연결 안 됨', await dot('main'));
      check('서버 색은 세로 띠', await js(`(() => { const r = document.querySelector('.profile > .dot').getBoundingClientRect(); return r.width <= 5 && r.height > 20; })()`));
      // 2. 전송 창
      check('시작할 때 전송 창은 접혀 있음', await folded());
      await shot('01-start');
      await dbl('main'); await until(both); await sleep(400);
      check('연결되면 점이 "연결됨"', await dot('main') === '연결됨' && await dot('far') === '연결 안 됨', await dot('main'));
      await shot('02-both');

      // 5. 툴바
      const bars = await seen('.toolbar button');
      check('툴바에 기호만 있는 버튼 없음(⟳ 제외)', !bars.some((b) => /^[^\w가-힣]+$/.test(b.replace(/\s/g, '')) && b !== '⟳'), bars);
      check('파일 툴바 버튼 5개 이하, 터미널 5개 이하', await js(`[App.active.dock.files.el, App.active.dock.term.el].every(e => { const t = [...e.querySelectorAll('.toolbar')].find(x => x.offsetParent && x.querySelector('.more-btn')); return [...t.querySelectorAll('button')].filter(b => b.offsetParent && !b.closest('.view-toggles')).length <= 5; })`), bars);
      const mt = await menu('.dock-wrap');
      check('파일 더보기 메뉴', ['내용으로 찾기', '인코딩 변환', '새 탭으로', '위로', '파일 연결 끊기'].every((k) => mt.some((x) => x.includes(k))), mt);
      await shot('03-more-files');
      const mh = await menu('> .toolbar');
      check('터미널 더보기 메뉴', ['하나 더', '나란히', '동시 입력', '자동으로 맞추기', '글자 크게'].every((k) => mh.some((x) => x.includes(k))) && !mh.some((x) => x.includes('연결 끊기')), mh);
      await pick('자동으로 맞추기'); await sleep(100);
      check('자동으로 맞추기 고르는 메뉴가 열림', await js(`!document.querySelector('#ctxMenu').classList.contains('hidden') && /파일 → 터미널/.test(document.querySelector('#ctxMenu').textContent)`));
      await pick('파일 → 터미널'); await sleep(100);
      check('켜면 툴바에 자동 맞춤 표시', (await seen('.toolbar button')).some((b) => /자동 맞춤/.test(b)), await seen('.toolbar button'));
      await js(`DockPrefs.follow = 'off'; for (const d of Dock.all) d.drawFollow(); true`);
      await menu('.dock-wrap'); await pick('인코딩 변환'); await sleep(100);
      check('내용 변환 메뉴가 열림', await js(`!document.querySelector('#ctxMenu').classList.contains('hidden')`));
      await js(`hideMenu(); true`);
      for (const w of [1000, 820]) {
        win.setSize(w, 700); await sleep(350); await shot('04-narrow-' + w);
        check(`폭 ${w}: 더보기 버튼이 화면 안`, await js(`[...document.querySelectorAll('.tabview.active .more-btn')].filter(b => b.offsetParent).every(b => b.getBoundingClientRect().right <= innerWidth + 1)`), await js(`[...document.querySelectorAll('.tabview.active .more-btn')].map(b => b.getBoundingClientRect().right + '/' + innerWidth)`));
      }
      win.setSize(1280, 800); await sleep(300);

      // 6. 용어
      check('패널 이름은 내 PC / 서버', (await seen('.pane-title')).join() === '내 PC,서버', await seen('.pane-title'));
      check('한글 인코딩 칸은 평소에 숨기고 더보기에', (await seen('.enc-wrap')).length === 0 && mh.some((x) => x.startsWith('한글 인코딩: 자동')), await seen('.enc-wrap'));
      const words = await js(`[...document.querySelectorAll('#app *')].flatMap(e => [e.title, e.placeholder, ...[...e.childNodes].filter(n => n.nodeType === 3).map(n => n.data)]).filter(t => t && /로컬|프로파일|원격(?! 종합 관리)/.test(t))`);
      check('화면에 로컬/원격이라는 말이 남지 않음', !words.length, words);

      // 2. 전송: 접힌 채 한 줄로 보이고, 직접 누를 때만 펼치고 접는다
      await js(`Transfers.collapse = ((f) => function (c) { if (!c) window.__opened = true; return f.call(this, c); })(Transfers.collapse); true`);
      const send = () => js(`(async () => { const f = App.active.dock.files; await f.local.refresh(); f.local.sel.clear(); f.local.sel.add(f.local.view.find(x => x.name === '보낼파일.txt').path); await api.call('xfer:policy', 'overwrite'); return JSON.stringify([...f.local.sel]); })()`);
      await send();
      await js(`App.active.dock.files.local.transferSelected(); true`);
      check('파일이 도착함', await until(`[...Transfers.jobs.values()].some(j => j.status === 'done')`) && fs.existsSync(path.join(root, '보낼파일.txt')));
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 600, y: 200 });
      check('전송해도 펼치지 않음', await folded() && !(await js(`!!window.__opened`)));
      check('끝나면 한 줄에 결과', await until(`/✔ 보낼파일\\.txt/.test(document.querySelector('#xferSummary').textContent)`, 3000), await js(`document.querySelector('#xferSummary').textContent`));
      await js(`Transfers.update({ id: 'r1', name: 'r', src: 'x', destDir: 'y', label: '', direction: 'up', status: 'running', doneBytes: 0, totalBytes: 1, files: 1, filesDone: 0 }); Transfers.toggle(); true`); const mid = await folded();
      await js(`Transfers.update({ ...Transfers.jobs.get('r1'), status: 'cancelled' }); Transfers.jobs.delete('r1'); true`);
      await sleep(600); check('전송 중에 펼친 목록은 끝나도 그대로', !mid && !(await folded())); await js(`document.querySelector('#btnXferToggle').click(); true`); check('다시 누르면 한 줄로', await folded());
      await js(`document.querySelector('#btnXferToggle').click(); true`);
      await js(`App.active.dock.files.local.transferSelected(); true`); await until(`[...Transfers.jobs.values()].filter(j => j.status === 'done').length === 2`); await sleep(900);
      check('직접 펼친 뒤에는 접지 않음', !(await folded()));
      await js(`document.querySelector('#btnXferToggle').click(); true`);
      await js(`Transfers.update({ id: 'e1', name: 'x', src: 'x', destDir: 'y', label: '', direction: 'up', status: 'running', doneBytes: 0, totalBytes: 1, files: 1, filesDone: 0 }); Transfers.update({ ...Transfers.jobs.get('e1'), status: 'error', error: '시험 오류' }); true`); await sleep(900);
      check('오류가 나도 펼치지 않고 한 줄에 알림', await folded() && /✘ 실패.*시험 오류/.test(await js(`document.querySelector('#xferSummary').textContent`)), await js(`document.querySelector('#xferSummary').textContent`));
      await shot('05-xfer-error');
      await js(`document.querySelector('#btnXferClear').click(); true`);

      // 1·4. 끊기면 점이 바뀌고, 하나의 버튼으로 둘 다 연결
      for (const c of W.main.clients) c.end();
      check('끊기면 점이 "연결됨"이 아님', await until(`document.querySelector('.profile[data-id="main"] .conn-dot').title !== '연결됨'`), await dot('main'));
      await until(both, 15000); await closeAll();
      check('탭을 닫으면 점도 꺼짐', await dot('main') === '연결 안 됨', await dot('main'));
      await dbl('down'); await until(`App.active.dock.term.state==='closed' && App.active.dock.files.state==='closed'`); await sleep(300);
      const re = await seen('.reconnect');
      check('실패하면 다시 연결 버튼이 하나', re.length === 1 && /다시 연결/.test(re[0]), re);
      check('실패한 서버의 점은 "연결 끊김"', await dot('down') === '연결 끊김', await dot('down'));
      await shot('06-down');
      startServer(2252, 'utf8', root, {}); await sleep(300);
      await js(`[...document.querySelectorAll('.tabview.active .reconnect')].find(x => x.offsetParent).click(); true`);
      check('그 버튼 하나로 둘 다 연결', await until(both));
      // 파일이 맨 위일 때도 하나로 둘 다
      await closeAll(); await js(`Settings.set('openMode','files'); true`); await dbl('main'); await until(`App.active?.state==='open'`);
      await js(`App.active.dock.toggle(true); true`); await until(both);
      for (const c of W.main.clients) c.end();
      await until(`App.active.dock.term.state!=='open' && App.active.dock.files.state!=='open'`);
      await js(`App.active.dock.files.retry.stop(); App.active.dock.term.retry && App.active.dock.term.retry.stop(); App.active.dock.syncView(); true`); await sleep(200);
      const re2 = await seen('.reconnect'), stt = await js(`[App.active.dock.term.state, App.active.dock.files.state].join()`);
      check('파일 탭에서도 끊기면 버튼이 하나', stt !== 'closed,closed' || re2.length === 1, { re2, stt });
      await js(`App.active.dock.reconnect(); true`);
      check('파일 탭: 한 번에 둘 다 연결', await until(both), await js(`[App.active.dock.term.state, App.active.dock.files.state].join()`));
      await closeAll(); await js(`Settings.set('openMode','both'); true`);

      // 7. 한 칸
      check('빠른 연결 칸·호스트 키 버튼 없음', await js(`!document.querySelector('#quickConnect') && !document.querySelector('#btnLocalOnly')`));
      let r = await type('운영'); check('이름으로 찾기', r === 'main*', r);
      r = await type('10.0.0.5'); check('비슷한 주소는 저장된 서버로 들어가지 않음', r === '바로*,far', r);
      await shot('07-search-address');
      r = await type('10.0.0.50'); check('똑같은 주소면 저장된 서버', r === '바로,far*', r);
      r = await type('web'); check('없는 이름은 안내', r === '' && await js(`/사용자@주소/.test(document.querySelector('#profileList').textContent)`), r);
      r = await type('root@new.example.com:2200'); check('사용자@주소는 바로 연결', r === '바로*', r);
      r = await type('test@127.0.0.1:2253'); await enter();
      await until(`document.querySelector('.modal-back')`); await js(`[...document.querySelectorAll('.modal .pw-field input')].pop().value = '${PW}'; true`); await btn('연결');
      check('주소 + Enter: 연결, 칸은 비움', await until(both) && await js(`document.querySelector('#profileSearch').value === ''`));
      r = await type('127'); check('전에 연결한 주소가 나옴', /바로/.test(r), r);
      await type(''); await closeAll();
      await type('운영'); await enter(); check('이름 + Enter: 연결', await until(both)); await closeAll();

      // 이미 열린 서버: 그 탭으로
      const row = `document.querySelector('.profile[data-id="main"]')`;
      const face = () => js(`[${row}.querySelector('.go').textContent, ${row}.querySelector('.tab-count').classList.contains('hidden') ? '' : ${row}.querySelector('.tab-count').textContent].join('/')`);
      const ctx = () => js(`(() => { ${row}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 90 })); return [...document.querySelectorAll('#ctxMenu .ctx-item')].map(x => x.textContent); })()`);
      const nTabs = () => js(`App.tabs.length`);
      const stats = () => js(`[App.active.dock.term?.state, App.active.dock.files?.state].join()`);
      check('안 열린 서버는 [연결]', await face() === '연결/', await face());
      const logins0 = W.main.ok;
      await dbl('main'); await dbl('main'); await dbl('main');
      check('연결 중에 여러 번 더블클릭해도 탭 하나', await until(both) && await nTabs() === 1, await nTabs());
      const once = W.main.ok - logins0;
      check('열린 서버는 [탭 보기]', await face() === '탭 보기/', await face());
      await dbl('main'); await sleep(50);
      check('보고 있던 탭이면 반짝임', await js(`App.active.btn.classList.contains('here')`));
      await sleep(400); check('다시 접속하지 않음', W.main.ok - logins0 === once && await nTabs() === 1, { ok: W.main.ok - logins0, once });
      await js(`App.openLocal(); true`); await sleep(100); await dbl('main');
      check('다른 탭을 보다가 더블클릭: 그 탭으로', await js(`App.active.profile?.id === 'main'`) && await nTabs() === 2);
      await sleep(100); check('이동하면 바로 입력할 수 있음', await js(`!!document.activeElement.closest('.term-box')`), await js(`document.activeElement.className`));
      let m = await ctx();
      check('우클릭 메뉴: 이동이 먼저, 그 아래 새 탭', /열린 탭으로 이동.*Enter/.test(m[0]) && /새 탭으로 열기/.test(m[1]) && /터미널만/.test(m[2]) && /파일만/.test(m[3]), m);
      await shot('12-menu-opened');
      await pick('새 탭으로 열기'); await until(both);
      check('새 탭으로 열기: 탭이 늘고 개수 표시', await nTabs() === 3 && await face() === '탭 보기/탭 2', await face());
      m = await ctx(); await shot('13-menu-two-tabs');
      check('탭이 여럿이면 고를 수 있음', /열린 탭 2개/.test(m[0]) && /3번째 탭.*보는 중.*Enter/.test(m[1]) && /1번째 탭/.test(m[2]), m);
      await pick('1번째 탭'); check('고른 탭으로 이동', await js(`App.tabs.indexOf(App.active)`) === 0);
      await js(`App.openLocal(); true`); await dbl('main');
      check('여럿이면 최근에 본 탭으로', await js(`App.tabs.indexOf(App.active)`) === 0, await js(`App.tabs.indexOf(App.active)`));
      // 찾기 칸 / 주소
      await js(`App.openLocal(); true`); await type('운영'); await enter();
      check('찾기 칸 Enter 도 그 탭으로', await nTabs() === 3 && await js(`App.active.profile?.id === 'main'`));
      await type('test@127.0.0.1:2251');
      check('친 주소가 열려 있으면 안내도 "이동"', await js(`document.querySelector('.quick-row .psub').textContent`) === '열린 탭으로 이동');
      await js(`App.openLocal(); quickConnect(undefined, 'test@127.0.0.1:2251'); true`); await sleep(150);
      check('같은 주소를 쳐도 그 탭으로', await nTabs() === 3 && await js(`App.active.profile?.id === 'main'`), await nTabs());
      await js(`App.active.dock.setVisible('files', false); true`); await type('운영');
      await js(`document.querySelector('#profileSearch').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', shiftKey:true, bubbles:true})); true`); await sleep(150);
      check('Shift+Enter: 그 탭에서 파일을 켬', await nTabs() === 3 && await js(`App.active.dock.visible('files')`));
      await closeAll();
      check('모두 닫으면 다시 [연결]', await face() === '연결/', await face());
      // 끊긴 탭: 가서 바로 다시 연결 (자동 재연결은 꺼 둔 상태)
      await js(`Settings.set('autoReconnect', false); true`);
      await dbl('main'); await until(both); await js(`App.openLocal(); true`);
      for (const c of W.main.clients) c.end();
      await until(`App.tabs[0].dock.term.state === 'closed' && App.tabs[0].dock.files.state === 'closed'`);
      const logins1 = W.main.ok;
      await dbl('main'); check('끊긴 탭: 이동하면서 둘 다 연결', await until(both) && await nTabs() === 2, await stats());
      await sleep(400); check('끊긴 탭: 접속은 한 벌만', W.main.ok - logins1 <= once, { again: W.main.ok - logins1, once });
      await js(`App.active.dock.setVisible('files', false); App.active.dock.files.setStatus('closed', '시험'); true`); await dbl('main'); await sleep(500);
      check('숨겨 둔 쪽은 건드리지 않음', await stats() === 'open,closed', await stats());
      await js(`Settings.set('autoReconnect', true); true`);
      // 주소를 고친 서버: 옛 주소의 탭으로 가지 않음
      check('주소를 고치면 옛 탭으로 가지 않음', await js(`App.tabsOf({ ...Profiles.byId('main'), host: '10.1.1.1' }).length === 0 && App.tabsOf(Profiles.byId('main')).length === 1`));
      await closeAll();

      // 같은 이름 충돌 창과 빈 목록
      const J = JSON.stringify;
      for (const n of ['겹침1.txt', '겹침2.txt', '겹침3.txt']) { fs.writeFileSync(path.join(local, n), 'NEW ' + n); fs.writeFileSync(path.join(root, n), '옛것'); }
      fs.writeFileSync(path.join(local, '설정.txt'), 'NEW-1\nNEW-2\n'); fs.writeFileSync(path.join(root, '설정.txt'), 'old\n');
      fs.writeFileSync(path.join(local, '끊김.txt'), '0123456789'); fs.writeFileSync(path.join(root, '끊김.txt'), '0123');
      fs.mkdirSync(path.join(root, '빈폴더')); fs.mkdirSync(path.join(root, '숨김만')); fs.writeFileSync(path.join(root, '숨김만', '.env'), 'x');
      fs.mkdirSync(path.join(root, '안쪽')); fs.writeFileSync(path.join(root, '안쪽', '깊은파일.txt'), 'x');
      await js(`api.call('xfer:policy', 'ask')`); await dbl('main'); await until(both); await js(`App.active.dock.files.local.refresh()`); await until(`App.active.dock.files.local.view.length >= 5`);
      const F = `App.active.dock.files`, top = `document.querySelector('.modal-back')`;
      const up = (...ns) => js(`(() => { const p = ${F}.local; p.sel = new Set(p.view.filter(x => ${J(ns)}.includes(x.name)).map(x => x.path)); p.paintSel(); p.xferBtn.click(); })()`);
      const has = (t) => js(`${top}.innerText.includes(${J(t)})`);
      await up('설정.txt'); await until(top);
      check('다른 파일이면 이어서 올리기가 없음', !(await has('이어서 올리기')) && !(await has('나머지')), await js(`${top}.innerText`));
      check('어느 쪽 파일인지 이름으로', await has('내 PC 파일') && await has('서버 파일')); await shot('07a-conflict'); await btn('건너뛰기'); await until(`!${top}`);
      check('건너뛰면 서버 파일 그대로', fs.readFileSync(path.join(root, '설정.txt'), 'utf8') === 'old\n');
      await up('끊김.txt'); await until(top); check('끊긴 파일이면 이어서 올리기', await has('이어서 올리기') && await has('4 B 뒤부터 올립니다'), await js(`${top}.innerText`)); await shot('07b-resume');
      await btn('⏩ 이어서 올리기'); await until(`!${top}`);
      for (let i = 0; i < 40 && fs.readFileSync(path.join(root, '끊김.txt'), 'utf8') !== '0123456789'; i++) await sleep(50);
      check('이어서 올린 결과', fs.readFileSync(path.join(root, '끊김.txt'), 'utf8') === '0123456789');
      await up('겹침1.txt', '겹침2.txt', '겹침3.txt'); await until(top); check('여러 개: 나머지에도 적용', await has('함께 고른 나머지(2개)에도'), await js(`${top}.innerText`)); await shot('07c-many');
      await js(`${top}.querySelector('input[type=checkbox]').click(); true`); await btn('덮어쓰기');
      const done3 = () => [1, 2, 3].every((i) => fs.readFileSync(path.join(root, `겹침${i}.txt`), 'utf8') === `NEW 겹침${i}.txt`);
      for (let i = 0; i < 60 && !done3(); i++) await sleep(50);
      check('한 번 답하면 세 개 모두, 다시 묻지 않음', done3() && await js(`!${top}`));
      const note = () => js(`${F}.remote.listEl.querySelector('.list-empty')?.innerText || ''`);
      const go = (d) => js(`${F}.remote.go(${J(d)})`), filter = (v) => js(`(() => { const p = ${F}.remote; p.filterInput.value = ${J(v)}; p.renderList(); })()`);
      check('파일이 있으면 안내 없음', await note() === '');
      await go('/빈폴더'); check('빈 폴더 안내', await note() === '빈 폴더입니다.', await note());
      await js(`(() => { const p = ${F}.remote; if (p.showHidden) p.toggleHidden(); })()`);
      await go('/숨김만'); check('숨김 파일만 있을 때', /숨김 파일만 1개/.test(await note()), await note());
      await js(`[...${F}.remote.listEl.querySelectorAll('.list-empty button')].find(b => b.textContent === '숨김 파일 보기').click(); true`); check('버튼으로 숨김 파일 보기', await js(`${F}.remote.view.length === 1`)); await js(`${F}.remote.toggleHidden(); true`);
      await go('/'); await filter('깊은'); check('찾는 이름이 없을 때', /"깊은"/.test(await note()), await note()); await shot('07d-none');
      await js(`[...${F}.remote.listEl.querySelectorAll('.list-empty button')].find(b => b.textContent.includes('하위 폴더까지')).click(); true`);
      check('하위 폴더까지 이어서 찾음', await until(`document.querySelector('.qo-item')?.textContent.includes('깊은파일.txt')`) && await js(`document.querySelector('.qo-input').value === '깊은'`)); await shot('07e-quick');
      check('개발자 말 없음', !/SSH find|수집/.test(await js(`${top}.innerText`)), await js(`${top}.innerText`)); await btn('닫기'); await until(`!${top}`);
      await js(`[...${F}.remote.listEl.querySelectorAll('.list-empty button')].find(b => b.textContent === '찾기 지우기').click(); true`); check('찾기 지우기', await note() === '' && await js(`${F}.remote.filterInput.value === ''`));
      // 내용으로 찾기: 쉬운 말, 파일 종류는 .txt 로 써도 됨
      await js(`ContentSearch.open(${F}.remote); true`); await until(`document.querySelector('.sr')`); await sleep(100);
      check('내용으로 찾기 창에 개발자 말 없음', !/grep|패턴|Aa|\.\*/.test(await js(`${top}.innerText`)), await js(`${top}.innerText`)); await shot('07f-content');
      const grep = async (q, inc) => { await js(`(() => { const i = document.querySelectorAll('.sr-form input'); i[0].value = ${J(q)}; i[2].value = ${J(inc)}; ${top}.querySelector('.sr-form .btn.primary').click(); })()`); await sleep(100); await until(`!${top}.querySelector('.sr-form .btn.primary').disabled`); return js(`document.querySelector('.sr-list').innerText`); };
      let sr = await grep('안녕하세요', '.txt'); check('파일 종류 .txt', /안내.txt/.test(sr), sr);
      await js(`document.querySelector('.sr-row').click(); true`); check('결과를 누르면 그 줄을 강조해 미리보기', await until(`document.querySelector('.pv-hl')`, 4000) && /안내.txt : 1/.test(await js(`${top.replace("document.querySelector('.modal-back')", "[...document.querySelectorAll('.modal-back')].pop()")}.innerText`))); await js(`[...document.querySelectorAll('.modal-back')].pop().querySelector('.modal-btns button').click(); true`); await until(`document.querySelectorAll('.modal-back').length === 1`);
      sr = await grep('없는말', '*.log'); check('못 찾으면 다음에 할 일', /"없는말"/.test(sr) && /파일 종류를/.test(sr), sr); await shot('07g-content-none'); await btn('닫기'); await until(`!${top}`);
      // 탭 우클릭: 자주 쓰는 것부터, 쓸 수 없는 것은 없음
      const tabMenu = () => js(`(() => { const t = App.active; App.tabMenu(t, { clientX: 300, clientY: 20 }); const m = document.querySelector('#ctxMenu'); return { items: [...m.querySelectorAll('.ctx-item > span:first-child')].map(x => x.textContent), off: m.querySelectorAll('.disabled').length, scroll: m.scrollHeight > m.clientHeight + 1 }; })()`);
      let tm = await tabMenu(); check('탭 하나일 때 메뉴', tm.items[0] === '같은 연결 새 탭' && tm.items.indexOf('닫기') < 6 && !tm.off && !tm.items.some((x) => /다른 탭|오른쪽 탭|왼쪽 탭|모두 닫기/.test(x)), tm); await js(`hideMenu(); true`);
      await js(`App.openBatch ? App.openBatch() : document.querySelector('#btnBatch').click(); document.querySelector('#btnScripts').click(); App.activate(App.tabs[1]); App.activate(App.tabs[0]); true`); await sleep(200);
      tm = await tabMenu(); const at = (x) => tm.items.findIndex((y) => y.startsWith(x)); check('여러 탭: 스크롤 없이, 드문 닫기는 맨 아래', !tm.scroll && !tm.off && at('다른 탭 모두 닫기') === at('닫기') + 1 && at('오른쪽 탭') > at('서버 편집') && at('모두 닫기') === tm.items.length - 1, tm); await shot('07h-tabmenu'); await js(`hideMenu(); true`);
      await closeAll();

      // 가져오기
      await js(`Profiles.importApps(); true`); await until(`document.querySelector('.modal .pick-list')`); await sleep(100);
      const rows = await js(`[...document.querySelectorAll('.modal .pick-item')].map(x => (x.querySelector('input').checked ? '✓' : '-') + x.textContent)`);
      const mine = rows.filter((x) => /FZ 웹서버|이미 있는 것|WS/.test(x));
      check('찾은 서버: 새것은 체크, 있는 것은 "이미 있음"', mine.length === 3 && mine.find((x) => /FZ/.test(x))[0] === '✓' && mine.find((x) => /WS/.test(x))[0] === '✓' && /^-.*이미 있음$/.test(mine.find((x) => /이미 있는 것/.test(x))), rows);
      check('화면에 비밀번호가 나오지 않음', !(await js(`document.querySelector('.modal').innerHTML`)).includes(PW));
      check('못 가져오는 것도 알려 줌', await js(`/dav.*WebDAV/.test(document.querySelector('.modal').textContent)`));
      await shot('08-import');
      await btn('가져오기'); await until(`State.profiles.some(p => p.name === 'FZ 웹서버')`);
      const p = await js(`State.profiles.find(p => p.name === 'FZ 웹서버')`);
      check('그룹·비밀번호까지 저장', p.group === '웹' && p.has_password && await js(`State.profiles.some(p => p.name === 'WS')`), p);
      const raw = fs.readFileSync(path.join(ud, 'profiles.json'), 'utf8');
      check('저장 파일에 비밀번호 원문 없음', !raw.includes(PW));
      await sleep(300); await shot('09-imported');
      await dbl(p.id); check('가져온 서버로 바로 연결', await until(both)); await closeAll();
      // 처음 쓰는 화면 + 아무것도 못 찾음
      fs.rmSync(path.join(appData, 'WinSCP.ini')); fs.rmSync(path.join(appData, 'FileZilla'), { recursive: true });
      await js(`State.profiles = []; Profiles.render(); true`); await sleep(100); await shot('10-first-run');
      check('첫 화면에 가져오기 버튼', await js(`document.querySelector('#btnWelcomeImport').offsetParent !== null`));
      await js(`Profiles.importApps(); true`); await until(`document.querySelector('.modal-back')`); await sleep(100); await shot('11-import-none');
      await js(`Help.open(); true`); await sleep(200);
      const errs = await js(`JSON.stringify(__errors)`);
      check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await shot('99-error'); } catch (_) {} }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    console.log(log.join('\n'));
    for (const d of [root, local, appData]) fs.rmSync(d, { recursive: true, force: true });
    win.destroy();
    app.exit(failed ? 1 : 0);
  });
});

require('../src/main/main.js');
