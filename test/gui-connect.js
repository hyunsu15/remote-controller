'use strict';
/**
 * GUI 점검: 접속이 잘 안 될 때와 그 뒤 화면 — 맞은 비밀번호만 저장, 접속 실패 이유와 다시 연결/서버 정보 고치기,
 *          한 줄 첫 안내, 전송 버튼, 알림 자리, 서버 추가 창 용어, 스크립트 접기, 같은 이름 창,
 *          전송 완료 토스트, 첫 화면의 연결 버튼, 열기 안내, 도움말 찾기.
 *   npx electron test/gui-connect.js <출력폴더>
 * 시험 서버(2461~2463)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog, shell } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-connect.js')) || path.join(os.tmpdir(), 'rm-gui-connect');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
for (const d of [root, local]) { fs.writeFileSync(path.join(d, '같은.txt'), 'x'); fs.mkdirSync(path.join(d, '폴더')); fs.writeFileSync(path.join(d, '폴더', '같은.txt'), 'x'); }

const PW = '테스트pw', NEW_PW = 'New-pass-2027';
startServer(2461, 'utf8', root, {});
startServer(2462, 'utf8', root, { expire: 'kbd' });
const P = (id, port, pw) => ({ id, name: id, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', localDir: local, ...(pw ? { passwordEnc: 'plain:' + Buffer.from(pw).toString('base64') } : {}) });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [
  P('바꿈', 2461, '틀림'), P('또틀림', 2461, '틀림'), P('남김', 2461, '틀림'), P('물음', 2461), P('저장안함', 2461), P('꺼짐', 2463), P('취소', 2461), P('만료', 2462)] }));
dialog.showMessageBox = async () => ({ response: 0 });
shell.openPath = async () => ''; // 편집 프로그램은 띄우지 않는다
for (const n of ['설정.conf', '묶음.tar.gz']) fs.writeFileSync(path.join(root, n), 'x');
for (const n of ['하나.txt', '둘.txt', '셋.txt']) fs.writeFileSync(path.join(local, n), n);

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors = []; window.addEventListener('error', e => __errors.push(e.message)); window.addEventListener('unhandledrejection', e => __errors.push(String(e.reason && e.reason.message || e.reason))); true`));
  win.webContents.once('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c, true);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(60); } return false; };
    const shot = async (n) => { await sleep(250); try { fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) {} };
    const top = `document.querySelector('.modal-back:last-child')`;
    const title = () => js(`${top}?.querySelector('.modal-title').textContent || ''`);
    const btn = (t) => js(`(() => { const b = [...${top}.querySelectorAll('.modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`);
    const typePw = (v) => js(`(() => { const i = ${top}.querySelector('.pw-field input'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const boxes = () => js(`[...${top}.querySelectorAll('label.check')].filter(l => l.offsetParent).map(l => (l.querySelector('input').checked ? '☑' : '☐') + l.textContent)`);
    const tick = (re) => js(`(() => { const l = [...${top}.querySelectorAll('label.check')].find(l => ${re}.test(l.textContent)); l.querySelector('input').click(); return true; })()`);
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.term.ready && App.active.dock.files?.state==='open' && App.active.dock.files.remote.view.length`;
    const asks = `document.querySelector('.modal-back .pw-field')`;
    const open = (id) => js(`App.openServer(Profiles.byId('${id}')); true`);
    const closeAll = async () => { await js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); document.querySelector('#toasts').innerHTML = ''; return true; })()`); };
    const saved = (id) => js(`(async () => { const p = (await api.call('profiles:list')).find(p => p.id === '${id}'); return { mode: p.pwMode || 'single', has: !!p.has_password, pw: await api.call('profiles:revealPw', p.id, 'profile'), list: await Promise.all((p.pwList || []).map(e => api.call('profiles:revealPw', p.id, e.id))) }; })()`);
    const fail = () => js(`App.active.dock.files.remote.overlay.classList.contains('hidden') ? '' : App.active.dock.files.remote.overlay.innerText`);
    try {
      win.setSize(1280, 800); win.show();
      await until(`document.querySelectorAll('.profile').length === 8`);

      // 1. 맞은 비밀번호만 저장
      await open('바꿈'); await until(asks); let b = await boxes();
      check('틀린 비밀번호가 저장돼 있으면 바꾸기가 켜져 있음', b.length === 2 && /^☑.*바꾸기/.test(b[0]) && /^☐.*예전/.test(b[1]), b); await shot('01-retry');
      await typePw(PW); await btn('다시 연결'); check('접속됨', await until(both)); await sleep(300);
      let s = await saved('바꿈'); check('맞은 비밀번호로 바뀜', s.pw === PW && s.mode === 'single', s);
      await closeAll(); await open('바꿈'); check('다음에는 묻지 않고 접속', await until(both) && !(await title()), await title()); await closeAll();

      await open('또틀림'); await until(asks); await typePw('또 틀림'); await btn('다시 연결'); await until(`App.active.dock.term.state==='closed'`); await sleep(200);
      s = await saved('또틀림'); check('다시 친 것도 틀리면 저장하지 않음', s.pw === '틀림', s);
      check('인증 실패도 서버 칸에 이유가 나옴', /인증 실패/.test(await fail()) && /비밀번호를 확인/.test(await fail()), await fail()); await closeAll();

      await open('남김'); await until(asks); await tick('/예전/'); await typePw(PW); await btn('다시 연결'); await until(both); await sleep(300);
      s = await saved('남김'); check('예전 것도 남기기: 목록 방식, 새 것이 맨 앞', s.mode === 'multi' && s.list.join() === [PW, '틀림'].join(), s); await closeAll();

      await open('물음'); await until(asks); b = await boxes(); check('처음 물을 때 저장은 꺼져 있음', b.length === 1 && b[0][0] === '☐', b);
      await tick('/저장/'); await typePw('틀림'); await btn('연결'); await until(`/인증 실패/.test(${top}?.querySelector('.modal-title').textContent)`);
      s = await saved('물음'); check('접속 전에는 저장하지 않음', !s.has && !s.list.length, s);
      await typePw(PW); await btn('다시 연결'); await until(both); await sleep(300); s = await saved('물음'); check('접속된 뒤 저장', s.pw === PW, s); await closeAll();

      await open('저장안함'); await until(asks); await typePw('틀림'); await btn('연결'); await until(`/인증 실패/.test(${top}?.querySelector('.modal-title').textContent)`);
      b = await boxes(); check('저장을 고르지 않았으면 다시 물을 때도 꺼져 있음', b.length === 1 && b[0][0] === '☐', b);
      await typePw(PW); await btn('다시 연결'); await until(both); await sleep(300); s = await saved('저장안함'); check('저장하지 않음', !s.has && !s.list.length, s); await closeAll();

      // 로그인하면서 비밀번호가 바뀌면 방금 친 예전 비밀번호로 덮지 않음
      await open('만료'); await until(asks); await tick('/저장/'); await typePw(PW); await btn('연결');
      await until(`document.querySelector('.modal input[autocomplete=new-password]')`);
      await js(`document.querySelectorAll('.modal input[autocomplete=new-password]').forEach(i => { i.value = '${NEW_PW}'; i.dispatchEvent(new Event('input', { bubbles: true })); }); ${top}.querySelector('.modal-btns .primary').click(); true`);
      await until(both, 12000); await sleep(400); s = await saved('만료');
      check('로그인 중 바꾼 새 비밀번호가 남음', s.pw === NEW_PW || s.list[0] === NEW_PW, s); await closeAll();

      // 2. 접속 실패
      await open('꺼짐'); await until(`App.active.dock.term.state==='closed'`); await sleep(200);
      check('꺼진 서버는 비밀번호를 묻지 않음', !(await title()), await title());
      let f = await fail(); check('서버 칸에 이유 · 해결 방법 · 버튼 둘', /연결하지 못했습니다/.test(f) && /연결 거부됨/.test(f) && /→/.test(f) && /다시 연결/.test(f) && /서버 정보 고치기/.test(f), f);
      check('실패한 화면에는 첫 안내가 없음', !(await js(`[...document.querySelectorAll('.srv-tip')].some(x => x.offsetParent)`))); await shot('02-fail');
      check('영어 오류 원문은 자세히 안에', await js(`(() => { const o = App.active.dock.files.remote.overlay, d = o.querySelector('details'); return /ECONNREFUSED/.test(d.textContent) && !d.open && !/ECONNREFUSED/.test(o.querySelector('.conn-fail-msg').textContent); })()`));
      check('실패 안내가 위의 버튼 줄과 겹치지 않음', await js(`(() => { const r = App.active.dock.files.remote; return r.overlay.getBoundingClientRect().top >= r.tools.getBoundingClientRect().bottom - 1 && getComputedStyle(r.overlay).backgroundColor.startsWith('rgb('); })()`));
      win.setSize(900, 600); await sleep(400);
      check('작은 창에서도 버튼에 닿을 수 있음', await js(`(() => { const o = App.active.dock.files.remote.overlay, b = o.querySelector('.conn-fail-btns'); b.scrollIntoView({ block: 'end' }); const r = b.getBoundingClientRect(), q = o.getBoundingClientRect(); return r.top >= q.top - 1 && r.bottom <= q.bottom + 1 && o.scrollWidth <= o.clientWidth; })()`)); await shot('03-fail-small'); win.setSize(1280, 800); await sleep(300);
      await js(`App.active.dock.files.remote.overlay.querySelectorAll('button')[1].click(); true`); await until(`document.querySelector('.modal-back')`); check('서버 정보 고치기 창', await title() === '서버 편집', await title());
      await js(`(() => { const i = ${top}.querySelector('input.port'); i.value = '2461'; const p = ${top}.querySelector('.pw-field input'); p.value = '${PW}'; return true; })()`); await btn('저장');
      check('고쳐서 저장하면 바로 연결', await until(both), await fail());

      // 5·6. 첫 안내와 전송 버튼
      const tips = () => js(`[...document.querySelectorAll('.srv-tip')].filter(x => !x.classList.contains('hidden')).length`);
      check('접속되면 첫 안내가 한 줄로', await tips() === 1 && await js(`document.querySelector('.srv-tip:not(.hidden)').offsetHeight`) <= 40, await js(`document.querySelector('.srv-tip:not(.hidden)')?.offsetHeight`));
      const off = () => js(`['local', 'remote'].map(k => App.active.dock.files[k].xferBtn.disabled).join()`);
      const pick = (k, n) => js(`(() => { const p = App.active.dock.files.${k}; p.sel.clear(); const e = p.view.find(x => x.name === '${n}'); if (e) p.sel.add(e.path); p.paintSel(); return true; })()`);
      await until(`App.active.dock.files.local.view.length`);
      check('고르기 전에는 업로드·다운로드가 꺼져 있음', await off() === 'true,true' && /먼저/.test(await js(`App.active.dock.files.local.xferBtn.title`)), await off()); await shot('04-connected');
      await pick('local', '같은.txt'); check('고르면 그쪽만 켜짐', await off() === 'false,true', await off());

      // 7. 같은 이름 창
      const names = () => js(`[...${top}.querySelectorAll('.modal-btns button')].map(b => b.textContent).join()`);
      await js(`App.active.dock.files.local.xferBtn.click(); true`); await until(`document.querySelector('.modal-back')`); let n = await names();
      check('파일 하나: 헷갈리는 선택이 없음', n === '작업 취소,새 이름으로 (같은 (1).txt),덮어쓰기,건너뛰기' && !(await boxes()).length, n); await btn('작업 취소'); await sleep(200);
      await pick('local', '폴더'); await js(`App.active.dock.files.local.xferBtn.click(); true`); await until(`document.querySelector('.modal-back')`); n = await names();
      check('폴더: 바뀐 파일만 덮어쓰기와 설명', /바뀐 파일만 덮어쓰기/.test(n) && (await boxes()).length === 1 && /더 최신/.test(await js(`${top}.textContent`)), n); await shot('05-conflict'); await btn('전체 취소'); await sleep(200);

      // 전송 완료 토스트: 묶음마다 한 번
      const toasts = () => js(`[...document.querySelectorAll('.toast')].map(t => t.className.replace('toast ', '') + ':' + t.textContent)`);
      const clear = () => js(`document.querySelector('#toasts').innerHTML = ''; true`);
      const sum = () => js(`document.querySelector('#xferSummary').textContent`);
      const pickAll = (k, a) => js(`(() => { const p = App.active.dock.files.${k}; p.sel.clear(); for (const e of p.view) if (${JSON.stringify(a)}.includes(e.name)) p.sel.add(e.path); p.paintSel(); p.xferBtn.click(); return true; })()`);
      await js(`document.querySelector('#btnXferClear').click(); true`); await sleep(200); await clear();
      await pickAll('local', ['하나.txt']); await until(`document.querySelector('.toast')`); await sleep(200); let ts = await toasts();
      check('업로드 하나: 이름과 받는 폴더', ts.length === 1 && ts[0] === 'ok:✔ 하나.txt 업로드 완료\n→ /', ts); check('아래 줄은 짧게', await sum() === '✔ 하나.txt', await sum()); await shot('05b-toast');
      check('알림이 아래 전송 줄을 가리지 않음', await js(`document.querySelector('#toasts').getBoundingClientRect().bottom <= document.querySelector('#xferPanel').getBoundingClientRect().top`));
      check('파일 선택은 건드리지 않음', await js(`App.active.dock.files.remote.sel.size`) === 0);
      await clear(); await pickAll('local', ['둘.txt', '셋.txt']); await until(`document.querySelector('.toast')`); await sleep(400); ts = await toasts();
      check('여러 개는 토스트 하나로', ts.length === 1 && /^ok:✔ 2개 업로드 완료/.test(ts[0]), ts); check('아래 줄: 끝난 개수만', /3개 완료$/.test(await sum()) && !/진행|대기/.test(await sum()), await sum());
      await clear(); await until(`App.active.dock.files.remote.view.some(e => e.name === '설정.conf')`); await pickAll('remote', ['설정.conf']); await until(`document.querySelector('.toast')`); ts = await toasts();
      check('다운로드: 받은 폴더', ts.length === 1 && /^ok:✔ 설정\.conf 다운로드 완료\n→ /.test(ts[0]) && ts[0].endsWith(path.basename(local)), ts);
      await clear(); await js(`(() => { const F = App.active.dock.files, it = (n) => ({ path: F.local.cwd + '\\\\' + n, name: n, isDir: false, size: 1, mtime: 0 }); F.transfer('up', [it('없는파일.txt'), it('하나2.txt'), { ...F.local.view.find(e => e.name === '하나.txt'), name: '하나3.txt' }], '/'); return true; })()`);
      await until(`document.querySelector('.toast.error')`); await sleep(400); ts = await toasts(); check('일부 실패: 몇 개 중 몇 개인지 하나로', ts.length === 1 && /^error:✘ 3개 중 2개 업로드 실패/.test(ts[0]), ts); await shot('05c-fail');
      check('실패 토스트가 전송 목록을 가리지 않음', await js(`document.querySelector('#toasts').getBoundingClientRect().bottom <= document.querySelector('#xferPanel').getBoundingClientRect().top`));
      await js(`document.querySelector('#btnXferClear').click(); Transfers.collapse(true); true`); await clear();

      // 여는 파일에 맞는 안내
      await js(`Settings.set('editorDefault', 'external'); true`); // 내장 편집기는 gui-editor.js 에서
      const edit = async (n) => { await clear(); await js(`(() => { const F = App.active.dock.files; F.editRemote(F.remote.view.find(e => e.name === '${n}')); return true; })()`); await until(`document.querySelector('.toast')`); return (await toasts()).join(); };
      let o = await edit('묶음.tar.gz'); check('압축 파일: 편집 안내 대신 다운로드', /열었습니다/.test(o) && /다운로드/.test(o) && !/편집/.test(o), o);
      o = await edit('설정.conf'); check('글자 파일: 저장하면 업로드 안내', /편집 후 저장하면/.test(o), o); await clear();

      await open('바꿈'); await until(both); check('둘째 탭에는 첫 안내가 또 나오지 않음', await tips() === 1, await tips()); await closeAll();

      // 탭이 없을 때: 최근 서버와 연결 버튼
      const home = () => js(`[...document.querySelectorAll('.home-srv')].map(r => r.dataset.id)`);
      let h = await home(); check('첫 화면: 최근 서버 5개, 마지막에 쓴 것부터', h.length === 5 && h[0] === '바꿈' && h[1] === '꺼짐', h); await shot('05d-home');
      win.setSize(900, 600); await sleep(400); check('작은 창에서도 연결 버튼이 보임', await js(`(() => { const w = document.querySelector('#welcome').getBoundingClientRect(), b = document.querySelector('.home-srv button').getBoundingClientRect(); return b.top >= w.top && b.bottom <= w.bottom; })()`)); await shot('05e-home-small'); win.setSize(1280, 800); await sleep(300);
      await js(`document.querySelector('.home-srv button').click(); true`); check('첫 화면의 연결 버튼으로 접속', await until(both) && await js(`App.active.profile.id`) === '바꿈'); await closeAll();

      // 도움말 찾기
      await js(`Help.open(); true`); await sleep(200);
      const miss = await js(`(() => { const m = document.querySelector('.modal-back:last-child'), i = m.querySelector('.help-top input'), out = []; for (const w of ['업로드', '다운로드', '접속 실패', '로그인', '권한', '개인키', 'pem', '오류', '다시 연결']) { i.value = w; i.dispatchEvent(new Event('input', { bubbles: true })); if (![...m.querySelectorAll('.help-sec li')].some(l => l.offsetParent)) out.push(w); } i.value = '실패'; i.dispatchEvent(new Event('input', { bubbles: true })); return out; })()`);
      check('막혔을 때 찾을 말이 도움말에 있음', !miss.length, miss); await shot('05f-help'); await btn('닫기'); await sleep(100);

      // 취소
      await js(`api.call('profiles:save', { id: '취소', password: '' }).then(() => Profiles.reload()).then(() => true)`);
      await open('취소'); await until(asks); await btn('취소'); await sleep(300); f = await fail();
      check('취소하면 취소했다고 나옴', /취소했습니다/.test(f) && /다시 연결/.test(f), f); await closeAll();

      // 4. 알림: 창의 버튼을 가리지 않음
      await js(`api.call('knownhosts:remove', '127.0.0.1:2461').then(() => { document.querySelector('#btnAddProfile').click(); return true; })`); await until(`document.querySelector('.modal-back')`); await sleep(150);
      const labels = await js(`[...${top}.querySelectorAll('.form-label')].map(x => x.textContent)`);
      check('서버 추가 창 용어, 빠른 입력 칸 없음', labels.includes('연결 방식') && labels.includes('서버 주소') && !labels.some((x) => /빠른 입력|호스트|프로토콜/.test(x)), labels);
      await js(`(() => { const i = document.activeElement; i.value = 'ftp://kim@files.example.com:2121/pub'; i.dispatchEvent(new Event('change')); return true; })()`);
      check('서버 주소 칸에 ftp:// 주소', await js(`[${top}.querySelector('select').value, ...[...${top}.querySelectorAll('.form-row input')].slice(0, 3).map(i => i.value)].join('|')`) === 'ftp|files.example.com|2121|kim', await js(`[...${top}.querySelectorAll('.form-row input')].slice(0, 4).map(i => i.value)`));
      await js(`(() => { const s = ${top}.querySelector('select'); s.value = 'ssh'; s.dispatchEvent(new Event('change')); const i = ${top}.querySelectorAll('.form-row input')[0]; i.value = 'test@127.0.0.1:2461'; i.dispatchEvent(new Event('change')); ${top}.querySelector('.pw-field input').value = '틀림'; ${top}.querySelector('details.adv').open = true; [...${top}.querySelectorAll('button')].find(b => /연결 테스트/.test(b.textContent)).click(); return true; })()`);
      await until(`document.querySelector('.conn-test-out.err') && document.querySelector('.toast')`); await shot('06-toast');
      const t = await js(`document.querySelector('#toasts').textContent`);
      check('처음 접속 알림이 쉬운 말로', /처음 접속한 서버를 기억했습니다: 127\.0\.0\.1:2461/.test(t) && !/SHA256|호스트 키/.test(t), t);
      check('알림이 창의 버튼을 가리지 않음', await js(`(() => { const a = document.querySelector('#toasts').getBoundingClientRect(), b = ${top}.querySelector('.modal-btns').getBoundingClientRect(); return a.bottom <= b.top; })()`));
      check('테스트 실패 안내는 그 창 기준으로', /아래 고급 설정/.test(await js(`document.querySelector('.conn-test-out').textContent`)), await js(`document.querySelector('.conn-test-out').textContent`));
      await btn('취소'); await sleep(100);

      // 8. 스크립트
      await js(`App.openScripts(); true`); await until(`App.active.items?.length && document.querySelector('.sc-editor details.adv')`);
      const folds = () => js(`[...document.querySelectorAll('.sc-editor details.adv')].map(d => (d.open ? '▼' : '▶') + d.querySelector('summary').textContent)`);
      let d = await folds(); check('자동 응답·예약은 접혀 있음', d.length === 2 && d.every((x) => x[0] === '▶'), d); await shot('07-scripts');
      check('실행 버튼까지 한 화면에', await js(`(() => { const e = document.querySelector('.sc-editor'); return e.scrollHeight <= e.clientHeight + 1; })()`), await js(`(() => { const e = document.querySelector('.sc-editor'); return [e.scrollHeight, e.clientHeight]; })()`));
      const sid = await js(`api.call('scripts:save', { name: '예약함', kind: 'remote', content: 'uptime', useDefault: true, responders: [{ pattern: 'a', response: 'b' }], targets: [], schedule: { enabled: true, type: 'weekly', time: '09:00', days: [1], notify: 'never' } }).then(x => x.id)`);
      await js(`App.active.reload('${sid}'); true`); await until(`App.active.cur?.id === '${sid}'`); await sleep(150);
      d = await folds(); check('쓰고 있으면 펼쳐져 있고 요약이 보임', d.every((x) => x[0] === '▼') && /규칙 1개/.test(d[0]) && /매주/.test(d[1]), d);
      check('접힌 값도 저장됨', await js(`(() => { document.querySelectorAll('.sc-editor details.adv').forEach(x => { x.open = false; }); const o = App.active.collect(); return o.responders.length === 1 && o.schedule.enabled; })()`));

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
