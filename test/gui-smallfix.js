'use strict';
/** GUI 점검: 고치던 중에 끊기면 그 자리에서 다시 연결·이어서 올리기, 일괄 명령에 남아 있던 선택, 빈 비밀번호, 처음 접속한 서버의 확인 정보, 종료할 때 서버 수 */
const fs = require('fs'), path = require('path'), { dialog } = require('electron');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('smallfix');
const root = T.mk('root'), pw = 'plain:' + Buffer.from('테스트pw').toString('base64'), W = { ok: 0, bad: 0, clients: new Set(), size: null };
fs.writeFileSync(path.join(root, 'app.conf'), 'port=1\n'); const got = () => fs.readFileSync(path.join(root, 'app.conf'), 'utf8');
startServer(2617, 'utf8', root, { watch: W });
const P = (id, name, more) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port: 2617, username: 'test', encoding: 'utf8', passwordEnc: pw, ...more });
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '운영'), P('b', '비번 없음', { passwordEnc: '' })] }));
dialog.showMessageBox = async () => ({ response: 0 }); const asked = []; dialog.showMessageBoxSync = (_w, o) => { asked.push(o); return 1; };

T.run(async ({ win, js, until, quiet, sleep, title, btn, clear, toasts, key, shot, check }) => {
  win.setSize(1280, 800); await until(`document.querySelectorAll('.profile').length === 2`); const E = `App.tabs.find((t) => t.kind === 'edit')`;
  await js(`localStorage.setItem('batchChecked', '["a"]'); App.openServer(Profiles.byId('a'), 'both'); true`); await until(`App.active?.dock?.files?.state === 'open' && App.active.dock.term?.state === 'open'`);

  // 처음 접속한 서버: 확인 정보를 볼 수 있다
  await until(`/처음 접속한 서버를 기억했습니다/.test(document.querySelector('#toasts').textContent)`); await js(`[...document.querySelectorAll('#toasts button')].find((b) => b.textContent === '확인 정보 보기').click(); true`);
  check('확인 정보(지문) 보기', await until(`/SHA256:/.test(document.querySelector('.modal')?.textContent)`), await title()); await shot('01-key'); await key('Escape'); await clear();

  // 종료 안내: 터미널과 파일을 함께 열어도 서버는 하나
  win.close(); await quiet(); check('종료 안내는 서버 수로', asked.length === 1 && /^연결된 서버 1대\(운영\)가 있습니다\. 종료할까요/.test(asked[0].message), asked.map((x) => x.message));

  // 고치던 중에 끊김: 이 탭을 보고 있어도 다시 연결되고 이어서 올린다
  const edit = (s) => js(`(() => { const t = ${E}; t.cm.setValue(${JSON.stringify(s)}); t.save(); return true; })()`), cut = async () => { for (const c of [...W.clients]) c.end(); await until(`![...FilesTabs.values()].some((f) => f.state === 'open')`); };
  await js(`Settings.set('editorDiff', false); RETRY_DELAYS.splice(0, 4, 2, 2, 2, 2); Editors.openAt('a', '/app.conf').then(() => true)`); await until(`App.active.kind === 'edit' && App.active.cm.getValue() === 'port=1\\n'`); await quiet();
  await cut(); await edit('port=2\n'); check('끊긴 동안 저장: 알림과 탭에 [다시 연결]', await until(`/아직 서버에 올리지 못했습니다/.test(document.querySelector('#toasts').textContent) && /다시 연결/.test(document.querySelector('#toasts .toast-btns')?.textContent)`) && await until(`${E}.relinkBtn.offsetParent !== null`), await toasts()); await shot('02-offline', { see: ['#toasts'] });
  check('편집기를 보고 있어도 저절로 다시 연결하고 올림', await until(`!${E}.dirty`, 12000) && got() === 'port=2\n' && await js(`App.active.kind === 'edit' && ${E}.relinkBtn.offsetParent === null`), got()); await clear();
  await js(`Settings.set('autoReconnect', false); true`); await cut(); await edit('port=3\n'); await until(`${E}.relinkBtn.offsetParent !== null`); await sleep(2500); check('자동 다시 연결을 껐으면 기다림', got() === 'port=2\n');
  await js(`${E}.relinkBtn.click(); true`); check('[다시 연결] 을 누르면 연결하고 올림, 보던 탭 그대로', await until(`!${E}.dirty`, 12000) && got() === 'port=3\n' && await js(`App.active.kind === 'edit'`), got()); await clear();
  await js(`App.closeTab(App.tabs.find((t) => t.kind === 'term'), { noConfirm: true }).then(() => true)`); await js(`App.activate(${E}); true`); await edit('port=4\n'); await until(`document.querySelector('#toasts .toast-btns button')`); await js(`document.querySelector('#toasts .toast-btns button').click(); true`);
  check('서버 탭을 닫았어도 알림의 [다시 연결] 로', await until(`!${E}.dirty`, 15000) && got() === 'port=4\n' && await until(`App.active.kind === 'edit'`), got()); await clear();

  // 일괄 명령: 지난번 선택이 남아 있으면 한 대라도 처음 한 번은 묻는다
  await js(`App.openBatch(); true`); await until(`App.active.kind === 'batch'`); await quiet(); check('한 대면 버튼에 서버 이름', await js(`App.active.runBtn.textContent`) === '▶ 운영 에서 실행', await js(`App.active.runBtn.textContent`)); await js(`App.active.cmd.value = 'uptime'; App.active.runBtn.click(); true`);
  check('남아 있던 선택이면 물어봄', await until(`/지난번에 고른 서버가 그대로/.test(document.querySelector('.modal')?.textContent)`), await title()); await shot('03-batch'); await btn('운영 에서 실행'); await until(`App.active.cards?.size === 1 && !App.active.running`, 10000);
  await js(`App.active.runBtn.click(); true`); await quiet(); check('확인한 뒤로는 한 대는 바로', !(await js(`!!document.querySelector('.modal-back')`))); await until(`!App.active.running`, 10000); await clear();

  // 빈 비밀번호로 Enter
  const bad = W.bad; await js(`App.openTerminal(Profiles.byId('b')); true`); await until(`/비밀번호/.test(document.querySelector('.modal-title')?.textContent)`); await quiet(); await key('Return'); await quiet();
  check('비워 두고 Enter: 연결하지 않고 알림', /비어 있습니다.*한 번 더/.test(await js(`document.querySelector('.modal .field-err')?.textContent`) || '') && W.bad === bad, await js(`document.querySelector('.modal')?.textContent`)); await shot('04-blank');
  await key('Return'); check('한 번 더 누르면 그대로 연결', await until(`!document.querySelector('.modal .field-err')`) , await title()); check('서버에 물어본 결과가 나옴', await until(`/로그인하지 못했습니다/.test(document.querySelector('.modal-title')?.textContent)`, 8000), await title());
});
