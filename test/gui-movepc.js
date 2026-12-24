'use strict';
/**
 * GUI 점검: a/b 의 c 를 a/d/q 로 — 서버, 서버 화면의 내 PC 쪽, 💻 내 PC 탭에서 각각
 *   끌다가 멈춰서 폴더 열기(진짜 마우스 끌기), 잘라내기/붙여넣기, 보내기 창의 옆 폴더, 되돌리기, 그만두면 원래 폴더로.
 *   npx electron test/gui-movepc.js <출력폴더>
 * 시험 서버(2473)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-movepc.js')) || path.join(os.tmpdir(), 'rm-gui-movepc');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), n)));
const ud = mk('rm-ud-'), root = mk('rm-root-'), pc = mk('rm-pc-'), pc2 = mk('rm-pc-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
for (const d of [root, pc, pc2]) {
  for (const x of ['a/b/속', 'a/d/q', 'a/d/다른', 'a/e']) fs.mkdirSync(path.join(d, x), { recursive: true });
  for (const x of ['c', 'c2', '가']) fs.writeFileSync(path.join(d, 'a/b', x), x);
  fs.writeFileSync(path.join(d, 'a/d/파일'), '1'); fs.writeFileSync(path.join(d, 'a/d/q/전부터'), '1'); // 하위 폴더 하나뿐인 폴더로 접히지 않게
}
const has = (d, p) => fs.existsSync(path.join(d, p));
startServer(2473, 'utf8', root, {});
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'sftp', host: '127.0.0.1', port: 2473, username: 'test', encoding: 'utf8', remoteDir: '/a/b', localDir: path.join(pc, 'a', 'b'), passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));
dialog.showMessageBox = async () => ({ response: 0 });

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (typeof c === 'function' ? c() : await js(`!!(${c})`)) return true; await sleep(40); } return false; };
    const shot = async (n) => { await sleep(200); for (let i = 0; i < 4; i++) { try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); } } };
    const key = async (keyCode, modifiers = []) => { win.webContents.focus(); for (const type of ['rawKeyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(120); };
    const top = `document.querySelector('.modal-back:last-child')`;
    const btn = (t) => js(`(() => { const b = [...${top}.querySelectorAll('.modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`);
    const opened = (t) => until(`${top}?.querySelector('.modal-title').textContent.includes('${t}')`);
    const toastHas = (t) => until(`[...document.querySelectorAll('.toast')].some(x => x.textContent.includes('${t}'))`, 5000);
    const toastBtn = (t) => js(`(() => { const b = [...document.querySelectorAll('.toast-btns button')].filter(b => b.textContent === '${t}').pop(); if (b) b.click(); return !!b; })()`);
    const clearToasts = () => js(`document.querySelectorAll('.toast').forEach(t => t.remove()); true`);
    const S = `[...FilesTabs.values()][0]`;
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 1`);
      await js(`localStorage.setItem('pcTipDone','1'); localStorage.setItem('srvTipDone','1'); localStorage.setItem('pcLast_pcA', ${J(path.join(pc2, 'a', 'b'))}); localStorage.setItem('pcLast_pcB', ${J(pc2)}); App.openFiles(Profiles.byId('a')); true`);
      check('서버 열기', await until(`${S}?.state === 'open' && ${S}.remote.view.length && ${S}.local.view.length`, 9000));

      const dbg = win.webContents.debugger; dbg.attach('1.3');
      const cmd = (m, p) => dbg.sendCommand(m, p);
      await cmd('Input.setInterceptDrags', { enabled: true });
      const mouse = (type, [x, y], buttons = 1) => cmd('Input.dispatchMouseEvent', { type, x, y, button: buttons ? 'left' : 'none', buttons, clickCount: 1 });
      const spot = (P, name) => js(`(() => { const row = [...${P}.listEl.querySelectorAll('.frow')].find(r => r.querySelector('.fname')?.textContent === ${J(name)}); const r = row.querySelector('.fname').getBoundingClientRect(); return [r.left + Math.min(4, r.width / 2), r.top + r.height / 2]; })()`);
      const crumb = (P, name) => js(`(() => { const r = [...${P}.crumbs.el.querySelectorAll('.crumb')].find(c => c.textContent === ${J(name)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      let data;
      const begin = async (P, name) => {
        const p = await spot(P, name);
        const got = new Promise((res, rej) => { const f = (_e, m, d) => { if (m === 'Input.dragIntercepted') { dbg.off('message', f); res(d.data); } }; dbg.on('message', f); setTimeout(() => rej(new Error('끌기가 시작되지 않음')), 4000); });
        await mouse('mousePressed', p); await mouse('mouseMoved', [p[0] + 8, p[1] + 4]); await mouse('mouseMoved', [p[0] + 20, p[1] + 8]);
        data = await got; await cmd('Input.dispatchDragEvent', { type: 'dragEnter', x: p[0], y: p[1], data });
      };
      const over = (p, modifiers = 0) => cmd('Input.dispatchDragEvent', { type: 'dragOver', x: p[0], y: p[1], data, modifiers });
      /** p 위에 멈춰서 cond 가 될 때까지 (진짜 끌기처럼 dragover 가 계속 온다) */
      const hold = async (p, cond, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { await over(p); if (await js(`!!(${cond})`)) return true; await sleep(60); } return false; };
      const drop = async (p, modifiers = 0) => { for (let i = 0; i < 3; i++) await over(p, modifiers); await cmd('Input.dispatchDragEvent', { type: 'drop', x: p[0], y: p[1], data, modifiers }); await mouse('mouseReleased', p, 0); };
      const cwd = (P) => js(`${P}.cwd`);
      const names = (P) => js(`${P}.view.map(e => e.name)`);

      for (const [label, P, dir, sep, base] of [['서버', `${S}.remote`, root, '/', ''], ['서버 화면의 내 PC', `${S}.local`, pc, path.sep, pc], ['내 PC 탭', `App.active.a`, pc2, path.sep, pc2]]) {
        const at = (...x) => base + sep + x.join(sep), inTab = label === '내 PC 탭', n = label.replace(/ /g, '');
        if (inTab) { await js(`document.querySelector('#btnLocalFiles').click(); true`); await until(`App.active.kind === 'local' && App.active.a.view.length`); }
        check(`${label}: 시작 폴더`, await cwd(P) === at('a', 'b'), await cwd(P));

        // 1. 한 번에 끌기: 경로 칸의 a 위에서 멈춤 → d 위에서 멈춤 → q 에 놓기
        await begin(P, 'c');
        await over(await crumb(P, 'a')); await sleep(300); check(`${label}: 스치기만 하면 열리지 않음`, await cwd(P) === at('a', 'b'));
        check(`${label}: 경로 조각 위에 멈추면 열림`, await hold(await crumb(P, 'a'), `${P}.cwd === ${J(at('a'))} && !${P}.springBusy`), await cwd(P));
        const d = await spot(P, 'd'); await over(d); await sleep(350); await over(d); await shot(n + '-1-hover');
        check(`${label}: 이어서 d 도 열림`, await hold(d, `${P}.cwd === ${J(at('a', 'd'))} && !${P}.springBusy`), await cwd(P));
        // 막 열린 뒤 커서를 움직이지 않으면 그 자리의 줄이 아니라 연 폴더에 놓는 것
        await over(d); await over(d); check(`${label}: 멈춘 채면 연 폴더에 놓기`, await js(`document.querySelector('.drag-hint').textContent.includes('현재 폴더 d')`), await js(`document.querySelector('.drag-hint').textContent`));
        const q = await spot(P, 'q'); for (const x of [12, 12, 12, 0, 0]) { await over([q[0] + x, q[1]]); await sleep(40); } // 브라우저는 가리키는 것이 바뀐 첫 번에는 dragover 를 보내지 않는다
        check(`${label}: 커서를 움직이면 q 안에`, await js(`document.querySelector('.drag-hint').textContent.includes('q 폴더 안에')`), await js(`document.querySelector('.drag-hint').textContent`)); if (inTab) await shot(n + '-2-drop');
        await drop(q, inTab ? 8 : 0);
        if (!inTab) { check(`${label}: 옮기기 전에 확인`, await opened('이동') && (await js(`${top}.textContent`)).includes(at('a', 'd', 'q')), await js(`${top}?.textContent`)); await btn('이동'); }
        check(`${label}: a/b 의 c 가 a/d/q 로`, await until(() => has(dir, 'a/d/q/c') && !has(dir, 'a/b/c')), fs.readdirSync(path.join(dir, 'a/b')));
        check(`${label}: 놓은 자리의 폴더에 머묾`, await until(`!FileDrag.sprung.size`) && await cwd(P) === at('a', 'd'), await cwd(P));
        check(`${label}: 되돌리기 알림`, await until(`[...document.querySelectorAll('.toast-btns button')].some(b => b.textContent === '↶ 되돌리기')`)); await shot(n + '-3-done');
        await toastBtn('↶ 되돌리기'); check(`${label}: 되돌림`, await until(() => has(dir, 'a/b/c') && !has(dir, 'a/d/q/c'))); await toastHas('되돌렸'); await clearToasts();
        await js(`${P}.back(); true`); check(`${label}: 뒤로 가면 끌기 전 폴더`, await until(`${P}.cwd === ${J(at('a', 'b'))}`), await cwd(P));

        // 2. 끌다가 그만두면 원래대로 (끌던 줄은 이미 화면에 없다)
        await begin(P, 'c'); await hold(await crumb(P, 'a'), `${P}.cwd === ${J(at('a'))} && !${P}.springBusy`);
        await cmd('Input.dispatchDragEvent', { type: 'dragCancel', x: 5, y: 5, data }); await mouse('mouseReleased', [5, 5], 0); await mouse('mouseMoved', [640, 300], 0);
        check(`${label}: 그만두면 원래 폴더와 고른 파일로`, await until(`${P}.cwd === ${J(at('a', 'b'))} && ${P}.selected().map(x => x.name).join() === 'c' && !FileDrag.src`), await cwd(P));

        // 3. 잘라내기 → 붙여넣기 (진짜 키)
        const pick = (a) => js(`(() => { const p = ${P}; p.sel = new Set(p.view.filter(e => ${J(a)}.includes(e.name)).map(e => e.path)); p.anchor = [...p.sel][0]; p.paintSel(); p.listEl.focus(); return p.sel.size; })()`);
        const go = async (x) => { await js(`${P}.go(${J(x)})`); await js(`${P}.listEl.focus(); true`); };
        await pick(['c', 'c2']); await key('X', ['control']);
        check(`${label}: 잘라내면 안내 줄과 흐린 줄`, /✂ 2개 잘라 둠/.test(await js(`${P}.clipBar.textContent`)) && await js(`${P}.listEl.querySelectorAll('.cut').length`) === 2, await js(`${P}.clipBar.textContent`)); await shot(n + '-4-cut');
        await go(at('a', 'd', 'q')); await key('V', ['control']);
        check(`${label}: 붙여넣으면 옮겨짐`, await until(() => has(dir, 'a/d/q/c') && has(dir, 'a/d/q/c2') && !has(dir, 'a/b/c'))); check(`${label}: 안내 줄이 사라짐`, await until(`${P}.clipBar.classList.contains('hidden')`));
        await until(`${P}.view.some(e => e.name === 'c2')`); await sleep(200); await clearToasts(); await key('Z', ['control']); check(`${label}: Ctrl+Z 는 묻고`, await opened('되돌리기')); await btn('되돌리기'); check(`${label}: 제자리로`, await until(() => has(dir, 'a/b/c') && has(dir, 'a/b/c2') && !has(dir, 'a/d/q/c'))); await toastHas('되돌렸'); await clearToasts();

        // 4. 보내기 창: 처음부터 옆 폴더 d 가 보인다 → d → q → 옮기기
        await go(at('a', 'b')); await pick(['가']); await js(`SendTo.open(${P}, ${P}.selected()); true`); await opened('보낼 폴더');
        const item = (x) => `[...${top}.querySelectorAll('.sendto-list .qo-item')].find(b => b.textContent.endsWith('${x}'))`;
        check(`${label}: 보내기 창에 옆 폴더`, await until(item('d')) && await js(`${top}.querySelector('.sendto-sec')?.textContent`) === '옆 폴더'); await shot(n + '-5-sendto');
        await js(`${item('d')}.click(); true`); await until(item('q')); await js(`${item('q')}.click(); true`); await until(`${top}.querySelector('.sendto-goal').textContent.endsWith(${J(at('a', 'd', 'q'))})`);
        await btn('여기로 옮기기'); check(`${label}: 보내기 창으로 옮겨짐`, await until(() => has(dir, 'a/d/q/가') && !has(dir, 'a/b/가')), [await js(`${top}?.querySelector('.field-err')?.textContent`)]);
        check(`${label}: 보던 폴더는 그대로`, await cwd(P) === at('a', 'b')); check(`${label}: 그 폴더 열기`, await until(`[...document.querySelectorAll('.toast-btns button')].some(b => b.textContent === '그 폴더 열기')`) && await toastBtn('그 폴더 열기') && await until(`${P}.cwd === ${J(at('a', 'd', 'q'))}`)); await clearToasts();
        await go(at('a', 'b')); await until(`!${P}.view.some(e => e.name === '가')`);

        // 5. 복사: 같은 폴더면 사본, Ctrl 끌기(서버 화면) / 그냥 끌기(내 PC 탭)
        await pick(['c']); await key('C', ['control']); await key('V', ['control']); check(`${label}: 같은 폴더에 붙여넣으면 사본`, await until(() => fs.readdirSync(path.join(dir, 'a/b')).length === 4), fs.readdirSync(path.join(dir, 'a/b')));
        check(`${label}: 사본은 최근 폴더에 넣지 않음`, !(await js(`SendTo.recent(${P})`)).includes(at('a', 'b')), await js(`SendTo.recent(${P})`)); await until(`${P}.view.length === 4`); await sleep(150); await js(`Clip.clear(${P}); true`); await clearToasts();
        await begin(P, 'c'); await drop(await spot(P, '속'), inTab ? 0 : 2); check(`${label}: 끌어서 복사`, await until(() => has(dir, 'a/b/속/c')) && has(dir, 'a/b/c'), [await js(`${top}?.textContent || ''`)]); await sleep(300); await clearToasts();
      }

      // 드라이브 목록과 위로 가기
      if (process.platform === 'win32') check('상위 폴더 계산', J(await js(`['C:\\\\a\\\\b', 'C:\\\\a', 'C:\\\\', '\\\\\\\\s\\\\h\\\\x', '\\\\\\\\s\\\\h', '\\\\\\\\s', '::drives'].map(d => App.active.a.parentOf(d))`)) === J(['C:\\a', 'C:\\', '::drives', '\\\\s\\h', '\\\\s', '::drives', null]), await js(`App.active.a.parentOf('C:\\\\a')`));
      // 한쪽에서 새로 담으면 예전에 담은 것은 비운다 (엉뚱한 것이 붙지 않게)
      await js(`(() => { const s = ${S}, take = (p) => { p.sel = new Set([p.view.find(e => !e.isDir).path]); Clip.take(p, false); }; take(s.local); take(s.remote); return true; })()`);
      check('서버에서 담으면 내 PC 에 담은 것은 비움', await js(`!Clip.pc && !!${S}.clip`)); await js(`Clip.paste(${S}.local); true`); check('서버 것을 내 PC 에 붙여넣으면 다운로드 안내', await toastHas('다운로드'));
      check('목록 이름은 그대로', (await names(`${S}.remote`)).includes('c'));
      const errs = await js(`window.__errors`); check('화면 오류 없음', !errs.length, errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); await shot('error'); }
    console.log(log.join('\n') + `\n${log.filter((x) => x.startsWith('PASS')).length}개 통과, ${failed}개 실패`);
    app.exit(failed ? 1 : 0);
  });
});
require('../src/main/main.js');
