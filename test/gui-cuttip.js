'use strict';
/** GUI 점검: …로 잘린 이름에 마우스를 대면 전체 이름이 바로 뜨는지 — 파일·서버·탭, 움직이는 중·새로 고침 중에도, 누르면 치우기, 안 잘린 것에는 안 뜨기 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('cuttip');
const root = T.mk('root'), LONG = '2026년 12월 운영 서버 점검 결과 보고서 최종본 (검토 의견 반영) - 관리팀 공유용 첨부 자료 모음 전체 목록 정리.xlsx', NEXT = LONG.replace('2026', '2027');
for (const n of [LONG, NEXT, 'a.txt']) fs.writeFileSync(path.join(root, n), '1');
startServer(2620, 'utf8', root);
const NAME = '운영 1호기 결제 승인 배치 서버 (야간 작업용, 재시작 금지)';
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: NAME, group: '', protocol: 'ssh', host: '127.0.0.1', port: 2620, username: 'test', encoding: 'utf8', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));

T.run(async ({ win, js, until, quiet, sleep, clickXY, shot, check }) => {
  win.setSize(1100, 760); await until(`document.querySelectorAll('.profile').length === 1`); await js(`localStorage.setItem('srvTipDone', '1'); true`); await js(`App.openFiles(Profiles.byId('a')); true`); await until(`App.active?.state === 'open'`); await quiet();
  const wc = win.webContents, move = (x, y) => wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  const F = (n) => `[...App.active.el.querySelectorAll('.c-name .fname')].find((x) => x.textContent === ${JSON.stringify(n)})`;
  const at = (e, dx = 20) => js(`(() => { const r = ${e}.getBoundingClientRect(); return [r.left + ${dx}, r.top + r.height / 2, r.top, r.left]; })()`);
  const tip = () => js(`(() => { const b = CutTip.box; if (b.classList.contains('hidden')) return null; const r = b.getBoundingClientRect(); return { text: b.querySelector('.cut-text').textContent, more: b.querySelector('.cut-more')?.textContent || '', x: r.left, y: r.top, r: r.right, b: r.bottom }; })()`);
  const soon = async (text) => { const t0 = Date.now(); let t; do { t = await tip(); if (t && t.text === text) return Date.now() - t0; await sleep(10); } while (Date.now() - t0 < 1500); return 9999; };
  const away = async () => { move(550, 730); await sleep(120); };

  let p = await at(F(LONG)); check('이름이 잘려 있음', await js(`${F(LONG)}.scrollWidth > ${F(LONG)}.clientWidth`)); await js(`window.__title = ${F(LONG)}.parentNode.title; true`); move(p[0], p[1]);
  let ms = await soon(LONG); check('대면 바로 전체 이름', ms < 400, ms); let t = await tip(); check('이름이 있던 그 자리에, 화면 안에', Math.abs(t.y - p[2]) <= 4 && (Math.abs(t.x - p[3]) <= 8 || t.r >= await js('innerWidth') - 6) && t.r <= await js('innerWidth'), [t, p]);
  await sleep(700); t = await tip(); check('더 머물면 권한도', /권한/.test(t.more), t); check('느린 풍선말은 겹치지 않음', await js(`${F(LONG)}.parentNode.title`) === ''); await shot('01-file');
  await js(`App.active.remote.refresh().then(() => true)`); await sleep(400); check('목록이 새로 고쳐져도 그대로', (await tip())?.text === LONG, await tip());
  p = await at(F(NEXT)); move(p[0], p[1]); ms = await soon(NEXT); check('다음 줄로 옮기면 이어서 바로', ms < 200, ms); check('앞 줄의 풍선말은 돌려놓음', await js(`${F(LONG)}.parentNode.title === window.__title`));

  await away(); check('벗어나면 사라짐', !(await tip())); p = await at(F(LONG)); for (let i = 0; i < 25; i++) { move(p[0] + i * 3, p[1] + (i % 2)); await sleep(15); } check('계속 움직여도 뜸', (await tip())?.text === LONG);
  await away(); const ic = await at(`${F(LONG)}.previousSibling`, 5); move(ic[0], ic[1]); check('아이콘에 대도 뜸', await soon(LONG) < 400);
  await away(); p = await at(F(LONG)); move(p[0], p[1]); await soon(LONG); await clickXY(p[0], p[1]); await sleep(300); check('누르면 치우고 고르기는 그대로', !(await tip()) && await js(`${F(LONG)}.closest('.frow, .sel, tr, [class*=row]').className.includes('sel')`), await js(`${F(LONG)}.parentNode.parentNode.className`));
  await away(); p = await at(F('a.txt'), 5); move(p[0], p[1]); await sleep(300); check('안 잘린 이름에는 안 뜸', !(await tip()), await tip()); await away();
  for (const [what, e] of [['서버 목록', `document.querySelector('.profile .pname')`], ['탭', `App.active.titleEl`]]) { p = await at(e); move(p[0], p[1]); await sleep(350); t = await tip(); check(`${what}의 긴 이름도 바로`, !!t && t.text.includes(NAME), t); if (what === '서버 목록') await shot('02-server'); await away(); }
});
