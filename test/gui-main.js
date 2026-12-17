'use strict';
/**
 * GUI 자동 점검: 임시 데이터 폴더 + 테스트 프로파일로 앱을 띄우고 화면을 조작/캡처한다.
 *   npx electron test/gui-main.js <출력폴더>
 * (테스트 서버가 실행 중이어야 함)
 */
const { app, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const OUT = process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('gui-main.js')) || path.join(os.tmpdir(), 'rm-gui');
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-ud-'));
app.setPath('userData', ud);

const sec = (s) => 'plain:' + Buffer.from(s).toString('base64');
const P = (id, name, group, protocol, port, encoding, color) => ({
  id, name, group, protocol, host: '127.0.0.1', port, username: 'test', passwordEnc: sec('테스트pw'), encoding, color,
});
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({
  version: 3,
  profiles: [
    { id: 'p5', name: '비밀번호 목록 SSH', group: '개발', protocol: 'ssh', host: '127.0.0.1', port: 2222, username: 'test', encoding: 'utf8', color: '#61afef', pwMode: 'multi',
      pwList: [{ id: 'l1', label: '작년 비밀번호', secretEnc: sec('old-pw-2025') }, { id: 'l2', label: '이번 분기', secretEnc: sec('테스트pw') }] },
    P('p1', '테스트 SSH (UTF-8)', '개발', 'ssh', 2222, 'utf8', '#57c27a'),
    P('p2', '레거시 SSH (EUC-KR)', '운영', 'ssh', 2223, 'euc-kr', '#e5605f'),
    P('p3', 'FTP 서버 (UTF-8)', '개발', 'ftp', 2121, 'utf8', '#e5b84f'),
    P('p4', '레거시 FTP (EUC-KR)', '운영', 'ftp', 2122, 'euc-kr', '#c678dd'),
  ],
}));

// 이전 실행이 남긴 업로드 흔적 정리
for (const x of ['올릴폴더', '단일파일.txt']) fs.rmSync(path.join(__dirname, 'root-euckr', '한글폴더', x), { recursive: true, force: true });

// 깊은 폴더 (IDE 방식 압축 표시 / 빠른 찾기 점검용)
const DEEP = path.join(__dirname, 'root-utf8', 'deep-proj');
fs.mkdirSync(path.join(DEEP, 'src', 'main', 'java', 'com', 'example', 'service', 'impl'), { recursive: true });
fs.writeFileSync(path.join(DEEP, 'src', 'main', 'java', 'com', 'example', 'service', 'impl', 'UserServiceImpl.java'), 'class UserServiceImpl {}');
fs.writeFileSync(path.join(DEEP, 'src', 'main', 'java', 'com', 'example', 'service', '주문서비스.java'), 'class A {}');
fs.writeFileSync(path.join(DEEP, 'pom.xml'), '<project/>');

// 호스트 키 확인 등 네이티브 대화상자는 자동 수락
dialog.showMessageBox = async () => ({ response: 0 });
dialog.showMessageBoxSync = () => 0;
// 저장 대화상자는 임시 폴더로
let saveSeq = 0;
dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: path.join(ud, `save-${++saveSeq}${path.extname((o && o.defaultPath) || '.json') || '.json'}`) });

app.on('browser-window-created', (_e, win) => {
  const logs = [];
  win.webContents.on('console-message', (e) => {
    const { level, message, lineNumber, sourceId } = e;
    logs.push(`[${level}] ${message} (${path.basename(String(sourceId || ''))}:${lineNumber})`);
  });
  win.webContents.on('did-finish-load', async () => {
    const js = (code) => win.webContents.executeJavaScript(code);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const shot = async (name) => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG());
    };
    try {
      win.setSize(1440, 900);
      win.show(); win.focus();
      await wait(800);
      await shot('01-welcome');

      // 터미널 (UTF-8)
      await js(`window.__t1 = App.openTerminal(Profiles.byId('p1')); true`);
      await wait(2000);
      await js(`__t1.sendText('ls 한글\\r'); true`);
      await wait(800);
      await shot('02-terminal-utf8');

      // 터미널 (EUC-KR)
      await js(`window.__t2 = App.openTerminal(Profiles.byId('p2')); true`);
      await wait(2000);
      await js(`__t2.sendText('echo 안녕\\r'); true`);
      await wait(800);
      await shot('03-terminal-euckr');

      // 파일 관리자 (SFTP EUC-KR)
      await js(`window.__f1 = App.openFiles(Profiles.byId('p2')); true`);
      await wait(2500);
      await js(`__f1.remote.go('/한글폴더'); true`);
      await wait(1000);
      await shot('04-files-sftp-euckr');

      // 업로드 실행 (로컬 패널 → 원격) : 로컬에 임시 폴더 생성 후 전송
      const tmpLocal = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-local-'));
      fs.mkdirSync(path.join(tmpLocal, '올릴폴더'));
      fs.writeFileSync(path.join(tmpLocal, '올릴폴더', '파일1.txt'), 'x'.repeat(1024 * 1024));
      fs.writeFileSync(path.join(tmpLocal, '단일파일.txt'), '단일');
      await js(`__f1.local.go(${JSON.stringify(tmpLocal)}); true`);
      await wait(800);
      await js(`(async () => { const items = __f1.local.entries; await __f1.transfer('up', items, __f1.remote.cwd); })(); true`);
      await wait(2500);
      await shot('05-after-upload');

      // 같은 이름 재업로드 → 충돌 질문 대화상자
      await js(`(async () => { const items = __f1.local.entries.filter(e=>!e.isDir); await __f1.transfer('up', items, __f1.remote.cwd); })(); true`);
      await wait(1500);
      await shot('06-conflict-dialog');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='덮어쓰기').click(); true`);
      await wait(1200);

      // 컨텍스트 메뉴
      await js(`(() => { const r = document.querySelector('.tabview.active .pane.remote .frow[data-path]'); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('mousedown', {bubbles:true, clientX:b.left+40, clientY:b.top+5})); r.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true, clientX:b.left+60, clientY:b.top+10})); })(); true`);
      await wait(400);
      await shot('07-context-menu');
      await js(`hideMenu(); true`);

      // FTP EUC-KR
      await js(`window.__f2 = App.openFiles(Profiles.byId('p4')); true`);
      await wait(2500);
      await shot('08-files-ftp-euckr');

      // 일괄 명령
      await js(`App.openBatch(); true`);
      await wait(500);
      await js(`(() => { const t = App.active; t.setAll(true); t.cmd.value = 'df -h'; t.run(); })(); true`);
      await wait(600);
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='실행').click(); true`);
      await wait(2500);
      await shot('09-batch');

      // 프로파일 편집
      await js(`Profiles.edit(Profiles.byId('p2')); true`);
      await wait(500);
      await shot('10-profile-edit');
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'})); true`);

      await wait(400);

      // 남은 대화상자 정리
      for (let i = 0; i < 5 && await js(`document.querySelectorAll('.modal-back').length`); i++) {
        await js(`(() => { const bs = [...document.querySelectorAll('.modal-back')].pop().querySelectorAll('.modal-btns button'); bs[0].click(); })(); true`);
        await wait(300);
      }
      // ===== 2차 기능 =====
      // 비밀번호 모음 자동 시도 (첫 후보 틀림 → 두 번째로 성공)
      await js(`window.__t5 = App.openTerminal(Profiles.byId('p5')); true`);
      await wait(4500);
      await shot('11-pwlist-rotation-terminal');
      logs.push('pwlist term state: ' + await js(`__t5.state`) + ' lastOk=' + await js(`JSON.stringify(Profiles.byId('p5').pwList.map(x=>x.lastOk))`));

      // 프로파일 편집: 비밀번호 목록
      await js(`Profiles.edit(Profiles.byId('p5')); true`);
      await wait(600);
      await shot('12-profile-pwlist');
      // 목록 "모두 보기"
      await js(`[...document.querySelectorAll('.modal button')].find(b=>b.textContent.includes('모두 보기')).click(); true`);
      await wait(600);
      logs.push('list reveal: ' + await js(`JSON.stringify([...document.querySelectorAll('.pw-val')].map(i=>i.type+':'+i.value))`));
      await shot('12b-profile-pwlist-revealed');
      const upd1 = JSON.parse(fs.readFileSync(path.join(ud, 'profiles.json'), 'utf8')).profiles.find((x) => x.id === 'p5').pwList.map((x) => x.updatedAt || 0).join(',');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='저장').click(); true`);
      await wait(600);
      const upd2 = JSON.parse(fs.readFileSync(path.join(ud, 'profiles.json'), 'utf8')).profiles.find((x) => x.id === 'p5').pwList.map((x) => x.updatedAt || 0).join(',');
      logs.push('list unchanged after reveal+save: ' + (upd1 === upd2));

      // 단일 비밀번호 보기
      await js(`Profiles.edit(Profiles.byId('p1')); true`);
      await wait(600);
      await js(`document.querySelector('.modal .pw-field .icon-btn').click(); true`);
      await wait(500);
      logs.push('single reveal: ' + await js(`(() => { const i = document.querySelector('.modal .pw-field input'); return i.type + ':' + i.value; })()`));
      await shot('12c-profile-single-revealed');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='취소').click(); true`);
      await wait(300);

      // 원격 스크립트 실행 (su → whoami)
      await js(`__t5.runScript({ name: 'su 테스트', content: 'su -\\nwhoami\\nexit', useDefault: true, responders: [] }); true`);
      await wait(4000);
      await shot('13-remote-script');
      logs.push('script chip: ' + await js(`__t5.scriptChip.textContent`));

      // SFTP 깊은 폴더: 압축 표시
      await js(`window.__f3 = App.openFiles(Profiles.byId('p1')); true`);
      await wait(2500);
      await js(`__f3.remote.go('/deep-proj'); true`);
      await wait(1800);
      logs.push('compact: ' + await js(`JSON.stringify(__f3.remote.entries.filter(e=>e.compact).map(e=>e.compact))`));
      await shot('14-compact-folders');

      // 빠른 찾기 (Ctrl+P)
      await js(`QuickOpen.open(__f3.remote); true`);
      await wait(1500);
      await js(`(() => { const i = document.querySelector('.qo-input'); i.value = 'usi'; i.dispatchEvent(new Event('input')); })(); true`);
      await wait(500);
      await shot('15-quick-open');
      logs.push('quickopen first: ' + await js(`document.querySelector('.qo-item .qo-name') && document.querySelector('.qo-item').textContent`));
      await js(`document.querySelector('.qo-input').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); true`);
      await wait(1500);
      logs.push('after quickopen cwd: ' + await js(`__f3.remote.cwd + ' sel=' + [...__f3.remote.sel].join(',')`));

      // 파일 탭 아래 터미널 패널
      const termText = `(() => { const b = __f3.term.term.buffer.active; let s=''; for (let i=0;i<b.length;i++){ s += b.getLine(i).translateToString(true) + '|'; } return s.replace(/[|]+/g,'|'); })()`;
      await js(`__f3.toggleTerm(); true`);
      await wait(3000);
      logs.push('files term: shown=' + await js(`__f3.termShown`) + ' state=' + await js(`__f3.term.state`) + ' text=' + await js(termText));
      await js(`__f3.remote.go('/'); true`);
      await wait(800);
      await js(`__f3.termCd('/deep-proj'); true`);
      await wait(800);
      logs.push('files term after cd: ' + await js(termText));
      await shot('15b-files-terminal-panel');
      await js(`__f3.toggleTerm(); true`);
      await wait(300);
      logs.push('files term hidden keeps session: shown=' + await js(`__f3.termShown`) + ' state=' + await js(`__f3.term.state`));
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'\`', code:'Backquote', ctrlKey:true, bubbles:true})); true`);
      await wait(400);
      logs.push('ctrl+backquote shows: ' + await js(`__f3.termShown`));

      // ---- 미리보기 (Space) ----
      await js(`__f3.remote.go('/'); true`);
      await wait(800);
      await js(`__f3.remote.selectByPath('/보고서_2026.txt'); __f3.remote.listEl.focus(); __f3.remote.listEl.dispatchEvent(new KeyboardEvent('keydown', {key:' ', bubbles:true})); true`);
      await wait(1200);
      logs.push('preview text: ' + JSON.stringify(await js(`(document.querySelector('.pv-text')||{}).textContent`)) + ' info=' + await js(`document.querySelector('.pv-head .muted')?.textContent`));
      await shot('15c-preview');
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key:' ', bubbles:true})); true`);
      await wait(300);
      logs.push('preview closed by space: ' + await js(`!document.querySelector('.pv')`));

      // ---- 내용 검색 (서버 grep) + 결과 미리보기 ----
      await js(`ContentSearch.open(__f3.remote, '/'); true`);
      await wait(500);
      await js(`(() => { const q = document.querySelector('.sr-form input'); q.value = '테스트'; [...document.querySelectorAll('.sr-form button')].find(b=>b.textContent.includes('검색')).click(); })(); true`);
      await wait(2000);
      logs.push('search: ' + await js(`document.querySelector('.sr > .inline .muted.small')?.textContent`) + ' rows=' + await js(`document.querySelectorAll('.sr-row').length`) + ' first=' + await js(`document.querySelector('.sr-row')?.textContent`));
      await shot('15d-content-search');
      await js(`document.querySelector('.sr-row')?.click(); true`);
      await wait(1200);
      logs.push('search preview highlight: ' + await js(`!!document.querySelector('.pv-hl')`) + ' modals=' + await js(`document.querySelectorAll('.modal-back').length`));
      await shot('15e-search-preview');
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})); true`);
      await wait(300);
      logs.push('esc closes only top: ' + await js(`document.querySelectorAll('.modal-back').length`));
      await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})); true`);
      await wait(300);

      // ---- 즐겨찾기 (이름 + 로컬 폴더 짝) ----
      await js(`__f3.remote.setBookmarks([{ path: '/한글폴더', label: '한글 자료', local: ${JSON.stringify(os.tmpdir())} }, '/english']); true`);
      await wait(800);
      await js(`(() => { const b = [...document.querySelectorAll('.tabview.active .pane.remote .icon-btn')].find(x=>x.textContent==='★'); b.click(); })(); true`);
      await wait(300);
      await shot('15f-bookmark-menu');
      await js(`[...document.querySelectorAll('.ctx-item')].find(x=>x.textContent.includes('한글 자료'))?.click(); true`);
      await wait(1500);
      logs.push('bookmark go: remote=' + await js(`__f3.remote.cwd`) + ' local=' + await js(`__f3.local.cwd`));
      await js(`hideMenu(); Bookmarks.manage(__f3.remote); true`);
      await wait(400);
      await shot('15g-bookmark-manage');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='취소').click(); true`);
      await js(`Profiles.menu(Profiles.byId('p1'), 300, 150); true`);
      await wait(300);
      await shot('15h-profile-menu-bookmarks');
      await js(`hideMenu(); true`);

      // ---- 터미널 탭 아래 파일 패널 (새 탭 없이) ----
      {
        const tabsBefore = await js(`App.tabs.length`);
        await js(`App.activate(__t1); __t1.toggleFiles(); true`);
        await wait(2500);
        const t1Text = `(() => { const b = __t1.term.buffer.active; let s=''; for (let i=Math.max(0,b.length-15);i<b.length;i++){ s += b.getLine(i).translateToString(true) + '|'; } return s.replace(/[|]+/g,'|'); })()`;
        logs.push('term files: tabs ' + tabsBefore + '->' + await js(`App.tabs.length`) + ' shown=' + await js(`__t1.filesShown`) + ' state=' + await js(`__t1.files.state`) + ' remote=' + await js(`__t1.files.remote.cwd`) + ' btnConnected=' + await js(`__t1.filesBtn.classList.contains('connected')`));
        await js(`__t1.files.remote.go('/deep-proj'); true`);
        await wait(800);
        await js(`__t1.files.termCd(__t1.files.remote.cwd); true`);
        await wait(800);
        logs.push('term files after cd: ' + await js(t1Text));
        await shot('15b2-terminal-files-panel');
        // 파일 패널 툴바를 끌어 위쪽에 놓기 → 자리 바꿈
        const dragTo = (sel, yFrac) => `(() => { const h = ${sel}; const r = h.getBoundingClientRect(); const c = __t1.el.getBoundingClientRect();
          const o = (t, x, y, tgt) => (tgt || document).dispatchEvent(new MouseEvent(t, { clientX: x, clientY: y, button: 0, bubbles: true }));
          o('mousedown', r.left + 20, r.top + 8, h); o('mousemove', c.left + 200, c.top + c.height * ${yFrac}); o('mousemove', c.left + 210, c.top + c.height * ${yFrac} + 2); o('mouseup', 0, 0); return true; })()`;
        await js(dragTo(`__t1.files.el.querySelector('.panel-title')`, 0.2));
        await wait(500);
        const order = `(() => { const a = __t1.box.getBoundingClientRect().top, b = __t1.filesWrap.getBoundingClientRect().top; return (b < a ? 'files-top' : 'files-bottom') + ' pos=' + __t1.filesPos; })()`;
        logs.push('term files drag panel to top: ' + await js(order));
        await shot('15b3-terminal-files-swapped');
        // 터미널 툴바를 끌어 위로 → 원래대로
        await js(dragTo(`__t1.status`, 0.1));
        await wait(500);
        logs.push('term files drag terminal toolbar to top: ' + await js(order));
        // 로컬/원격 위/아래 배치
        await js(`Settings.set('filesLayout', 'v'); true`);
        await wait(500);
        logs.push('files layout v: ' + await js(`(() => { const l = __t1.files.local.el.getBoundingClientRect(), r = __t1.files.remote.el.getBoundingClientRect(); return 'vertical=' + __t1.files.vertical + ' remoteBelow=' + (r.top >= l.bottom - 1) + ' btn=' + __t1.files.layoutBtn.textContent; })()`));
        await js(`App.activate(__f3); true`);
        await wait(500);
        logs.push('files tab layout v: ' + await js(`(() => { const l = __f3.local.el.getBoundingClientRect(), r = __f3.remote.el.getBoundingClientRect(); return 'remoteBelow=' + (r.top >= l.bottom - 1) + ' lh=' + Math.round(l.height) + ' rh=' + Math.round(r.height); })()`));
        await js(`__f3.toggleTerm(true); __f3.setTermPos('top'); true`);
        await wait(600);
        logs.push('files tab term top: ' + await js(`(() => __f3.termWrap.getBoundingClientRect().top < __f3.body.getBoundingClientRect().top)()`));
        await shot('15b4-files-vertical-term-top');
        await js(`__f3.setTermPos('bottom'); __f3.toggleTerm(false); Settings.set('filesLayout', 'h'); App.activate(__t1); true`);
        await wait(500);
        await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'\`', code:'Backquote', ctrlKey:true, bubbles:true})); true`);
        await wait(300);
        logs.push('term files ctrl+` hides keeps session: shown=' + await js(`__t1.filesShown`) + ' state=' + await js(`__t1.files.state`));
      }

      // ---- 좌우 분할 + 동시 입력 ----
      const termTabs = await js(`App.tabs.filter(t=>t.kind==='term' && t.state==='open').length`);
      await js(`(() => { const ts = App.tabs.filter(t=>t.kind==='term' && t.state==='open'); App.activate(ts[0]); App.splitWith(ts[1]); App.setBroadcast([ts[0], ts[1]]); window.__bc = ts; })(); true`);
      await wait(800);
      await js(`__bc[0].term.paste('whoami'); true`);
      await wait(200);
      await js(`__bc[0].term.paste('\\r'); true`);
      await wait(1000);
      const bufOf = (i) => `(() => { const b = __bc[${i}].term.buffer.active; let s=''; for (let k=Math.max(0,b.length-12);k<b.length;k++){ s += b.getLine(k).translateToString(true) + '|'; } return s; })()`;
      logs.push('split: terms=' + termTabs + ' visible=' + await js(`App.tabs.filter(t=>App.isVisible(t)).length`) + ' broadcast both got whoami=' + await js(`[0,1].map(i => { const b = __bc[i].term.buffer.active; let s=''; for (let k=0;k<b.length;k++) s += b.getLine(k).translateToString(true); return s.includes('입력한 명령: whoami'); }).join(',')`));
      await shot('15i-split-broadcast');
      await js(`App.setBroadcast([]); App.unsplit(); true`);
      await wait(300);
      logs.push('unsplit: visible=' + await js(`App.tabs.filter(t=>App.isVisible(t)).length`));

      // 밝은 테마 + 큰 글자
      await js(`Settings.set('theme','light'); Settings.set('uiFontSize', 15); true`);
      await wait(600);
      await shot('16-light-theme-files');
      await js(`App.activate(__t1); true`);
      await wait(500);
      await shot('17-light-theme-terminal');

      // 설정 창
      await js(`Settings.open(); true`);
      await wait(600);
      await shot('18-settings');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='취소').click(); true`);
      await wait(300);
      logs.push('theme after cancel: ' + await js(`document.documentElement.className + ' fs=' + getComputedStyle(document.documentElement).fontSize`));
      await js(`Settings.set('theme','light'); true`);

      // 스크립트 탭: 로컬 cmd 예제 실행 (자동 응답)
      await js(`App.openScripts(); true`);
      await wait(800);
      await js(`(async () => { const t = App.active; const sc = t.items.find(x => x.kind === 'local'); t.select(sc); t.cur.target = 'p1'; t.renderEditor(); t.run(); })(); true`);
      await wait(3500);
      await shot('19-scripts-local');
      logs.push('local out: ' + await js(`(() => { const t = App.active; const b = t.term.buffer.active; let s=''; for (let i=0;i<b.length;i++){ s += b.getLine(i).translateToString(true) + '|'; } return s.replace(/[|]+/g,'|'); })()`));

      // ---- 예약 실행 ----
      const schId = await js(`api.call('scripts:save', { name: '예약 점검', kind: 'remote', content: 'uptime', useDefault: true, responders: [], targets: ['p1'], schedule: { enabled: true, type: 'weekly', time: '09:00', days: [1,3,5], notify: 'never' } }).then(x => x.id)`);
      await js(`App.active.reload(${JSON.stringify(schId)}); true`);
      await wait(800);
      await js(`[...document.querySelectorAll('.sch button')].find(b=>b.textContent.includes('지금 백그라운드'))?.click(); true`);
      await wait(4000);
      logs.push('schedule hist: ' + await js(`[...document.querySelectorAll('.sch-row')].map(r=>r.textContent).join(' / ')`) + ' next=' + await js(`document.querySelector('.sch .muted.small')?.textContent`) + ' listMark=' + await js(`!!document.querySelector('.sc-item .sc-sched')`));
      await js(`document.querySelector('.sch')?.scrollIntoView(); true`);
      await shot('20d-schedule');
      await js(`[...document.querySelectorAll('.sch-row button')][0]?.click(); true`);
      await wait(500);
      logs.push('schedule output: ' + JSON.stringify((await js(`document.querySelector('.sch-pre')?.textContent || ''`)).slice(0, 120)));
      await shot('20e-schedule-output');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='닫기')?.click(); true`);
      await js(`api.call('scripts:delete', ${JSON.stringify(schId)}).then(() => App.active.reload()); true`);
      await wait(500);

      // ---- 스크립트 내보내기 / 가져오기 ----
      await js(`App.active.exportScripts(); true`);
      await wait(500);
      await shot('20a-scripts-export');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent.includes('파일로 저장')).click(); true`);
      await wait(800);
      const scFile = fs.readdirSync(ud).filter((f) => /^save-\d+\.json$/.test(f)).map((f) => path.join(ud, f)).pop();
      logs.push('scripts exported: ' + (scFile ? JSON.parse(fs.readFileSync(scFile, 'utf8')).scripts.length : 'none'));
      await js(`App.active.importScripts(${JSON.stringify(scFile)}); true`);
      await wait(600);
      await shot('20b-scripts-import');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='가져오기').click(); true`);
      await wait(800);
      logs.push('scripts after import: ' + await js(`App.active.items.map(x=>x.name).join(' | ')`));
      const batFile = path.join(ud, '가져올배치.bat');
      fs.writeFileSync(batFile, require('iconv-lite').encode('@echo off\r\necho 가져온 배치\r\n', 'cp949'));
      await js(`App.active.importScripts(${JSON.stringify(batFile)}); true`);
      await wait(600);
      await shot('20c-scripts-import-raw');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='가져오기').click(); true`);
      await wait(800);
      logs.push('raw import content: ' + JSON.stringify(await js(`App.active.cur.content + ' / ' + App.active.cur.interp`)));

      // 원격 스크립트 편집 화면
      await js(`(() => { const t = App.active; t.select(t.items.find(x => x.kind === 'remote')); })(); true`);
      await wait(400);
      await shot('20-scripts-remote');

      // 빠른 연결
      await js(`document.querySelector('#quickConnect').value = 'test@127.0.0.1:2222'; quickConnect('files'); true`);
      await wait(1000);
      // 빠른 연결은 비밀번호를 물어봄 → 입력 후 연결
      await js(`(() => { const i = [...document.querySelectorAll('.modal .pw-field input')].pop(); i.value = '테스트pw'; [...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='연결').click(); })(); true`);
      await wait(2500);
      await shot('21-quick-connect');
      logs.push('quick tab: ' + await js(`App.active.title + ' state=' + App.active.state`));

      // ---- 프로파일 내보내기 / 가져오기 ----
      await js(`Profiles.exportAll(); true`);
      await wait(500);
      await js(`(() => { const b = document.querySelector('.modal .check input'); b.checked = true; b.dispatchEvent(new Event('change')); const ps = document.querySelectorAll('.modal .pw-field input'); ps[0].value = ps[1].value = '내보내기암호'; })(); true`);
      await shot('22a-profiles-export');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent.includes('파일로 저장')).click(); true`);
      await wait(1200);
      const prFile = fs.readdirSync(ud).filter((f) => /^save-\d+\.json$/.test(f)).map((f) => path.join(ud, f)).pop();
      const prData = JSON.parse(fs.readFileSync(prFile, 'utf8'));
      logs.push('profiles exported: ' + prData.profiles.length + ' encrypted=' + !!prData.kdf + ' plain-leak=' + fs.readFileSync(prFile, 'utf8').includes('테스트pw'));
      const before = await js(`State.profiles.length`);
      await js(`Profiles.importFile(${JSON.stringify(prFile)}); true`);
      await wait(700);
      await shot('22b-profiles-import');
      // 틀린 암호 → 창 유지
      await js(`(() => { [...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='전체 선택' || b.textContent.includes('전체'))?.click(); })(); true`);
      await js(`(() => { [...document.querySelectorAll('.modal button')].find(b=>b.textContent==='전체 선택').click(); [...document.querySelectorAll('.modal .radio-row input')][1].click(); document.querySelector('.modal .pw-field input').value = '틀림'; [...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='가져오기').click(); })(); true`);
      await wait(1500);
      logs.push('wrong pw keeps dialog: ' + await js(`!!document.querySelector('.modal-back')`) + ' count=' + await js(`State.profiles.length`));
      await js(`(() => { document.querySelector('.modal .pw-field input').value = '내보내기암호'; [...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='가져오기').click(); })(); true`);
      await wait(2000);
      logs.push('profiles before/after import: ' + before + ' -> ' + await js(`State.profiles.length`));

      // 프로파일 편집 (변환 옵션) — 단일 비밀번호 프로파일
      await js(`Profiles.edit(Profiles.byId('p2')); true`);
      await wait(600);
      await shot('22-profile-edit-single');
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='취소').click(); true`);
      await js(`Settings.set('theme','dark'); Settings.set('uiFontSize', 13); true`);

      // 지정 폴더로 다운로드 + 내용 변환(EUC-KR → UTF-8)
      const tmpDl = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-dl-'));
      const convSrc = path.join(__dirname, 'root-euckr', '변환테스트.txt');
      fs.writeFileSync(convSrc, require('iconv-lite').encode('안녕하세요 변환 테스트\r\n둘째 줄', 'euc-kr'));
      await js(`Settings.set('downloadMode','fixed'); Settings.set('downloadDir', ${JSON.stringify(tmpDl)}); true`);
      await js(`App.activate(__f1); __f1.convOn = true; __f1.conv.remote = 'euc-kr'; __f1.conv.local = 'utf8'; __f1.drawConv(); __f1.remote.go('/'); true`);
      await wait(1200);
      await js(`__f1.remote.selectByPath('/변환테스트.txt'); __f1.remote.transferSelected(); true`);
      await wait(2500);
      await shot('23-download-converted');
      const got = fs.existsSync(path.join(tmpDl, '변환테스트.txt')) ? fs.readFileSync(path.join(tmpDl, '변환테스트.txt')).toString('utf8') : '(없음)';
      logs.push('converted download: ' + JSON.stringify(got));
      await js(`Settings.set('downloadMode','pane'); true`);
      fs.rmSync(tmpDl, { recursive: true, force: true });
      fs.rmSync(convSrc, { force: true });

      // ---- 탭 부가 기능 ----
      const names = `App.tabs.map(t => (t.pinned ? '*' : '') + t.title).join(' | ')`;
      logs.push('tabs before: ' + await js(names));
      await js(`App.togglePin(App.tabs[3]); App.moveTab(App.tabs[App.tabs.length-1], App.tabs[2], false); true`);
      logs.push('tabs pin+move: ' + await js(names) + ' dom-order-ok=' + await js(`[...document.querySelectorAll('#tabbar .tab')].every((b,i)=>b===App.tabs[i].btn)`));
      await js(`(() => { const t = App.tabs[2]; const r = t.btn.getBoundingClientRect(); App.tabMenu(t, {clientX:r.left+20, clientY:r.bottom}); })(); true`);
      await wait(400);
      await shot('24-tab-menu');
      await js(`hideMenu(); true`);
      // 오른쪽 탭 모두 닫기 (연결된 터미널 있으면 한 번만 확인)
      const n0 = await js(`App.tabs.length`);
      await js(`App.closeTabs(App.tabs.slice(3)); true`);
      await wait(500);
      logs.push('confirm once: ' + await js(`document.querySelectorAll('.modal-back').length`));
      await js(`[...document.querySelectorAll('.modal-btns button')].find(b=>b.textContent==='닫기')?.click(); true`);
      await wait(1500);
      logs.push('close right: ' + n0 + ' -> ' + await js(`App.tabs.length`) + ' : ' + await js(names));
      await js(`App.reopenClosed(); true`);
      await wait(1500);
      logs.push('reopened: ' + await js(`App.tabs.length`) + ' last=' + await js(`App.tabs[App.tabs.length-1].title`));
      await js(`App.tabList({ target: document.querySelector('#btnTabList') }); true`);
      await wait(300);
      await shot('25-tab-list');
      await js(`hideMenu(); true`);

      const errs = await js(`JSON.stringify(window.__errors || [])`);
      fs.writeFileSync(path.join(OUT, 'console.txt'), logs.join('\n') + '\nwindow errors: ' + errs);
      fs.rmSync(tmpLocal, { recursive: true, force: true });
      // 테스트 서버 폴더 원상복구
      for (const x of ['올릴폴더', '단일파일.txt']) fs.rmSync(path.join(__dirname, 'root-euckr', '한글폴더', x), { recursive: true, force: true });
      fs.rmSync(DEEP, { recursive: true, force: true });
    } catch (e) {
      let errs = '';
      try { errs = await win.webContents.executeJavaScript(`JSON.stringify(window.__errors || [])`); } catch (_) {}
      fs.writeFileSync(path.join(OUT, 'console.txt'), logs.join('\n') + '\nGUI TEST ERROR: ' + e.stack + '\nwindow errors: ' + errs);
    }
    win.destroy();
    app.exit(0);
  });
  win.webContents.on('dom-ready', () => {
    win.webContents.executeJavaScript(`window.__errors=[];window.addEventListener('error',e=>__errors.push(e.message+' @'+e.filename+':'+e.lineno));window.addEventListener('unhandledrejection',e=>__errors.push('rejection: '+(e.reason&&e.reason.message||e.reason)));true`);
  });
});

require('../src/main/main.js');
