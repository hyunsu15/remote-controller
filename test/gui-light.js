'use strict';
/**
 * 메모리와 CPU 를 적게 쓰는지. 넘으면 무엇이 늘었는지 먼저 보고, 꼭 필요한 것일 때만 한도를 올린다.
 * 메모리는 앱 프로세스 모두의 개인 메모리 합(작업 관리자보다 40MB 쯤 크게 나온다). 시험 서버는 다른 프로세스로 띄워 섞이지 않게 한다.
 *   npx electron test/gui-light.js <출력폴더>     시험 서버 2520
 */
const { app } = require('electron');
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const T = require('./lib/gui')('light');
const WIN = process.platform === 'win32';
const root = T.mk('server'), local = T.mk('local');
// 파일 3천 개는 만들고 지우는 데만 10초가 걸려, 있는 것처럼 답하게 한다
fs.writeFileSync(path.join(root, '파일.txt'), 'x');
const many = `const fs = require('fs'), path = require('path'), rd = fs.readdir, st = fs.statSync; fs.readdir = (d, cb) => rd(d, (e, n) => cb(e, e ? n : Array.from({ length: 3000 }, (_, i) => '파일' + i + '.txt'))); fs.statSync = (p, ...a) => st(String(p).replace(/파일\\d+\\.txt$/, '파일.txt'), ...a);`;
const server = spawn('node', ['-e', `${many} require(${JSON.stringify(path.join(__dirname, 'sftp-server.js'))}).startServer(2520, 'utf8', ${JSON.stringify(root)})`], { stdio: 'ignore', windowsHide: true });
process.on('exit', () => server.kill());
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '서버', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2520, username: 'test', encoding: 'utf8', localDir: local, passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));

const cpu = () => app.getAppMetrics().reduce((n, p) => n + p.cpu.cumulativeCPUUsage, 0);
const mb = (type) => Math.round(app.getAppMetrics().filter((p) => !type || p.type === type).reduce((n, p) => n + (p.memory.privateBytes || 0), 0) / 1024);
/** 잠깐 치솟는 것은 빼고: 몇 초 동안 가장 적을 때 */
const settled = async (type) => { let low = Infinity; for (let i = 0; i < 6; i++) { await T.sleep(400); low = Math.min(low, mb(type)); } return low; };

T.run(async ({ win, js, until, quiet, btn, check, press, sleep, shot }) => {
  win.setSize(1280, 800); await quiet();
  const under = async (label, max, type) => { if (!WIN) return; const n = await settled(type); console.log(`${label}: ${n}MB (한도 ${max})`); check(`${label}: ${max}MB 아래`, n < max, n); return n; };
  const open = async () => { await js(`App.openTerminal(Profiles.byId('a')); true`); await until(`App.active.state === 'open'`); };
  const clean = async () => { for (let i = 0; i < 2; i++) await win.webContents.debugger.sendCommand('HeapProfiler.collectGarbage'); };

  check('그래픽 가속은 꺼진 채로 시작', !app.isHardwareAccelerationEnabled());
  await under('켰을 때', 155);
  await open(); await js(`window.__t = App.active.term; true`);
  check('기억할 줄 수 기본 3천', await js(`__t.options.scrollback`) === 3000);

  // 커서: 쉬면 깜빡임을 멈추고, 키를 누르거나 클릭하면 다시
  const blink = () => js(`App.active.term.options.cursorBlink`);
  check('입력하는 동안 커서가 깜빡임', await blink());
  await js(`TermLight.idle = 300; true`); await press('a');
  check('입력이 없으면 깜빡임만 멈춤', await until(`!App.active.term.options.cursorBlink`, 3000));
  check('멈춰도 커서는 보임', await until(`(() => { const c = App.active.el.querySelector('.xterm-cursor'); return !!c && !c.classList.contains('xterm-cursor-blink') && !c.classList.contains('xterm-cursor-outline'); })()`));
  await js(`TermLight.idle = 60000; true`); await press('b'); check('키를 누르면 다시 깜빡임', await blink());

  // 가려진 터미널: 출력이 쏟아져도 그리지 않고, 다시 보면 끝까지 나와 있음
  await open(); await until(`__t._core._renderService._isPaused === true`);
  check('xterm 안쪽이 그대로라 줄이기가 걸려 있음', await js(`Object.hasOwn(__t._core._renderService, 'handleSelectionChanged')`));
  await js(`(() => { const r = __t._core._renderService._renderer.value, o = r.renderRows; window.__drawn = 0; r.renderRows = function (...a) { __drawn++; return o.apply(this, a); }; return true; })()`);
  await js(`__t.selectAll(); true`);
  const c0 = cpu(); await js(`new Promise((r) => { let i = 0; const iv = setInterval(() => { for (let k = 0; k < 20; k++) __t.write('줄 ' + i * 20 + k + ' ' + 'x'.repeat(80) + '\\r\\n'); if (++i >= 200) { clearInterval(iv); __t.write('끝줄', () => r(true)); } }, 10); })`);
  const used = cpu() - c0, drawn = await js(`__drawn`);
  check('가려진 동안 그리지 않음', drawn === 0, drawn); check('가려진 터미널에 4천 줄: CPU 3초 아래', used < 3, used);
  await js(`App.activate(App.tabs[0]); true`); await quiet();
  check('다시 보면 마지막 줄까지 나옴', await until(`[...App.active.el.querySelectorAll('.xterm-rows > div')].some((x) => x.textContent.includes('끝줄'))`));
  await js(`__t.select(0, __t.buffer.active.baseY, 5); true`); await quiet();
  check('보이는 터미널의 선택은 바로 그려짐', await until(`App.active.el.querySelector('.xterm-selection div, .xterm-rows .xterm-decoration-top')`));
  await js(`__t.clearSelection(); true`);

  // 파일 창: 스레드를 적게 만들고, 연 프로그램에 설정이 새지 않음
  const before = await settled('Browser'); await js(`App.openFiles(Profiles.byId('a')); true`); check('파일 3천 개가 모두 보임', await until(`App.active.state === 'open' && App.active.remote?.view.length >= 3000`), await js(`[App.active.state, App.active.remote?.view.length, App.active.remote?.cwd]`));
  if (WIN) { const grown = await settled('Browser') - before; check('파일 창을 열 때 메인 프로세스가 28MB 넘게 늘지 않음', grown < 28, grown); }
  check('스레드 수 설정이 남아 다른 프로그램에 전해지지 않음', !('UV_THREADPOOL_SIZE' in process.env));
  await under('터미널 2개와 파일 3천 개', 245);

  // 많이 쓸 때
  for (let i = 0; i < 3; i++) await open();
  await js(`(async () => { for (const t of App.tabs.filter((x) => x.term)) await new Promise((r) => { for (let i = 0; i < 6000; i++) t.term.write('줄 ' + i + ' ' + 'x'.repeat(80) + '\\r\\n'); t.term.write('', r); }); return true; })()`);
  check('기억하는 줄은 정한 만큼만', await js(`App.tabs.filter((x) => x.term).every((t) => t.term.buffer.active.length === 3000 + t.term.rows)`));
  await clean(); await under('터미널 5개가 가득 + 파일 창', 260);

  // 설정: 줄 수는 열려 있는 터미널에도 바로, 그래픽 가속은 다음에 켤 때
  const ROW = `const row = (t) => [...document.querySelectorAll('.form-row')].find((x) => x.textContent.startsWith(t)), pick = (t, b) => [...row(t).querySelectorAll('button')].find((x) => x.textContent === b).click();`;
  const settings = async () => { await js(`Settings.open(); true`); await until(`(() => { ${ROW} return row('그래픽 가속') && !row('그래픽 가속').querySelector('input').disabled; })()`); await js(`[...document.querySelectorAll('.set-tabs button')].find((b) => b.textContent === '고급').click(); true`); };
  await settings();
  check('기본값: 3천 줄, 쉬면 멈춤, 스레드 2개, 그래픽 가속 끔', await js(`(() => { ${ROW} return row('기억할 줄 수').querySelector('.on').textContent + row('커서').querySelector('.on').textContent + row('동시에 처리할').querySelector('select').value + row('그래픽').querySelector('input').checked; })()`) === '3천 (기본)쉬면 멈춤 (기본)2false');
  await shot('01-perf');
  await js(`(() => { ${ROW} row('그래픽 가속').querySelector('input').click(); row('동시에 처리할').querySelector('select').value = '4'; pick('기억할 줄 수', '1천'); pick('커서', '깜빡이지 않음'); return true; })()`);
  check('저장하기 전에는 줄을 지우지 않음', await js(`__t.options.scrollback`) === 3000);
  await btn('저장'); await until(`__t.options.scrollback === 1000`);
  check('줄 수가 열려 있는 터미널에도 적용됨', await js(`__t.buffer.active.length === 1000 + __t.rows`));
  check('커서 설정도 바로 적용됨', await js(`App.tabs.filter((x) => x.term).every((t) => t.term.options.cursorBlink === false)`));
  check('다시 켜야 한다고 알림', await until(`/다시 켜면/.test(document.querySelector('#toasts').textContent)`));
  const saved = () => JSON.parse(fs.readFileSync(path.join(T.ud, 'startup.json'), 'utf8'));
  check('그래픽 가속과 스레드 수가 저장됨', saved().gpu === true && saved().threads === 4, saved());
  await settings(); check('다시 열면 저장한 값이 보임', await js(`(() => { ${ROW} return row('그래픽').querySelector('input').checked && row('동시에 처리할').querySelector('select').value === '4'; })()`)); await btn('취소');
  await js(`api.call('app:setStartup', { gpu: 'x', threads: 999 })`); check('쓸 수 없는 값은 받지 않음', saved().gpu === true && saved().threads === 4, saved());

  await js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`); await sleep(300); await clean();
  await under('모두 닫으면 다시 줄어듦', 235);
}, { after: () => server.kill() });
