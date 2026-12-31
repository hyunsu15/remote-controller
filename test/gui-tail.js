'use strict';
/** GUI 점검: 로그 실시간 보기 — 필터의 앞뒤 줄(이어서 받을 때도), 🔔 글자가 나오면 알리기(있던 줄은 빼고, 30초에 한 번, 다른 탭을 볼 때, 끊기면 다시 연결) */
const fs = require('fs'), path = require('path'), ipc = require('electron').ipcMain;
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('tail');
const root = T.mk('root'), W = { ok: 0, bad: 0, clients: new Set(), size: null }, log = path.join(root, 'app.log'), put = (...l) => fs.appendFileSync(log, l.join('\n') + '\n');
put(...Array.from({ length: 40 }, (_, i) => (i === 20 ? 'ERROR 예전 오류' : `INFO 처리 ${i}`)));
startServer(2613, 'utf8', root, { watch: W });
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2613, username: 'test', encoding: 'utf8', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64'), bookmarks: [] }] }));
require('electron').dialog.showMessageBox = async () => ({ response: 0 });

T.run(async ({ win, js, until, quiet, sleep, btn, title, clear, shot, check }) => {
  win.setSize(1280, 800); await until(`document.querySelectorAll('.profile').length === 1`);
  const told = []; ipc.removeHandler('app:notify'); ipc.handle('app:notify', (_, ...a) => { told.push(a.join(' | ')); return { ok: true }; });
  await js(`window.L = new TailTab({ profile: Profiles.byId('a'), path: '/app.log', raw: '/app.log' }); App.addTab(L); true`); await until(`L.state === 'open' && L.lines.length >= 40`); await quiet();
  const vis = () => js(`[...L.out.children].map((x) => (x.matches('.gap') ? '~' : '') + (x.matches('.near') ? '(' + x.textContent.replace('INFO 처리 ', '') + ')' : x.textContent)).join(' ')`), toast = () => js(`document.querySelector('#toasts').textContent`), n = () => js(`L.lines.length`);
  const more = async (...l) => { const was = await n(); put(...l); await until(`L.lines.length >= ${was + l.length}`); await quiet(); };

  // 앞뒤 줄
  await js(`L.filter.value = 'ERROR'; L.redraw(); true`); check('기본은 맞는 줄만', await vis() === 'ERROR 예전 오류', await vis());
  await js(`L.ctxSel.value = '3'; L.ctxSel.dispatchEvent(new Event('change')); true`); check('앞뒤 3줄', await vis() === '(17) (18) (19) ERROR 예전 오류 (21) (22) (23)', await vis()); check('맞는 줄 수는 그대로', /맞는 줄 1$/.test(await js(`L.countEl.textContent`)), await js(`L.countEl.textContent`));
  await more('ERROR 둘'); await more('INFO 처리 50', 'INFO 처리 51'); await more('INFO 처리 52', 'INFO 처리 53', 'INFO 처리 54', 'ERROR 셋', 'ERROR 넷');
  const want = '(17) (18) (19) ERROR 예전 오류 (21) (22) (23) ~(37) (38) (39) ERROR 둘 (50) (51) (52) (53) (54) ERROR 셋 ERROR 넷'; const live = await vis(); await js(`L.redraw(); true`); check('이어서 받아도 처음부터 그린 것과 같음 (두 번 그리지 않음)', live === want && await vis() === want, [live, await vis()]);
  await shot('01-context'); await js(`L.filter.value = ''; L.redraw(); true`); check('필터가 없으면 모두', await js(`L.out.childElementCount`) === await n());

  // 알림
  await clear(); await js(`L.bellBtn.click(); true`); await until(`document.querySelector('.modal-back')`); check('무엇을 알릴지 물음', /알리기/.test(await title())); await js(`document.querySelector('.modal input').value = '/ERR(/'; true`); await btn('알리기'); check('잘못된 정규식은 거절', !!(await title()));
  await js(`document.querySelector('.modal input').value = '/ERROR|완료/'; true`); await shot('02-ask'); await btn('알리기'); await quiet(); await clear(); check('있던 줄은 알리지 않음', !told.length && await js(`!!L.bell`), told);
  await js(`App.openScripts(); true`); await more('INFO 처리 60'); check('맞지 않으면 알리지 않음', !told.length);
  await more('ERROR 디스크 부족'); await until(`/디스크 부족/.test(document.querySelector('#toasts').textContent)`); check('다른 탭을 보고 있어도 알림', told.length === 1 && /운영 · app\.log.*디스크 부족/.test(told[0]), told); await shot('03-toast');
  await more('ERROR 또', '배포 완료'); check('30초 안에는 더 알리지 않고 센다', told.length === 1 && await js(`L.bell.n`) === 3 && await js(`L.bell.more`) === 2, [told, await js(`L.bell.n`)]);
  await js(`[...document.querySelectorAll('#toasts button')].find((b) => b.textContent === '보기').click(); true`); await quiet(); check('보기를 누르면 그 탭으로', await js(`App.active === L`) && await js(`L.out.querySelectorAll('.bell').length`) === 3 && /🔔 3줄/.test(await js(`L.bellEl.textContent`))); await shot('04-bell');
  await js(`clearTimeout(L.bell.timer); L.bell.timer = null; L.tellBell(); true`); await until(`/2줄/.test(document.querySelector('#toasts').textContent)`); check('모아서 한 번에', /2줄 \| 배포 완료/.test(told[1]), told);

  // 끊김: 안 보는 탭이어도 다시 연결
  await clear(); told.length = 0; await js(`RETRY_DELAYS.fill(1); L.bell.timer = null; App.openScripts(); true`); for (const c of W.clients) c.end(); await until(`L.state !== 'open'`); check('안 보고 있어도 다시 연결', await until(`L.state === 'open'`, 15000)); await more('ERROR 다시'); check('다시 연결한 뒤에도 알림', await until(`/ERROR 다시/.test(document.querySelector('#toasts').textContent)`) && told.length === 1, told);
  await js(`Settings.set('autoReconnect', false); true`); await clear(); told.length = 0; for (const c of W.clients) c.end(); check('다시 연결하지 않으면 멈췄다고 알림', await until(`/로그 알림이 멈췄습니다/.test(document.querySelector('#toasts').textContent)`) && /멈췄습니다/.test(told[0]), [told, await toast()]);
  await js(`L.setBell(''); App.closeTab(L); true`); await quiet();

  // 인코딩이 섞인 로그: 다 보이고 알림도 울린다. 밝은 테마에서도 ERROR 가 또렷하다
  const mix = path.join(root, 'mix.log'), add = (s, e) => fs.appendFileSync(mix, require('iconv-lite').encode(s + '\n', e)); add('INFO 서버 시작', 'utf8'); add('WARN 메모리 부족', 'cp949');
  await clear(); told.length = 0; await js(`window.L = new TailTab({ profile: { ...Profiles.byId('a'), encoding: 'auto' }, path: '/mix.log', raw: '/mix.log' }); App.addTab(L); true`);
  check('섞인 로그가 다 보임', await until(`L.lines.length === 2`) && await vis() === 'INFO 서버 시작 WARN 메모리 부족', await vis()); check('인코딩 칸이 늘 보이고 섞였다고 나옴', await js(`L.encSel.offsetParent !== null && L.encSel.selectedOptions[0].textContent`) === '자동 (UTF-8 · EUC-KR 섞임)', await js(`L.encSel.selectedOptions[0].textContent`));
  await sleep(2100); await js(`L.setBell('오류'); App.openScripts(); true`); await clear(); add('ERROR 오류 발생', 'cp949'); check('섞인 로그에서도 알림', await until(`/오류 발생/.test(document.querySelector('#toasts').textContent)`), await toast());
  await js(`App.activate(L); Settings.set('theme', 'light'); true`); await quiet(); await clear();
  const dim = await js(`(() => { const lum = (c) => { const [r, g, b] = c.match(/\\d+/g).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; }, bg = lum(getComputedStyle(L.out).backgroundColor); return ['err', 'warn'].map((k) => { const a = lum(getComputedStyle(L.out.querySelector('.tl.' + k)).color); return +((Math.max(a, bg) + .05) / (Math.min(a, bg) + .05)).toFixed(1); }); })()`);
  check('밝은 테마의 ERROR · WARN 이 읽힘 (명암비 4.5 이상)', dim.every((x) => x >= 4.5), dim); await shot('03-light-mixed'); await js(`Settings.set('theme', 'dark'); L.setBell(''); App.closeTab(L); true`); await quiet();
});
