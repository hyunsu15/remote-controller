'use strict';
/** GUI 점검: 말없이 잃거나 잘못 알리지 않는지 — 동기화에서 직접 고른 줄, 동기화·폴더 전송 알림의 개수, 전송 중 탭 닫기, 삭제 뒤 Ctrl+Z, 서로 다른 권한 바꾸기, 일괄 명령 탭을 닫았다 다시 열기 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('keep');
const root = T.mk('root'), pc = T.mk('local'), W = { ok: 0, bad: 0, clients: new Set(), size: null }, put = (d, n, v, day) => { const f = path.join(d, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, v); if (day) { const t = new Date(`2026-05-0${day}T00:00:00Z`); fs.utimesSync(f, t, t); } }, get = (d, n) => { try { return fs.readFileSync(path.join(d, n), 'utf8'); } catch (_) { return null; } };
for (const [n, a] of [['keep.conf', 3], ['b.txt', 3], ['c.txt', 3]]) { put(pc, n, 'pc-' + n, a); put(root, n, 'server-' + n, 1); }
put(root, 'only.log', 'x', 1);
startServer(2612, 'utf8', root, { watch: W });
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2612, username: 'test', encoding: 'utf8', localDir: pc, passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64'), bookmarks: [] }] }));
require('electron').dialog.showMessageBox = async () => ({ response: 0 });

T.run(async ({ win, js, until, quiet, sleep, btn, title, body, toasts, clear, shot, press, check }) => {
  win.setSize(1200, 800); await js(`api.call('xfer:policy', 'overwrite')`); await until(`document.querySelectorAll('.profile').length === 1`); const F = `App.active.dock.files`, R = `${F}.remote`;
  const open = async () => { await js(`App.goServer(Profiles.byId('a')); true`); await until(`App.active?.dock?.term?.state === 'open' && ${F}?.state === 'open' && ${F}.fsId && ${R}.view.length`); await quiet(); await js(`document.querySelector('.srv-tip button')?.click(); true`); };
  const sel = (names, p = R) => js(`(() => { const p = ${p}; p.sel = new Set(p.view.filter((e) => ${JSON.stringify(names)}.includes(e.name)).map((e) => e.path)); p.paintSel(); p.listEl.focus(); return p.sel.size; })()`), told = async () => String(await toasts());
  await open();

  // 동기화
  const rows = () => js(`Object.fromEntries([...document.querySelectorAll('.sync-list .sync-row')].map((r) => [r.querySelector('.sync-name').textContent, r.querySelector('select').value]))`), set = (n, v) => js(`(() => { const s = [...document.querySelectorAll('.sync-list .sync-row')].find((r) => r.textContent.includes('${n}')).querySelector('select'); s.value = '${v}'; s.dispatchEvent(new Event('change')); return true; })()`), dir = (d) => js(`document.querySelector('.sync .seg [data-v=${d}]').click(); true`);
  await js(`Sync.open(${F}); true`); await until(`document.querySelectorAll('.sync-list .sync-row').length === 4`); await dir('up'); await set('keep.conf', 'skip'); await js(`document.querySelector('.sync label.check input').click(); true`);
  let r = await rows(); check('삭제를 켜도 직접 건너뛴 줄은 그대로', r['keep.conf'] === 'skip' && r['b.txt'] === 'up' && r['only.log'] === 'del', r); check('몇 개를 지키는지 알림', /직접 고른 1개/.test(await js(`document.querySelector('.sync-note').textContent`))); await shot('01-sync');
  await js(`document.querySelector('.sync label.check input').click(); true`); await set('b.txt', 'down'); await dir('both'); await dir('up'); r = await rows(); check('방향을 바꾸면 건너뛴 것만 지킴', r['keep.conf'] === 'skip' && r['b.txt'] === 'up', r);
  put(root, 'b.txt', '그사이 다른 사람이 바꿈'); await clear(); await btn('동기화 시작 (2개)'); await until(`/완료/.test(document.querySelector('#toasts').textContent)`); await quiet(); let s = await told();
  check('실제로 한 수와 하지 않은 수를 알림', /⚠ 폴더 동기화 — 업로드 1개 완료 · 1개는 비교한 뒤 바뀌어 그대로 둠/.test(s), s); check('서버의 것은 그대로', get(root, 'b.txt') === '그사이 다른 사람이 바꿈' && get(root, 'keep.conf') === 'server-keep.conf' && get(root, 'c.txt') === 'pc-c.txt'); await shot('02-synced');

  // 폴더 안에서 건너뛴 것
  put(pc, 'dir/a.txt', '1'); put(pc, 'dir/b.txt', '2'); put(root, 'dir/a.txt', '있던 것'); await js(`api.call('xfer:policy', 'skip')`); await clear(); await js(`${F}.transfer('up', [{ path: ${JSON.stringify(path.join(pc, 'dir'))}, name: 'dir', isDir: true, size: 0, mtime: 0 }], '/'); true`); await until(`/완료/.test(document.querySelector('#toasts').textContent)`); s = await told();
  check('폴더 안에서 건너뛴 것도 알림', /dir 업로드 완료 · 파일 1개 건너뜀/.test(s), s);

  // 삭제 → Ctrl+Z
  await js(`${R}.refresh().then(() => true)`); await sel(['c.txt', 'dir']); await js(`${R}.remove(); true`); await until(`document.querySelector('.modal-back')`); await btn('삭제'); await until(`document.querySelector('.toast-btns')`); await quiet(); check('지움', get(root, 'c.txt') === null);
  await clear(); await js(`${R}.listEl.focus(); true`); await press('z', ['control']); await until(`document.querySelector('.modal-back')`); check('Ctrl+Z 는 무엇을 되살릴지 물음', await title() === '되돌리기' && /c\.txt/.test(await body()) && /dir/.test(await body()), await body()); await shot('03-undo');
  await btn('되살리기'); await until(`/되돌렸습니다/.test(document.querySelector('#toasts').textContent)`); check('되살아남', get(root, 'c.txt') === 'pc-c.txt' && get(root, 'dir/b.txt') === '2'); await clear();

  // 권한
  const perm = async (o) => { await js(`${R}.refresh().then(() => true)`); await js(`for (const e of ${R}.view) if (${JSON.stringify(o)}[e.name] != null) e.mode = ${JSON.stringify(o)}[e.name]; true`); await sel(Object.keys(o)); W.chmod = []; await js(`${R}.chmod(); true`); await until(`document.querySelector('.chmod-grid')`); }, oct = () => js(`document.querySelector('.modal input.mono').value`), some = () => js(`[...document.querySelectorAll('.chmod-grid input')].map((x) => (x.indeterminate ? '-' : +x.checked)).join('')`), flip = (i) => js(`document.querySelectorAll('.chmod-grid input')[${i}].click(); true`);
  await perm({ dir: 0o1777 }); check('특수 권한도 보임', await oct() === '1777', await oct()); await flip(7); await btn('적용'); await until(`!document.querySelector('.modal-back')`); await quiet(); check('바꿔도 특수 권한은 남음', W.chmod.join() === '/dir,1775', W.chmod); await clear();
  await perm({ dir: 0o1777, 'c.txt': 0o600 }); check('서로 다르면 다르다고 보임', await oct() === '' && await some() === '11-------' && /서로 다릅니다/.test(await body()), [await oct(), await some()]); await shot('04-chmod');
  await btn('적용'); await quiet(); check('그대로 적용하면 아무것도 바꾸지 않음', !W.chmod.length && /바뀐 것이 없습니다/.test(await told()), W.chmod); await clear();
  await perm({ dir: 0o1777, 'c.txt': 0o600 }); await js(`[...document.querySelectorAll('.chmod-grid input')][3].click(); true`); await btn('적용'); await quiet(); check('바꾼 칸만 적용', W.chmod.join() === '/c.txt,640', W.chmod); await clear();

  // 전송 중 탭 닫기
  fs.writeFileSync(path.join(pc, 'big.bin'), Buffer.alloc(300 * 1024 * 1024)); const up = () => js(`${F}.transfer('up', [{ path: ${JSON.stringify(path.join(pc, 'big.bin'))}, name: 'big.bin', isDir: false, size: 0, mtime: 0 }], '/'); true`);
  await js(`Settings.set('confirmCloseTerm', false); api.call('xfer:policy', 'overwrite')`); await up(); await until(`Transfers.activeJobs.length`); await js(`App.closeTab(App.active); true`); check('전송 중에 탭을 닫으면 확인을 꺼 두었어도 물음', await until(`/아직 끝나지 않은 전송 1개.*big\\.bin/s.test(document.querySelector('.modal-back')?.textContent)`, 5000), await body()); await shot('05-close');
  await btn('계속 전송'); await quiet(); check('계속하면 탭도 전송도 그대로', await js(`App.tabs.length`) === 1 && await until(`[...Transfers.jobs.values()].some((j) => j.name === 'big.bin' && (j.status === 'done' || j.status === 'running'))`)); await until(`!Transfers.activeJobs.length`, 60000);
  await js(`App.closeTab(App.active); true`); check('끝났으면 묻지 않음', await until(`!App.tabs.length`, 5000));

  // 일괄 명령
  await js(`App.openBatch(); true`); await quiet(); await js(`(() => { const t = App.active; t.hosts.allBtn.click(); t.cmd.value = 'uptime'; t.run(); return true; })()`); await until(`document.querySelector('.bcard')`); await clear(); await js(`App.closeTab(App.active); true`); await until(`!App.tabs.length`);
  await until(`/일괄 실행 완료/.test(document.querySelector('#toasts').textContent)`, 20000); await js(`[...document.querySelectorAll('#toasts button')].find((b) => b.textContent === '결과 보기').click(); true`); await quiet();
  check('닫은 뒤에 끝나도 결과를 볼 수 있음', await js(`document.querySelectorAll('.bcard').length`) === 1 && !/실행 중|대기/.test(await js(`document.querySelector('.bcard').textContent`)) && /개 서버에서 실행/.test(await js(`App.active.runBtn.textContent`)) && await js(`App.active.cmd.value`) === 'uptime', await js(`document.querySelector('.batch-view').textContent`)); await shot('06-batch');
});
