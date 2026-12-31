'use strict';
/**
 * GUI 점검: 전송 칸. 한 줄/펼친 목록 두 상태, 높이 끌기, 실패 표시와 다시 시도(끊겼으면 연결부터), 같은 이름 표시, 좁은 창.
 *   npx electron test/gui-xfer.js <출력폴더>
 * 시험 서버(2304)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('xfer');
const { ud, mk } = T;

const root = mk('root'), local = mk('local');
fs.writeFileSync(path.join(local, '있는파일.txt'), '내용\n');
const W = { ok: 0, bad: 0, clients: new Set(), size: null };
const net = { watch: W, lag: 0 };
startServer(2304, 'utf8', root, net);
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2304, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));
dialog.showMessageBox = async () => ({ response: 0 });

T.run(async ({ win, js, until, quiet, sleep, type, toasts, shot, check }) => {
  const both = `App.active?.dock?.term?.state==='open' && App.active.dock.files?.state==='open' && App.active.dock.files.fsId && App.active.dock.files.remote.cwd`;
  const folded = () => js(`Transfers.collapsed`);
  const sum = () => js(`document.querySelector('#xferSummary').textContent`);
  const H = () => js(`Math.round(document.querySelector('#xferPanel').getBoundingClientRect().height)`);
  const see = (id) => js(`(() => { const b = document.querySelector('${id}'); return b.offsetParent ? b.textContent : ''; })()`);
  const at = (sel) => js(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  const mouse = (type, x, y, n = 1) => win.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: n, modifiers: type === 'mouseMove' ? [] : ['leftButtonDown'] });
  const click = async (sel, n = 1) => { const p = await at(sel); for (let i = 1; i <= n; i++) { mouse('mouseDown', p.x, p.y, i); mouse('mouseUp', p.x, p.y, i); } await quiet(); };
  // 끌기는 한 번에 보낸다: 점검하는 동안 진짜 마우스가 창 위에서 움직이면 그 자리로 끌리므로
  const drag = async (toY) => {
    await js(`(() => { const b = document.querySelector('#splitter-xfer'), r = b.getBoundingClientRect(), y = r.top + r.height / 2, ev = (t, type, cy) => t.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 700, clientY: cy }));
      ev(b, 'mousedown', y); for (const k of [0.1, 0.3, 0.7, 1]) ev(document, 'mousemove', y + (${toY} - y) * k); ev(document, 'mouseup', ${toY}); return true; })()`);
    await quiet();
  };
  const send = (names) => js(`(() => { const F = App.active.dock.files; F.transfer('up', ${JSON.stringify(names)}.map(n => ({ path: ${JSON.stringify(local + path.sep)} + n, name: n, isDir: false, size: 3, mtime: 0 })), '/'); return true; })()`);
  const fake = (o) => js(`Transfers.update(${JSON.stringify({ src: 'C:\\x', destDir: '/y', label: '운영', direction: 'up', status: 'running', doneBytes: 0, totalBytes: 100, files: 1, filesDone: 0, ...o })}); Transfers.draw(); true`);
  const idle = `!Transfers.activeJobs.length && !Transfers.retrying`;
  win.setSize(1280, 800); win.show(); win.focus();
  await until(`document.querySelectorAll('.profile').length === 1`);
  check('경계선에 잡는 표시', await js(`getComputedStyle(document.querySelector('#splitter-xfer'), '::after').backgroundColor`) !== 'rgba(0, 0, 0, 0)');
  check('처음에는 한 줄', await folded() && await see('#btnXferToggle') === '목록 ▴' && !(await see('#xferPolicyBox')), await see('#btnXferToggle'));
  await js(`App.goServer(Profiles.byId('a')); true`); await until(both); await quiet();
  await js(`document.querySelector('.srv-tip button')?.click(); true`);

  // 두 상태
  const one = await H();
  await click('.xfer-head .spacer'); check('줄의 빈 곳을 눌러 펼침', !(await folded()) && await H() >= 170 && await see('#btnXferToggle') === '접기 ▾', await H());
  await click('#btnXferToggle'); check('단추로 접음', await folded() && await H() === one);
  const bottom = await js(`document.querySelector('#main').getBoundingClientRect().bottom`);
  await drag(bottom - 130); check('경계선을 조금 끌어도 어중간한 두 줄이 되지 않음', !(await folded()) && await H() === 170, await H());
  await drag(bottom - 260); const mid = await H(); check('더 끌면 그만큼 커짐', Math.abs(mid - 260) <= 8, mid);
  await click('#splitter-xfer', 2); const big = await H(); check('경계선 더블클릭: 크게', big > mid + 40, [mid, big]);
  await click('#splitter-xfer', 2); check('한 번 더: 원래 크기', await H() === mid, await H());
  await drag(bottom - 60); check('작게 끌면 한 줄로 접힘', await folded() && await H() === one, await H());
  await click('#splitter-xfer', 2); check('접힌 경계선 더블클릭: 예전 높이로 펼침', !(await folded()) && await H() === mid, await H());
  await js(`localStorage.setItem('xferHeight', '61'); Transfers.setHeight(); true`); check('예전에 아주 작게 저장된 높이도 바로잡음', await H() === 170, await H());
  await js(`localStorage.setItem('xferHeight', '240'); Transfers.setHeight(); true`); await click('#btnXferToggle');

  // 진행 중: 그려지는 사이에도 눌린다
  await fake({ id: 'f1', name: '큰파일.zip', doneBytes: 45 });
  const tick = `window.__t = setInterval(() => { const j = Transfers.jobs.get('f1'); if (j) Transfers.update({ ...j, doneBytes: (j.doneBytes + 1) % 100 }); }, 15); true`;
  await js(tick);
  const slow = async (sel) => { const p = await at(sel); mouse('mouseDown', p.x, p.y); await sleep(90); mouse('mouseUp', p.x, p.y); await quiet(400); }; // 진행률이 계속 바뀌는 중이라 조용해지지 않는다
  await js(`window.__e = []; for (const t of ['mousedown', 'mouseup', 'click', 'blur']) addEventListener(t, (e) => __e.push(t + ':' + (e.target.id || e.target.className || e.target.nodeName)), true); true`);
  await slow('#xferSummary'); check('진행률이 바뀌는 중에도 줄이 눌림', !(await folded()), await js(`__e`));
  await js(`window.__c = 0; document.addEventListener('click', (e) => { if (e.target.closest('.xrow.running .xact button')) __c++; }, true); true`);
  await slow('.xrow.running .xact button'); check('진행 중인 항목의 취소도 한 번에 눌림', await js(`window.__c`) === 1, await js(`window.__c`));
  await js(`clearInterval(__t); Transfers.drop('f1'); true`); await click('#btnXferToggle');

  // 진짜 실패 → 줄에 알림 → 다시 시도
  const top0 = await js(`App.active.dock.files.remote.listEl.getBoundingClientRect().height`);
  await send(['a.log', '있는파일.txt', 'b.log']); await until(`Transfers.jobs.size === 3 && ${idle}`); await quiet();
  check('실패해도 펼치지 않고 화면이 밀리지 않음', await folded() && await js(`App.active.dock.files.remote.listEl.getBoundingClientRect().height`) === top0);
  check('한 줄에 실패 개수와 이유', /^✘ 2개 실패b\.log: ./.test(await sum()), await sum());
  check('모두 다시 시도 단추', await see('#btnXferRetry') === '⟳ 모두 다시 시도' && await see('#btnXferDismiss') === '✕', await see('#btnXferRetry'));
  await js(`document.querySelector('#toasts').innerHTML = ''; true`); await shot('01-failed-line');
  await click('#btnXferToggle');
  check('목록: 실패한 것이 위에', (await js(`[...document.querySelectorAll('.xrow')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(r => r.className.split(' ')[1]).join()`)) === 'error,error,done');
  check('목록: 글자로 된 다시 시도', await js(`[...document.querySelectorAll('.xrow.error .xact button')].map(b => b.textContent).join()`) === '다시 시도,다시 시도');
  await shot('02-failed-list');
  fs.writeFileSync(path.join(local, 'a.log'), 'a\n');
  await js(`[...document.querySelectorAll('.xrow.error')].find(r => /a\\.log/.test(r.textContent)).querySelector('.xact button').click(); true`);
  check('하나만 다시 시도', await until(`Transfers.failed.length === 1 && ${idle}`) && fs.existsSync(path.join(root, 'a.log')), await sum());
  await click('#btnXferToggle');
  check('하나 남으면 "다시 시도"', await see('#btnXferRetry') === '⟳ 다시 시도' && /^✘ 실패b\.log/.test(await sum()), [await see('#btnXferRetry'), await sum()]);

  // 끊긴 뒤: 연결부터 하고 이어서
  fs.writeFileSync(path.join(local, 'b.log'), 'b\n');
  await js(`(() => { const F = App.active.dock.files; F.retry.start = () => 0; App.active.retry && (App.active.retry.start = () => 0); return true; })()`);
  for (const c of W.clients) c.end();
  await until(`App.active.dock.files.state === 'closed'`); await quiet();
  check('끊기면 단추가 "연결 후 다시 시도"', await see('#btnXferRetry') === '⟳ 연결 후 다시 시도', await see('#btnXferRetry')); await shot('03-disconnected');
  await click('#btnXferRetry');
  check('누르면 연결하고 보냄', await until(`Transfers.failed.length === 0 && ${idle}`, 15000) && fs.existsSync(path.join(root, 'b.log')), [await sum(), await js(`document.querySelector('#toasts').textContent`)]);
  await js(`Transfers.draw(); true`); check('성공하면 빨간 줄이 사라짐', !(await js(`document.querySelector('#xferPanel').classList.contains('failed')`)) && !(await see('#btnXferRetry')) && /^✔/.test(await sum()), await sum());

  // 탭이 닫힌 경우 / 실패가 다른 완료에 묻히지 않음 / ✕
  await js(`document.querySelector('#btnXferClear').click(); true`); await until(`Transfers.jobs.size === 0`);
  await fake({ id: 'e1', name: 'x.log', tabUid: 'ft999', status: 'error', error: '권한이 없습니다', endedAt: 1 });
  await fake({ id: 'd1', name: 'y.log', status: 'done', doneBytes: 100, endedAt: 2 });
  check('나중에 다른 것이 끝나도 실패가 남아 있음', /^✘ 실패x\.log: 권한이 없습니다$/.test(await sum()), await sum());
  await js(`document.querySelector('#toasts').innerHTML = ''; true`); await click('#btnXferRetry');
  check('탭이 닫혀 있으면 이유를 알리고 실패는 그대로', await until(`/파일 탭이 닫혀/.test(document.querySelector('#toasts').textContent)`, 2000) && await js(`Transfers.failed.length`) === 1);
  await fake({ id: 'r1', name: '큰파일.zip', doneBytes: 45 });
  check('보내는 중에는 진행률과 실패 개수', /^큰파일\.zip45%.*실패 1개$/.test(await sum()) && !(await see('#btnXferRetry')), await sum());
  await js(`Transfers.drop('r1'); Transfers.summary(); document.querySelector('#toasts').innerHTML = ''; true`);
  await click('#btnXferDismiss'); check('✕: 표시만 닫고 목록에는 남음', !/^✘ 실패/.test(await sum()) && await js(`Transfers.jobs.has('e1')`) && !(await see('#btnXferRetry')), await sum());

  // 같은 이름 처리: 기본이 아닐 때만 줄에
  check('물어보기면 줄에 안 보임', await see('#xferPolicyNow') === '');
  const policy = (v) => js(`(() => { const s = document.querySelector('#xferPolicy'); s.value = '${v}'; s.dispatchEvent(new Event('change')); return true; })()`);
  await policy('resume'); check('다른 것이면 짧은 이름으로', await see('#xferPolicyNow') === '같은 이름: 이어받기', await see('#xferPolicyNow')); await shot('04-policy');
  await click('#xferPolicyNow'); check('누르면 펼쳐서 바꿀 수 있음', !(await folded()) && await js(`document.activeElement.id`) === 'xferPolicy' && !!(await see('#xferPolicyBox')));
  await policy('ask'); await click('#btnXferToggle');

  // 좁은 창, 긴 이유, 밝은 화면
  const long = '원격 서버가 파일을 쓰지 못했습니다: 디스크 공간이 부족합니다 (No space left on device) /var/www/html/아주/긴/경로/이름.log';
  await fake({ id: 'e2', name: '이름이 아주 길어서 한 줄에 다 들어가지 않는 파일 이름.tar.gz', status: 'error', error: long, endedAt: 3 });
  await fake({ id: 'e3', name: 'z.log', status: 'error', error: long, endedAt: 4 });
  win.setSize(900, 600); await quiet();
  const fits = () => js(`(() => { const m = document.querySelector('#main').getBoundingClientRect(); return [...document.querySelectorAll('.xfer-head > *')].filter(x => x.offsetParent && !x.matches('.spacer')).every(x => { const r = x.getBoundingClientRect(); return r.right <= m.right + 1 && r.height < 34; }); })()`);
  check('좁은 창: 단추가 잘리지 않음', await fits() && !!(await see('#btnXferRetry'))); await js(`document.querySelector('#toasts').innerHTML = ''; true`); await shot('05-narrow-line');
  await click('#btnXferToggle'); check('좁은 창에서 펼침: 두 항목 이상 보임', await fits() && await js(`document.querySelector('#xferList').clientHeight`) >= 80, await H()); await shot('06-narrow-list');
  win.setSize(1280, 800); await quiet(); await click('#btnXferToggle');

  // 새 파일을 올리다 취소: 앞부분만 남았다고 알리고 바로 지울 수 있다
  await js(`for (const id of ['e1', 'e2', 'e3']) Transfers.jobs.delete(id); true`); net.lag = 100; fs.writeFileSync(path.join(local, '큰것.bin'), Buffer.alloc(40 << 20, 3)); const far = path.join(root, '큰것.bin');
  await js(`document.querySelector('#toasts').innerHTML = ''; window.__cut = api.on('xfer:update', (j) => { if (j.name === '큰것.bin' && j.status === 'running' && j.doneBytes > 1e6 && !window.__cutOnce) { window.__cutOnce = 1; api.call('xfer:cancel', j.id); } }); App.active.dock.files.transfer('up', [{ path: ${JSON.stringify(path.join(local, '큰것.bin'))}, name: '큰것.bin', isDir: false, size: ${40 << 20}, mtime: 0 }], App.active.dock.files.remote.cwd); true`);
  check('취소하면 앞부분만 남았다고 알림', await until(`/취소했습니다\\. 서버에 큰것\\.bin 의 앞부분\\([\\d.]+ [KM]B\\)만 남아/.test(document.querySelector('#toasts').textContent)`, 15000), [await toasts(), await js(`[...Transfers.jobs.values()].map((j) => [j.name, j.status, j.doneBytes, j.error, j.left, window.__cutOnce])`)]);
  check('목록에도 보임', await js(`Transfers.cut([...Transfers.jobs.values()].pop())`).then((x) => /^앞부분 [\d.]+ [KM]B만 남음$/.test(x)), await js(`Transfers.cut([...Transfers.jobs.values()].pop())`)); check('서버에 정말 있음', fs.existsSync(far)); net.lag = 0; await shot('08-cut', { see: ['#toasts'] });
  await click('#toasts .toast-btns button'); check('[남은 것 지우기]', await until(`/지웠습니다/.test(document.querySelector('#toasts').textContent) && !App.active.dock.files.remote.view.some((x) => x.name === '큰것.bin')`) && !fs.existsSync(far), await toasts());
  await js(`Settings.set('theme', 'light'); true`); await quiet(); await shot('07-light');
});
