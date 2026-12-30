'use strict';
/**
 * GUI 점검: 우클릭 → 압축하기 · 압축 풀기 (내 PC 와 서버), 암호, 진행 줄과 취소, 다른 폴더로 갔을 때
 *   npx electron test/gui-archive.js <출력폴더>
 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('archive');
const { ud, mk } = T;

const root = mk('root'), pc = mk('pc');
for (const d of [root, pc]) { fs.mkdirSync(path.join(d, 'app', '빈 폴더'), { recursive: true }); fs.writeFileSync(path.join(d, 'app', '보고서.txt'), '가나다'); fs.writeFileSync(path.join(d, '메모.txt'), 'x'); fs.mkdirSync(path.join(d, '다른 곳')); }
startServer(2741, 'utf8', root, {}); startServer(2742, 'utf8', mk('ro'), { noExec: true });
const P = (id, name, port) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'auto', color: '#57c27a', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '개발 웹', 2741), P('n', 'SFTP 전용', 2742)] }));

T.run(async ({ win, js, until, check, quiet, shot, title, btn }) => {
  win.setSize(1200, 780); await until(`document.querySelectorAll('.profile').length === 2`);
  for (const k of ['pcTipDone', 'srvTipDone', 'termTipDone']) await js(`localStorage.setItem('${k}', '1'); true`);
  let pane = '';
  const names = () => js(`${pane}.entries.map((e) => e.name).sort().join()`), toasts = () => js(`[...document.querySelectorAll('.toast')].map((x) => x.innerText).join(' || ')`), clear = () => js(`document.querySelectorAll('.toast').forEach((x) => x.remove()); true`);
  const sel = (...n) => js(`${pane}.sel = new Set(${pane}.entries.filter((e) => ${JSON.stringify(n)}.includes(e.name)).map((e) => e.path)); ${pane}.paintSel(); true`);
  const labels = () => js(`${pane}.menuItems().filter((x) => x !== '-').flatMap((x) => [x.label, ...(x.sub || []).filter((y) => y && y !== '-').map((y) => '▸' + y.label)])`);
  const act = async (re) => { await clear(); await js(`(() => { const all = ${pane}.menuItems().filter((x) => x !== '-').flatMap((x) => [x, ...(x.sub || [])]).filter(Boolean); all.find((x) => ${re}.test(x.label)).action(); return true; })()`); };
  const has = (n) => until(`${pane}.entries.some((e) => e.name === ${JSON.stringify(n)})`, 15000), idle = () => until(`Archive.jobs.size === 0`, 20000);
  const set = (q, v) => js(`(() => { const i = document.querySelector('.modal ${q}'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const dbl = (n) => js(`(() => { const r = [...${pane}.el.querySelectorAll('.frow')].find((x) => x.querySelector('.fname')?.textContent === ${JSON.stringify(n)}); for (let i = 0; i < 2; i++) r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true; })()`);
  const fmt = (x) => js(`document.querySelector('.modal .arc-fmt [data-x="${x}"]').click(); true`);

  // 내 PC
  await js(`App.openLocal(); true`); pane = 'App.active.a'; await until(`${pane} && ${pane}.cwd`); await js(`${pane}.go(${JSON.stringify(pc)}).then(() => true)`); await quiet();
  await sel('app'); let l = await labels(); check('내 PC: 폴더에는 압축하기만', l.some((x) => /압축하기/.test(x)) && !l.some((x) => /압축 풀기/.test(x)), l);
  await act(/압축하기/); await until(`document.querySelector('.modal')`); check('이름과 형식이 미리 정해짐', await js(`document.querySelector('.modal .arc-ext').textContent`) === '.zip' && await js(`document.querySelector('.modal .inline .input').value`) === 'app', await title()); await quiet(); await shot('01-pack');
  await fmt('.tar.gz'); check('tar.gz 이면 암호 칸이 없음', await js(`document.querySelector('.arc-pw').offsetParent === null`)); await fmt('.zip');
  await set('.inline .input', 'a:b'); await btn('압축하기'); check('못 쓰는 글자는 창에서 알림', /:/.test(await js(`document.querySelector('.modal').innerText`)) && !!(await title())); await set('.inline .input', 'app'); await btn('압축하기');
  check('만들고 고른 채로 보임', await has('app.zip') && await until(`${pane}.selected().map((e) => e.name).join() === 'app.zip'`), await names()); check('알림에 크기', /app\.zip 만듦 \(/.test(await toasts()), await toasts());
  l = await labels(); check('압축 파일에는 풀기가 나옴', l.includes('📦 압축 풀기') && l.some((x) => /^▸.*바로 풀기/.test(x)), l);
  await act(/^📦 압축 풀기/); check('있던 폴더를 덮어쓰지 않고 (1)', await has('app (1)') && fs.readFileSync(path.join(pc, 'app (1)', '보고서.txt'), 'utf8') === '가나다', await names()); await idle();
  await sel('app', '메모.txt'); await act(/압축하기/); await until(`document.querySelector('.modal')`); check('여러 개면 지금 폴더 이름', await js(`document.querySelector('.modal .inline .input').value`) === path.basename(pc)); await set('.inline .input', '비밀'); await set('.arc-pw .input', 'abc 한글'); await btn('압축하기'); await has('비밀.zip'); await idle();
  await act(/^📦 압축 풀기/); await until(`document.querySelector('.modal')`); check('암호를 물음', /암호가 걸린/.test(await title())); await set('.input', '틀림'); await btn('풀기'); check('틀리면 다시', await until(`/맞지 않습니다/.test(document.querySelector('.modal')?.innerText)`)); await quiet(); await shot('02-password');
  await set('.input', 'abc 한글'); await btn('풀기'); check('맞으면 풀림', await has('비밀') && fs.existsSync(path.join(pc, '비밀', 'app', '보고서.txt')), await names()); await idle();
  await sel('비밀.zip'); await act(/바로 풀기/); await until(`document.querySelector('.modal')`); await btn('취소'); check('암호 창을 닫으면 그만', await js(`Archive.jobs.size`) === 0);
  // 더블클릭 · Enter
  const D = path.join(pc, '더블'); fs.mkdirSync(D); fs.copyFileSync(path.join(pc, 'app.zip'), path.join(D, '묶음.zip')); fs.copyFileSync(path.join(pc, 'app.zip'), path.join(D, 'lib.jar')); fs.writeFileSync(path.join(D, 'a.txt'), 'x');
  await js(`window.opened = []; ${pane}.open = (e) => { opened.push(e.name); }; ${pane}.go(${JSON.stringify(D)}).then(() => true)`); await clear(); await dbl('묶음.zip');
  check('더블클릭: 바로 풀고 새로고침해서 고름 (빨리 여러 번 눌러도 한 번)', await until(`${pane}.selected().map((e) => e.name).join() === 'app' && Archive.jobs.size === 0`, 15000) && await names() === 'a.txt,app,lib.jar,묶음.zip' && fs.readFileSync(path.join(D, 'app', '보고서.txt'), 'utf8') === '가나다', await names());
  const tb = (re) => js(`[...document.querySelectorAll('.toast button')].find((x) => ${re}.test(x.textContent)).click(); true`);
  await until(`document.querySelectorAll('.toast .toast-btns button').length === 2`); await quiet(); await shot('05-done'); await tb(/폴더 열기/); check('알림에서 폴더 열기', await until(`${pane}.cwd.endsWith('\\\\app')`), await js(`${pane}.cwd`)); check('연 뒤에도 되돌리기는 남음', await js(`[...document.querySelectorAll('.toast .toast-btns button')].map((x) => x.textContent).join()`) === '↶ 되돌리기'); await js(`${pane}.go(${JSON.stringify(D)}).then(() => true)`);
  await clear(); await sel('묶음.zip'); await act(/^📦 압축 풀기/); await has('app (1)'); await idle(); await until(`document.querySelectorAll('.toast .toast-btns button').length === 2`); await js(`${pane}.go(${JSON.stringify(path.join(D, 'app (1)'))}).then(() => true)`); await tb(/되돌리기/);
  check('되돌리기: 새로 만든 것만, 그 안을 보고 있었으면 나와서', await until(`${pane}.entries.map((e) => e.name).sort().join() === 'a.txt,app,lib.jar,묶음.zip'`, 15000) && fs.existsSync(path.join(D, 'app', '보고서.txt')) && /되돌렸습니다 \(휴지통/.test(await toasts()), [await names(), await toasts()]);
  await dbl('묶음.zip'); await until(`document.querySelector('.modal')`); check('이미 푼 것이 있으면 물음 (이름이 달라도)', await title() === 'app 폴더가 이미 있습니다', await title()); await quiet(); await shot('05-already');
  await btn('취소'); await quiet(); check('취소하면 풀지 않음', await names() === 'a.txt,app,lib.jar,묶음.zip', await names());
  await dbl('묶음.zip'); await until(`document.querySelector('.modal')`); await btn('하나 더 풀기'); check('하나 더 풀기', await has('app (1)')); await idle();
  await dbl('묶음.zip'); await until(`document.querySelector('.modal')`); await btn('그 폴더 열기'); check('그 폴더 열기', await until(`/app( \\(1\\))?$/.test(${pane}.cwd)`), await js(`${pane}.cwd`)); await js(`${pane}.go(${JSON.stringify(D)}).then(() => true)`);
  fs.mkdirSync(path.join(D, '새것')); fs.copyFileSync(path.join(D, '묶음.zip'), path.join(D, '새것.zip')); fs.writeFileSync(path.join(D, '로그.log'), '1'); fs.writeFileSync(path.join(D, '로그.log.gz'), require('zlib').gzipSync('2')); await js(`${pane}.refresh().then(() => true)`);
  await dbl('새것.zip'); await until(`document.querySelector('.modal')`); check('이름이 같은 폴더가 있어도 물음', await title() === '새것 폴더가 이미 있습니다', await title()); await btn('취소'); await quiet();
  await dbl('로그.log.gz'); await until(`document.querySelector('.modal')`); check('파일 하나짜리는 파일로', await title() === '로그.log 파일이 이미 있습니다', await title()); await btn('그 파일 보기'); check('그 파일을 고름', await until(`${pane}.selected().map((e) => e.name).join() === '로그.log'`));
  await dbl('lib.jar'); await dbl('a.txt'); check('jar 와 다른 파일은 전처럼 열기', await js(`opened.join()`) === 'lib.jar,lib.jar,a.txt,a.txt' && await js(`Archive.jobs.size`) === 0, await js(`opened`));
  await sel('묶음.zip'); check('메뉴의 Enter 표시는 풀기에', await js(`${pane}.menuItems().filter((x) => x.key === 'Enter').map((x) => x.label).join()`) === '📦 압축 풀기');
  await js(`window.rules0 = OpenWith.resolve; OpenWith.resolve = () => ({ opener: { program: 'x' }, source: 'ext' }); true`); check('확장자에 프로그램을 정해 두었으면 그것으로', !(await js(`Archive.byOpen(${pane}, ${pane}.selected()[0])`))); await js(`OpenWith.resolve = rules0; delete ${pane}.open; ${pane}.go(${JSON.stringify(pc)}).then(() => true)`);
  // 되돌리기: Ctrl+Z, 푼 뒤에 고친 것이 있으면 물음
  const E = path.join(pc, '되돌림'); fs.mkdirSync(E); fs.copyFileSync(path.join(pc, 'app.zip'), path.join(E, 'z.zip')); await js(`${pane}.go(${JSON.stringify(E)}).then(() => true)`); await clear(); const z = () => js(`${pane}.undoKey(); true`), body = () => js(`document.querySelector('.modal')?.innerText || ''`);
  await dbl('z.zip'); await has('app'); await idle(); await until(`document.querySelector('.toast .toast-btns')`); await clear(); await z(); await until(`document.querySelector('.modal')`); check('Ctrl+Z: 무엇을 되돌리는지 묻고 휴지통으로', /app 을\(를\) 휴지통으로/.test(await body()) && !/고치거나/.test(await body()), await body()); await btn('취소'); await quiet(); check('취소하면 그대로', fs.existsSync(path.join(E, 'app')));
  fs.writeFileSync(path.join(E, 'app', '보고서.txt'), '내가 고침'); await z(); await until(`document.querySelector('.modal')`); check('푼 뒤에 고쳤으면 알림', /고치거나 넣은 것이 있습니다/.test(await body()), await body()); await quiet(); await shot('06-undo-changed'); await btn('되돌리기'); check('되돌림', await until(`${pane}.entries.map((e) => e.name).join() === 'z.zip'`) && TRASHED.at(-1) === 'app', [await names(), TRASHED]);
  // 미뤄 둔 옛 목록이 새로 고친 뒤에 덮지 않음
  await js(`window.old = ${pane}.entries.slice(); ${pane}.downAt = Date.now(); AutoRefresh.give(${pane}, ${pane}.cwd, old); true`); fs.writeFileSync(path.join(E, '새로.txt'), 'x'); await js(`${pane}.refresh().then(() => true)`); let gone = false; for (let i = 0; i < 12; i++) { if (!(await js(`${pane}.entries.some((e) => e.name === '새로.txt')`))) gone = true; await new Promise((r) => setTimeout(r, 100)); } check('방금 생긴 것이 잠깐 사라지지 않음', !gone); await js(`${pane}.go(${JSON.stringify(pc)}).then(() => true)`);
  // 취소와 진행 줄
  const fd = fs.openSync(path.join(pc, '큰 것.bin'), 'w'), b = require('crypto').randomBytes(2e7); for (let i = 0; i < 10; i++) fs.writeSync(fd, b); fs.closeSync(fd);
  await js(`${pane}.refresh().then(() => true)`); await sel('큰 것.bin'); await act(/압축하기/); await until(`document.querySelector('.modal')`); await btn('압축하기');
  check('하는 동안 한 줄로 보임', await until(`/큰 것\\.zip 만드는 중/.test(document.querySelector('.arc-bar')?.innerText) && /[1-9]\\d?%/.test(document.querySelector('.arc-bar')?.innerText)`, 8000), await js(`document.querySelector('.arc-bar')?.innerText`)); await js(`document.querySelector('.arc-prog i').style.width = '40%'; document.querySelector('.arc-bar .clip-note').textContent = '40%'; true`); await shot('03-progress');
  await js(`document.querySelector('.arc-bar button').click(); true`); check('취소하면 아무것도 남지 않음', await until(`!document.querySelector('.arc-bar')`, 8000) && /지웠습니다/.test(await toasts()) && !fs.readdirSync(pc).some((x) => /큰 것\.zip|^\.rm-arc/.test(x)), [await toasts(), fs.readdirSync(pc)]);

  // 서버
  await js(`App.openFiles(Profiles.byId('a')); true`); pane = 'App.active.remote'; await until(`App.active.state === 'open' && ${pane}.cwd`, 12000); await quiet();
  await sel('app'); await act(/압축하기/); await until(`document.querySelector('.modal')`); await quiet(); check('서버: 처음에는 tar.gz, 암호 칸 없음', await js(`document.querySelector('.modal .arc-ext').textContent`) === '.tar.gz' && !(await js(`!!document.querySelector('.arc-pw')`))); await btn('압축하기'); check('서버에서 만듦', await has('app.tar.gz'), [await names(), await toasts()]); await idle();
  await until(`${pane}.selected()[0]?.name === 'app.tar.gz'`); await act(/^📦 압축 풀기/); check('서버에서 풂', await has('app (1)') && fs.readFileSync(path.join(root, 'app (1)', '보고서.txt'), 'utf8') === '가나다', [await names(), await toasts()]); await idle(); await quiet(); await shot('04-server');
  await js(`${pane}.go('/다른 곳').then(() => true)`); fs.copyFileSync(path.join(root, 'app.tar.gz'), path.join(root, '다른 곳', 'b.tar.gz')); await js(`${pane}.refresh().then(() => true)`); await clear(); await dbl('b.tar.gz'); check('서버: 더블클릭하면 서버에서 바로 풂', await until(`${pane}.selected().map((e) => e.name).join() === 'app' && Archive.jobs.size === 0`, 15000) && await names() === 'app,b.tar.gz', [await names(), await toasts()]); await until(`document.querySelector('.toast .toast-btns')`); await tb(/되돌리기/); check('서버에서도 되돌리기', await until(`${pane}.entries.map((e) => e.name).join() === 'b.tar.gz'`, 15000) && fs.readdirSync(path.join(root, '다른 곳')).join() === 'b.tar.gz', [await names(), await toasts()]); await js(`${pane}.go('/').then(() => true)`);
  // 서버에서 못 푸는 것은 내려받아 내 PC 에서
  fs.mkdirSync(path.join(root, '잠김')); fs.copyFileSync(path.join(pc, '비밀.zip'), path.join(root, '잠김', '비밀.zip')); fs.writeFileSync(path.join(root, '잠김', '끊김.tar.gz'), fs.readFileSync(path.join(root, 'app.tar.gz')).subarray(0, 90)); const pc2 = mk('pc2'); await js(`App.active.local.go(${JSON.stringify(pc2)}).then(() => ${pane}.go('/잠김')).then(() => true)`); await clear();
  await sel('끊김.tar.gz'); await act(/^📦 압축 풀기/); await until(`document.querySelector('.toast.error')`, 15000); check('끊긴 파일: 이름과 까닭', /끊김\.tar\.gz 을\(를\) 풀지 못했습니다/.test(await toasts()) && /끝까지 받지 못한/.test(await toasts()) && !/압축할 수 없/.test(await toasts()), await toasts()); await idle(); await clear();
  await dbl('비밀.zip'); await until(`document.querySelector('.toast.error .toast-btns')`, 15000); check('암호 zip: 까닭과 버튼', /암호가 걸린 zip 은 서버에서/.test(await toasts()), await toasts()); await quiet(); await shot('07-via-pc'); await tb(/내려받아/); await until(`document.querySelector('.modal')`, 15000); check('내려받아 풀기: 내 PC 에서 암호를 물음', /암호가 걸린/.test(await title()), await title());
  await set('.input', 'abc 한글'); await btn('풀기'); check('내 PC 쪽에 풀림', await until(`App.active.local.entries.some((e) => e.name === '비밀')`, 15000) && fs.existsSync(path.join(pc2, '비밀', 'app', '보고서.txt')), fs.readdirSync(pc2)); await idle();
  // 서버에서도 되돌리기 전에 바뀐 것을 확인
  await js(`${pane}.go('/다른 곳').then(() => true)`); await clear(); fs.mkdirSync(path.join(root, '다른 곳', '또')); fs.copyFileSync(path.join(root, 'app.tar.gz'), path.join(root, '다른 곳', '또', 'c.tar.gz')); await js(`${pane}.go('/다른 곳/또').then(() => true)`); await dbl('c.tar.gz'); await has('app'); await idle(); await until(`document.querySelector('.toast .toast-btns')`); fs.writeFileSync(path.join(root, '다른 곳', '또', 'app', '넣은 것.txt'), 'x'); await tb(/되돌리기/); await until(`document.querySelector('.modal')`, 8000); check('서버: 푼 뒤에 넣은 것이 있으면 물음', /고치거나 넣은 것이 있습니다[^]*되살릴 수 없습니다/.test(await body()), await body()); await btn('취소'); await quiet(); check('취소하면 그대로 (서버)', fs.existsSync(path.join(root, '다른 곳', '또', 'app', '넣은 것.txt')));
  await js(`${pane}.go('/').then(() => true)`); await clear();
  await sel('app.tar.gz'); await act(/^📦 압축 풀기/); await js(`${pane}.go('/다른 곳'); true`); check('다른 폴더로 가 있으면 그 폴더 열기', await until(`[...document.querySelectorAll('.toast button')].some((x) => /그 폴더 열기/.test(x.textContent))`, 15000), await toasts());
  await js(`[...document.querySelectorAll('.toast button')].find((x) => /그 폴더 열기/.test(x.textContent)).click(); true`); check('누르면 그 폴더로', await until(`${pane}.cwd === '/'`)); check('임시 폴더가 남지 않음', !fs.readdirSync(root).some((x) => x.startsWith('.rm-arc')), fs.readdirSync(root));
  await js(`document.querySelector('#btnFind').click(); true`); await until(`document.querySelector('.qo-input')`); await js(`(() => { const i = document.querySelector('.qo-input'); i.value = '압축'; i.dispatchEvent(new Event('input')); return true; })()`); await quiet(); await btn('닫기');
  await js(`App.openFiles(Profiles.byId('n')); true`); await until(`App.active.state === 'open' && ${pane}.cwd`, 12000); await js(`api.call('fs:createFile', App.active.fsId, '/a.txt').then(() => ${pane}.refresh()).then(() => true)`); await sel('a.txt'); await act(/압축하기/); await until(`document.querySelector('.modal')`); await btn('압축하기'); check('명령을 못 쓰는 서버면 까닭을 알림', await until(`[...document.querySelectorAll('.toast')].some((x) => /명령을 실행할 수 없어/.test(x.innerText))`, 15000), await toasts());
});
