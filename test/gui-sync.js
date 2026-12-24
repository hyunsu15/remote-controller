'use strict';
/**
 * GUI 점검: 버튼 배치(더보기), 서버 파일 우클릭 메뉴, 저장하고 연결, 비밀번호 창 초점, 도움말 아이콘, 폴더 비교/동기화 창.
 *   npx electron test/gui-sync.js <출력폴더>
 * 시험 서버(2271, 2272)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-sync.js')) || path.join(os.tmpdir(), 'rm-gui-sync');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const T0 = Date.now() - 86400000;
const put = (r, rel, text, min = 0) => { const p = path.join(r, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); fs.utimesSync(p, new Date(T0 + min * 60000), new Date(T0 + min * 60000)); };
const read = (r, rel) => { try { return fs.readFileSync(path.join(r, rel), 'utf8'); } catch (_) { return null; } };
put(local, 'src/새것.js', 'new', 10); put(root, 'src/새것.js', 'old');
put(local, 'src/PC만.js', 'pc'); put(root, '서버만.log', 'server'); put(root, '서버새것.conf', 'srv-new', 10); put(local, '서버새것.conf', 'old');
put(local, '같음.txt', 'same'); put(root, '같음.txt', 'same'); put(root, '.숨김', 'h');

const PW = '테스트pw';
startServer(2271, 'utf8', root, {});
startServer(2272, 'utf8', root, {});
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'nopw', name: '비번없음', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2272, username: 'test', encoding: 'auto', localDir: local }] }));
dialog.showMessageBox = async () => ({ response: 0 });
const trashed = [];
shell.trashItem = async (p) => { trashed.push(path.basename(p)); fs.rmSync(p, { recursive: true }); }; // 진짜 휴지통은 쓰지 않음

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(60); } return false; };
    const shot = async (n) => { await sleep(200); for (let i = 0; i < 4; i++) { try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); } } };
    const key = async (k) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k }); await sleep(60); };
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.files?.state==='open' && App.active.dock.files.remote.cwd && App.active.dock.files.local.view?.length`;
    const btn = (t) => js(`[...document.querySelectorAll('.modal-btns button')].filter(b=>b.textContent.startsWith('${t}')).pop().click(); true`);
    const seen = (sel) => js(`[...document.querySelectorAll('.tabview.active ${sel}')].filter(x => x.offsetParent !== null && getComputedStyle(x).visibility === 'visible').map(x => x.textContent)`);
    const items = (sub) => js(`[...document.querySelectorAll('#ctxMenu${sub ? ' .ctx-sub > .ctx-item' : ' > .ctx-item'} > span:first-child')].map(x => x.textContent)`);
    const pick = (t) => js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].filter(x => x.firstChild.textContent.includes(${JSON.stringify(t)})).pop().click(); true`);
    const open = () => js(`!document.querySelector('#ctxMenu').classList.contains('hidden')`);
    const ctx = (pane, name) => js(`(() => { const p = App.active.dock.files.${pane}; const row = ${name ? `[...p.listEl.querySelectorAll('.fname')].find(x => x.textContent === ${JSON.stringify(name)})` : 'p.listEl'}; row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 200 })); return true; })()`);
    const moreFiles = () => js(`[...App.active.dock.files.el.querySelectorAll('.more-btn')].find(b => b.offsetParent).click(); true`);
    const more = async (pane) => { await moreFiles(); await pick(pane === 'local' ? '내 PC 패널' : '서버 패널'); };
    const sync = async () => { await js(`Sync.open(App.active.dock.files); true`); await until(`document.querySelector('.sync-row.up, .sync-row.down, .sync-row.skip, .sync-row.del') || /같습니다/.test(document.querySelector('.sync-sum')?.textContent)`); };
    const rows = () => js(`Object.fromEntries([...document.querySelectorAll('.sync-list .sync-row')].map(r => [r.querySelector('.sync-name').textContent, r.querySelector('select').value]))`);
    const jobsDone = (n) => until(`[...Transfers.jobs.values()].length === ${n} && ![...Transfers.jobs.values()].some(j => ['queued','running'].includes(j.status))`);
    try {
      win.setSize(1360, 860); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 1`);

      // 도움말 아이콘 / 첫 화면
      for (const th of ['light', 'dark']) {
        await js(`Settings.set('theme', '${th}'); true`); await sleep(150);
        const c = await js(`(() => { const n = (s) => s.match(/[\\d.]+/g).slice(0, 3).map(Number); const lum = (a) => { const [r, g, b] = a.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; }; const a = lum(n(getComputedStyle(document.querySelector('#btnHelp b')).color)), b = lum(n(getComputedStyle(document.querySelector('#sidebar')).backgroundColor)); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); })()`);
        check(`도움말 버튼이 보임 (${th}, 대비 4.5 이상)`, c >= 4.5, c);
        await shot('01-start-' + th);
      }
      check('첫 화면: 저장한 서버 안내', await js(`/1개/.test(document.querySelector('#welcomeHave').textContent) && document.querySelector('#welcomeStepAdd').offsetParent === null`));

      // 비밀번호 창: 터미널이 초점을 가져가지 않음
      await js(`document.querySelector('.profile[data-id="nopw"]').dispatchEvent(new MouseEvent('dblclick', {bubbles:true})); true`);
      await until(`document.querySelector('.modal .pw-field input')`); await sleep(500);
      win.webContents.sendInputEvent({ type: 'char', keyCode: 'a' }); win.webContents.sendInputEvent({ type: 'char', keyCode: 'b' }); await sleep(100);
      check('비밀번호 창에 바로 입력됨', await js(`[...document.querySelectorAll('.modal .pw-field input')].pop().value`) === 'ab', await js(`document.activeElement.outerHTML.slice(0, 120)`));
      await btn('취소'); await sleep(200);
      await js(`(async () => { while (document.querySelector('.modal-back')) { document.querySelector('.modal-btns button').click(); await new Promise(r => setTimeout(r, 150)); } for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`);

      // 저장하고 연결
      const form = () => js(`(async () => { Profiles.edit(null); await new Promise(r => setTimeout(r, 200)); const q = (s) => document.querySelector('.modal ' + s); return [...document.querySelectorAll('.modal-btns button')].map(b => b.textContent + (b.classList.contains('primary') ? '*' : '')).join(); })()`);
      check('새 서버: [저장하고 연결]이 기본 버튼', await form() === '취소,저장,저장하고 연결*', await form());
      await js(`(async () => { while (document.querySelector('.modal-back')) { document.querySelector('.modal-back:last-child .modal-btns button').click(); await new Promise(r => setTimeout(r, 100)); } return true; })()`);
      await js(`(async () => { window.__saved = Profiles.edit(null); await new Promise(r => setTimeout(r, 200)); const ins = [...document.querySelectorAll('.modal input')]; const set = (i, v) => { i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); }; const host = ins.find(i => /주소|호스트|192|예/.test(i.placeholder) && i.type !== 'number') || ins[1]; set(host, 'test@127.0.0.1:2271'); host.dispatchEvent(new Event('blur')); set(ins.find(i => i.type === 'password'), '${PW}'); return true; })()`);
      await sleep(150); await shot('02-new-server');
      await btn('저장하고 연결');
      check('저장하고 연결: 바로 접속됨', await until(both.replace(' && App.active.dock.files.local.view?.length', '')), await js(`JSON.stringify([App.tabs.length, State.profiles.map(p => p.name + p.host + p.port + p.username), document.querySelector('#toasts').textContent])`));
      check('이름을 비우면 사용자@주소로 (주소만 채우지 않음)', await js(`State.profiles.some(p => p.name === 'test@127.0.0.1')`), await js(`State.profiles.map(p => p.name)`));
      await js(`App.active.dock.files.local.go(${JSON.stringify(local)}); true`); await until(both); await sleep(300);

      // 버튼 배치
      const top = await js(`[...[...document.querySelectorAll('.tabview.active .toolbar.has-view')].find(t => t.offsetParent).querySelectorAll('button')].filter(b => b.offsetParent).map(b => b.textContent.trim())`);
      check('맨 위 줄은 그대로', top.join() === '🗂 파일,⌨ 터미널,⟳,🔍 이름으로 찾기,⋯ 파일 더보기', top);
      const termBar = await js(`[...[...App.active.dock.term.el.querySelectorAll('.toolbar')].find(t => t.offsetParent && !t.classList.contains('has-view')).querySelectorAll('button, select')].filter(b => b.offsetParent).map(b => b.textContent.trim())`);
      check('터미널 줄은 [터미널을 이 폴더로][터미널 더보기]만', termBar.join() === '📂 터미널을 이 폴더로,⋯ 터미널 더보기', termBar);
      const tools = (p) => js(`(() => { const e = App.active.dock.files.${p}; return [e.head, e.tools].map(x => [...x.querySelectorAll('button')].filter(b => b.offsetParent && getComputedStyle(b).visibility === 'visible' && !b.closest('.path-box')).map(b => b.textContent).join(' ')).join(' | '); })()`);
      const t0 = [await tools('local'), await tools('remote')];
      check('패널 버튼 (고르기 전)', /^← ↑ ⟳ ★ \| ＋ 새로 만들기 [^ ]*\s?업로드[^ ]*( ▶)?$/.test(t0[0]) && /^← ↑ ⟳ ★ \| ＋ 새로 만들기 .*다운로드$/.test(t0[1]), t0);
      await shot('03-layout');
      const listTop = () => js(`App.active.dock.files.remote.listEl.getBoundingClientRect().top`);
      const y0 = await listTop();
      await js(`(() => { const p = App.active.dock.files.remote; p.sel.clear(); p.sel.add(p.view.find(x => x.name === '서버만.log').path); p.paintSel(); return true; })()`);
      check('고르면 이름 변경·삭제가 나오고 목록은 움직이지 않음', /이름 변경 삭제/.test(await tools('remote')) && await listTop() === y0 && !/삭제/.test(await tools('local')), [await tools('remote'), await listTop(), y0]);
      check('권한 버튼은 없음', !/권한|휴지통|◐/.test(await tools('remote')), await tools('remote'));

      // ⋯ 파일 더보기 → 내 PC 패널 / 서버 패널
      check('패널마다 있던 ⋯ 는 없음', !(await seen('.pane-more')).length);
      await more('remote'); let m = await items(true);
      check('더보기 → 서버 패널', m.length === 2 && /홈/.test(m[0]) && /☑ 숨김/.test(m[1]), m);
      await pick('숨김 파일'); await sleep(100); check('숨김 파일 끄기', !(await js(`App.active.dock.files.remote.view.map(x => x.name)`)).includes('.숨김'));
      await more('remote'); await pick('숨김 파일');
      await moreFiles(); await pick('한글 인코딩'); await sleep(100); await shot('04-pane-enc');
      check('인코딩 하위 메뉴', (await items(true)).some((x) => /EUC-KR/.test(x)), await items(true));
      await js(`[...document.querySelectorAll('.ctx-sub .ctx-item')].find(x => /EUC-KR/.test(x.textContent)).click(); true`); await sleep(300);
      check('직접 고르면 인코딩 칸이 보임', (await seen('.pane-status .enc-wrap')).length === 1 && (await seen('.toolbar .enc-wrap')).length === 0, await seen('.enc-wrap'));
      await js(`(() => { const s = App.active.dock.files.remote.encSel; s.value = 'auto'; s.dispatchEvent(new Event('change')); return true; })()`); await sleep(400);
      check('자동으로 돌리면 다시 숨음', (await seen('.enc-wrap')).length === 0, await seen('.enc-wrap'));
      await more('local'); m = await items(true);
      check('더보기 → 내 PC 패널', m.length === 3 && /홈/.test(m[0]) && /폴더 선택/.test(m[1]) && /숨김/.test(m[2]), m);
      await key('Escape'); check('Esc 로 메뉴 닫기', !(await open()));

      // 우클릭 메뉴
      await ctx('remote', '서버만.log'); m = await items();
      const want = ['미리보기', '열기 / 편집', '실시간 보기', '다운로드', '잘라내기', '복사', '다른 폴더로 보내기', '이름 바꾸기', '삭제', '경로 복사', '터미널에서 이 폴더로', '더보기'];
      check('서버 파일 우클릭 12개', m.length === 12 && want.every((w, i) => m[i].includes(w)), m);
      const pos = await js(`(() => { const r = document.querySelector('#ctxMenu .has-sub').getBoundingClientRect(); return [r.left + 20, r.top + 8]; })()`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(pos[0]), y: Math.round(pos[1]) }); await until(`document.querySelector('.ctx-sub')`, 2000);
      m = await items(true);
      check('더보기 ▸ 5개 (마우스를 올리면 펼침)', m.length === 5 && ['열기 프로그램', '다른 위치로', '다른 서버로', '권한 변경', '터미널 새 탭'].every((w, i) => m[i].includes(w)), m);
      check('하위 메뉴가 화면 안', await js(`(() => { const r = document.querySelector('.ctx-sub').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`));
      await shot('05-file-menu'); await pick('권한 변경'); check('하위 메뉴 항목이 실행됨', await until(`document.querySelector('.modal-back')`, 2000) && !(await open())); await btn('취소');
      await ctx('remote', 'src'); await pick('더보기'); m = await items(true); check('폴더 우클릭 더보기에 내용으로 찾기', m.some((x) => /내용으로 찾기/.test(x)), m); await js(`hideMenu(); true`);
      await ctx('remote', null); m = await items();
      check('빈 곳 우클릭: 폴더에 할 일', ['이름으로 찾기', '내용으로 찾기', '즐겨찾기', '새 파일', '새 폴더', '새로고침'].every((w) => m.some((x) => x.includes(w))) && !m.some((x) => /삭제|다운로드/.test(x)), m);
      await js(`hideMenu(); true`);

      // 폴더 비교 / 동기화
      const f = `App.active.dock.files`;
      await js(`${f}._active = ${f}.local; ${f}.local.listEl.focus(); [...${f}.el.querySelectorAll('.more-btn')].find(b => b.offsetParent).click(); true`);
      check('더보기에 동기화', (await items()).some((x) => /폴더 비교 \/ 동기화/.test(x)), await items()); await js(`hideMenu(); true`);
      await sync(); let r = await rows();
      const dirOn = () => js(`document.querySelector('.sync .seg .on').dataset.v`);
      if (await dirOn() !== 'up') await js(`document.querySelector('.sync .seg [data-v=up]').click(); true`), r = await rows();
      check('비교 결과 (내 PC → 서버)', Object.keys(r).length === 5 && r['src/새것.js'] === 'up' && r['src/PC만.js'] === 'up' && ['서버만.log', '서버새것.conf', '.숨김'].every((k) => r[k] === 'skip'), r);
      await shot('06-sync-up');
      await js(`document.querySelector('.sync-ex').focus(); true`); await key('Enter'); await sleep(500);
      check('Enter 로 시작되지 않음', await js(`!!document.querySelector('.sync')`) && await js(`Transfers.jobs.size`) === 0);
      await until(`document.querySelector('.sync-row.up')`);
      await js(`document.querySelector('.sync .seg [data-v=both]').click(); true`); r = await rows();
      check('양쪽 최신으로', r['서버만.log'] === 'down' && r['서버새것.conf'] === 'down' && r['src/새것.js'] === 'up' && await js(`document.querySelector('.sync label.check input').disabled`), r);
      await js(`(() => { const s = [...document.querySelectorAll('.sync-list .sync-row')].find(r => r.textContent.includes('서버만.log')).querySelector('select'); s.value = 'skip'; s.dispatchEvent(new Event('change')); return true; })()`);
      await btn('동기화 시작'); check('동기화 실행', await jobsDone(2), await js(`[...Transfers.jobs.values()].map(j => j.name + j.status + j.error)`));
      check('결과가 맞음', read(root, 'src/새것.js') === 'new' && read(root, 'src/PC만.js') === 'pc' && read(local, '서버새것.conf') === 'srv-new' && read(local, '서버만.log') === null && read(local, '.숨김') === 'h');
      await shot('07-sync-done');
      // 삭제
      await sync(); await js(`document.querySelector('.sync .seg [data-v=up]').click(); document.querySelector('.sync label.check input').click(); true`); r = await rows();
      check('삭제를 켜면 서버에만 있는 것이 삭제로', r['서버만.log'] === 'del' && Object.keys(r).length === 1, r);
      await btn('동기화 시작'); await until(`document.querySelectorAll('.modal-back').length === 2`, 3000); await shot('08-sync-confirm');
      check('지우기 전에 다시 물음', await js(`/서버에만 있는 1개를 영구 삭제/.test(document.querySelector('.modal-back:last-child').textContent)`));
      await btn('취소'); await sleep(200); check('취소하면 지우지 않고 창은 그대로', read(root, '서버만.log') === 'server' && await js(`!!document.querySelector('.sync')`));
      await btn('동기화 시작'); await until(`document.querySelectorAll('.modal-back').length === 2`, 3000); await btn('삭제하고'); await jobsDone(3);
      check('확인하면 지움', read(root, '서버만.log') === null && read(root, '같음.txt') === 'same', await js(`[...Transfers.jobs.values()].map(j => j.name + j.status + j.error)`));
      await sync(); check('다시 비교하면 같음', await js(`/두 폴더가 같습니다/.test(document.querySelector('.sync-sum').textContent) && document.querySelector('.modal-btns').lastChild.disabled`)); await btn('닫기'); await sleep(200);
      // 체크섬
      // 수정 시각은 같고 크기만 다르면 고르게 하고, 덮어쓸 개수를 보여 줌
      put(local, '애매.txt', '내 PC 내용'); put(root, '애매.txt', '서버'); { const at = new Date(Date.now() - 60000); for (const d of [local, root]) fs.utimesSync(path.join(d, '애매.txt'), at, at); }
      await sync(); await js(`document.querySelector('.sync .seg [data-v=down]').click(); true`);
      const sumT = () => js(`document.querySelector('.sync-sum').textContent`);
      check('시각이 같고 크기만 다르면 건너뜀', (await rows())['애매.txt'] === 'skip' && /직접 고를 것 1개/.test(await sumT()) && !/덮어쓰기/.test(await sumT()), [await rows(), await sumT()]); await shot('10a-unsure');
      await js(`(() => { const s = [...document.querySelectorAll('.sync-list .sync-row')].find(r => r.textContent.includes('애매.txt')).querySelector('select'); s.value = 'down'; s.dispatchEvent(new Event('change')); return true; })()`);
      check('고르면 덮어쓰기 개수', /내 PC 파일 덮어쓰기 1개/.test(await sumT()) && !/직접 고를 것/.test(await sumT()), await sumT()); await shot('10b-over');
      await btn('닫기'); await sleep(200); check('닫으면 그대로', read(local, '애매.txt') === '내 PC 내용'); for (const d of [local, root]) fs.rmSync(path.join(d, '애매.txt'));

      put(local, '설정.conf', 'port=8080'); put(root, '설정.conf', 'port=9090'); await sync();
      const note = () => js(`document.querySelector('.sync-note').textContent`);
      check('기본 비교의 한계를 안내', /모두 같으면 같은 파일로/.test(await note()) && /같습니다/.test(await js(`document.querySelector('.sync-sum').textContent`)), await note());
      await js(`(() => { const s = [...document.querySelectorAll('.sync select')].find(x => [...x.options].some(o => o.value === 'hash')); s.value = 'hash'; s.dispatchEvent(new Event('change')); return true; })()`);
      check('체크섬: 크기·시간이 같아도 내용이 다르면 찾음', await until(`[...document.querySelectorAll('.sync-list .sync-row')].some(r => /설정.conf/.test(r.textContent) && /내용만 다름/.test(r.textContent))`) && /체크섬으로 내용을 확인/.test(await note()), await js(`document.querySelector('.sync').textContent`));
      await shot('10-sync-hash'); await btn('닫기'); await sleep(200); fs.rmSync(path.join(local, '설정.conf')); fs.rmSync(path.join(root, '설정.conf'));
      // 서버 → 내 PC + 삭제: 휴지통
      put(local, 'PC찌꺼기.txt', 'x'); await sync();
      await js(`document.querySelector('.sync .seg [data-v=down]').click(); document.querySelector('.sync label.check input').click(); true`);
      await btn('동기화 시작'); await until(`document.querySelectorAll('.modal-back').length === 2`, 3000);
      check('내 PC 삭제는 휴지통이라고 안내', await js(`/휴지통으로 보냅니다/.test(document.querySelector('.modal-back:last-child').textContent)`)); await btn('삭제하고'); await jobsDone(4);
      check('내 PC 파일은 휴지통으로', trashed.join() === 'PC찌꺼기.txt', trashed);
      await js(`Settings.set('theme', 'light'); true`); put(local, 'a.txt', '1'); await sync(); await shot('09-sync-light'); await btn('닫기');
      const errs = await js('window.__errors');
      check('화면 오류 없음', !errs.length, errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); await shot('99-error'); }
    fs.writeFileSync(path.join(OUT, 'log.txt'), log.join('\n'));
    console.log(log.join('\n') + `\n\n실패 ${failed}개`);
    for (const d of [root, local]) fs.rmSync(d, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  });
});
setTimeout(() => { console.log(log.join('\n') + '\n시간 초과'); app.exit(2); }, 100000);
require('../src/main/main.js');
