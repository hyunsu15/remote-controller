'use strict';
/** GUI 점검: 터미널의 파일:줄 을 Ctrl+클릭으로 열기(진짜 마우스), 🕒 최근 바뀐 파일 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('links');
const root = T.mk('root'), put = (p, v, ago = 0) => { const f = path.join(root, p), at = new Date(Date.now() - ago * 60000); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); fs.utimesSync(f, at, at); };
const src = (n) => Array.from({ length: 80 }, (_, i) => `// ${n} ${i + 1}`).join('\n') + '\n';
put('app/src/com/a/Order.java', src('a'), 10); put('app/src/com/b/Order.java', src('b'), 5); put('app/src/com/a/Only.java', src('only'), 60 * 24 * 30); put('app/한글/주문.sh', src('sh'), 20); put('app/x.log', 'x');
startServer(2614, 'utf8', root, {});
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2614, username: 'test', encoding: 'utf8', remoteDir: '/app', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64'), bookmarks: [] }] }));
require('electron').dialog.showMessageBox = async () => ({ response: 0 });

T.run(async ({ win, js, until, quiet, sleep, btn, title, clear, toasts, shot, press, check }) => {
  win.setSize(1200, 800); await until(`document.querySelectorAll('.profile').length === 1`);
  await js(`App.goServer(Profiles.byId('a')); true`); await until(`App.active?.dock?.term?.state === 'open' && App.active.dock.files?.fsId && App.active.dock.files.remote.view.length`); await quiet(); await js(`document.querySelector('.srv-tip button')?.click(); window.H = App.active; window.M = H.dock.term; M.cwd = '/app'; M.term.reset(); true`);
  await js(`H.dock.files.remote.go('/app').then(() => true)`);
  const say = (s) => js(`new Promise((r) => { M.term.reset(); M.term.write(${JSON.stringify(s)}, () => r(true)); })`);
  const spot = (word) => js(`(() => { const b = M.term.buffer.active, s = M.box.querySelector('.xterm-screen').getBoundingClientRect(), cw = s.width / M.term.cols, ch = s.height / M.term.rows; for (let y = 0; y < M.term.rows; y++) { const { text, at } = TermLinks.row(b, b.viewportY + y), i = text.indexOf(${JSON.stringify(word)}); if (i >= 0) { const [x, yy] = at[i + 2]; return [Math.round(s.left + (x - .5) * cw), Math.round(s.top + (yy - 1 - b.viewportY + .5) * ch)]; } } return null; })()`);
  const mouse = (type, [x, y], ctrl) => win.webContents.sendInputEvent({ type, x, y, button: type === 'mouseMove' ? undefined : 'left', clickCount: 1, modifiers: ctrl ? ['control'] : [] });
  const click = async (word, ctrl) => { const p = await spot(word); mouse('mouseMove', [p[0] + 30, p[1] + 60], ctrl); await sleep(60); mouse('mouseMove', p, ctrl); await sleep(200); mouse('mouseDown', p, ctrl); mouse('mouseUp', p, ctrl); await sleep(150); };
  const at = () => js(`App.active.kind === 'edit' ? App.active.path + ':' + (App.active.cm.getCursor().line + 1) : App.active.kind`), back = async () => { await js(`App.activate(H); true`); await quiet(); }, opened = (w) => until(`App.active.kind === 'edit' && App.active.path + ':' + (App.active.cm?.getCursor().line + 1) === '${w}'`, 8000);

  await say('/app/src/com/a/Order.java:42: error: cannot find symbol\r\n한글 앞 ./한글/주문.sh: line 7: foo\r\n');
  const under = () => js(`[!!M.box.querySelector('.xterm-cursor-pointer'), M.box.title]`);
  await click('/app/src'); check('Ctrl 없이는 밑줄도 없음 (설명만)', String(await under()) === 'false,Ctrl+클릭: 편집기에서 42번째 줄 열기', await under()); check('Ctrl 없이는 아무 일도 없음', await at() === await js(`H.kind`), await at());
  { const p = await spot('/app/src'); mouse('mouseMove', p, true); await sleep(250); check('Ctrl 을 누르고 올리면 누를 수 있게 보임', (await under())[0], await under()); await shot('01-hover'); }
  await click('/app/src', true); check('Ctrl+클릭: 그 줄이 열림', await opened('/app/src/com/a/Order.java:42'), await at()); await shot('02-open'); await back();
  await click('./한글', true); check('한글이 섞인 줄, 지금 폴더에서', await opened('/app/한글/주문.sh:7'), await at()); await back();
  await say('\tat com.b.Order.run(Order.java:9)\r\n\tat x.Order.run(Order.java:11)\r\n\tat com.a.Only.go(Only.java:3)\r\n\tat z.None.go(None.java:3)\r\n');
  await click('Only.java', true); check('이름만 있으면 하위 폴더에서 찾음', await opened('/app/src/com/a/Only.java:3'), await at()); await back();
  await click('Order.java:9', true); check('같은 이름이 여럿이면 패키지로 고름', await opened('/app/src/com/b/Order.java:9'), await at()); await back();
  await click('Order.java:11', true); check('그래도 여럿이면 물음', await until(`document.querySelectorAll('.lp-item').length === 2`), await title()); await shot('03-pick'); await press('Return'); check('고르면 그 줄', await until(`App.active.kind === 'edit' && App.active.cm.getCursor().line === 10`), await at()); await back(); await clear();
  await click('None.java', true); check('없으면 까닭을 알림', await until(`/None\\.java 이\\(가\\) 없습니다/.test(document.querySelector('#toasts').textContent)`, 8000), await toasts()); await clear();
  await js(`Settings.set('termLinks', false); true`); await click('Only.java', true); await quiet(); check('끄면 반응 없음', await at() === await js(`H.kind`)); await js(`Settings.set('termLinks', true); true`);

  // 최근 바뀐 파일
  await js(`localStorage.setItem('recentSince', '60'); Recent.open(H.dock.files.remote, '/app'); true`); const names = () => js(`[...document.querySelectorAll('.rc-item')].map((x) => x.querySelector('.qo-name').textContent + '|' + x.querySelector('.qo-path').textContent).join()`);
  await until(`document.querySelectorAll('.rc-item').length`); check('1시간: 새것부터', await names() === 'Order.java|src/com/b/,Order.java|src/com/a/,주문.sh|한글/', await names()); await shot('04-recent');
  await js(`document.querySelector('.rc-bar input').click(); true`); await until(`document.querySelectorAll('.rc-item').length === 4`); check('로그도', /^x\.log\|이 폴더/.test(await names()), await names());
  await press('Down'); await press('Return'); check('고르면 그 파일로', await until(`H.dock.files.remote.cwd === '/app/src/com/b' && H.dock.files.remote.selected()[0]?.name === 'Order.java'`, 8000) && !(await title()), await js(`H.dock.files.remote.cwd`));
  const labels = (x) => js(`(async () => JSON.stringify((function f(l) { return l.flat().filter(Boolean).flatMap((x) => [x.label, ...(Array.isArray(x.sub) ? f(x.sub) : [])]); })(${x})))()`);
  check('우클릭과 ⋯ 더보기에 있음', /이 폴더에서 최근 바뀐/.test(await labels(`(() => { const p = H.dock.files.remote; return p.go('/app/src/com').then(() => { p.sel = new Set([p.view.find((e) => e.isDir && e.name === 'a').path]); return p.menuItems(); }); })()`.replace(/^/, 'await '))) && /서버에서 최근 바뀐/.test(await labels(`H.dock.files.moreItems(document.querySelector('.more-btn'))`)));
});
