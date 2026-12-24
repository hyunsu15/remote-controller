'use strict';
/**
 * GUI 점검: 서버를 한 번에 열기(터미널 + 파일)와 [🗂 파일][⌨ 터미널] 켜기/끄기.
 *   npx electron test/gui-open.js <출력폴더>
 * SSH 시험 서버와 폴더를 스스로 만들어 쓰므로 gui-main.js 와 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-open.js')) || path.join(os.tmpdir(), 'rm-gui-open');
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-ud-'));
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // 다른 창에 가려져도 화면을 그대로 그림
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-root-'));
fs.mkdirSync(path.join(root, 'docs'));
fs.writeFileSync(path.join(root, '안내.txt'), '안녕하세요\n');

const PW = '테스트pw';
const W = {};
const serve = (name, port, opts = {}) => { W[name] = W[name] || { ok: 0, bad: 0, clients: new Set(), size: null }; return startServer(port, 'utf8', root, { ...opts, watch: W[name] }); };
serve('main', 2241);
serve('ask', 2242);
serve('reject', 2243, { noShell: 'reject' });
serve('exit', 2244, { noShell: 'exit' });
serve('expire', 2245, { expire: 'shell' });
// 2246 은 처음에 꺼져 있다가 나중에 켠다

const P = (id, name, port, pw = PW, protocol = 'ssh') => ({ id, name, group: '', protocol, host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a',
  ...(pw ? { passwordEnc: 'plain:' + Buffer.from(pw).toString('base64') } : {}) });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [
  P('main', '운영 웹서버', 2241), P('ask', '비밀번호 물어봄', 2242, null), P('reject', '셸 거부', 2243), P('exit', 'SFTP 전용', 2244),
  P('expire', '만료 서버', 2245), P('down', '꺼진 서버', 2246), P('ftp', 'FTP', 2299, PW, 'ftp'),
] }));
dialog.showMessageBox = async () => ({ response: 0 });

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(80); } return false; };
    // 다른 창에 가려져 있으면 가끔 화면을 못 찍는다 — 다시 해 보고, 그래도 안 되면 점검은 계속
    const shot = async (n) => {
      for (let i = 0; i < 4; i++) {
        try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); }
      }
      log.push('(화면을 찍지 못함: ' + n + ')');
    };
    const st = () => js(`(() => { const t = App.active, d = t && t.dock; const vis = (e) => !!e && e.offsetParent !== null && e.getBoundingClientRect().height > 30; const vis2 = (e) => e.offsetParent !== null;
      return { tabs: App.tabs.length, term: d && d.term && d.term.state, files: d && d.files && d.files.state, seeTerm: !!d && !!d.term && vis(d.term.box), seeFiles: !!d && !!d.files && vis(d.files.body),
        tgFiles: d ? d.viewBtns.files.className : '', tgTerm: d ? d.viewBtns.term.className : '', tg: [...document.querySelectorAll('.tabview.active .view-toggles')].filter(vis2).length === 1, at: d && (({ left, top, height }) => [left, top, height].map(Math.round).join())(d.viewBtns.files.getBoundingClientRect()), modals: document.querySelectorAll('.modal-back').length }; })()`);
    const both = `App.active.dock && App.active.dock.term?.state==='open' && App.active.dock.files?.state==='open' && App.active.dock.files.remote.cwd`;
    const dbl = (id) => js(`document.querySelector('.profile[data-id="${id}"]').dispatchEvent(new MouseEvent('dblclick', {bubbles:true})); true`);
    const flip = (k) => js(`document.querySelector('.tabview.active.split-focus .view-btn[data-view=${k}], .tabview.active .view-btn[data-view=${k}]').click(); true`);
    const btn = (t) => js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='${t}').click(); true`);
    const closeAll = () => js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`);
    const typePw = (v) => js(`[...document.querySelectorAll('.modal .pw-field input')].pop().value = ${JSON.stringify(v)}; true`);
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 7`);
      await shot('01-welcome');
      let s = await st();
      check('탭이 없으면 켜기/끄기 버튼이 안 보임', !s.tg, s);

      // 더블클릭 한 번 → 한 탭에 둘 다
      await dbl('main');
      check('더블클릭: 터미널·파일 모두 연결', await until(both), await st());
      await sleep(500);
      s = await st();
      check('탭 하나에 둘 다 보임', s.tabs === 1 && s.seeTerm && s.seeFiles && / on/.test(s.tgFiles) && / on/.test(s.tgTerm), s);
      check('로그인은 터미널 1번 + 파일만큼, 실패 0', W.main.bad === 0, W.main.bad);
      const rows = await js(`({ cols: App.active.term.cols, rows: App.active.term.rows })`);
      check('서버가 아는 터미널 크기 = 화면 크기', W.main.size && W.main.size.rows === rows.rows && W.main.size.cols === rows.cols, { server: W.main.size, rows });
      check('입력 위치는 터미널', await js(`!!document.activeElement.closest('.term-box')`), await js(`document.activeElement.className`));
      check('터미널에 cd 를 자동 입력하지 않음', !(await js(`(() => { const b = App.active.term.buffer.active; let s=''; for (let i=0;i<b.length;i++) s += b.getLine(i).translateToString(true); return / cd |\\$ cd/.test(s); })()`)));
      await shot('02-both');

      // 켜기/끄기
      await flip('term'); await sleep(200); s = await st();
      check('터미널 끄기: 파일만 보이고 연결 유지', !s.seeTerm && s.seeFiles && s.term === 'open' && !/ on/.test(s.tgTerm) && /connected/.test(s.tgTerm), s);
      check('파일이 탭 전체를 씀', await js(`(() => { const a = App.active.el.getBoundingClientRect(), b = App.active.dock.wrap.getBoundingClientRect(); return Math.abs(a.height - b.height) < 3; })()`));
      await shot('03-files-only');
      await flip('files'); await sleep(200); s = await st();
      check('마지막 하나는 꺼지지 않음', s.seeFiles && !s.seeTerm, s);
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'\`', code:'Backquote', ctrlKey:true, bubbles:true})); true`); await sleep(200); s = await st();
      check('Ctrl+\`: 숨긴 터미널이 돌아옴', s.seeTerm && s.seeFiles, s);
      await flip('files'); await sleep(200); s = await st();
      check('파일 끄기: 터미널만 보이고 연결 유지', s.seeTerm && !s.seeFiles && s.files === 'open', s);
      await shot('04-term-only');
      await flip('files'); await flip('term'); await sleep(200);
      await js(`App.active.dock.toggle(false); true`); await sleep(200); s = await st();
      check('파일만 볼 때 패널 숨기기: 빈 탭이 되지 않고 터미널이 보임', s.seeTerm && !s.seeFiles, s);

      // 무엇을 켜고 끄든, 위아래를 바꾸든 버튼은 같은 자리
      const spots = [];
      const spot = async (n) => { await sleep(150); const x = await st(); spots.push(n + ' ' + x.at); return x; };
      await spot('터미널만'); await flip('files'); await spot('둘 다'); await flip('term'); await spot('파일만'); await flip('term');
      await js(`App.active.dock.setTermPos('top'); true`); await spot('터미널 위'); await shot('04b-term-top'); await js(`App.active.dock.setTermPos('bottom'); true`); await spot('터미널 아래');
      check('켜기/끄기 버튼은 늘 같은 자리·크기', new Set(spots.map((x) => x.split(' ').pop())).size === 1, spots);
      await js(`App.active.dock.panel.el.querySelector('.more-btn').click(); [...document.querySelectorAll('#ctxMenu .ctx-item')].find(b=>b.textContent.includes('파일 연결 끊기')).click(); true`); await sleep(400); s = await spot('파일 종료');
      check('파일 연결을 종료해도 버튼이 남음', s.tg && s.seeTerm && !s.files, s);
      await flip('files'); await until(both);
      // 좌우 분할: 탭마다 자기 버튼
      await js(`App.splitNew(App.active); true`); await until(`App.active.state==='open'`); await sleep(300);
      check('분할하면 양쪽에 버튼이 하나씩', await js(`[...document.querySelectorAll('.tabview.active')].every(v => [...v.querySelectorAll('.view-toggles')].filter(x => x.offsetParent !== null).length === 1) && document.querySelectorAll('.tabview.active').length === 2`));
      await shot('04c-split');
      await js(`(async () => { const r = App.split.right; App.unsplit(); await App.closeTab(r, { noConfirm: true }); return true; })()`);
      await sleep(200); await flip('files');

      // 닫은 탭 다시 열기: 파일만 보던 모양 그대로
      await flip('files'); await flip('term');
      await js(`App.active.dock.files.remote.go('/docs')`); await closeAll();
      check('모두 닫으면 버튼도 사라짐', !(await st()).tg);
      await js(`App.reopenClosed(); true`); await until(both); await sleep(200); s = await st();
      check('다시 열기: 파일만 보이는 모양과 폴더 복원', s.seeFiles && !s.seeTerm && await js(`App.active.dock.files.remote.cwd`) === '/docs', s);
      await closeAll();

      // 저장된 비밀번호 없음: 한 번만 묻고, 틀려도 한쪽만 시도
      await dbl('ask'); await until(`document.querySelector('.modal-back')`); await sleep(400); s = await st();
      check('비밀번호 창은 하나', s.modals === 1, s);
      await typePw('틀림'); await btn('연결');
      await until(`[...document.querySelectorAll('.modal-btns button')].some(b=>b.textContent==='다시 연결')`); await sleep(500);
      const badOnce = W.ask.bad; s = await st();
      check('틀렸을 때 파일은 시도하지 않고 기다림', s.modals === 1 && s.files === 'connecting' && badOnce <= 2, { s, badOnce });
      await js(`[...document.querySelectorAll('.modal .check input')].forEach(c => { if (c.checked) c.click(); }); true`);
      await typePw(PW); await btn('다시 연결');
      check('맞는 비밀번호 한 번으로 둘 다 연결', await until(both) && W.ask.bad === badOnce && !(await st()).modals, { s: await st(), bad: W.ask.bad });
      // 끊긴 뒤 자동 재연결도 한 번만 물음
      for (const c of W.ask.clients) c.end();
      await until(`App.active.dock.term.state !== 'open' && App.active.dock.files.state !== 'open'`);
      await until(`document.querySelector('.modal-back')`, 6000); await sleep(1200); s = await st();
      check('둘 다 끊겨도 비밀번호 창은 하나', s.modals === 1, s);
      await typePw(PW); await btn('연결');
      check('한 번 입력으로 둘 다 재연결', await until(both), await st());
      await closeAll();

      // 취소하면 둘 다 멈춤
      await dbl('ask'); await until(`document.querySelector('.modal-back')`); await btn('취소'); await sleep(500); s = await st();
      check('취소: 다시 묻지 않고 둘 다 멈춤', !s.modals && s.term === 'closed' && s.files === 'closed', s);
      await shot('05-cancelled');
      await closeAll();

      // 셸을 못 쓰는 계정
      for (const id of ['reject', 'exit']) {
        await dbl(id); const ok = await until(`App.active.dock.files?.state==='open' && App.active.dock.hostHidden`); s = await st();
        check(`${id}: 파일만 열림`, ok && s.seeFiles && !s.seeTerm, s);
        await sleep(300);
        check(`${id}: 셸 연결이 남지 않음`, W[id].clients.size <= 2, W[id].clients.size);
        if (id === 'exit') await shot('06-sftp-only');
        await closeAll();
      }

      // 비밀번호 만료: 바꾼 뒤 파일이 이어서 연결
      await dbl('expire'); await until(`document.querySelector('.modal input[autocomplete=new-password]')`); await sleep(1600); s = await st();
      check('만료: 바꾸기 전에는 파일이 기다림', s.files === 'connecting' && W.expire.ok === 1, { s, ok: W.expire.ok });
      await js(`document.querySelectorAll('.modal input[autocomplete=new-password]').forEach(i => { i.value = 'New-pass-2027'; i.dispatchEvent(new Event('input', {bubbles:true})); }); document.querySelector('.modal-btns .primary').click(); true`);
      check('만료: 바꾼 뒤 파일 연결, 틀린 시도 없음', await until(`App.active.dock.files.state==='open'`, 12000) && W.expire.bad === 0, { s: await st(), bad: W.expire.bad });
      await js(`document.querySelectorAll('.modal-btns button').forEach(b => b.click()); true`);
      await closeAll();

      // 꺼진 서버 → 켜진 뒤 터미널만 다시 연결해도 파일이 이어짐
      await dbl('down'); await until(`App.active.dock.term.state==='closed'`); await sleep(200); s = await st();
      check('서버가 꺼져 있으면 파일은 대기 안내', s.files === 'closed' && /터미널이 연결되면/.test(await js(`App.active.dock.files.remote.overlay.textContent`)), s);
      await shot('07-server-down');
      serve('down', 2246); await sleep(300);
      await js(`App.active.reconnect(); true`);
      check('터미널을 다시 연결하면 파일도 연결', await until(both), await st());
      await closeAll();

      // 고르기 메뉴·설정·빠른 연결·FTP
      await js(`document.querySelectorAll('.profile[data-id="main"] .pact')[1].click(); true`); await sleep(150);
      check('▾ 메뉴: 여는 방법 3개 + 편집·복제·삭제', (await js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].map(x=>x.textContent).join('|')`)).split('|').length === 6);
      await js(`document.querySelector('.profile[data-id="main"]').focus(); true`); await shot('08-open-menu');
      await js(`[...document.querySelectorAll('#ctxMenu .ctx-item')][1].click(); true`); await until(`App.active?.dock.term.state==='open'`); s = await st();
      check('터미널만', s.seeTerm && !s.files, s);
      await js(`App.active.dock.toggle(true); true`);
      check('터미널만 연 뒤 파일 켜기', await until(both), await st());
      await closeAll();
      await js(`Settings.set('openMode', 'files'); true`); await dbl('main'); await until(`App.active?.state==='open'`); s = await st();
      check('설정 "파일만"', s.seeFiles && !s.term, s);
      await flip('term'); check('파일만 연 뒤 터미널 켜기', await until(both), await st());
      await flip('files'); await sleep(200); s = await st();
      check('파일 탭에서 파일 끄기: 터미널만', s.seeTerm && !s.seeFiles, s);
      await closeAll();
      await js(`App.reopenClosed(); true`); await until(both); s = await st();
      check('파일 탭 다시 열기: 터미널만 보이던 모양', s.seeTerm && !s.seeFiles, s);
      await closeAll();
      await js(`Settings.set('openMode', 'both'); true`);
      await js(`const q = document.querySelector('#profileSearch'); q.value = 'ssh://test@127.0.0.1:2241/'; q.dispatchEvent(new Event('input')); q.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); true`);
      await until(`document.querySelector('.modal-back')`); await typePw(PW); await btn('연결');
      check('빠른 연결 Enter: 둘 다', await until(both) && (await st()).tabs === 1, await st());
      await closeAll();
      await dbl('ftp'); await sleep(300); s = await st();
      check('FTP: 파일 탭만, 켜기/끄기 버튼 없음', s.tabs === 1 && !s.tg && await js(`App.active.kind`) === 'files', s);
      await js(`Settings.open(); true`); await sleep(300);
      await js(`[...document.querySelectorAll('.form-label')].find(x=>x.textContent==='서버를 열 때').scrollIntoView({block:'center'}); true`); await sleep(100); await shot('09-settings');
      const errs = await js(`JSON.stringify(__errors)`);
      check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await shot('99-error'); } catch (_) {} }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    console.log(log.join('\n'));
    fs.rmSync(root, { recursive: true, force: true });
    win.destroy();
    app.exit(failed ? 1 : 0);
  });
});

require('../src/main/main.js');
