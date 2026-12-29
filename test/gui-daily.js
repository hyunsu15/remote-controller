'use strict';
/**
 * GUI 점검: 매일 쓰는 작은 기능 — 글자 쳐서 가기, 찾기 칸의 *·!·여러 낱말, 앞으로 가기, 받은 뒤 폴더·파일 열기, 새 출력 점, 출력이 멈추면 알리기, 출력 저장.
 *   npx electron test/gui-daily.js <출력폴더>
 */
const { dialog, shell } = require('electron');
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('daily');
const { ud, mk } = T;

const root = mk('root'), local = mk('local');
for (const n of ['app.log', 'app.log.gz', 'backup.sh', 'build.sh', '보고서.txt', '.숨김']) fs.writeFileSync(path.join(root, n), n + '\n');
fs.mkdirSync(path.join(root, 'docs', '안쪽'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', '안쪽', 'a.txt'), 'a'); fs.writeFileSync(path.join(root, 'docs', 'b.txt'), 'b');
const W = { ok: 0, bad: 0, clients: new Set() };
startServer(2671, 'utf8', root, { watch: W });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2671, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local,
  passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));
const shown = [], opened = [];
shell.showItemInFolder = (p) => shown.push(p);
shell.openPath = async (p) => { opened.push(p); return ''; };
const out = path.join(local, '출력.txt');
let asked = null;
dialog.showSaveDialog = async (_w, o) => { asked = o; return { canceled: false, filePath: out }; };

T.run(async ({ win, js, until, check, quiet, press, type, menu, toasts, clear, shot }) => {
  const R = 'App.active.dock.files.remote', L = 'App.active.dock.files.local';
  const names = () => js(`${R}.view.map((x) => x.name).join()`), sel = () => js(`${R}.selected().map((x) => x.name).join()`);
  const pickMenu = (t) => js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].find((x) => x.textContent.includes(${JSON.stringify(t)})).click(); true`);
  win.setSize(1280, 800);
  await until(`document.querySelectorAll('.profile').length === 1`);
  await js(`localStorage.setItem('hidden_remote', 'no'); for (const k of ['srvTipDone', 'termTipDone']) localStorage.setItem(k, '1'); App.goServer(Profiles.byId('a')); true`);
  check('터미널과 파일이 로그인 한 번으로 열림', await until(`App.active.dock?.files?.state === 'open' && ${R}.cwd && ${R}.view.length`) && W.ok === 1, W.ok);
  await quiet();

  // 글자 쳐서 가기
  const focus = () => js(`${R}.typed = ''; ${R}.listEl.focus(); true`);
  await focus(); await press('B'); check('글자를 치면 그 파일로', await sel() === 'backup.sh', await sel());
  await press('U'); check('이어 치면 이어서', await sel() === 'build.sh', await sel());
  await focus(); await press('B'); const b1 = await sel(); await press('B'); check('같은 글자를 거듭 치면 다음 것', b1 !== await sel() && /^b/.test(await sel()), [b1, await sel()]);
  await focus(); await press('Q'); check('한글 이름은 두벌식 키로', await sel() === '보고서.txt', await sel());
  await focus(); await press('Space'); check('처음 누른 스페이스는 그대로 미리보기', await until(`document.querySelector('.preview, .pv-box, .pv-back, .pv-text')`, 3000)); await press('Escape'); await quiet();

  // 찾기 칸
  const find = async (q) => { await js(`(() => { const i = ${R}.filterInput; i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); return true; })()`); await quiet(); return names(); };
  check('찾기: *.log', await find('*.log') === 'app.log', await names());
  check('찾기: 빼기', await find('app !gz') === 'app.log', await names());
  check('찾기: 맞는 것이 없으면 그렇게 알림', await find('*.zip') === '' && /맞는 이름이 없습니다/.test(await js(`${R}.listEl.textContent`)), await js(`${R}.listEl.textContent`));
  await find('');

  // 뒤로 · 앞으로
  const at = () => js(`${R}.cwd`), nav = () => js(`[${R}.backBtn.disabled, ${R}.fwdBtn.disabled].join()`);
  check('처음에는 뒤로도 앞으로도 갈 곳이 없음', await nav() === 'true,true', await nav());
  await js(`${R}.go('/docs').then(() => ${R}.go('/docs/안쪽')).then(() => true)`);
  await focus(); await press('Left', ['alt']); check('Alt+←', await until(`${R}.cwd === '/docs'`), await at()); await quiet(); check('앞으로 갈 곳이 생김', await nav() === 'false,false', await nav());
  await press('Right', ['alt']); check('Alt+→', await until(`${R}.cwd === '/docs/안쪽'`), await at()); await quiet();
  const side = (b) => js(`${R}.listEl.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: ${b} })); true`);
  await side(3); check('마우스 옆 단추: 뒤로', await until(`${R}.cwd === '/docs'`), await at()); await quiet(); await side(4); check('마우스 옆 단추: 앞으로', await until(`${R}.cwd === '/docs/안쪽'`), await at()); await quiet();
  await side(3); await until(`${R}.cwd === '/docs'`); await quiet(); await js(`${R}.go('/').then(() => true)`); check('새 폴더로 가면 앞으로 갈 곳은 사라짐', await nav() === 'false,true', await nav());

  // 받은 뒤 열기
  const down = async (...n) => { await clear(); await js(`(() => { const p = ${R}; p.sel = new Set(p.view.filter((x) => ${JSON.stringify(n)}.includes(x.name)).map((x) => x.path)); p.transferSelected(); return true; })()`); await until(`/완료/.test(document.querySelector('#toasts').textContent)`); };
  const tbtn = (t) => js(`[...document.querySelectorAll('.toast button')].find((b) => b.textContent === ${JSON.stringify(t)})?.click() ?? null; true`);
  await down('app.log'); check('하나 받으면 [폴더 열기][파일 열기]', /폴더 열기파일 열기/.test(await toasts()), await toasts());
  await tbtn('파일 열기'); await tbtn('폴더 열기'); await down('app.log.gz', 'build.sh'); check('여러 개면 [폴더 열기]만', /폴더 열기/.test(await toasts()) && !/파일 열기/.test(await toasts()), await toasts()); await tbtn('폴더 열기');
  check('받은 그 자리와 파일을 엶', await until(async () => opened.length === 1 && shown.length === 1) && opened[0] === path.join(local, 'app.log') && path.dirname(shown[0]) === local, { opened, shown });
  await js(`if (Transfers.collapsed) Transfers.toggle(); true`); await quiet(); shown.length = 0;
  check('펼치면 접혀 있던 동안의 줄도 모두 보임', await js(`document.querySelectorAll('.xrow').length`) === 3);
  await js(`document.querySelector('.xrow.done').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`); check('끝난 줄 더블클릭: 폴더 열기', await until(async () => shown.length === 1), shown);
  await js(`document.querySelector('.xrow.done').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 600 })); true`); check('끝난 줄 우클릭 메뉴', /파일 열기.*폴더 열기.*경로 복사/.test((await menu()).join()), await menu());
  await press('Escape'); await js(`hideMenu(); Transfers.toggle(); true`); await clear();

  // 새 출력 점, 출력이 멈추면 알리기, 저장
  await js(`window.__t = App.active; __t.QUIET = 0.4; App.openBatch(); true`); await quiet();
  await js(`api.termWrite(__t.termId, 'echo 새소식\\r'); true`); check('안 보는 탭에 새 출력이 오면 점', await until(`__t.btn.classList.contains('news')`)); await shot('01-news');
  await js(`App.activate(__t); true`); check('그 탭을 열면 지움', !(await js(`__t.btn.classList.contains('news')`)));
  await js(`__t.quietItem().action(); api.termWrite(__t.termId, 'echo 다끝남\\r'); true`); check('출력이 멈추면 한 번 알림', await until(`/출력이 멈췄습니다\\n한글 출력 테스트/.test([...document.querySelectorAll('.toast')].map((x) => x.textContent).join())`, 4000) && !(await js(`__t.quietOn`)), await toasts());
  await js(`__t.saveItem().action(); true`); check('출력을 파일로 저장', await until(async () => fs.existsSync(out) && fs.statSync(out).size) && /echo 새소식\r?\n입력한 명령: echo 새소식\r?\n/.test(fs.readFileSync(out, 'utf8')) && /^운영_\d{8}_\d{6}\.txt$/.test(path.basename(asked.defaultPath)), [asked, fs.existsSync(out) && fs.readFileSync(out, 'utf8')]);
});
