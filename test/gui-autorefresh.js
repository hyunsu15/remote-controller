'use strict';
/**
 * GUI 점검: 저절로 새로 고침 — 내 PC 폴더가 바뀔 때, 터미널에서 명령을 실행할 때.
 *   npx electron test/gui-autorefresh.js <출력폴더>
 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('autorefresh');
const { ud, mk } = T;

const root = mk('root'), top = mk('위'), left = path.join(top, '왼쪽'), right = mk('오른쪽');
fs.mkdirSync(left); for (const n of ['a.txt', 'b.txt', 'c.txt']) { fs.writeFileSync(path.join(left, n), n); fs.writeFileSync(path.join(root, n), n); }
let onCmd = null;
startServer(2692, 'utf8', root, { onCmd: (c) => onCmd && onCmd(c) });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2692, username: 'test', encoding: 'utf8', color: '#57c27a',
  passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));

T.run(async ({ win, js, until, check, quiet, press, type, sleep }) => {
  win.setSize(1280, 800);
  const J = JSON.stringify, L = '__pc.a', names = (p) => js(`${p}.view.map((x) => x.name).join()`);
  const put = (d, n, s = n) => fs.writeFileSync(path.join(d, n), s);
  await until(`document.querySelectorAll('.profile').length === 1`);

  // 내 PC
  await js(`for (const k of ['pcTipDone', 'srvTipDone', 'termTipDone']) localStorage.setItem(k, '1'); App.openLocal(); window.__pc = App.active; __pc.whenReady.then(() => Promise.all([__pc.a.go(${J(left)}), __pc.b.go(${J(right)})])).then(() => true)`);
  check('두 폴더를 엶', await until(`${L}.view.length === 3 && __pc.b.cwd === ${J(right)}`)); await quiet();
  await js(`${L}.sel = new Set([${L}.view[1].path]); ${L}.paintSel(); window.__row = [...${L}.listEl.children].find((r) => r.dataset.path?.endsWith('b.txt')); true`);
  await sleep(1500);
  put(left, 'aa 새것.txt'); put(right, '풀린 파일.txt');
  check('다른 프로그램이 만든 파일이 저절로 보임', await until(`${L}.view.some((x) => x.name === 'aa 새것.txt') && __pc.b.view.length === 1`, 6000));
  check('이름 순서대로 들어감', await names(L) === 'a.txt,aa 새것.txt,b.txt,c.txt' && await js(`[...${L}.listEl.querySelectorAll('.frow:not(.parent) .fname')].map((x) => x.textContent).join()`) === 'a.txt,aa 새것.txt,b.txt,c.txt');
  check('새 파일만 색으로', await js(`[...${L}.listEl.querySelectorAll('.fresh .fname')].map((x) => x.textContent).join()`) === 'aa 새것.txt');
  check('고른 것과 다른 줄은 그대로', await js(`${L}.selected().map((x) => x.name).join()`) === 'b.txt' && await js(`__row.isConnected && __row.classList.contains('sel')`));
  check('색은 곧 사라짐', await until(`!document.querySelector('.frow.fresh')`, 5000));
  put(left, 'aa 새것.txt', 'x'.repeat(5000)); check('커진 크기도', await until(`${L}.view.find((x) => x.name === 'aa 새것.txt').size === 5000`, 9000));
  fs.unlinkSync(path.join(left, 'b.txt')); check('지운 파일은 목록과 고른 것에서 빠짐', await until(`!${L}.view.some((x) => x.name === 'b.txt') && !${L}.sel.size && !__row.isConnected`, 6000));

  const moved = path.join(path.dirname(top), '바꾼 이름'); let stuck = '';
  try { fs.renameSync(top, moved); fs.renameSync(moved, top); } catch (e) { stuck = e.code; }
  check('지켜보는 동안에도 상위 폴더 이름을 바꿀 수 있음', !stuck, stuck);

  await js(`document.body.classList.add('file-drag'); true`); put(left, 'd.txt'); await sleep(2600);
  check('끄는 동안에는 목록을 바꾸지 않음', !(await names(L)).includes('d.txt')); await js(`document.body.classList.remove('file-drag'); true`);
  check('놓으면 바뀜', await until(`${L}.view.some((x) => x.name === 'd.txt')`, 6000));

  for (let i = 0; i < 500; i++) put(right, `많은 ${String(i).padStart(3, '0')}.txt`);
  check('파일이 많아도 모두', await until(`__pc.b.view.length === 501`, 9000));
  await js(`__pc.b.listEl.scrollTop = 4000; true`); await quiet(); const at = await js(`__pc.b.listEl.scrollTop`); put(right, '힣 끝.txt');
  check('파일이 많은 폴더도 보던 자리 그대로', await until(`__pc.b.view.length === 502`, 9000) && Math.abs(await js(`__pc.b.listEl.scrollTop`) - at) < 2, [at, await js(`__pc.b.listEl.scrollTop`)]);

  await js(`Settings.data.autoLocal = false; AutoRefresh.sync(); true`); put(left, 'e.txt'); await sleep(2600);
  check('설정에서 끄면 그대로', !(await names(L)).includes('e.txt'));
  await js(`Settings.data.autoLocal = true; AutoRefresh.sync(); true`); check('켜면 따라잡음', await until(`${L}.view.some((x) => x.name === 'e.txt')`, 6000));

  // 서버
  const R = '__srv.files.remote';
  await js(`localStorage.setItem('hidden_remote', 'no'); App.goServer(Profiles.byId('a')); true`);
  check('터미널과 파일이 열림', await until(`App.active.dock?.files?.state === 'open' && App.active.dock.files.remote.view.length === 3 && App.active.dock.term.state === 'open'`));
  await js(`window.__srv = App.active.dock; window.__loads = 0; const load = AutoRefresh.load; AutoRefresh.load = function (p) { __loads++; return load.call(this, p); }; __srv.term.term.focus(); true`); await quiet();
  const loads = () => js('__loads'), last = () => js(`JSON.stringify(__srv.term.auto || null)`);
  put(left, '뒤에서.txt');

  put(root, '먼저.txt'); await type('unzip -q app.zip'); await sleep(1500);
  check('치기만 할 때는 서버에 묻지 않음', await loads() === 0, await loads());
  onCmd = () => put(root, '풀림.txt'); await press('Return');
  check('명령이 끝나면 서버 목록도', await until(`${R}.view.some((x) => x.name === '풀림.txt') && ${R}.view.some((x) => x.name === '먼저.txt')`, 6000), await last());
  onCmd = null; await sleep(1200); const calm = await loads(); await sleep(3000); check('끝난 뒤에는 묻지 않음', await loads() === calm, [calm, await loads()]);

  // 오래 걸리는 명령: 출력이 이어지는 동안
  await js(`AutoRefresh.typed(__srv.term, '\\r'); window.__out = setInterval(() => __srv.term.onData('  inflating: x\\r\\n'), 150); true`);
  put(root, '도중.txt'); check('출력이 이어지는 동안에도', await until(`${R}.view.some((x) => x.name === '도중.txt')`, 7000), await last());
  check('달라진 것이 없으면 뜸하게', await until(`__srv.term.auto.every >= 6000`, 9000), await last());
  await js(`clearInterval(__out); __srv.term.onData('test@srv:/$ '); true`); put(root, '마지막.txt');
  check('뜸해졌어도 끝나면 바로', await until(`${R}.view.some((x) => x.name === '마지막.txt')`, 3000), await last());

  // 안 보이는 동안
  await js(`App.activate(__pc); true`); check('안 보이던 내 PC 탭도 열면 최신', await until(`${L}.view.some((x) => x.name === '뒤에서.txt')`, 6000));
  put(root, '숨은.txt'); const before = await loads(); await js(`AutoRefresh.typed(__srv.term, '\\r'); __srv.term.onData('끝\\r\\n$ '); true`); await sleep(1800);
  check('안 보이는 서버에는 묻지 않음', await loads() === before, [before, await loads()]);
  await js(`App.activate(App.tabs.find((t) => t.dock === __srv)); true`); check('그 탭을 열면 최신', await until(`${R}.view.some((x) => x.name === '숨은.txt')`, 6000));

  await js(`Settings.data.autoRemote = false; true`); const off = await loads(); await js(`AutoRefresh.typed(__srv.term, '\\r'); __srv.term.onData('$ '); true`); await sleep(1500);
  check('설정에서 끄면 묻지 않음', await loads() === off, [off, await loads()]);
});
