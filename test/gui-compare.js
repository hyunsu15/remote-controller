'use strict';
/**
 * GUI 점검: 💻 내 PC 탭의 ⇆ 비교 — 두 파일(고르는 방법마다), 글자가 아닌 파일, 두 폴더, 폴더 비교에서 파일 비교로, 찾아가기.
 *   npx electron test/gui-compare.js <출력폴더>
 * 서버를 쓰지 않는다. 실패가 있으면 종료 코드 1.
 */
const fs = require('fs'), path = require('path');
const T = require('./lib/gui')('compare');
const { ud, mk } = T;
const left = mk('왼쪽'), right = mk('오른쪽'), t0 = new Date('2026-01-02T03:04:05'), t1 = new Date('2026-02-02T03:04:05');
const put = (d, n, s, t = t0) => { const f = path.join(d, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); fs.utimesSync(f, t, t); };
put(left, '설정.yml', '하나\n둘\n셋\n'); put(right, '설정.yml', '하나\n두울\n셋\n', t1);
put(left, '가.txt', '하나\n'); put(left, '나.txt', '하나\n'); put(right, '다른이름.txt', '하나\n둘\n');
put(left, '그림.png', Buffer.from([0, 1, 2, 0])); put(right, '그림.png', Buffer.from([0, 1, 9, 0]));
put(left, '속/깊은/a.txt', 'aaa'); put(right, '속/깊은/a.txt', 'bbb'); put(left, '속/왼쪽만.txt', 'x'); put(right, '오른쪽만.txt', 'x'); put(left, '줄.txt', 'a\nb\n'); put(right, '줄.txt', 'a\r\nb\r\n');
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [] }));
const J = JSON.stringify;

T.run(async ({ win, js, until, quiet, press, btn, title, body, toasts, clear, menu, shot, check }) => {
  win.setSize(1366, 800);
  await js(`localStorage.setItem('pcLast_pcA', ${J(left)}); localStorage.setItem('pcLast_pcB', ${J(right)}); localStorage.setItem('pcTipDone','1'); document.querySelector('#btnLocalFiles').click(); window.T = App.active; true`);
  await until(`T.a.view.length && T.b.view.length`); await quiet();
  const pick = (p, a) => js(`(() => { const p = T.${p}; p.sel = new Set(p.view.filter(e => ${J(a)}.includes(e.name)).map(e => e.path)); p.paintSel(); return p.sel.size; })()`);
  const go = async () => { await js(`[...T.el.querySelectorAll('.toolbar button')].find(b => b.textContent === '⇆ 비교').click(); true`); await quiet(); };
  const opened = (t) => until(`document.querySelector('.modal-back:last-child .modal-title')?.textContent.includes(${J(t)})`);
  const labels = () => js(`[...document.querySelectorAll('.modal-back:last-child .diff-label')].map(x => x.textContent)`);
  const close = async () => { await btn('닫기'); await quiet(); };

  check('도구 모음이 넘치지 않음', await js(`(() => { const t = T.el.querySelector('.toolbar'); return t.scrollWidth <= t.clientWidth && t.clientHeight < 50; })()`), await js(`(() => { const t = T.el.querySelector('.toolbar'); return [t.scrollWidth, t.clientWidth, t.clientHeight]; })()`));

  /* ---------- 두 파일 ---------- */
  await pick('a', ['가.txt']); await pick('b', ['다른이름.txt']); await go(); check('양쪽에서 하나씩', await opened('가.txt ↔ 다른이름.txt'), await title());
  let l = await labels(); check('왼쪽 파일이 왼쪽에', l[0].startsWith(path.join(left, '가.txt')) && l[1].startsWith(path.join(right, '다른이름.txt')), l); await close();
  await js(`T.activePane = T.b; true`); await go(); await opened('가.txt ↔'); l = await labels(); check('오른쪽 패널에서 시작해도 자리는 그대로', l[0].startsWith(left), l); await close(); await js(`T.activePane = T.a; true`);
  await pick('b', []); await pick('a', ['가.txt', '나.txt']); await js(`T.a.menu({ clientX: 300, clientY: 200 }); true`); check('두 개를 고르면 우클릭에 바로', (await menu()).includes('⇆ 고른 두 파일 비교'), await menu()); await js(`hideMenu(); true`); await go(); check('한쪽에서 두 개, 내용이 같으면 같다고', await opened('가.txt ↔ 나.txt') && /내용이 같습니다/.test(await body()), await body()); await close();
  await pick('a', ['설정.yml']); await go(); check('하나만 고르면 반대쪽의 같은 이름', await opened('파일 비교 — 설정.yml') && await until(`document.querySelectorAll('.modal-back .CodeMirror-merge-l-chunk').length`)); await shot('01-files'); await close();
  await js(`T.a.menu({ clientX: 300, clientY: 200 }); true`); await js(`[...document.querySelectorAll('#ctxMenu .has-sub')].pop().click(); true`); check('우클릭 → 더보기에도', await js(`[...document.querySelectorAll('.ctx-sub .ctx-item')].some(x => x.textContent.includes('⇆ 오른쪽 "설정.yml" 와 비교'))`), await js(`document.querySelector('.ctx-sub')?.textContent`)); await js(`hideMenu(); true`);
  await pick('a', ['줄.txt']); await go(); await opened('줄.txt'); check('줄바꿈만 다르면 그렇게 알림', /줄바꿈 방식/.test(await body()), await body()); await close();
  await pick('a', ['그림.png']); await go(); await opened('그림.png'); check('글자 파일이 아니면 같은지만', /글자 파일이 아니라서/.test(await body()) && /내용이 다릅니다/.test(await body()), await body()); await shot('02-binary'); await close();
  await pick('a', ['가.txt']); await go(); check('짝이 없으면 고르는 법을 알림', /하나씩/.test(await toasts()) && !(await title()), await toasts()); await clear();

  /* ---------- 두 폴더 ---------- */
  await pick('a', []); await go(); await opened('폴더 비교'); await until(`document.querySelectorAll('.cmp-item').length`); await quiet();
  const rows = () => js(`[...document.querySelectorAll('.cmp-item')].map(r => r.querySelector('.sync-name').textContent + ':' + r.querySelector('.sync-why').textContent)`);
  let r = await rows(); check('고른 것이 없으면 두 폴더: 하위까지 다른 것만', r.length === 9 && r.includes('속/깊은/a.txt:내용이 다름') && r.includes('속/왼쪽만.txt:왼쪽에만 있음') && r.includes('설정.yml:크기가 다름 · 오른쪽이 더 새것'), r); await shot('03-folders');
  await js(`[...document.querySelectorAll('.sync .seg button')].find(b => /^오른쪽에만/.test(b.textContent)).click(); true`); r = await rows(); check('한쪽에만 있는 것만 보기', r.length === 2 && r.every((x) => /오른쪽에만/.test(x)), r);
  await js(`document.querySelector('.sync .seg button').click(); [...document.querySelectorAll('.cmp-item')].find(r => /깊은/.test(r.textContent)).querySelector('button').click(); true`); check('다른 파일을 누르면 나란히', await opened('파일 비교 — a.txt')); await close(); check('닫으면 폴더 비교로 돌아옴', await title() === '⇆ 폴더 비교', await title());
  await js(`[...document.querySelectorAll('.cmp-item')].find(r => /왼쪽만/.test(r.textContent)).querySelector('button').click(); true`);
  check('찾아가기: 창을 닫고 그 폴더에서 골라 줌', await until(`!document.querySelector('.modal-back') && T.a.cwd === ${J(path.join(left, '속'))} && T.a.selected()[0]?.name === '왼쪽만.txt'`) && await js(`T.b.cwd`) === right, [await js(`T.a.cwd`), await js(`T.b.cwd`)]);
  await js(`T.a.go(${J(right)}).then(() => true)`); await js(`Compare.folders(T, T.a.cwd, T.b.cwd); true`); await quiet(); check('같은 폴더끼리는 알림', /같은 폴더입니다/.test(await toasts()) && !(await title()), await toasts()); await clear();

  /* ---------- 좁은 창 ---------- */
  const two = []; let full = 0;
  for (let w = 1366; w >= 900; w -= 14) { win.setSize(w, 640); await quiet(); const [h, c] = await js(`[T.el.firstChild.offsetHeight, T.el.classList.contains('pc-compact')]`); if (h >= 45) two.push(w); if (!c) full = w; }
  check('어느 너비에서도 툴바는 한 줄', !two.length, two); check('1366 에서는 단추를 다 보여 줌', full > 0 && full <= 1366, full);
  win.setSize(900, 640); await quiet();
  const bar = await js(`(() => { const b = T.el.querySelector('.pc-cmp'), t = T.el.firstChild; return { shown: b.offsetWidth > 0, right: b.getBoundingClientRect().right <= innerWidth, bar: t.offsetHeight }; })()`);
  check('좁아도 ⇆ 비교 단추가 보이고 툴바는 한 줄', bar.shown && bar.right && bar.bar < 45, bar); await shot('04-narrow'); await js(`[...T.el.querySelectorAll('.toolbar .more-btn')].pop().click(); true`); check('좁으면 ⋯ 파일 더보기에서', (await menu()).filter((x) => x.startsWith('⇆')).length >= 2 && await js(`(() => { const t = T.el.querySelector('.toolbar'); return t.scrollWidth <= t.clientWidth; })()`), [await menu(), await js(`(() => { const t = T.el.querySelector('.toolbar'); return [t.scrollWidth, t.clientWidth, t.clientHeight]; })()`)]); await press('Escape');
});
