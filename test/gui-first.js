'use strict';
/**
 * GUI 점검: 처음 쓰는 사람 기준 화면 2 — 여러 줄 붙여넣기 확인, 호스트 키 알림, 도구 탭의 점, 고른 서버의 [연결],
 *          한 줄 전송 표시, 좁은 창, 첫 안내, 도움말 찾기.
 *   npx electron test/gui-first.js <출력폴더>
 * 시험 서버(2291~2293)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 * 클립보드를 잠깐 쓰고 원래 내용(글자)으로 되돌린다.
 */
const { app, dialog, clipboard } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-first.js')) || path.join(os.tmpdir(), 'rm-gui-first');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
for (let i = 1; i <= 12; i++) { fs.writeFileSync(path.join(root, `서버${i}.txt`), 's\n'); fs.writeFileSync(path.join(local, `내것${i}.txt`), 'l\n'); }

const PW = '테스트pw';
for (const p of [2291, 2292, 2293]) startServer(p, 'utf8', root, {});
const P = (id, name, port) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '가 서버', 2291), P('b', 'test@127.0.0.1', 2292), P('c', '이름이 아주 길어서 한 줄에 다 들어가지 않는 서버', 2293)] }));
dialog.showMessageBox = async () => ({ response: 0 });

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(60); } return false; };
    const shot = async (n) => { await sleep(200); for (let i = 0; i < 4; i++) { try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); } } };
    const key = async (keyCode, modifiers) => { win.webContents.focus(); for (const type of ['rawKeyDown', ...(keyCode === 'Return' ? ['char'] : []), 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(250); };
    const clickAt = async (sel, n = 1) => { const [x, y] = await js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x + Math.min(50, r.width / 2), r.y + r.height / 2]; })()`); for (let i = 1; i <= n; i++) for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: i }); await sleep(200); };
    const btn = (t) => js(`(() => { const b = [...document.querySelectorAll('.modal-back:last-child .modal-btns button')].find(b => b.textContent === '${t}'); if (b) b.click(); return !!b; })()`);
    const modal = () => js(`document.querySelector('.modal-back:last-child .modal-title')?.textContent || ''`);
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.term.ready && App.active.dock.files?.state==='open' && App.active.dock.files.remote.view.length && App.active.dock.files.local.view.length`;
    const goShown = () => js(`[...document.querySelectorAll('#profileList .profile[data-id]')].filter(r => getComputedStyle(r.querySelector('.pactions')).display !== 'none').map(r => r.dataset.id).join()`);
    const clip = clipboard.readText ? await clipboard.readText() : '';
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 3`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 800, y: 600 }); await sleep(100);

      // 고른 서버
      const ids = await js(`[...document.querySelectorAll('#profileList .profile')].map(r => r.dataset.id)`);
      check('처음에는 맨 위 서버에 [연결]이 보임', await goShown() === ids[0], [await goShown(), ids]);
      await clickAt('.profile[data-id="c"]'); await js(`document.querySelector('#profileSearch').focus(); true`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 800, y: 600 }); await sleep(150);
      check('한 번 누르면 연결하지 않고 고르기만 함', !(await js(`App.tabs.length`)) && await goShown() === 'c', await goShown());
      check('긴 이름과 버튼이 겹치지 않음', await js(`(() => { const r = document.querySelector('.profile[data-id="c"]'); return r.querySelector('.pinfo').getBoundingClientRect().right <= r.querySelector('.pactions').getBoundingClientRect().left && r.scrollWidth <= r.clientWidth; })()`));
      await js(`Profiles.render(); true`); check('다시 그려도 고른 서버 유지', await goShown() === 'c', await goShown());
      check('이름이 주소와 같으면 아랫줄은 포트만', await js(`document.querySelector('.profile[data-id="b"] .psub').textContent`) === '포트 2292' && await js(`document.querySelector('.profile[data-id="a"] .psub').textContent`) === 'test@127.0.0.1:2291');
      await shot('01-selected');

      // 첫 안내 + 호스트 키 알림
      await clickAt('.profile[data-id="a"]'); await clickAt('.profile[data-id="a"] .go'); await until(both);
      check('[연결] 버튼으로 접속', await js(`App.active.profile.id`) === 'a');
      check('처음 접속하면 호스트 키를 기억했다고 알림', await until(`/호스트 키를 기억했습니다: 127\\.0\\.0\\.1:2291\\nSHA256:/.test(document.querySelector('#toasts').textContent)`, 3000), await js(`document.querySelector('#toasts').textContent`));
      check('서버 화면 첫 안내', await js(`document.querySelectorAll('.srv-tip').length`) === 1 && await js(`document.querySelector('.srv-tip').offsetHeight > 0`));
      await shot('02-tip');
      const rowsNow = () => js(`(() => { const l = App.active.dock.files.remote.listEl; return Math.floor(l.clientHeight / l.querySelector('.frow').offsetHeight); })()`);
      await js(`Transfers.collapse(false); true`); await sleep(300);
      check('안내와 전송 목록이 함께 떠도 파일 4줄 이상', await rowsNow() >= 4, await rowsNow()); await js(`Transfers.collapse(true); true`);
      await js(`document.querySelector('.srv-tip button').click(); true`);
      await js(`(async () => { await App.closeTab(App.active, { noConfirm: true }); document.querySelector('#toasts').innerHTML = ''; App.goServer(Profiles.byId('a')); return true; })()`); await until(both); await sleep(900);
      check('닫은 안내는 다시 나오지 않음', !(await js(`document.querySelectorAll('.srv-tip').length`)));
      check('두 번째 접속부터는 키 알림 없음', !/호스트 키/.test(await js(`document.querySelector('#toasts').textContent`)));
      check('⋯ 는 서버 목록·파일·터미널 3개', await js(`[...document.querySelectorAll('#app button')].filter(b => b.offsetParent && b.textContent.includes('⋯')).length`) === 3);

      // 터미널을 이 폴더로
      await js(`App.active.dock.cdBtn.dispatchEvent(new MouseEvent('mouseenter')); true`);
      check('터미널을 이 폴더로: 어디로 가는지 보임', /cd \//.test(await js(`App.active.dock.cdBtn.title`)), await js(`App.active.dock.cdBtn.title`));

      // 여러 줄 붙여넣기
      await js(`window.__t = App.active.dock.term; window.__sent = []; __t.term.onData(d => __sent.push(d)); __t.term.focus(); true`);
      const sent = () => js(`__sent.splice(0).join('').replace(/\\x1b\\[20[01]~/g, '')`);
      const paste = async (s) => { await clipboard.writeText(s); await js(`__t.term.focus(); true`); await key('V', ['control', 'shift']); };
      await paste('ls\n'); check('한 줄은 묻지 않음', !(await modal()) && /^ls/.test(await sent()));
      await paste('echo 1\necho 2\nrm -rf x\n'); await until(`document.querySelector('.modal-back')`, 2000);
      check('여러 줄은 줄 수와 내용을 보여 줌', await modal() === '3줄을 붙여넣을까요?' && await js(`document.querySelector('.paste-view').textContent`) === 'echo 1\necho 2\nrm -rf x', await modal());
      await shot('03-paste');
      await key('Return'); check('Enter 는 취소', !(await modal()) && await sent() === '');
      await paste('echo 1\necho 2'); await until(`document.querySelector('.modal-back')`, 2000); await btn('붙여넣기'); await sleep(150);
      let got = await sent(); check('붙여넣기를 누르면 그대로 들어감', got === 'echo 1\recho 2', got);
      check('닫으면 터미널로 돌아감', await js(`!!document.activeElement.closest('.term-box')`));
      await js(`new Promise(r => __t.term.write('\\x1b[?1049h', () => r(true)))`);
      await paste('a\nb'); got = await sent(); check('vi 같은 화면에서는 묻지 않음', !(await modal()) && got === 'a\rb', got);
      await js(`new Promise(r => __t.term.write('\\x1b[?1049l', () => r(true)))`);
      await paste('a\nb'); await until(`document.querySelector('.modal-back')`, 2000); await js(`document.querySelector('.modal input[type=checkbox]').click(); true`); await btn('붙여넣기'); await sleep(150); await sent();
      await paste('c\nd'); got = await sent(); check('다음부터 묻지 않음', !(await modal()) && got === 'c\rd' && !(await js(`Settings.get('confirmPaste')`)), got);
      await js(`Settings.open(); true`); await until(`document.querySelector('.settings-grid')`);
      check('설정에서 다시 켤 수 있음', await js(`(() => { const l = [...document.querySelectorAll('.settings-grid label.check')].find(x => /여러 줄/.test(x.textContent)); const was = l.querySelector('input').checked; l.querySelector('input').click(); return !was; })()`));
      await btn('저장'); check('켠 것이 저장됨', await until(`Settings.get('confirmPaste') === true`, 2000));

      // 한 줄 전송 표시
      const listTop = () => js(`(() => { const r = App.active.dock.files.remote.listEl.getBoundingClientRect(); return r.top + '/' + r.height; })()`);
      const h0 = await listTop();
      await js(`window.__j = { id: 'z', name: '큰파일.zip', src: 'x', destDir: 'y', label: '', direction: 'up', status: 'running', doneBytes: 45, totalBytes: 100, files: 1, filesDone: 0 }; Transfers.update(__j); true`);
      const one = await js(`document.querySelector('#xferSummary').textContent`);
      check('전송 중: 이름과 진행률이 한 줄에', /큰파일\.zip/.test(one) && /45%/.test(one), one);
      check('전송해도 파일 목록이 움직이지 않음', await listTop() === h0, [h0, await listTop()]);
      check('한 개면 그 줄에서 취소할 수 있음', await js(`!!document.querySelector('#btnXferCancel').offsetParent`)); await shot('04-xfer-line');
      await js(`Transfers.update({ ...__j, id: 'z2' }); true`);
      check('여러 개면 몇 개 더 있는지', /외 1개/.test(await js(`document.querySelector('#xferSummary').textContent`)) && !(await js(`!!document.querySelector('#btnXferCancel').offsetParent`)));
      await js(`for (const id of ['z', 'z2']) { Transfers.jobs.delete(id); Transfers.rows.get(id).remove(); Transfers.rows.delete(id); } Transfers.summary(); true`);

      // 좁은 창
      win.setSize(900, 600); await sleep(500);
      await js(`(() => { for (const s of ['local', 'remote']) { const p = App.active.dock.files[s]; p.sel.clear(); p.sel.add(p.view[0].path); p.paintSel(); } return true; })()`);
      const small = await js(`['local', 'remote'].map(s => { const p = App.active.dock.files[s], b = [...p.tools.querySelectorAll('button')].map(x => x.getBoundingClientRect()); return { oneLine: Math.max(...b.map(r => r.top)) - Math.min(...b.map(r => r.top)) < 2, fits: p.tools.scrollWidth <= p.tools.clientWidth, rows: Math.floor(p.listEl.clientHeight / p.listEl.querySelector('.frow').offsetHeight), hs: p.listEl.scrollWidth <= p.listEl.clientWidth }; })`);
      check('최소 창: 버튼이 한 줄, 가로 스크롤 없음, 파일 6줄 이상', small.every((x) => x.oneLine && x.fits && x.hs && x.rows >= 6), small);
      check('최소 창: 터미널도 5줄 이상', await js(`App.active.dock.term.term.rows`) >= 5, await js(`App.active.dock.term.term.rows`)); await shot('05-small');
      win.setSize(1280, 800); await sleep(300);

      // 도구 탭의 점
      await js(`App.openScripts(); true`); await sleep(300); await js(`document.querySelector('#btnBatch').click(); true`); await sleep(300);
      check('스크립트·일괄 명령 탭에는 연결 점이 없음', await js(`App.tabs.map(t => t.kind + ':' + !!t.dotEl.offsetParent).join()`) === 'term:true,scripts:false,batch:false', await js(`App.tabs.map(t => t.kind + ':' + !!t.dotEl.offsetParent).join()`));

      // 도움말 찾기
      await js(`Help.open(); true`); await until(`document.querySelector('.help-find')`); await sleep(100);
      const helpFind = (v) => js(`(() => { const i = document.querySelector('.help-find'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input')); return [...document.querySelectorAll('.help-body li, .help-body .keys-row')].filter(x => x.offsetParent).map(x => x.textContent); })()`);
      const all = (await helpFind('')).length; let hit = await helpFind('이어받기');
      check('도움말 찾기: 맞는 줄만', hit.length > 0 && hit.length < all && hit.every((x) => /이어받기/.test(x)), [all, hit.length]); await shot('06-help');
      hit = await helpFind('한 줄 위로'); const none = await js(`document.querySelector('.help-body .empty').textContent`);
      check('다른 탭에 있으면 알려 줌', !hit.length && /단축키에서 \d+개 보기/.test(none), [hit, none]);
      await js(`document.querySelector('.help-body .empty button')?.click(); true`);
      check('눌러서 그 탭으로', (await js(`[...document.querySelectorAll('.help-body .keys-row')].filter(x => x.offsetParent).length`)) > 0);
      check('찾은 것이 없으면 안내', !(await helpFind('없는말없는말')).length && await js(`!!document.querySelector('.help-body .empty').offsetParent`));
      await key('Escape'); check('Esc 로 도움말 닫기', !(await modal()));

      const errs = await js(`JSON.stringify(__errors)`);
      check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await shot('99-error'); } catch (_) {} }
    try { if (clip) await clipboard.writeText(clip); else clipboard.clear(); } catch (_) {}
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    console.log(log.join('\n'));
    for (const d of [root, local]) fs.rmSync(d, { recursive: true, force: true });
    win.destroy();
    app.exit(failed ? 1 : 0);
  });
});

require('../src/main/main.js');
