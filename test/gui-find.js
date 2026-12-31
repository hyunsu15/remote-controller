'use strict';
/** GUI 점검: 기능 찾기 — 친 말로 하려던 일이 맨 위에 나오는지(비밀번호, 로그, 백업, cron …), 켜고 끄는 설정은 아래에 있고 바꾸면 알리는지, 로그 파일 고르기, 서버 편집의 비밀번호 목록 설명 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('find');
const root = T.mk('root'), pw = 'plain:' + Buffer.from('테스트pw').toString('base64');
fs.writeFileSync(path.join(root, 'app.log'), 'INFO 시작\n'); fs.writeFileSync(path.join(root, '메모.txt'), '글\n'); fs.mkdirSync(path.join(root, 'logs'));
startServer(2616, 'utf8', root, {});
const P = (id, name, more) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port: 2616, username: 'test', encoding: 'utf8', passwordEnc: pw, ...more });
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '운영'), P('b', '개발', { useList: true, passwords: [{ id: 'x', label: '1', enc: pw }] })] }));
require('electron').dialog.showMessageBox = async () => ({ response: 0 });

T.run(async ({ win, js, until, quiet, title, btn, clear, toasts, key, shot, check }) => {
  win.setSize(1280, 800); await until(`document.querySelectorAll('.profile').length === 2`);
  const rows = () => js(`[...document.querySelectorAll('.modal-back:last-child .lp-item .qo-name')].map((x) => x.textContent)`);
  const put = async (s) => { await js(`(() => { const i = document.querySelector('.modal-back:last-child .qo-input'); i.focus(); i.value = ${JSON.stringify(s)}; i.dispatchEvent(new Event('input')); return true; })()`); await quiet(); };
  const find = async (s, tab = 'acts') => { await js(`while (document.querySelector('.modal-back')) document.querySelector('.modal-back').remove(); Everywhere.open('${tab}'); true`); await until(`document.querySelector('.modal-back .qo-input')`); await put(s); return rows(); };
  const shut = async () => { await key('Escape'); await until(`!document.querySelector('.modal-back')`); };
  const top = async (word, want) => { const l = await find(word); check(`"${word}" → ${want}`, l[0] && l[0].includes(want), l.slice(0, 4)); await shut(); };

  // 서버를 열지 않았을 때
  let l = await find('비밀번호'); check('"비밀번호" → 서버 비밀번호 변경이 맨 위, 설정은 아래', /^서버 비밀번호 변경/.test(l[0]) && l.findIndex((x) => /만료되면/.test(x)) > 0, l); await shot('01-password');
  await key('Return'); check('Enter: 어느 서버인지 고르게 (설정은 그대로)', await until(`document.querySelectorAll('.modal-back').length === 1 && /어느 서버의 비밀번호/.test(document.querySelector('.modal-title').textContent)`) && await js(`Settings.get('autoPw')`) === true, [await title(), await rows()]);
  await put('개발'); await key('Return'); check('고르면 그 서버의 비밀번호 변경', await until(`/비밀번호/.test(document.querySelector('.modal-title')?.textContent) && /개발/.test(document.querySelector('.modal').textContent)`), await title()); await shut();
  await top('cron', '스크립트'); await top('크론', '스크립트'); await top('passwd', '서버 비밀번호 변경');

  // 켜고 끄기: 알리고 되돌릴 수 있다
  await clear(); await find('비밀번호가 만료되면'); await key('Return'); check('설정을 바꾸면 알림', await until(`/껐습니다: 비밀번호가 만료되면/.test(document.querySelector('#toasts').textContent)`) && await js(`Settings.get('autoPw')`) === false, await toasts()); await shot('02-toggle', { see: ['#toasts'] });
  await js(`document.querySelector('#toasts .toast-btns button').click(); true`); await quiet(); check('[되돌리기]', await js(`Settings.get('autoPw')`) === true && await js(`document.querySelector('.modal-back .lp-state').textContent`) === '켜짐'); await shut();

  // 서버를 열었을 때
  await js(`App.openServer(Profiles.byId('a'), 'both'); true`); await until(`App.active?.dock?.files?.remote.view.length === 3 && App.active.dock.term?.state === 'open'`); await js(`App.active.dock.files.setActive ? App.active.dock.files.setActive(App.active.dock.files.remote) : (App.active.dock.files.activePane = App.active.dock.files.remote); true`); await quiet();
  await top('로그', '로그 실시간 보기'); await top('백업', '삭제한 파일'); await top('복원', '삭제한 파일'); await top('실행 중', '서버에서 실행 중인 스크립트');
  l = await find('깨짐'); check('"깨짐" → 한글 인코딩', l.length > 0 && await js(`/한글 인코딩/.test(document.querySelector('.lp-item').textContent)`), l); await shut();
  l = await find('스크립트'); check('저장한 것과 실행 중인 것의 이름이 다름', l.some((x) => /^저장한 스크립트 실행/.test(x)) && l.some((x) => /^서버에서 실행 중인 스크립트/.test(x)), l); await shot('03-script'); await shut();
  await find('로그'); await key('Return'); check('로그: 파일을 고르게, 로그부터', await until(`/실시간으로 볼까요/.test(document.querySelector('.modal-title')?.textContent)`) && (await rows()).join() === 'app.log,메모.txt', await rows()); await shot('04-log');
  await key('Return'); check('고르면 실시간 보기', await until(`App.active.kind === 'tail' && App.active.lines.length === 1`)); await js(`App.closeTab(App.active); true`); await quiet();
  await js(`(() => { const p = App.active.dock.files.remote; p.sel = new Set(['/app.log']); p.paintSel(); return true; })()`); l = await find('로그'); check('파일을 골랐으면 그 파일의 실시간 보기', /^실시간 보기/.test(l[0]) && !l.some((x) => /^로그 실시간/.test(x)), l); await shut();

  // 비밀번호 목록 설명
  const hint = async () => { await js(`Profiles.edit(Profiles.byId('b')); true`); await until(`document.querySelector('.modal-back')`); await quiet(); const s = await js(`document.querySelector('.modal').textContent`); return s; };
  check('비밀번호 목록: 서버의 비밀번호도 바뀐다고 알림', /서버의 비밀번호도 이 목록의 다른 것으로 바꿉니다/.test(await hint())); await js(`[...document.querySelectorAll('.modal .hint')].find((x) => /목록의 다른 것/.test(x.textContent)).scrollIntoView({ block: 'center' }); true`); await shot('05-list'); await shut();
  await js(`Settings.set('autoPw', false); true`); check('꺼 두었으면 그 말은 없음', !/이 목록의 다른 것으로 바꿉니다/.test(await hint())); await shut(); await js(`Settings.set('autoPw', true); true`);
  await js(`Help.open(); true`); await until(`document.querySelector('.modal-back')`); const help = await js(`document.querySelector('.modal').textContent`); check('도움말에 로그 보기와 백업', /로그 보기/.test(help) && /tail -f/.test(help) && /백업·되돌리기/.test(help));
});
