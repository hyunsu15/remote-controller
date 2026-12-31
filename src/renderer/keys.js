'use strict';
/*
 * 단축키: 기본값 + 사용자 지정(설정 'keys': {id: ['Ctrl+N', …]})
 * 키 이름은 e.code 기준이라 한글 입력 상태에서도 같은 키로 동작한다.
 */
const KEY_ACTIONS = [
  // 전체
  { id: 'app.help', group: '전체', label: '도움말 / 단축키 (이 창)', keys: ['F1'] },
  { id: 'app.newServer', group: '전체', label: '서버 추가', keys: ['Ctrl+N'], term: true },
  { id: 'app.closeTab', group: '전체', label: '탭 닫기', keys: ['Ctrl+W', 'Ctrl+F4'], term: true },
  { id: 'app.nextTab', group: '전체', label: '다음 탭', keys: ['Ctrl+Tab', 'Ctrl+PageDown'] },
  { id: 'app.prevTab', group: '전체', label: '이전 탭', keys: ['Ctrl+Shift+Tab', 'Ctrl+PageUp'] },
  { id: 'app.reopenTab', group: '전체', label: '닫은 탭 다시 열기', keys: ['Ctrl+Shift+T'] },
  { id: 'app.searchServer', group: '전체', label: '서버 목록 검색', keys: ['Ctrl+Shift+P'] },
  { id: 'app.split', group: '전체', label: '좌우 분할 / 분할 해제 (💻 내 PC 탭에서는 터미널 나란히)', keys: ['Ctrl+\\'], term: true },
  { id: 'app.togglePanel', group: '전체', label: '터미널 ↔ 파일 패널 켜기/끄기', keys: ['Ctrl+`'] },
  { id: 'app.localFiles', group: '전체', label: '💻 내 PC 파일·터미널 열기', keys: ['Ctrl+Shift+E'] },
  { id: 'app.newTerm', group: '전체', label: '새 터미널 (지금 탭 안에)', keys: ['Ctrl+Shift+`'] },
  { id: 'app.reconnect', group: '전체', label: '다시 연결 (지금 탭)', keys: ['Ctrl+Shift+R'] },
  { id: 'app.everywhere', group: '전체', label: '통합 검색: 기능·파일·서버·설정 (Shift 두 번으로도)', keys: ['Ctrl+Shift+A'] },
  { id: 'app.procs', group: '전체', label: '서버에서 실행 중인 스크립트 보기·멈추기', keys: ['Ctrl+Shift+Y'], alias: '프로세스 ps kill 배치 sh 멈추기 중복 process running' },
  // 파일 관리자
  { id: 'files.newFile', group: '파일 관리자', label: '새 파일', keys: ['Shift+F7'] },
  { id: 'files.newFolder', group: '파일 관리자', label: '새 폴더', keys: ['F7'] },
  { id: 'files.rename', group: '파일 관리자', label: '이름 바꾸기', keys: ['F2'] },
  { id: 'files.delete', group: '파일 관리자', label: '삭제 (내 PC는 휴지통)', keys: ['Delete'] },
  { id: 'files.refresh', group: '파일 관리자', label: '새로고침', keys: ['F5'] },
  { id: 'files.transfer', group: '파일 관리자', label: '업로드 / 다운로드 (반대쪽 패널로)', keys: ['F6'] },
  { id: 'local.cut', group: '파일 관리자', label: '잘라 두기 (붙여넣으면 옮겨짐)', keys: ['Ctrl+X'] },
  { id: 'local.copy', group: '파일 관리자', label: '복사해 두기', keys: ['Ctrl+C'] },
  { id: 'local.paste', group: '파일 관리자', label: '지금 폴더에 붙여넣기 (같은 서버 안 / 내 PC 안)', keys: ['Ctrl+V'] },
  { id: 'local.undo', group: '파일 관리자', label: '되돌리기 (마지막으로 한 옮기기·이름 바꾸기·압축 풀기, 서버는 삭제도, 내 PC 는 복사도)', keys: ['Ctrl+Z'] },
  { id: 'files.preview', group: '파일 관리자', label: '미리보기', keys: ['Space', 'F3'] },
  { id: 'files.quickOpen', group: '파일 관리자', label: '이름으로 찾기 (하위 폴더까지)', keys: ['Ctrl+P'] },
  { id: 'files.grep', group: '파일 관리자', label: '내용으로 찾기 (하위 폴더까지)', keys: ['Ctrl+Shift+F'] },
  { id: 'files.editPath', group: '파일 관리자', label: '경로 직접 입력', keys: ['Ctrl+L', 'Alt+D'] },
  { id: 'files.filter', group: '파일 관리자', label: '이 폴더에서 찾기 칸으로', keys: ['Ctrl+F'] },
  { id: 'files.selectAll', group: '파일 관리자', label: '모두 선택', keys: ['Ctrl+A'] },
  { id: 'files.up', group: '파일 관리자', label: '상위 폴더', keys: ['Backspace', 'Alt+ArrowUp'] },
  { id: 'files.back', group: '파일 관리자', label: '뒤로', keys: ['Alt+ArrowLeft'] },
  { id: 'files.forward', group: '파일 관리자', label: '앞으로', keys: ['Alt+ArrowRight'] },
  { id: 'files.otherPane', group: '파일 관리자', label: '반대쪽 패널로 이동', keys: ['Tab'] },
  // 내 PC 파일
  { id: 'local.move', group: '내 PC 파일', label: '반대쪽 패널로 이동 (복사는 F6)', keys: ['Shift+F6'] },
  // 내장 편집기 (하는 일은 editassist.js 의 EDIT_RUN). alias: 통합 검색에서 함께 찾는 말
  { id: 'edit.save', group: '내장 편집기', label: '저장 (서버에 올리기)', keys: ['Ctrl+S'], alias: 'save' },
  { id: 'edit.undo', group: '내장 편집기', label: '되돌리기', keys: ['Ctrl+Z'], alias: 'undo 실행 취소' },
  { id: 'edit.redo', group: '내장 편집기', label: '다시 하기', keys: ['Ctrl+Y', 'Ctrl+Shift+Z'], alias: 'redo' },
  { id: 'edit.find', group: '내장 편집기', label: '찾기', keys: ['Ctrl+F'], alias: 'find 검색' },
  { id: 'edit.replace', group: '내장 편집기', label: '찾아서 바꾸기', keys: ['Ctrl+H', 'Ctrl+R'], alias: 'replace 치환 변환' },
  { id: 'edit.findNext', group: '내장 편집기', label: '다음 찾기', keys: ['F3'], alias: 'find next' },
  { id: 'edit.findPrev', group: '내장 편집기', label: '이전 찾기', keys: ['Shift+F3'], alias: 'find previous' },
  { id: 'edit.gotoLine', group: '내장 편집기', label: '줄 번호로 가기', keys: ['Ctrl+G'], alias: 'go to line' },
  { id: 'edit.complete', group: '내장 편집기', label: '자동 완성 목록 열기', keys: ['Ctrl+Space'], alias: 'completion 코드 완성' },
  { id: 'edit.refactor', group: '내장 편집기', label: '리팩토링 메뉴 (여기서 할 수 있는 것)', keys: ['Ctrl+Alt+Shift+T'], alias: '리팩터링 refactor this' },
  { id: 'edit.rename', group: '내장 편집기', label: '이름 한꺼번에 바꾸기 (바꿀 곳 고르기)', keys: ['Shift+F6'], alias: '리팩토링 리팩터링 refactor rename 변수명 함수명 단어 변경 일괄 변환' },
  { id: 'edit.nextSame', group: '내장 편집기', label: '같은 단어 하나 더 고르기 (동시에 고치기)', keys: ['Alt+J'], alias: '리팩토링 다중 커서 멀티 커서 multi caret next occurrence 하나 변환' },
  { id: 'edit.unselSame', group: '내장 편집기', label: '마지막에 고른 것 빼기', keys: ['Alt+Shift+J'], alias: 'unselect occurrence 다중 커서' },
  { id: 'edit.allSame', group: '내장 편집기', label: '같은 단어 모두 고르기 (동시에 고치기)', keys: ['Ctrl+Alt+Shift+J'], alias: '리팩토링 다중 커서 멀티 커서 select all occurrences 일괄 변환' },
  { id: 'edit.extractVar', group: '내장 편집기', label: '변수로 뽑기', keys: ['Ctrl+Alt+V'], alias: '리팩토링 리팩터링 refactor extract introduce variable 추출' },
  { id: 'edit.format', group: '내장 편집기', label: '들여쓰기 정렬 (JSON·XML)', keys: ['Ctrl+Alt+L'], alias: 'reformat code 포맷 정리' },
  { id: 'edit.decl', group: '내장 편집기', label: '만든 곳(선언)으로 가기 (Ctrl+클릭으로도)', keys: ['Ctrl+B'], alias: 'declaration definition 정의' },
  { id: 'edit.usages', group: '내장 편집기', label: '쓰인 곳 찾기', keys: ['Alt+F7'], alias: '리팩토링 find usages 사용처 참조' },
  { id: 'edit.structure', group: '내장 편집기', label: '파일 구조 (함수 목록)', keys: ['Ctrl+F12'], alias: 'structure outline 메서드 클래스' },
  { id: 'edit.recent', group: '내장 편집기', label: '최근 연 파일', keys: ['Ctrl+E'], alias: 'recent files' },
  { id: 'edit.findInFiles', group: '내장 편집기', label: '서버의 다른 파일에서 내용으로 찾기', keys: ['Ctrl+Shift+F'], alias: 'find in files 전체 검색' },
  { id: 'edit.back', group: '내장 편집기', label: '이전 위치로', keys: ['Ctrl+Alt+ArrowLeft'], alias: 'back 뒤로' },
  { id: 'edit.forward', group: '내장 편집기', label: '다음 위치로', keys: ['Ctrl+Alt+ArrowRight'], alias: 'forward 앞으로' },
  { id: 'edit.prevFn', group: '내장 편집기', label: '이전 함수로', keys: ['Alt+ArrowUp'], alias: 'previous method' },
  { id: 'edit.nextFn', group: '내장 편집기', label: '다음 함수로', keys: ['Alt+ArrowDown'], alias: 'next method' },
  { id: 'edit.dup', group: '내장 편집기', label: '줄 복제', keys: ['Ctrl+D'], alias: 'duplicate line 복사' },
  { id: 'edit.deleteLine', group: '내장 편집기', label: '줄 삭제', keys: ['Ctrl+Shift+K'], alias: 'delete line 지우기' },
  { id: 'edit.lineUp', group: '내장 편집기', label: '줄 위로 옮기기', keys: ['Alt+Shift+ArrowUp', 'Ctrl+Shift+ArrowUp'], alias: 'move line up' },
  { id: 'edit.lineDown', group: '내장 편집기', label: '줄 아래로 옮기기', keys: ['Alt+Shift+ArrowDown', 'Ctrl+Shift+ArrowDown'], alias: 'move line down' },
  { id: 'edit.join', group: '내장 편집기', label: '아래 줄과 합치기', keys: ['Ctrl+Shift+J'], alias: 'join lines' },
  { id: 'edit.lineBelow', group: '내장 편집기', label: '아래에 새 줄', keys: ['Shift+Enter'], alias: 'start new line' },
  { id: 'edit.lineAbove', group: '내장 편집기', label: '위에 새 줄', keys: ['Ctrl+Alt+Enter'], alias: 'start new line before' },
  { id: 'edit.comment', group: '내장 편집기', label: '줄 주석 켜고 끄기', keys: ['Ctrl+/'], alias: 'line comment' },
  { id: 'edit.blockComment', group: '내장 편집기', label: '블록 주석 켜고 끄기', keys: ['Ctrl+Shift+/'], alias: 'block comment' },
  { id: 'edit.case', group: '내장 편집기', label: '대문자 ↔ 소문자', keys: ['Ctrl+Shift+U'], alias: 'toggle case' },
  { id: 'edit.expand', group: '내장 편집기', label: '선택 넓히기', keys: ['Alt+Shift+ArrowRight'], alias: 'extend selection' },
  { id: 'edit.shrink', group: '내장 편집기', label: '선택 좁히기', keys: ['Alt+Shift+ArrowLeft'], alias: 'shrink selection' },
  { id: 'edit.fold', group: '내장 편집기', label: '코드 접기', keys: ['Ctrl+-', 'Ctrl+NumpadSubtract'], alias: 'fold collapse' },
  { id: 'edit.unfold', group: '내장 편집기', label: '코드 펼치기', keys: ['Ctrl+=', 'Ctrl+NumpadAdd'], alias: 'unfold expand' },
  { id: 'edit.foldAll', group: '내장 편집기', label: '모두 접기', keys: ['Ctrl+Shift+-', 'Ctrl+Shift+NumpadSubtract'], alias: 'collapse all' },
  { id: 'edit.unfoldAll', group: '내장 편집기', label: '모두 펼치기', keys: ['Ctrl+Shift+=', 'Ctrl+Shift+NumpadAdd'], alias: 'expand all' },
  { id: 'edit.run', group: '내장 편집기', label: '저장하고 실행·검사 (오류 줄로 가기)', keys: ['Shift+F10'], alias: 'run build make compile 컴파일 빌드 문법 검사' },
  { id: 'edit.nextErr', group: '내장 편집기', label: '다음 오류 줄로', keys: ['F2'], alias: 'next error' },
  { id: 'edit.prevErr', group: '내장 편집기', label: '이전 오류 줄로', keys: ['Shift+F2'], alias: 'previous error' },
  // 터미널
  { id: 'term.copy', group: '터미널', label: '복사', keys: ['Ctrl+Shift+C'] },
  { id: 'term.paste', group: '터미널', label: '붙여넣기', keys: ['Ctrl+Shift+V', 'Shift+Insert'] },
  { id: 'term.selectAll', group: '터미널', label: '모두 선택', keys: ['Ctrl+Shift+A'] },
  { id: 'term.find', group: '터미널', label: '출력에서 찾기', keys: ['Ctrl+Shift+F'] },
  { id: 'term.wordBack', group: '터미널', label: '앞 단어 지우기', keys: [], shell: 'Ctrl+W' },
  { id: 'term.wordNext', group: '터미널', label: '뒤 단어 지우기', keys: [], shell: 'Alt+D' },
  { id: 'term.top', group: '터미널', label: '지나간 출력 맨 위로', keys: ['Shift+Home'] },
  { id: 'term.bottom', group: '터미널', label: '맨 아래로', keys: ['Shift+End'] },
  { id: 'term.lineUp', group: '터미널', label: '한 줄 위로', keys: ['Ctrl+Shift+ArrowUp'] },
  { id: 'term.lineDown', group: '터미널', label: '한 줄 아래로', keys: ['Ctrl+Shift+ArrowDown'] },
  { id: 'term.zoomIn', group: '터미널', label: '글자 크게', keys: ['Ctrl+=', 'Ctrl+NumpadAdd'] },
  { id: 'term.zoomOut', group: '터미널', label: '글자 작게', keys: ['Ctrl+-', 'Ctrl+NumpadSubtract'] },
];

/**
 * 터미널 단축키 방식 (⚙ 환경 설정, F1 에서 고름). 리눅스식은 위의 기본값 그대로.
 * 셸이 꼭 써야 하는 키(Ctrl+Z 일시 정지, Ctrl+D 종료, Ctrl+R 기록 검색, less 의 PgUp 등)는 윈도우식에서도 건드리지 않는다.
 */
const TERM_WINDOWS_KEYS = {
  'term.copy': ['Ctrl+C', 'Ctrl+Shift+C', 'Ctrl+Insert'],
  'term.paste': ['Ctrl+V', 'Ctrl+Shift+V', 'Shift+Insert'],
  'term.selectAll': ['Ctrl+A', 'Ctrl+Shift+A'],
  'term.find': ['Ctrl+F', 'Ctrl+Shift+F'],
  'term.wordBack': ['Ctrl+Backspace'],
  'term.wordNext': ['Ctrl+Delete'],
  'term.top': ['Ctrl+Home', 'Shift+Home'],
  'term.bottom': ['Ctrl+End', 'Shift+End'],
};
const TERM_STYLES = {
  linux: { label: '🐧 리눅스식', keys: Object.fromEntries(Object.keys(TERM_WINDOWS_KEYS).map((id) => [id, KEY_ACTIONS.find((a) => a.id === id).keys])) },
  windows: { label: '🪟 윈도우식', keys: TERM_WINDOWS_KEYS },
};

/** 내장 편집기 단축키 방식. "기본"은 IntelliJ 키를 쓰되, 이 프로그램에서 이미 다른 뜻인 Ctrl+W(탭 닫기)·Ctrl+Y(다시 하기)는 그대로 둔다 */
const EDIT_IDEA_KEYS = {
  'edit.redo': ['Ctrl+Shift+Z'],
  'edit.deleteLine': ['Ctrl+Y'],
  'edit.expand': ['Ctrl+W'],
  'edit.shrink': ['Ctrl+Shift+W'],
};
const EDIT_STYLES = {
  base: { label: '기본', keys: Object.fromEntries(Object.keys(EDIT_IDEA_KEYS).map((id) => [id, KEY_ACTIONS.find((a) => a.id === id).keys])) },
  idea: { label: 'IntelliJ 그대로', keys: EDIT_IDEA_KEYS },
};

/** 바꿀 수 없는 키 (도움말에 안내만) */
const KEY_FIXED = [
  ['전체', 'Alt+1 … Alt+9', 'n번째 탭으로'],
  ['파일 관리자', 'Enter / 더블클릭', '열기 (폴더는 들어가기, 서버 글자 파일은 내장 편집기로, 압축 파일은 바로 풀기)'],
  ['파일 관리자', '↑ ↓ Home End PgUp PgDn', '이동 (Shift 와 함께: 여러 개 선택)'],
  ['파일 관리자', '글자 치기', '그 글자로 시작하는 파일로 (1초 안에 이어 치면 이어서, 한글 이름은 한/영 상관없이)'],
  ['파일 관리자', '마우스 옆 단추', '뒤로 / 앞으로'],
  ['파일 관리자', 'Ctrl+클릭 / Shift+클릭', '여러 개 선택'],
  ['파일 관리자', '끌다가 폴더 위에서 잠깐 멈추기', '그 폴더 열기 (이어서 안쪽 폴더에 놓을 수 있음)'],
  ['파일 관리자', `서버 화면의 한쪽 안에서 끌어다 놓기 / ${PC.mac ? '⌥' : 'Ctrl'}+끌어다 놓기`, '옮기기 / 복사'],
  ['내 PC 파일', '끌어다 놓기 / Shift+끌어다 놓기', '복사 / 이동 (즐겨찾기 이름 위로 놓아도 됨)'],
  ['내 PC 파일', '◀ / ▶ (즐겨찾기 줄)', '왼쪽 / 오른쪽 패널에서 열기 (Ctrl+클릭: 반대쪽)'],
  ['경로 칸', 'Tab / →', '흐린 글씨(자동완성) 채우기'],
  ['경로 칸', '↓ / ↑', '다른 자동완성 후보'],
  ['경로 칸', 'Ctrl+Backspace', '경로 한 단계 지우기 (/var/log/nginx → /var/log/)'],
  ['터미널', '→ / End', '흐린 글씨(전에 친 명령) 전부 채우기'],
  ['터미널', 'Ctrl+→', '흐린 글씨를 한 단어(경로 한 단계)만 채우기'],
  ['터미널', 'Ctrl+↓ (맥: Option+↓)', '전에 친 명령이 여럿일 때 목록에서 고르기 (↑↓ 고르기, Enter 채우기, Esc 닫기)'],
  ['터미널', 'Ctrl+C (글자를 선택한 상태)', '선택한 글자 복사 (선택이 없으면 셸에 Ctrl+C 전달)'],
  ['터미널', 'Shift+PgUp / Shift+PgDn', '지나간 출력을 한 화면씩 보기'],
  ['터미널 찾기', 'Enter / Shift+Enter / Esc', '위로(이전 출력) / 아래로 / 닫기'],
  ['터미널', '마우스 오른쪽 클릭', '메뉴 (복사·붙여넣기 등)'],
  ['미리보기', '← →', '같은 폴더의 이전/다음 파일'],
  ['미리보기', 'Ctrl+F', '글자 찾기 (Enter / Shift+Enter: 다음 / 이전, Esc: 찾기 닫기)'],
  ['미리보기', 'Space / Esc', '닫기'],
  ['전체', 'Shift 두 번', '통합 검색 (⚙ 설정 → 편집기에서 끌 수 있음)'],
  ['통합 검색', 'Tab / ↑ ↓ / Enter', '찾는 범위 바꾸기 / 고르기 / 열기·실행'],
  ['내장 편집기', '↑ ↓ / Tab · Enter / Esc', '자동 완성 목록에서 고르기 / 넣기 / 닫기'],
  ['내장 편집기', 'Alt+Shift+클릭 / Alt+끌기', '커서 하나 더 / 네모나게 고르기 (Esc: 커서 하나로)'],
  ['이름으로 찾기', 'Enter / Ctrl+Enter / Shift+Enter', '그 위치로 이동 / 열기 / 전송'],
  ['스크립트 편집', 'Ctrl+Enter / Ctrl+S', '실행 / 저장'],
  ['일괄 명령', `Ctrl+Enter / ${PC.mac ? '⌥' : 'Alt+'}↑ ↓`, '실행 / 지난 명령 불러오기 (끝까지 내려오면 쓰던 글)'],
  ['환경 설정', '↑ ↓ / Enter / Esc', '찾은 설정 고르기 / 그 자리로 가기 / 찾기 지우기'],
];

const Keys = {
  CODE_NAMES: { Backquote: '`', Backslash: '\\', Equal: '=', Minus: '-', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' },
  DISPLAY: { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Delete: 'Del', PageUp: 'PgUp', PageDown: 'PgDn', NumpadAdd: 'Num+', NumpadSubtract: 'Num-', Escape: 'Esc', Backspace: 'Backspace' },

  /** 이벤트 → "Ctrl+Shift+F" (수식키만 눌렀으면 null) */
  combo(e) {
    if (['Control', 'Shift', 'Alt', 'Meta', 'Process'].includes(e.key) && !/^(Key|Digit)/.test(e.code || '')) return null;
    const c = e.code || '';
    let k;
    if (/^Key[A-Z]$/.test(c)) k = c.slice(3);
    else if (/^Digit\d$/.test(c)) k = c.slice(5);
    else if (this.CODE_NAMES[c]) k = this.CODE_NAMES[c];
    else if (c === 'Space' || e.key === ' ') k = 'Space';
    else if (/^Numpad/.test(c) && /Add|Subtract/.test(c)) k = c;
    else k = e.key && e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (!k) return null;
    return (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + (e.metaKey ? 'Meta+' : '') + k;
  },

  action(id) { return KEY_ACTIONS.find((a) => a.id === id); },

  get(id) {
    const ov = (Settings.get('keys') || {})[id];
    if (Array.isArray(ov)) return ov;
    const a = this.action(id);
    return a ? a.keys : [];
  },

  isCustom(id) { return Array.isArray((Settings.get('keys') || {})[id]); },

  set(id, list) {
    const all = { ...(Settings.get('keys') || {}) };
    const a = this.action(id);
    if (list == null || (a && JSON.stringify(list) === JSON.stringify(a.keys))) delete all[id];
    else all[id] = list;
    Settings.set('keys', all);
  },

  /** 지금 터미널 단축키 방식: 'linux' | 'windows' | 'custom'(단축키 창에서 하나씩 바꿈) */
  termStyle() { return this.styleOf(TERM_STYLES); },
  setTermStyle(mode) { this.setStyle(TERM_STYLES, mode); },
  /** 묶어 둔 키 방식(TERM_STYLES, EDIT_STYLES) 가운데 지금 것. 하나씩 바꿨으면 'custom' */
  styleOf(styles) {
    const same = (set) => Object.entries(set).every(([id, keys]) => JSON.stringify(this.get(id)) === JSON.stringify(keys));
    return Object.keys(styles).find((m) => same(styles[m].keys)) || 'custom';
  },
  setStyle(styles, mode) { for (const [id, keys] of Object.entries((styles[mode] || { keys: {} }).keys)) this.set(id, keys); },

  /** 두 방식의 키를 나란히 보여 주는 표 */
  termStyleTable() {
    const cell = (a, keys) => el('span', keys.length ? keys.map((k) => el('kbd', this.pretty(k))) : [el('kbd', a.shell), el('span.muted', ' 셸 기본')]);
    return el('div.style-table',
      el('b', ''), ...Object.values(TERM_STYLES).map((s) => el('b', s.label)),
      ...Object.keys(TERM_WINDOWS_KEYS).flatMap((id) => { const a = this.action(id); return [el('span', a.label), ...Object.values(TERM_STYLES).map((s) => cell(a, s.keys[id]))]; }));
  },

  /**
   * 이 이벤트가 동작(id)의 단축키인지.
   * inTerm: 터미널에 커서가 있을 때 term 표시 동작은 Shift 를 더 눌러야 앱이 받는다 (Ctrl+W 등은 셸에 넘김)
   */
  match(e, id, inTerm) {
    const c = this.combo(e);
    if (!c) return false;
    const list = this.get(id);
    if (list.includes(c)) {
      const a = this.action(id);
      if (inTerm && a && a.term && !/Shift\+/.test(c)) return false;
      return true;
    }
    // 터미널에서는 지정 키 + Shift 로도 동작
    if (inTerm && e.shiftKey) {
      const a = this.action(id);
      if (a && a.term) return list.includes(c.replace('Shift+', ''));
    }
    return false;
  },

  /** 메뉴/툴팁에 쓸 표시 문자열 (첫 번째 키) */
  /** inTerm: 터미널에 커서가 있을 때 누를 키 (match 의 inTerm 참고) */
  label(id, inTerm) {
    const k = this.get(id)[0], a = this.action(id);
    return k ? this.pretty(inTerm && a.term && !/Shift\+/.test(k) ? k.replace(/([^+]+)$/, 'Shift+$1') : k) : '';
  },
  pretty(k) { return k.split('+').map((x) => this.DISPLAY[x] || x).join('+').replace(/\+\+$/, '++'); },

  /** 같은 키를 쓰는 다른 동작 (같은 묶음이거나 한쪽이 '전체') */
  conflicts(id, combo) {
    const a = this.action(id);
    return KEY_ACTIONS.filter((b) => b.id !== id && (b.group === a.group || b.group === '전체' || a.group === '전체') && this.get(b.id).includes(combo));
  },
};

/* ---------------- 도움말 (F1) ---------------- */
const Help = {
  /** at: 사용법의 몇 번째 항목부터 보일지 (1부터) */
  open(tab = 'guide', at = 0) {
    const tabs = el('div.seg.help-tabs');
    const NAME = { guide: '사용법', keys: '단축키' };
    const pages = { guide: this.guide(), keys: this.keysPage(() => find()) };
    const content = el('div.help-body');
    const q = el('input.input.help-find', { type: 'search', spellcheck: false, placeholder: '도움말·설정에서 찾기 — 예) 업로드, 글자 크게, 다크 모드', oninput: () => find() });
    const none = el('div.empty.hidden');
    const inSettings = el('div.help-set.hidden');
    let closeHelp = null, setPages = null;
    /** 친 말이 설정 항목에 있으면 맨 위에 [설정 열기] 와 함께 보인다 */
    const findSettings = () => {
      const hits = q.value.trim() ? Settings.search(q.value, setPages = setPages || Settings.form().pages) : [];
      inSettings.classList.toggle('hidden', !hits.length);
      inSettings.replaceChildren(el('b', '⚙ 환경 설정에 있는 항목'), ...hits.slice(0, 4).map((h) => el('div.help-set-row', el('span', `${h.tabLabel} › ${h.label}`),
        el('button.btn.small', { type: 'button', onclick: () => { closeHelp(null); Settings.open(h); } }, '설정 열기'))),
      hits.length > 4 ? el('div.muted.small', `그 밖에 ${hits.length - 4}개`) : '');
      return hits.length;
    };
    /** 친 말(비슷한 말도)이 모두 들어 있는 줄만 남긴다. any: 하나라도 들어 있으면. 반환: 남은 줄 수 */
    const filter = (page, any) => {
      const words = searchWords(q.value);
      let n = 0;
      for (const box of page.querySelectorAll('.help-sec, .keys-table')) {
        let title = null, shown = 0;
        const close = () => { if (title) title.classList.toggle('hidden', !shown); shown = 0; };
        for (const x of box.querySelectorAll('h3, li, .keys-group, .keys-row')) {
          if (x.matches('h3, .keys-group')) { close(); title = x; continue; }
          const text = ((title ? title.textContent : '') + ' ' + x.textContent).toLowerCase();
          const hit = words[any ? 'some' : 'every']((w) => hasWord(text, w)) || !words.length;
          x.classList.toggle('hidden', !hit);
          if (hit) { shown++; n++; }
        }
        close();
      }
      for (const x of page.querySelectorAll('.keys-extra')) x.classList.toggle('hidden', words.length > 0);
      return n;
    };
    const find = () => {
      findSettings();
      const n = filter(pages[tab]);
      none.classList.toggle('hidden', n > 0);
      if (n) return;
      const other = tab === 'guide' ? 'keys' : 'guide', m = filter(pages[other]);
      // 그대로는 어디에도 없으면 일부만 맞는 것이라도 보인다
      const near = m ? 0 : filter(pages[tab], true);
      none.classList.toggle('near', near > 0);
      none.replaceChildren(near ? '꼭 맞는 것은 없어 비슷한 것을 보여 드립니다.' : m ? `${NAME[tab]}에는 없습니다.` : '찾는 말이 없습니다. 다른 말로 찾아 보세요.', ...(m ? [el('br'), el('button.btn.small', { type: 'button', style: { marginTop: '8px' }, onclick: () => { show(other); q.focus(); } }, `${NAME[other]}에서 ${m}개 보기`)] : []));
    };
    const show = (k) => {
      tab = k;
      [...tabs.children].forEach((b) => b.classList.toggle('on', b.dataset.k === k));
      content.innerHTML = '';
      content.append(inSettings, none, pages[k]);
      find();
    };
    for (const [k, label] of [['guide', '사용법'], ['keys', '단축키 (변경 가능)']]) tabs.append(el('button', { type: 'button', dataset: { k }, onclick: () => show(k) }, label));
    show(tab);
    if (at) setTimeout(() => pages.guide.children[at - 1].scrollIntoView({ block: 'start' }), 0);
    return modal({ title: '도움말', width: 760, body: el('div', el('div.help-top', tabs, q), content), buttons: [{ label: '닫기', primary: true, value: true }], onOpen: (_b, close) => { closeHelp = close; } });
  },

  guide() {
    const sec = (title, ...items) => el('div.help-sec', el('h3', title), el('ul', items.filter(Boolean).map((x) => el('li', x))));
    const K = (id) => el('kbd', Keys.label(id) || '(없음)');
    return el('div',
      sec('1. 서버 추가와 연결',
        ['왼쪽 위 ', el('b', '＋'), ' (', K('app.newServer'), ') 로 서버를 추가합니다. 서버 주소·사용자·비밀번호만 넣으면 되고, ', el('b', '🔌 연결 테스트'), ' 로 저장 전에 확인할 수 있습니다. ', el('b', '저장하고 연결'), ' 을 누르면 바로 접속합니다.'],
        ['목록에서 서버를 누르면 나오는 ', el('b', '연결'), ' 버튼을 누르거나 ', el('b', '더블클릭'), '하면 연결됩니다. 위에는 파일, 아래에는 터미널이 한 탭에 열립니다 (FTP·S3·WebDAV 는 파일만). 연결 옆의 ', el('b', '▾'), ' 를 누르면 하나만 골라 열거나 서버를 편집·복제·삭제할 수 있습니다.'],
        ['클라우드 저장소(', el('b', 'S3 호환 · WebDAV'), ')도 연결 방식에서 골라 서버처럼 추가합니다. 파일 화면에서 다른 서버와 똑같이 씁니다. WebDAV 는 https://사용자@주소/폴더 를 왼쪽 위 칸에 쳐도 됩니다.'],
        ['이미 연 서버를 더블클릭하면 ', el('b', '그 탭으로 이동'), '합니다. 끊겨 있으면 바로 다시 연결합니다. 하나 더 열려면 서버 우클릭 → ', el('b', '새 탭으로 열기'), '.'],
        ['탭 바로 아래 ', el('b', '🗂 파일'), ' · ', el('b', '⌨ 터미널'), ' 버튼으로 각각 켜고 끕니다. 숨겨도 연결은 유지됩니다. 처음부터 하나만 열고 싶으면 ⚙ 설정 → 서버를 열 때.'],
        ['PuTTY · WinSCP · FileZilla 를 쓰고 있었다면 왼쪽 위 ', el('b', '⋯'), ' → ', el('b', '다른 프로그램에서 가져오기'), '.'],
        ['왼쪽 위 칸에 이름을 치면 서버를 찾고, ', el('code', '사용자@주소'), ' 를 치면 저장하지 않고 바로 연결합니다. (Enter: 연결, Shift+Enter: 파일만, Ctrl+Enter: 터미널만)'],
        ['서버 이름 앞의 동그라미가 ', el('b', '초록으로 차 있으면 연결됨'), ', 비어 있으면 연결 안 됨입니다. 왼쪽 세로 띠는 서버마다 고른 색입니다. 그룹 이름을 우클릭하면 그룹 이름을 바꿀 수 있습니다.']),
      sec('2. 파일 주고받기',
        ['파일 화면은 왼쪽이 내 PC, 오른쪽이 서버입니다. 두 패널 사이로 ', el('b', '끌어다 놓거나'), ' 파일을 고르고 ', K('files.transfer'), ` 를 누르면 업로드·다운로드됩니다. ${PC.files}에서 끌어 놓아도 됩니다.`],
        ['폴더 ', el('b', '이름 위'), '에 놓으면 그 폴더 안으로, 이름 옆 빈 곳이나 목록 맨 위에 나오는 ', el('b', '📂 현재 폴더에 놓기'), ' 에 놓으면 지금 열린 폴더로 들어갑니다. 놓기 전에 커서 옆에 어디로 가는지 보입니다.'],
        [el('b', '한 서버 안(또는 내 PC 안)에서 옮기기·복사'), ': 파일을 고르고 ', K('local.cut'), ' (잘라내기) 나 ', K('local.copy'), ' (복사) 를 누른 다음, 넣을 폴더로 가서 ', K('local.paste'), '. 지금 폴더에 그대로 있으면서 보내려면 우클릭 → ', el('b', '➜ 다른 폴더로 보내기…'), '. 잘못 옮겼으면 알림의 ', el('b', '↶ 되돌리기'), ' 나 ', K('local.undo'), '. 같은 폴더에 붙여넣으면 사본이 생깁니다.'],
        [el('b', '끌어서 멀리 있는 폴더로'), ': 끌고 가다가 폴더나 위의 경로 조각 위에서 ', el('b', '잠깐 멈추면'), ' 그 폴더가 열립니다. 이어서 안쪽 폴더로 들어가 놓으세요. 놓지 않고 그만두면 (', el('kbd', 'Esc'), ') 원래 폴더로 돌아옵니다.'],
        ['전송하는 동안 맨 아래 줄에 진행률이 나옵니다. 목록을 보려면 그 줄이나 오른쪽 아래 [목록 ▴] 을 누르세요. 실패하면 그 줄이 빨갛게 바뀌고 [⟳ 다시 시도] 가 나옵니다. 같은 이름이 있을 때의 동작은 펼친 목록의 "같은 이름이 있으면" 에서 고릅니다. 다시 시도하면 끝낸 파일은 건너뜁니다. 받다 만 파일은 "이어받기" 로 이어서 받을 수 있습니다(이름만 같은 다른 파일이면 이어받지 않고 물어봅니다). 여러 개를 함께 보낼 때는 "나머지에도 같은 선택 적용" 을 켜면 한 번만 답하면 됩니다.'],
        [el('b', '폴더 비교 / 동기화'), ': 양쪽에 맞출 폴더를 열고 ⋯ 파일 더보기 → 🔃 폴더 비교 / 동기화. 다른 파일만 보여 주고, 할 일을 확인한 뒤에 시작합니다. 삭제는 직접 켰을 때만 합니다.'],
        ['홈 폴더, 숨김 파일 보기는 ', el('b', '⋯ 파일 더보기'), ' → 내 PC 패널 / 서버 패널에 있습니다. 이름 바꾸기·삭제 버튼은 파일을 고르면 나옵니다.']),
      sec('3. 내 PC 에서 파일 정리와 터미널 (서버 없이)',
        ['왼쪽 아래 ', el('b', '💻 내 PC 파일·터미널'), ' (', K('app.localFiles'), ') 를 누르면 이 PC 폴더 두 개를 나란히 엽니다. 서버와는 상관없는 별도 탭입니다.'],
        ['파일을 반대쪽으로 ', el('b', '끌어다 놓으면 복사'), ', ', el('kbd', 'Shift'), ' 를 누른 채 놓으면 이동. ', K('files.transfer'), ' 복사 · ', K('local.move'), ' 이동'],
        [el('b', '⌨ 터미널'), ' 버튼(', K('app.togglePanel'), `)을 켜면 지금 고른 패널의 폴더에서 ${PC.win ? 'PowerShell 이' : '이 PC 의 기본 셸이'} 열립니다. 폴더를 우클릭 → `, el('b', '이 폴더에서 터미널'), ' 도 됩니다.'],
        ['터미널을 하나 더 쓰려면 ', el('b', '＋ 새 터미널'), ' (', K('app.newTerm'), '). 탭으로 오가고, ', el('b', '◫ 나란히'), ' 를 누르면 두 개를 좌우로 같이 봅니다. ＋ 옆의 ', el('b', '▾'), ` 로는 ${PC.win ? '명령 프롬프트(cmd)·Git Bash 를' : '다른 셸을'} 골라 엽니다. 탭의 `, el('b', '✕'), ' 는 그 터미널을 끝내고, ⌨ 터미널 버튼은 숨기기만 해서 명령이 계속 실행됩니다.'],
        ['터미널 위의 ', el('b', '📂 이 폴더로 [◀ 왼쪽 | 오른쪽 ▶]'), ' 를 누르면 터미널이 그쪽 패널에 열린 폴더로 옮겨 갑니다.'],
        ['파일·터미널을 켜고 끄는 버튼은 왼쪽 위와 ', el('b', '맨 아래 줄 오른쪽'), ' 두 곳에 있습니다 (서버 화면도 같음). 아래 버튼은 닫을 때도 켤 때도 같은 자리입니다.'],
        ['자주 쓰는 폴더는 왼쪽 ', el('b', '⭐ 즐겨찾기'), '에 끌어다 두면, 폴더를 열지 않고도 ', el('b', '그 이름 위로 파일을 놓아'), ' 바로 넣을 수 있습니다. 개수 제한 없음, 끌어서 순서 바꾸기. 창이 좁으면 이 칸은 접히고 위의 ', el('b', '⭐ 즐겨찾기'), ' 버튼으로 엽니다'],
        ['즐겨찾기를 누르면 맨 위 ', el('b', '열 곳 [◀ 왼쪽 | 오른쪽 ▶]'), '에서 고른 패널에서 열립니다. 줄에 마우스를 올리면 나오는 ', el('b', '◀ ▶'), ' 로 바로 고르거나, 즐겨찾기를 원하는 패널로 끌어다 놓아도 됩니다'],
        ['압축을 풀거나 파일을 받으면 목록이 ', el('b', '저절로 새로 고쳐집니다'), '. 서버 파일은 그 서버의 터미널에서 명령을 실행했을 때 그렇습니다. ⚙ 설정에서 끌 수 있습니다.'],
        [el('b', '⇆ 비교'), ': 왼쪽과 오른쪽에서 파일을 하나씩 고르고 누르면 다른 줄을 나란히 보여 줍니다. 아무것도 고르지 않고 누르면 두 폴더를 하위까지 비교해 다른 파일만 보여 줍니다. 보기만 하고 파일은 바꾸지 않습니다.'],
        [K('local.copy'), ' / ', K('local.cut'), ' → ', K('local.paste'), ` 도 ${PC.files}처럼 됩니다. 잘못했으면 `, K('local.undo'), ' 로 되돌리기 (복사한 것은 휴지통으로, 옮긴 것은 제자리로)'],
        PC.win && ['회사 ', el('b', '공유 폴더'), '(', el('code', '\\\\서버\\공유'), ')도 똑같이 씁니다: 왼쪽 ', el('b', '🌐 공유 폴더 열기…'), ' 또는 경로 칸에 주소 입력. 로그인이 필요하면 물어봅니다. 공유 폴더는 휴지통이 없어 삭제가 바로 됩니다 (지우기 전에 알려 줌)']),
      sec('4. 서버 파일 고치기',
        ['압축 파일(zip, tar.gz 등)을 더블클릭하면 ', el('b', '그 자리에서 바로 풉니다'), '. 서버 것은 서버 안에서 풉니다 (SSH). 잘못 풀었으면 알림의 ', el('b', '↶ 되돌리기'), ' 나 ', K('local.undo'), '. 풀지 않고 반디집 등으로 열려면 우클릭 → ', el('b', '열기'), '.'],
        ['서버의 글자 파일을 더블클릭하면 ', el('b', '내장 편집기'), ' 탭이 열립니다. 고치고 ', el('kbd', 'Ctrl+S'), ' 를 누르면 바뀐 줄을 보여 준 뒤 서버에 올립니다. 인코딩(UTF-8·EUC-KR)과 줄바꿈(CRLF·LF)은 원래대로 지킵니다.'],
        [el('b', '통합 검색'), ': ', el('kbd', 'Shift'), ' 를 두 번 누르고 하고 싶은 일을 치세요. "리팩토링", "주석", "이름 바꾸기" 같은 기능과 파일, 서버, 설정을 한 칸에서 찾아 바로 실행합니다.'],
        ['편집기에서 자주 쓰는 것: 이름 한꺼번에 바꾸기 ', K('edit.rename'), ' · 같은 단어 하나씩 더 고르기 ', K('edit.nextSame'), ' · 만든 곳으로 ', K('edit.decl'), ' (또는 Ctrl+클릭) · 쓰인 곳 ', K('edit.usages'), ' · 파일 구조 ', K('edit.structure'), ' · 줄 주석 ', K('edit.comment'), ' · 줄 복제 ', K('edit.dup'), '. 전체 목록과 키 바꾸기는 단축키 탭에, 켜고 끄기는 ⚙ 설정 → 편집기에 있습니다.'],
        [el('b', '▶ 실행'), ' (', K('edit.run'), ', SSH 서버만): 저장한 뒤 그 파일의 폴더에서 명령을 실행하고, 결과의 오류 줄을 누르면 편집기의 그 줄로 갑니다. 문법 검사만 하는 명령도 골라 둘 수 있습니다. 처음에는 명령을 보여 주기만 하고, 한 번 실행한 명령부터 단축키로 바로 다시 실행합니다.'],
        ['이름 바꾸기와 만든 곳 찾기는 글자 모양으로 찾습니다. 이름만 같은 다른 변수도 함께 나올 수 있으니 목록에서 확인하세요. 여러 파일을 한꺼번에 바꾸지는 않습니다.'],
        ['저장하지 않은 내용은 이 PC 에 임시로 보관합니다. 프로그램이 갑자기 꺼졌으면 그 파일을 다시 열 때 되살릴지 물어봅니다.'],
        ['VS Code·메모장 같은 다른 프로그램으로 고치려면 파일 우클릭 → 더보기 → 외부 프로그램으로 열기. 늘 그렇게 하려면 ⚙ 설정 → 파일 → 서버 글자 파일. ', el('b', '저장하면 자동으로 서버에 올라갑니다.')],
        [el('b', '되돌리기'), ': 고치거나 덮어쓰거나 지우기 전 내용을 이 PC 에 30일 동안 보관합니다. 서버 파일 우클릭 → ', el('b', '이전 버전…'), ' 에서 비교하고 되돌리세요. 지운 직후에는 알림의 ', el('b', '↶ 되돌리기'), ', 나중에는 ⋯ 파일 더보기 → ', el('b', '삭제한 파일 · 이전 버전…')],
        ['연 뒤에 서버 파일이 바뀌었으면 덮어쓸지 물어봅니다. 연결이 끊긴 동안 저장한 것은 그 서버에 다시 연결하면 이어서 올립니다.'],
        ['외부 프로그램으로 열 때 브라우저 등으로 열려서 고칠 수 없으면 파일 우클릭 → 더보기 → ', el('b', '열기 프로그램 선택…'), ' 이나 ⚙ 설정 → 열기 프로그램에서 편집기를 지정하세요.'],
        ['새 파일 ', K('files.newFile'), ' · 새 폴더 ', K('files.newFolder'), ' · 이름 바꾸기 ', K('files.rename'), ' · 미리보기 ', K('files.preview')]),
      sec('5. 한글이 깨질 때',
        ['인코딩이 ', el('b', '자동 감지'), ' 이면 한글이 깨져 보일 때 EUC-KR(CP949)로 알아서 바꾸고 알려 줍니다. 서버 파일 이름은 하나하나 따로 읽어서, UTF-8·EUC-KR 이름이 섞인 폴더도 한꺼번에 제대로 보입니다.'],
        ['직접 바꾸려면 ⋯ 터미널 더보기나 ⋯ 파일 더보기에서 "한글 인코딩"을 고르세요. 고른 값으로 고정됩니다.'],
        ['파일 "내용"의 인코딩(EUC-KR 소스 등)은 ⋯ 파일 더보기 → 파일 내용 인코딩 변환 에서 바꿉니다.']),
      sec('6. 잘 안 될 때',
        [el('b', '접속 실패'), ' (연결 거부됨 · 시간 초과): 서버 주소와 포트, VPN 연결을 확인하세요.'],
        [el('b', '로그인하지 못했습니다'), ': 비밀번호를 다시 넣으면 됩니다. 접속된 비밀번호만 저장합니다. 저장한 비밀번호는 서버 우클릭 → 편집에서, 서버 계정의 비밀번호는 서버 우클릭 → ', el('b', '🔑 서버 비밀번호 변경…'), ' 에서 바꿉니다.'],
        [el('b', '연결이 자꾸 끊길 때'), ': 끊기면 자동으로 다시 연결합니다 (⚙ 설정에서 끌 수 있음). 바로 다시 하려면 끊긴 화면의 ', el('b', '다시 연결'), ' 을 누르세요. 계속 끊기면 VPN 이나 네트워크를 확인하세요.'],
        [el('b', '키 파일(개인키)로 로그인'), ' (.pem 등): 서버 우클릭 → 편집 → 로그인 방법 → 키 파일'],
        [el('b', '권한이 없습니다'), ': 이 계정으로는 못 쓰는 폴더입니다. 다른 폴더를 쓰거나 서버 관리자에게 요청하세요.'],
        [el('b', '업로드·다운로드 실패'), ': 맨 아래 전송 목록에서 오류 이유를 보고 ', el('b', '⟳'), ' 로 다시 시도하세요. 받다 만 파일은 이어서 받습니다.']),
      sec('7. 그 밖에',
        ['경로 칸의 폴더 이름을 누르면 그 폴더로, › 를 누르거나 이름을 우클릭하면 하위 폴더 목록이 나옵니다 (맨 위 "열기"로 그 폴더로도 갈 수 있음). 빈 곳을 누르거나 ', K('files.editPath'), ' 로 직접 입력하고, 치는 동안 흐린 글씨로 나머지가 보입니다: ', el('kbd', 'Tab'), ' 으로 채우고 ', el('kbd', 'Ctrl+Backspace'), ' 로 한 단계 지웁니다. 폴더 이름 위로 파일을 끌어 놓으면 그 폴더로 보냅니다. 터미널에서는 전에 친 명령이 흐리게 보이고 ', el('kbd', '→'), ' 로 채웁니다 (Tab 은 셸 자동완성 그대로).'],
        ['찾기: 지금 보이는 목록에서만 ', el('b', '이 폴더에서 찾기'), ' 칸(', K('files.filter'), '), 하위 폴더까지 파일 이름으로 ', K('files.quickOpen'), ', 파일 안의 글자로 ', K('files.grep'), ' (서버는 SSH 만). 터미널에 나온 글자는 터미널을 누르고 ', K('term.find'), ' — 지나간 출력까지 최근 것부터 찾습니다.'],
        [el('b', '＋ 새 터미널'), ' (', K('app.newTerm'), '): 같은 서버의 터미널을 하나 더 엽니다. 다시 로그인하지 않고, 탭으로 오가거나 ', el('b', '◫ 나란히'), ' 로 두 개를 같이 봅니다. 탭의 ✕ 나 exit 로 하나만 끝냅니다.'],
        [el('b', '⋯ 터미널 더보기'), ': 새 탭으로 나란히 열기(', K('app.split'), '), 여러 터미널에 동시 입력, 글자 크기, 폴더 자동으로 맞추기, 다시 연결, 한글 인코딩, ▶ 저장한 스크립트 실행(자동 응답). 예약 실행은 왼쪽 아래 스크립트에서'],
        [el('b', 'JSON 보기 좋게'), ': 터미널이나 로그에 나온 JSON 에 마우스를 대고 ', el('b', '{ } 보기 좋게'), ' 를 누르면 정리해서 보여 줍니다. 일부만 고른 뒤 우클릭해도 됩니다.'],
        [el('b', '오류 줄에서 바로 열기'), ': 출력에 나온 Order.java:42 같은 글자를 ', el('b', PC.mac ? '⌘+클릭' : 'Ctrl+클릭'), ' 하면 편집기가 그 줄을 엽니다. 서버에서 최근 바뀐 파일은 ⋯ 파일 더보기에서, 로그에 어떤 글자가 나오면 알리기는 📺 실시간 보기의 🔔 에서'],
        [el('b', '로그 보기'), ': 서버의 로그 파일을 우클릭 → ', el('b', '📺 실시간 보기'), ' (tail -f). 새로 쌓이는 줄이 바로 나오고, 글자로 거르거나 ', el('b', '🔔'), ' 로 원하는 글자가 나올 때 알림을 받습니다'],
        [el('b', '백업·되돌리기'), ': 덮어쓰거나 지운 서버 파일은 우클릭 → ', el('b', '🕘 이전 버전…'), ', 지운 파일은 ⋯ 파일 더보기 → ', el('b', '🕘 삭제한 파일'), ' 에서 되살립니다'],
        ['터미널에서도 ', el('kbd', 'Ctrl+C'), ' / ', el('kbd', 'Ctrl+V'), ' 같은 Windows 키를 쓰려면 위의 단축키 탭이나 ⚙ 설정 → ', el('b', '터미널 단축키'), ' 에서 윈도우식을 고르세요. 지금 복사 / 붙여넣기는 ', K('term.copy'), ' / ', K('term.paste'), ' 입니다 (처음 Ctrl+V 를 누르면 바꿀지 물어봅니다). 여러 줄을 붙여넣으면 내용을 보여 주고 한 번 묻습니다.'],
        [el('b', '연결 끊기'), ': 탭을 닫으면 끊깁니다 (', K('app.closeTab'), '). 왼쪽 목록의 ▾ 나 탭 우클릭 메뉴에도 있습니다. 터미널은 두고 파일만 끊으려면 ⋯ 파일 더보기 → ', el('b', '⏏ 파일 연결 끊기'), '. 파일만 열었다가 터미널을 켠 탭이면 ⋯ 터미널 더보기 → ', el('b', '⏏ 터미널 연결 끊기')],
        [el('b', '📂 터미널도 이 폴더로 이동'), ': 서버 파일 패널에 열어 둔 폴더로 터미널을 한 번 옮깁니다 (cd). 늘 같은 폴더로 맞추려면 ⋯ 터미널 더보기 → ', el('b', '폴더 자동으로 맞추기')],
        ['명령 한 번을 여러 서버에서 바로: 왼쪽 아래 ⚡ 일괄 명령. 저장해 두고 되풀이: 📜 스크립트']));
  },

  keysPage(onDraw) {
    const wrap = el('div');
    const styleSeg = (styles, what) => {
      const now = Keys.styleOf(styles);
      return el('span.seg.style-seg', Object.entries(styles).map(([m, s]) => el('button' + (m === now ? '.on' : ''), { type: 'button', dataset: { style: m }, title: `${what} 단축키를 한 번에 바꾸기`, onclick: () => { Keys.setStyle(styles, m); draw(); } }, s.label)));
    };
    const SEGS = { 터미널: TERM_STYLES, '내장 편집기': EDIT_STYLES };
    const changed = () => KEY_ACTIONS.filter((a) => Keys.isCustom(a.id)).length;
    const draw = () => {
      wrap.innerHTML = '';
      wrap.append(el('div.hint.keys-extra', { style: { marginBottom: '8px' } }, '키를 바꾸려면 "+ 키" 를 누르고 원하는 조합을 누르세요. 칩의 ✕ 로 지울 수 있습니다. 터미널에 커서가 있을 때 ⌨ 표시 동작은 Shift 를 더 눌러야 합니다 (예: Ctrl+Shift+W) — 셸 단축키와 겹치지 않게.'));
      let group = null;
      const table = el('div.keys-table');
      for (const a of KEY_ACTIONS) {
        if (a.group !== group) { group = a.group; table.append(el('div.keys-group', group, SEGS[group] ? styleSeg(SEGS[group], group) : null)); }
        const chips = el('div.keys-chips', Keys.get(a.id).map((k) => el('span.kchip', el('kbd', Keys.pretty(k)),
          el('button.kx', { type: 'button', title: '이 키 지우기', onclick: () => { Keys.set(a.id, Keys.get(a.id).filter((x) => x !== k)); draw(); } }, '✕'))));
        if (!Keys.get(a.id).length) chips.append(el('span.muted.small', '(없음)'));
        table.append(el('div.keys-row' + (Keys.isCustom(a.id) ? '.custom' : ''),
          el('span.keys-label', a.label, a.term ? el('span.muted.small', { title: '터미널 안에서는 Shift 를 더 눌러야 동작' }, ' ⌨') : null),
          chips,
          el('span.keys-btns',
            el('button.btn.small', { type: 'button', onclick: (ev) => this.capture(a, ev.currentTarget, draw) }, '+ 키'),
            Keys.isCustom(a.id) ? el('button.btn.small', { type: 'button', title: '기본값: ' + a.keys.map((k) => Keys.pretty(k)).join(', '), onclick: () => { Keys.set(a.id, null); draw(); } }, '기본값') : null)));
      }
      wrap.append(table,
        el('div.inline.keys-extra', { style: { marginTop: '10px' } },
          el('button.btn.small', { type: 'button', disabled: !changed(), title: changed() ? '' : '바꾼 단축키가 없습니다', onclick: async () => {
            if (!(await confirmBox('모두 기본값으로', `직접 바꾼 단축키 ${changed()}개가 ${hot('사라지고')} 처음 값으로 돌아갑니다.`, { ok: '기본값으로', danger: true }))) return;
            Settings.set('keys', {}); draw(); toast('모든 단축키를 기본값으로 되돌렸습니다.', 'ok', 1800);
          } }, '모두 기본값으로')),
        el('h3.keys-extra', { style: { marginTop: '16px' } }, '바꿀 수 없는 키'),
        el('div.keys-table', KEY_FIXED.map(([g, k, d]) => el('div.keys-row', el('span.keys-label', d), el('div.keys-chips', el('kbd', k)), el('span.muted.small', g)))));
      if (drawn) onDraw(); // 키를 바꿔 다시 그려도 찾던 줄만 보이게
      drawn = true;
    };
    let drawn = false;
    draw();
    return wrap;
  },

  /** 다음에 누르는 키 조합을 받아 동작에 추가 */
  capture(a, btn, done) {
    btn.textContent = '키를 누르세요… (Esc 취소)';
    btn.classList.add('capturing');
    const onKey = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.shiftKey && !e.altKey) return finish();
      const c = Keys.combo(e);
      if (!c) return; // 수식키만
      finish();
      if (/^(Shift\+)?[A-Z0-9]$/.test(c) || c === 'Space' && a.group === '전체') {
        toast('글자 키만으로는 지정할 수 없습니다. Ctrl / Alt 와 함께 누르세요.', 'error', 3000);
        return done();
      }
      const clash = Keys.conflicts(a.id, c);
      if (clash.length) toast(`${Keys.pretty(c)} 는 "${clash.map((x) => x.label).join('", "')}" 에도 지정되어 있습니다. 먼저 맞는 동작이 실행됩니다.`, 'info', 5000);
      const list = Keys.get(a.id);
      if (!list.includes(c)) Keys.set(a.id, [...list, c]);
      done();
    };
    const finish = () => { window.removeEventListener('keydown', onKey, true); btn.classList.remove('capturing'); };
    window.addEventListener('keydown', onKey, true);
  },
};
