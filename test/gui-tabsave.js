'use strict';
/**
 * GUI 점검: 지난번 탭 다시 열기, 기능 찾기 버튼, 서버가 없을 때 첫 화면, 연결 실패 안내가 한 번만 나오는지.
 *   npx electron test/gui-tabsave.js <출력폴더>
 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('tabsave');
const { ud, mk } = T;

const root = mk('root'), PW = '테스트pw';
fs.mkdirSync(path.join(root, '로그')); fs.mkdirSync(path.join(root, 'conf')); fs.writeFileSync(path.join(root, 'conf', 'app.properties'), 'a=1\n');
startServer(2711, 'utf8', root, {}); startServer(2712, 'utf8', root, {});
const P = (id, name, port, pw = PW) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a', ...(pw && { passwordEnc: 'plain:' + Buffer.from(pw).toString('base64') }) });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '개발 웹', 2711), P('b', '운영 웹', 2712), P('down', '꺼진 서버', 2713), P('ask1', '묻는 서버 1', 2711, ''), P('ask2', '묻는 서버 2', 2712, '')] }));

T.run(async ({ win, js, until, check, quiet, shot, btn, key }) => {
  win.setSize(1200, 780);
  const ready = () => until(`typeof TabSave === 'object' && document.querySelectorAll('.profile').length === 5`);
  await ready();
  for (const k of ['pcTipDone', 'srvTipDone', 'termTipDone']) await js(`localStorage.setItem('${k}', '1'); true`);
  const again = async () => { await js(`window.__old = true; true`); win.webContents.reload(); await until(`!window.__old && typeof TabSave === 'object' && document.querySelectorAll('.profile').length === 5`, 15000); await quiet(); };
  const box = () => js(`document.querySelector('#welcomeTabs').innerText`), press = (t) => js(`[...document.querySelectorAll('#welcomeTabs button')].find((b) => b.textContent === '${t}').click(); true`);
  const tabs = () => js(`App.tabs.map((t) => (t === App.active ? '*' : '') + (t.pinned ? '📌' : '') + t.title).join(' | ')`), saved = () => js(`localStorage.getItem('openTabs') || ''`);

  check('처음에는 지난번 탭 안내가 없음', await box() === '');
  await js(`App.goServer(Profiles.byId('a')); true`); await until(`App.active?.dock?.files?.state === 'open' && App.active.dock.files.remote.cwd`, 12000); await quiet();
  await js(`App.active.dock.files.remote.go('/로그'); true`); await until(`App.active.dock.files.remote.cwd === '/로그'`);
  await js(`App.active.setCwd('/conf'); App.setTitle(App.active, '배포용'); true`);
  await js(`App.openFiles(Profiles.byId('b')); true`); await until(`App.active.state === 'open' && App.active.remote.cwd`, 12000); await js(`App.active.remote.go('/conf'); true`); await until(`App.active.remote.cwd === '/conf'`);
  await js(`App.openLocal(); App.togglePin(App.active); App.activate(App.tabs[2]); true`); await quiet();
  const was = await tabs();
  check('끄기 전에도 저절로 적어 둠 (갑자기 꺼져도 남게)', await until(`JSON.parse(localStorage.getItem('openTabs') || '{"tabs":[]}').tabs.length === 3`));
  check('비밀번호와 주소는 적지 않음', !/테스트pw|passwordEnc|127\.0\.0\.1/.test(await saved()), await saved());

  await again(); check('다시 켜면 첫 화면에서 물음', /지난번에 열어 둔 탭 3개/.test(await box()) && /배포용/.test(await box()) && /운영 웹/.test(await box()) && await tabs() === '', await box()); check('파란 버튼은 하나만', await js(`[...document.querySelectorAll('.welcome .btn.primary')].filter((b) => b.offsetParent).length`) === 1); await shot('01-offer');
  await press('다시 열기');
  check('탭과 순서, 고정, 바꾼 이름, 보던 탭까지 그대로', await until(`App.tabs.length === 3 && App.tabs.every((t) => t.state !== 'connecting')`, 15000) && await until(`App.active === App.tabs[2]`) && await tabs() === was, [await tabs(), was]);
  check('보던 폴더 그대로', await until(`App.tabs[1].dock.files.remote.cwd === '/로그' && App.tabs[2].remote.cwd === '/conf'`, 12000));
  check('터미널도 있던 폴더로', await until(`App.tabs[1].cwd === '/conf'`) && /cd .*\/conf/.test(await js(`App.tabs[1].outputText()`))); await quiet();

  await js(`Settings.set('restoreTabs', 'auto'); true`); await again(); check('바로 열기로 바꾸면 묻지 않고 엶', await until(`App.tabs.length === 3`, 15000) && await box() === ''); await until(`App.tabs.every((t) => t.state !== 'connecting')`, 15000); await quiet();
  await js(`Settings.set('restoreTabs', 'off'); true`); await again(); check('열지 않기', await box() === '' && await tabs() === '');
  await js(`Settings.set('restoreTabs', 'ask'); true`); await again(); check('열지 않은 채 껐다 켜도 남아 있음', /3개/.test(await box()));
  await press('필요 없음'); await again(); check('필요 없다고 하면 다시 묻지 않음', await box() === '');

  // 비밀번호를 물어야 하는 서버 둘: 창은 하나씩
  await js(`localStorage.setItem('openTabs', JSON.stringify({ active: 0, tabs: ['ask1', 'ask2', '없는서버'].map((pid) => ({ kind: 'term', pid, view: {} })) })); true`); await again();
  check('지운 서버는 빼고 셈', /탭 2개/.test(await box()), await box()); await press('다시 열기');
  await until(`document.querySelector('.modal')`); await quiet(); check('비밀번호 창은 한 번에 하나', await js(`document.querySelectorAll('.modal-back').length`) === 1 && await js(`App.tabs.length`) === 1);
  await btn('취소'); await until(`App.tabs.length === 2 && document.querySelector('.modal')`); check('답하면 다음 서버', true); await btn('취소'); await quiet();
  await js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`); await again(); check('직접 모두 닫으면 묻지 않음', await box() === '');

  // 연결 실패: 자세한 안내는 파일 칸에만
  await js(`App.goServer(Profiles.byId('down')); true`); await until(`document.querySelector('.conn-fail')`, 15000); await quiet(); const out = await js(`App.active.outputText()`);
  check('터미널에는 한 줄만', /\[연결 실패\]/.test(out) && /위 파일 칸에 있습니다/.test(out) && !/1\. /.test(out), out);
  check('할 일은 파일 칸에', await js(`document.querySelectorAll('.conn-fail-steps li').length`) >= 2); await shot('02-fail');
  await js(`App.closeTab(App.active, { noConfirm: true }); App.openTerminal(Profiles.byId('down')); true`); await until(`App.active.state === 'closed'`, 15000); await quiet();
  check('파일 칸이 없으면 터미널에 모두', /1\. /.test(await js(`App.active.outputText()`))); await js(`App.closeTab(App.active, { noConfirm: true }); true`);

  // 기능 찾기
  const rows = () => js(`[...document.querySelectorAll('.lp-item')].map((x) => x.querySelector('.qo-name').textContent + (x.querySelector('.qo-path') ? ' — ' + x.querySelector('.qo-path').textContent : ''))`);
  const find = async (t) => { await js(`(() => { const i = document.querySelector('.qo-input'); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event('input')); return true; })()`); await quiet(); return rows(); };
  await js(`App.openFiles(Profiles.byId('a')); true`); await until(`App.active.state === 'open' && App.active.remote.cwd`, 12000); await quiet();
  await js(`document.querySelector('#btnFind').click(); true`); await until(`document.querySelector('.qo-input')`); check('누르면 할 수 있는 일이 바로 나옴', (await rows()).length > 20, (await rows()).length); await shot('03-find');
  let r = await find('비교'); check('메뉴 안에 있는 것도 찾음: 비교', r.some((x) => /^폴더 비교 \/ 동기화/.test(x)), r);
  r = await find('인코딩'); check('인코딩', r.length > 0, r); r = await find('가져오기'); check('왼쪽 위 메뉴: 가져오기', r.some((x) => /PuTTY/.test(x)), r);
  r = await find('숨김 파일'); check('어느 메뉴에 있는지도 보임', r.filter((x) => /숨김 파일 보기 — .*(내 PC|서버) 패널/.test(x)).length === 2, r);
  await find('폴더 비교'); await key('Enter'); check('고르면 바로 실행', await until(`document.querySelector('.modal-title')?.textContent.includes('폴더 비교')`), await js(`document.querySelector('.modal-title')?.textContent`)); await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await quiet();
  await js(`(() => { const q = document.querySelector('#profileSearch'); q.value = '비교'; q.dispatchEvent(new Event('input')); return true; })()`); check('서버 찾기 칸에 기능 이름을 쳐도 안내', await js(`!!document.querySelector('.find-acts')`)); await shot('04-side');
  await js(`document.querySelector('.find-acts').click(); true`); await until(`document.querySelector('.qo-input')?.value === '비교'`); check('친 말 그대로 찾음', (await rows()).some((x) => /비교/.test(x))); await btn('닫기');

  // 서버가 하나도 없을 때
  await js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); window.__p = State.profiles; State.profiles = []; Profiles.render(); return true; })()`); await quiet();
  const foot = () => js(`[...document.querySelectorAll('.side-foot button')].filter((b) => b.offsetParent).map((b) => b.id).join()`);
  check('서버가 없으면 일괄 명령·스크립트를 숨김', await foot() === 'btnLocalFiles', await foot()); await shot('05-empty');
  await js(`State.profiles = window.__p; Profiles.render(); true`); check('서버가 생기면 다시 나옴', await foot() === 'btnBatch,btnScripts,btnLocalFiles', await foot());
});
