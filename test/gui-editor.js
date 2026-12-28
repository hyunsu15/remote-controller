'use strict';
/**
 * GUI 점검: 내장 편집기. 더블클릭으로 열기, 저장 전 비교 창, 인코딩·줄바꿈, 찾기/바꾸기, 그사이 바뀜, 끊긴 동안 저장,
 *          닫기·모두 닫기·종료 확인, 외부 프로그램으로 열리는 경우, 설정, 어두운/밝은 테마.
 *   npx electron test/gui-editor.js <출력폴더>
 * 시험 서버(2450)와 폴더를 스스로 만들어 쓴다. 외부 프로그램은 띄우지 않는다. 실패가 있으면 종료 코드 1.
 */
const { app, dialog, shell } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const iconv = require('iconv-lite');
const { startServer } = require('./sftp-server');
const PORT = 2450;
const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-editor.js')) || path.join(os.tmpdir(), 'rm-gui-editor');
fs.mkdirSync(OUT, { recursive: true });
const mk = (n) => fs.mkdtempSync(path.join(os.tmpdir(), n));
const ud = mk('rm-ud-'), root = mk('rm-root-'), local = mk('rm-local-');
app.setPath('userData', ud);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const put = (n, b) => fs.writeFileSync(path.join(root, n), b), get = (n) => fs.readFileSync(path.join(root, n)), kr = (s) => iconv.encode(s, 'cp949');
const SH = '#!/bin/bash\n# 배포 스크립트\nAPP_HOME=/srv/app\nfor f in *.jar; do\n  echo "복사: $f"\n  cp "$f" "$APP_HOME/"\ndone\n';
put('deploy.sh', SH + Array.from({ length: 40 }, (_, i) => `echo "단계 ${i + 1}"\n`).join('') + 'exit 0\n');
put('한글.properties', kr('# 접속 정보\r\ndb.name=고객\r\ndb.port=1521\r\n'));
put('app.yml', 'server:\n  port: 8080\n  name: web\n');
put('data.bin.txt', Buffer.from([1, 2, 0, 255, 0, 9])); put('big.log', Buffer.alloc(5 * 1024 * 1024 + 10, 'log line\n')); put('사진.png', Buffer.from([0x89, 0x50, 0]));
put('index.html', '<html>\n</html>\n'); put('note.md', '# 메모\n');
const W = { ok: 0, bad: 0, clients: new Set() };
startServer(PORT, 'utf8', root, { watch: W });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '시험 서버', group: '', protocol: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', encoding: 'utf8', color: '#57c27a', localDir: local, passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));
const opened = [], boxes = [];
shell.openPath = async (p) => { opened.push(path.basename(p)); return ''; };
dialog.showMessageBox = async () => ({ response: 0 });
dialog.showMessageBoxSync = (_w, o) => { boxes.push(o); return 1; }; // 종료 확인에서 [취소]
const log = []; let failed = 0;
const check = (name, ok, info) => { if (!ok) failed++; log.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : '  → ' + JSON.stringify(info)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(50); } return false; };

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('dom-ready', () => win.webContents.executeJavaScript(`window.__errors=[];addEventListener('error',e=>__errors.push(e.message));addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`));
  win.webContents.on('did-finish-load', async () => {
    const js = (c) => win.webContents.executeJavaScript(c), J = JSON.stringify;
    const until = (c, ms = 9000) => wait(() => js(`!!(${c})`), ms);
    const shot = async (n) => { await sleep(250); try { fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); } catch (_) {} };
    const key = async (keyCode, modifiers = []) => { win.webContents.focus(); for (const type of ['rawKeyDown', ...(keyCode === 'Return' ? ['char'] : []), 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(200); };
    const type = async (s) => { win.webContents.focus(); for (const ch of s) win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(150); };
    const btn = (t) => js(`(() => { const b = [...document.querySelectorAll('.modal-back:last-child .modal-btns button')].find(b => b.textContent === ${J(t)}); if (b) b.click(); return !!b; })()`);
    const title = () => js(`document.querySelector('.modal-back:last-child .modal-title')?.textContent || ''`);
    const body = () => js(`document.querySelector('.modal-back:last-child .modal-body')?.textContent || ''`);
    const modalUp = (ms) => until(`document.querySelector('.modal-back')`, ms), modalGone = () => until(`!document.querySelector('.modal-back')`, 4000);
    const toasts = () => js(`document.querySelector('#toasts').textContent`), clear = () => js(`document.querySelector('#toasts').innerHTML = ''; true`);
    const both = `App.active?.dock?.term?.state==='open' && App.active.dock.files?.state==='open' && App.active.dock.files.remote.view.length`;
    const F = `App.tabs.find(t => t.kind === 'term').dock.files`, T = `App.active`;
    const row = (n) => `[...${F}.remote.listEl.querySelectorAll('.frow')].find(r => r.querySelector('.fname')?.textContent === ${J(n)})`;
    const dbl = async (n) => { await js(`App.activate(App.tabs.find(t => t.kind === 'term')); ${row(n)}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true`); };
    const openEd = async (n) => { await dbl(n); const ok = await until(`App.active.kind === 'edit' && App.active.name === ${J(n)}`, 5000); await sleep(250); return ok; };
    const val = () => js(`${T}.cm.getValue()`);
    const edit = (from, to) => js(`(() => { const cm = ${T}.cm, c = cm.getSearchCursor(${J(from)}); if (!c.findNext()) return false; c.replace(${J(to)}); return true; })()`);
    const dirty = () => js(`${T}.btn.classList.contains('dirty')`);
    const menuOf = (n) => js(`(() => { App.activate(App.tabs.find(t => t.kind === 'term')); ${row(n)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 700, clientY: 120 })); [...document.querySelectorAll('#ctxMenu > .ctx-item')].find(x => x.textContent.includes('더보기')).click(); return [...document.querySelectorAll('#ctxMenu .ctx-item > span:first-child')].map(x => x.textContent); })()`);
    const pick = (t) => js(`[...document.querySelectorAll('#ctxMenu .ctx-item')].find(x => x.textContent.includes(${J(t)})).click(); true`);
    /* 화면을 눈으로 보는 대신 잰다: 색 대비, 넘침, 겹침 */
    const PAGE = `(() => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), S = (e, p) => getComputedStyle(e, p);
      const px = (...l) => { c.clearRect(0, 0, 1, 1); for (const x of l) { c.fillStyle = x; c.fillRect(0, 0, 1, 1); } return [...c.getImageData(0, 0, 1, 1).data]; };
      const lum = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return +((x + .05) / (y + .05)).toFixed(2); };
      const bgs = (e) => { const l = []; for (let x = e; x; x = x.parentElement) l.unshift(S(x).backgroundColor); return l; }; // 뒤에 깔린 배경까지 겹친 색
      const on = (e, ...more) => ratio(px(...bgs(e), ...more, S(e).color), px(...bgs(e), ...more));
      const seen = (e) => !!e && e.offsetParent !== null && e.getBoundingClientRect().width > 0;
      const inside = (e, box) => { const a = e.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1; };
      return window.M = { S, px, bgs, ratio, on, seen, inside };
    })(), true`;
    /** 편집기 색: 모든 색칠 종류와 줄 번호·상태 글자·찾은 글자. 기준보다 흐린 것만 돌려준다 */
    const dull = () => js(`(() => { const t = ${T}, line = t.el.querySelector('.CodeMirror-line'), out = {};
      for (const k of ['keyword','atom','number','def','variable','variable-2','variable-3','type','property','operator','comment','string','string-2','meta','qualifier','builtin','bracket','tag','attribute','header','quote','link','error']) { const s = document.createElement('span'); s.className = 'cm-' + k; s.textContent = 'x'; line.append(s); const v = M.on(s); s.remove(); if (v < 4.5) out[k] = v; }
      const hit = document.createElement('span'); hit.className = 'cm-searching'; hit.textContent = 'x'; line.append(hit); if (M.on(hit) < 4.5 || M.ratio(M.px(...M.bgs(hit)), M.px(...M.bgs(line))) < 1.1) out.searching = M.on(hit); hit.remove();
      for (const [k, e] of [['줄 번호', t.el.querySelector('.CodeMirror-linenumber')], ['위치', t.posEl], ['모드', t.modeEl], ['경로', t.el.querySelector('.ed-path')], ['줄바꿈', t.eolEl], ['인코딩', t.encSel]]) { const v = M.on(e); if (v < 3.5) out[k] = v; }
      return out; })()`);
    /** 도구 줄·아래 줄에서 넘치거나 겹친 것 (없으면 빈 목록) */
    const messy = () => js(`(() => { const t = ${T}, bad = []; for (const bar of [t.el.querySelector('.toolbar'), t.findBar, t.el.querySelector('.ed-foot')]) { if (!M.seen(bar)) continue; const l = [...bar.children].filter(x => M.seen(x) && !x.matches('.spacer'));
      for (const x of l) if (!M.inside(x, bar)) bad.push('넘침: ' + (x.textContent || x.className).slice(0, 20));
      for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) { const a = l[i].getBoundingClientRect(), b = l[j].getBoundingClientRect(); if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push('겹침: ' + l[i].className + ' / ' + l[j].className); } }
      const h = t.host.getBoundingClientRect(), f = t.el.querySelector('.ed-foot').getBoundingClientRect(); if (h.height < 100 || h.bottom > f.top + 1) bad.push('편집 칸 높이 ' + h.height); return bad; })()`);
    const look = async (n) => { const d = await dull(), m = await messy(); check(`${n}: 흐린 글자 없음`, !Object.keys(d).length, d); check(`${n}: 넘치거나 겹친 것 없음`, !m.length, m); };
    /** 비교 창: 바뀐 줄·달라진 글자·접은 줄·맞춰 움직이기 버튼의 대비와 자리 */
    const lookDiff = async (n) => { const c = await js(`(() => { const q = (x) => document.querySelector('.diff-host ' + x), cm = q('.CodeMirror'), base = M.bgs(cm), chunk = M.S(q('.CodeMirror-merge-l-chunk')).backgroundColor, text = M.S(cm).color, over = (...l) => M.ratio(M.px(...base, ...l, text), M.px(...base, ...l));
        const cls = (x) => M.S(q('.CodeMirror-merge-l-' + x)).backgroundColor, panes = [...document.querySelectorAll('.diff-host .CodeMirror')].map(x => x.getBoundingClientRect()), lock = q('.CodeMirror-merge-scrolllock'), box = document.querySelector('.modal');
        return { line: over(chunk), del: over(chunk, cls('deleted')), ins: over(chunk, cls('inserted')), fold: M.on(q('.CodeMirror-merge-collapsed-widget')), lock: M.on(lock), mark: M.ratio(M.px(...base, chunk), M.px(...base)), delMark: M.ratio(M.px(...base, chunk, cls('deleted')), M.px(...base, chunk)),
          fold2: M.S(q('.CodeMirror-merge-collapsed-widget'), '::before').content, place: panes.length === 2 && Math.abs(panes[0].top - panes[1].top) < 2 && Math.abs(panes[0].width - panes[1].width) < 3 && M.inside(lock, q('.CodeMirror-merge-gap')) && M.inside(q('.CodeMirror-merge'), box) && box.getBoundingClientRect().bottom <= innerHeight }; })()`);
      check(`비교 창(${n}): 바뀐 줄·달라진 글자·접은 줄·버튼이 잘 보임`, c.line > 4.5 && c.del > 4.5 && c.ins > 4.5 && c.fold > 4 && c.lock > 3 && c.mark > 1.1 && c.delMark > 1.1 && /같은 줄 펼치기/.test(c.fold2), c); check(`비교 창(${n}): 두 칸이 나란하고 창 안에 들어감`, c.place, c); };
    try {
      await js(PAGE); win.setSize(1280, 800); win.show(); win.focus(); await until(`document.querySelectorAll('.profile').length === 1`);
      await js(`App.goServer(Profiles.byId('a')); true`); await until(both); await js(`document.querySelector('.srv-tip button')?.click(); true`); await sleep(300);

      // 열기
      check('더블클릭하면 내장 편집기 탭으로 열림', await openEd('deploy.sh') && !opened.length, { opened, t: await toasts() });
      let s = await js(`({ title: ${T}.titleEl.textContent, enc: ${T}.encSel.selectedOptions[0].textContent, eol: ${T}.eolEl.textContent, mode: ${T}.modeEl.textContent, kw: !!${T}.el.querySelector('.cm-keyword'), nums: !!${T}.el.querySelector('.CodeMirror-linenumber'), focus: !!document.activeElement.closest('.edit-view'), dot: getComputedStyle(${T}.dotEl).display })`);
      check('셸 색칠·줄 번호·인코딩·줄바꿈 표시, 커서는 편집기에', s.kw && s.nums && s.focus && s.mode === '셸' && s.enc === 'UTF-8' && s.eol === 'LF' && s.dot === 'none', s); await look('편집기(어두운)'); await shot('01-open-dark');
      const modes = await js(`['a.sh','b.properties','c.ini','d.yml','e.json','f.xml','g.html','h.css','i.js','j.java','k.c','l.py','m.sql','nginx.conf','Dockerfile','n.md'].map(n => { const [m] = editorMode('/' + n, ''); const d = CodeMirror.getMode({}, m); return [n, m, d.name]; }).filter(x => !x[1] || x[2] === 'null')`);
      check('흔한 파일마다 색칠 모드가 실제로 있음', !modes.length, modes);

      // 치고 저장: 비교 창
      await key('Home', ['control']); await type('# '); check('치면 ● 표시', await dirty() && /저장 안 됨/.test(await js(`${T}.status.textContent`))); await key('Z', ['control']); check('Ctrl+Z 로 되돌리면 ● 가 사라짐', !(await dirty()), await val());
      await edit('/srv/app', '/opt/app'); await edit('단계 20', '단계 스물'); await key('S', ['control']); await modalUp(4000); await sleep(400);
      check('Ctrl+S: 바뀐 줄을 보여 줌', /서버에 저장 — deploy.sh/.test(await title()) && await js(`document.querySelectorAll('.diff-host .CodeMirror-merge-l-chunk').length >= 2`) && String(get('deploy.sh')).includes('/srv/app'), await title()); await shot('02-diff-dark');
      await lookDiff('어두운');
      await btn('계속 고치기'); await modalGone(); check('계속 고치기: 올리지 않고 그대로', String(get('deploy.sh')).includes('/srv/app') && await dirty());
      await key('S', ['control']); await modalUp(4000); await sleep(200); await key('Return');
      check('Enter 로 저장: 서버에 올라가고 ● 가 사라짐', await wait(() => String(get('deploy.sh')).includes('/opt/app')) && await until(`!${T}.btn.classList.contains('dirty')`, 4000) && String(get('deploy.sh')).includes('단계 스물'), await toasts());
      await clear(); await js(`${T}.save()`); check('바뀐 것이 없으면 알리고 끝', /바뀐 내용이 없습니다/.test(await toasts()), await toasts());

      // 찾기 / 바꾸기 / 줄로 가기
      await key('F', ['control']); await type('echo'); await sleep(300); check('찾기: 개수와 색칠', /^1 \/ 41$/.test(await js(`${T}.findCount.textContent`)) && await js(`!!${T}.el.querySelector('.cm-searching')`), await js(`${T}.findCount.textContent`));
      await key('Return'); check('Enter: 다음으로', /^2 \/ 41$/.test(await js(`${T}.findCount.textContent`)), await js(`${T}.findCount.textContent`)); await key('Return', ['shift']); await key('Return', ['shift']); check('Shift+Enter: 처음에서 이전이면 맨 끝으로', /^41 \/ 41$/.test(await js(`${T}.findCount.textContent`)), await js(`${T}.findCount.textContent`));
      await key('Escape'); await key('H', ['control']); await sleep(200); check('바꾸기 칸이 보임', await js(`M.seen(${T}.replIn) && M.seen(${T}.findBar)`)); await look('찾기 줄'); await shot('03-find');
      s = await js(`(() => { const t = ${T}; t.findIn.value = '단계 (\\\\d+)'; t.replIn.value = 'step-$1'; t.reBtn.classList.add('on'); t.find(); t.replaceAll(); return t.cm.getValue(); })()`);
      check('정규식으로 모두 바꾸기, 되돌리기 한 번', s.includes('step-1"') && s.includes('step-40"') && s.includes('단계 스물') && await js(`${T}.cm.undo(), !${T}.dirty`), s.slice(0, 200));
      s = await js(`(() => { const t = ${T}; t.findIn.value = 'exit'; t.replIn.value = '$1'; t.reBtn.classList.remove('on'); t.find(true); t.replaceOne(); const v = t.cm.getValue(); t.cm.undo(); t.findIn.value = '['; t.reBtn.classList.add('on'); t.find(); const err = t.findCount.textContent; t.reBtn.classList.remove('on'); t.closeFind(); return { v: v.slice(-5), err, clean: !t.dirty }; })()`);
      check('하나 바꾸기는 친 그대로, 잘못된 정규식 안내', s.v === '$1 0\n' && /정규식 오류/.test(s.err) && s.clean, s);
      await key('G', ['control']); await modalUp(3000); await sleep(100); await js(`document.querySelector('.modal input').value = '30'; true`); await btn('가기'); await sleep(200); check('Ctrl+G: 그 줄로', await js(`${T}.posEl.textContent`) === '줄 30, 칸 1', await js(`${T}.posEl.textContent`));

      // 줄바꿈 켜기, F3, Tab
      s = await js(`(() => { const t = ${T}, cm = t.cm, sc = cm.getScrollerElement(); cm.replaceRange('x'.repeat(3000), { line: 1, ch: 0 }); cm.setCursor({ line: 1, ch: 0 }); cm.refresh(); const wide = sc.scrollWidth > sc.clientWidth + 500; t.wrapBtn.click(); const fit = sc.scrollWidth <= sc.clientWidth + 20; t.wrapBtn.click(); cm.undo(); return { wide, fit, off: !cm.getOption('lineWrapping'), clean: !t.dirty }; })()`); check('↵ 줄바꿈을 켜면 긴 줄이 접힘', s.wide && s.fit && s.off && s.clean, s);
      await js(`${T}.cm.setCursor({ line: 0, ch: 0 }); ${T}.cm.focus(); true`); await key('Tab'); check('Tab: 이 파일의 들여쓰기(빈칸 2개)로', (await val()).startsWith('  #!/bin') && await js(`!!document.activeElement.closest('.ed-host')`), (await val()).slice(0, 20)); await js(`${T}.cm.undo(); true`);
      await key('F', ['control']); await js(`${T}.findIn.value = 'done'; ${T}.find(true); true`); await key('F3'); check('F3: 하나뿐이면 제자리', /^1 \/ 1$/.test(await js(`${T}.findCount.textContent`)) && !(await dirty())); await key('Escape');

      // EUC-KR + CRLF, 없는 글자
      await openEd('한글.properties'); s = await js(`({ enc: ${T}.encSel.selectedOptions[0].textContent, eol: ${T}.eolEl.textContent, v: ${T}.cm.getValue() })`);
      check('EUC-KR·CRLF 로 읽음', /EUC-KR/.test(s.enc) && s.eol === 'CRLF' && s.v.includes('db.name=고객\n'), s);
      await edit('고객', '고객😀'); await key('S', ['control']); await modalUp(3000);
      check('EUC-KR 에 없는 글자: 저장하지 않고 알림', /저장하지 않았습니다/.test(await title()) && /2번째 줄: 😀/.test(await body()) && get('한글.properties').equals(kr('# 접속 정보\r\ndb.name=고객\r\ndb.port=1521\r\n')), await body()); await shot('04-bad-char'); await btn('확인'); await modalGone();
      await edit('고객😀', '고객사\n추가=예'); await key('S', ['control']); await modalUp(3000); await sleep(200); await js(`document.querySelector('.diff-view input[type=checkbox]').click(); true`); await btn('저장');
      check('저장해도 EUC-KR·CRLF 그대로', await wait(() => get('한글.properties').equals(kr('# 접속 정보\r\ndb.name=고객사\r\n추가=예\r\ndb.port=1521\r\n'))), get('한글.properties').toString('latin1')); await modalGone();
      await edit('1521', '1522'); await until(`!${T}.saving`); await key('S', ['control']); check('다음부터 묻지 않기: 바로 저장', await wait(() => get('한글.properties').includes('1522')) && !(await title()) && await js(`Settings.get('editorDiff')`) === false);
      await until(`!${T}.dirty`); await js(`(() => { const s = ${T}.encSel; s.value = 'utf8'; s.dispatchEvent(new Event('change')); return true; })()`); await until(`${T}.lossy`, 3000);
      await look('읽기 전용'); check('틀린 인코딩으로 읽으면 읽기 전용: 안내가 보이고 저장 버튼은 못 누름', await js(`M.seen(${T}.warn) && M.on(${T}.warn) > 4.5 && ${T}.saveBtn.disabled && ${T}.cm.getOption('readOnly') && !${T}.warn.classList.contains('hidden')`)); await shot('05-wrong-encoding');
      await js(`(() => { const s = ${T}.encSel; s.value = 'cp949'; s.dispatchEvent(new Event('change')); return true; })()`); check('맞는 인코딩을 고르면 다시 고칠 수 있음', await until(`!${T}.lossy && ${T}.cm.getValue().includes('고객사') && !${T}.cm.getOption('readOnly')`, 3000));

      // 여러 탭, 같은 파일은 그 탭으로
      await openEd('app.yml'); const n = await js(`App.tabs.length`); await dbl('deploy.sh'); await until(`${T}.name === 'deploy.sh'`); check('이미 연 파일은 그 탭으로', await js(`App.tabs.length`) === n && n === 4, n);

      // 그사이 바뀜
      await dbl('app.yml'); await until(`${T}.name === 'app.yml'`); await until(`!${T}.cm.getOption('readOnly')`); put('app.yml', 'server:\n  port: 1\n  other: true\n'); await edit('8080', '9090'); await key('S', ['control']); await modalUp(4000);
      check('그사이 바뀌었으면 물어봄', /그사이 바뀌었습니다/.test(await title()), await title()); await btn('올리지 않기'); await modalGone(); await until(`!${T}.saving`); check('올리지 않으면 고친 내용과 ● 가 남음', String(get('app.yml')).includes('other') && await dirty() && (await val()).includes('9090'));
      await key('S', ['control']); await modalUp(4000); await btn('덮어쓰기'); check('덮어쓰기', await wait(() => String(get('app.yml')).includes('9090')) && await until(`!${T}.dirty`, 4000));
      put('app.yml', 'server:\n  port: 7\n# 서버에서 고침\n'); await dbl('app.yml'); check('고치지 않은 파일을 다시 열면 서버의 새 내용', await until(`${T}.name === 'app.yml' && ${T}.cm.getValue().includes('서버에서 고침') && !${T}.dirty`, 5000), await val());

      // 끊긴 동안
      await clear(); for (const x of W.clients) x.end(); await until(`${F}.state === 'closed'`, 4000); await edit('port: 7', 'port: 77'); await key('S', ['control']);
      check('끊긴 동안 저장: 알리고 내용은 그대로', await until(`/아직 서버에 올리지 못했습니다/.test(document.querySelector('#toasts').textContent)`, 4000) && await dirty() && (await val()).includes('77') && /올리지 못함/.test(await js(`${T}.status.textContent`)), await toasts()); await shot('06-offline');
      await js(`App.activate(App.tabs.find(t => t.kind === 'term')); true`); await until(both, 15000); check('다시 연결되면 이어서 올라가고 ● 가 사라짐', await wait(() => String(get('app.yml')).includes('77')) && await until(`!App.tabs.find(t => t.name === 'app.yml').dirty`, 4000));

      // 서버 탭을 닫아도 글은 남음, 다시 열면 저장됨
      await dbl('app.yml'); await until(`${T}.name === 'app.yml'`); await sleep(300); await edit('77', '88'); await js(`App.closeTab(App.tabs.find(t => t.kind === 'term'), { noConfirm: true })`); check('서버 탭을 닫아도 고친 내용이 남음', await js(`App.tabs.some(t => t.name === 'app.yml' && t.dirty && t.cm.getValue().includes('88'))`));
      await js(`App.goServer(Profiles.byId('a')); true`); await until(both); await js(`App.activate(App.tabs.find(t => t.name === 'app.yml')); true`); await sleep(200); await key('S', ['control']); check('서버를 다시 열고 저장', await wait(() => String(get('app.yml')).includes('88'))); await until(`!${T}.dirty && !${T}.saving`, 4000);

      // 닫기 확인
      await edit('88', '99'); await key('W', ['control']); await modalUp(3000); check('저장하지 않고 닫으려 하면 물어봄', /저장하지 않은 내용/.test(await title()) && /app\.yml/.test(await body()), await title()); check('닫기 확인: 세 가지로 고를 수 있고 Enter 는 저장', await js(`[...document.querySelectorAll('.modal-btns button')].map(b => b.textContent).join() === '취소,저장하지 않고 닫기,저장하고 닫기' && document.activeElement.textContent === '저장하고 닫기'`)); await shot('07-close'); await btn('취소'); await modalGone(); check('취소하면 탭이 남음', await js(`App.tabs.some(t => t.name === 'app.yml' && t.dirty)`));
      win.close(); await sleep(300); check('종료할 때 저장하지 않은 파일을 알림', boxes.length === 1 && /저장하지 않은 내용.*app\.yml/.test(boxes[0].detail) && /사라집니다/.test(boxes[0].detail) && boxes[0].type === 'warning', boxes);
      await js(`App.activate(App.tabs.find(t => t.name === 'deploy.sh')); true`); await sleep(200); await edit('exit 0', 'exit 1');
      await js(`App.closeTabs(App.tabs.filter(t => t.kind === 'edit')); true`); await modalUp(3000); s = await body(); check('모두 닫기: 저장하지 않은 것만 모아 한 번 물음', /2개/.test(s) && /deploy\.sh/.test(s) && /app\.yml/.test(s) && !/한글/.test(s), s);
      await btn('저장하고 닫기'); check('저장하고 닫기', await until(`!App.tabs.some(t => t.kind === 'edit')`, 8000) && String(get('deploy.sh')).endsWith('exit 1\n') && String(get('app.yml')).includes('99'), await js(`App.tabs.map(t => t.title)`));
      await openEd('note.md'); await edit('메모', '버릴 것'); await js(`App.closeTab(App.active); true`); await modalUp(3000); await btn('저장하지 않고 닫기'); check('저장하지 않고 닫기: 서버 파일은 그대로', await until(`!App.tabs.some(t => t.kind === 'edit')`, 4000) && String(get('note.md')) === '# 메모\n');
      win.close(); await sleep(300); check('저장하지 않은 것이 없으면 종료 확인에 나오지 않음', boxes.length === 2 && !/저장하지 않은/.test(boxes[1].detail || ''), boxes[1]);

      // 외부 프로그램으로 가는 경우
      for (const [f, re] of [['data.bin.txt', /글자 파일이 아니어서/], ['big.log', /커서\(5\.00 MB\)/], ['사진.png', /글자 파일이 아니어서/]]) { await clear(); const k = opened.length; await dbl(f); check(`${f}: 외부 프로그램으로 열고 까닭을 알림`, await wait(() => opened.length > k, 5000) && opened[k] === f && await until(`/열었습니다/.test(document.querySelector('#toasts').textContent)`, 3000) && re.test(await toasts()), await toasts()); }
      let m = await menuOf('index.html'); check('우클릭: 외부 프로그램으로 열기', m.some((x) => x.startsWith('열기 / 편집 — 내장 편집기')) && m.some((x) => /외부 프로그램으로 열기/.test(x)), m); await shot('08-menu');
      let k = opened.length; await pick('외부 프로그램으로 열기'); check('외부 프로그램으로 한 번 열기', await wait(() => opened.length > k, 4000) && opened[k] === 'index.html'); await until(`!${F}.remote.busy`);
      const prog = process.execPath; await js(`Settings.set('openRules', [{ exts: 'html', opener: { program: ${J(prog)}, name: '정한 프로그램', args: '--version' } }]); true`); m = await menuOf('index.html');
      check('확장자 규칙이 먼저, 우클릭은 내장 편집기로', m.some((x) => x === '열기 / 편집 — 정한 프로그램') && m.some((x) => /내장 편집기로 열기/.test(x)), m); await pick('내장 편집기로 열기'); check('규칙이 있어도 내장 편집기로 한 번 열기', await until(`App.active.kind === 'edit' && App.active.name === 'index.html'`, 5000));
      check('기본 편집 프로그램을 정해 두었으면 그것이 먼저', await js(`(() => { Settings.set('openRules', []); Settings.set('openDefault', { program: 'C:\\\\x.exe', name: 'X', args: '' }); const p = ${F}.remote, r = (n, size = 1) => OpenWith.resolve(p, { name: n, path: '/' + n, size }).source; const a = r('a.txt'); Settings.set('openDefault', null); const b = r('a.txt'); Settings.set('editorDefault', 'external'); const c = r('a.txt'); Settings.set('editorDefault', 'builtin'); return [a, b, c].join(); })()`) === 'default,builtin,system');

      // 설정과 밝은 테마
      await js(`Settings.open(); true`); await modalUp(3000); await js(`document.querySelector('.set-tabs [data-k=files]').click(); [...document.querySelectorAll('.form-label')].find(x => x.textContent === '서버 글자 파일').scrollIntoView({ block: 'center' }); true`); check('설정 → 파일에 서버 글자 파일과 비교 확인이 보임', await js(`(() => { const r = [...document.querySelectorAll('.form-row')].find(x => x.querySelector('.form-label').textContent === '서버 글자 파일'), b = document.querySelector('.modal-body'); return M.inside(r, b) && r.querySelector('.seg .on').textContent === '내장 편집기' && M.seen(r.nextElementSibling.querySelector('input')) && b.scrollWidth <= b.clientWidth + 1; })()`)); await shot('09-settings');
      await js(`(() => { const r = [...document.querySelectorAll('.form-row')].find(x => x.querySelector('.form-label').textContent === '서버 글자 파일'); r.querySelectorAll('.seg button')[1].click(); r.nextElementSibling.querySelector('input').click(); return true; })()`); await btn('저장'); await modalGone();
      check('설정: 외부 프로그램, 저장 전 비교 다시 켜기', await js(`Settings.get('editorDefault') === 'external' && Settings.get('editorDiff') === true`));
      k = opened.length; await dbl('note.md'); check('외부 프로그램으로 정하면 더블클릭도 그쪽', await wait(() => opened.length > k, 4000) && opened[k] === 'note.md'); await js(`Settings.set('editorDefault', 'builtin'); Settings.set('theme', 'light'); true`); await sleep(300);
      await openEd('deploy.sh'); check('밝은 테마로 바뀜', await js(`${T}.cm.getOption('theme')`) === 'default'); await edit('/opt/app', '/srv/light'); await edit('단계 30', '단계 서른'); await look('편집기(밝은)'); check('밝은 테마 배경이 밝음', await js(`M.px(...M.bgs(${T}.el.querySelector('.CodeMirror')))[0] > 230`)); await shot('10-open-light'); await key('S', ['control']); await modalUp(3000); await sleep(400); await lookDiff('밝은'); await shot('11-diff-light'); await btn('계속 고치기'); await modalGone();
      win.setSize(900, 600); await sleep(400); await look('작은 창'); await js(`${T}.openFind(true); true`); await sleep(200); await look('작은 창의 찾기 줄'); await shot('12-small');
      const errs = await js(`JSON.stringify(__errors)`); check('화면 오류 없음', errs === '[]', errs);
    } catch (e) { failed++; log.push('ERROR ' + e.stack, '화면 오류: ' + await js(`JSON.stringify(window.__errors)`).catch(() => '')); await shot('99-error'); }
    log.push(failed ? `실패 ${failed}개` : '모두 통과');
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n'); console.log(log.join('\n'));
    for (const d of [root, local]) fs.rmSync(d, { recursive: true, force: true });
    win.destroy(); app.exit(failed ? 1 : 0);
  });
});
require('../src/main/main.js');
