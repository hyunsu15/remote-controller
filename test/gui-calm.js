'use strict';
/**
 * GUI 점검: 같은 일을 두 번 하지 않고, 다 쓴 것은 놓아 주는지. 서버를 열 때 목록 한 번, 빠른 찾기 기억, 터미널 출력 모으기.
 *   npx electron test/gui-calm.js <출력폴더>     시험 서버 2532
 */
const fs = require('fs'), path = require('path');
const T = require('./lib/gui')('calm');
const root = T.mk('server');
for (const d of ['하나', '둘', '셋', '넷']) { fs.mkdirSync(path.join(root, d)); fs.writeFileSync(path.join(root, d, `${d}.txt`), d); }
require('./sftp-server').startServer(2532, 'utf8', root);
const P = { id: 'a', name: '개발 서버', protocol: 'ssh', host: '127.0.0.1', port: 2532, username: 'test', encoding: 'utf8', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') };
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P] }));
const R = require('../src/main/remotefs'), create = R.createRemoteFS, listed = [];
R.createRemoteFS = (...a) => { const f = create(...a), list = f.list; f.list = function (d) { listed.push(d); return list.call(this, d); }; return f; };
const { LocalTerminal } = require('../src/main/localterm'), open0 = LocalTerminal.prototype.open; let shell;
LocalTerminal.prototype.open = function (...a) { shell = this; return open0.apply(this, a); };

T.run(async ({ win, js, until, quiet, check }) => {
  const J = JSON.stringify, F = `App.active.remote`;
  win.setSize(1296, 839); await until(`typeof App === 'object' && State.profiles.length`); await quiet();
  const open = async (last) => {
    await js(`localStorage.setItem('lastDir_a', ${J(last)}); document.querySelectorAll('.toast').forEach((x) => x.remove()); true`); listed.length = 0;
    await js(`App.openFiles(Profiles.byId('a')); true`); for (let i = 0; i < 100 && !(await js(`document.querySelectorAll('.modal-back').length || !!${F}?.cwd`)); i++) await T.sleep(50);
    if (await js(`!${F}?.cwd`)) { await js(`document.querySelector('.modal-back:last-child .modal-btns .primary').click(); true`); }
    await until(`${F}?.cwd`); await quiet();
  };
  await open('/셋'); check('마지막 폴더에서 열림', await js(`${F}.cwd`) === '/셋'); check('목록은 한 번만 읽음', listed.join() === '/셋', listed);
  await js(`App.closeTab(App.active).then(() => true)`); await quiet();
  await open('/없어진 폴더'); const cwd = await js(`${F}.cwd`); check('마지막 폴더가 없어졌으면 말없이 처음 폴더로', cwd === '/' && !(await js(`document.querySelectorAll('.toast.error').length`)), [cwd, listed]);

  const keys = () => js(`[...QuickOpen.cache.keys()].map((k) => k.split('|')[1]).join()`);
  const quick = async (d) => { await js(`${F}.go(${J(d)}).then(() => QuickOpen.open(${F})).then(() => true)`); await until(`/개/.test(document.querySelector('.qo-status')?.textContent)`); const n = await js(`document.querySelectorAll('.qo-list > *').length`); await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await until(`!document.querySelector('.qo-status')`); return n; };
  const n = []; for (const d of ['/하나', '/둘', '/하나', '/셋']) n.push(await quick(d));
  check('빠른 찾기: 최근에 쓴 두 폴더만 기억', await keys() === '/하나,/셋' && n.every((x) => x === 1), [await keys(), n]);
  await js(`App.closeTab(App.active).then(() => true)`); await quiet(); check('탭을 닫으면 놓아 줌', await keys() === '', await keys());

  // 터미널에 출력이 쏟아질 때: 화면으로 보내는 횟수는 적고, 내용은 그대로
  await js(`App.openLocal(); true`); await until(`App.active?.activePane?.cwd`); await js(`App.active.dock.viewBtns.term.click(); true`); await until(`App.active.dock.local?.active?.state === 'open' || document.querySelector('.xterm-rows')`); await quiet();
  // 셸이 뜨면서 묻고 답한 것도 키로 친다: 그것까지 끝나고 조용해진 뒤에 (바로 보내는 것은 키를 친 뒤 0.5초 동안)
  let wrote = Date.now(); require('electron').ipcMain.on('term:write', () => { wrote = Date.now(); }); await T.wait(() => Date.now() - wrote > 1500);
  let sent = 0; const send = win.webContents.send; win.webContents.send = function (ch, ...a) { if (ch === 'term:data') sent++; return send.call(this, ch, ...a); };
  const t0 = Date.now(); for (let i = 0; i < 300; i++) { shell.send('term:data', shell.id, `\r\n줄 ${i}`); if (i % 3 === 0) await T.sleep(1); }
  await T.sleep(200); const shown = await js(`[...document.querySelectorAll('.xterm-rows > div')].map((x) => x.textContent.trim()).filter((x) => /^줄 \\d+$/.test(x)).map((x) => +x.slice(2))`);
  check('300번 온 출력을 몇십 번에 나눠 보냄', sent > 1 && sent <= (Date.now() - t0) / 50 + 3, { sent, ms: Date.now() - t0 }); // 0.05초에 한 번까지
  check('마지막 줄까지 차례대로 보임', shown[shown.length - 1] === 299 && shown.every((x, i) => !i || x === shown[i - 1] + 1), shown.slice(-5));
  const got = []; win.webContents.send = function (ch, ...a) { if (ch === 'term:data' && /^[abc]+$/.test(a[1])) got.push(a[1]); return send.call(this, ch, ...a); }; // 셸이 마침 낸 다른 출력은 빼고
  require('electron').ipcMain.emit('term:write', {}, shell.id, ''); for (const c of 'abc') shell.send('term:data', shell.id, c);
  check('키를 친 뒤에는 글자마다 바로', got.join() === 'a,b,c', got);
});
