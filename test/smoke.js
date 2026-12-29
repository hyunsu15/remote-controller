'use strict';
/**
 * 빌드한 앱이 이 운영체제에서 실제로 도는지 확인 (Windows · 맥 · 리눅스 공통. GitHub Actions 가 파일을 올리기 전에 돌린다).
 *   node test/smoke.js <실행 파일> [앱에 넘길 인수…]
 * 앱을 띄우고 디버깅 포트로 들여다본다: 화면, 셸마다 터미널, 내 PC 파일, 스크립트, SFTP 접속·올리기·받기.
 * 설정은 임시 폴더를 쓴다. 실패가 있으면 종료 코드 1.
 */
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path');
const { version } = require('../package.json');
const { startServer } = require('./sftp-server');

const [exe, ...more] = process.argv.slice(2);
if (!exe) { console.error('실행 파일을 넣어 주세요.'); process.exit(2); }
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rm-smoke-')));
const root = path.join(tmp, 'server'), local = path.join(tmp, "내 PC's 폴더"), sub = path.join(local, '하위 폴더');
for (const d of [root, sub]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(root, '서버 파일.txt'), '받기 확인');
fs.writeFileSync(path.join(local, '내 파일.txt'), '올리기 확인');

let failed = 0;
const { failed: explain, passed } = require('./lib/explain');
const check = (name, ok, info) => { if (!ok) failed++; console.log(ok ? (passed(), 'PASS ' + name) : explain(name, info)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

/** 디버깅 포트로 화면에 붙는다 */
async function attach(port, child, ms = 120000) {
  const t = Date.now();
  while (Date.now() - t < ms && !child.exitCode && !child.signalCode) { // 윈도우 실행기는 앱을 띄우고 0 으로 먼저 끝난다
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page' && /index\.html/.test(x.url));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
        let n = 0; const wait = new Map();
        ws.onmessage = (m) => { const d = JSON.parse(m.data); if (wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
        const cdp = (method, params = {}) => new Promise((r) => { wait.set(++n, r); ws.send(J({ id: n, method, params })); });
        const js = async (expression) => {
          const { result: r } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
          return r.result.value;
        };
        console.log(`화면이 뜨기까지 ${((Date.now() - t) / 1000).toFixed(1)}초`);
        return { js, cdp };
      }
    } catch (_) { /* 아직 안 떴음 */ }
    await sleep(200);
  }
  throw new Error(`앱 화면이 뜨지 않음 (${Math.round((Date.now() - t) / 1000)}초, ${child.exitCode === null && !child.signalCode ? '프로그램은 떠 있음' : '프로그램이 끝남: ' + (child.signalCode || child.exitCode)})`);
}

(async () => {
  const [port, sshPort] = [await freePort(), await freePort()];
  startServer(sshPort, 'utf8', root, {});
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exe, [...more, `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, 'profile')}`], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let err = ''; child.stderr.on('data', (d) => { err += d; }); child.stdout.on('data', (d) => { err += d; });
  child.on('error', (e) => { err += e.message; });
  let page;
  try {
    page = await attach(port, child);
    const { js } = page;
    const until = async (c, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(80); } return false; };
    await until(`typeof State !== 'undefined' && State.info && document.querySelector('#btnLocalFiles')`);
    await js(`window.__e = []; addEventListener('error', e => __e.push(e.message)); addEventListener('unhandledrejection', e => __e.push(String(e.reason && e.reason.message || e.reason)));
      window.__out = {}; api.on('term:data', (id, s) => { __out[id] = (__out[id] || '') + s; }); window.__plain = s => s.replace(/\\x1b\\][^\\x07\\x1b]*(\\x07|\\x1b\\\\)/g, '').replace(/\\x1b\\[[0-9;]*H/g, '\\n').replace(/\\x1b\\[[0-9;?]*[A-Za-z]/g, ''); window.__x = {}; api.on('term:exit', (id, t, why) => { __x[id] = why; }); true`);
    const info = await js(`State.info`);
    check('화면이 뜨고 버전이 맞음', info.version === version && info.platform === process.platform, info);

    // 셸마다: 지금 폴더 알림, 한글, 따옴표가 든 폴더로 옮기기, exit 로 끝내기
    const shells = await js(`api.call('localterm:shells')`);
    check('내 PC 셸이 있음: ' + shells.map((s) => s.label).join(', '), shells.length > 0);
    for (const s of shells) {
      const mark = (d) => `(__out[id] || '').replace(/\\\\/g, '/').toLowerCase().includes(${J(']9;9;' + d.replace(/\\/g, '/').toLowerCase())})`;
      const id = await js(`window.id = undefined; (async () => { window.id = (await api.call('localterm:open', ${J(s.id)}, 200, 30, ${J(local)})).id; return id; })()`);
      const a = await until(mark(local), 30000);
      await js(`api.termWrite(id, 'echo 한글-' + (20 + 22) + '\\r'); true`);
      const b = await until(`/[\\r\\n]한글-42/.test(__plain(__out[id]))`); // 줄 맨 앞: 친 글자가 아니라 출력
      await sleep(500);
      const c = await js(`api.call('localterm:cd', id, ${J(sub)})`) && await until(mark(sub));
      await js(`api.termWrite(id, 'exit\\r'); true`);
      const d = await until(`__x[id]`) && await js(`__x[id]`);
      check(`${s.label}: 폴더 알림 · 한글 · 폴더 이동 · 끝내기`, a && b && c && d === 'exit', { a, b, c, d, out: (await js(`__out[${J(id)}] || ''`)).replace(/^([^]{700})[^]+([^]{300})$/, '$1 … $2') });
    }

    // 내 PC 탭: 목록, 경로 조각, 위로, 터미널 켜기
    await js(`for (const p of ['pcA', 'pcB']) localStorage.setItem('pcLast_' + p, ${J(local)}); App.openLocal(); true`); // 맥에서 바탕 화면을 읽으면 권한을 묻는다
    await until(`App.active && App.active.a && App.active.a.cwd && App.active.ready !== false`);
    await js(`App.active.a.go(${J(sub)})`);
    await js(`App.active.a.up()`);
    const pane = await js(`({ cwd: App.active.a.cwd, names: App.active.a.entries.map(e => e.name).sort(), crumbs: App.active.a.crumbs.parts(App.active.a.cwd).map(p => p.path), join: App.active.a.join(App.active.a.cwd, '하위 폴더') })`);
    check('내 PC 파일: 목록과 위로 가기', pane.cwd === local && J(pane.names) === J(['내 파일.txt', '하위 폴더'].sort()), pane);
    check('내 PC 파일: 경로 조각과 이어 붙이기', pane.join === sub && pane.crumbs[pane.crumbs.length - 1] === local && pane.crumbs.includes(tmp), pane);
    await js(`App.active.activePane = App.active.a; App.active.dock.newTerm(); true`);
    check('내 PC 탭의 터미널이 그 폴더에서 열림', await until(`App.active.dock.panel && App.active.dock.panel.active && App.active.dock.panel.active.state === 'open' && PC.key(App.active.dock.panel.active.cwd) === PC.key(${J(local)})`, 30000),
      await js(`App.active.dock.panel && App.active.dock.panel.active && App.active.dock.panel.active.cwd`));

    // SFTP: 접속, 올리기, 받기
    const pid = await js(`(async () => (window.pid = (await api.call('profiles:save', { name: '점검', protocol: 'ssh', host: '127.0.0.1', port: ${sshPort}, username: 'test', password: '테스트pw', encoding: 'utf8' })).id))()`);
    const fsId = await js(`(async () => { const r = await api.call('fs:open', ${J(pid)}); return r.id || r; })()`);
    const list = await js(`api.call('fs:list', ${J(fsId)}, '/')`);
    check('SFTP 접속과 한글 파일 이름', Array.isArray(list) && list.some((e) => e.name === '서버 파일.txt'), list);
    await js(`(async () => {
      await api.call('xfer:enqueue', { sessId: ${J(fsId)}, direction: 'up', items: [{ path: ${J(path.join(local, '내 파일.txt'))}, name: '내 파일.txt', isDir: false, size: 16 }], destDir: '/' });
      await api.call('xfer:enqueue', { sessId: ${J(fsId)}, direction: 'down', items: [{ path: '/서버 파일.txt', name: '서버 파일.txt', isDir: false, size: 13 }], destDir: ${J(sub)} }); return true; })()`);
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return null; } };
    for (let i = 0; i < 100 && !(read(path.join(root, '내 파일.txt')) === '올리기 확인' && read(path.join(sub, '서버 파일.txt')) === '받기 확인'); i++) await sleep(100);
    check('SFTP 올리기 · 받기', read(path.join(root, '내 파일.txt')) === '올리기 확인' && read(path.join(sub, '서버 파일.txt')) === '받기 확인', [fs.readdirSync(root), fs.readdirSync(sub), await js(`api.call('xfer:list')`)]);

    // 내 PC 스크립트: 처음 들어 있는 예제가 저장한 비밀번호를 받는다
    const ran = await js(`(async () => {
      const sc = (await api.call('scripts:list')).find(s => s.kind === 'local'); let out = '';
      const done = new Promise(r => { api.on('local:data', (id, t) => { out += t; }); api.on('local:exit', (id, code) => r(code)); });
      await api.call('local:run', 'smoke1', sc, pid);
      const code = await Promise.race([done, new Promise(r => setTimeout(() => r('시간 초과'), 20000))]);
      return { name: sc.name, code, out }; })()`);
    check(`내 PC 스크립트: ${ran.name}`, ran.code === 0 && /자동 입력 성공/.test(ran.out), ran);
    await js(`api.call('fs:close', ${J(fsId)})`);
    check('화면 오류 없음', !(await js(`__e.length`)), await js(`__e`));
  } catch (e) { check('끝까지 돌기', false, e.message + '\n' + err.slice(-2000)); }
  if (page) {
    try { await page.js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`); } catch (_) {}
    page.cdp('Browser.close');
    let up = true;
    for (let i = 0; i < 50 && up; i++) { await sleep(200); up = await fetch(`http://127.0.0.1:${port}/json`).then(() => true, () => false); }
    check('묻지 않고 바로 꺼짐', !up);
  }
  if (child.exitCode === null) { try { process.platform === 'win32' ? child.kill() : process.kill(-child.pid, 'SIGKILL'); } catch (_) {} }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); } catch (_) {}
  console.log(failed ? `실패 ${failed}` : '모두 통과');
  process.exit(failed ? 1 : 0);
})();
