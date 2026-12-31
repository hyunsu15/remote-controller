'use strict';
/** GUI 점검: 서버 터미널 여러 개 — 다시 로그인하지 않고 열기, 탭·나란히·끝내기, 첫 터미널을 닫아도 남는지, 폴더 맞추기는 보던 터미널만, 끊김, 다시 열기, 한 연결에 셸 하나만 되는 서버 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('terms');
const root = T.mk('root'), pw = 'plain:' + Buffer.from('테스트pw').toString('base64'), W = { ok: 0, bad: 0, clients: new Set(), size: null }, W1 = { ok: 0, bad: 0, clients: new Set(), size: null };
for (const d of ['api', 'web', '문서 모음']) fs.mkdirSync(path.join(root, d));
startServer(2618, 'utf8', root, { watch: W }); startServer(2619, 'utf8', root, { watch: W1, oneChannel: true });
const P = (id, name, port, more) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', passwordEnc: pw, ...more });
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '운영', 2618), P('b', '셸 하나', 2619)] }));
require('electron').dialog.showMessageBox = async () => ({ response: 0 });

T.run(async ({ win, js, until, quiet, title, btn, clear, menu, key, shot, check }) => {
  win.setSize(1280, 800); await until(`document.querySelectorAll('.profile').length === 2`); await js(`localStorage.setItem('termTipDone', '1'); localStorage.setItem('srvTipDone', '1'); true`);
  const D = `App.active.dock.termRoot.deck`, C = `${D}.active`, open = (n = 1) => until(`${D}.terms.length === ${n} && ${C}.state === 'open' && ${C}.ready`);
  const tabs = () => js(`[...${D}.tabs.children].filter((x) => x.offsetParent).map((x) => x.querySelector('.lt-name').textContent + (x.matches('.active') ? '*' : ''))`);
  const text = (t = C) => js(`${t}.outputText()`), run = (s) => js(`${C}.sendText(${JSON.stringify(s + '\r')}); true`), shown = () => js(`[...document.querySelectorAll('.tabview.active .srv-pane')].filter((x) => x.offsetParent).length`);
  const add = async (n) => { await js(`${D}.newBtn.click(); true`); return open(n); }, state = () => js(`tabState(App.active) + ':' + App.active.dotEl.className`);

  // 하나일 때: 탭 줄은 없고 [＋ 새 터미널] 만
  await js(`App.openServer(Profiles.byId('a'), 'both'); true`); await until(`App.active?.dock?.files?.state === 'open'`); await open(); await quiet(); const login = W.ok;
  check('하나면 [＋ 새 터미널] 만 보임', !(await tabs()).length && await js(`${D}.newBtn.textContent === '＋ 새 터미널' && !!${D}.newBtn.offsetParent && !${D}.splitBtn.offsetParent`)); await shot('01-one');

  // 더하기: 보던 폴더에서, 다시 로그인하지 않고
  await js(`App.active.dock.files.remote.go('/api').then(() => true)`); check('＋: 새 터미널이 열림', await add(2)); check('다시 로그인하지 않음', W.ok === login, [W.ok, login]);
  check('파일에서 보던 폴더에서 시작', await until(`${C}.cwd === '/api'`), await text()); await run('echo 둘째'); await until(`${C}.outputText().includes('둘째')`); check('출력은 그 터미널에만', !(await text(`${D}.main`)).includes('둘째')); check('탭 이름은 폴더', (await tabs()).join() === '터미널,api*', await tabs()); await quiet(); await shot('02-two');
  await js(`${D}.tabs.children[0].firstChild.click(); true`); await quiet(); check('탭으로 오가기', (await tabs())[0] === '터미널*' && await shown() === 1 && await js(`document.activeElement === ${D}.main.term.textarea`), await tabs());

  // 폴더 맞추기는 보던 터미널만
  await js(`App.active.dock.termCd('/web'); true`); check('📂 이 폴더로: 보던 터미널만 옮김', await until(`${D}.main.cwd === '/web'`) && await js(`${D}.terms[1].cwd`) === '/api', await js(`${D}.terms.map((t) => t.cwd)`));
  await js(`DockPrefs.follow = 't2f'; ${D}.terms[1].sendText("cd '/문서 모음'\\r"); true`); await until(`${D}.terms[1].cwd === '/문서 모음'`); await quiet(); check('안 보는 터미널의 cd 는 파일을 옮기지 않음', await js(`App.active.dock.files.remote.cwd`) === '/api'); await run('cd /web'); await run('cd /'); check('보던 터미널의 cd 는 파일이 따라옴', await until(`App.active.dock.files.remote.cwd === '/'`)); await js(`DockPrefs.follow = 'off'; true`);

  // 나란히
  await js(`${D}.splitBtn.click(); true`); await quiet(); check('◫ 나란히: 둘 다 보임', await shown() === 2); await js(`${D}.terms[1].term.focus(); true`); await quiet(); check('누른 쪽이 지금 터미널', (await tabs())[1] === '문서 모음*', await tabs()); await shot('03-split');
  check('더보기는 지금 터미널 것', (await js(`App.active.moreItems(document.body).filter((x) => x && x.label).map((x) => x.label)`)).includes('◫ 하나로 보기')); await js(`${D}.splitBtn.click(); true`); await quiet(); check('하나로 보기', await shown() === 1);

  // 첫 터미널을 끝내도 나머지는 그대로
  await js(`${D}.tabs.children[0].querySelector('.lt-x').click(); true`); check('첫 터미널을 닫으면 남은 하나만', await until(`${D}.terms.length === 1`) && !(await title()) && !(await tabs()).length && await shown() === 1); await run('echo 살아있음'); check('남은 터미널과 파일은 그대로', await until(`${C}.outputText().includes('살아있음')`) && await js(`App.active.dock.files.state`) === 'open' && /^open:.*open/.test(await state()) && W.clients.size >= 1, await state());
  check('다시 더하기', await add(2) && W.ok === login, [W.ok, login]); await js(`App.active.dock.files.remote.go('/web').then(() => true)`); check('셋', await add(3)); await quiet();
  await run('exit'); check('exit 하면 그 탭만 닫힘', await until(`${D}.terms.length === 2 && ${C}.state === 'open'`), await tabs());
  await js(`${C}.term.write('\\r\\nrunning job...'); true`); await quiet(); await js(`${D}.tabs.querySelector('.lt-tab.active .lt-x').click(); true`); check('실행 중이면 물어봄', await until(`document.querySelector('.modal-title')?.textContent === '터미널 끝내기'`)); await btn('취소'); await quiet(); check('취소하면 그대로', await js(`${D}.terms.length`) === 2);
  await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true, bubbles: true })); true`); check('Ctrl+Shift+\`: 새 터미널', await open(3)); await js(`${D}.remove(${C}); true`); await quiet();

  // 끊김: 하나씩 다시, 탭에 표시
  await js(`Settings.set('autoReconnect', false); true`); for (const c of [...W.clients]) c.end(); await until(`${D}.terms.every((t) => t.state === 'closed')`); await quiet(); check('끊기면 탭에 끊김', await js(`[...${D}.tabs.querySelectorAll('.lt-tag:not(.hidden)')].map((x) => x.textContent).join()`) === '끊김,끊김' && /^closed/.test(await state()), await state()); await shot('04-lost');
  await clear(); await js(`App.active.dock.reconnect(); true`); check('다시 연결: 보던 터미널과 파일', await until(`${C}.state === 'open' && App.active.dock.files.state === 'open'`, 15000)); const again = W.ok;
  await js(`${D}.activate(${D}.terms.find((t) => t.state === 'closed')); ${C}.askReconnect(); true`); check('다른 터미널도 다시 연결 (로그인은 한 번)', await until(`${D}.terms.every((t) => t.state === 'open')`) && W.ok === again, [W.ok, again]); await js(`Settings.set('autoReconnect', true); true`);

  // 닫았다가 다시 열기
  const dirs = await js(`${D}.dirs()`); await js(`App.closeTab(App.active); true`); await until(`document.querySelector('.modal')`); check('탭을 닫을 때 몇 개인지 알림', /터미널 2개가 모두 닫힙니다/.test(await js(`document.querySelector('.modal').textContent`))); await key('Escape'); await js(`App.closeTab(App.active, { noConfirm: true }).then(() => true)`); for (let i = 0; i < 30 && W.clients.size; i++) await quiet(); check('닫으면 연결도 모두 끊김', !W.clients.size, W.clients.size);
  await js(`App.reopenClosed(); true`); await until(`${C}.state === 'open' && ${D}.terms.length === 2`); await quiet(); check('닫은 탭을 다시 열면 터미널도 함께', (await js(`${D}.dirs()`)).join() === dirs.join() && await js(`${D}.terms[1].opened`) !== true, [await js(`${D}.dirs()`), dirs]);
  await js(`${D}.activate(${D}.terms[1]); true`); check('고르면 그때 연결', await open(2)); await js(`App.closeTab(App.active, { noConfirm: true }).then(() => true)`);

  // 파일 탭에 붙은 터미널에서도
  await js(`App.openFiles(Profiles.byId('a')); true`); await until(`App.active.kind === 'files' && App.active.state === 'open'`); await js(`App.active.dock.toggle(true); true`); await open(); check('파일 탭에 붙은 터미널에서도 더하기', await add(2) && (await tabs()).length === 2, await tabs()); await quiet(); await shot('05-files-tab');
  await js(`${D}.tabs.children[0].querySelector('.lt-x').click(); true`); await until(`${D}.terms.length === 1`); check('첫 터미널을 닫아도 붙은 패널은 그대로', await js(`App.active.dock.shown && App.active.dock.term.state`) === 'open'); win.setSize(900, 640); await add(2); await add(3); await quiet(); await shot('06-narrow'); check('좁아도 탭이 둘 넘게 보임', await js(`(() => { const b = ${D}.tabs.getBoundingClientRect(); return [...${D}.tabs.children].filter((x) => { const r = x.getBoundingClientRect(); return r.width && r.left >= b.left - 1 && r.right <= b.right + 1; }).length; })()`) >= 2); check('좁아도 ＋ 와 ✕ 가 보임', await js(`(() => { const r = ${D}.newBtn.getBoundingClientRect(); return r.width > 10 && r.right <= innerWidth && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === ${D}.newBtn; })()`)); await js(`App.closeTab(App.active, { noConfirm: true }).then(() => true)`); win.setSize(1280, 800);

  // 한 연결에 셸을 하나만 허용하는 서버: 따로 접속해서 연다
  await js(`App.openTerminal(Profiles.byId('b')); true`); await open(); const one = W1.ok; check('셸을 하나만 허용하면 따로 접속', await add(2) && W1.ok === one + 1, [W1.ok, one]); await run('echo 됨'); check('쓸 수 있음', await until(`${C}.outputText().includes('됨')`));
});
