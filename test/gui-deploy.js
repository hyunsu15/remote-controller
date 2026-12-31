'use strict';
/**
 * GUI 점검: 배포 도우미 — 배포 단계 추가, 한 서버씩, 진행 상황, 실패하면 멈춤, 되돌리기(바뀐 파일 알림), 배포 기록, 터미널·백그라운드 실행.
 *   npx electron test/gui-deploy.js <출력폴더>
 * 시험 서버(2464~2465)와 폴더를 스스로 만들어 쓴다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('deploy');
const { ud, mk, log } = T;

const local = mk('local'), roots = [mk('root'), mk('root'), mk('root')];
const get = (i, n) => { try { return fs.readFileSync(path.join(roots[i], n), 'utf8'); } catch (_) { return null; } };
const web = path.join(local, '내 화면'); fs.mkdirSync(web);
fs.writeFileSync(path.join(web, 'index.html'), '새 화면'); fs.writeFileSync(path.join(web, '추가.js'), '새 파일');
const replies = ['Started\n', 'ERROR 포트 사용 중\n', 'Started\n'];
roots.forEach((r, i) => {
  fs.mkdirSync(path.join(r, 'www')); fs.writeFileSync(path.join(r, 'www/index.html'), '옛 화면' + i); fs.writeFileSync(path.join(r, 'app.log'), 'Started 예전\n');
  startServer(2464 + i, 'utf8', r, { onCmd: (c) => { if (/restart/.test(c)) setTimeout(() => fs.appendFileSync(path.join(r, 'app.log'), replies[i]), 900); } });
});
const PW = '테스트pw';
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: ['웹1', '웹2', '웹3'].map((name, i) => ({ id: 'abc'[i], name, group: '운영', protocol: 'ssh', host: '127.0.0.1', port: 2464 + i, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') })) }));
// 넷째 서버: 비밀번호를 저장하지 않음. 지난번에 켰을 때 배포하다가 꺼진 기록이 하나 있다
{ const f = path.join(ud, 'profiles.json'), j = JSON.parse(fs.readFileSync(f, 'utf8')); j.profiles.push({ id: 'd', name: '웹4', group: '운영', protocol: 'ssh', host: 'localhost', port: 2464, username: 'test', encoding: 'utf8', localDir: local }); fs.writeFileSync(f, JSON.stringify(j)); }
fs.writeFileSync(path.join(roots[0], 'www/옛배포.txt'), '올리다 만 것'); fs.mkdirSync(path.join(ud, 'deploys'));
fs.writeFileSync(path.join(ud, 'deploys/old1.json'), JSON.stringify({ id: 'old1', scriptId: 'gone', name: '지난 배포', trigger: 'terminal', deploy: true, startedAt: Date.now() - 86400000, status: 'running', servers: [{ pid: 'd', name: '웹4', addr: 'test@localhost:2464', key: 'ssh|localhost|2464|test', status: 'running', step: 1, total: 1, dirs: [], files: [{ path: '/www/옛배포.txt', created: true, state: 'writing' }] }] }));
let picked = web, asked = 0;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
dialog.showMessageBox = async () => { asked++; return { response: 0 }; };

T.run(async ({ win, js, until, quiet, btn, title, shot, check }) => {
  const top = `document.querySelector('.modal-back:last-child')`;
  const text = () => js(`${top}?.textContent || ''`);
  const opened = (t) => until(`document.querySelector('.modal-back:last-child .modal-title')?.textContent.includes('${t}')`);
  const gone = () => until(`!document.querySelector('.modal-back')`);
  const S = `App.tabs.find(t => t.kind === 'scripts')`;
  const area = `${S}.editor.querySelector('textarea')`;
  const click = (sel, t) => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(b => b.textContent.includes('${t}') && b.offsetParent); if (b) b.click(); return !!b; })()`);
  const type = (v) => js(`(() => { const t = ${area}; t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const field = (label, v) => js(`(() => { const r = [...${top}.querySelectorAll('.form-row')].find(r => r.querySelector('.form-label').textContent === '${label}'); const i = r.querySelector('input,select'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const rows = () => js(`[...${S}.deployEl.querySelectorAll('.dep-row')].map(r => r.querySelector('.dep-name').textContent + ':' + r.querySelector('.dep-st').textContent)`);
  const toasts = () => js(`document.querySelector('#toasts').textContent`);
  const clear = () => js(`document.querySelector('#toasts').innerHTML = ''; true`);
  // 화면 배치: 보이는 것끼리 겹치거나 창 밖으로 나가지 않는지, 알림이 버튼을 가리지 않는지
  const layout = (where, sel) => js(`(() => {
    const vis = (e) => e.checkVisibility() && e.getBoundingClientRect().width > 0, R = (e) => e.getBoundingClientRect(), bad = [];
    const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const root = ${where}, list = [...root.querySelectorAll(${JSON.stringify(sel)})].filter(vis);
    if (!list.length) bad.push('보이는 것이 없음');
    list.forEach((e, i) => {
      const r = R(e), name = e.textContent.slice(0, 20);
      if (r.right > innerWidth + 1 || r.left < -1 || r.width < 8) bad.push('창 밖: ' + name);
      for (const o of list.slice(i + 1)) if (!e.contains(o) && !o.contains(e) && hit(r, R(o))) bad.push('겹침: ' + name + ' / ' + o.textContent.slice(0, 20));
      if (e.matches('button')) for (const t of document.querySelectorAll('.toast')) if (hit(r, R(t))) bad.push('알림이 가림: ' + name);
    });
    return bad; })()`);
  const tidy = async (name, where, sel) => { const bad = await layout(where, sel); check('배치: ' + name, !bad.length, bad); };
  const DLG = `${top}.querySelector('.modal')`;
  const terms = () => js(`App.tabs.filter(t => t.kind === 'term').length`);
  const closeTerms = () => js(`(async () => { for (const t of App.tabs.filter(t => t.kind === 'term')) await App.closeTab(t, { noConfirm: true }); return true; })()`);
  win.setSize(1280, 800); win.show(); win.focus();
  await until(`document.querySelectorAll('.profile').length === 4`);
  await js(`App.openScripts(); true`); await until(`${S}.cur`);
  check('처음 쓰는 사람에게 배포 예제', await js(`${S}.items.some(x => /@upload/.test(x.content) && x.name.includes('배포'))`));

  // 배포 스크립트 새로 만들기 + 단계 넣기
  await js(`${S}.newScript('build').then(() => true)`); check('+ 새로 → 빌드 → 접속 → 배포 예시', await js(`/^@local cd /m.test(${area}.value) && /^@upload /m.test(${area}.value) && ${S}.cur.name === '새 빌드·배포'`)); await shot('21-build-template');
  await js(`${S}.newScript('sql').then(() => true)`); check('+ 새로 → SQL*Plus 예시', await js(`/^@local sqlplus /m.test(${area}.value) && /^@upload /m.test(${area}.value)`)); await shot('23-sql-template');
  await js(`${S}.newScript('deploy').then(() => true)`); check('+ 새로 → 배포', await js(`${area}.value.includes('@upload') && ${S}.cur.name === '새 배포'`)); await shot('01-template');
  await type('# 화면 배포\n\necho restart'); await js(`${area}.setSelectionRange(8, 8); true`);
  await click('.sc-under .btn', '배포 단계 추가'); await opened('배포 단계 추가'); await click('.modal .btn', '폴더…'); await until(`${top}.querySelector('.dep-line').textContent.includes('내 화면')`);
  await btn('넣기'); await until(`${top}.querySelector('.field-err')`); check('서버 경로를 비우면 창 안에서 알림', /서버/.test(await js(`${top}.querySelector('.field-err').textContent`)), await text());
  await field('서버 경로', '/www'); await shot('02-step'); await tidy('단계 추가 창', DLG, 'button, input, select, .hint, .dep-line'); await btn('넣기'); await gone();
  check('커서 자리에 한 줄로 들어감', await js(`${area}.value`) === `# 화면 배포\n@upload ${web} => /www\necho restart`, await js(`${area}.value`));
  await js(`${area}.setSelectionRange(9999, 9999); true`); await click('.sc-under .btn', '배포 단계 추가'); await opened('배포 단계 추가');
  await js(`(() => { const s = ${top}.querySelector('select'); s.value = 'log'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await field('서버 경로', '/app.log'); await field('성공 패턴', 'Started'); await field('실패 패턴', 'ERROR'); await shot('03-step-log'); await btn('넣기'); await gone();
  check('로그 단계', (await js(`${area}.value`)).endsWith('echo restart\n@log /app.log => Started !! ERROR'), await js(`${area}.value`));

  // 한 서버씩
  const one = `${S}.editor.querySelector('.sc-one')`; const target = (i) => js(`${S}.editor.querySelectorAll('.target-list .batch-host input')[${i}].click(); true`);
  await target(0); check('서버가 하나면 "한 서버씩" 은 안 보임', !(await js(`!!${one}.offsetParent`))); await target(1); await target(2);
  check('둘 이상이면 보이고, 배포 단계가 있어 켜져 있음', await js(`!!${one}.offsetParent && ${one}.querySelector('input').checked`));
  const deployText = await js(`${area}.value`); await type('uptime'); check('배포 단계가 없으면 꺼짐', !(await js(`${one}.querySelector('input').checked`))); await type(deployText); await shot('04-editor'); await tidy('편집 화면', `${S}.editor`, 'textarea, .sc-under summary, .sc-under > .btn, .target-list, .sc-one, details.adv, .sc-actions button');
  check('문법 도움말에 다섯 가지 지시어', await js(`['@local', '@upload', '@backup', '@check', '@log'].every(k => ${S}.editor.querySelector('details.help pre').textContent.includes(k))`));

  // 내 PC 에서 빌드하는 단계
  await type(''); await click('.sc-under .btn', '배포 단계 추가'); await opened('배포 단계 추가');
  await js(`(() => { const s = ${top}.querySelector('select'); s.value = 'local'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await btn('넣기'); check('명령을 비우면 창 안에서 알림', await until(`${top}.querySelector('.field-err')`));
  await field('폴더', local); await field('명령', 'echo 빌드'); await shot('17-step-local'); await tidy('내 PC 명령 단계', DLG, 'button, input, select, .hint, .dep-line'); await btn('넣기'); await gone();
  check('폴더와 명령이 두 줄로', await js(`${area}.value`) === `@local cd ${local}\n@local echo 빌드`, await js(`${area}.value`));

  // 문법 오류·없는 파일은 접속 전에
  const run = () => click('.sc-actions .btn', '에서 실행'); // 한 대면 그 서버 이름
  await type('ls\n@upload x'); await run(); await until(`document.querySelector('.toast.error')`); check('문법 오류: 줄 번호, 접속 안 함', /2번째 줄/.test(await toasts()) && await terms() === 0, await toasts()); await clear();
  await type(`@upload ${path.join(local, '없음')} => /www`); await run(); await until(`document.querySelector('.toast.error')`); check('없는 파일도 접속 전에', /없습니다/.test(await toasts()) && await terms() === 0, await toasts()); await clear();

  // 배포: 첫째 성공, 둘째 실패, 셋째 시작 안 함
  await type(deployText); await run(); await opened('배포'); check('시작 전에 순서와 올릴 것, 명령은 안 돌아간다는 안내', /이 순서로 한 곳씩/.test(await text()) && /웹1.*웹2.*웹3/.test(await text()) && /파일 2개/.test(await text()) && /DB 변경/.test(await text()), await text()); await shot('05-confirm'); await tidy('시작 확인 창', DLG, 'button, li, .dep-ups > div, .hint');
  await btn('배포 시작'); check('진행 상황: 첫 서버만 시작', await until(`${S}.deployEl.querySelector('.dep-row.running') && ${S}.deployEl.querySelectorAll('.dep-row.waiting').length === 2`), await rows());
  check('스크립트 창에 머묾', await js(`App.active.kind`) === 'scripts'); await until(`/로그 기다리는/.test(${S}.deployEl.textContent)`); await shot('06-running');
  await until(`${S}.deployEl.querySelector('.dep-head b.error')`, 25000);
  check('완료·실패·시작 안 함', (await rows()).join() === '웹1:✔ 완료,웹2:✘ 실패,웹3:― 시작 안 함', await rows()); await shot('07-failed'); await tidy('진행 상황', `${S}.deployEl`, '.dep-head > *, .dep-st, .dep-name, .dep-msg, button');
  check('같은 실패를 알림으로 또 띄우지 않음', !(await js(`[...document.querySelectorAll('.toast.error')].length`)), await toasts());
  check('끝난 뒤: 멈추기 대신 닫기·되돌리기, 시작 안 한 서버에는 되돌리기 없음', await js(`(() => { const v = (r) => [...r.querySelectorAll('button')].filter(b => b.offsetParent).map(b => b.textContent).join('|'); return [...${S}.deployEl.children].map(v).join('/'); })()`) === '↩ 모두 이전 버전으로 되돌리기…|닫기/터미널 보기|↩ 되돌리기…/터미널 보기|↩ 되돌리기…/', await js(`${S}.deployEl.textContent`));
  check('실패한 까닭과 터미널 탭', /실패 패턴이 나왔습니다: ERROR 포트/.test(await js(`${S}.deployEl.textContent`)) && await terms() === 2, await js(`${S}.deployEl.textContent`));
  check('셋째 서버는 그대로', get(0, 'www/index.html') === '새 화면' && get(1, 'www/추가.js') === '새 파일' && get(2, 'www/index.html') === '옛 화면2' && get(2, 'www/추가.js') === null);
  await js(`App.activate(App.tabs.find(t => t.kind === 'term')); true`); await quiet(); await shot('08-terminal'); { const t = await js(`(() => { const b = App.active.term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) { const l = b.getLine(i); s += (l.isWrapped ? '' : String.fromCharCode(10)) + l.translateToString(true); } return s; })()`); check('터미널에 올린 것과 로그 결과가 남고 마지막 줄은 프롬프트', /\[배포\] 올렸습니다: .*파일 2개.*1개 백업/.test(t) && /\[배포\] 로그에서 찾았습니다: Started/.test(t) && /\n\$\s*$/.test(t), t); } await js(`App.activate(${S}); true`);

  // 되돌리기: 배포 뒤 바뀐 파일은 골라야만
  fs.writeFileSync(path.join(roots[0], 'www/추가.js'), '누가 고친 파일입니다');
  await click('.dep-head .btn', '모두 이전 버전으로'); await opened('이전 버전으로 되돌리기'); let t = await text();
  check('바뀐 파일 알림, 명령은 되돌리지 않는다는 안내', /바뀐 파일이 1개/.test(t) && /재시작 등\)은 되돌리지 않습니다/.test(t) && /지움 \(새로 올린 파일\)/.test(t), t);
  const boxes = () => js(`[...${top}.querySelectorAll('.dep-file')].map(r => r.querySelector('.mono').textContent + ':' + r.querySelector('input').checked)`);
  check('바뀐 파일은 체크가 꺼져 있음', (await boxes()).join() === '/www/index.html:true,/www/추가.js:false,/www/index.html:true,/www/추가.js:true', await boxes()); await shot('09-rollback'); await tidy('되돌리기 창', DLG, 'button, input, .dep-act, .dep-path, .dep-warn, .warn');
  win.setSize(900, 600); await quiet(); await tidy('좁은 창의 되돌리기', DLG, 'button, input, .dep-act, .dep-path, .dep-warn, .warn'); check('좁은 창에서도 창의 버튼이 화면 안에', await js(`${DLG}.getBoundingClientRect().bottom <= innerHeight`)); win.setSize(1280, 800); await quiet();
  check('처음 초점은 취소', await js(`document.activeElement.textContent`) === '취소'); await btn('취소'); await gone(); check('취소하면 아무것도 안 바뀜', get(0, 'www/index.html') === '새 화면');
  await click('.dep-row .btn', '되돌리기'); await opened('이전 버전으로 되돌리기'); check('서버 하나만', (await boxes()).length === 2, await boxes()); await btn('취소'); await gone();
  await click('.dep-head .btn', '모두 이전 버전으로'); await opened('이전 버전으로 되돌리기'); await btn('고른 파일 되돌리기'); await gone(); await until(`document.querySelector('.toast.ok')`);
  check('되돌려짐, 고르지 않은 파일은 그대로', get(0, 'www/index.html') === '옛 화면0' && get(0, 'www/추가.js') === '누가 고친 파일입니다' && get(1, 'www/index.html') === '옛 화면1' && get(1, 'www/추가.js') === null, [0, 1].map((i) => [get(i, 'www/index.html'), get(i, 'www/추가.js')]));
  check('되돌린 결과가 줄에 보임', await until(`/되돌림/.test(${S}.deployEl.textContent) && /남은 파일 1개/.test(${S}.deployEl.textContent)`), await js(`${S}.deployEl.textContent`)); await shot('10-rolled'); await clear();

  // 편집 화면의 배포 기록
  check('편집 화면에 배포 기록 칸', await until(`[...${S}.editor.querySelectorAll('details.adv > summary')].some(s => s.textContent.includes('배포 기록'))`));
  await js(`(() => { const d = [...${S}.editor.querySelectorAll('details.adv')].find(d => d.textContent.includes('배포 기록')); d.open = true; d.querySelector('.dep-run').open = true; d.scrollIntoView(); return true; })()`); await shot('11-history');
  await click('.dep-head .btn', '닫기'); check('진행 상황 닫기', !(await js(`!!${S}.deployEl.offsetParent`)));

  // 터미널의 ▶ 스크립트: 실패하면 되돌리기를 권함 / 셋째 서버는 성공
  await closeTerms(); await js(`App.openTerminal(Profiles.byId('b')); true`); await until(`App.active.kind === 'term' && App.active.ready`);
  await js(`(async () => { const sc = (await api.call('scripts:list')).find(x => x.name === '새 배포'); App.active.runScript(sc); return true; })()`);
  check('터미널에서 실패: 어디서든 되돌리기 버튼', await until(`[...document.querySelectorAll('.toast button')].some(b => b.textContent.includes('이전 버전으로 되돌리기'))`, 20000), await toasts()); await shot('12-terminal-toast');
  await click('.toast .btn', '이전 버전으로 되돌리기'); await opened('이전 버전으로 되돌리기'); await btn('고른 파일 되돌리기'); await gone(); await until(`document.querySelector('.toast.ok')`); check('알림에서 바로 되돌리기', get(1, 'www/index.html') === '옛 화면1' && get(1, 'www/추가.js') === null); await clear();

  // 백그라운드 (예약과 같은 경로): 대화상자 없이
  await js(`(async () => { const sc = (await api.call('scripts:list')).find(x => x.name === '새 배포'); await api.call('scripts:save', { ...sc, targets: ['c', 'b', 'a'] }); window.__bg = await api.call('schedule:runNow', sc.id); return true; })()`);
  check('백그라운드 실행도 차례로, 실패하면 멈춤', await js(`__bg.runs.map(r => r.status).join()`) === 'ok,error,skipped' && get(2, 'www/index.html') === '새 화면' && asked === 0, await js(`__bg.runs`)); await shot('13-background'); await clear();
  await js(`App.activate(${S}); true`); await click('.side-foot .btn', '배포 기록'); await opened('배포 기록'); await js(`${top}.querySelector('.dep-run').open = true; true`);
  check('모든 배포 기록', await js(`${top}.querySelectorAll('.dep-run').length`) === 4 && /백그라운드/.test(await text()) && /터미널/.test(await text()) && /스크립트 창/.test(await text()), await text()); await shot('14-all-history'); await tidy('배포 기록 창', DLG, 'button, .dep-st, .dep-title, .dep-name');
  await click('.modal .dep-row .btn', '되돌리기'); await opened('이전 버전으로 되돌리기'); await btn('고른 파일 되돌리기'); await until(`document.querySelector('.toast.ok')`); check('기록에서 서버 하나만 되돌리기', get(2, 'www/index.html') === '옛 화면2' && get(2, 'www/추가.js') === null && get(1, 'www/index.html') === '새 화면'); await btn('닫기'); await gone(); await clear();

  // 멈추기, 좁은 창, 밝은 테마
  await js(`${S}.reload().then(() => true)`); await until(`${S}.cur.name === '새 배포'`); replies[2] = '';
  await run(); await opened('배포'); await btn('배포 시작'); await until(`/로그 기다리는/.test(${S}.deployEl.textContent)`); win.setSize(900, 600); await js(`Settings.set('theme', 'light'); Settings.apply(); true`); await quiet(); await shot('15-small-light');
  await click('.dep-head .btn', '멈추기'); await until(`${S}.deployEl.querySelector('.dep-head b.stopped')`); check('멈추기: 남은 서버는 시작 안 함', (await rows()).map((x) => x.split(':')[1]).join() === '■ 중지됨,― 시작 안 함,― 시작 안 함', await rows()); await shot('16-stopped');
  await tidy('좁은 창의 진행 상황', `${S}.deployEl`, '.dep-head > *, .dep-st, .dep-name, .dep-msg, button');
  check('좁은 창에서도 까닭이 읽힘', await js(`${S}.deployEl.querySelector('.dep-row.stopped .dep-msg').offsetWidth`) >= 100);

  // 비밀번호를 저장하지 않은 서버: 되돌릴 때 묻는다 (지난번에 배포하다 꺼진 기록)
  win.setSize(1280, 800); await closeTerms(); await clear();
  const pwBox = `${top}?.querySelector('input[type=password]')`;
  const typePw = (v) => js(`(() => { const i = ${pwBox}; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); const c = [...${top}.querySelectorAll('label.check')].find(l => /저장/.test(l.textContent) && l.offsetParent); if (c && c.querySelector('input').checked) c.click(); ${top}.querySelector('.modal-btns .btn.primary').click(); return true; })()`);
  const undoOld = () => js(`Deploy.undo('old1'); true`);
  check('배포하다 꺼진 기록은 중지됨으로', await js(`api.call('deploy:list', null).then(l => l.find(r => r.id === 'old1').status)`) === 'stopped');
  await undoOld(); check('되돌릴 때 비밀번호를 물음', await until(pwBox)); await btn('취소'); await opened('이전 버전으로 되돌리기');
  check('비밀번호 취소: 까닭만 보이고 되돌리기 버튼 없음', !!(await js(`${top}.querySelector('.dep-srv .err')?.textContent`)) && !(await js(`[...${top}.querySelectorAll('.modal-btns button')].some(b => b.textContent.includes('되돌리기'))`)), await text()); await btn('닫기'); await gone();
  await undoOld(); await until(pwBox); await typePw('틀림'); check('틀리면 다시 물음', await until(`${pwBox} && ${pwBox}.value === ''`)); await typePw(PW); await opened('이전 버전으로 되돌리기');
  check('올리다 만 파일: 바뀌었는지 알 수 없다고 알림', /⚠/.test(await js(`${top}.querySelector('.dep-file').textContent`)), await text()); await btn('고른 파일 되돌리기'); await gone();
  check('비밀번호를 넣고 되돌리기', await until(`document.querySelector('.toast.ok')`) && get(0, 'www/옛배포.txt') === null, await toasts()); await clear();

  // 한 서버씩을 끄면 한꺼번에, 한 곳이 실패해도 나머지는 계속
  await js(`${S}.reload().then(() => true)`); await js(`(() => { const c = ${one}.querySelector('input'); if (c.checked) c.click(); return true; })()`); replies[2] = replies[0] = 'Started\n';
  check('직접 끈 것은 저장할 내용에 들어감', await js(`${S}.collect().oneByOne`) === false);
  await run(); await opened('배포'); check('한꺼번에 한다고 알림', /한꺼번에/.test(await text()), await text()); await btn('배포 시작'); await until(`${S}.deployEl.querySelector('.dep-head b.error')`, 25000);
  check('한꺼번에: 실패한 곳 말고는 완료', (await rows()).sort().join() === '웹1:✔ 완료,웹2:✘ 실패,웹3:✔ 완료', await rows()); await closeTerms(); await clear();

  // 빌드부터: 실패하면 서버는 건드리지 않고, 고치면 빌드 → 올리기 → 명령
  const out = path.join(local, 'app.txt'), move = process.platform === 'win32' ? 'copy /y' : 'cp';
  const build = (src) => `@local cd ${local}\n@local echo 컴파일 중\n@local ${move} ${src} app.txt\n@upload ${out} => /www/\ncd /www\necho restart\n@check ok`;
  fs.writeFileSync(path.join(local, 'src.txt'), '빌드한 것'); await js(`${S}.reload().then(() => true)`); await type(build('nosrc.txt'));
  await run(); await opened('배포'); check('시작 전에 내 PC 에서 실행할 명령을 보여 줌', /내 PC 에서 실행할 명령/.test(await text()) && /echo 컴파일 중/.test(await text()) && /끝난 뒤 확인/.test(await text()), await text()); await shot('18-build-confirm'); await tidy('빌드 확인 창', DLG, 'button, .dep-ups > div, .hint, li');
  await btn('배포 시작'); await until(`${S}.deployEl.querySelector('.dep-head b.error')`);
  check('빌드 실패: 서버는 시작 안 함, 출력이 보임', (await rows())[0] === '내 PC:✘ 실패' && (await rows()).slice(1).every((x) => /시작 안 함/.test(x)) && await terms() === 0 && await js(`${S}.deployEl.querySelector('.dep-out').offsetHeight`) > 20, await rows()); await shot('19-build-failed'); await tidy('빌드 진행 상황', `${S}.deployEl`, '.dep-head > *, .dep-st, .dep-name, .dep-msg, button, .dep-out');
  await type(build('src.txt')); await run(); await opened('배포'); await btn('배포 시작'); await until(`${S}.deployEl.querySelector('.dep-head b.ok')`, 25000);
  check('빌드 → 올리기 → 명령까지 완료', (await rows()).every((x) => /완료/.test(x)) && get(0, 'www/app.txt') === '빌드한 것', await rows()); await shot('20-build-ok'); await closeTerms(); await clear();
  // 명령이 비밀번호를 물을 때: 시작 창에서 입력받아 답한다
  const win32 = process.platform === 'win32';
  fs.writeFileSync(path.join(local, win32 ? 'ask.cmd' : 'ask.sh'), win32 ? '@echo off\r\nset /p PW=Enter password: \r\nif not "%PW%"=="tiger" exit /b 1\r\necho a,b> result.csv\r\n' : 'printf "Enter password: "; read -r PW; [ "$PW" = tiger ] || exit 1; echo a,b > result.csv\n');
  await type(`@expect (?i)password.*: => {ask:DB 비밀번호}\n@local cd ${local}\n@local ${win32 ? '.\\ask.cmd' : 'sh ask.sh'}\n@upload ${path.join(local, 'result.csv')} => /www/`);
  await run(); await opened('배포'); await btn('배포 시작'); check('비밀번호를 비우면 시작하지 않음', await until(`${top}.querySelector('.field-err')`));
  await field('DB 비밀번호', 'tiger'); await shot('22-ask'); await tidy('물어보는 값이 있는 시작 창', DLG, 'button, input, .dep-ups > div, .hint, li, .form-label'); await btn('배포 시작'); await until(`${S}.deployEl.querySelector('.dep-head b.ok')`, 25000);
  check('입력한 비밀번호로 답하고 결과를 올림', /a,b/.test(get(0, 'www/result.csv') || '') && !(await js(`${S}.deployEl.textContent`)).includes('tiger'), await js(`${S}.deployEl.textContent`)); await closeTerms(); await clear();
  await js(`App.openTerminal(Profiles.byId('a')); true`); await until(`App.active.kind === 'term' && App.active.ready`); fs.unlinkSync(path.join(roots[0], 'www/result.csv'));
  await js(`(async () => { App.active.runScript((await api.call('scripts:list')).find(x => x.name === '새 배포')); return true; })()`); await until(`${top}.querySelector('input[type=password]')`); await field('DB 비밀번호', 'tiger'); await btn('▶ 실행'); await gone();
  for (let i = 0; i < 100 && !get(0, 'www/result.csv'); i++) await new Promise((r) => setTimeout(r, 100)); check('터미널에서 실행할 때도 물어봄', /a,b/.test(get(0, 'www/result.csv') || '')); await closeTerms(); await clear(); await js(`App.activate(${S}); true`);
  check('비밀번호를 저장하지 않음', !fs.readFileSync(path.join(ud, 'scripts.json'), 'utf8').includes('tiger'));
  await type(deployText); await js(`${S}.save(true).then(() => true)`);

  // 접속 취소는 실패로
  await js(`(async () => { const sc = (await api.call('scripts:list')).find(x => x.name === '새 배포'); await api.call('scripts:save', { ...sc, targets: ['d'] }); await ${S}.reload(); return true; })()`); await until(`${S}.cur.targets.join() === 'd'`);
  await run(); await opened('배포'); await btn('배포 시작'); check('배포할 때 비밀번호를 물음', await until(pwBox)); await btn('취소'); await until(`${S}.deployEl.querySelector('.dep-head b.error')`);
  check('비밀번호 묻기를 취소하면 실패로 끝나고 되돌릴 것 없음', (await rows()).join() === '웹4:✘ 실패' && !(await js(`[...${S}.deployEl.querySelectorAll('button')].some(b => b.offsetParent && b.textContent.includes('되돌리기'))`)), await rows());
  replies[0] = 'Started\n'; await closeTerms(); await clear(); await run(); await opened('배포'); await btn('배포 시작'); await until(pwBox); await typePw(PW); await until(`${S}.deployEl.querySelector('.dep-head b.ok')`, 20000);
  check('물어본 비밀번호로 배포', (await rows()).join() === '웹4:✔ 완료', await rows()); await closeTerms();
  await click('.dep-head .btn', '이전 버전으로'); await opened('이전 버전으로 되돌리기'); check('이번에 켠 동안 맞았던 비밀번호는 다시 묻지 않음', !(await js(`!!${pwBox}`)) && (await boxes()).length >= 1, await text()); await btn('취소'); await gone();
  check('비밀번호가 기록 파일에 없음', !['schedule-log.json', 'scripts.json', ...fs.readdirSync(path.join(ud, 'deploys')).map((n) => 'deploys/' + n)].some((n) => fs.readFileSync(path.join(ud, n), 'utf8').includes(PW)));
});
