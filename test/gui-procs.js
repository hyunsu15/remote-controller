'use strict';
/**
 * GUI 점검: 실행 중인 스크립트. 상태 줄 개수, 파일 목록의 점, 창(겹친 것, 딸린 것, 찾기), 출력 보기, 멈추기, 끝나면 알리기, 저장 전 알림, sudo 켜고 끄기.
 *   npx electron test/gui-procs.js <출력폴더>        시험 서버(2565)를 스스로 띄우고 진짜 셸 스크립트를 돌린다
 */
const { dialog } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
const { startServer, shPath } = require('./sftp-server');
const T = require('./lib/gui')('procs', { timeout: 120000 });
const { ud, mk } = T, PORT = 2565, root = mk('root'), local = mk('local'), work = path.join(root, 'batch');
fs.mkdirSync(work);
const put = (n, s) => fs.writeFileSync(path.join(work, n), s);
put('daily.sh', '#!/bin/sh\necho 시작합니다\nsleep 300\n'); put('한글 배치.sh', 'while [ -f hold ]; do sleep 0.2; done\n'); put('hold', ''); put('root전용.sh', 'sleep 300\n'); put('쉬는것.sh', 'echo\n');
const pathEnv = (first) => ({ PATH: first + path.delimiter + process.env.PATH }), sudoLog = path.join(ud, 'sudo.log');
const real = execFileSync(shPath(), ['-c', 'pwd'], { cwd: root, encoding: 'utf8' }).trim(); // 셸이 보는 시험 폴더. 서버에서는 / 로 보여야 한다
startServer(PORT, 'utf8', root, { sh: { env: { ...pathEnv(path.join(__dirname, 'lib', 'fakebin')), RM_ONLY: 'daily\\.sh\\|한글 배치\\|root전용\\.sh', RM_SUDO: 'sudo비번', RM_SUDO_LOG: sudoLog }, out: (s) => s.split(real).join('') } });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '시험 서버', group: '', protocol: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64'), encoding: 'utf8', remoteDir: '/batch', localDir: local }] }));
dialog.showMessageBoxSync = () => 1;
const kids = [], go = (n, ...a) => { const out = fs.openSync(path.join(work, n + '.log'), 'w'); kids.push(spawn(shPath(), [n, ...a], { cwd: work, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, ...pathEnv(path.dirname(shPath())) } })); fs.closeSync(out); };
process.on('exit', () => { for (const c of kids) if (c.exitCode == null) c.kill('SIGKILL'); });

T.run(async ({ js, until, key, type, btn, body, toasts, clear, shot, check }) => {
  const J = JSON.stringify, files = `App.tabs.find(t => t.kind === 'term').dock.files`;
  const names = () => js(`[...document.querySelectorAll('.procs-row b')].map(x => x.textContent)`);
  const press = (name, act, n = 0) => js(`(() => { const r = [...document.querySelectorAll('.procs-row')].filter(x => x.querySelector('b').textContent === ${J(name)})[${n}]; r.querySelector('[data-act="${act}"]').click(); return true; })()`);
  const has = (name, act) => js(`(() => { const b = [...document.querySelectorAll('.procs-row')].find(x => x.querySelector('b').textContent === ${J(name)})?.querySelector('[data-act="${act}"]'); return b ? !b.disabled : null; })()`);
  const waitRows = (n) => until(`document.querySelectorAll('.procs-row').length === ${n}`, 15000);
  const openWin = async () => { await js(`Procs.open(); true`); return until(`document.querySelector('.procs-row')`, 15000); };
  go('daily.sh', '1월'); go('daily.sh', '1월'); go('한글 배치.sh'); go('root전용.sh');
  await js(`App.openServer(Profiles.byId('a'), 'both'); true`);
  check('서버 연결', await until(`${files}?.state === 'open' && ${files}.remote.cwd === '/batch'`));

  check('상태 줄에 개수와 겹침', await until(`${files}.remote.runBtn.textContent === '▶ 실행 중 3 · 겹침' && !${files}.remote.runBtn.classList.contains('hidden')`, 15000), await js(`${files}.remote.runBtn.textContent`));
  const dots = () => js(`[...${files}.remote.listEl.querySelectorAll('.run-dot')].map(x => x.closest('.frow').dataset.path).sort()`);
  check('실행 중인 파일에만 점', J(await dots()) === J(['/batch/daily.sh', '/batch/root전용.sh', '/batch/한글 배치.sh']), J(await dots()));
  await js(`${files}.remote.refresh()`); await until(`${files}.remote.listEl.querySelector('.run-dot')`);
  check('새로고침해도 점이 남음', (await dots()).length === 3);
  await js(`Settings.set('procCount', false); Settings.set('procMark', false); true`);
  check('설정에서 끄면 개수와 점이 사라짐', !(await dots()).length && await js(`${files}.remote.runBtn.classList.contains('hidden')`));
  await js(`Settings.set('procCount', true); Settings.set('procMark', true); true`);
  check('다시 켜면 나옴', (await dots()).length === 3);

  await js(`${files}.remote.runBtn.click(); true`);
  check('창: 내 계정 것만 먼저', await waitRows(3) && J(await names()) === J(['daily.sh', 'daily.sh', '한글 배치.sh']), J(await names()));
  check('겹쳐 실행 표시, 폴더, 인수, 딸린 것', /daily\.sh1월2개 겹쳐 실행\/batch\/daily\.sh/.test((await js(`document.querySelector('.procs-row').textContent`))) && /딸린 것 1개: sleep/.test(await body()), await js(`document.querySelector('.procs-row').textContent`));
  await shot('01_window');
  await js(`document.querySelectorAll('.procs-top .seg button')[1].click(); true`);
  check('모든 계정: 다른 계정 것은 멈출 수 없음', await waitRows(4) && await has('root전용.sh', 'stop') === false && await has('root전용.sh', 'log') === null && await has('daily.sh', 'stop') === true);
  await js(`(() => { const i = document.querySelector('.procs-top input'); i.value = '한글'; i.dispatchEvent(new Event('input')); return true; })()`);
  check('찾기', J(await names()) === J(['한글 배치.sh']));
  await js(`(() => { const i = document.querySelector('.procs-top input'); i.value = ''; i.dispatchEvent(new Event('input')); return true; })()`);

  await press('한글 배치.sh', 'bell');
  check('끝나면 알리기 켜짐', await js(`Procs.watches.size === 1`) && /알림 켜짐/.test(await body()));
  await press('daily.sh', 'stop', 1);
  check('멈추기 전에 무엇을 멈추는지 물어봄', await until(`document.querySelectorAll('.modal-back').length === 2`) && /daily\.sh 1월[\s\S]*함께 멈추는 것: sleep[\s\S]*이어서 할 수 없습니다/.test(await body()));
  await shot('02_stop');
  await key('Enter'); if (await js(`document.querySelectorAll('.modal-back').length`) === 2) await key('Escape');
  await until(`document.querySelectorAll('.modal-back').length === 1`);
  check('Enter 로는 멈추지 않음', kids[0].exitCode == null && kids[1].exitCode == null && (await names()).length === 4);
  await clear(); await press('daily.sh', 'stop', 1); await until(`document.querySelectorAll('.modal-back').length === 2`); await btn('멈추기');
  check('고른 하나만 멈춤', await until(`document.body.textContent.includes('daily.sh 을(를) 멈췄습니다')`, 15000) && await waitRows(3) && !/겹쳐 실행/.test(await body()), await toasts());

  await clear(); fs.unlinkSync(path.join(work, 'hold'));
  check('끝나면 알림', await until(`document.body.textContent.includes('한글 배치.sh 이(가) 끝났습니다')`, 25000) && await js(`Procs.watches.size === 0`), await toasts());

  await js(`Settings.set('procSudo', true); true`); await waitRows(2); await until(`[...document.querySelectorAll('.procs-row')].some(r => r.textContent.includes('root전용') && !r.querySelector('[data-act=stop]').disabled)`, 15000);
  check('sudo 를 켜면 다른 계정 것도 멈출 수 있음', await has('root전용.sh', 'stop') === true && !fs.existsSync(sudoLog));
  const answer = async (pw) => { await until(`document.querySelector('.modal-back:last-child input[type=password]')`, 15000); await js(`(() => { const i = document.querySelector('.modal-back:last-child input[type=password]'); i.value = ${J(pw)}; return true; })()`); await btn('확인'); };
  await press('root전용.sh', 'stop'); await until(`document.querySelectorAll('.modal-back').length === 2`);
  check('sudo 로 멈춘다고 알림', /root \(sudo 로 멈춥니다\)/.test(await body())); await btn('멈추기'); await answer('틀림');
  check('비밀번호가 틀리면 다시 물어봄', await until(`document.body.textContent.includes('방금 것은 맞지 않습니다')`, 15000)); await answer('sudo비번');
  check('sudo 로 멈춤', await until(`document.body.textContent.includes('root전용.sh 을(를) 멈췄습니다')`, 15000) && await waitRows(1), await toasts());

  await press('daily.sh', 'log');
  check('출력 보기: 출력 파일을 실시간 보기로', await until(`App.active.kind === 'tail' && App.active.path === '/batch/daily.sh.log' && App.active.out.textContent.includes('시작합니다')`, 15000), await js(`App.active.kind + ' ' + App.active.path + ' ' + App.active.status.textContent + ' ' + App.active.out.textContent.slice(0, 200)`));
  await js(`App.activate(App.tabs.find(t => t.kind === 'term')); true`); await openWin(); await press('daily.sh', 'edit');
  check('열기: 편집기로', await until(`App.active.kind === 'edit' && App.active.name === 'daily.sh'`, 15000));

  await js(`Settings.set('editorDiff', false); App.active.cm.setValue('#!/bin/sh\\necho 고침\\n'); App.active.save(); true`);
  check('실행 중인 스크립트에 저장하려 하면 알림', await until(`document.querySelector('.modal-back')?.textContent.includes('실행 중인 스크립트입니다')`, 15000)); await shot('03_save');
  await btn('취소'); await until(`!App.active.saving`);
  check('취소하면 서버 파일 그대로', /시작합니다/.test(fs.readFileSync(path.join(work, 'daily.sh'), 'utf8')) && await js(`App.active.dirty`));
  await js(`App.active.save(); true`); await until(`document.querySelector('.modal-back')`, 15000); await btn('그래도 저장');
  check('그래도 저장하면 저장됨', await until(`!App.active.dirty`, 15000) && /고침/.test(fs.readFileSync(path.join(work, 'daily.sh'), 'utf8')));

  await openWin(); await press('daily.sh', 'stop'); await until(`document.querySelectorAll('.modal-back').length === 2`); await btn('멈추기');
  check('모두 멈추면 빈 화면 안내', await until(`document.querySelector('.procs-list').textContent.includes('실행 중인 셸 스크립트가 없습니다')`, 15000));
  await key('Escape'); await until(`!document.querySelector('.modal-back')`);
  await js(`App.active.cm.setValue('#!/bin/sh\\necho 또\\n'); App.active.save(); true`);
  check('실행 중이 아니면 묻지 않고 저장', await until(`!App.active.dirty`, 15000) && !(await js(`!!document.querySelector('.modal-back')`)));
  await js(`App.activate(App.tabs.find(t => t.kind === 'term')); Settings.open({ tab: 'term', i: 0 }); true`); await until(`document.querySelector('.set-page')`);
  check('설정: sudo 는 처음에 꺼져 있음', await js(`Settings.defaults.procSudo === false && Settings.defaults.procCount && Settings.defaults.procMark`) && /다른 계정이 실행한 것도 sudo 로/.test(await body()));
  await js(`document.querySelector('.set-page:not(.hidden)')?.closest('.modal-body').scrollTo(0, 9999); true`); await shot('04_settings');
});
