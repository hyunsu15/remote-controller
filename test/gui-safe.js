'use strict';
/**
 * GUI 점검: 실수로 잃지 않게 — 이름 바꾸기·옮기기 때 같은 이름, 전체 취소, 새 이름 알림, 저장 안 한 스크립트,
 *          어느 서버인지 표시, 사용자 이름 묻기, 도움말에서 설정 찾기, 미리보기 키, 그룹 이름·색, 글자 크기와 목록 폭.
 *   npx electron test/gui-safe.js <출력폴더>
 * 시험 서버(2301~2303)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-safe.js')) || path.join(os.tmpdir(), 'rm-gui-safe');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const put = (d, n, s) => fs.writeFileSync(path.join(d, n), s);
const get = (d, n) => { try { return fs.readFileSync(path.join(d, n), 'utf8'); } catch (_) { return null; } };
for (const [n, s] of [['가.txt', '가\n'], ['나.txt', '나나\n'], ['다.txt', '다다다\n'], ['라.txt', '라라라라\n']]) { put(root, n, s); put(local, n, '내것 ' + s); }
fs.mkdirSync(path.join(root, '폴더')); put(root, '폴더/가.txt', '폴더 안 가\n'); put(root, '폴더/나.txt', '폴더 안 나\n');

const PW = '테스트pw';
for (const p of [2301, 2302, 2303]) startServer(p, 'utf8', root, {});
const P = (id, name, port) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ ...P('a', '운영 웹서버', 2301), group: '운영' }, { ...P('b', '이름 없는 계정', 2302), username: '', passwordEnc: '' }, { ...P('c', 'FTP 서버', 2303), protocol: 'ftp', group: '개발' }] }));
dialog.showMessageBox = async () => ({ response: 0 });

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
    const key = async (keyCode, modifiers) => { win.webContents.focus(); for (const type of ['rawKeyDown', ...(keyCode === 'Return' ? ['char'] : []), 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(250); };
    const clickAt = async (sel, n = 1) => { const [x, y] = await js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x + Math.min(50, r.width / 2), r.y + r.height / 2]; })()`); for (let i = 1; i <= n; i++) for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: i }); await sleep(200); };
    const btn = (t) => js(`(() => { const b = [...document.querySelectorAll('.modal-back:last-child .modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`);
    const modal = () => js(`document.querySelector('.modal-back:last-child .modal-title')?.textContent || ''`);
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.term.ready && App.active.dock.files?.state==='open' && App.active.dock.files.remote.view.length && App.active.dock.files.local.view.length`;
    const top = `document.querySelector('.modal-back:last-child')`;
    const names = () => js(`[...${top}.querySelectorAll('.modal-btns button')].map(b => b.textContent)`);
    const typeIn = (sel, v) => js(`(() => { const i = ${top}.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const err = () => js(`${top}?.querySelector('.field-err')?.textContent || ''`);
    const F = `App.active.dock.files`;
    const pick = (k, a) => js(`(() => { const p = ${F}.${k}; p.sel = new Set(p.view.filter(e => ${JSON.stringify(a)}.includes(e.name)).map(e => e.path)); p.anchor = [...p.sel][0]; p.paintSel(); return p.sel.size; })()`);
    const opened = (t) => until(`document.querySelector('.modal-back:last-child .modal-title')?.textContent.includes('${t}')`);
    const gone = () => until(`!document.querySelector('.modal-back')`);
    const jobs = () => js(`[...Transfers.jobs.values()].map(j => j.name + ':' + j.status + (j.savedAs ? ':' + j.savedAs : ''))`);
    const settled = () => until(`[...Transfers.jobs.values()].every(j => !['running', 'queued'].includes(j.status))`);
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 3`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 800, y: 600 }); await sleep(100);

      await js(`App.goServer(Profiles.byId('a')); true`); await until(both);

      // 어느 서버인지
      check('머리글에 서버 이름과 주소', await js(`${F}.statusEl.textContent.includes('운영 웹서버 · test@127.0.0.1') && App.active.dock.term.status.textContent.includes('운영 웹서버 · test@127.0.0.1')`), await js(`${F}.statusEl.textContent`));
      await pick('remote', ['라.txt']); await js(`${F}.remote.remove(); true`); await opened('영구 삭제');
      check('삭제 창에 서버 이름과 폴더', /"운영 웹서버" 서버의 \/ 에서/.test(await js(`${top}.textContent`)), await js(`${top}.textContent`)); await shot('01-delete'); await btn('취소'); await gone();

      // 이름 바꾸기: 같은 이름이면 창이 그대로 있고 아무것도 덮어쓰지 않는다
      for (const [k, dir, before] of [['remote', root, '나나\n'], ['local', local, '내것 나나\n']]) {
        await pick(k, ['가.txt']); await js(`${F}.${k}.rename(); true`); await opened('이름 바꾸기'); await typeIn('input', '나.txt'); await btn('변경');
        await until(`document.querySelector('.field-err')`);
        check(`${k}: 같은 이름이면 창 안에서 알리고 덮어쓰지 않음`, /같은 이름의 파일이 이미 있습니다/.test(await err()) && get(dir, '나.txt') === before && get(dir, '가.txt') !== null, [await err(), get(dir, '나.txt')]);
        if (k === 'remote') await shot('02-rename');
        await typeIn('input', 'a/b'); await btn('변경'); await sleep(100); check(`${k}: 못 쓰는 글자도 창 안에서`, /쓸 수 없습니다/.test(await err()), await err());
        await typeIn('input', '바뀐.txt'); await btn('변경'); await gone();
        check(`${k}: 다른 이름이면 바뀌고 그 파일이 골라짐`, get(dir, '바뀐.txt') !== null && get(dir, '가.txt') === null && await until(`${F}.${k}.current()?.name === '바뀐.txt'`));
        await pick(k, ['바뀐.txt']); await js(`${F}.${k}.rename(); true`); await opened('이름 바꾸기'); await typeIn('input', '바뀐.TXT'); await btn('변경'); await gone();
        check(`${k}: 대소문자만 바꾸기`, fs.readdirSync(dir).includes('바뀐.TXT'), fs.readdirSync(dir));
        await js(`${F}.${k}.renameTo(${F}.${k}.join(${F}.${k}.cwd, '바뀐.TXT'), ${F}.${k}.join(${F}.${k}.cwd, '가.txt')).then(() => ${F}.${k}.refresh()).then(() => true)`);
      }

      // 같은 패널에서 폴더로 옮기기
      const move = (a) => js(`(() => { const p = ${F}.remote; p.moveInto(p.view.filter(e => ${JSON.stringify(a)}.includes(e.name)), p.join(p.cwd, '폴더')); return true; })()`).then(() => opened('이동')).then(() => btn('이동'));
      await move(['가.txt', '나.txt']); await opened('같은 이름'); let n = await names();
      check('옮길 때 같은 이름이면 묻는다', n[0] === '전체 취소' && n.includes('새 이름으로 (가 (1).txt)') && n.includes('덮어쓰기'), n); await shot('03-move');
      await btn('전체 취소'); await gone(); await sleep(200);
      check('전체 취소: 아무것도 옮기지 않음', get(root, '폴더/가.txt') === '폴더 안 가\n' && get(root, '가.txt') === '가\n' && get(root, '나.txt') === '나나\n');
      await move(['가.txt', '나.txt']); await opened('같은 이름'); await btn('새 이름으로 (가 (1).txt)'); await until(`${top}?.textContent.includes('나 (1).txt')`); await btn('덮어쓰기'); await gone(); await until(`!${F}.remote.view.some(e => e.name === '나.txt')`);
      check('새 이름으로 / 덮어쓰기', get(root, '폴더/가 (1).txt') === '가\n' && get(root, '폴더/가.txt') === '폴더 안 가\n' && get(root, '폴더/나.txt') === '나나\n' && fs.readdirSync(path.join(root, '폴더')).length === 3, fs.readdirSync(path.join(root, '폴더')));
      put(root, '가.txt', '가\n'); put(root, '나.txt', '나나\n'); await js(`${F}.remote.refresh().then(() => true)`);

      // 여러 개 받기: 전체 취소 / 새 이름
      const down = async (a) => { await js(`document.querySelector('#btnXferClear').click(); true`); await pick('remote', a); await js(`${F}.remote.xferBtn.click(); true`); };
      for (const x of ['나.txt', '다.txt', '라.txt']) fs.rmSync(path.join(local, x), { force: true });
      await js(`${F}.local.refresh().then(() => true)`);
      await down(['가.txt', '나.txt', '다.txt', '라.txt']); await opened('같은 이름'); n = await names();
      check('여러 개면 [전체 취소]', n[0] === '전체 취소', n); await shot('04-conflict'); await btn('전체 취소'); await settled();
      check('전체 취소: 기다리던 것까지 멈춤', (await jobs()).every((x) => /:cancelled$/.test(x)) && !get(local, '나.txt') && !get(local, '다.txt') && !get(local, '라.txt'), await jobs());
      await down(['가.txt', '나.txt']); await opened('같은 이름'); await js(`document.querySelector('#toasts').innerHTML = ''; api.call('xfer:cancel', [...Transfers.jobs.values()].find(j => j.name === '가.txt').id).then(() => true)`); await until(`[...Transfers.jobs.values()].some(j => j.status === 'done')`); await settled();
      check('목록의 ✕ 는 그것 하나만', (await jobs()).sort().join() === ['가.txt:cancelled', '나.txt:done'].join(), await jobs());
      while (await modal()) await key('Escape');
      await js(`document.querySelector('#toasts').innerHTML = ''; true`); await down(['가.txt']); await opened('같은 이름'); n = await names(); check('하나면 [작업 취소]', n[0] === '작업 취소' && n[1] === '새 이름으로 (가 (1).txt)', n);
      await btn('새 이름으로 (가 (1).txt)'); await until(`document.querySelector('.toast.ok')`);
      check('바뀐 이름을 알림과 전송 줄에 보임', get(local, '가 (1).txt') === '가\n' && /가\.txt → 가 \(1\)\.txt/.test(await js(`document.querySelector('#toasts').textContent`)) && /가 \(1\)\.txt/.test(await js(`document.querySelector('#xferSummary').textContent`)), await js(`document.querySelector('#toasts').textContent + document.querySelector('#xferSummary').textContent`)); await shot('05-newname');

      // 고른 패널만 파랗게
      await pick('local', ['가.txt']); await pick('remote', ['가.txt']); await js(`${F}.local.listEl.focus(); true`); await sleep(100);
      const bg = () => js(`['local', 'remote'].map(k => getComputedStyle(${F}[k].listEl.querySelector('.frow.sel')).backgroundColor)`);
      const b1 = await bg(); await js(`${F}.remote.listEl.focus(); true`); const b2 = await bg();
      check('쓰지 않는 쪽 패널의 고른 줄은 회색', b1[0] !== b1[1] && b1[0] === b2[1] && b1[1] === b2[0], [b1, b2]); await shot('06-panes');

      // 미리보기: 바로 ← → · Space
      await pick('remote', ['가.txt']); await js(`${F}.remote.listEl.focus(); Preview.openFromPane(${F}.remote, ${F}.remote.current()); true`); await until(`document.querySelector('.pv-text')`); await sleep(100);
      const enc0 = await js(`document.querySelector('.pv-enc').value`); await key('Right');
      check('→ 는 다음 파일 (인코딩은 그대로)', await until(`document.querySelector('.pv-name').textContent === '나.txt'`) && await js(`document.querySelector('.pv-enc').value`) === enc0, await js(`document.querySelector('.pv-name').textContent`));
      await key('Space'); check('Space 로 닫힘', !(await modal()));

      // 스크립트: 저장하지 않은 내용
      await js(`(async () => { for (const n of ['하나', '둘']) await api.call('scripts:save', { name: n, kind: 'remote', content: 'echo ' + n, targets: [] }); App.openScripts(); return true; })()`); await until(`[...document.querySelectorAll('.sc-name')].some(x => x.textContent === '둘')`); const cnt = await js(`document.querySelectorAll('.sc-item').length`);
      const S = `App.active`, row = (t) => js(`[...document.querySelectorAll('.sc-item')].find(r => r.querySelector('.sc-name').textContent === '${t}').click(); true`);
      const text = () => js(`${S}.editor.querySelector('textarea').value`), edit = (v) => js(`(() => { const t = ${S}.editor.querySelector('textarea'); t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      const dirty = () => js(`[...document.querySelectorAll('.sc-item')].filter(r => r.querySelector('.sc-dirty').offsetParent).map(r => r.querySelector('.sc-name').textContent).join()`);
      await row('하나'); await sleep(150); check('열기만 하면 ● 없음', await dirty() === '' && await text() === 'echo 하나', [await dirty(), await text()]);
      await edit('echo 고침'); check('고치면 그 줄에 ●', await dirty() === '하나', await dirty());
      await row('하나'); await sleep(100); check('같은 줄을 다시 눌러도 그대로', await text() === 'echo 고침' && !(await modal()));
      await row('둘'); await opened('저장하지 않은'); check('옮길 때 묻는다', (await names()).join() === '계속 편집,버리기,저장하고 이동', await names()); await shot('07-script');
      await btn('계속 편집'); await gone(); check('계속 편집', await text() === 'echo 고침' && await dirty() === '하나');
      await row('둘'); await opened('저장하지 않은'); await btn('버리기'); await until(`${S}.cur.name === '둘'`); await row('하나'); await until(`${S}.cur.name === '하나'`); check('버리기: 원래 내용', await text() === 'echo 하나' && await dirty() === '', await text());
      await edit('echo 저장'); await row('둘'); await opened('저장하지 않은'); await btn('저장하고 이동'); await until(`${S}.cur.name === '둘'`); await row('하나'); await until(`${S}.cur.name === '하나'`); check('저장하고 이동', await text() === 'echo 저장' && await dirty() === '', await text());
      await js(`${S}.newScript('remote').then(() => true)`); await edit('echo 새것'); await js(`${S}.save(true).then(() => ${S}.save(true)).then(() => true)`); check('새 스크립트를 두 번 저장해도 하나', await js(`document.querySelectorAll('.sc-item').length`) === cnt + 1 && await dirty() === '', await js(`document.querySelectorAll('.sc-item').length`));
      await edit('echo 지울 것'); await js(`(() => { ${S}.remove(${S}.cur); return true; })()`); await opened('스크립트 삭제'); await btn('삭제'); await gone(); await sleep(200); check('고치던 스크립트를 지우면 저장할지 묻지 않음', !(await modal()) && await js(`document.querySelectorAll('.sc-item').length`) === cnt && await dirty() === '', await modal());
      await edit('echo 닫기 전'); await js(`App.closeTab(App.active); true`); await opened('저장하지 않은'); await btn('계속 편집'); await gone(); check('탭을 닫을 때도 묻는다', await js(`App.active.kind`) === 'scripts' && await text() === 'echo 닫기 전');
      await js(`App.closeTab(App.active); true`); await opened('저장하지 않은'); await btn('버리기'); await until(`!App.tabs.some(t => t.kind === 'scripts')`);

      // 이름·색을 고치면 열린 탭도
      await js(`api.call('profiles:save', { id: 'a', name: '새 이름', color: '#ff0000' }).then(() => Profiles.reload()).then(() => true)`);
      const tab = () => js(`(() => { const t = App.tabs.find(t => t.profile?.id === 'a'); return [t.titleEl.textContent, t.colorEl.style.background, t.dock.files.statusEl.textContent]; })()`); let t = await tab();
      check('서버 이름을 바꾸면 탭·색·머리글도 바뀜', t[0] === '새 이름' && t[1] === 'rgb(255, 0, 0)' && t[2].includes('새 이름 · '), t);
      await js(`(() => { const t = App.tabs.find(t => t.profile?.id === 'a'); t.origTitle = t.title; t.title = '내가 정한 이름'; t.titleEl.textContent = t.title; return api.call('profiles:save', { id: 'a', name: '운영 웹서버' }).then(() => Profiles.reload()).then(() => true); })()`); t = await tab(); check('직접 바꾼 탭 이름은 그대로', t[0] === '내가 정한 이름', t);

      // 사용자 이름이 비어 있으면 함께 묻는다
      await js(`App.goServer(Profiles.byId('b')); true`); await opened('로그인'); await shot('08-login'); await btn('연결'); check('비우면 알려 줌', /사용자 이름/.test(await err()), await err());
      await typeIn('input:not([type=password])', 'test'); await typeIn('input[type=password]', '틀린것'); await btn('연결'); await opened('인증 실패');
      check('실패 창에도 사용자 이름', await js(`${top}.querySelector('input:not([type=password]):not([type=checkbox])').value`) === 'test'); await shot('09-retry');
      await typeIn('input[type=password]', PW); await btn('다시 연결'); check('이어서 터미널·파일 모두 연결', await until(both), await modal()); await sleep(200);
      check('접속되면 사용자 이름을 저장', await js(`Profiles.byId('b').username`) === 'test' && await js(`App.tabsOf(Profiles.byId('b')).length`) === 1 && (await js(`${F}.statusEl.textContent`)).includes('test@'), await js(`${F}.statusEl.textContent`));

      // ▾ 메뉴 · 그룹
      const menu = () => js(`[...document.querySelectorAll('#ctxMenu .ctx-item > span:first-child')].map(x => x.textContent)`);
      await js(`Profiles.select('c'); document.querySelector('.profile[data-id="c"] .more').click(); true`); await sleep(100); let m = await menu(); check('▾ 메뉴에 편집·복제·삭제', ['편집', '복제', '삭제'].every((x) => m.includes(x)), m); await shot('10-more'); await key('Escape'); await js(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`);
      await js(`[...document.querySelectorAll('.group-head')].find(g => g.textContent.includes('운영')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 120 })); true`); await sleep(100); m = await menu(); check('그룹 우클릭 메뉴', m[0] === '그룹 이름 바꾸기…', m);
      await js(`document.querySelector('#ctxMenu .ctx-item').click(); true`); await opened('그룹 이름'); await typeIn('input', '실서버'); await btn('확인'); check('그룹 이름 바꾸기', await until(`Profiles.byId('a').group === '실서버'`) && await js(`[...document.querySelectorAll('.group-head')].some(g => g.textContent.includes('실서버'))`));
      await js(`Profiles.edit(null); true`); await opened('새 서버'); const col = () => js(`${top}.querySelector('input[type=color]').value`); const c0 = await col(); await js(`(() => { window.__g = ${top}.querySelector('input[list=groupList]'); return true; })()`); const grp = async (v) => { await js(`__g.value = '${v}'; __g.dispatchEvent(new Event('input', { bubbles: true })); true`); return col(); };
      const c1 = await grp('실서버'), c2 = await grp('처음 보는 그룹'); check('새 서버 색: 같은 그룹은 그 색, 새 그룹은 다른 색', c1 === '#ff0000' && c2 !== c0 && c2 !== c1, [c0, c1, c2]); await btn('취소'); if (await modal()) await btn('버리고 닫기'); await gone();

      // 도움말에서 설정 찾기, 설정 창 높이
      await js(`Help.open(); true`); await opened('도움말'); await typeIn('.help-find', '글자 크기'); check('도움말에서 설정 항목을 찾음', (await js(`${top}.querySelector('.help-set').textContent`)).includes('화면 › 화면 글자 크기'), await js(`${top}.querySelector('.help-set').textContent`)); await shot('11-help');
      await typeIn('.help-find', '붙여넣기 전에'); await js(`${top}.querySelector('.help-set button').click(); true`); check('[설정 열기] 는 그 탭의 그 줄로', await opened('환경 설정') && await js(`document.querySelectorAll('.modal-back').length === 1 && !!${top}.querySelector('.form-row.found').offsetParent && ${top}.querySelector('.found').textContent.includes('붙여넣기 전에')`)); await shot('12-settings');
      const hs = []; for (const k of ['view', 'files', 'term', 'security']) { await js(`${top}.querySelector('.set-tabs [data-k=${k}]').click(); true`); hs.push(await js(`${top}.querySelector('.modal').offsetHeight`)); } check('설정 창 높이가 탭마다 같음', new Set(hs).size === 1, hs); await btn('취소'); await gone();

      // 글자를 키우면 서버 목록 폭도
      const w0 = await js(`document.querySelector('#sidebar').offsetWidth`); await js(`Settings.set('uiFontSize', 16); Settings.apply(); Profiles.select('a'); true`); await sleep(200);
      check('글자 16px: 목록이 넓어져 고른 서버 이름이 다 보임', await js(`(() => { const x = document.querySelector('.profile.selected .pname'); return x.textContent === '운영 웹서버' && x.scrollWidth <= x.clientWidth; })()`) && await js(`document.querySelector('#sidebar').offsetWidth`) > w0, [w0, await js(`document.querySelector('#sidebar').offsetWidth`)]); await shot('13-font16');
      win.setSize(900, 600); await sleep(300); await shot('14-small');
      check('좁은 창·큰 글자에서도 더보기 버튼이 보이고 이름은 줄여 표시', await js(`[...document.querySelectorAll('.tabview.active .more-btn')].filter(b => b.offsetParent).every(b => b.getBoundingClientRect().right <= innerWidth)`));

      const errs = await js(`JSON.stringify(__errors)`);
      check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await shot('99-error'); } catch (_) {} }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    console.log(log.join('\n'));
    for (const d of [root, local]) fs.rmSync(d, { recursive: true, force: true });
    win.destroy();
    app.exit(failed ? 1 : 0);
  });
});

require('../src/main/main.js');
