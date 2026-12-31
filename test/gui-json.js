'use strict';
/** GUI 점검: 터미널·로그에 나온 JSON 에 마우스를 대면 [{ } 보기 좋게] → 정리한 창 (진짜 마우스) */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('json');
const root = T.mk('root');
const J = JSON.stringify({ orderNo: 1, status: 'PAID', customer: { name: '홍길동', grade: 'VIP', memo: '배송 전 연락 부탁드립니다. 문 앞에 두지 마세요' }, items: Array.from({ length: 9 }, (_, i) => ({ sku: 'A-' + (i + 1), qty: i + 1, name: '상품 ' + (i + 1) })), ok: true }).replace('"orderNo":1', '"orderNo":12345678901234567890');
fs.writeFileSync(path.join(root, 'app.log'), `2026-12-31 10:00:00 INFO 시작\n2026-12-31 10:00:01 INFO res=${J} 12ms\n2026-12-31 10:00:02 INFO 끝\n`);
startServer(2621, 'utf8', root);
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2621, username: 'test', encoding: 'utf8', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));

T.run(async ({ win, js, until, quiet, sleep, btn, clickXY, menu, press, type, shot, check }) => {
  win.setSize(1200, 800); await until(`document.querySelectorAll('.profile').length === 1`); await js(`localStorage.setItem('termTipDone', '1'); App.openTerminal(Profiles.byId('a')); true`); await until(`App.active?.state === 'open' && App.active.ready`); await quiet(); await js(`window.M = App.active; true`);
  const move = (x, y) => win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) }), say = (s) => js(`new Promise((r) => { M.term.reset(); M.term.write(${JSON.stringify(s)}, () => r(true)); })`);
  const cell = (x, y) => js(`(() => { const s = M.box.querySelector('.xterm-screen').getBoundingClientRect(); return [s.left + s.width / M.term.cols * (${x} + .5), s.top + s.height / M.term.rows * (${y} + .5)]; })()`);
  const chip = () => js(`(() => { const c = document.querySelector('.json-chip'); if (!c) return null; const r = c.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.left, r.bottom, document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === c]; })()`);
  const soon = async (want = true) => { const t0 = Date.now(); while (Date.now() - t0 < 1500) { if (!!(await chip()) === want) return Date.now() - t0; await sleep(10); } return 9999; };
  const text = () => js(`JsonView.cm.getValue()`), opened = () => until(`document.querySelector('.json-host .CodeMirror')`), close = async () => { await btn('닫기'); await until(`!document.querySelector('.modal')`); };

  // 터미널: 여러 줄로 꺾인 JSON
  await say(`$ curl -s localhost/api/order\r\n2026-12-31 INFO body=${J} 12ms\r\n[INFO] done [1, 2]\r\n$ `); const rows = await js(`M.term.buffer.active.cursorY`); check('화면에서 여러 줄로 꺾임', rows >= 5, rows);
  let p = await cell(30, 3); move(p[0], p[1]); let ms = await soon(); check('대면 바로 버튼', ms < 400, ms); await shot('01-chip');
  let c = await chip(); check('버튼이 가려지지 않고 마우스 가까이', c[4] && Math.abs(c[3] - p[1]) < 40 && Math.abs(c[2] - p[0]) < 40, [c, p]);
  move(c[0], c[1]); await sleep(700); check('버튼으로 옮겨 가도 남아 있음', !!(await chip())); await clickXY(c[0], c[1]); await opened(); await quiet();
  const t = await text(); check('정리한 창', /^\{\n {2}"orderNo": 12345678901234567890,/.test(t) && t.includes('    { "sku": "A-1", "qty": 1, "name": "상품 1" },') && t.includes('"name": "홍길동"'), t); check('원래 출력은 그대로', await js(`M.outputText().replace(/\\n/g, '').includes('"status":"PAID"')`)); await shot('02-view');
  check('접는 표시가 처음부터 보임', await js(`document.querySelectorAll('.json-host .CodeMirror-foldgutter-open').length`) === 3);
  await type('sku'); check('찾기: 바로 칠 수 있고 개수가 나옴', await until(`document.querySelector('.json-n').textContent === '1/9'`), await js(`document.querySelector('.json-n').textContent`)); await press('Return'); check('Enter 로 다음', await until(`document.querySelector('.json-n').textContent === '2/9'`) && await js(`!!document.querySelector('.json-view')`));
  const click = (l) => js(`[...document.querySelectorAll('.json-head button')].find((b) => b.textContent === ${JSON.stringify(l)}).click(); true`);
  await click('모두 접기'); check('모두 접기: 안쪽 묶음만', await js(`JsonView.cm.getAllMarks().filter((m) => m.__isFold).length`) === 2); await shot('03-fold'); await click('펼치기'); check('펼치기', await js(`JsonView.cm.getAllMarks().filter((m) => m.__isFold).length`) === 0);
  await click('복사'); await sleep(200); check('복사: 정리된 전부', require('electron').clipboard.readText().replace(/\r/g, '') === t); await close();
  check('닫으면 커서는 터미널로', await until(`document.activeElement === M.term.textarea`));

  // 아닌 곳, 움직이는 중, 스크롤
  p = await cell(5, 0); move(p[0], p[1]); await sleep(700); check('JSON 이 아닌 곳에는 안 뜸', !(await chip())); p = await cell(3, rows - 1); move(p[0], p[1]); await sleep(250); check('[INFO] 에는 안 뜸', !(await chip()));
  const a = await cell(4, 2); for (let i = 0; i < 20; i++) { move(a[0] + i * 6, a[1]); await sleep(15); } check('움직이는 중에도 뜸', !!(await chip())); await js(`M.box.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 })); true`); check('스크롤하면 치움', !(await chip()));

  // 우클릭: 고른 글자 / 없으면 흐리게
  const item = () => js(`(() => { const x = [...document.querySelectorAll('#ctxMenu > .ctx-item')].find((x) => x.textContent.includes('JSON 보기 좋게')); return x ? x.className : 'no'; })()`);
  await say('$ echo {"a":1}\r\n$ '); p = await cell(0, 1); await clickXY(p[0], p[1], { button: 'right' }); check('우클릭: JSON 이 없으면 흐리게', /disabled/.test(await item()), await item()); await press('Escape');
  await js(`M.term.select(2, 0, 12); true`); await clickXY(p[0], p[1], { button: 'right' }); check('고른 글자에 있으면 쓸 수 있음', !/disabled|no/.test(await item()), await item()); await js(`[...document.querySelectorAll('#ctxMenu > .ctx-item')].find((x) => x.textContent.includes('JSON 보기 좋게')).click(); true`); await opened(); check('짧은 것도 정리', await text() === '{\n  "a": 1\n}', await text()); await close();

  // 끊긴 것
  await say(`${J.slice(0, 300)}`); p = await cell(9, 0); move(p[0] + 40, p[1] + 200); await sleep(100); move(p[0], p[1]); await soon(); c = await chip(); check('첫 줄이면 버튼은 아래에', !!c && c[4], c); await clickXY(c[0], c[1]); await opened(); check('끊긴 JSON 은 알림', /끝까지 나오지 않은/.test(await js(`document.querySelector('.json-note')?.textContent`)) && (await text()).includes('"status": "PAID"')); check('창 안에 스크롤이 겹치지 않음', await js(`(() => { const b = document.querySelector('.modal-body'); return b.scrollHeight <= b.clientHeight + 1; })()`)); await shot('04-cut'); await close();

  // 끄기
  await js(`Settings.set('termJson', false); true`); move(p[0] + 60, p[1]); await sleep(300); check('설정에서 끄면 안 뜸', !(await chip())); await js(`Settings.set('termJson', true); true`);

  // 로그 실시간 보기
  await js(`App.openTail({ profile: Profiles.byId('a'), path: '/app.log', raw: '/app.log', name: 'app.log' }); true`); await until(`App.active.kind === 'tail' && App.active.out.children.length >= 3`); await quiet();
  const tl = await js(`(() => { const r = App.active.out.children[1].getBoundingClientRect(); return [r.left + 300, r.top + r.height / 2, r.top]; })()`); move(tl[0], tl[1]); ms = await soon(); check('로그의 JSON 줄에도', ms < 400, ms); await shot('05-log'); c = await chip(); await clickXY(c[0], c[1]); await opened(); check('로그: 같은 창', await text() === t, await text()); await close();
  move(tl[0], tl[2] - 6); await sleep(700); check('다른 줄에는 안 뜸', !(await chip()));
});
