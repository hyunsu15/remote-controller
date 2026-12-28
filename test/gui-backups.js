'use strict';
/**
 * GUI 점검: 서버 파일의 이전 버전. 목록·비교(UTF-8/EUC-KR, 글자 아닌 파일)·되돌리기·내 PC 에 저장, 지운 파일 찾기와 한꺼번에 되돌리기,
 *          지우기 전 안내, 보관하지 못했을 때(고치기·전송·삭제·옮기기)의 물음, 보관 중 취소, 설정의 켜기/끄기와 모두 지우기, 창 배치.
 *   npx electron test/gui-backups.js <출력폴더>
 * 시험 서버(2475, 2476)와 폴더를 스스로 만들어 쓴다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog, shell } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const iconv = require('iconv-lite');
const { startServer } = require('./sftp-server');
const { BackupStore } = require('../src/main/backups');
const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-backups.js')) || path.join(os.tmpdir(), 'rm-gui-backups');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), root2 = mk('rm-root2-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const put = (d, rel, x) => { const p = path.join(d, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, x); const t = new Date(Date.now() - 3600000); fs.utimesSync(p, t, t); };
const get = (d, rel) => { try { return fs.readFileSync(path.join(d, rel), 'utf8'); } catch (_) { return null; } };
put(root, '설정 파일.conf', 'port=1\n이름=가\n'); put(root, '사진.bin', Buffer.from([1, 0, 2, 3])); put(root, '옛글.txt', iconv.encode('한글 내용\n', 'cp949'));
put(root, '홀로.txt', '하나'); put(root, '지울폴더/하위/가.txt', '가 내용'); put(root, '지울폴더/나.txt', '나 내용'); put(root, '대상/옮김.txt', '원래 있던 것'); put(root, '옮김.txt', '옮겨 온 것');
put(root, '큰것.bin', Buffer.alloc(80 * 1024 * 1024, 5)); put(local, '큰것.bin', 'small');
put(local, '설정 파일.conf', 'port=9\n이름=가\n'); put(local, '사진.bin', Buffer.from([9, 0, 9]));
put(root2, '보냄.txt', '두 번째 서버');
startServer(2475, 'utf8', root, {}); startServer(2476, 'utf8', root2, {});
const prof = (id, name, port) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [prof('a', '시험 서버', 2475), prof('b', '받는 서버', 2476)] }));
const opened = []; let saveTo = null, saveName = '';
shell.openPath = async (p) => { opened.push(p); return ''; };
dialog.showMessageBox = async () => ({ response: 0 });
dialog.showSaveDialog = async (_w, o) => { saveName = o.defaultPath; return saveTo ? { canceled: false, filePath: saveTo } : { canceled: true }; };
// 보관 실패 흉내: broken 에 맞는 경로만
let broken = null, store = null;
const real = BackupStore.prototype.capture;
BackupStore.prototype.capture = function (f, p, i) { store = this; if (broken && broken.test(p)) return Promise.reject(new Error('디스크가 꽉 찼습니다')); return real.call(this, f, p, i); };

const log = []; let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(40); } return false; };

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = (c, ms) => wait(() => js(`!!(${c})`), ms);
    const shot = async (n) => { await sleep(200); try { fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) {} };
    const F = `App.active.dock.files`, TOP = `document.querySelector('.modal-back:last-child')`;
    const title = () => js(`${TOP}?.querySelector('.modal-title').textContent || ''`);
    const body = () => js(`${TOP}?.querySelector('.modal-body').textContent || ''`);
    const titled = (re, ms) => until(`${re}.test(${TOP}?.querySelector('.modal-title').textContent || '')`, ms);
    const focus = () => js(`document.activeElement.textContent`);
    const btn = async (t) => { const ok = await js(`(() => { const b = [...(${TOP}?.querySelectorAll('.modal-btns button') || [])].find(b => b.textContent === ${JSON.stringify(t)}); if (b) b.click(); return !!b; })()`); if (!ok) throw new Error(`단추 없음: ${t} (${await title()})`); await sleep(120); };
    const closeAll = async () => { for (let i = 0; i < 6 && await title(); i++) { await js(`${TOP}.querySelector('.modal-btns button').click(); true`); await sleep(80); } };
    const toasts = () => js(`document.querySelector('#toasts').textContent`), clear = () => js(`document.querySelector('#toasts').innerHTML = ''; true`);
    const refresh = () => js(`${F}.remote.refresh().then(() => true)`);
    const sel = (names) => js(`(() => { const p = ${F}.remote; p.sel = new Set(p.entries.filter(e => ${JSON.stringify(names)}.includes(e.name)).map(e => e.path)); p.paintSel(); return p.sel.size; })()`);
    const menu = (name) => js(`(() => { const p = ${F}.remote, row = ${name ? `[...p.listEl.querySelectorAll('.fname')].find(x => x.textContent === ${JSON.stringify(name)})` : 'p.listEl'}; row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 200 })); return [...document.querySelectorAll('#ctxMenu > .ctx-item > span:first-child')].map(x => x.textContent); })()`);
    const pick = (t) => js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].filter(x => x.firstChild.textContent.includes(${JSON.stringify(t)})).pop().click(); true`);
    const rows = () => js(`[...${TOP}.querySelectorAll('.bak-row')].map(r => [...r.children].slice(0, -1).map(x => x.textContent))`);
    const act = (i, t) => js(`[...[...${TOP}.querySelectorAll('.bak-row')][${i}].querySelectorAll('.bak-act button')].find(b => b.textContent.startsWith(${JSON.stringify(t)})).click(); true`);
    const versions = async (name, n) => { await refresh(); await menu(name); await pick('이전 버전'); await titled('/^이전 버전 —/'); await until(`${TOP}.querySelectorAll('.bak-row').length === ${n} && !/읽는 중/.test(${TOP}.textContent)`, 4000); };
    const gone = async () => { await refresh(); await menu(null); await pick('지운 파일'); await until(`/파일 \\d+개/.test(${TOP}?.querySelector('.sync-sum')?.textContent || '')`); };
    /** 창이 화면 안에 있고, 줄이 가로로 넘치지 않고, 단추가 줄·창 밖으로 잘리거나 두 줄이 되지 않는지 */
    const fits = () => js(`(() => { const m = ${TOP}.querySelector('.modal'), r = m.getBoundingClientRect(), bad = [];
      if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) bad.push('창이 화면 밖');
      for (const l of m.querySelectorAll('.bak-list')) if (l.scrollWidth > l.clientWidth) bad.push('목록 가로 넘침');
      for (const b of m.querySelectorAll('button')) { const q = b.getBoundingClientRect(); if (!q.width) continue; if (q.left < r.left || q.right > r.right || b.scrollWidth > b.clientWidth + 1 || q.height > 40) bad.push('단추: ' + b.textContent); }
      return bad.join(); })()`);
    const send = (names) => js(`(() => { ${F}.transfer('up', ${F}.local.entries.filter(e => ${JSON.stringify(names)}.includes(e.name)), '/'); return true; })()`);
    const idle = () => until(`!Transfers.activeJobs.length && !Transfers.retrying`, 20000);
    const see = (id) => js(`(() => { const b = document.querySelector('${id}'); return b && b.offsetParent ? b.textContent : ''; })()`);
    const both = `App.active?.dock?.files?.state==='open' && App.active.dock.files.remote.view.length && App.active.dock.files.local.entries.length`;
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 2`);
      await js(`localStorage.setItem('relayNoAsk', '1'); App.goServer(Profiles.byId('a')); true`); await until(both, 15000); await js(`document.querySelector('.srv-tip button')?.click(); true`); await sleep(300);

      // 고치기 전 내용
      await versions('설정 파일.conf', 0); check('보관한 것이 없으면 안내', /보관한 이전 버전이 없습니다/.test(await body()), await body()); await btn('닫기');
      const edit = async (re) => { const n = opened.length; await js(`${F}.editRemote(${F}.remote.view.find(e => ${re}.test(e.name))); true`); await wait(() => opened.length > n); await sleep(200); return opened[opened.length - 1]; };
      const l = await edit('/설정/'); fs.writeFileSync(l, 'port=2\n이름=가\n'); check('저장하면 올라감', await wait(() => get(root, '설정 파일.conf') === 'port=2\n이름=가\n')); await sleep(400);
      await versions('설정 파일.conf', 1); let r = await rows();
      check('이전 버전 목록: 시각·까닭·크기·지워지는 날', /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(r[0][0]) && r[0][1] === '고치기 전' && r[0][2] === '18 B' && r[0][3] === '30일 뒤 지움', r);
      check('지금 서버 파일 정보', /지금 서버 파일: 18 B/.test(await body()), await body()); check('목록 창 배치', !(await fits()), await fits()); await shot('01-versions');

      // 비교: 목록을 보는 동안 바뀌어도 지금 내용으로
      put(root, '설정 파일.conf', 'port=3\n이름=가\n그사이 추가\n'); await act(0, '비교'); await titled('/^비교 —/');
      const diff = () => js(`(() => { const [right, left] = [...${TOP}.querySelectorAll('.CodeMirror')].map(x => x.CodeMirror.getValue()).sort((a) => /그사이/.test(a) ? -1 : 1); return [right, left]; })()`);
      check('비교: 지금 서버 내용을 새로 읽음', (await diff())[0].includes('그사이 추가') && (await diff())[1] === 'port=1\n이름=가\n', await diff());
      check('비교: 이름표', await js(`[...${TOP}.querySelectorAll('.diff-label')].map(x => x.textContent).join('|')`).then((x) => /^이전 버전 · .*18 B.*\|지금 서버 파일 · /.test(x)));
      check('비교 창 배치', !(await fits()), await fits()); await shot('02-diff');
      await btn('이 버전으로 되돌리기'); check('되돌리기 전에 확인', await titled('/되돌리기$/') && /port|지금 서버에 있는 내용도 먼저 보관/.test(await body()), await body());
      await btn('취소'); check('취소하면 그대로', /그사이/.test(get(root, '설정 파일.conf')));
      await act(0, '되돌리기'); await titled('/되돌리기$/'); await btn('되돌리기'); check('되돌림', await wait(() => get(root, '설정 파일.conf') === 'port=1\n이름=가\n'), get(root, '설정 파일.conf'));
      check('목록이 새로 그려지고 되돌리기 전 내용도 남음', await until(`${TOP}.querySelectorAll('.bak-row').length === 2`) && (await rows())[0][1] === '되돌리기 전', await rows());
      check('서버 목록도 새로고침', await until(`${F}.remote.entries.find(e => /설정/.test(e.name)).size === 18`, 4000));

      // 내 PC 에 저장
      await act(0, '내 PC'); await wait(() => saveName); check('저장할 이름: 시각을 붙이고 확장자 유지', /^설정 파일 \(\d{4}-\d\d-\d\d \d{4}\)\.conf$/.test(saveName), saveName);
      saveTo = path.join(local, '받은 것.conf'); await act(0, '내 PC'); check('내 PC 에 저장', await wait(() => /그사이 추가/.test(get(local, '받은 것.conf') || ''))); await closeAll();

      // 업로드로 덮어쓰기, 글자가 아닌 파일, 인코딩만 다른 파일
      await js(`api.call('xfer:policy', 'overwrite')`); await send(['설정 파일.conf', '사진.bin']); await sleep(100); await idle();
      await versions('사진.bin', 1); await act(0, '비교'); await titled('/^비교 —/'); check('글자 파일이 아니면 크기와 같은지만', /글자 파일이 아니라서/.test(await body()) && /내용이 다릅니다/.test(await body()) && !(await fits()), [await body(), await fits()]); await closeAll();
      await js(`${F}.remote.view.length`); const l2 = await edit('/옛글/'); fs.writeFileSync(l2, '한글 내용\n'); await wait(() => get(root, '옛글.txt') === '한글 내용\n'); await sleep(300);
      await versions('옛글.txt', 1); await act(0, '비교'); await titled('/^비교 —/'); check('EUC-KR 도 읽어서 견주고, 인코딩만 다르다고 알림', /내용이 같습니다/.test(await body()) && /파일 인코딩만 다릅니다 \(EUC-KR → UTF-8\)/.test(await body()), await body()); await closeAll();

      // 고치기: 보관하지 못하면 물음
      broken = /설정/; await clear(); await refresh(); const l3 = await edit('/설정/'); fs.writeFileSync(l3, 'port=5\n');
      check('보관하지 못하면 올릴지 물음, 기본은 올리지 않기', await titled('/보관하지 못했습니다/') && /꽉 찼/.test(await body()) && await focus() === '올리지 않기', [await body(), await focus()]); await shot('03-ask-edit');
      const before = get(root, '설정 파일.conf'); await btn('올리지 않기'); await sleep(300); check('올리지 않으면 서버는 그대로', get(root, '설정 파일.conf') === before);
      fs.writeFileSync(l3, 'port=6\n'); await titled('/보관하지 못했습니다/'); await btn('보관하지 않고 올리기'); check('골랐을 때만 올라감', await wait(() => get(root, '설정 파일.conf') === 'port=6\n')); await sleep(300);

      // 전송: 보관하지 못하면 실패, 보관하지 않고 다시 시도
      await js(`document.querySelector('#btnXferClear').click(); true`); await sleep(150); await send(['설정 파일.conf']); await sleep(100); await idle();
      check('전송은 실패로 남고 까닭이 보임', /덮어쓰지 않았습니다.*꽉 찼/.test(await js(`document.querySelector('#xferSummary').textContent`)) && get(root, '설정 파일.conf') === 'port=6\n', await js(`document.querySelector('#xferSummary').textContent`));
      check('한 줄에 "보관하지 않고 다시 시도"', await see('#btnXferNoBak') === '보관하지 않고 다시 시도', await see('#btnXferNoBak')); await clear();
      const inside = (s) => js(`(() => { const p = document.querySelector('#xferPanel').getBoundingClientRect(); return [...document.querySelectorAll('${s}')].filter(b => b.offsetParent).filter(b => { const q = b.getBoundingClientRect(); return q.right > p.right || q.bottom > p.bottom + 1 || b.scrollWidth > b.clientWidth + 1 || q.height > 34; }).map(b => b.textContent).join(); })()`);
      check('한 줄 단추가 잘리지 않음', !(await inside('#xferPanel .xfer-head button')), await inside('#xferPanel .xfer-head button'));
      await js(`Transfers.byUser(true); true`); await sleep(150);
      const rowBtn = () => js(`[...document.querySelectorAll('.xrow.error .xact button')].map(b => b.textContent).join()`);
      check('펼친 목록에도 두 단추', await rowBtn() === '다시 시도,보관하지 않고', await rowBtn()); check('펼친 목록 단추가 잘리지 않음', !(await inside('.xrow .xact button')), await inside('.xrow .xact button')); await shot('04-xfer-list');
      await js(`Transfers.byUser(false); document.querySelector('#btnXferNoBak').click(); true`); check('누르면 보관하지 않고 올림', await wait(() => get(root, '설정 파일.conf') === 'port=9\n이름=가\n')); await idle(); check('성공하면 단추가 사라짐', !(await see('#btnXferNoBak'))); broken = null;

      // 보관하는 중에 취소
      await js(`window.__bak = false; api.on('xfer:update', (j) => { if (j.backing && /%/.test(j.current)) { window.__bak = window.__bak || document.querySelector('#xferSummary').textContent || '…'; api.call('xfer:cancel', j.id); } }); true`);
      await send(['큰것.bin']); await until(`window.__bak`, 10000); await idle(); await sleep(1300);
      check('진행 줄에 보관 중이라고 나옴', /이전 내용 보관 중/.test(await js(`String(window.__bak)`)), await js(`String(window.__bak)`));
      check('보관하는 중에 취소하면 서버는 그대로, 임시 파일 없음', fs.statSync(path.join(root, '큰것.bin')).size === 80 * 1024 * 1024 && !fs.readdirSync(store.dir).some((n) => n.startsWith('tmp-')) && !store.list({ path: '/큰것.bin' }).length, fs.readdirSync(store.dir));

      // 옮기며 덮어쓰기
      await refresh(); broken = /옮김/;
      const move = () => js(`(() => { const p = ${F}.remote; p.moveInto(p.entries.filter(e => e.name === '옮김.txt'), '/대상'); return true; })()`);
      await move(); await titled('/^이동$/'); await btn('이동'); await titled('/같은 이름/'); await btn('덮어쓰기'); check('옮기기: 보관하지 못하면 물음', await titled('/보관하지 못했습니다/') && await focus() === '옮기지 않기', await focus());
      await btn('옮기지 않기'); await sleep(300); check('옮기지 않음', get(root, '대상/옮김.txt') === '원래 있던 것' && get(root, '옮김.txt') === '옮겨 온 것'); broken = null;
      await move(); await titled('/^이동$/'); await btn('이동'); await titled('/같은 이름/'); await btn('덮어쓰기'); check('옮기며 덮어씀', await wait(() => get(root, '대상/옮김.txt') === '옮겨 온 것') && store.list({ path: '/대상/옮김.txt' })[0].reason === 'move');

      // 지우기: 안내, 보관하지 못했을 때, 폴더째 되돌리기
      await refresh(); await sel(['홀로.txt', '지울폴더']); await js(`${F}.remote.remove(); true`); await titled('/영구 삭제/');
      check('지우기 전에 무엇이 보관되는지 알림', /30일 동안 보관합니다 \(폴더 안의 파일 2개/.test(await body()) && !/되돌릴 수 없습니다/.test(await body()) && await focus() === '취소', [await body(), await focus()]); await shot('05-delete');
      broken = /나\.txt/; await btn('영구 삭제'); check('보관하지 못한 것은 지우지 않고 물음', await titled('/보관하지 못했습니다/') && /^1개는.*지울폴더/s.test(await body()) && await focus() === '그대로 두기', [await body(), await focus()]);
      await btn('그대로 두기'); await sleep(300); check('나머지만 지워짐', get(root, '홀로.txt') === null && get(root, '지울폴더/나.txt') === '나 내용'); broken = null;
      await refresh(); await sel(['지울폴더']); await js(`${F}.remote.remove(); true`); await titled('/영구 삭제/'); await btn('영구 삭제'); check('폴더를 지움', await wait(() => !fs.existsSync(path.join(root, '지울폴더'))));
      await sleep(300); await gone(); r = await rows();
      check('지운 파일 목록 (폴더째 지운 것도)', r.map((x) => x[0]).sort().join() === '지울폴더/나.txt,지울폴더/하위/가.txt,홀로.txt' && r.every((x) => x[1] === '지워짐' && /삭제 전/.test(x[2])), r);
      check('지운 파일 창 배치', !(await fits()), await fits()); await shot('06-deleted');
      win.setSize(900, 620); await sleep(300); check('작은 창에서도 넘치지 않음', !(await fits()), await fits()); await shot('07-deleted-small'); win.setSize(1280, 800); await sleep(200);
      await js(`(() => { const i = ${TOP}.querySelector('.filter-input'); i.value = '지울폴더'; i.dispatchEvent(new Event('input')); return true; })()`);
      check('거르면 단추의 개수도 바뀜', await js(`[...${TOP}.querySelectorAll('.sync-opts button')][0].textContent`) === '지운 파일 모두 되돌리기 (2개)');
      await js(`[...${TOP}.querySelectorAll('.sync-opts button')][0].click(); true`); await titled('/^지운 파일 되돌리기/'); await btn('되돌리기');
      check('폴더째 한꺼번에 되돌림', await wait(() => get(root, '지울폴더/하위/가.txt') === '가 내용' && get(root, '지울폴더/나.txt') === '나 내용')); await until(`/지운 파일 0개/.test(${TOP}.querySelector('.sync-sum').textContent)`);
      await js(`(() => { const c = ${TOP}.querySelector('input[type=checkbox]'); c.click(); const i = ${TOP}.querySelector('.filter-input'); i.value = ''; i.dispatchEvent(new Event('input')); return true; })()`); r = await rows();
      check('"지운 파일만"을 끄면 서버에 있는 것도', r.some((x) => x[0] === '설정 파일.conf' && x[1] === '서버에 있음') && r.some((x) => x[0] === '홀로.txt' && x[1] === '지워짐'), r); await closeAll();

      // 서버 간 전송
      await js(`App.goServer(Profiles.byId('b')); true`); await until(`App.active.profile?.id === 'b' || App.tabs.length === 2`); await until(both, 15000); await sleep(300); put(root, '보냄.txt', '첫 서버');
      await js(`(async () => { const [a, b] = [...FilesTabs.values()]; await a.remote.refresh(); await b.relayFrom(a, a.remote.entries.filter(e => e.name === '보냄.txt'), '/'); return true; })()`); await sleep(100); await idle();
      check('서버 간 전송도 받는 쪽 원래 내용을 보관', get(root2, '보냄.txt') === '첫 서버' && store.list({ path: '/보냄.txt' }).length === 1 && store.list({ path: '/보냄.txt' })[0].serverName === '받는 서버', store.list({ path: '/보냄.txt' }));
      await versions('보냄.txt', 1); check('이전 버전은 그 서버 것만', (await rows())[0][1] === '업로드로 덮어쓰기 전'); await closeAll();

      // 폴더 동기화의 삭제 확인
      const note = await js(`Backups.syncNote([10, 200 * 1024 * 1024])`); check('동기화 삭제 안내', /30일 동안 보관합니다/.test(note) && /넘는 파일 1개는 보관하지 않아/.test(note), note);

      // 설정
      const settings = async () => { await js(`Settings.open(); true`); await titled('/환경 설정/'); await js(`[...${TOP}.querySelectorAll('.set-tabs button')].find(b => b.dataset.k === 'files').click(); true`); await until(`!${TOP}.querySelector('.bak-use').textContent.startsWith('…')`); await js(`${TOP}.querySelector('.bak-use').scrollIntoView({ block: 'center' }); true`); };
      const sw = `[...${TOP}.querySelectorAll('.form-row')].find(x => /이전 버전 보관/.test(x.textContent))`;
      await settings(); const n = store.settings().count;
      check('설정: 처음에는 켜져 있고 쓰는 양이 보임', await js(`${sw}.querySelector('input').checked`) && (await js(`${sw}.querySelector('.bak-use').textContent`)).startsWith(`지금 ${n}개, `), await js(`${sw}.textContent`));
      check('설정: 30일·이 PC·배포 스크립트 안내', /이 PC 에 암호화해서 30일/.test(await js(`${sw}.textContent`)) && /배포 스크립트는 .*항상 보관/.test(await js(`${sw}.textContent`))); check('설정 창 배치', !(await fits()), await fits()); await shot('08-settings');
      await js(`${sw}.querySelector('input').click(); true`); await btn('저장'); check('끄면 바로 저장되고 이미 있는 것은 남음', await wait(() => !store.settings().enabled) && store.settings().count === n);
      await refresh(); await sel(['보냄.txt']); await js(`${F}.remote.remove(); true`); await titled('/영구 삭제/'); check('끄면 되돌릴 수 없다고 알림', /되돌릴 수 없습니다\. \(이전 버전 보관이 꺼져/.test(await body()), await body()); await btn('영구 삭제'); await wait(() => get(root2, '보냄.txt') === null); check('끄면 보관하지 않음', store.settings().count === n);
      await settings(); check('다시 열면 꺼져 있음', !(await js(`${sw}.querySelector('input').checked`))); await js(`${sw}.querySelector('input').click(); true`); await js(`${sw}.querySelector('button').click(); true`); check('모두 지우기는 확인하고', await titled('/모두 지우기/') && await focus() === '취소', await focus());
      await btn('모두 지우기'); check('모두 지움', await wait(() => !store.settings().count) && await until(`/보관한 것 없음/.test(${sw}.textContent) && ${sw}.querySelector('button').disabled`)); check('내용 파일도 지워짐', !fs.readdirSync(store.dir).some((x) => x.endsWith('.bin')));
      await btn('저장'); check('다시 켜짐', await wait(() => store.settings().enabled));
      const errs = await js(`JSON.stringify(__errors)`); check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); await shot('99-error'); }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n'); console.log(log.join('\n'));
    for (const d of [root, root2, local]) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (_) {} } // 끊긴 전송이 아직 쥐고 있을 수 있음
    win.destroy(); app.exit(failed ? 1 : 0);
  });
});
setTimeout(() => { console.log(log.join('\n') + '\n시간 초과'); app.exit(2); }, 150000);
require('../src/main/main.js');
