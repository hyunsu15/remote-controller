'use strict';
/**
 * GUI 점검: 처음 쓰는 사람 — 서버 추가 창의 말, 키 파일로 로그인, 연결 실패 안내, 첫 안내(파일 → 터미널), 숨김 파일, .ssh 경고, 창 밖으로 끌기.
 * 서버 목록이 빈 채로 켠다.   npx electron test/gui-welcome.js <출력폴더>
 */
const { dialog } = require('electron');
const fs = require('fs'), path = require('path');
const { utils } = require('ssh2');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('welcome');
const { mk } = T;

const root = mk('root'), keys = mk('keys');
fs.mkdirSync(path.join(root, '.ssh')); fs.writeFileSync(path.join(root, '.ssh', 'authorized_keys'), 'k'); fs.writeFileSync(path.join(root, '.bashrc'), 'x'); fs.writeFileSync(path.join(root, 'a.txt'), 'a'); fs.mkdirSync(path.join(root, 'www'));
/** ssh2 는 256번에 한 번꼴로 읽을 수 없는 키를 만든다 → 읽힐 때까지 */
const newKey = (o) => { for (;;) { const k = utils.generateKeyPairSync('ed25519', o); if (!(utils.parseKey(k.public) instanceof Error)) return k; } };
const key = newKey({ passphrase: 'abc', cipher: 'aes256-cbc' }), PEM = path.join(keys, 'my.pem'), PPK = path.join(keys, 'my.ppk');
fs.writeFileSync(PEM, key.private); fs.writeFileSync(PPK, 'PuTTY-User-Key-File-3: ssh-ed25519\r\nEncryption: none\r\n');
const W = { ok: 0, bad: 0, clients: new Set() };
startServer(2691, 'utf8', root, { key: key.public, watch: W });
let pick = PPK;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pick] });

T.run(async ({ win, js, until, check, quiet, btn, title, toasts, clear, shot }) => {
  const top = `document.querySelector('.modal-back:last-child')`, J = JSON.stringify, F = 'App.active.dock.files';
  const text = () => js(`${top}?.innerText || ''`);
  const row = (n) => `[...${top}.querySelectorAll('.form-row')].find((r) => r.querySelector('.form-label')?.textContent === ${J(n)})`;
  const set = (n, v) => js(`(() => { const i = ${row(n)}.querySelector('input, select'); i.value = ${J(v)}; for (const t of ['input', 'change']) i.dispatchEvent(new Event(t, { bubbles: true })); return true; })()`);
  const way = (t) => js(`[...${row('로그인 방법')}.querySelectorAll('label')].find((x) => x.textContent.startsWith(${J(t)})).querySelector('input').click(); true`);
  const shows = (n) => js(`!!${row(n)}?.offsetParent`), note = () => js(`${top}.querySelector('.key-note').textContent`);
  const pressB = (t, box = 'document') => js(`(() => { const b = [...${box}.querySelectorAll('button')].filter((b) => b.offsetParent && b.textContent.includes(${J(t)})).pop(); b?.click(); return !!b; })()`);
  win.setSize(1280, 800);
  await until(`document.querySelector('#btnWelcomeAdd') && State.info`);

  // 서버 추가 창
  await js(`document.querySelector('#btnWelcomeAdd').click(); true`); await until(top);
  let t = await text(); check('무엇을 넣는지 맨 위에', /서버를 준 곳.*주소 · 사용자 · 비밀번호\(또는 키 파일\)/.test(t) && /보통 그대로 둡니다/.test(t), t.slice(0, 200));
  check('연결 방식을 쉬운 말로', /잘 모르면 이것/.test(await js(`${row('연결 방식')}.querySelector('option').textContent`)));
  check('처음에는 비밀번호만', await shows('비밀번호') && !(await shows('키 파일')) && !(await shows('키 암호')));
  await set('서버 주소', '127.0.0.1'); await set('사용자', 'test'); await js(`(() => { const i = ${top}.querySelector('input.port'); i.value = '2690'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await way('키 파일'); check('키를 고르면 그 자리에 키 칸', await shows('키 파일') && await shows('키 암호') && !(await shows('비밀번호')));
  await btn('저장'); check('키를 고르지 않으면 저장하지 않음', /키 파일을 고르세요/.test(await text()));
  await pressB('파일 고르기', top); check('PuTTY 키면 바로 바꾸는 법을 알림', await until(`/Export OpenSSH key/.test(${top}.querySelector('.key-note').textContent)`), await note());
  pick = PEM; await pressB('파일 고르기', top); check('암호가 걸린 키면 암호를 달라고 함', await until(`/암호가 걸린 키/.test(${top}.querySelector('.key-note').textContent)`), await note()); await shot('01-key');
  await set('키 암호', 'abc'); check('맞으면 쓸 수 있다고 알림', await until(`/쓸 수 있는 키/.test(${top}.querySelector('.key-note').textContent)`), await note());
  await btn('저장하고 연결');

  // 포트가 틀림 → 어디가 안 됐는지, 고치기가 먼저
  check('어느 포트가 안 됐는지와 확인할 순서', await until(`/2690번 포트에 연결하지 못했습니다/.test(document.querySelector('.conn-fail')?.textContent)`) && /1\. .*22번이고, 지금은 2690번[^]*2\. .*VPN/.test(await js(`(() => { const b = App.active.dock.term.term.buffer.active; let s = ''; for (let i = 0; i < b.length; i++) s += b.getLine(i).translateToString(true) + (b.getLine(i + 1)?.isWrapped ? '' : '\\n'); return s; })()`)));
  check('처음 연결하는 서버면 고치기를 권함', /서버 정보 고치기/.test(await js(`document.querySelector('.conn-fail .primary').textContent`))); await shot('02-fail');
  await pressB('오류 내용 복사'); await quiet(); const rep = require('electron').clipboard.readText(); check('담당자에게 보낼 내용에 사용자 이름은 없음', /^서버: 127\.0\.0\.1:2690[^]*오류: .*ECONNREFUSED/.test(rep) && !/test/.test(rep), rep);
  await js(`document.querySelector('.conn-fail .primary').click(); true`); await until(top); await js(`(() => { const i = ${top}.querySelector('input.port'); i.value = '2691'; return true; })()`); check('키로 저장된 서버는 키가 골라져 있음', await shows('키 파일') && !(await js(`${top}.querySelector('details.adv').open`))); await btn('저장');
  check('키 파일로 접속됨', await until(`${F}?.state === 'open' && App.active.dock.term.state === 'open' && ${F}.remote.view.length`) && W.bad === 0, W); await quiet();

  // 첫 안내는 하나씩
  const tips = () => js(`[...document.querySelectorAll('.srv-tip, .term-tip')].filter((x) => x.offsetParent).map((x) => x.textContent).join('|')`);
  t = await tips(); check('파일 안내가 먼저, 하나만', /반대쪽으로 끌어다 놓으면/.test(t) && !/명령을 입력/.test(t), t); await shot('03-tip');
  await js(`document.querySelector('.srv-tip .primary').click(); true`); await quiet(); t = await tips(); check('닫으면 터미널 안내', /^💡 여기는 서버에 명령을 입력하는 곳/.test(t), t); await shot('04-term-tip');
  await pressB('터미널 숨기기'); await quiet(); check('터미널 숨기기', !(await js(`App.active.dock.term.box.offsetParent`)) && await tips() === '' && await js(`localStorage.getItem('termTipDone')`) === '1');
  await js(`App.active.dock.setVisible('term', true); true`); await quiet(); check('다시 켜도 안내는 나오지 않음', await tips() === '');
  await js(`App.active.dock.term.commandItems().sub.find((x) => x.key === 'df -h').action(); true`); check('자주 쓰는 명령은 넣기만 함', await until(`App.active.dock.term.outputText(5).endsWith('df -h')`), await js(`App.active.dock.term.outputText(5)`));

  // 숨김 파일과 .ssh
  const st = () => js(`${F}.remote.status.textContent`);
  check('처음 쓰는 사람: 서버 숨김 파일은 감추고 개수를 알림', /^2개 항목 · 숨김 파일 2개 보기$/.test(await st()), await st());
  await js(`${F}.remote.status.querySelector('button').click(); true`); await quiet(); check('[보기]로 바로 보임', await st() === '4개 항목', await st());
  const sel = (n) => js(`(() => { const p = ${F}.remote; p.sel = new Set(p.view.filter((x) => x.name === ${J(n)}).map((x) => x.path)); p.anchor = [...p.sel][0]; p.paintSel(); return true; })()`);
  await sel('.ssh'); await js(`${F}.remote.remove(); true`); await until(top); check('.ssh 를 지울 때 경고', /로그인하는 데 쓰는 폴더[^]*다시 접속하지 못할 수/.test(await text()), await text()); await btn('취소');
  await js(`${F}.remote.rename(); true`); await until(top); check('이름을 바꿀 때도', /다시 접속하지 못할 수/.test(await text())); await btn('취소');
  await js(`${F}.remote.place(${F}.remote.selected().map(dropItem), '/www'); true`); await until(top); check('옮길 때도 (붙여넣기처럼 묻지 않던 것도)', /다시 접속하지 못할 수/.test(await text()), await title()); await btn('취소');
  await sel('a.txt'); await js(`${F}.remote.remove(); true`); await until(top); check('다른 파일에는 경고가 없음', !/로그인하는 데/.test(await text())); await btn('취소');

  // 창 밖으로 끌기
  const drop = (x, eff) => js(`${F}.remote.droppedOutside({ screenX: ${x}, screenY: window.screenY + 50, dataTransfer: { dropEffect: '${eff}' } }); true`);
  await clear(); await drop('window.screenX + 50', 'none'); await drop('window.screenX - 200', 'copy'); check('창 안이거나 놓였으면 조용함', !(await toasts())); await drop('window.screenX - 200', 'none'); check('창 밖이면 받는 방법', /내 PC 칸에 놓거나.*다운로드/.test(await toasts()), await toasts());

  // 비밀번호로 바꾸면 키와 키 암호는 남지 않음
  await js(`Profiles.edit(State.profiles[0]); true`); await until(top); await way('비밀번호'); await set('비밀번호', '틀림'); await btn('저장'); check('비밀번호로 바꾸면 키와 키 암호를 지움', await until(`!State.profiles[0].keyPath && !State.profiles[0].has_passphrase && State.profiles[0].has_password`), await js(`JSON.stringify(State.profiles[0])`));

  // 로그인 실패 창에서 키 파일로
  await js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); App.goServer(State.profiles[0]); return true; })()`);
  await until(`/로그인하지 못했습니다/.test(${top}?.textContent)`); await pressB('키 파일로 로그인', top); await pressB('파일 고르기', top); await until(`/암호가 걸린/.test(${top}.querySelector('.key-note').textContent)`); await shot('05-retry-key');
  await js(`(() => { const i = [...${top}.querySelectorAll('input[type=password]')].pop(); i.value = 'abc'; return true; })()`); await btn('다시 연결');
  check('실패 창에서 키 파일로 로그인', await until(`${F}?.state === 'open'`)); await quiet(); check('접속되면 키를 기억함', await until(`State.profiles[0].keyPath === ${J(PEM)} && State.profiles[0].has_passphrase`));
});
