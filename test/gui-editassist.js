'use strict';
/**
 * GUI 점검: 내장 편집기의 편한 기능. 자동 완성, 같은 단어 고르기·바꾸기, 만든 곳·쓰인 곳(다른 파일까지), 줄 편집, 선택 넓히기, 접기,
 *          Shift 두 번 통합 검색, 실행하고 오류 줄로 가기, 임시 보관, 켜고 끄기, 단축키 바꾸기.
 *   npx electron test/gui-editassist.js <출력폴더>        시험 서버(2561)를 스스로 띄운다
 */
const { dialog } = require('electron');
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('editassist', { timeout: 120000 });
const { ud, mk } = T;
const PORT = 2561, root = mk('root'), local = mk('local');
const put = (n, b) => { fs.mkdirSync(path.dirname(path.join(root, n)), { recursive: true }); fs.writeFileSync(path.join(root, n), b); }, get = (n) => fs.readFileSync(path.join(root, n), 'utf8');
const JAVA = `package app;

public class Main {
    private int userCount = 0;

    public int getUserCount() {
        return userCount;
    }

    public void add(String name) {
        // userCount 를 늘린다
        userCount = userCount + 1;
        System.out.println("userCount: " + userCount);
        Helper.hello(name.trim());
    }
}
`;
put('proj/app/Main.java', JAVA);
put('proj/app/Helper.java', 'package app;\n\npublic class Helper {\n    static void hello(String s) {\n        System.out.println(s);\n    }\n}\n');
put('proj/app/calc.c', '#include <stdio.h>\nint total;\nint main(void) {\n  int n = 1;\n  total = n + 2 * 3;\n  printf("%d", n + 2 * 3);\n  return 0;\n}\n');
put('proj/app/db.pc', '#include <stdio.h>\nint main(void)\n{\n  EXEC SQL SELECT name INTO :userName FROM emp WHERE id = 1;\n  return 0;\n}\n');
put('proj/app/run.sh', '#!/bin/bash\necho "run.sh: line 3: 이런 오류"\necho 끝\n');
put('proj/app/a.json', '{"b":1,"big":12345678901234567890,"list":[1,2]}');
put('proj/app/app.properties', 'db.name=x\ndb.port=1\n');
startServer(PORT, 'utf8', root, {});
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '시험 서버', group: '', protocol: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', encoding: 'utf8', localDir: local, remoteDir: '/proj/app', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64') }] }));
dialog.showMessageBoxSync = () => 1;

T.run(async ({ win, js, until, quiet, sleep, key, type, btn, title, body, toasts, clear, shot, check, wait }) => {
  const J = JSON.stringify, A = 'App.active', cm = `${A}.cm`;
  const files = `App.tabs.find(t => t.kind === 'term')?.dock.files`;
  const open = async (n) => { await js(`Editors.openAt('a', '/proj/app/${n}').then(() => true)`); const ok = await until(`${A}.kind === 'edit' && ${A}.name === ${J(n)}`, 6000); await quiet(); return ok; };
  const at = async (l, c) => { await js(`${cm}.setCursor(${l}, ${c}); ${cm}.focus(); true`); await quiet(); };
  /** 글자 s 가 n 번째로 나오는 곳에 커서 */
  const on = async (s, n = 0, off = 0) => { await js(`(() => { const c = ${cm}.getSearchCursor(${J(s)}); for (let i = 0; i <= ${n}; i++) c.findNext(); const p = c.from(); ${cm}.setCursor(p.line, p.ch + ${off}); ${cm}.focus(); return true; })()`); await quiet(); };
  const val = () => js(`${cm}.getValue()`), line = () => js(`${cm}.getCursor().line`), sel = () => js(`${cm}.getSelection()`), sels = () => js(`${cm}.listSelections().length`);
  const reset = async (s) => { await js(`${cm}.setValue(${s === undefined ? A + '.savedText' : J(s)}); true`); await quiet(); };
  const hints = () => js(`[...document.querySelectorAll('.CodeMirror-hints .hint-word')].map(x => x.textContent)`);
  const items = () => js(`[...document.querySelectorAll('.lp-item .qo-name')].map(x => x.textContent)`);
  const modalUp = () => until(`document.querySelector('.modal-back')`, 4000), modalGone = () => until(`!document.querySelector('.modal-back')`, 4000);
  const CA = ['control', 'alt'], CS = ['control', 'shift'];
  const setIn = async (s) => { await js(`(() => { const i = document.querySelector('.modal-back:last-child .qo-input'); i.focus(); i.value = ${J(s)}; i.dispatchEvent(new Event('input')); return true; })()`); await quiet(); };
  const shift2 = async () => { await key('Shift', ['shift']); await key('Shift', ['shift']); };
  await js(`App.openServer(Profiles.byId('a'), 'both'); true`);
  check('서버 연결', await until(`${files}?.state === 'open' && ${files}.remote.cwd === '/proj/app'`));

  /* ---- 색, 자동 완성 ---- */
  await open('db.pc');
  const tok = (l, w) => js(`(() => { const s = ${cm}.getLine(${l}); return ${cm}.getTokenTypeAt({ line: ${l}, ch: s.indexOf(${J(w)}) + 1 }) || ''; })()`);
  check('.pc: C 와 EXEC SQL 이 모두 색칠됨', await js(`${A}.label`) === 'Pro*C' && /keyword/.test(await tok(3, 'SELECT')) && /variable-2/.test(await tok(3, ':userName')) && /type/.test(await tok(1, 'int')) && /keyword/.test(await tok(4, 'return')), [await tok(3, 'SELECT'), await tok(3, ':userName'), await tok(1, 'int'), await tok(4, 'return')]);
  await open('Main.java');
  await at(13, 34); await key('Return'); await type('userC');
  let h = await hints();
  check('자동 완성: 치면 이 파일의 이름이 나옴', h[0] === 'userCount' && h.includes('getUserCount') === false, h);
  await key('Tab'); check('자동 완성: Tab 으로 넣음', /\n {8}userCount\n/.test(await val()), await val());
  await key('Return'); await type('guc'); h = await hints(); check('자동 완성: 머리글자로도 찾음', h.includes('getUserCount'), h);
  await key('Escape'); check('자동 완성: Esc 는 목록만 닫음', !(await hints()).length && /guc/.test(await val()));
  await key('Return'); await type('sout'); await key('Tab'); await type('7'); check('코드 틀: sout, 커서는 괄호 안', /System\.out\.println\(7\);/.test(await val()), await val());
  await reset(); await on('// userCount', 0, 3); await type('us'); check('자동 완성: 주석에서는 저절로 뜨지 않음', !(await hints()).length);
  await reset(); await open('app.properties'); await at(1, 9); await key('Return'); await type('db'); h = await hints(); await key('Return');
  check('설정 파일: 목록이 떠 있어도 Enter 는 줄바꿈', await js(`${cm}.lineCount()`) === 5 && (await val()).includes('\ndb\n'), [h, await val()]);
  await reset(); await at(2, 0); await key('Space', ['control']); check('Ctrl+Space 로 목록 열기', (await hints()).length > 0); await key('Escape');

  /* ---- 같은 단어, 이름 바꾸기 ---- */
  await open('Main.java'); await on('userCount', 0, 2);
  await until(`${A}.sameWord === 'userCount'`, 2000); check('같은 단어 표시', await js(`document.querySelectorAll('.tabview:not(.hidden) .cm-same-word, .edit-view .cm-same-word').length`) >= 5);
  await key('J', ['alt']); await key('J', ['alt']); await key('J', ['alt']); check('Alt+J: 하나씩 더 고르기', await sels() === 3, await sels());
  await key('J', ['alt', 'shift']); check('Alt+Shift+J: 마지막 것 빼기', await sels() === 2); await type('cnt');
  check('고른 것만 함께 바뀜', (await val()).match(/\bcnt\b/g).length === 2 && /userCount = userCount/.test(await val()), await val());
  await key('Z', ['control']); check('되돌리기 한 번에', !/\bcnt/.test(await val()));
  await on('userCount', 0, 2); await key('J', ['control', 'alt', 'shift']); check('Ctrl+Alt+Shift+J: 모두 고르기 (getUserCount 는 빼고)', await sels() === 7, await sels()); await key('Escape');
  await on('userCount', 0, 2); await key('F6', ['shift']); await modalUp();
  check('이름 바꾸기: 몇 곳인지, 주석·문자열은 기본으로 빼고', /7곳 가운데 5곳/.test(await body()) && /주석·문자열 안의 2곳/.test(await body()), await body());
  await js(`(() => { const i = document.querySelector('.modal input.mono'); i.value = 'total'; i.dispatchEvent(new Event('input')); return true; })()`); await shot('01-rename'); await btn('바꾸기'); await modalGone();
  let v = await val(); check('이름 바꾸기 결과', (v.match(/\btotal\b/g) || []).length === 5 && v.includes('// userCount 를') && v.includes('"userCount: "') && v.includes('getUserCount'), v);
  await key('Z', ['control']); check('이름 바꾸기도 한 번에 되돌림', await val() === JAVA);

  /* ---- 만든 곳, 쓰인 곳, 이동 ---- */
  await on('return userCount', 0, 9); await key('B', ['control']); check('Ctrl+B: 이 파일에서 만든 곳으로', await line() === 3 && await sel() === 'userCount', [await line(), await sel()]);
  await key('Left', CA); check('Ctrl+Alt+←: 떠난 자리로', await line() === 6, await line()); await key('Right', CA); check('Ctrl+Alt+→: 다시 앞으로', await line() === 3, await line());
  await on('hello(', 0, 2); await key('B', ['control']); check('다른 파일에서 만든 곳을 찾아 바로 열기', await until(`${A}.name === 'Helper.java' && ${cm}.getCursor().line === 3`, 8000), [await js(`${A}.name`), await line(), await toasts(), await items()]);
  if (await title()) { await key('Escape'); await modalGone(); }
  await open('Main.java'); await on('userCount', 0, 1); await key('F7', ['alt']); await modalUp(); check('Alt+F7: 쓰인 곳 목록', /이 파일 7곳/.test(await title()) && (await items()).length === 5, [await title(), await items()]); await btn('서버의 다른 파일에서도 찾기'); await until(`/쓰인 곳/.test(document.querySelector('.modal-title')?.textContent || '')`, 6000);
  check('다른 파일에 없으면 그렇게 알려 주고 위 폴더를 권함', /다른 파일에는 없습니다/.test(await body()) && await js(`document.querySelector('.modal-btns').textContent.includes('한 단계 위(/proj)')`), await body()); await key('Escape'); await modalGone();
  await key('F12', ['control']); await modalUp(); check('Ctrl+F12: 파일 구조', (await items()).join().includes('getUserCount'), await items()); check('Ctrl+F12 가 개발자 도구를 열지 않음', !win.webContents.isDevToolsOpened()); await setIn('add'); await key('Return'); await modalGone(); check('구조에서 고르면 그 줄로', await line() === 9, await line());
  await key('Up', ['alt']); check('Alt+↑: 이전 함수', await line() === 5, await line());
  await key('E', ['control']); await modalUp(); check('Ctrl+E: 최근 파일', (await items()).includes('Helper.java') && !(await items()).includes('Main.java'), await items()); await key('Escape'); await modalGone();

  /* ---- 줄 편집, 선택, 접기, 변수로 뽑기, 정렬 ---- */
  await reset('one\ntwo\nthree\n'); await at(0, 1); await key('D', ['control']); check('Ctrl+D: 줄 복제', await val() === 'one\none\ntwo\nthree\n', await val());
  await key('Down', ['alt', 'shift']); check('Alt+Shift+↓: 줄 옮기기', await val() === 'one\ntwo\none\nthree\n', await val());
  await key('K', CS); check('줄 삭제', await val() === 'one\ntwo\nthree\n', await val());
  await at(0, 0); await key('J', CS); check('줄 합치기', await val() === 'one two\nthree\n', await val());
  await key('/', ['control']); check('Ctrl+/: 줄 주석', (await val()).startsWith('// one two\n'), await val()); await key('/', ['control']); check('한 번 더: 주석 풀기', (await val()).startsWith('one two\n'), await val());
  await at(0, 1); await key('U', CS); check('대소문자', (await val()).startsWith('ONE two'), await val());
  await reset(); await on('name.trim', 0, 1); const grown = []; for (let i = 0; i < 4; i++) { await key('Right', ['alt', 'shift']); grown.push(await sel()); }
  check('선택 넓히기: 낱말 → 괄호 안 → 괄호까지 …', grown[0] === 'name' && grown[1] === 'name.trim()' && grown[2] === '(name.trim())', grown); await key('Left', ['alt', 'shift']); await key('Left', ['alt', 'shift']); check('선택 좁히기', await sel() === 'name.trim()', await sel());
  await on('return userCount', 0, 1); await key('-', ['control']); check('Ctrl+-: 접기', await js(`document.querySelectorAll('.edit-view .CodeMirror-foldmarker').length`) === 1); await key('=', ['control']); check('Ctrl+=: 펼치기', await js(`document.querySelectorAll('.edit-view .CodeMirror-foldmarker').length`) === 0);
  await open('calc.c'); await js(`${cm}.setSelection({ line: 4, ch: 10 }, { line: 4, ch: 19 }); ${cm}.focus(); true`); await key('V', CA); await modalUp(); check('변수로 뽑기: 타입 짐작, 같은 식 2곳', /같은 식 2곳/.test(await body()) && await js(`document.querySelector('.modal input.mono').value`) === 'int', await body());
  await btn('뽑기'); await modalGone(); v = await val(); check('변수로 뽑기 결과', v.includes('  int value = n + 2 * 3;\n  total = value;\n  printf("%d", value);'), v); await reset();
  await open('a.json'); await key('L', CA); v = await val(); check('JSON 정렬: 큰 수는 그대로', /\n\s+"big": 12345678901234567890,\n/.test(v), v); await reset();

  /* ---- Shift 두 번 ---- */
  await open('Main.java'); await on('userCount', 0, 2); await shift2(); check('Shift 두 번: 통합 검색', await modalUp() && await title() === '통합 검색', await title());
  await setIn('리팩토링'); let l = await items(); check('"리팩토링" 을 치면 할 수 있는 일이 단축키와 함께', l.some((x) => x.includes('이름 한꺼번에')) && l.some((x) => x.includes('변수로 뽑기')) && await js(`[...document.querySelectorAll('.lp-item kbd')].some(k => k.textContent.includes('F6'))`), l); await shot('02-everywhere');
  await setIn('이름 한꺼번에'); await key('Return'); check('고르면 커서 자리에서 바로 실행', await until(`/이름 한꺼번에 바꾸기 — userCount/.test(document.querySelector('.modal-title')?.textContent || '')`, 3000), await title()); await key('Escape'); await modalGone();
  await shift2(); await modalUp(); await setIn('helper'); check('파일 이름으로도 찾음', await until(`[...document.querySelectorAll('.lp-item .qo-path')].some(x => x.textContent.includes('Helper.java'))`, 6000), await items()); await key('Return'); check('고르면 그 파일이 열림', await until(`${A}.name === 'Helper.java' && !document.querySelector('.modal-back')`, 5000));
  await js(`document.querySelectorAll('.modal-back').length`); await shift2(); await modalUp(); await setIn('시험 서버'); check('서버도 찾음', (await items()).includes('시험 서버'), await items()); await setIn('괄호 짝'); check('설정을 켜고 끌 수 있음', (await items()).some((x) => x.includes('괄호 짝')), await items()); await key('Return'); check('목록에서 바로 끄기 (창은 그대로)', await js(`Settings.get('editorBrackets')`) === false && await title() === '통합 검색'); await key('Return'); check('다시 켜기', await js(`Settings.get('editorBrackets')`) === true); await key('Escape'); await modalGone();
  await key('Shift', ['shift']); await key('A', ['shift']); await key('Shift', ['shift']); await sleep(50); check('사이에 다른 키를 치면 열리지 않음', !(await title())); await reset();
  await open('Main.java'); await on('userCount', 0, 2); await key('T', ['control', 'alt', 'shift']); await modalUp(); l = await items(); check('리팩토링 메뉴: 할 수 있는 것만', l.some((x) => x.includes('이름 한꺼번에')) && !l.some((x) => x.includes('JSON')), l); await key('Escape'); await modalGone();

  /* ---- 실행 ---- */
  await open('run.sh'); await key('F10', ['shift']); check('실행: 처음에는 명령을 보여 주기만 함', await js(`!${A}.runEl.classList.contains('hidden') && /^bash -n /.test(${A}.runIn.value) && !${A}.runOut.children.length`), await js(`${A}.runIn && ${A}.runIn.value`));
  await js(`${cm}.replaceRange('# 고침\\n', { line: 1, ch: 0 }); ${A}.runIn.value = 'sh ./run.sh; echo "run.sh:1: error: 틀림"; exit 2'; ${A}.runIn.focus(); true`); await key('Return'); if (await until(`document.querySelector('.modal-back')`, 3000)) await js(`document.querySelector('.modal-btns .primary').click(); true`);
  check('실행: 저장한 뒤 결과와 종료 코드', await until(`/종료 코드 2/.test(${A}.runState.textContent)`, 30000) && get('proj/app/run.sh').includes('# 고침'), await js(`[${A}.runState.textContent, ${A}.runOut.textContent]`)); await shot('03-run', { see: [], mask: ['.ed-run-state'] });
  check('오류 줄 표시', await js(`${A}.errs.length`) >= 2 && await js(`${A}.el.querySelectorAll('.ed-err').length`) >= 1, await js(`${A}.errs.map(e => [e.path, e.line, e.bad])`));
  await at(3, 0); await js(`[...${A}.runOut.querySelectorAll('.run-line.bad')].find(x => x.textContent.includes('틀림')).click(); true`); await quiet(); check('오류를 누르면 그 줄로', await line() === 0, await line()); await at(2, 0); await key('F2'); check('F2: 다음 오류', await line() === 2 || await line() === 3, await line());
  await key('F10', ['shift']); check('한 번 실행한 명령은 단축키로 바로', await until(`${A}.runOut.textContent.includes('틀림') && !${A}.runId`, 30000)); await js(`${A}.closeRun(); true`); check('닫으면 오류 표시도 사라짐', await js(`${A}.el.querySelectorAll('.ed-err').length`) === 0);

  /* ---- 임시 보관 ---- */
  await open('calc.c'); await js(`${cm}.replaceRange('// 고치던 것\\n', { line: 0, ch: 0 }); true`); check('임시 보관: 고치면 저절로', await wait(() => js(`api.call('draft:get', 'a', '/proj/app/calc.c').then(d => !!d && d.text.includes('고치던 것'))`), 4000));
  await js(`{ const t = ${A}; t.onClose = ((f) => function () { Drafts.forget(this); this.cm.closeHint(); Editors.tabs.delete(this.key); return api.call('editor:close', this.key).then(() => true); })(t.onClose); App.closeTab(t, { noConfirm: true }); } true`); await quiet(); // 갑자기 꺼진 것처럼
  js(`Editors.openAt('a', '/proj/app/calc.c'); true`); await modalUp(); check('다시 열면 되살릴지 물어봄', await title() === '고치던 내용이 있습니다', await title()); await btn('되살리기'); check('되살리기: 저장 안 된 상태로', (await val()).startsWith('// 고치던 것') && await js(`${A}.dirty`) && !get('proj/app/calc.c').includes('고치던'));
  await js(`${cm}.undo(); true`); await quiet(); check('서버와 같아지면 보관한 것을 지움', await wait(async () => !(await js(`api.call('draft:list')`)).some((d) => d.name === 'calc.c'), 3000));

  /* ---- 켜고 끄기, 키 바꾸기 ---- */
  js(`Settings.open(); true`); await modalUp(); await js(`[...document.querySelectorAll('.set-tabs button')].find(b => b.textContent === '편집기').click(); true`); await quiet(); await shot('04-settings');
  await js(`for (const c of document.querySelectorAll('.set-page:not(.hidden) input[type=checkbox]')) if (c.checked) c.click(); [...document.querySelectorAll('.set-page:not(.hidden) .seg button')].find(b => b.textContent === 'IntelliJ 그대로').click(); true`); await btn('저장'); await modalGone();
  await open('Main.java'); check('모두 끄면: 색·접기 없음', await js(`${cm}.getOption('mode')`) === null && !(await js(`${cm}.getOption('foldGutter')`)) && !(await js(`${cm}.getOption('matchBrackets')`)));
  await reset(); await at(13, 34); await key('Return'); await type('userC'); check('모두 끄면: 저절로 뜨지 않음', !(await hints()).length); await shift2(); await sleep(50); check('모두 끄면: Shift 두 번도', !(await title())); check('끄면 보관한 것도 지움', !(await js(`api.call('draft:list')`)).length);
  await reset(); await on('userCount', 0, 2); await key('W', ['control']); check('IntelliJ 방식: Ctrl+W 는 선택 넓히기 (탭은 그대로)', await sel() === 'userCount' && await js(`${A}.name`) === 'Main.java', await sel()); await at(0, 0); await key('Y', ['control']); check('IntelliJ 방식: Ctrl+Y 는 줄 삭제', !(await val()).startsWith('package')); await reset();
  await js(`Keys.set('edit.dup', ['Ctrl+Q']); true`); await at(0, 0); await key('D', ['control']); check('키를 바꾸면 옛 키는 아무 일도 안 함', await val() === JAVA); await key('Q', ['control']); check('바꾼 키로 동작', (await val()).startsWith('package app;\npackage app;')); await reset();
  await js(`for (const k of EDITOR_SETTINGS) Settings.set(k, Settings.defaults[k]); Settings.set('keys', {}); Settings.set('theme', 'light'); true`); await open('Main.java'); await on('userCount', 0, 9); await until(`${A}.sameWord === 'userCount'`, 2000); await at(13, 34); await key('Return'); await type('userC'); check('다시 켜면: 자동 완성도 다시', (await hints())[0] === 'userCount', [(await val()).slice(-60), await hints()]); await shot('05-light'); await key('Escape'); await reset();
});
