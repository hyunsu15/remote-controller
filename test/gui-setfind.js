'use strict';
/** GUI 점검: 설정 창 안에서 찾기(Enter 는 저장이 아니라 그 자리로, Esc 는 찾기만 지움), 일괄 명령에서 지난 명령을 보고 와도 쓰던 글이 남는지, 경로 복사 알림 */
const fs = require('fs'), path = require('path'), { clipboard } = require('electron');
const T = require('./lib/gui')('setfind');
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 1, username: 'test', encoding: 'utf8', passwordEnc: '' }] }));

T.run(async ({ win, js, until, quiet, key, click, toasts, clear, shot, check }) => {
  win.setSize(1200, 800); await until(`document.querySelectorAll('.profile').length === 1`);
  const put = async (s) => { await js(`(() => { const i = document.querySelector('.set-find'); i.focus(); i.value = ${JSON.stringify(s)}; i.dispatchEvent(new Event('input')); return true; })()`); await quiet(); };
  const hits = () => js(`[...document.querySelectorAll('.set-hits:not(.hidden) .lp-item')].map((x) => x.textContent)`);
  const page = () => js(`[...document.querySelectorAll('.set-page:not(.hidden)')].map((p) => p.querySelector('.form-label').textContent).join()`);
  const tab = () => js(`document.querySelector('.set-tabs .on')?.textContent || ''`);
  const isOpen = () => js(`!!document.querySelector('.modal-back')`);

  // 설정 찾기
  await js(`Settings.open(); true`); await until(`document.querySelector('.set-find')`); await quiet();
  check('열면 찾기 칸에 커서', await js(`document.activeElement.classList.contains('set-find')`)); check('처음에는 화면 탭', await tab() === '화면' && await page() === '테마', await page()); await shot('01-open');
  await put('다운로드'); let l = await hits(); check('찾은 것만 보임', /^다운로드 위치.*파일$/.test(l[0]) && await page() === '', l); await shot('02-hits');
  await key('Return'); check('Enter: 저장하지 않고 그 줄로', await isOpen() && await tab() === '파일' && await js(`document.querySelector('.form-row.found .form-label').textContent`) === '다운로드 위치', await tab());
  check('그 줄이 보이고 커서도 그 안에', await js(`(() => { const r = document.querySelector('.form-row.found'), a = r.getBoundingClientRect(), b = r.closest('.set-page').getBoundingClientRect(); return r.contains(document.activeElement) && a.top >= b.top - 1 && a.top < b.bottom; })()`)); await shot('03-found');
  await click('.set-find'); check('찾기 칸을 다시 누르면 찾은 것이 또 나옴', (await hits()).length === l.length, await hits());
  await put('커서'); l = await hits(); await key('Down'); check('↓ 로 다음 것', l.length < 2 || await js(`[...document.querySelectorAll('.set-hits .lp-item')].findIndex((x) => x.classList.contains('active'))`) === 1, l);
  await put('ㅋㅌㅊ'); check('없으면 없다고', /맞는 설정이 없습니다/.test(await js(`document.querySelector('.set-hits').textContent`))); await key('Return'); check('없을 때 Enter: 그대로', await isOpen());
  await js(`document.querySelector('.set-find').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })); true`); await quiet(); check('한글 조합 중의 Esc: 창도 찾는 말도 그대로', await isOpen() && await js(`document.querySelector('.set-find').value`) === 'ㅋㅌㅊ');
  await key('Escape'); check('Esc: 찾기만 지우고 보던 탭으로', await isOpen() && await js(`document.querySelector('.set-find').value`) === '' && await tab() === '파일', await tab());
  await put('글꼴'); await js(`[...document.querySelectorAll('.set-tabs button')].find((b) => b.textContent === '보안').click(); true`); await quiet(); check('탭을 누르면 그 탭', await tab() === '보안' && !(await hits()).length, await tab());
  await put(''); await key('Escape'); check('비어 있을 때 Esc: 묻지 않고 닫힘', !(await isOpen()));

  // 일괄 명령: 쓰던 글
  await js(`localStorage.setItem('batchHistory', '["df -h","uptime"]'); App.openBatch(); true`); await until(`App.active?.kind === 'batch'`); await quiet();
  const cmd = () => js(`App.active.cmd.value`), write = (s) => js(`App.active.cmd.focus(); App.active.cmd.value = ${JSON.stringify(s)}; true`), up = () => key('Up', ['alt']), down = () => key('Down', ['alt']);
  check('칸에 Alt+↑↓ 안내', /↑↓ 지난 명령/.test(await js(`App.active.cmd.placeholder`)));
  await write('쓰던 글'); await up(); check('Alt+↑: 지난 명령', await cmd() === 'df -h', await cmd()); await up(); await up(); check('더 없으면 맨 끝에', await cmd() === 'uptime', await cmd());
  await down(); await down(); check('Alt+↓ 로 돌아오면 쓰던 글', await cmd() === '쓰던 글', await cmd()); await down(); check('더 내려도 그대로', await cmd() === '쓰던 글', await cmd());
  await up(); await write('df -h /home'); await up(); check('불러와 고친 뒤 Alt+↑', await cmd() === 'df -h', await cmd()); await down(); check('고친 글도 남음', await cmd() === 'df -h /home', await cmd());
  await js(`(() => { const s = App.active.histSel; s.selectedIndex = 2; s.dispatchEvent(new Event('change')); return true; })()`); check('목록에서 고르기', await cmd() === 'uptime', await cmd()); await down(); await down(); check('목록에서 골랐어도 쓰던 글로', await cmd() === 'df -h /home', await cmd());

  // 경로 복사 알림
  await js(`App.openLocal(); true`); await until(`App.active?.kind === 'local' && App.active.activePane?.view?.length`); await quiet(); await clear();
  const copy = () => js(`App.active.activePane.menuItems().find((x) => x && x.label === '경로 복사').action(); true`), cwd = await js(`App.active.activePane.cwd`);
  await copy(); check('경로 복사: 알림', await until(`/경로를 복사했습니다/.test(document.querySelector('#toasts').textContent)`) && clipboard.readText() === cwd, [await toasts(), clipboard.readText()]);
});
