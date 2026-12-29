'use strict';
/**
 * 내 PC 터미널 끝내기 (화면 없이).   node test/localterm-test.js
 *  - 닫은 뒤 늦게 PID 로 죽이지 않는다 (그 번호를 새로 받은 다른 터미널이 죽던 문제)
 *  - 그래도 터미널에서 돌던 프로그램은 같이 끝난다
 *  - 직접 끝낸 것(exit, Ctrl+D)과 저절로 끝난 것을 구분한다
 */
const { execFileSync, fork } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LocalTerminal, shells, settled, cdCommand } = require('../src/main/localterm');

// 스스로 끝내면 아직 닫히지 않은 콘솔을 기다리다 멈출 때가 있다. 자식에서 점검하고 결과를 받으면 바로 끝낸다
if (!process.send) {
  const kid = fork(__filename);
  kid.on('message', (m) => { process.exitCode = m.failed ? 1 : 0; kid.kill('SIGKILL'); });
  kid.on('exit', (c, sig) => { if (process.exitCode !== undefined) return; process.exitCode = 1; console.log(`FAIL 점검하던 프로세스가 갑자기 끝남  → ${sig || '코드 0x' + (c >>> 0).toString(16)}`); });
  return;
}

let failed = 0;
const { failed: explain, passed } = require('./lib/explain');
const check = (name, ok, info) => { if (!ok) failed++; console.log(ok ? (passed(), 'PASS ' + name) : explain(name, info)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await sleep(50); } return false; };
const alive = (pid) => { try { kill0(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// 라이브러리가 process.kill 을 부르는지 지켜본다 (실제로 죽이지는 않음)
const kill0 = process.kill.bind(process), kills = [];
process.kill = (pid, sig) => { if (sig === 0) return kill0(pid, 0); kills.push(pid); return true; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-lt-'));
let n = 0;
async function open(shell) {
  const t = new LocalTerminal('t' + n++, (ch, _id, ...a) => { if (ch === 'term:exit') t.ended = a; if (ch === 'term:data') t.out += a[0]; });
  t.out = '';
  t.open(shell, 100, 30, dir);
  if (!(await until(() => t.prompted, 20000))) throw new Error(shell + ' 프롬프트가 뜨지 않음');
  return t;
}

async function closing() {
  // 닫힘 신호를 무시하려는 프로그램, 손자 프로세스까지
  const js = path.join(dir, 'srv.js'), pf = path.join(dir, 'pids.txt');
  fs.writeFileSync(js, `const fs=require('fs');fs.appendFileSync(${JSON.stringify(pf)},process.pid+'\\n');
    for(const s of ['SIGHUP','SIGINT','SIGBREAK'])process.on(s,()=>{});require('http').createServer(()=>{}).listen(0,'127.0.0.1');
    if(process.argv[2])require('child_process').spawn(process.execPath,[__filename],{stdio:'inherit'});setInterval(()=>{},1e3);`);
  const ts = await Promise.all(['powershell', 'cmd'].map(open));
  for (const t of ts) t.write(`node "${js}" child\r`);
  const pids = () => (fs.existsSync(pf) ? fs.readFileSync(pf, 'utf8').trim().split('\n').map(Number) : []);
  check('시험용 서버 프로그램 4개가 뜸', await until(() => pids().length === 4), pids());
  const shellPids = ts.map((t) => t.pty.pid), idle = await open('cmd');
  const t0 = Date.now();
  for (const t of ts) t.close();
  check('터미널에서 돌던 프로그램도 끝남 (손자까지)', await until(() => ![...shellPids, ...pids()].some(alive), 15000), pids().filter(alive));
  console.log(`     (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
  await sleep(Math.max(0, 7000 - (Date.now() - t0)));
  check('닫은 뒤 늦게 PID 로 죽이지 않음', kills.length === 0, kills);
  check('다른 터미널은 그대로', !idle.ended && alive(idle.pty.pid));
  let threw = null; const w = idle.pty._agent && idle.pty._agent._conoutSocketWorker;
  if (w) { try { w._worker.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); } catch (e) { threw = e.message; } }
  check('출력을 읽는 스레드의 오류가 앱 오류가 되지 않음', (process.platform !== 'win32' || !!w) && !threw, threw);
  idle.close();
}

/** 폴더로 옮기는 명령을 진짜 PowerShell 이 읽게 해 본다. 둥근 따옴표는 영문 윈도우에서 입력 중에 사라지므로 명령에 그대로 있으면 안 된다 */
function curly() {
  if (process.platform !== 'win32') return;
  for (const n of ["it's $(calc) & 100%", '둥근’따옴표‘; echo 뚫림', "’'’"]) {
    const d = path.join(dir, n), cmd = cdCommand('powershell', d); fs.mkdirSync(d);
    const out = execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue'; ${cmd}; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Get-Location).ProviderPath))`, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const at = Buffer.from(out.trim(), 'base64').toString();
    check(`powershell: "${n}" 폴더로 옮기는 명령`, !/[\u2018-\u201b]/.test(cmd) && path.basename(at) === n, { cmd, at });
  }
}

async function ending(shell, bad) {
  const [a, b, c] = await Promise.all([open(shell), open(shell), open(shell)]);
  a.write(bad + '\r'); await sleep(200); await until(() => !a.busy); a.write('exit\r');
  execFileSync('taskkill', ['/f', '/pid', String(b.pty.pid)]); // 쉬는 중에 밖에서 끝냄
  c.write('timeout /t 60\r'); /* gui-local 이 PING 을 세므로 다른 것으로 */ await sleep(300); c.inputAt -= 20 * 60000; // 20분 전에 친 명령이 도는 중
  execFileSync('taskkill', ['/f', '/pid', String(c.pty.pid)]);
  // 명령이 도는 채로 셸이 죽으면 윈도우가 콘솔을 닫는 데 하나에 1~12초 걸린다. 여러 개면 차례로 닫혀 더 늦다
  await until(() => a.ended && b.ended && c.ended, 60000);
  check(`${shell}: 실패한 명령 뒤의 exit 도 직접 끝낸 것`, a.ended && a.ended[1] === 'exit', a.ended);
  check(`${shell}: 쉬는 중에 죽으면 저절로 끝난 것`, b.ended && b.ended[1] === 'crash' && /예기치 않게.*코드 1$/.test(b.ended[0]), b.ended);
  check(`${shell}: 명령 중에 죽어도, 쉰 시간 표시`, c.ended && c.ended[1] === 'crash' && /마지막 입력 20분 뒤/.test(c.ended[0]), c.ended);
}

async function ctrlD() {
  if (!shells().some((s) => s.id === 'bash')) return console.log('(건너뜀: Git Bash 없음)');
  const t = await open('bash');
  t.write('\x04'); await until(() => t.ended);
  check('bash: Ctrl+D 는 직접 끝낸 것', t.ended && t.ended[1] === 'exit', t.ended);
}

/** 앱을 끌 때: 셸이 끝났다는 알림을 받은 뒤에 끝낸다. 꺼지는 중에 오면 node-pty 가 앱을 죽인다 */
async function quitting() {
  let ended = 0; const list = [await open('cmd'), await open('cmd')];
  for (const t of list) { t.pty.onExit(() => ended++); t.close(); }
  const t0 = Date.now(); await settled(8000);
  check('앱을 끌 때 셸이 모두 끝나기를 기다림', ended === 2, { ended, ms: Date.now() - t0 });
  const t1 = Date.now(); await settled(); check('열린 셸이 없으면 기다리지 않음', Date.now() - t1 < 20, Date.now() - t1);
}

(async () => {
  try { curly(); await Promise.all([closing(), ending('powershell', 'dir C:\\없는폴더'), ending('cmd', 'dir C:\\없는폴더'), ctrlD()]); await quitting(); } catch (e) { failed++; console.log('중단: ' + e.stack); }
  console.log(failed ? '실패 ' + failed : '모두 통과');
  process.send({ failed });
})();
