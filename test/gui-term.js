'use strict';
/**
 * GUI 점검: 터미널 단축키 방식(리눅스식/윈도우식) 선택(실제 키 입력으로)과 "N일 후 만료" 표시.
 *   npx electron test/gui-term.js <출력폴더>
 * 시험 서버(2261~2262)와 폴더를 스스로 만들어 쓰므로 다른 점검과 동시에 돌려도 된다. 실패가 있으면 종료 코드 1.
 * 클립보드를 잠깐 쓰고 원래 내용으로 되돌린다.
 */
const { app, dialog, clipboard, ClipboardItem } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./sftp-server');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-term.js')) || path.join(os.tmpdir(), 'rm-gui-term');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // 다른 창에 가려져도 화면을 그대로 그림

const PW = '테스트pw';
startServer(2261, 'utf8', root, {});
startServer(2262, 'utf8', root, { warn: 5 });
const P = (id, name, port) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: '#57c27a', passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('main', '운영', 2261), P('warn', '만료 예고', 2262)] }));
dialog.showMessageBox = async () => ({ response: 0 });

let clipKeep = null;
const keepClip = async () => {
  clipKeep = [];
  for (const it of await clipboard.read()) {
    const data = {};
    for (const t of it.types) { try { data[t] = await it.getType(t); } catch (_) {} }
    if (Object.keys(data).length) clipKeep.push(new ClipboardItem(data));
  }
};
const restoreClip = async () => { if (!clipKeep) return; const k = clipKeep; clipKeep = null; if (k.length) await clipboard.write(k); else clipboard.clear(); };

const log = [];
let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c);
    const until = async (c, ms = 9000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(`!!(${c})`)) return true; await sleep(80); } return false; };
    const shot = async (n) => {
      await sleep(200);
      for (let i = 0; i < 4; i++) {
        try { return fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) { await sleep(300); }
      }
      log.push('(화면을 찍지 못함: ' + n + ')');
    };
    const closeAll = () => js(`(async () => { for (const t of [...App.tabs]) await App.closeTab(t, { noConfirm: true }); return true; })()`);
    const btn = (t) => js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='${t}').click(); true`);
    try {
      win.setSize(1280, 800); win.show(); win.focus();
      await until(`document.querySelectorAll('.profile').length === 2`);
      // 터미널 단축키 방식 (실제 키 입력으로)
      {
        await keepClip();
        const press = async (keyCode, modifiers) => { win.webContents.focus(); for (const type of ['rawKeyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(250); };
        const setStyle = async (label) => {
          await js(`Settings.open(); true`); await until(`document.querySelector('.settings-grid')`);
          await js(`(() => { const b = [...document.querySelectorAll('.settings-grid .seg button')].find(x => x.textContent.includes(${JSON.stringify(label)})); b.click(); b.scrollIntoView({ block: 'center' }); })(); true`);
          await shot('01-style-' + (label === '윈도우식' ? 'windows' : 'linux'));
          await btn('저장'); await until(`!document.querySelector('.modal-back')`);
          await js(`__c.term.focus(); true`); await sleep(100);
        };
        await js(`window.__c = App.openTerminal(Profiles.byId('main')); true`); await until(`__c.state === 'open' && __c.ready`); await sleep(300);
        await js(`window.__sent = []; __c.term.onData(d => __sent.push(d)); __c.term.focus(); true`);
        const sent = async () => js(`__sent.splice(0).join('').replace(/\x1b\[20[01]~/g, '')`);
        await clipboard.writeText('abc');
        check('기본은 리눅스식', await js(`Keys.termStyle()`) === 'linux');
        await press('V', ['control', 'shift']); let got = await sent(); check('Ctrl+Shift+V 는 한 번만 붙여넣음', got === 'abc', got);
        await press('Insert', ['shift']); got = await sent(); check('Shift+Insert 는 한 번만 붙여넣음', got === 'abc', got);
        // 처음 Ctrl+V: 아무 일도 없어 보이지 않게 안내
        const hint = () => js(`document.querySelector('.toast.paste-hint')?.innerText || ''`), hintBtn = (t) => js(`[...document.querySelectorAll('.paste-hint button')].find(b => b.textContent.includes(${JSON.stringify(t)})).click(); true`);
        await press('V', ['control']); await press('V', ['control']); got = await sent();
        check('처음 Ctrl+V 는 안내 하나 (셸에 이상한 글자를 넣지 않음)', got === '' && /Ctrl\+Shift\+V/.test(await hint()) && await js(`document.querySelectorAll('.paste-hint').length`) === 1, [got, await hint()]); await shot('01-paste-hint');
        await hintBtn('윈도우식'); await sleep(250); got = await sent(); check('안내에서 윈도우식으로 바꾸고 붙여넣기', got === 'abc' && await js(`Keys.termStyle()`) === 'windows' && !await hint(), got);
        await js(`Keys.setTermStyle('linux'); localStorage.removeItem('pasteHintDone'); true`);
        await press('V', ['control']); await hintBtn('그대로'); check('그대로 쓰기', await sent() === '' && !await hint() && await js(`Keys.termStyle()`) === 'linux' && await js(`!!document.activeElement.closest('.xterm')`));
        await press('V', ['control']); got = await sent(); check('리눅스식: Ctrl+V 는 셸로', got === '\x16', got);
        await press('A', ['control']); got = await sent(); check('리눅스식: Ctrl+A 는 셸로', got === '\x01', got);
        await press('Backspace', ['control']); got = await sent(); check('리눅스식: Ctrl+Backspace 는 그대로', got === '\x08', got);
        await setStyle('윈도우식');
        check('설정에서 윈도우식으로', await js(`Keys.termStyle()`) === 'windows');
        await press('V', ['control']); got = await sent(); check('윈도우식: Ctrl+V 한 번만 붙여넣음', got === 'abc', got);
        await press('Insert', ['shift']); got = await sent(); check('윈도우식: Shift+Insert 도 됨', got === 'abc', got);
        await press('C', ['control']); got = await sent(); check('선택이 없으면 Ctrl+C 는 명령 중단', got === '\x03' && (await clipboard.readText()) === 'abc', [got, (await clipboard.readText())]);
        await js(`__c.term.select(0, 0, 3); true`); const sel = await js(`__c.term.getSelection()`);
        await press('C', ['control']); got = await sent(); check('선택하면 Ctrl+C 는 복사만', got === '' && sel && (await clipboard.readText()) === sel && !await js(`__c.term.hasSelection()`), [got, sel, (await clipboard.readText())]);
        await clipboard.writeText('abc'); await js(`__c.term.select(0, 0, 3); true`);
        await press('Insert', ['control']); got = await sent(); check('Ctrl+Insert 복사', got === '' && (await clipboard.readText()) === sel, [got, (await clipboard.readText())]);
        await press('A', ['control']); got = await sent(); check('윈도우식: Ctrl+A 모두 선택', got === '' && await js(`__c.term.getSelection().includes('환영합니다')`), got);
        await js(`__c.term.clearSelection(); true`);
        await press('Backspace', ['control']); got = await sent(); check('윈도우식: Ctrl+Backspace 앞 단어 지우기', got === '\x17', got);
        await press('Delete', ['control']); got = await sent(); check('윈도우식: Ctrl+Del 뒤 단어 지우기', got === '\x1bd', got);
        for (const k of ['Z', 'R', 'L']) { await press(k, ['control']); got = await sent(); check(`윈도우식에서도 Ctrl+${k} 는 셸로`, got === String.fromCharCode(k.charCodeAt(0) - 64), got); }
        await js(`new Promise(r => __c.term.write('줄\\r\\n'.repeat(300), () => r(true)))`);
        const vp = () => js(`(() => { const b = __c.term.buffer.active; return b.viewportY === 0 ? 'top' : b.viewportY === b.baseY ? 'bottom' : 'middle'; })()`);
        await press('Home', ['control']); check('윈도우식: Ctrl+Home 맨 위', await vp() === 'top', await vp());
        await press('End', ['control']); check('윈도우식: Ctrl+End 맨 아래', await vp() === 'bottom', await vp());
        await press('PageUp', ['shift']); check('Shift+PgUp 한 화면 위', await vp() === 'middle', await vp());
        await press('End', ['shift']); got = await sent(); check('스크롤 키는 셸에 보내지 않음', await vp() === 'bottom' && got === '', [await vp(), got]);
        // 한 줄씩 스크롤
        const vy = () => js(`(() => { const b = __c.term.buffer.active; return b.baseY - b.viewportY; })()`);
        await press('Up', ['control', 'shift']); await press('Up', ['control', 'shift']); const up2 = await vy();
        await press('Down', ['control', 'shift']); got = await sent(); check('Ctrl+Shift+↑/↓ 한 줄씩 스크롤', up2 === 2 && await vy() === 1 && got === '', [up2, await vy(), got]);
        // 출력에서 찾기
        await js(`new Promise(r => __c.term.write('오류 Alpha 1\\r\\n' + '줄\\r\\n'.repeat(200) + '오류 alpha 2\\r\\n' + '줄\\r\\n'.repeat(100) + '오류 Alpha 3\\r\\n' + '줄\\r\\n'.repeat(60) + '$ ', () => r(true)))`);
        const cnt = () => js(`document.querySelector('.find-count')?.textContent`);
        const find = async (q) => { await js(`(() => { const i = __c.find.input; i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); })(); true`); await sleep(350); };
        const row = () => js(`(() => { const p = __c.term.getSelectionPosition(); return p ? __c.term.buffer.active.getLine(p.start.y).translateToString(true) : ''; })()`);
        await press('F', ['control']); check('윈도우식: Ctrl+F 로 찾기 칸', await js(`document.activeElement === __c.find.input`));
        await find('오류'); check('최근 것부터 찾음', await cnt() === '3 / 3' && await row() === '오류 Alpha 3', [await cnt(), await row()]);
        check('찾은 곳이 화면에 보임', await js(`(() => { const y = __c.term.getSelectionPosition().start.y, b = __c.term.buffer.active; return y >= b.viewportY && y < b.viewportY + __c.term.rows; })()`));
        await find('줄'); await find('오류'); await js(`__c.term.scrollLines(0); true`); await shot('03-find');
        await js(`Settings.set('theme', 'light'); true`); await find('줄'); await shot('04-find-light'); await js(`Settings.set('theme', 'dark'); true`); await find('오류');
        await press('Return', []); check('Enter: 위로', await cnt() === '2 / 3' && await row() === '오류 alpha 2', [await cnt(), await row()]);
        await press('Return', ['shift']); check('Shift+Enter: 아래로', await cnt() === '3 / 3', await cnt());
        await find('alpha'); const ci = await cnt(); await js(`__c.find.caseBtn.click(); true`); await sleep(350);
        check('대소문자 구분', ci === '3 / 3' && await cnt() === '1 / 1', [ci, await cnt()]); await js(`__c.find.caseBtn.click(); true`);
        await js(`__c.find.reBtn.click(); true`); await find('Alpha [12]'); check('정규식', await cnt() === '2 / 2', await cnt());
        await find('('); check('잘못된 정규식 안내', await cnt() === '정규식 오류', await cnt()); await js(`__c.find.reBtn.click(); true`);
        await find('없는글자'); check('없으면 없음', await cnt() === '없음', await cnt());
        await find('줄'); check('여러 개', /^\d+ \/ \d+$/.test(await cnt()), await cnt());
        got = await sent(); check('찾는 동안 셸에 아무것도 보내지 않음', got === '', got);
        await press('Escape', []); got = await sent(); check('Esc: 닫고 터미널로', got === '' && await js(`!document.querySelector('.term-find') && !__c.term.hasSelection() && document.activeElement === __c.term.textarea`), got);
        await js(`new Promise(r => __c.term.write('\\x1b[?1049h', () => r(true)))`);
        await press('F', ['control']); got = await sent(); check('전체 화면 프로그램: Ctrl+F 는 그대로', got === '\x06', got);
        await press('A', ['control']); got = await sent(); check('전체 화면 프로그램: Ctrl+A 는 그대로 전달', got === '\x01', got);
        await press('Home', ['control']); got = await sent(); check('전체 화면 프로그램: Ctrl+Home 도 그대로', got === '\x1b[1;5H', got);
        await clipboard.writeText('abc');
        await press('V', ['control']); got = await sent(); check('전체 화면 프로그램: 붙여넣기는 됨', got === 'abc', got);
        await js(`new Promise(r => __c.term.write('\\x1b[?1049l', () => r(true)))`);
        await js(`Keys.set('term.paste', ['Alt+V']); true`); check('하나씩 바꾸면 직접 지정', await js(`Keys.termStyle()`) === 'custom');
        await setStyle('리눅스식');
        check('되돌리면 기본값', await js(`Keys.termStyle() === 'linux' && Object.keys(TERM_WINDOWS_KEYS).every(id => !Keys.isCustom(id))`));
        await press('F', ['control']); got = await sent(); check('리눅스식: Ctrl+F 는 셸로', got === '\x06', got);
        await press('F', ['control', 'shift']); check('리눅스식: Ctrl+Shift+F 로 찾기 칸', await js(`document.activeElement === __c.find?.input`)); await press('Escape', []);
        await js(`Help.open('keys'); true`); await until(`document.querySelector('.style-seg')`);
        await js(`document.querySelector('.style-seg [data-style=windows]').click(); document.querySelector('.style-seg').scrollIntoView(); true`); await shot('02-help-keys');
        check('F1 에서도 고를 수 있음', await js(`Keys.termStyle() === 'windows' && document.querySelector('.style-seg [data-style=windows]').classList.contains('on')`));
        await btn('닫기'); await js(`Keys.setTermStyle('linux'); true`);
        await restoreClip();
        await closeAll();
      }

      // "N일 후 만료" 표시: 비밀번호를 바꾸거나 끊기면 사라짐
      {
        await js(`window.__w = App.openTerminal(Profiles.byId('warn')); window.__w2 = App.openTerminal(Profiles.byId('warn')); true`);
        const shown = (v) => `!${v}.pwChip.classList.contains('hidden')`;
        check('만료 예고 표시', await until(`${shown('__w')} && ${shown('__w2')} && /5일 후/.test(__w.pwChip.textContent)`));
        await js(`__w.pwChip.click(); true`); await until(`document.querySelector('.modal input[autocomplete=new-password]')`);
        await js(`document.querySelectorAll('.modal input[autocomplete=new-password]').forEach(i => { i.value = 'Zq7#mPx2Kd9w'; i.dispatchEvent(new Event('input')); }); true`);
        await btn('변경');
        const ok = await until(`/바꿨습니다/.test(document.querySelector('.modal')?.textContent || '')`, 15000);
        check('바꾸면 같은 서버의 모든 탭에서 표시가 사라짐', ok && await js(`!(${shown('__w')}) && !(${shown('__w2')})`), await js(`document.querySelector('.modal')?.textContent`));
        await btn('확인');
        await js(`__w.reconnect(); true`); check('다시 연결하면 서버 안내대로 다시 표시', await until(`__w.state === 'open' && ${shown('__w')}`));
        await js(`__w.setStatus('closed', '끊김'); true`); check('끊기면 표시 없음', await js(`!(${shown('__w')})`));
        await closeAll();
      }
      const errs = await js(`JSON.stringify(__errors)`);
      check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await shot('99-error'); } catch (_) {} }
    await restoreClip().catch((e) => log.push('(클립보드를 되돌리지 못함: ' + e.message + ')'));
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    console.log(log.join('\n'));
    fs.rmSync(root, { recursive: true, force: true });
    win.destroy();
    app.exit(failed ? 1 : 0);
  });
});

require('../src/main/main.js');
