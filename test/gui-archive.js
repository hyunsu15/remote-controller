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
  // 취소와 진행 줄
  const fd = fs.openSync(path.join(pc, '큰 것.bin'), 'w'), b = require('crypto').randomBytes(2e7); for (let i = 0; i < 10; i++) fs.writeSync(fd, b); fs.closeSync(fd);
  await js(`${pane}.refresh().then(() => true)`); await sel('큰 것.bin'); await act(/압축하기/); await until(`document.querySelector('.modal')`); await btn('압축하기');
  check('하는 동안 한 줄로 보임', await until(`/큰 것\\.zip 만드는 중/.test(document.querySelector('.arc-bar')?.innerText) && /[1-9]\\d?%/.test(document.querySelector('.arc-bar')?.innerText)`, 8000), await js(`document.querySelector('.arc-bar')?.innerText`)); await js(`document.querySelector('.arc-prog i').style.width = '40%'; document.querySelector('.arc-bar .clip-note').textContent = '40%'; true`); await shot('03-progress');
  await js(`document.querySelector('.arc-bar button').click(); true`); check('취소하면 아무것도 남지 않음', await until(`!document.querySelector('.arc-bar')`, 8000) && /지웠습니다/.test(await toasts()) && !fs.readdirSync(pc).some((x) => /큰 것\.zip|^\.rm-arc/.test(x)), [await toasts(), fs.readdirSync(pc)]);

  // 서버
  await js(`App.openFiles(Profiles.byId('a')); true`); pane = 'App.active.remote'; await until(`App.active.state === 'open' && ${pane}.cwd`, 12000); await quiet();
  await sel('app'); await act(/압축하기/); await until(`document.querySelector('.modal')`); await quiet(); check('서버: 처음에는 tar.gz, 암호 칸 없음', await js(`document.querySelector('.modal .arc-ext').textContent`) === '.tar.gz' && !(await js(`!!document.querySelector('.arc-pw')`))); await btn('압축하기'); check('서버에서 만듦', await has('app.tar.gz'), [await names(), await toasts()]); await idle();
  await until(`${pane}.selected()[0]?.name === 'app.tar.gz'`); await act(/^📦 압축 풀기/); check('서버에서 풂', await has('app (1)') && fs.readFileSync(path.join(root, 'app (1)', '보고서.txt'), 'utf8') === '가나다', [await names(), await toasts()]); await idle(); await quiet(); await shot('04-server');
  await sel('app.tar.gz'); await act(/^📦 압축 풀기/); await js(`${pane}.go('/다른 곳'); true`); check('다른 폴더로 가 있으면 그 폴더 열기', await until(`[...document.querySelectorAll('.toast button')].some((x) => /그 폴더 열기/.test(x.textContent))`, 15000), await toasts());
  await js(`[...document.querySelectorAll('.toast button')].find((x) => /그 폴더 열기/.test(x.textContent)).click(); true`); check('누르면 그 폴더로', await until(`${pane}.cwd === '/'`)); check('임시 폴더가 남지 않음', !fs.readdirSync(root).some((x) => x.startsWith('.rm-arc')), fs.readdirSync(root));
  await js(`document.querySelector('#btnFind').click(); true`); await until(`document.querySelector('.qo-input')`); await js(`(() => { const i = document.querySelector('.qo-input'); i.value = '압축'; i.dispatchEvent(new Event('input')); return true; })()`); await quiet(); await btn('닫기');
  await js(`App.openFiles(Profiles.byId('n')); true`); await until(`App.active.state === 'open' && ${pane}.cwd`, 12000); await js(`api.call('fs:createFile', App.active.fsId, '/a.txt').then(() => ${pane}.refresh()).then(() => true)`); await sel('a.txt'); await act(/압축하기/); await until(`document.querySelector('.modal')`); await btn('압축하기'); check('명령을 못 쓰는 서버면 까닭을 알림', await until(`[...document.querySelectorAll('.toast')].some((x) => /명령을 실행할 수 없어/.test(x.innerText))`, 15000), await toasts());
});
