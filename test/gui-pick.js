'use strict';
/**
 * GUI 점검: 서버가 많을 때 고르기 (일괄 명령, 스크립트): 거르기, 그룹째, 전체·해제, 개수와 버튼 글. 알림이 버튼을 가리지 않는지
 *   npx electron test/gui-pick.js <출력폴더>
 */
const fs = require('fs'), path = require('path');
const T = require('./lib/gui')('pick');
const { ud } = T;

const G = [['운영', 14], ['개발', 9], ['', 3]];
const profiles = G.flatMap(([g, n], k) => Array.from({ length: n }, (_, i) => ({ id: `s${k}_${i}`, name: `${g || '기타'} ${i % 2 ? 'db' : 'web'}${i + 1}${k === 1 && i === 0 ? ' 아주 긴 이름의 서버라서 한 줄에 다 들어가지 않습니다' : ''}`, group: g, protocol: 'ssh', host: `10.0.${k}.${i + 1}`, port: 22, username: 'app', encoding: 'utf8', color: '#57c27a' })));
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [...profiles, { id: 'ftp', name: 'FTP 전용', group: '운영', protocol: 'ftp', host: 'f', port: 21, username: 'x', encoding: 'utf8' }] }));

T.run(async ({ win, js, until, check, quiet, shot }) => {
  win.setSize(1180, 760); await until(`document.querySelectorAll('.profile').length === 27`);
  let P = '', run = '';
  const count = () => js(`${P}.count.textContent`), label = () => js(`${run}.textContent`), rows = () => js(`${P}.list.querySelectorAll('.batch-host').length`);
  const filter = (v) => js(`(() => { const i = ${P}.filter; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const group = (n) => js(`[...${P}.list.querySelectorAll('.batch-group')].find((x) => x.textContent.startsWith('${n}')).querySelector('input').click(); true`), hit = (b) => js(`${P}.${b}.click(); true`);
  const fits = () => js(`${P}.list.scrollWidth <= ${P}.list.clientWidth && [...${P}.bar.children].every((x) => x.scrollWidth <= x.clientWidth + 1)`);
  const common = async (where) => {
    check(`${where}: SSH 서버만 모두 보임`, await rows() === 26 && await count() === '0개 선택', [await rows(), await count()]);
    await group('개발'); check(`${where}: 그룹째 고르면 개수와 버튼에`, await count() === '9개 선택' && await label() === '▶ 9개 서버에서 실행', [await count(), await label()]);
    await filter('운영 DB'); check(`${where}: 거르면 맞는 것만, 안 보이는 것도 골라 둔 채로`, await rows() === 7 && await count() === '9개 선택 (9개 안 보임)', [await rows(), await count()]);
    await hit('allBtn'); check(`${where}: 전체는 보이는 것만`, await count() === '16개 선택 (9개 안 보임)' && await label() === '▶ 16개 서버에서 실행', [await count(), await label()]); await quiet(); await shot(where === '일괄 명령' ? '01-batch' : '02-script');
    await hit('noneBtn'); await filter('10.0.2'); check(`${where}: 주소로도 거름`, await rows() === 3); await filter('없는 서버'); check(`${where}: 맞는 것이 없으면 알림`, /맞는 서버가 없습니다/.test(await js(`${P}.list.textContent`)));
    await filter(''); await js(`${P}.list.querySelector('.batch-host input').click(); true`); const part = await js(`[...${P}.list.querySelectorAll('.batch-group')].map((g) => g.querySelector('input').indeterminate).join()`);
    check(`${where}: 일부만 고른 그룹은 중간 표시, 누른 칸에 초점이 남음`, part.split(',').filter((x) => x === 'true').length === 1 && await js(`document.activeElement.dataset.id`) !== undefined, part);
    check(`${where}: 글이 넘치지 않음`, await fits()); await hit('noneBtn'); check(`${where}: 해제하면 0개`, await count() === '0개 선택');
  };
  await js(`App.openBatch(); true`); P = 'App.active.hosts'; run = 'App.active.runBtn'; await quiet(); await common('일괄 명령'); check('고른 것이 없으면 그냥 실행', await label() === '▶ 실행'); await group('개발');
  await js(`App.openScripts(); true`); await until(`App.active.kind === 'scripts'`); await js(`App.active.newScript('remote').then(() => true)`); await quiet();
  // 스크립트 화면은 고른 것이 편집 내용이다: 화면에서 찾는다
  await js(`(() => { const e = App.active.editor, q = (s) => e.querySelector(s), b = [...e.querySelectorAll('.sp-bar button')]; window.pk = { get list() { return q('.target-list'); }, bar: q('.sp-bar'), filter: q('.sp-filter'), count: q('.sp-count'), allBtn: b[0], noneBtn: b[1] }; window.pr = q('.sc-actions .btn.primary'); return true; })()`); P = 'pk'; run = 'pr';
  await common('스크립트'); check('고른 것이 없으면 대상 서버에서 실행', await label() === '▶ 대상 서버에서 실행'); await group('개발'); await hit('allBtn'); check('고치면 저장 안 됨 표시', /^●/.test(await js(`App.active.saveBtn.textContent`)));
  check('저장하면 고른 서버가 남음', await js(`App.active.save(true).then((s) => s.targets.length)`) === 26);

  // 알림이 버튼을 가리지 않음
  const clearOf = (sel) => js(`(() => { const t = document.querySelector('#toasts').getBoundingClientRect(); return [...document.querySelectorAll('${sel}')].every((x) => { const r = x.getBoundingClientRect(); return t.height > 20 && (r.bottom <= t.top || r.top >= t.bottom || r.right <= t.left || r.left >= t.right); }); })()`);
  await js(`document.querySelectorAll('.toast').forEach((x) => x.remove()); toast('시험 오류입니다. '.repeat(12), 'error'); toast('저장했습니다.', 'ok', 60000); true`); await quiet();
  check('알림이 스크립트의 실행·저장·삭제를 가리지 않음', await clearOf('.sc-actions button'));
  await js(`confirmBox('작은 창', '글'); true`); await quiet(); check('작은 창이 뜨면 창과 겹치지 않음', await clearOf('.modal')); await js(`document.querySelector('.modal-btns button').click(); modal({ title: '큰 창', width: 1100, body: el('div', { style: { height: '620px' } }), buttons: [{ label: '닫기' }] }); true`); await quiet();
  check('큰 창이면 버튼을 가리지 않음', await clearOf('.modal-btns button')); await js(`document.querySelector('.modal-btns button').click(); true`); await quiet(); check('닫으면 다시 아래 버튼 위로', await clearOf('.sc-actions button') && !(await js(`document.body.classList.contains('toast-up')`)));
});
