'use strict';
/**
 * GUI 점검: 서버 안에서 옮기기·복사 — 잘라내기/복사/붙여넣기, "다른 폴더로 보내기" 창, 되돌리기, 같은 이름, 끌어 놓기, PC 를 거치는 서버.
 *   npx electron test/gui-move.js <출력폴더>
 * 시험 서버(2471, 2472)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-move.js')) || path.join(os.tmpdir(), 'rm-gui-move');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), root2 = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const put = (d, n, s) => { fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); fs.writeFileSync(path.join(d, n), s); };
const get = (n, d = root) => { try { return fs.readFileSync(path.join(d, n), 'utf8'); } catch (_) { return null; } };
for (const d of [root, root2]) {
  for (const n of ['a.log', 'b.log', 'c.log', '설정.yml']) put(d, 'app/logs/' + n, n + '\n');
  put(d, 'app/logs/옛날/1.log', '1'); put(d, 'backup/2024/있던것.txt', 'x'); put(d, 'backup/b.log', '예전 b\n'); put(d, 'etc/hosts', 'h');
}
const PW = '테스트pw';
startServer(2471, 'utf8', root, {}); startServer(2472, 'utf8', root2, { noExec: true });
const P = (id, name, port) => ({ id, name, group: '', protocol: 'sftp', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a', remoteDir: '/app/logs', localDir: local, bookmarks: [{ path: '/etc', label: '설정 폴더' }], passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '운영', 2471), P('b', 'SFTP 전용', 2472)] }));
dialog.showMessageBox = async () => ({ response: 0 });

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(50); } return false; };
    const shot = async (n) => { await sleep(250); for (let i = 0; i < 4; i++) { try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); } } };
    const key = async (keyCode, modifiers = []) => { win.webContents.focus(); for (const type of ['rawKeyDown', ...(keyCode === 'Return' ? ['char'] : []), 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(120); };
    const F = `[...FilesTabs.values()].find(t => t.profile.id === window.__id)`, R = `${F}.remote`, top = `document.querySelector('.modal-back:last-child')`;
    const btn = (t) => js(`(() => { const b = [...${top}.querySelectorAll('.modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`);
    const opened = (t) => until(`${top}?.querySelector('.modal-title').textContent.includes('${t}')`);
    const gone = () => until(`!document.querySelector('.modal-back')`);
    const err = async () => { await until(`${top}?.querySelector('.field-err')`, 3000); return js(`${top}?.querySelector('.field-err')?.textContent || ''`); };
    const pick = (a) => js(`(() => { const p = ${R}; p.sel = new Set(p.view.filter(e => ${JSON.stringify(a)}.includes(e.name)).map(e => e.path)); p.anchor = [...p.sel][0]; p.paintSel(); p.listEl.focus(); return p.sel.size; })()`);
    const go = async (d) => { await js(`${R}.go('${d}')`); await js(`${R}.listEl.focus(); true`); };
    const bar = () => js(`${R}.clipBar.classList.contains('hidden') ? '' : ${R}.clipBar.textContent`);
    const toastHas = (t) => until(`[...document.querySelectorAll('.toast')].some(x => x.textContent.includes('${t}'))`, 5000);
    const toastBtn = (t) => js(`(() => { const b = [...document.querySelectorAll('.toast-btns button')].filter(b => b.textContent === '${t}').pop(); if (b) b.click(); return !!b; })()`);
    const typeIn = (v) => js(`(() => { const i = ${top}.querySelector('input'); i.value = '${v}'; i.setSelectionRange(99, 99); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const settled = () => until(`Transfers.jobs.size && !Transfers.activeJobs.length`);
    const idle = () => until(`!${R}.placing`);
    const clearToasts = () => js(`document.querySelectorAll('.toast').forEach(t => t.remove()); true`);
    const openTab = async (id) => { await js(`window.__id = '${id}'; App.openFiles(Profiles.byId('${id}')); true`); return until(`${F}?.state === 'open' && ${R}.cwd === '/app/logs' && ${R}.view.length`); };
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 2`);
      check('서버 열기', await openTab('a'));
      await js(`document.querySelector('.srv-tip button')?.click(); true`);

      // 잘라내기 → 다른 폴더 → 붙여넣기 → 되돌리기 (진짜 키)
      await pick(['a.log', '설정.yml']); await key('X', ['control']);
      check('잘라내면 안내 줄과 흐린 줄', /✂ 2개 잘라 둠/.test(await bar()) && await js(`${R}.listEl.querySelectorAll('.frow.cut').length`) === 2, await bar());
      check('원래 폴더에서는 옮기기 대신 폴더 고르기', await js(`${R}.clipBar.querySelector('button.accent').textContent`) === '폴더 고르기…');
      check('아직 서버에서는 그대로', get('app/logs/a.log') !== null); await shot('01-cut');
      await go('/backup/2024');
      check('다른 폴더에 가면 켜짐', await js(`!${R}.clipBar.querySelector('button.accent').disabled`) && await bar() === '✂ 2개 잘라 둠여기로 옮기기취소', await bar()); await shot('02-ready');
      await key('V', ['control']); await toastHas('2개 옮김'); await idle();
      check('붙여넣으면 옮겨짐', get('backup/2024/a.log') === 'a.log\n' && get('backup/2024/설정.yml') !== null && get('app/logs/a.log') === null);
      check('옮긴 것이 골라져 있고 안내 줄은 사라짐', await js(`${R}.sel.size`) === 2 && await bar() === '', [await js(`${R}.sel.size`), await bar()]); await shot('03-moved');
      check('되돌리기 단추', await toastBtn('↶ 되돌리기')); await toastHas('되돌렸습니다');
      check('제자리로 돌아감', get('app/logs/a.log') === 'a.log\n' && get('backup/2024/a.log') === null);
      await key('V', ['control']); check('잘라낸 것은 한 번만', await toastHas('붙여넣을 것이 없습니다')); await clearToasts();

      // Ctrl+Z
      await go('/app/logs'); await pick(['c.log']); await key('X', ['control']); await go('/etc'); await key('V', ['control']); await toastHas('c.log 옮김'); await idle();
      await clearToasts(); await key('Z', ['control']); check('Ctrl+Z 는 먼저 물음', await opened('되돌리기')); await btn('되돌리기'); await toastHas('되돌렸습니다'); check('Ctrl+Z 로 되돌림', get('app/logs/c.log') !== null && get('etc/c.log') === null); await clearToasts();
      await key('Z', ['control']); check('더 되돌릴 것이 없으면 알림', await toastHas('되돌릴 것이 없습니다')); await clearToasts();

      // 복사: 같은 폴더(사본), 다른 폴더, 여러 번
      await go('/app/logs'); await pick(['설정.yml']); await key('C', ['control']);
      check('복사 안내 줄', /📋 설정\.yml 복사해 둠/.test(await bar()), await bar());
      await key('V', ['control']); await settled(); check('같은 폴더에 붙여넣으면 사본', get('app/logs/설정 (1).yml') === '설정.yml\n' && !(await js(`!!document.querySelector('.modal-back')`))); await until(`${R}.view.some(e => e.name === '설정 (1).yml')`);
      check('사본이 목록에 보임', await js(`${R}.view.some(e => e.name === '설정 (1).yml')`));
      await go('/etc'); await key('V', ['control']); await until(`${R}.view.some(e => e.name === '설정.yml')`); check('다른 폴더에 또 붙여넣기', get('etc/설정.yml') !== null && get('app/logs/설정.yml') !== null);
      check('복사는 담긴 채로 남음', /복사해 둠/.test(await bar())); await js(`[...${R}.clipBar.querySelectorAll('button')].pop().click(); true`); check('취소로 비움', await bar() === ''); await clearToasts();

      // 보내기 창
      await go('/app/logs'); await pick(['a.log', 'b.log']); await js(`SendTo.open(${R}, ${R}.selected()); true`); await opened('보낼 폴더');
      await until(`${top}.querySelector('.sendto-list .qo-item')`); await shot('04-sendto');
      check('즐겨찾기와 최근 폴더', await js(`${top}.querySelector('.sendto-chips').textContent.includes('★ 설정 폴더') && ${top}.querySelector('.sendto-chips').textContent.includes('/backup/2024')`), await js(`${top}.querySelector('.sendto-chips')?.textContent`));
      await btn('여기로 옮기기'); check('지금 폴더로는 못 옮김', /지금 있는 폴더/.test(await err()), await err());
      await typeIn('/backup/없음'); await btn('여기로 옮기기'); await until(`${top}.querySelector('.field-err')?.textContent.includes('없는 폴더')`); check('없는 폴더는 창 안에서 알림', /없는 폴더입니다/.test(await err()), await err());
      await typeIn('/etc/hosts'); await btn('여기로 옮기기'); await until(`${top}.querySelector('.field-err')?.textContent.includes('파일입니다')`); check('파일을 고르면 알림', /파일입니다/.test(await err()), await err());
      await typeIn('/ba'); await until(`${top}.querySelectorAll('.sendto-list .qo-item').length === 1 && ${top}.querySelector('.sendto-list').textContent.includes('backup')`); check('치는 대로 걸러짐', await js(`${top}.querySelector('.pc-ghost-text').textContent`) === 'ckup/', await js(`${top}.querySelector('.pc-ghost-text').textContent`));
      await js(`${top}.querySelector('.sendto-list .qo-item').click(); true`); await until(`${top}.querySelector('.sendto-list').textContent.includes('2024')`);
      check('눌러서 들어가면 보낼 곳이 바뀜', /\/backup$/.test(await js(`${top}.querySelector('.sendto-goal').textContent`)), await js(`${top}.querySelector('.sendto-goal').textContent`)); await shot('05-sendto-in');
      // 같은 이름(b.log)이 있음 → 전체 취소
      await btn('여기로 옮기기'); await opened('같은 이름'); await shot('06-conflict'); await btn('작업 취소'); await gone(); await idle();
      check('같은 이름에서 취소하면 덮어쓰지 않음', get('backup/b.log') === '예전 b\n' && get('app/logs/b.log') === 'b.log\n' && get('backup/a.log') !== null, [get('backup/b.log'), get('app/logs/b.log'), get('backup/a.log')]);
      check('보던 폴더는 그대로', await js(`${R}.cwd`) === '/app/logs'); check('그 폴더 열기', await toastBtn('그 폴더 열기') && await until(`${R}.cwd === '/backup'`)); await clearToasts();
      // 덮어쓰면 되돌리기가 없다
      await go('/app/logs'); await js(`${R}.place(${R}.view.filter(e => e.name === 'b.log').map(dropItem), '/backup'); true`); await opened('같은 이름'); await btn('덮어쓰기'); await toastHas('b.log 옮김'); await idle();
      check('덮어쓴 뒤에는 되돌리기를 내놓지 않음', get('backup/b.log') === 'b.log\n' && await js(`!${R}.lastMove && ![...document.querySelectorAll('.toast-btns button')].some(b => b.textContent.includes('되돌리기'))`)); await clearToasts();
      // 창에서 폴더 복사
      await pick(['옛날']); await js(`SendTo.open(${R}, ${R}.selected()); true`); await opened('보낼 폴더'); await typeIn('/app/logs/옛날'); await btn('여기에 복사'); check('자기 자신 안으로는 못 보냄', /자기 자신/.test(await err()), await err());
      await typeIn('/etc'); await btn('여기에 복사'); await gone(); await until(`[...Transfers.jobs.values()].some(j => j.name === '옛날' && j.status === 'done')`); check('폴더 복사', get('etc/옛날/1.log') === '1' && get('app/logs/옛날/1.log') === '1'); check('복사가 끝나면 알림과 그 폴더 열기', await toastHas('옛날 복사 완료')); await shot('07-copied'); await clearToasts();

      // 도중에 취소하면 못 옮긴 것만 남는다
      put(root, 'etc/a.log', '다른 a'); await go('/backup'); await pick(['a.log', 'b.log']); await key('X', ['control']); await go('/etc'); await key('V', ['control']); await opened('같은 이름'); await btn('작업 취소') || await btn('전체 취소'); await gone(); await idle();
      check('취소하면 담긴 채로 남음', /잘라 둠/.test(await bar()), await bar()); await js(`Clip.clear(${R}); true`); await clearToasts();

      // 담아 둔 사이에 하나가 없어지면: 나머지는 옮기고, 못 옮긴 것은 담긴 채로
      await go('/app/logs'); await pick(['c.log', '설정.yml']); await key('X', ['control']); fs.rmSync(path.join(root, 'app/logs/c.log')); await go('/backup/2024'); await key('V', ['control']);
      check('일부만 옮겨지면 몇 개인지와 이유', await toastHas('1개를 옮기고 1개는 옮기지 못했습니다') && get('backup/2024/설정.yml') !== null && await toastHas('c.log')); await idle(); check('못 옮긴 것만 남음', /✂ c\.log 잘라 둠/.test(await bar()), await bar()); await js(`Clip.clear(${R}); true`); await clearToasts();

      // 끌어 놓기
      const verb = (k) => js(`(() => { FileDrag.src = ${R}; const v = ${R}.dropVerb({ dataTransfer: { types: [DND_TYPE] }, ${k}: true }); FileDrag.src = null; return v; })()`);
      check('그냥 끌면 이동, 복사 키를 누르면 복사', /이동/.test(await verb('x')) && /복사/.test(await verb(process.platform === 'darwin' ? 'altKey' : 'ctrlKey')));

      // 메뉴, 내 PC 쪽 안내
      await go('/etc'); await pick(['hosts']); await js(`${R}.menu({ clientX: 900, clientY: 200 }); true`); check('우클릭 메뉴', await js(`['잘라내기', '복사', '다른 폴더로 보내기'].every(t => document.querySelector('#ctxMenu').textContent.includes(t))`)); await shot('08-menu'); await js(`hideMenu(); true`);
      await js(`Clip.clear(${R}); ${F}.local.listEl.focus(); true`); await key('V', ['control']); check('내 PC 쪽에 담은 것이 없으면 방법을 알림', await toastHas('붙여넣을 것이 없습니다')); await clearToasts();

      // 명령을 쓸 수 없는 서버: 폴더는 먼저 알린다
      check('SFTP 전용 서버 열기', await openTab('b'));
      await pick(['옛날']); await key('C', ['control']); await go('/etc'); await key('V', ['control']); check('PC 를 거친다고 먼저 알림', await opened('이 PC 를 거쳐')); await shot('09-through-pc'); await btn('복사'); await until(`[...Transfers.jobs.values()].some(j => j.viaPc && j.status === 'done')`);
      check('PC 를 거쳐 복사됨', get('etc/옛날/1.log', root2) === '1');
      await clearToasts(); await js(`Clip.clear(${R}); true`);
      win.setSize(900, 640); await go('/app/logs'); await pick(['a.log', 'b.log']); await key('X', ['control']); await go('/etc'); check('좁은 창에서도 단추가 다 보임', await js(`(() => { const b = ${R}.clipBar, r = b.getBoundingClientRect(); return [...b.querySelectorAll('button')].every(x => x.getBoundingClientRect().right <= r.right + 1); })()`)); await shot('10-narrow');
      const errs = await js(`window.__errors`); check('화면 오류 없음', !errs.length, errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); await shot('error'); }
    console.log(log.join('\n') + `\n${log.filter((x) => x.startsWith('PASS')).length}개 통과, ${failed}개 실패`);
    app.exit(failed ? 1 : 0);
  });
});
require('../src/main/main.js');
