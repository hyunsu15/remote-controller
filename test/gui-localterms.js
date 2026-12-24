'use strict';
/**
 * GUI 점검: 💻 내 PC 터미널 여러 개 (탭 · 나란히 · 실행 중 표시 · 끝내기 · 단축키 · 좁은 창).
 *   npx electron test/gui-localterms.js <출력폴더>
 * 서버 없이 돈다. 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-localterms.js')) || path.join(os.tmpdir(), 'rm-gui-localterms');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), n)));
const ud = mk('rm-ud-'), base = mk('rm-terms-');
const left = path.join(base, 'api'), right = path.join(base, 'web'), third = path.join(right, '문서 모음');
for (const d of [left, right, third]) fs.mkdirSync(d);
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const { LocalTerminal } = require('../src/main/localterm');
const opened = new Map(); // 터미널 번호 → LocalTerminal (밖에서 셸을 죽여 보려고)
const open0 = LocalTerminal.prototype.open;
LocalTerminal.prototype.open = function (...a) { opened.set(this.id, this); return open0.apply(this, a); };
let quitAsked = null;
dialog.showMessageBoxSync = (_w, o) => { quitAsked = o.message; return 1; }; // 취소

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.once('did-finish-load', async () => {
    // 다른 창이 앞에 있어도 초점이 있는 것처럼 (초점으로 활성 터미널을 정한다)
    win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 12000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(60); } return false; };
    const shot = async (n) => { await sleep(250); try { fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { log.push('(화면을 찍지 못함: ' + n + ')'); } };
    const btn = (t) => js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent===${J(t)}).click(); true`);
    const modal = () => js(`document.querySelector('.modal-back:last-child')?.textContent || ''`);
    /** 진짜 마우스로 누르기 (초점 이동까지) */
    const click = async (expr, button = 'left') => {
      const [x, y] = await js(`(() => { const r = (${expr}).getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
      for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x, y, button, clickCount: 1 });
      await sleep(120);
    };
    const key = (code, k, mod) => js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: ${J(code)}, key: ${J(k)}, ...${J(mod)} })); true`);
    const names = () => js(`[...G().tabs.querySelectorAll('.lt-name')].map(x => x.textContent)`);
    const tag = (i) => js(`G().terms[${i}].tagEl.textContent`);
    const text = (i) => `(() => { const b = G().terms[${i}].term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += '\\n' + b.getLine(i).translateToString(true); return s; })()`;
    const type = (i, s) => js(`G().terms[${i}].term.input(${J(s)}); true`);
    const ready = (i, d) => until(`G()?.terms[${i}]?.state === 'open' && samePcDir(G().terms[${i}].cwd, ${J(d)})`, 20000);
    const menu = () => js(`[...document.querySelectorAll('#ctxMenu > .ctx-item > span:first-child')].map(x => x.textContent)`);
    const pick = (t) => js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent.includes(${J(t)})).click(); true`);
    const toasts = () => js(`[...document.querySelectorAll('.toast')].map(x => x.textContent).join('|')`);
    const activeIs = (i) => js(`G().active === G().terms[${i}]`);
    try {
      win.setSize(1366, 800); win.show(); win.focus();
      await js(`localStorage.setItem('pcLast_pcA', ${J(left)}); localStorage.setItem('pcLast_pcB', ${J(right)}); localStorage.setItem('pcTipDone','1'); localStorage.setItem('pcShell','powershell'); App.openLocal(); window.T = App.active; window.G = () => T.dock.panel; true`);
      await until(`T.a.cwd && T.b.cwd`);

      /* ---------- 하나일 때 ---------- */
      await js(`T.activePane = T.a; T.dock.viewBtns.term.click(); true`);
      check('첫 터미널', await ready(0, left), await js(`G().state`));
      check('탭 이름은 셸 · 폴더', (await names()).join() === 'PowerShell · api', await names());
      check('하나일 때는 ＋ 새 터미널', await js(`G().newBtn.textContent`) === '＋ 새 터미널');
      check('툴바는 한 줄', await js(`G().bar.offsetHeight < 40`), await js(`G().bar.offsetHeight`));
      await shot('01-one');

      /* ---------- 더하기, 실행 중 표시 ---------- */
      await type(0, "'첫째' + (6*7); Start-Sleep 90\r");
      check('실행 중 표시', await until(`G().terms[0].tagEl.textContent === '실행 중' && G().terms[0].tagEl.offsetParent`), await tag(0));
      await js(`T.activePane = T.b; true`);
      await click(`G().newBtn`);
      check('＋ 는 고른 패널의 폴더에서', await ready(1, right), await js(`G().terms.map(t => t.cwd)`));
      check('새 터미널이 앞에 보이고 커서도', await activeIs(1) && await js(`G().terms[1].box.offsetParent !== null && G().terms[0].box.offsetParent === null && G().terms[1].el.contains(document.activeElement)`));
      check('둘부터는 ＋ 만', await js(`G().newBtn.textContent`) === '＋');
      await type(1, "'둘째' + (6*7)\r");
      check('두 셸은 따로', await until(`${text(1)}.includes('\\n둘째42')`) && !(await js(text(1))).includes('첫째42') && (await js(text(0))).includes('첫째42'));
      check('금방 끝난 명령은 표시 없음, 앞의 것은 계속 실행 중', await tag(1) === '' && await tag(0) === '실행 중', [await tag(0), await tag(1)]);
      await shot('02-two');

      /* ---------- 폴더 맞추기는 고른 터미널에만 ---------- */
      await js(`T.activePane = T.a; T.dock.cdBtn.click(); true`);
      check('📂 는 고른 터미널에만', await ready(1, left));
      check('이름이 같으면 번호', (await names()).join() === 'PowerShell · api,PowerShell · api 2', await names());
      await js(`DockPrefs.follow = 'both'; T.activePane = T.b; T.b.go(${J(third)})`);
      check('파일 → 고른 터미널', await ready(1, third));
      // 안 보고 있는 터미널의 cd 는 파일을 옮기지 않는다
      await js(`G().add(${J(left)}, 'cmd'); true`); await ready(2, left);
      check('▾ 로 고른 셸 이름', (await names())[2] === 'cmd · api', await names());
      await js(`G().activate(G().terms[1]); T.b.go(${J(right)})`); await ready(1, right);
      await type(2, 'cd ..\r'); await ready(2, base); await sleep(300);
      check('다른 터미널의 cd 는 파일을 옮기지 않음', await js(`samePcDir(T.b.cwd, ${J(right)})`), await js(`T.b.cwd`));
      await type(1, 'cd ..\r');
      check('고른 터미널의 cd 는 파일이 따라옴', await until(`samePcDir(T.b.cwd, ${J(base)})`), await js(`T.b.cwd`));
      await js(`DockPrefs.follow = 'off'; T.b.go(${J(right)})`);

      /* ---------- exit 는 그 탭만 닫음 ---------- */
      await js(`G().activate(G().terms[2]); true`);
      // 마지막 명령이 실패해도(종료 코드 1) 직접 끝낸 것
      await type(2, 'dir 없는폴더\r'); await sleep(400); await type(2, 'exit\r');
      check('exit 하면 그 탭만 닫힘', await until(`G().terms.length === 2`), await names());
      check('최근에 본 터미널로 돌아가고 커서도', await activeIs(1) && await until(`G().terms[1].el.contains(document.activeElement)`));

      /* ---------- 나란히 ---------- */
      await js(`T.dock.cdBtn.click(); true`); await ready(1, right);
      await click(`G().splitBtn`);
      const w = await js(`G().terms.map(t => [t.box.getBoundingClientRect().left, t.box.clientWidth, t.term.cols])`);
      check('나란히: 둘 다 보이고 왼쪽·오른쪽', w[0][0] < w[1][0] && Math.abs(w[0][1] - w[1][1]) < 30 && w.every((x) => x[1] > 300 && x[2] > 30), w);
      check('단추는 하나로 보기', await js(`G().splitBtn.textContent`) === '⫿ 하나로 보기');
      await shot('03-split');
      await click(`G().terms[0].box`);
      check('누른 쪽이 활성', await activeIs(0) && await js(`G().terms[0].el.contains(document.activeElement)`));
      const line = await js(`G().terms.map(t => getComputedStyle(t.el).borderTopColor)`);
      check('활성 쪽에만 색 줄', line[0] !== line[1] && /, 0\)$/.test(line[1]), line);
      await click(`G().terms[1].box`); check('다시 오른쪽', await activeIs(1));
      // 경계선 끌기
      const [hx, hy] = await js(`(() => { const r = G().handle.getBoundingClientRect(); return [Math.round(r.left + 1), Math.round(r.top + 50)]; })()`);
      win.webContents.sendInputEvent({ type: 'mouseDown', x: hx, y: hy, button: 'left', clickCount: 1 });
      for (const x of [hx - 60, hx - 200]) win.webContents.sendInputEvent({ type: 'mouseMove', x, y: hy, button: 'left', modifiers: ['leftButtonDown'] });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: hx - 200, y: hy, button: 'left', clickCount: 1 });
      check('경계선을 끌면 폭이 바뀜', await until(`G().terms[1].box.clientWidth - G().terms[0].box.clientWidth > 300`, 2000), await js(`G().terms.map(t => t.box.clientWidth)`));
      check('셸 크기도 따라감', await until(`G().terms[1].term.cols > G().terms[0].term.cols + 20`, 2000));
      // 폴더 우클릭: 바쁘면 새 터미널
      await js(`G().activate(G().terms[0]); T.b.sel = new Set([T.b.view[0].path]); T.b.menu(new MouseEvent('contextmenu', { clientX: 700, clientY: 200 })); true`);
      await pick('이 폴더에서 터미널');
      check('바쁘면 이 폴더에서 새 터미널', await ready(2, third), await js(`G().terms.map(t => t.cwd)`));
      check('새로 열었다고 알림', /새 터미널로 열었습니다/.test(await toasts()), await toasts());
      check('바쁜 터미널은 그대로', await js(`G().terms[0].busy()`) === true && await tag(0) === '실행 중');
      check('나란히 보기는 유지, 보던 쪽 자리에', await js(`G().split && G().split[0] === G().terms[2] && G().split[1] === G().terms[1]`));
      await js(`G().askClose(G().terms[2])`);
      check('나란히 보던 하나를 끝내면 남은 하나만', await js(`!G().split && G().terms.length === 2 && G().active === G().terms[1] && G().terms[1].box.clientWidth > 900`), await js(`G().terms[1].box.clientWidth`));

      /* ---------- 끝내기·숨기기 ---------- */
      js(`G().askClose(G().terms[0]); true`); await until(`document.querySelector('.modal-btns')`);
      check('실행 중이면 끝내기 전에 물음', /PowerShell · api/.test(await modal()) && /명령이 실행 중/.test(await modal()), await modal());
      await btn('취소'); await sleep(100); check('취소하면 그대로', await js(`G().terms.length`) === 2);
      await type(1, 'Start-Sleep 90\r'); await until(`G().terms[1].running`);
      js(`App.closeTab(T); true`); await until(`document.querySelector('.modal-btns')`);
      check('탭을 닫을 때는 한 번에 물음', /터미널 2개에서 명령이 실행 중/.test(await modal()), await modal()); await btn('취소'); await sleep(100);
      win.close(); await sleep(200);
      check('창을 닫을 때 개수', /명령 2개/.test(quitAsked || ''), quitAsked);
      await js(`T.dock.viewBtns.term.click(); true`);
      check('숨겨도 계속 실행', !(await js(`T.dock.visible('term')`)) && await js(`Promise.all(G().terms.map(t => t.busy())).then(a => a.every(Boolean))`));
      await js(`T.dock.viewBtns.term.click(); true`); check('다시 켜면 그대로', await js(`G().terms.length`) === 2 && await activeIs(1));

      /* ---------- 단축키 ---------- */
      await until(`G().active.el.contains(document.activeElement)`);
      await key('Backquote', '~', { ctrlKey: true, shiftKey: true });
      check('Ctrl+Shift+` 새 터미널', await until(`G().terms.length === 3 && G().terms[2].state === 'open'`));
      await until(`G().active.el.contains(document.activeElement)`);
      await key('Backslash', '|', { ctrlKey: true, shiftKey: true }); check('터미널에서 Ctrl+Shift+\\ 나란히', await js(`!!G().split`));
      await key('Backslash', '|', { ctrlKey: true, shiftKey: true }); check('다시 누르면 하나로', await js(`!G().split`));
      check('도구 설명의 키', /Ctrl\+Shift\+\\\)/.test(await js(`G().splitBtn.title`)), await js(`G().splitBtn.title`));

      /* ---------- 메뉴 ---------- */
      await click(`G().pickBtn`);
      const sm = await js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].map(x => x.textContent)`);
      check('셸 고르기에 설명', sm.some((x) => x.includes('잘 모르면 이것')) && sm.some((x) => x.startsWith('명령 프롬프트')), sm); await shot('04-shells'); await js(`hideMenu(); true`);
      await click(`G().terms[2].nameEl`, 'right');
      const tm = await menu(); check('탭 우클릭', ['셸 바꾸기', '새로 시작', '끝내기'].every((w2) => tm.some((x) => x.includes(w2))), tm); await js(`hideMenu(); true`);

      /* ---------- 많을 때, 좁은 창 ---------- */
      await js(`for (let i = 0; i < 4; i++) G().add(${J(third)}); true`);
      await until(`G().terms.length === 7 && G().terms.every(t => t.cwd)`, 25000);
      win.setSize(1000, 650); await sleep(500); await shot('05-narrow-many');
      const fit = await js(`(() => { const b = G().bar.getBoundingClientRect(), v = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= b.left && r.right <= b.right + 1; }; const tr = G().tabs.getBoundingClientRect(), at = G().active.tabEl.getBoundingClientRect(); return { h: b.height, add: v(G().newBtn), split: v(G().splitBtn), more: v(G().bar.querySelector('.more-btn')), cd: T.dock.cdBtn.offsetParent !== null, active: at.left >= tr.left - 1 && at.right <= tr.right + 1, name: G().active.nameEl.innerText }; })()`);
      check('좁아도 한 줄, ＋·나란히·더보기와 고른 탭이 보임', fit.h < 40 && fit.add && fit.split && fit.more && !fit.cd && fit.active, fit);
      check('좁으면 탭에 폴더 이름만', fit.name.startsWith('문서 모음'), fit.name);
      await js(`G().bar.querySelector('.more-btn').click(); true`);
      const mm = await menu(); check('📂 는 더보기로, 모두 끄기', mm.includes('📂 터미널을 이 폴더로') && mm.includes('⏏ 터미널 7개 모두 끄기'), mm); await js(`hideMenu(); true`);
      await js(`T.dock.viewBtns.files.click(); true`); await sleep(200); await shot('05b-term-only');
      check('터미널만 볼 때도 한 줄', await js(`G().bar.offsetHeight < 50`), await js(`G().bar.offsetHeight`));
      await js(`T.dock.viewBtns.files.click(); true`); win.setSize(1366, 800); await sleep(300);
      await js(`(async () => { while (G().terms.length > 3) G().remove(G().terms[3]); G().toggleSplit(); Settings.set('theme', 'light'); })()`); await shot('05c-light'); await js(`Settings.set('theme', 'dark'); true`);

      /* ---------- 저절로 끝나면 탭을 남긴다 ---------- */
      await js(`G().add(${J(left)}); true`); const li = await js(`G().terms.length - 1`); await ready(li, left);
      process.kill(opened.get(await js(`G().terms[${li}].termId`)).pty.pid);
      check('셸이 저절로 끝나면 탭을 남기고 이유를 보임', await until(`G().terms[${li}]?.state === 'closed'`, 6000) && await tag(li) === '예기치 않게 끝남' && /예기치 않게 끝났습니다 · .*코드 1/.test(await js(text(li))), [await tag(li), (await js(text(li))).trim().slice(-200)]); await shot('05d-lost');
      await type(li, '\r'); check('Enter 로 같은 폴더에서 다시', await ready(li, left));

      /* ---------- 마지막 하나 ---------- */
      await js(`(async () => { while (G().terms.length > 1) G().remove(G().terms[0]); })()`);
      check('하나 남으면 다시 ＋ 새 터미널', await js(`G().newBtn.textContent`) === '＋ 새 터미널');
      await sleep(500); await type(0, 'exit\r');
      check('마지막 하나는 exit 해도 남음', await until(`G().terms[0].state === 'closed'`) && await tag(0) === '끝남', await tag(0)); await shot('06-ended');
      await type(0, '\r'); check('Enter 로 같은 폴더에서 다시', await ready(0, left), await js(`G().terms[0].cwd`));
      await click(`G().terms[0].tabEl.querySelector('.lt-x')`);
      check('마지막을 끝내면 파일만', await until(`!T.dock.panel && !T.dock.visible('term') && T.dock.visible('files')`, 3000));
      await js(`T.activePane = T.a; true`); await key('Backquote', '~', { ctrlKey: true, shiftKey: true });
      check('꺼져 있을 때 단축키는 하나만 엶', await ready(0, left) && await js(`G().terms.length`) === 1);
      await js(`App.closeTab(T, { noConfirm: true })`);
      check('탭 닫힘', await js(`!App.tabs.length`));
      check('스크립트 오류 없음', (await js('__errors')).length === 0, await js('__errors'));
    } catch (e) { failed++; log.push('중단: ' + (e.stack || e)); await shot('99-fail'); }
    console.log(log.join('\n') + `\n${failed ? '실패 ' + failed : '모두 통과'}`);
    app.exit(failed ? 1 : 0);
  });
});
require('../src/main/main.js');
