'use strict';
/**
 * GUI 점검: 비밀번호가 만료되면 목록에 있는 다른 비밀번호로 저절로 바꾸기, 변경 창에서 목록 고르기.
 *   npx electron test/gui-autopw.js <출력폴더>
 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('autopw');
const { ud, mk } = T;

const root = mk('root'); fs.writeFileSync(path.join(root, 'a.txt'), 'a');
const [A, B, C] = ['Aaaa#1111', 'Bbbb#2222', 'Cccc#3333'], enc = (s) => 'plain:' + Buffer.from(s).toString('base64');
const W = {}, P = (id, name, port, opts, multi = true) => {
  W[id] = { ok: 0, bad: 0, clients: new Set() }; startServer(port, 'utf8', root, { pass: A, watch: W[id], ...opts });
  return { id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a',
    ...(multi ? { pwMode: 'multi', pwList: [['1번', A], ['2번', B], ['3번', C]].map(([label, x], i) => ({ id: id + i, label, secretEnc: enc(x), updatedAt: 1 })), lastPwKey: `list:${id}0` } : { passwordEnc: enc(A) }) };
};
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [
  P('auto', '운영 1', 2693, { expire: 'shell' }), P('kbd', '운영 2', 2694, { expire: 'kbd', used: [B] }), P('none', '운영 3', 2695, { expire: 'shell', used: [B, C] }),
  P('off', '운영 4', 2696, { expire: 'shell' }), P('warn', '운영 5', 2697, { warn: 5 }), P('one', '운영 6', 2698, { expire: 'shell' }, false)] }));

T.run(async ({ win, js, until, check, quiet, shot, title, body, btn }) => {
  win.setSize(1200, 780);
  await until(`document.querySelectorAll('.profile').length === 6`);
  await js(`for (const k of ['pcTipDone', 'srvTipDone', 'termTipDone']) localStorage.setItem(k, '1'); true`);
  const open = (id) => js(`App.goServer(Profiles.byId('${id}')); true`), modal = (s) => until(`document.querySelector('.modal')?.textContent.includes(${JSON.stringify(s)})`, 15000);
  const using = (id) => js(`Profiles.byId('${id}').pwList.map((x) => x.label + (x.lastOk ? '*' : '')).join()`), closeAll = () => js(`for (const t of [...App.tabs]) App.closeTab(t, { noConfirm: true }); true`);

  await open('auto'); check('만료되면 묻지 않고 바꾼 뒤 알려 줌', await modal('비밀번호가 만료되어 바꿨습니다'), await title());
  check('무엇으로 바꿨는지', /운영 1.*"2번"/.test(await body()), await body()); await quiet(); await shot('01-done');
  check('목록 자리는 그대로, 새 것을 먼저 씀', await using('auto') === '1번,2번*,3번', await using('auto')); await btn('확인');
  check('새 비밀번호로 다시 접속까지, 틀린 시도 없음', await until(`App.active.dock?.files?.state === 'open' && App.active.dock.term.state === 'open'`, 12000) && W.auto.bad === 0 && W.auto.ok <= 3, W.auto); await quiet(); await shot('05-after'); await closeAll();

  await open('kbd'); check('로그인 도중에 물어도 저절로, 거절된 것은 건너뜀', await modal('비밀번호가 만료되어 바꿨습니다') && /"3번"/.test(await body()) && /받아들이지 않은 것\s*2번/.test(await body()), await body());
  await btn('확인'); check('그대로 접속됨', await until(`App.active.dock.term.state === 'open'`, 12000) && await using('kbd') === '1번,2번,3번*', await using('kbd')); await closeAll();

  await open('none'); check('모두 거절되면 까닭을 보여 주고 사람에게', await modal('바꾸지 못했습니다') && /2번 — .*already used/.test(await body()) && /3번 — /.test(await body()), await body());
  await quiet(); await shot('02-refused'); check('예전 비밀번호를 계속 씀', await using('none') === '1번*,2번,3번', await using('none')); await btn('닫기'); await closeAll();

  const picked = `document.querySelector('.modal select.input')?.selectedOptions[0].textContent`, news = `[...document.querySelectorAll('.modal input[autocomplete=new-password]')].filter((x) => x.offsetParent).length`;
  await js(`Settings.data.autoPw = false; true`); await open('off'); await modal('비밀번호 변경 —');
  check('설정에서 끄면 바꾸기 전에 물음, 다음 차례가 골라져 있음', await js(picked) === '목록의 "2번"' && await js(news) === 0, [await js(picked), await js(news)]); await quiet(); await shot('03-pick');
  await js(`(() => { const s = document.querySelector('.modal select.input'); s.value = ''; s.dispatchEvent(new Event('change')); return true; })()`); check('새로 정하기를 고르면 입력칸이 나옴', await js(news) === 2);
  await js(`(() => { const s = document.querySelector('.modal select.input'); s.value = 'off2'; s.dispatchEvent(new Event('change')); return true; })()`); await btn('변경');
  check('고른 것으로 바꿈', await modal('비밀번호를 바꿨습니다') && /"3번"/.test(await body()) && await using('off') === '1번,2번,3번*', [await body(), await using('off')]); await btn('확인'); await closeAll();
  await js(`Settings.data.autoPw = true; true`);

  await open('warn'); check('만료 예고만으로는 바꾸지 않음', await until(`App.active.dock.term.pwWarnDays === 5`, 12000) && !(await js(`!!document.querySelector('.modal')`)) && await using('warn') === '1번*,2번,3번');
  await js(`App.active.dock.term.pwChip.click(); true`); await modal('5일 후'); check('누르면 목록에서 골라 바꿀 수 있음', await js(picked) === '목록의 "2번"'); await btn('변경');
  check('바꾸면 예고 표시가 사라짐', await modal('비밀번호를 바꿨습니다') && await until(`App.active.dock.term.pwWarnDays == null`) && await using('warn') === '1번,2번*,3번', await using('warn')); await btn('확인'); await closeAll();

  await open('one'); await modal('비밀번호 변경 —'); check('비밀번호가 하나뿐인 서버는 예전처럼 물음', await js(news) === 2 && !(await js(`!!document.querySelector('.modal select.input')?.textContent.includes('목록의')`))); await btn('취소'); await closeAll();

  await js(`Settings.open({ tab: 'security', i: 0 }); true`); await modal('비밀번호가 만료되면'); await quiet(); await shot('04-settings');
});
