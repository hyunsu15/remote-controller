'use strict';
/**
 * GUI 점검: 💻 내 PC 탭의 터미널(PowerShell·cmd·Git Bash), 끌어 놓기의 폴더 안 / 현재 폴더 구분과 안내.
 *   npx electron test/gui-local.js <출력폴더>
 * 시험 서버(2265)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('local');
const { ud, mk, log } = T;

const root = mk('root'), left = mk('왼쪽'), right = mk('오른쪽');
for (const n of ['가.txt', '나.txt', '다.txt', '라.txt']) fs.writeFileSync(path.join(left, n), n);
// 목록이 폴더로 꽉 차서 빈 곳이 없는 상황
for (let i = 1; i <= 60; i++) { fs.mkdirSync(path.join(right, '폴더' + String(i).padStart(2, '0'))); fs.mkdirSync(path.join(root, 'dir' + String(i).padStart(2, '0'))); }
// 셸이 특별하게 읽는 글자가 든 폴더 이름
const ODD = ["it's $(calc) & 100%", '둥근’따옴표; echo 뚫림'];
for (const n of ODD) fs.mkdirSync(path.join(left, n));

startServer(2265, 'utf8', root, {});
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'sv', name: '시험', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2265, username: 'test', encoding: 'utf8', localDir: left, passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));
dialog.showMessageBox = async () => ({ response: 0 });
let quitAsked = null;
dialog.showMessageBoxSync = (_w, o) => { quitAsked = o.message; return 1; }; // 취소

const J = JSON.stringify;

T.run(async ({ win, js, until, wait, quiet, clickXY, sleep, title, toasts, menu, shot, check }) => {
  const untilFs = async (f, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await sleep(80); } return false; };
  const btn = (t) => js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent===${J(t)}).click(); true`);
  const modal = () => js(`document.querySelector('.modal-back:last-child')?.textContent || ''`);
  win.setSize(1366, 800); win.show(); win.focus();
  await js(`localStorage.setItem('pcLast_pcA', ${J(left)}); localStorage.setItem('pcLast_pcB', ${J(right)}); localStorage.setItem('pcTipDone','1'); localStorage.setItem('srvTipDone','1'); localStorage.setItem('pcShell','powershell'); true`);
  // 끌기: 좌표에 실제로 있는 요소에 이벤트를 보낸다
  await js(`(() => {
    const at = (x, y) => document.elementFromPoint(x, y);
    const fire = (type, x, y, o = {}) => at(x, y).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: DT.dt, ...o }));
    window.DT = {
      dt: null,
      row: (pane, name) => [...pane.listEl.querySelectorAll('.frow')].find(r => r.querySelector('.fname')?.textContent === name),
      start(pane, name) { this.dt = new DataTransfer(); this.from = this.row(pane, name); this.from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: this.dt })); },
      ext() { this.dt = new DataTransfer(); this.dt.items.add(new File(['x'], 'x.txt')); this.from = null; },
      /** where: 'name' | 'side'(이름 옆) | 'bar' */
      spot(pane, name, where) {
        if (where === 'bar') { const r = pane.dropBar.getBoundingClientRect(); return [r.left + 60, r.top + r.height / 2]; }
        const row = this.row(pane, name), r = row.getBoundingClientRect(), f = row.querySelector('.fname').getBoundingClientRect();
        return where === 'name' ? [f.left + 5, r.top + r.height / 2] : [r.right - 30, r.top + r.height / 2];
      },
      over([x, y], o) {
        fire('dragover', x, y, o); // 첫 이벤트로 놓기 칸이 나타난 뒤
        fire('dragover', x, y, o);
        const h = document.querySelector('.drag-hint:not(.hidden)');
        return { hint: h ? h.textContent : null, on: [...document.querySelectorAll('.drop-hover')].map(x => x.classList.contains('ftable') ? 'here' : x.querySelector('.fname')?.textContent || x.textContent) };
      },
      drop([x, y], o) { fire('drop', x, y, o); if (this.from) this.from.dispatchEvent(new DragEvent('dragend', { bubbles: true })); },
      cancel() { (this.from || document.body).dispatchEvent(new DragEvent('dragend', { bubbles: true })); },
    }; return true; })()`);

  /* ---------- 1. 끌어 놓기: 내 PC 탭 ---------- */
  check('왼쪽 아래 버튼 이름', await js(`document.querySelector('#btnLocalFiles').textContent`) === '💻 내 PC 파일·터미널');
  await js(`document.querySelector('#btnLocalFiles').click(); window.T = App.active; true`);
  await until(`T.a.cwd && T.b.cwd && T.b.view.length === 60`);
  check('탭 이름', await js(`T.title`) === '💻 내 PC');
  const over = (p, n, w, o = {}) => js(`DT.over(DT.spot(T.${p}, ${J(n)}, ${J(w)}), ${J(o)})`);
  const drop = (p, n, w, o = {}) => js(`DT.drop(DT.spot(T.${p}, ${J(n)}, ${J(w)}), ${J(o)}); true`);
  // 왼쪽 목록 숨기기: 제목까지 아무것도 남지 않고, 다시 보일 수 있다
  const side = () => js(`T.side.textContent`), sideBtn = (sec) => js(`[...T.side.querySelectorAll('.pc-sec')].find(x => x.textContent.includes('${sec}')).querySelector('.pc-hide').click(); true`);
  const pickMenu = async (t) => { await js(`T.el.querySelector('.toolbar .more-btn').click(); true`); const all = await menu(); await js(`[...document.querySelectorAll('#ctxMenu > .ctx-item')].find(x => x.textContent.includes('${t}')).click(); true`); await quiet(); return all; };
  await sideBtn('빠른 위치'); await quiet();
  check('빠른 위치를 숨기면 제목도 남지 않음', !/빠른 위치|숨김|숨긴/.test(await side()) && /즐겨찾기/.test(await side()), await side()); await shot('00-side-hidden');
  check('숨기면 되돌리는 법을 알림', /⋯ 파일 더보기/.test(await toasts()), await toasts());
  if (process.platform === 'win32') { await sideBtn('네트워크 공유'); await quiet(); check('네트워크 공유도 단추까지 사라짐', !/공유/.test(await side()), await side()); await pickMenu('네트워크 공유'); }
  const pm = await pickMenu('빠른 위치'); check('⋯ 파일 더보기에서 다시 보이기', pm.some((x) => x === "☐ 📍 빠른 위치") && /빠른 위치/.test(await side()), pm);
  const items = () => js(`T.side.querySelectorAll('.pc-item').length`), n0 = await items(), first = await js(`T.side.querySelector('.pc-item .pc-label').textContent`);
  await js(`T.side.querySelector('.pc-item .pc-x').click(); true`); await quiet();
  check('항목 하나를 숨겨도 흔적이 없음', await items() === n0 - 1 && !/숨긴/.test(await side()) && !(await side()).includes(first), await side());
  await pickMenu('흐리게 보기'); check('숨긴 항목 잠깐 보기', await js(`T.side.querySelectorAll('.pc-item.is-hidden').length`) === 1);
  await pickMenu('모두 되살리기'); check('숨긴 항목 되살리기', await items() === n0 && !(await js(`T.side.querySelector('.is-hidden')`)));
  await js(`document.querySelector('#toasts').innerHTML = ''; true`);

  await js(`DT.start(T.a, '가.txt'); true`);
  let r = await over('b', '폴더03', 'name');
  check('이름 위 → 그 폴더 안에', /복사 → 폴더03 폴더 안에/.test(r.hint) && r.on.join() === '폴더03', r);
  await shot('01-into-folder');
  r = await over('b', '폴더03', 'side');
  const rn = path.basename(right);
  check('이름 옆 → 현재 폴더 (강조는 하나만)', r.hint.includes(`현재 폴더 ${rn} 에`) && r.on.join() === 'here', r);
  await shot('02-current-folder');
  check('놓기 칸이 보임', await js(`T.b.dropBar.offsetParent !== null && T.b.dropBar.textContent`) === `📂 현재 폴더(${rn})에 놓기`);
  check('끌기 시작한 패널에는 놓기 칸이 없음', await js(`T.a.dropBar.offsetParent === null`));
  r = await over('b', null, 'bar');
  check('놓기 칸 → 현재 폴더', r.hint.includes('현재 폴더') && r.on.join() === 'here', r);
  r = await over('b', '폴더03', 'name', { shiftKey: true });
  check('Shift 는 이동', /이동 → 폴더03/.test(r.hint), r);
  await drop('b', '폴더03', 'name');
  check('폴더 안에 들어감', await untilFs(() => fs.existsSync(path.join(right, '폴더03', '가.txt'))) && !fs.existsSync(path.join(right, '가.txt')));
  await quiet();
  check('놓은 뒤 안내·강조가 사라짐', await js(`!document.querySelector('.drop-hover, .drag-hint:not(.hidden), .drag-src') && !document.body.classList.contains('file-drag')`));
  await js(`DT.start(T.a, '나.txt'); true`); await over('b', '폴더04', 'side'); await drop('b', '폴더04', 'side');
  check('이름 옆에 놓으면 현재 폴더로', await untilFs(() => fs.existsSync(path.join(right, '나.txt'))) && !fs.existsSync(path.join(right, '폴더04', '나.txt')));
  await js(`DT.start(T.a, '다.txt'); true`); await over('b', '폴더05', 'name'); await over('b', null, 'bar'); await drop('b', null, 'bar', { shiftKey: true });
  check('놓기 칸에 Shift 로 놓으면 현재 폴더로 이동', await untilFs(() => fs.existsSync(path.join(right, '다.txt')) && !fs.existsSync(path.join(left, '다.txt'))));
  await until(`!DT.row(T.a, '다.txt')`);
  // 같은 패널 안: 줄 전체가 폴더, 빈 곳은 놓을 수 없음
  await js(`DT.start(T.a, '라.txt'); true`);
  r = await over('a', ODD[0], 'side');
  check('같은 패널 안에서는 줄 전체가 폴더', r.on.join() === ODD[0], r);
  r = await over('a', '가.txt', 'side');
  check('같은 패널의 현재 폴더에는 놓을 수 없음', !r.hint && !r.on.length, r);
  await js(`DT.cancel(); true`);
  await js(`DT.start(T.a, ${J(ODD[0])}); true`);
  r = await over('a', ODD[0], 'name');
  check('폴더를 자기 자신에게는 놓을 수 없음', !r.on.length, r);
  await js(`DT.cancel(); DT.ext(); true`);
  r = await over('b', '폴더06', 'side');
  check('탐색기에서 끌어와도 같은 안내', r.hint.includes('현재 폴더') && r.on.join() === 'here', r);
  await js(`DT.cancel(); true`);

  // 진짜 마우스 끌기 (브라우저의 끌기 처리까지): 놓을 수 있는 곳 / 없는 곳
  const dbg = win.webContents.debugger; if (!dbg.isAttached()) dbg.attach('1.3');
  const cmd = (m, p) => dbg.sendCommand(m, p);
  await cmd('Input.setInterceptDrags', { enabled: true });
  const mouse = (type, [x, y]) => cmd('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
  const realDrag = async (name, to) => {
    const p = await js(`DT.spot(T.a, ${J(name)}, 'name')`);
    const got = new Promise((res, rej) => { const f = (_e, m, d) => { if (m === 'Input.dragIntercepted') { dbg.off('message', f); res(d.data); } }; dbg.on('message', f); setTimeout(() => rej(new Error('끌기가 시작되지 않음')), 8000); });
    let begun = false; got.then(() => { begun = true; }, () => {});
    // PC 의 진짜 마우스가 그 순간 움직이면 끌기로 치지 않을 때가 있어, 시작될 때까지 다시 누른다
    for (let i = 0; i < 4 && !begun; i++) {
      if (i) await mouse('mouseReleased', p);
      await mouse('mousePressed', p); await mouse('mouseMoved', [p[0] + 8, p[1] + 4]); await mouse('mouseMoved', [p[0] + 20, p[1] + 8]);
      await wait(() => begun, 1500);
    }
    const data = await got;
    for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop']) await cmd('Input.dispatchDragEvent', { type, x: to[0], y: to[1], data });
    await mouse('mouseReleased', to); await quiet();
  };
  await realDrag('라.txt', await js(`DT.spot(T.b, '폴더07', 'name')`));
  check('진짜 끌기: 이름 위 → 폴더 안', await untilFs(() => fs.existsSync(path.join(right, '폴더07', '라.txt'))));
  await realDrag('라.txt', await js(`DT.spot(T.b, '폴더08', 'side')`));
  check('진짜 끌기: 이름 옆 → 현재 폴더', await untilFs(() => fs.existsSync(path.join(right, '라.txt'))) && !fs.existsSync(path.join(right, '폴더08', '라.txt')));
  await realDrag('라.txt', await js(`DT.spot(T.a, '나.txt', 'side')`));
  check('진짜 끌기: 제자리에 놓으면 아무 일도 없음', fs.existsSync(path.join(left, '라.txt')) && fs.readdirSync(left).length === 5, fs.readdirSync(left));
  await realDrag(ODD[0], await js(`(() => { const r = document.querySelector('.pc-fav-drop').getBoundingClientRect(); return [r.left + 20, r.top + r.height / 2]; })()`));
  check('진짜 끌기: 폴더를 즐겨찾기 칸에 놓으면 추가', (await js('T.favs()')).map((b) => b.path).join() === path.join(left, ODD[0]), await js('T.favs()'));
  await cmd('Input.setInterceptDrags', { enabled: false }); dbg.detach();
  check('툴바는 한 줄', await js(`T.el.firstChild.offsetHeight < 60`), await js(`T.el.firstChild.offsetHeight`));

  /* ---------- 2. 터미널 ---------- */
  const text = `(() => { const b = T.dock.panel.active.term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); s += (l.isWrapped ? '' : '\\n') + l.translateToString(true); } return s; })()`;
  const type = (s) => js(`T.dock.panel.active.term.input(${J(s)}); true`);
  const cwdIs = (d, ms) => until(`T.dock.panel?.state === 'open' && samePcDir(T.dock.panel.cwd, ${J(d)})`, ms);
  const view = (k) => js(`T.dock.viewBtns.${k}.click(); true`);
  check('처음에는 파일만', await js(`T.dock.visible('files') && !T.dock.visible('term') && T.dock.viewBtns.term.offsetParent !== null`));
  await js(`T.activePane = T.a; true`);
  await view('term');
  check('PowerShell 이 지금 패널의 폴더에서 열림', await cwdIs(left, 15000), await js(`[T.dock.panel.state, T.dock.panel.cwd]`));
  check('셸 이름', await js(`T.dock.panel.active.nameEl.textContent`) === 'PowerShell · ' + path.basename(left));
  await type("'한글' + '출력' + (6*7)\r");
  check('명령 실행과 한글', await until(`${text}.includes('\\n한글출력42')`));
  await shot('03-powershell');
  check('탭 점은 그대로 내 PC', await js(`T.dotEl.className`) === 'tab-dot local');
  const boxH = await js(`[T.a.listEl.clientHeight, T.dock.panel.active.box.clientHeight]`);
  check('파일 목록과 터미널이 모두 보임', boxH[0] > 100 && boxH[1] > 100, boxH);
  check('명령이 끝나면 실행 중이 아님', await js(`T.dock.panel.active.busy()`) === false);
  // 이상한 이름의 폴더로 옮기기 (셸마다)
  const oddTrip = async (name) => {
    for (const n of ODD) {
      const d = path.join(left, n);
      await js(`T.dock.termCd(${J(d)})`);
      check(`${name}: "${n}" 폴더로 이동`, await cwdIs(d), await js(`[T.dock.panel.cwd, ${text}.trim().split('\\n').slice(-6)]`));
    }
    check(`${name}: 폴더 이름이 명령으로 실행되지 않음`, !(await js(`${text}.split('\\n').some(l => l.trim() === '뚫림')`)));
  };
  await oddTrip('PowerShell');
  // 📂 터미널도 이 폴더로 이동: 활성 패널 기준
  const cdHit = async (k) => { const p = await js(`(() => { const r = T.dock.cdSides.${k}.getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`); if (p) await clickXY(...p); return !!p; };
  await js(`T.activePane = T.a; true`); check('📂 버튼 둘이 보임', await cdHit('b'));
  check('📂 오른쪽 ▶ 은 왼쪽을 보고 있어도 오른쪽 폴더로', await cwdIs(right), await js(`T.dock.panel.cwd`));
  await cdHit('a'); check('📂 ◀ 왼쪽 은 왼쪽 폴더로', await cwdIs(left), await js(`T.dock.panel.cwd`));
  check('어디로 갈지 설명에 보임', (await js(`T.dock.sideTitle('b')`)).includes(right), await js(`T.dock.sideTitle('b')`));
  await js(`T.activePane = T.a; T.b.filterEl ? T.b.filterEl.focus() : T.b.el.querySelector('input').focus(); true`); check('오른쪽 칸을 쓰면 오른쪽이 고른 패널', await js(`T.activePane === T.b`));
  await cdHit('b'); await cwdIs(right);
  // 따라가기
  await js(`DockPrefs.follow = 'both'; T.b.go(${J(path.join(right, '폴더10'))})`);
  check('파일 → 터미널 따라가기', await cwdIs(path.join(right, '폴더10')), await js(`T.dock.panel.cwd`));
  await type('cd ..\r');
  check('터미널 → 파일 따라가기', await until(`samePcDir(T.b.cwd, ${J(right)})`), await js(`T.b.cwd`));
  await js(`DockPrefs.follow = 'off'; true`);
  // 실행 중: cd 를 넣지 않고, 끄기·닫기 전에 묻는다
  await type('Start-Sleep 60\r'); await quiet();
  check('실행 중으로 앎', await js(`T.dock.panel.active.busy()`) === true);
  await js(`T.activePane = T.a; T.dock.termCd(${J(left)})`);
  check('실행 중이면 cd 를 넣지 않고 알림', await js(`[...document.querySelectorAll('#toasts *, .toast')].some(x => x.textContent.includes('명령이 실행 중이라'))`));
  js(`App.closeTab(T); true`); await until(`document.querySelector('.modal-btns')`);
  check('탭을 닫기 전에 물음', /명령이 실행 중/.test(await modal()), await modal());
  await btn('취소'); await quiet();
  win.close(); await quiet();
  check('창을 닫을 때도 실행 중인 명령을 알림', /실행 중인 내 PC 터미널 명령 1개가 있습니다/.test(quitAsked || ''), quitAsked);
  // 셸이 아직 명령을 시작하기 전이면 Ctrl+C 가 무시되므로, 사람처럼 멈출 때까지 누른다
  let idle = false; for (let i = 0; i < 6 && !idle; i++) { await type('\x03'); idle = await until(async () => !(await js(`T.dock.panel.active.busy()`)), 1500); }
  check('Ctrl+C 뒤에는 실행 중이 아님', idle, await js(`(() => { const b = T.dock.panel.active.term.buffer.active, o = []; for (let i = Math.max(0, b.baseY + b.cursorY - 8); i <= b.baseY + b.cursorY; i++) o.push(b.getLine(i).translateToString(true)); return o; })()`));
  quitAsked = null;
  // 숨겨도 유지
  await view('files');
  check('파일을 숨기면 터미널만 (패널·왼쪽 목록도 숨음)', await js(`T.a.el.offsetParent === null && T.side.offsetParent === null && T.dock.panel.active.box.clientHeight > 400`));
  await shot('04-term-only'); await view('files');
  // 셸 바꾸기
  for (const [id, label, cmd] of [['cmd', '명령 프롬프트 (cmd)', 'echo 한글%OS%'], ['bash', 'Git Bash', 'echo 한글$OS']]) {
    if (!(await js(`LocalShells.list.some(s => s.id === '${id}')`))) { log.push(`(건너뜀: ${label} 없음)`); continue; }
    await js(`T.dock.panel.active.pickShell('${id}')`);
    check(`${label} 같은 폴더에서 열림`, await until(`T.dock.panel.state === 'open' && T.dock.panel.active.shell.label === ${J(label)}`) && await cwdIs(right, 12000), await js(`[T.dock.panel.state, T.dock.panel.cwd]`));
    await type(cmd + '\r');
    // 명령이 끝나 프롬프트가 다시 뜬 뒤에 옮긴다
    check(`${label} 명령과 한글`, await until(`${text}.includes('\\n한글Windows_NT')`), (await js(text)).slice(-300));
    await js(`window.__b = true`); await until(`T.dock.panel.active.busy().then(b => { window.__b = b; }) && window.__b === false`);
    await quiet(); await oddTrip(label);
    await js(`T.dock.termCd(${J(right)})`); await cwdIs(right);
  }
  check('셸을 바꿔도 앞의 출력이 위에 남음', await js(`${text}.includes('한글출력42')`));
  await shot('05-bash');
  // exit → Enter 로 다시
  await type('exit\r'); check('exit 하면 종료 표시', await until(`T.dock.panel.state === 'closed'`));
  await type('\r'); check('Enter 로 다시 열림', await until(`T.dock.panel.state === 'open'`) && await cwdIs(right, 30000));
  // 우클릭 메뉴
  const m = await js(`T.b.sel = new Set([T.b.view[0].path]); T.b.menu(new MouseEvent('contextmenu', { clientX: 700, clientY: 300 })); [...document.querySelectorAll('#ctxMenu .ctx-item > span:first-child')].map(x => x.textContent)`);
  check('폴더 우클릭 → 이 폴더에서 터미널', m.includes('⌨ 이 폴더에서 터미널'), m);
  await js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent.includes('이 폴더에서 터미널')).click(); true`);
  check('고른 폴더로 감', await cwdIs(path.join(right, '폴더01')));
  const mm = await js(`T.dock.panel.el.querySelector('.more-btn').click(); [...document.querySelectorAll('#ctxMenu .ctx-item > span:first-child')].map(x => x.textContent)`);
  check('더보기에 서버 전용 항목이 없음', mm.includes('⏏ 터미널 끄기') && !mm.some((x) => /서버|인코딩|스크립트|연결|동시/.test(x)), mm);
  await js(`hideMenu(); true`);
  // 닫았다 다시 열기
  await js(`App.closeTab(T)`);
  check('놀고 있는 터미널은 묻지 않고 닫힘', await js(`!App.tabs.length && !document.querySelector('.modal-btns')`));
  await js(`App.reopenClosed(); window.T = App.active; true`);
  check('다시 열면 터미널도 그대로', await until(`T.dock.panel?.state === 'open'`, 15000));
  // 닫으면 실행 중이던 프로그램도 끝난다 (ping 으로 확인)
  const pings = () => execSync('tasklist /fi "imagename eq PING.EXE" /fo csv /nh', { encoding: 'latin1' }).split('\n').filter((l) => /PING/i.test(l)).map((l) => l.split('","')[1]);
  const before = pings();
  await until(`T.dock.panel.cwd`, 15000); await quiet(); await type('ping -t 127.0.0.1\r'); // 프롬프트가 나온 뒤에
  const mine = () => pings().filter((p) => !before.includes(p));
  check('ping 실행됨', await untilFs(() => mine().length > 0, 15000));
  const my = mine();
  await js(`App.closeTab(T, { noConfirm: true })`);
  check('탭을 닫으면 실행 중이던 프로그램도 끝남', await untilFs(() => !pings().some((p) => my.includes(p)), 8000));

  /* ---------- 3. 끌어 놓기: 서버 탭 ---------- */
  await js(`window.T = App.openFiles(State.profiles[0]); T.a = T.local; T.b = T.remote; true`);
  await until(`T.state === 'open' && T.remote.view.length === 60 && T.local.view.length`);
  await js(`DT.start(T.a, '가.txt'); true`);
  r = await over('b', 'dir02', 'name');
  check('서버: 이름 위 → 업로드, 폴더 안', /업로드 → dir02 폴더 안에/.test(r.hint) && r.on.join() === 'dir02', r);
  r = await over('b', 'dir02', 'side');
  check('서버: 이름 옆 → 현재 폴더', /업로드 → 현재 폴더/.test(r.hint) && r.on.join() === 'here', r);
  await shot('06-server');
  await drop('b', 'dir02', 'side');
  check('서버의 현재 폴더에 올라감', await untilFs(() => fs.existsSync(path.join(root, '가.txt'))) && !fs.existsSync(path.join(root, 'dir02', '가.txt')));
  await until(`T.b.view.length === 61 && T.b.overlay.classList.contains('hidden')`); // 새로 읽는 동안은 놓을 수 없음
  await js(`DT.start(T.a, '라.txt'); true`); await over('b', 'dir02', 'name'); await drop('b', 'dir02', 'name');
  check('서버의 폴더 안에 올라감', await untilFs(() => fs.existsSync(path.join(root, 'dir02', '라.txt'))));
  await js(`DT.ext(); true`); await over('b', 'dir02', 'side');
  check('탐색기에서 끌 때 받지 않는 내 PC 쪽에는 놓기 칸이 없음', await js(`T.a.dropBar.offsetParent === null && T.b.dropBar.offsetParent !== null`));
  await js(`DT.cancel(); true`);

  /* ---------- 4. 보는 탭을 따라가는 서버 목록, 내 PC 탭 다듬기 ---------- */
  await js(`(async () => { const p = await api.call('profiles:save', { name: '둘째', protocol: 'ssh', host: '127.0.0.1', port: 2265, username: 'test', password: '테스트pw', encoding: 'utf8' }); await Profiles.reload(); window.T1 = App.active; window.T2 = App.openFiles(Profiles.byId(p.id)); return true; })()`);
  const picked = () => js(`document.querySelector('#profileList .profile.selected .pname')?.textContent`);
  check('새 서버 탭을 열면 목록도 그 서버', await picked() === '둘째', await picked());
  await js(`App.activate(T1); true`); check('탭을 바꾸면 목록 선택도 따라감', await picked() === '시험', await picked());
  await js(`Profiles.select(T2.profile.id); App.activate(T1); true`); check('다른 서버를 눌러 봤다가 보던 탭을 눌러도 돌아옴', await picked() === '시험', await picked());

  await js(`localStorage.removeItem('pcTipDone'); App.openLocal(); window.T = App.active; T.whenReady`);
  await until(`T.a.view.length && T.b.view.length`);
  check('첫 안내는 한 줄', await js(`T.tip.offsetHeight > 0 && T.tip.offsetHeight <= 40`), await js(`T.tip.offsetHeight`));
  const off = () => js(`[T.copyBtn, T.moveBtn].map(b => b.disabled).join()`);
  const sel = (n) => js(`(() => { T.a.sel.clear(); const e = T.a.view.find(x => x.name === ${J(n)}); if (e) T.a.sel.add(e.path); T.a.paintSel(); return true; })()`);
  check('고르기 전에는 복사·이동이 꺼짐', await off() === 'true,true', await off());
  await sel('나.txt'); check('고르면 켜짐', await off() === 'false,false', await off());
  await js(`T.activePane = T.b; true`); check('고른 것이 없는 패널로 옮기면 꺼짐', await off() === 'true,true', await off()); await js(`T.activePane = T.a; true`);
  const menuOf = async (n) => { await js(`(() => { const r = ${n ? `DT.row(T.a, ${J(n)})` : 'T.a.listEl'}, b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 40, clientY: b.top + 5 })); })()`); return js(`[...document.querySelectorAll('#ctxMenu > .ctx-item > span:first-child')].map(x => x.textContent)`); };
  let its = await menuOf('나.txt'); check('파일 우클릭은 자주 쓰는 것만', its.length <= 12 && ['미리보기', '오른쪽 패널로 복사', '잘라내기', '다른 폴더로 보내기', '이름 바꾸기', '휴지통으로 이동', '더보기'].every((w) => its.some((x) => x.includes(w))), its); await shot('07-menu');
  await js(`[...document.querySelectorAll('#ctxMenu > .ctx-item')].find(x => x.textContent.includes('더보기')).click(); true`);
  its = await js(`[...document.querySelectorAll('.ctx-sub .ctx-item > span:first-child')].map(x => x.textContent)`); check('나머지는 더보기에', ['열기 프로그램 선택', '탐색기에서 보기', '즐겨찾기 폴더로'].every((w) => its.some((x) => x.includes(w))), its); await js(`hideMenu(); true`);
  its = await menuOf(null); check('빈 곳 우클릭은 폴더에 할 일', ['이름으로 찾기', '새 폴더', '이 폴더에서 터미널', '새로고침'].every((w) => its.some((x) => x.includes(w))) && !its.some((x) => /휴지통|이름 바꾸기/.test(x)), its); await js(`hideMenu(); true`);
  await sel('나.txt'); await js(`T.a.remove(); true`); await until(`document.querySelector('.modal-back')`);
  check('휴지통 창의 버튼 이름', await js(`[...document.querySelectorAll('.modal-btns button')].map(b => b.textContent).join()`) === '취소,휴지통으로 이동'); await btn('취소');

  win.setSize(1000, 650); await quiet(); await shot('08-small');
  const g = await js(`(() => { const h = (e) => e.getBoundingClientRect(); return { bar: h(T.el.querySelector('.toolbar')).height, titles: [T.a, T.b].map(p => h(p.head.querySelector('.pane-title')).height), side: T.side.offsetParent !== null, btn: T.sideBtn.offsetParent !== null, name: h(T.a.listEl.querySelector('.fname').parentElement).width, path: h(T.a.complete.box).width }; })()`);
  check('좁은 창: 툴바 한 줄, 패널 이름 한 줄, 즐겨찾기 칸은 접힘', g.bar < 45 && g.titles.every((x) => x < 24) && !g.side && g.btn && g.name > 120 && g.path > 100, g);
  await js(`T.sideBtn.click(); true`); check('⭐ 버튼으로 열림', await js(`T.side.offsetParent !== null`)); await shot('09-small-side');
  await js(`T.b.listEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`); check('다른 곳을 누르면 닫힘', await js(`T.side.offsetParent === null`));
  await js(`DT.start(T.a, '나.txt'); T.sideBtn.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: DT.dt })); true`); check('파일을 끌고 버튼 위에 오면 열림', await js(`T.side.offsetParent !== null`));
  await js(`DT.cancel(); true`); check('끌기를 그만두면 닫힘', await js(`T.side.offsetParent === null`));
  win.setSize(1366, 800); await quiet(); check('넓히면 원래대로', await js(`T.side.offsetParent !== null && T.sideBtn.offsetParent === null`));
  check('스크립트 오류 없음', (await js('__errors')).length === 0, await js('__errors'));
}, { noErrors: false });
