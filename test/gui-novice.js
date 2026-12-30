'use strict';
/**
 * GUI 점검: 처음 쓰는 사람이 막히거나 사고를 내기 쉬운 곳 — 삭제와 되돌리기, 여러 서버에서 실행, 연결 끊기, 처음 여는 폴더, 잘못 넣은 이름, 화면 정돈.
 *   npx electron test/gui-novice.js <출력폴더>     시험 서버 2530
 */
const { app } = require('electron');
const fs = require('fs'), path = require('path');
const T = require('./lib/gui')('novice');
const root = T.mk('server'), down = app.getPath('downloads'), other = T.mk('other');
for (const f of ['app.properties', '한글 보고서.txt', 'deploy.sh']) fs.writeFileSync(path.join(root, f), '내용 ' + f);
fs.mkdirSync(path.join(root, '폴더/속'), { recursive: true }); fs.writeFileSync(path.join(root, '폴더/속/가.txt'), '가'); fs.mkdirSync(path.join(root, '빈폴더'));
fs.writeFileSync(path.join(other, '다른것.txt'), 'o');
require('./sftp-server').startServer(2530, 'utf8', root);
const P = (id, name, group, color) => ({ id, name, group, color, protocol: 'ssh', host: '127.0.0.1', port: 2530, username: 'test', encoding: 'utf8', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') });
const file = path.join(T.ud, 'profiles.json');

T.run(async ({ win, js, until, wait, quiet, btn, title, body, toasts, clear, menu, click, clickXY, press, type, check, shot }) => {
  win.setSize(1296, 839); await quiet();

  /* ---------- 서버가 하나도 없을 때 ---------- */
  check('첫 화면: 버튼이 설명보다 위', await js(`document.querySelector('#btnWelcomeAdd').getBoundingClientRect().bottom < document.querySelector('.welcome .steps').getBoundingClientRect().top`));
  check('파란 버튼은 하나만', await js(`[...document.querySelectorAll('#app .btn.primary')].filter((b) => b.offsetParent).length`) === 1);
  await shot('01-welcome');
  await js(`App.openBatch(); true`); check('서버가 없으면 일괄 명령에서 바로 추가할 수 있고 실행은 꺼짐', await js(`!!App.active.hosts.list.querySelector('.no-servers button') && App.active.runBtn.disabled`));
  await click('.no-servers button'); check('추가 창이 열림', /서버 추가/.test(await title())); await btn('취소');
  await js(`App.openScripts(); true`); check('스크립트에서도 바로 추가', await until(`App.active.el.querySelector('.no-servers button')`));
  await js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`);
  for (const p of [P('a', '개발 서버', '개발', '#5b8def'), P('b', '운영 웹', '운영', '#e0605e')]) await js(`api.call('profiles:save', ${JSON.stringify({ ...p, password: '테스트pw', passwordEnc: undefined })})`);
  await js(`Profiles.reload().then(() => true)`);
  const ids = await js(`State.profiles.map((p) => p.id)`), dev = JSON.stringify(ids[0]);

  /* ---------- 연결 ---------- */
  const both = `App.active?.dock?.term?.state === 'open' && App.active.dock.files?.remote.view.length && App.active.dock.files.local.view.length`;
  const F = `App.active.dock.files`;
  const open = async (id = dev) => { await js(`App.goServer(Profiles.byId(${id})); true`); await until(both); await quiet(); };
  await open();
  check('처음에는 내 PC 의 다운로드 폴더', await js(`${F}.local.cwd`) === down, await js(`${F}.local.cwd`));
  check('연결 표시는 탭과 왼쪽 목록에만', await js(`(() => { const d = [...document.querySelectorAll('.tab-dot.open, .conn-dot.open')].filter((x) => x.offsetParent).length; const b = [...document.querySelectorAll('.view-btn')].filter((x) => x.offsetParent && getComputedStyle(x, '::after').content.includes('●')).length; return d + '/' + b + '/' + /●/.test(${F}.statusEl.textContent); })()`) === '2/0/false');
  const row = `document.querySelector('#profileList .profile[data-id=' + CSS.escape(${dev}) + ']')`, go = () => js(`(() => { const g = ${row}.querySelector('.go'); return getComputedStyle(g).display === 'none' ? '' : g.textContent; })()`);
  check('보고 있는 서버에는 [탭 보기]가 없음', await go() === '', await go());
  await js(`App.openLocal(); true`); await quiet(); check('다른 탭을 보면 [탭 보기]', await go() === '탭 보기', await go()); await open();
  await js(`App.active.dock.setVisible('term', false); true`); check('숨긴 쪽이 연결되어 있으면 그 버튼에 점', await js(`getComputedStyle(App.active.dock.viewBtns.term, '::after').content.includes('●')`)); await js(`App.active.dock.setVisible('term', true); true`);
  await js(`document.querySelector('.srv-tip button')?.click(); true`); await clear(); await shot('02-connected');

  // 폴더가 안 나오는 프롬프트("$ ")도 바로 알아보고 파일 창을 연결한다. 비밀번호를 묻는 줄은 프롬프트가 아니다
  const seen = await js(`(async () => { const see = App.active.dock.term.constructor.prototype.seePrompt, out = []; for (const s of ['$ ', '\\x1b[32mroot#\\x1b[0m ', 'New password: ', 'Last login: Mon']) { const o = { markReady() { this.hit = true; } }; see.call(o, s); await new Promise((r) => setTimeout(r, 300)); out.push(!!o.hit); } return out; })()`);
  check('프롬프트가 뜨면 더 기다리지 않고 파일 창을 연결', seen.join() === 'true,true,false,false', seen);

  /* ---------- 터미널의 흐린 글씨: 어떤 키로 채우는지 ---------- */
  const TT = `App.active.dock.term`, tip = () => js(`${TT}.el.querySelector('.ts-tip')?.textContent || ''`), ghost = (t = '') => until(`${TT}.suggest.ghost === ${JSON.stringify(t)}`);
  const line = () => js(`${TT}.suggest.read(true)`), endLine = async () => { await press('C', ['control'], false); await until(`!${TT}.suggest.anchor`); await quiet(); };
  const long = 'echo ' + '아주긴명령/'.repeat(30);
  await js(`TermHistory.add(${TT}.profile, 'echo 한글 로그 보기'); TermHistory.add(${TT}.profile, 'zz ' + ${JSON.stringify(long)}); ${TT}.term.focus(); true`);
  await type('echo'); await ghost(' 한글 로그 보기'); await quiet();
  check('흐린 글씨 끝에 → 채우기', await tip() === '→ 채우기', await tip()); await shot('02a-suggest');
  await press('Tab', [], false); await ghost(' 한글 로그 보기'); await until(async () => /Tab 말고/.test(await tip()));
  check('Tab 을 누르면 → 로 채운다고 알려 줌', /Tab 말고 → /.test(await tip()), await tip()); await shot('02b-suggest-tab');
  await press('Right', [], false); await until(async () => /한글 로그 보기$/.test((await line()) || ''));
  check('→ 로 채워지고 안내는 사라짐', /echo\s*한글 로그 보기$/.test(await line()) && await tip() === '', await line()); await endLine();
  await type('zz'); await until(`${TT}.suggest.ghost.length > 50`); await quiet();
  const over = await js(`(() => { const t = ${TT}.el.querySelector('.ts-tip').getBoundingClientRect(), s = ${TT}.el.querySelector('.xterm-screen').getBoundingClientRect(), g = ${TT}.el.querySelector('.term-suggest').getBoundingClientRect(); return { inside: t.right <= s.right + 1 && t.top >= s.top - 1 && t.bottom <= s.bottom + 1, off: t.bottom <= g.top + 1 || t.top >= g.bottom - 1 }; })()`);
  check('명령이 길면 안내가 명령을 가리지 않고 화면 안에', over.inside && over.off, over); await shot('02c-suggest-long'); await endLine();
  // 후보 목록
  await js(`for (const c of ['git pull', 'git push origin main', 'git log --oneline', 'git status']) TermHistory.add(${TT}.profile, c); true`);
  const rows = () => js(`[...document.querySelectorAll('.ts-row')].map((r) => (r.classList.contains('on') ? '>' : '') + r.textContent)`), sent = () => js(`(() => { const b = ${TT}.term.buffer.active; let s = ''; for (let y = 0; y < b.length; y++) s += b.getLine(y).translateToString(true) + '\\n'; return s; })()`);
  await type('git'); await ghost(' status'); await quiet();
  check('후보가 더 있으면 여는 키와 개수를 안내', await tip() === '→ 채우기 · Ctrl+↓ 3개 더', await tip()); await shot('02d-suggest-more');
  await press('Down', ['control'], false); await until(`document.querySelector('.ts-list')`); await quiet();
  check('Ctrl+↓ 로 최근 것부터 목록', (await rows()).join() === '>git status,git log --oneline,git push origin main,git pull', await rows());
  const at = await js(`(() => { const l = document.querySelector('.ts-list').getBoundingClientRect(), g = ${TT}.el.querySelector('.term-suggest').getBoundingClientRect(); return { inside: l.top >= 0 && l.bottom <= innerHeight && l.right <= innerWidth, off: l.top >= g.bottom - 1 || l.bottom <= g.top + 1 }; })()`);
  check('목록이 화면 안에 있고 치는 줄을 가리지 않음', at.inside && at.off, at); check('목록에 쓰는 키를 안내', /고르기.*Enter.*채우기.*Esc.*닫기/.test(await js(`document.querySelector('.ts-foot').textContent`)));
  await press('Down', [], false); await press('Down', [], false); await ghost(' push origin main'); await quiet(); check('↑↓ 로 고르면 흐린 글씨도 바뀜', (await rows())[2] === '>git push origin main', await rows()); await shot('02e-suggest-list');
  await press('Escape', [], false); await ghost(' status'); check('Esc 는 닫기만', !(await rows()).length && await line() === 'git', await line());
  await press('Down', ['control'], false); await type(' p'); await until(async () => (await rows()).length === 2); check('더 치면 목록이 좁혀짐', (await rows()).join() === '>git push origin main,git pull', await rows());
  await press('Up', [], false); await press('Return'); await until(async () => /pull$/.test((await line()) || '')); await quiet();
  check('Enter 는 채우기만 하고 실행하지 않음', await line() === 'git pull' && !(await rows()).length && !/입력한 명령: git/.test(await sent()), await line());
  await press('Return'); check('한 번 더 누르면 실행', await until(async () => /입력한 명령: git pull/.test(await sent())));
  await type('git'); await ghost(' pull'); await press('Down', ['control'], false); await until(`document.querySelector('.ts-row')`); await click('.ts-row:nth-child(3)'); await until(async () => /oneline$/.test((await line()) || ''));
  check('마우스로 눌러도 채워지고 바로 이어서 칠 수 있음', await line() === 'git log --oneline' && await js(`document.activeElement === ${TT}.term.textarea`), await line()); await endLine();
  await type('git'); await ghost(' pull'); await press('Down', ['control'], false); await until(`document.querySelector('.ts-list')`); const [ex, ey] = await js(`(() => { const r = ${TT}.el.querySelector('.xterm-screen').getBoundingClientRect(); return [r.right - 60, r.bottom - 20]; })()`); await clickXY(ex, ey);
  check('목록 바깥(터미널 안쪽이라도)을 누르면 닫힘', await until(`!document.querySelector('.ts-list')`)); await js(`${TT}.term.focus(); true`); await endLine();
  await js(`localStorage.setItem('termSugUsed', '4'); true`); await type('echo'); await ghost(' 한글 로그 보기'); await press('Right', [], false); await endLine();
  await type('echo'); await ghost(' 한글 로그 보기'); await quiet(); const known = await tip(); await press('Tab', [], false); await quiet();
  check('다섯 번 채워 보면 안내를 그만둠', known === '' && await tip() === '', known); await endLine();

  /* ---------- 삭제와 되돌리기 ---------- */
  const del = async (...names) => { await clear(); await js(`(() => { const p = ${F}.remote; p.sel.clear(); for (const n of ${JSON.stringify(names)}) p.sel.add(p.view.find((x) => x.name === n).path); p.paintSel(); p.remove(); return true; })()`); await until(`document.querySelector('.modal-back')`); };
  await js(`window.__toastLog = []; { const t0 = toast; toast = (x, ...a) => { __toastLog.push([].concat(x).map((v) => v.textContent || v).join('')); return t0(x, ...a); }; } true`);
  const undo = async () => { await js(`document.querySelector('.toast-btns button').click(); true`); };
  await del('app.properties');
  check('되돌릴 수 있으면 "영구"라고 하지 않음', await title() === '서버에서 삭제' && !/영구/.test(await body()) && /⋯ 파일 더보기/.test(await body()), [await title(), await body()]);
  await shot('03-delete'); await btn('삭제');
  check('지운 뒤 [되돌리기]가 있는 알림', await until(`/삭제했습니다: app\\.properties.*되돌리기/.test(document.querySelector('#toasts').textContent)`) && !fs.existsSync(path.join(root, 'app.properties')), await toasts());
  await undo(); check('누르면 원래대로', await wait(() => { try { return fs.readFileSync(path.join(root, 'app.properties'), 'utf8') === '내용 app.properties'; } catch (_) { return false; } }) && await until(`__toastLog.some((x) => /되돌렸습니다: app/.test(x))`), [fs.existsSync(path.join(root, 'app.properties')), await js(`__toastLog`)]);
  await del('폴더', 'deploy.sh'); await btn('삭제'); await until(`document.querySelector('.toast-btns button')`); await undo();
  check('폴더째 지운 것과 여러 개도 되돌림', await wait(() => fs.existsSync(path.join(root, '폴더/속/가.txt')) && fs.existsSync(path.join(root, 'deploy.sh'))));
  await until(`!${F}.remote.overlay.offsetParent`); await quiet();
  await del('폴더'); await btn('삭제'); await until(`document.querySelector('.toast-btns button')`); await undo();
  check('폴더를 되돌리면 폴더 이름으로 알림', await until(`__toastLog.some((x) => /되돌렸습니다: 폴더$/.test(x))`), await js(`__toastLog`)); await until(`!${F}.remote.overlay.offsetParent`); await quiet();
  await del('빈폴더'); check('빈 폴더: 겁주지 않고 안에 파일이 없다고 알림', await title() === '서버에서 삭제' && /안에 파일이 없습니다/.test(await body()) && !/되돌릴 수 없/.test(await body()), [await title(), await body()]); await btn('삭제');
  check('그때는 [되돌리기]가 없음', await until(`/삭제했습니다: 빈폴더/.test(document.querySelector('#toasts').textContent)`) && !(await js(`document.querySelectorAll('.toast-btns').length`)));
  const keep = (on) => js(`api.call('backup:setSettings', { enabled: ${on} }).then(() => true)`);
  await keep(false); await del('deploy.sh'); check('보관을 껐으면 "영구 삭제"', await title() === '서버에서 영구 삭제' && /되돌릴 수 없습니다/.test(await body()), [await title(), await body()]); await btn('취소'); await keep(true);

  /* ---------- 잘못 넣은 이름 ---------- */
  await js(`${F}.remote.create('dir'); true`); await until(`document.querySelector('.modal-back')`);
  const name = async (v) => { await js(`(() => { const i = document.querySelector('.modal-back .input'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input')); return true; })()`); await btn('만들기'); await quiet(); };
  const err = () => js(`document.querySelector('.modal-back .field-err')?.textContent || ''`);
  await name('가/나'); check('쓸 수 없는 글자: 창과 입력을 그대로 두고 이유를 보임', /\/ 를 쓸 수 없습니다/.test(await err()) && await js(`document.querySelector('.modal-back .input').value`) === '가/나', await err());
  await name('폴더'); check('같은 이름이 있을 때도', await until(`/이미|만들지 못했습니다/.test(document.querySelector('.modal-back .field-err')?.textContent)`), await err());
  await name('새것'); check('고치면 만들어짐', await wait(() => fs.existsSync(path.join(root, '새것'))) && await until(`!document.querySelector('.modal-back')`));

  await js(`${F}.remote.create('dir'); true`); await until(`document.querySelector('.modal-back')`); check('"폴더를 만듭니다"', /폴더를 만듭니다/.test(await body()), await body()); await btn('취소');

  /* ---------- 이름 바꾸고 Ctrl+Z ---------- */
  await js(`(() => { const p = ${F}.remote; p.selectByPath(p.view.find((x) => x.name === 'deploy.sh').path); p.rename(); return true; })()`); await until(`document.querySelector('.modal-back .input')`);
  await js(`document.querySelector('.modal-back .input').value = '잘못.sh'; true`); await btn('변경'); await wait(() => fs.existsSync(path.join(root, '잘못.sh'))); await until(`!document.querySelector('.modal-back')`); await quiet();
  await js(`${F}.remote.listEl.focus(); true`); await press('z', ['control']); check('이름을 바꾼 뒤 Ctrl+Z 는 원래 이름으로', await wait(() => fs.existsSync(path.join(root, 'deploy.sh')) && !fs.existsSync(path.join(root, '잘못.sh'))), fs.readdirSync(root)); await quiet();
  await clear(); await press('z', ['control']); check('더 되돌릴 것이 없으면 그렇게 알림', /되돌릴 것이 없습니다/.test(await toasts()), await toasts());
  await js(`QuickOpen.open(${F}.remote); true`); await until(`document.querySelector('.modal-back')`); await btn('내 PC에서 찾기'); check('이름으로 찾기: 반대쪽으로 바꿀 수 있음', await until(`/내 PC, 하위/.test(document.querySelector('.modal-title')?.textContent)`), await title()); await btn('닫기');

  /* ---------- 이동과 새로 고침이 겹칠 때 ---------- */
  const slow = (path) => js(`(() => { const p = ${F}.remote; delete p.fetchList; const real = p.fetchList.bind(p); p.fetchList = async (d) => { const r = await real(d); if (d === ${JSON.stringify(path)}) await new Promise((ok) => setTimeout(ok, 400)); return r; }; return true; })()`);
  await slow('/'); await js(`(async () => { const p = ${F}.remote; await Promise.all([p.refresh(), p.go('/폴더')]); return true; })()`);
  check('늦게 온 새로 고침이 원래 폴더로 되돌리지 않음', await js(`${F}.remote.cwd === '/폴더' && ${F}.remote.overlay.classList.contains('hidden')`), await js(`${F}.remote.cwd`));
  await js(`${F}.remote.go('/').then(() => true)`); await slow('/폴더'); await js(`(async () => { const p = ${F}.remote; await Promise.all([p.go('/폴더'), p.refresh()]); return true; })()`);
  check('이동하는 도중의 새로 고침이 이동을 막지 않음', await js(`${F}.remote.cwd === '/폴더'`), await js(`${F}.remote.cwd`));
  await js(`(async () => { const p = ${F}.remote; await p.go('/'); await Promise.all([p.go('/없는폴더', { quiet: true }), p.refresh()]); delete p.fetchList; return true; })()`);
  check('가지 못하면 지금 폴더 그대로', await js(`${F}.remote.cwd === '/' && ${F}.remote.view.length > 2 && ${F}.remote.overlay.classList.contains('hidden')`), await js(`${F}.remote.cwd`));

  /* ---------- 서버 목록을 키보드로 ---------- */
  await js(`document.querySelector('#profileSearch').focus(); true`); await press('Down'); check('찾기 칸에서 ↓ 는 첫 서버로', await js(`document.activeElement === document.querySelector('#profileList .profile')`)); await press('Down');
  check('↓ 로 다음 서버로, 초점이 보임', await js(`document.activeElement === document.querySelectorAll('#profileList .profile')[1] && /2px/.test(getComputedStyle(document.activeElement).boxShadow)`), await js(`[document.activeElement.className, getComputedStyle(document.activeElement).boxShadow]`));
  await press('Up'); check('↑ 로 이전 서버로', await js(`document.activeElement === document.querySelector('#profileList .profile')`));

  /* ---------- 좁은 창 ---------- */
  win.setSize(916, 639); await quiet();
  check('좁은 창에서 파일 이름이 잘리지 않음', await js(`[...${F}.remote.listEl.querySelectorAll('.fname')].every((x) => x.scrollWidth <= x.clientWidth)`), await js(`[...${F}.remote.listEl.querySelectorAll('.fname')].map((x) => [x.textContent, x.scrollWidth, x.clientWidth])`));
  check('날짜는 월-일 시각으로 줄임', await js(`/^\\d\\d-\\d\\d \\d\\d:\\d\\d$/.test(${F}.remote.listEl.querySelector('.frow:not(.parent) .c-mtime').innerText)`), await js(`${F}.remote.listEl.querySelector('.frow:not(.parent) .c-mtime').innerText`));
  await shot('04-narrow'); win.setSize(1296, 839); await quiet();

  /* ---------- 연결 끊기 ---------- */
  await js(`${F}.local.go(${JSON.stringify(other)}).then(() => true)`);
  await js(`${row}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 90 })); true`);
  check('서버 메뉴에 연결 끊기', (await menu()).some((x) => /연결 끊기 \(탭 닫기\)/.test(x)), await menu()); await press('Escape');
  await js(`App.active.btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 20 })); true`);
  check('탭 메뉴에도', (await menu()).some((x) => /연결 끊기 \(탭 닫기\)/.test(x)), await menu());
  await js(`localStorage.setItem('x', 1); Settings.data.confirmCloseTerm = false; [...document.querySelectorAll('#ctxMenu .ctx-item')].find((x) => /연결 끊기/.test(x.textContent)).click(); true`);
  check('누르면 끊기고 탭이 닫힘', await until(`!App.tabs.some((t) => t.profile)`) && await go() === '연결', await go());
  await open(); check('다시 열면 마지막에 본 내 PC 폴더', await js(`${F}.local.cwd`) === other, await js(`${F}.local.cwd`));

  /* ---------- 여러 서버에서 실행 ---------- */
  await click('#btnBatch'); await js(`App.active.hosts.allBtn.click(); App.active.cmd.value = 'uptime'; App.active.run(); true`); await until(`document.querySelector('.modal-back')`);
  check('어느 서버에서 실행하는지 이름을 보임', /개발 서버/.test(await body()) && /운영 웹/.test(await body()) && /uptime/.test(await body()), await body());
  check('처음 초점은 취소', await until(`document.activeElement.textContent === '취소'`)); await shot('05-batch');
  await press('Return'); check('Enter 만으로는 실행되지 않음', await until(`!document.querySelector('.modal-back')`) && !(await js(`App.active.results.childElementCount`)));

  await js(`App.active.cmd.value = 'uptime'; App.active.run(); true`); await until(`document.querySelector('.modal-back')`); await clear(); await js(`__toastLog.length = 0; true`); await btn('2개 서버에서 실행');
  check('성공한 수를 화면의 결과와 똑같이 알림', await until(`__toastLog.length`) && await until(`App.active.results.querySelectorAll('.bstatus.ok, .bstatus.err').length === 2`) && await js(`__toastLog[0] === '일괄 실행 완료: 성공 ' + App.active.results.querySelectorAll('.bstatus.ok').length + ' / 2'`), await js(`[__toastLog, App.active.results.textContent]`));

  /* ---------- 도움말·설정·보기 ---------- */
  const help = async (q) => { await js(`Help.open(); true`); await until(`document.querySelector('.help-top input')`); await js(`(() => { const i = document.querySelector('.help-top input'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); return true; })()`); const t = await js(`[...document.querySelectorAll('.help-sec li:not(.hidden)')].map((x) => x.textContent).join('|')`); await btn('닫기'); return t; };
  for (const q of ['삭제한 파일', '지운 파일', '파일 복구']) check(`도움말에서 "${q}"를 찾으면 되돌리는 법`, /되돌리기/.test(await help(q)));
  check('도움말에서 "접속 종료"를 찾으면 연결 끊기', /탭을 닫으면 끊깁니다/.test(await help('종료')));
  for (const [q, re] of [['비번', /비밀번호/], ['비번 바꾸기', /서버 비밀번호 변경/], ['실수로 삭제', /되돌리기/], ['지운 파일 살리기', /되돌리기/], ['접속 안됨', /접속 실패/], ['접속이 안돼요', /접속 실패/], ['연결이 끊겨요', /자꾸 끊길 때/], ['복사하는 법', /복사/]]) { const t = await help(q); check(`도움말에서 "${q}"`, re.test(t), t.slice(0, 200)); }
  await js(`Settings.open(); true`); await until(`document.querySelector('.set-tabs')`);
  check('설정의 긴 설명은 접혀 있음', await js(`document.querySelectorAll('.hint-more').length > 6 && !document.querySelector('.hint-more[open]')`)); await js(`document.querySelectorAll('.set-tabs button')[2].click(); true`); await shot('06-settings'); await btn('취소');
  await js(`App.activate(App.tabs.find((t) => t.profile)); Settings.set('theme', 'light'); true`); await quiet();
  const contrast = `((sel) => { const e = document.querySelector(sel); const rgb = (c) => c.match(/[\\d.]+/g).map(Number); const lum = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0); let b = e; while (rgb(getComputedStyle(b).backgroundColor)[3] === 0) b = b.parentElement; const x = lum(rgb(getComputedStyle(e).color)), y = lum(rgb(getComputedStyle(b).backgroundColor)); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); })`;
  for (const s of ['.tabview.active .status.open', '.tabview.active .fhead .c-name', '#profileList .psub']) { const c = await js(`${contrast}(${JSON.stringify(s)})`); check(`밝은 테마 글자 대비 4.5 이상: ${s}`, c >= 4.5, c); }
  const small = await js(`[...document.querySelectorAll('#app button')].filter((b) => b.offsetParent && (b.offsetHeight < 24 || b.offsetWidth < 22)).map((b) => (b.id || b.className) + ' ' + b.offsetWidth + 'x' + b.offsetHeight)`);
  check('누르는 버튼 높이 24px 이상', !small.length, small);
});
