'use strict';
/**
 * GUI 점검: 빨간색은 "누르면 잃는 것"에만. 지우는 메뉴·버튼·확인 창의 색과 말, 되돌릴 수 있는지에 따른 덮어쓰기 안내, 두 테마에서 글자 대비.
 *   npx electron test/gui-danger.js <출력폴더>     시험 서버 2531
 */
const fs = require('fs'), path = require('path');
const T = require('./lib/gui')('danger');
const root = T.mk('server');
fs.writeFileSync(path.join(root, '가.txt'), '가');
require('./sftp-server').startServer(2531, 'utf8', root);
const P = { id: 'a', name: '개발 서버', protocol: 'ssh', host: '127.0.0.1', port: 2531, username: 'test', encoding: 'utf8', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') };
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P] }));

T.run(async ({ win, js, until, quiet, btn, title, body, press, click, check, shot }) => {
  const J = JSON.stringify, F = `App.active.dock.files`, top = `document.querySelector('.modal-back:last-child')`;
  const up = () => until(`document.querySelector('.modal-back')`), gone = () => until(`!document.querySelector('.modal-back')`);
  /** 메뉴를 줄마다: 빨간 것은 앞에 !, 구분선은 - */
  const menu = () => js(`[...document.querySelectorAll('#ctxMenu > *')].map((x) => x.className === 'ctx-sep' ? '-' : (x.classList.contains('danger') ? '!' : '') + x.firstChild.textContent)`);
  const pick = (t) => js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].find((x) => x.textContent.includes(${J(t)})).click(); true`);
  const right = (sel) => js(`(() => { const e = ${sel}, r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 40, clientY: r.y + 8 })); return true; })()`);
  const hot = () => js(`[...${top}.querySelectorAll('.hot')].map((x) => x.textContent).join('|')`);
  const reds = () => js(`[...${top}.querySelectorAll('.modal-btns .danger, .modal-btns .danger-text')].map((x) => x.textContent).join('|')`);
  const focus = () => js(`document.activeElement.textContent`);
  /** 색이 아니라 사람이 읽을 수 있는지: 글자와 뒤 배경의 대비 */
  await js(`window.ratio = (e) => { const rgb = (c) => c.match(/[\\d.]+/g).map(Number), lum = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
    let b = e, bg; for (; b; b = b.parentElement) { bg = rgb(getComputedStyle(b).backgroundColor); if (bg.length < 4 || bg[3] === 1) break; } const [x, y] = [lum(rgb(getComputedStyle(e).color)), lum(bg)].sort((p, q) => q - p); return Math.round((x + .05) / (y + .05) * 10) / 10; }; true`);
  const read = async (name, sel) => {
    for (const t of ['light', 'dark']) {
      await js(`document.documentElement.dataset.theme !== '${t}' && Settings.set('theme', '${t}'); true`); await quiet();
      const c = await js(`ratio(${sel})`); check(`${name}: 글자 대비 4.5 이상 (${t})`, c >= 4.5, c);
    }
  };
  win.setSize(1296, 839); await until(`typeof App === 'object' && State.profiles.length`); await quiet();

  /* ---------- 프로그램 제거 ---------- */
  await js(`State.info.canRemove = true; true`); await click('#btnProfileMenu'); let m = await menu();
  check('제거는 맨 아래, 구분선 다음, 빨간 글씨', m.slice(-2).join() === '-,!RemoteManager 제거…', m); check('그 메뉴에서 빨간 것은 하나', m.filter((x) => x[0] === '!').length === 1, m);
  await shot('01-remove-menu'); await read('빨간 메뉴', `document.querySelector('#ctxMenu .danger')`);
  await pick('RemoteManager 제거'); await up(); await until(`document.activeElement.textContent === '취소'`);
  check('무엇이 남고 무엇이 지워지는지 알려 주고 초점은 취소', /아직 지워지는 것은 없습니다/.test(await body()) && /파일은 지우지 않습니다/.test(await body()) && await focus() === '취소', [await body(), await focus()]);
  await shot('02-remove-confirm'); await press('Return'); check('Enter 만으로는 꺼지지 않음', await gone());
  await js(`State.info.canRemove = false; true`); await click('#btnProfileMenu'); m = await menu(); check('지울 것이 없는 곳에서는 구분선도 없음', m[m.length - 1] === '데이터 폴더 열기', m); await press('Escape');

  /* ---------- 다시 할 수 있는 것은 빨갛지 않다 ---------- */
  await js(`App.goServer(Profiles.byId('a')); true`); await until(`App.active?.dock?.term?.state === 'open' && ${F}?.remote.view.length && ${F}.local.cwd`); await quiet();
  await js(`${F}.el.querySelector('.more-btn').click(); true`); m = await menu(); check('연결 끊기는 보통 글씨, 맨 아래', /^⏏ 파일 연결 끊기/.test(m[m.length - 1]) && !m.some((x) => x[0] === '!'), m); await press('Escape');
  await js(`App.active.dock.term.rightClick({ clientX: 500, clientY: 300 }); true`); m = await menu();
  check('터미널: 화면 지우기는 보통, 제안 기록 지우기만 빨갛고 떨어져 있음', m.includes('화면 지우기') && m.slice(-2).join() === '-,!이 서버의 명령 제안 기록 지우기…', m);
  await js(`TermHistory.add(App.active.dock.term.profile, 'uptime'); true`); await pick('제안 기록 지우기'); await up(); check('제안 기록: 되돌릴 수 없다고 알림', await hot() === '되돌릴 수 없습니다' && await reds() === '지우기', [await hot(), await reds()]); await press('Return'); await gone();

  /* ---------- 삭제 ---------- */
  await js(`document.querySelector('#ctxMenu').classList.add('hidden'); ${F}.remote.sel = new Set([${F}.remote.view.find((x) => x.name === '가.txt').path]); ${F}.remote.paintSel(); true`); await quiet();
  await right(`[...${F}.remote.listEl.querySelectorAll('.fname')].find((x) => x.textContent === '가.txt')`); m = await menu(); check('파일 메뉴에서 빨간 것은 삭제뿐', m.filter((x) => x[0] === '!').join() === '!삭제', m); await press('Escape');
  const del = `${F}.remote.removeBtn`; check('위쪽 [삭제] 도 같은 빨간 글씨', await js(`${del}.classList.contains('danger-text') && !${del}.classList.contains('idle')`)); await read('[삭제] 버튼', del); await shot('03-delete-btn');
  const ask = async () => { await js(`${F}.remote.remove(); true`); await up(); await quiet(); };
  await ask(); check('보관하고 지울 때는 겁주지 않음', await hot() === '' && /보관합니다/.test(await body()), [await hot(), await body()]); await btn('취소'); await gone();
  await js(`api.call('backup:setSettings', { enabled: false })`); await ask();
  check('보관을 껐으면 그 부분만 빨갛게', await hot() === '되돌릴 수 없습니다' && await title() === '서버에서 영구 삭제' && !(await js(`/[\\x01\\x02]/.test(${top}.textContent)`)), [await hot(), await title()]);
  await read('확인 창의 빨간 말', `${top}.querySelector('.hot')`); await shot('04-delete-confirm'); await btn('취소'); await gone();

  /* ---------- 덮어쓰기 ---------- */
  const over = async (q) => { await js(`Transfers.conflictBox({ dst: '/srv/가.txt', src: { size: 5, mtime: 2e12 }, existing: { size: 3, mtime: 1e12 }, many: true, waiting: 2, newName: '가 (1).txt', ...${J(q)} }); true`); await up(); await quiet(); return [await reds(), await js(`${top}.querySelector('.after')?.textContent || ''`)]; };
  const no = async () => { await btn('전체 취소'); await gone(); };
  let o = await over({ direction: 'up' }); check('올리기, 보관 꺼짐: 되돌릴 수 없다고 하고 빨갛게', o[0] === '바뀐 파일만 덮어쓰기|서버 파일 바꾸기' && /서버에 있던 내용은 되돌릴 수 없습니다.*꺼져/.test(o[1]), o); check('기본은 건너뛰기', await focus() === '올리지 않기'); await no();
  await js(`api.call('backup:setSettings', { enabled: true })`);
  o = await over({ direction: 'up' }); check('올리기, 보관 켜짐: 30일 보관을 알리고 보통 글씨', o[0] === '' && /30일 동안 보관/.test(o[1]), o); await shot('05-over-kept'); await no();
  o = await over({ direction: 'up', existing: { size: 1e12, mtime: 1e12 } }); check('너무 커서 보관하지 않는 파일', /서버 파일 바꾸기/.test(o[0]) && /넘는 파일은 보관하지/.test(o[1]), o); await no();
  // GitHub 컴퓨터의 D: 처럼 휴지통이 없는 드라이브도 있다 → 있는 드라이브로 (창만 띄우고 쓰지는 않는다)
  const binDrive = [process.cwd(), process.env.SystemRoot || ''].map((d) => path.parse(d).root).find((r) => r && fs.existsSync(path.join(r, '$Recycle.Bin'))) || path.parse(process.cwd()).root;
  o = await over({ direction: 'down', dst: path.join(binDrive, '가.txt') }); check('받기: 내 PC 파일은 휴지통에 남는다고 알리고 보통 글씨', o[0] === '' && /휴지통에 남습니다/.test(o[1]), o); await no();
  o = await over({ direction: 'down', dst: '\\\\server\\share\\가.txt' }); check('받기: 휴지통이 없는 공유 폴더는 되돌릴 수 없음', /내 PC 파일 바꾸기/.test(o[0]) && /내 PC에 있던 내용은 되돌릴 수 없습니다/.test(o[1]), o); await shot('06-over-lost'); await read('덮어쓰기 버튼', `${top}.querySelector('.danger-text')`); await no();
  o = await over({ direction: 'move', onServer: true }); check('서버 안에서 옮기기도 보관', /30일/.test(o[1]), o); await no();
  o = await over({ direction: 'up', folder: true }); check('폴더는 덮어쓰지 않으니 안내도 없음', o[1] === '', o); await no();
  await js(`Edits.conflict('x', { name: '가.txt', path: '/srv/가.txt', size: 3 }); true`); await up(); await quiet(); check('편집 중 서버 파일이 바뀌었을 때도 보관을 알림', /30일 동안 보관/.test(await body()), await body()); await btn('올리지 않기'); await gone();

  /* ---------- 돌던 것이 끊길 때 ---------- */
  await js(`LocalTerms.prototype.okToKill.call({ terms: [{ busy: async () => true }] }, '터미널 끄기', '끄기').then((v) => { window.killed = v; }); true`); await up(); await quiet();
  check('실행 중인 명령이 끝난다는 말과 버튼이 빨갛고 초점은 취소', await hot() === '그 명령도 끝납니다' && await reds() === '끄기' && await focus() === '취소', [await hot(), await reds(), await focus()]); await shot('07-kill');
  await press('Return'); await gone(); check('Enter 만으로는 끊기지 않음', await until(`window.killed === false`));

  /* ---------- 단축키 ---------- */
  const reset = `[...document.querySelectorAll('.modal-back button')].find((b) => b.textContent === '모두 기본값으로')`, keys = async () => { await js(`Help.open('keys'); true`); await until(reset); await quiet(); };
  await keys(); check('바꾼 단축키가 없으면 [모두 기본값으로] 꺼짐', await js(`${reset}.disabled`)); await press('Escape'); await gone();
  await js(`Keys.set(KEY_ACTIONS[0].id, ['Ctrl+Alt+Y']); true`); await keys(); await js(`${reset}.click(); true`); await until(`document.querySelectorAll('.modal-back').length === 2`); await quiet();
  check('바로 바꾸지 않고 몇 개가 사라지는지 물음', /단축키 1개/.test(await body()) && await focus() === '취소', [await body(), await focus()]); await shot('08-keys');
  await btn('취소'); check('취소하면 그대로', await js(`Keys.isCustom(KEY_ACTIONS[0].id)`)); await js(`${reset}.click(); true`); await until(`document.querySelectorAll('.modal-back').length === 2`); await btn('기본값으로');
  check('고르면 기본값으로', await until(`!Keys.isCustom(KEY_ACTIONS[0].id) && ${reset}.disabled`)); await press('Escape'); await gone();
  await js(`Settings.set('theme', 'dark'); true`);
});
