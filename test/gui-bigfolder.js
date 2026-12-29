'use strict';
/**
 * GUI 점검: 파일이 아주 많은 폴더. 보이는 줄만 만들어도 스크롤·키보드·고르기·찾기가 전부 만든 것과 똑같은지.
 *   npx electron test/gui-bigfolder.js <출력폴더>
 */
const fs = require('fs'), path = require('path');
const T = require('./lib/gui')('bigfolder');
const { ud, mk } = T, big = mk('큰폴더');
fs.mkdirSync(path.join(big, '가_폴더')); fs.writeFileSync(path.join(big, '가_폴더', '안.txt'), '');
for (let i = 0; i < 1200; i++) fs.writeFileSync(path.join(big, `파일_${i}.log`), '');
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [] }));

T.run(async ({ win, js, until, quiet, check }) => {
  const J = JSON.stringify;
  win.setSize(1280, 800); win.show(); win.focus(); await until(`typeof App === 'object' && document.querySelector('#btnLocalFiles')`);
  await js(`App.openLocal(); true`); await until(`App.active?.activePane?.cwd`); await quiet();
  await js(`window.P = App.active.activePane; P.go(${J(big)}).then(() => true)`); await quiet();
  /** 화면에 있는 줄이 이어져 있고, 제자리에 있고, 보이는 곳을 빈틈없이 채우는지 */
  await js(`window.look = () => {
    const box = P.listEl.getBoundingClientRect(), rows = [...P.listEl.querySelectorAll('.frow[data-path]')], h = rows[0].getBoundingClientRect().height, head = P.listEl.querySelector('.parent').getBoundingClientRect().bottom;
    const at = rows.map((r) => P.view.findIndex((e) => e.path === r.dataset.path)), bad = [];
    if (at.some((x, i) => i && x !== at[i - 1] + 1)) bad.push('이어지지 않음');
    if (rows.some((r, i) => Math.abs(r.getBoundingClientRect().top - (head + at[i] * h)) > 2)) bad.push('자리가 다름');
    const lastRow = rows[rows.length - 1].getBoundingClientRect();
    if (at[0] > 0 && rows[0].getBoundingClientRect().top > box.top) bad.push('위가 빔');
    if (at[at.length - 1] < P.view.length - 1 && lastRow.bottom < box.bottom) bad.push('아래가 빔');
    if (rows.some((r) => r.classList.contains('sel') !== P.sel.has(r.dataset.path))) bad.push('고른 표시가 다름');
    const seen = rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= box.top - 1 && b.bottom <= box.top + P.listEl.clientHeight + 1; }).map((r) => r.querySelector('.fname').textContent);
    return { bad, rows: rows.length, first: seen[0], last: seen[seen.length - 1], seen };
  }; window.press = (key, o = {}) => P.listEl.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...o }));
  window.settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); true`);
  const look = async () => { await js(`settle().then(() => true)`); return js(`look()`); };
  const fine = async (name, more = () => true) => { const l = await look(); check(name, !l.bad.length && l.rows < 200 && more(l), { ...l, seen: undefined }); return l; };

  await fine('1,201개 중 보이는 줄만 만듦', (l) => l.first === '가_폴더');
  check('개수는 모두', await js(`P.status.textContent`) === '1201개 항목', await js(`P.status.textContent`));
  const jumps = await js(`(async () => { const out = []; const max = P.listEl.scrollHeight; for (const f of [.5, .503, .51, .49, .1, .98, 1, 0, .3, .31, .32, .33, .2]) { P.listEl.scrollTop = max * f; await settle(); const l = look(); if (l.bad.length || l.rows > 200) out.push(f + ': ' + l.bad); } return out; })()`);
  check('어디로 스크롤해도 줄이 제자리', !jumps.length, jumps);
  await js(`press('End'); true`); await fine('End: 마지막 줄까지 보임', (l) => l.last === '파일_1199.log');
  await js(`press('ArrowUp'); press('PageUp'); true`); await fine('↑·PageUp 은 거기서부터', (l) => l.seen.length > 5);
  const cur = await js(`[...P.sel][0].split(/[\\\\/]/).pop()`); check('고른 줄이 보임', (await look()).seen.includes(cur), cur);
  await js(`press('Home'); true`); await fine('Home', (l) => l.first === '가_폴더');
  await js(`press('End', { shiftKey: true }); true`); await fine('Shift+End 는 모두 고름'); check('고른 개수', await js(`P.selected().length`) === 1201);
  await js(`P.selectByPath(P.view[700].path); true`); const mid = await fine('먼 파일로 바로 가기', (l) => l.seen.includes('파일_699.log'));
  await js(`P.refresh().then(() => true)`); await quiet(); const again = await fine('새로 고쳐도 보던 자리', (l) => l.first === mid.first); void again;
  await js(`P.filterInput.value = '파일_11'; P.renderList(); true`); let l = await look();
  check('찾아서 적어지면 모두 만듦', l.rows === 111 && await js(`!P.win`), l.rows);
  await js(`P.filterInput.value = ''; P.renderList(); P.listEl.scrollTop = 9000; true`); await fine('찾기를 지우면 다시 보이는 줄만');
  win.setSize(1280, 1000); await quiet(); await fine('창을 키우면 더 채움'); win.setSize(1280, 800); await quiet();
  await js(`document.documentElement.style.fontSize = '18px'; P.listEl.scrollTop += 1; true`); await fine('글자를 키워도 줄이 제자리'); await js(`document.documentElement.style.fontSize = ''; P.listEl.scrollTop = 9000; true`);
  await js(`(async () => { const v = P.el.closest('.tabview'); v.style.display = 'none'; await settle(); P.renderList(); await settle(); v.style.display = ''; await settle(); return true; })()`); await fine('가려진 동안 다시 그려도 돌아오면 채워짐');

  // 끄는 줄은 멀리 스크롤해도 남아 있어야 끌기가 끝난다
  const kept = await js(`(async () => { P.listEl.scrollTop = 0; await settle(); const r = P.listEl.querySelectorAll('.frow[data-path]')[2]; FileDrag.begin(P); for (let i = 1; i <= 40; i++) { P.listEl.scrollTop = i * 200; await settle(); } const on = r.isConnected, bad = look().bad; FileDrag.end(); P.listEl.scrollTop += 2000; await settle(); return { on, bad, after: look().rows }; })()`);
  check('끄는 동안 그 줄은 없애지 않고, 놓으면 다시 정리', kept.on && !kept.bad.length && kept.after < 200, kept);

  await js(`press('Home'); P.listEl.querySelector('.frow.dir').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`); await until(`P.view.length === 1 && P.view[0].name === '안.txt'`);
  check('더블클릭으로 폴더 열기, 작은 폴더는 전부', await js(`!P.win && P.listEl.querySelectorAll('.frow').length === 2`));

  // 2만 개: 화면에 만드는 요소가 늘지 않는지
  const many = await js(`(async () => { P.entries = [...Array(20000)].map((_, i) => ({ name: 'f' + i, path: P.cwd + '/f' + i, isDir: false, size: i, mtime: 1e12, perm: '' })); P.renderList(); await settle(); const l = look(); press('End'); await settle(); const e = look(); return { bad: [...l.bad, ...e.bad], nodes: P.listEl.querySelectorAll('*').length, last: e.last }; })()`);
  check('2만 개도 요소는 2천 개 아래, 끝까지 갈 수 있음', !many.bad.length && many.nodes < 2000 && many.last === 'f19999', many);
});
