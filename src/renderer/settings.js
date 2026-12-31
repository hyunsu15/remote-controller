'use strict';
/* 환경 설정: 테마, 글자 크기, 다운로드 위치 등 (localStorage 저장) */

const TERM_THEME_DARK = {
  background: '#16171b', foreground: '#d8dae0', cursor: '#f0c674', selectionBackground: '#3a4a6b',
  black: '#1d1f21', red: '#e06c75', green: '#98c379', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d8dae0',
  brightBlack: '#5c6370', brightRed: '#ff7b86', brightGreen: '#b5e890', brightYellow: '#ffd68a', brightBlue: '#82c4ff', brightMagenta: '#de9bff', brightCyan: '#7fd8e3', brightWhite: '#ffffff',
};
const TERM_THEME_LIGHT = {
  background: '#fbfbfc', foreground: '#24292f', cursor: '#2f6fe0', cursorAccent: '#ffffff', selectionBackground: '#b6d1f7',
  black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#7d4e00', blue: '#0550ae', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
  brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
};

/** 고를 수 있는 터미널 글꼴 (설치된 것만 목록에 나온다). 한글 고정폭 글꼴이 먼저 */
const TERM_FONTS = [
  ['D2Coding'], ['D2Coding ligature'], ['NanumGothicCoding', '나눔고딕코딩'], ['GulimChe', '굴림체'], ['DotumChe', '돋움체'], ['BatangChe', '바탕체'],
  ['Consolas'], ['Cascadia Mono'], ['Cascadia Code'], ['JetBrains Mono'], ['Fira Code'], ['Source Code Pro'], ['Lucida Console'], ['Courier New'],
];
const fontStack = (name) => `"${name}", Consolas, "Malgun Gothic", "맑은 고딕", monospace`;
/** 이 PC 에 있는 글꼴인지: 서로 다른 대체 글꼴 둘과 폭을 비교한다 */
function hasFont(name) {
  const c = document.createElement('canvas').getContext('2d');
  const w = (f) => { c.font = `40px ${f}`; return c.measureText('mmmmWWlli10 가나다').width; };
  return ['serif', 'sans-serif', 'monospace'].some((g) => w(`"${name}", ${g}`) !== w(g));
}

/** 설정의 편집기 쪽에 있는 켜고 끄는 것들 */
const EDITOR_SETTINGS = ['editorComplete', 'editorColor', 'editorBrackets', 'editorSame', 'editorFold', 'editorAutoClose', 'editorDraft', 'shiftShift'];
/** 설정 창에서 켜고 끄기만 하는 것 모두 (PROC_SETTINGS 는 procs.js, AUTO_SETTINGS 는 autorefresh.js) */
const CHECKS = () => [...EDITOR_SETTINGS, ...PROC_SETTINGS, ...AUTO_SETTINGS, ...PW_SETTINGS, 'termJson'];

const Settings = {
  defaults: {
    theme: 'dark',          // dark | light | system
    xferAlert: true,        // 전송 진행률을 작업 표시줄에, 끝나면 깜빡임·알림
    uiFontSize: 13,
    termFontSize: 14,
    termFont: '"D2Coding", "D2Coding ligature", Consolas, "Malgun Gothic", "맑은 고딕", monospace',
    termScrollback: 3000,   // 터미널마다 기억하는 지나간 줄 수 (1,000줄에 약 2MB)
    cursorBlink: 'rest',    // 터미널 커서: rest(입력이 없으면 멈춤) | on(늘 깜빡임) | off
    downloadMode: 'pane',   // pane(로컬 패널 현재 폴더) | fixed(지정 폴더) | ask(매번 묻기)
    downloadDir: '',
    compactFolders: 'sftp', // sftp(SFTP·로컬) | all | off
    autoLocal: true,        // 보이는 내 PC 폴더가 바뀌면 목록도
    autoPw: true,           // 서버가 비밀번호를 바꾸라고 하면 목록의 다른 것으로
    autoRemote: true,       // 터미널에서 명령을 실행하면 서버 목록도
    rememberLastDir: true,
    confirmCloseTerm: true,
    confirmPaste: true,     // 터미널에 여러 줄을 붙여넣기 전에 확인
    termSuggest: true,      // 터미널에서 전에 친 명령을 흐린 글씨로 제안 (→ 로 채우기)
    termLinks: true,        // 터미널에 나온 파일:줄 을 Ctrl+클릭으로 편집기에서 열기
    termJson: true,         // 터미널·로그의 JSON 에 마우스를 대면 [{ } 보기 좋게]
    autoReconnect: true,    // 끊기면 자동으로 다시 연결 (exit 로 끝낸 셸, 인증 실패는 제외)
    openMode: 'both',       // 서버를 열 때(SSH): both(터미널+파일 한 탭) | term | files
    restoreTabs: 'ask',     // 켤 때 지난번 탭: ask(첫 화면에서 묻기) | auto(바로 열기) | off (tabsave.js)
    filesLayout: 'h',       // 로컬/원격 배치: h(좌/우) | v(위/아래)
    editorDefault: 'builtin', // 서버 글자 파일을 열 때: builtin(내장 편집기) | external(외부 프로그램)
    editorDiff: true,       // 내장 편집기에서 저장하기 전에 바뀐 줄을 보여 줌
    // 내장 편집기의 편한 기능 (editassist.js, drafts.js, everywhere.js)
    editorComplete: true,   // 치는 동안 자동 완성 목록
    editorColor: true,      // 문법 색
    editorBrackets: true,   // 괄호 짝 표시
    editorSame: true,       // 같은 단어 표시
    editorFold: true,       // 코드 접기 표시
    editorAutoClose: false, // 괄호·따옴표 자동으로 닫기
    editorDraft: true,      // 저장하지 않은 내용을 이 PC 에 임시 보관
    shiftShift: true,       // Shift 두 번으로 통합 검색
    // 실행 중인 스크립트 (procs.js)
    procCount: true,        // 서버 파일 아래에 개수 (보고 있는 탭만 1분마다 확인)
    procMark: true,         // 실행 중인 파일에 점, 저장·덮어쓰기 전에 알림
    procSudo: false,        // 다른 계정 것을 sudo 로 멈추기·출력 보기
    openDefault: null,      // 기본 편집 프로그램 {program, args, name} | null(Windows 기본)
    openScope: 'text',      // 기본 편집 프로그램 적용 대상: text(텍스트 파일만) | all
    openRules: [],          // 확장자별 [{exts: 'html htm', opener}]
    openFiles: {},          // 파일별 { key: {opener, label} }
    keys: {},               // 단축키 사용자 지정 { 동작 id: ['Ctrl+N', …] }
  },
  data: {},
  listeners: [],

  load() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('settings') || '{}'); } catch (_) {}
    // 이전 버전 값 이전
    if (saved.termFontSize == null && localStorage.getItem('termFontSize')) saved.termFontSize = parseInt(localStorage.getItem('termFontSize'), 10);
    if (saved.confirmCloseTerm == null && localStorage.getItem('confirmCloseTerm') === 'no') saved.confirmCloseTerm = false;
    this.data = { ...this.defaults, ...saved };
    this.apply();
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => this.apply());
    if (!this.data.xferAlert) this.tellMain();
  },

  /** 작업 표시줄·알림은 메인 프로세스가 한다 */
  tellMain() { api.call('app:xferAlert', this.data.xferAlert); },

  get(k) { return this.data[k]; },

  set(k, v) {
    this.data[k] = v;
    localStorage.setItem('settings', JSON.stringify(this.data));
    this.apply();
  },

  isLight() {
    const t = this.data.theme;
    return t === 'light' || (t === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
  },

  termTheme() { return this.isLight() ? TERM_THEME_LIGHT : TERM_THEME_DARK; },

  apply() {
    document.documentElement.classList.toggle('light', this.isLight());
    document.documentElement.style.setProperty('--fs', (this.data.uiFontSize || 13) + 'px');
    for (const fn of this.listeners) { try { fn(); } catch (_) {} }
  },

  onChange(fn) { this.listeners.push(fn); },

  /** 다운로드 대상 폴더 결정. null 이면 취소 */
  async downloadTarget(paneCwd) {
    const m = this.data.downloadMode;
    if (m === 'fixed' && this.data.downloadDir) {
      if (await api.call('local:exists', this.data.downloadDir)) return this.data.downloadDir;
      toast('설정의 다운로드 폴더가 없습니다: ' + this.data.downloadDir + '\n내 PC 패널 폴더로 받습니다.', 'error', 5000);
    }
    if (m === 'ask') return api.call('dialog:openDir');
    return paneCwd;
  },

  /** 터미널 글꼴 고르기: 목록 + 직접 입력 + 미리보기 */
  fontPicker(value) {
    const AUTO = this.defaults.termFont;
    const known = TERM_FONTS.filter(([n]) => hasFont(n));
    const sel = el('select.input', { style: { width: 'auto' } },
      el('option', { value: AUTO }, '자동 (권장)'),
      known.map(([n, ko]) => el('option', { value: fontStack(n) }, ko ? `${ko} (${n})` : n)),
      el('option', { value: 'custom' }, '직접 입력…'));
    const text = el('input.input', { value, placeholder: '예) "D2Coding", Consolas, monospace' });
    sel.value = [...sel.options].some((o) => o.value === value) ? value : 'custom';
    const get = () => (sel.value === 'custom' ? text.value.trim() || AUTO : sel.value);
    const preview = el('div.font-preview', '$ ls -al /home  가나다라 0O 1lI | {}');
    const sync = () => { text.style.display = sel.value === 'custom' ? '' : 'none'; preview.style.fontFamily = get(); };
    sel.addEventListener('change', () => { if (sel.value !== 'custom') text.value = sel.value; sync(); if (sel.value === 'custom') text.focus(); });
    text.addEventListener('input', sync);
    sync();
    return { el: el('div', el('div.inline', sel, text), preview), get };
  },

  /** 한 줄. hint: 늘 보이는 짧은 설명, more: "자세히" 를 눌러야 보이는 설명 */
  row(label, input, hint, more) {
    return el('div.form-row', el('label.form-label', label), el('div.form-input', input, hint || more ? el('div.hint', hint || null, more ? el('details.hint-more', el('summary', '자세히'), more) : null) : null));
  },

  /** 설정 창에 들어갈 칸들 */
  form() {
    const d = { ...this.data };
    const row = Settings.row;
    const seg = (key, opts) => {
      const wrap = el('div.seg');
      for (const [v, label] of opts) {
        const b = el('button' + (d[key] === v ? '.on' : ''), { type: 'button' }, label);
        b.addEventListener('click', () => {
          d[key] = v;
          [...wrap.children].forEach((x) => x.classList.toggle('on', x === b));
          if (key === 'theme') this.set('theme', v); // 즉시 미리보기
          syncDl();
        });
        wrap.append(b);
      }
      return wrap;
    };
    const num = (key, min, max) => {
      const i = el('input.input.port', { type: 'number', value: d[key], min, max });
      i.addEventListener('input', () => {
        const v = parseInt(i.value, 10);
        if (v >= min && v <= max) { d[key] = v; this.set(key, v); }
      });
      return i;
    };
    const termFont = this.fontPicker(d.termFont);
    const dlDir = el('input.input', { value: d.downloadDir, placeholder: '예) D:\\다운로드' });
    const dlPick = el('button.btn.small', { type: 'button', onclick: async () => { const r = await api.call('dialog:openDir'); if (r) dlDir.value = r; } }, '찾아보기');
    const dlRow = row('', el('div.inline', dlDir, dlPick));
    const syncDl = () => { dlRow.style.display = d.downloadMode === 'fixed' ? '' : 'none'; };
    const remember = el('input', { type: 'checkbox', checked: d.rememberLastDir });
    const confirmTerm = el('input', { type: 'checkbox', checked: d.confirmCloseTerm });
    const confirmPaste = el('input', { type: 'checkbox', checked: d.confirmPaste !== false });
    const termSug = el('input', { type: 'checkbox', checked: d.termSuggest !== false });
    const termLnk = el('input', { type: 'checkbox', checked: d.termLinks !== false });
    const autoRe = el('input', { type: 'checkbox', checked: d.autoReconnect !== false });
    const xferAlert = el('input', { type: 'checkbox', checked: d.xferAlert });
    const before = { ...this.data };
    const style0 = d.termStyle = Keys.termStyle(); // 단축키(keys)에서 읽은 값. 따로 저장하지 않는다
    const editStyle0 = d.editStyle = Keys.styleOf(EDIT_STYLES);
    d.xferPolicy = Transfers.policy; // 전송 줄에 있는 것과 같은 값. 여기에는 따로 저장하지 않는다
    const policy = el('select.input', { style: { width: 'auto' }, onchange: () => { d.xferPolicy = policy.value; } }, [...$('#xferPolicy').options].map((o) => el('option', { value: o.value }, o.textContent)));
    policy.value = d.xferPolicy;
    const marks = Object.fromEntries(CHECKS().map((k) => [k, el('input', { type: 'checkbox', checked: !!d[k] })]));
    const mark = (k, text) => el('label.check', marks[k], ' ' + text);
    const ow = OpenWith.settingsSection(d);
    const bak = Backups.settingsSection(row);
    const boot = this.startupSection(row);

    const pages = {
      view: ['화면', el('div.set-page',
      row('테마', seg('theme', [['dark', '어두운'], ['light', '밝은'], ['system', PC.os + ' 설정 따름']])),
      row('화면 글자 크기', el('div.inline', num('uiFontSize', 10, 22), el('span.muted', 'px  (기본 13)'))),
      row('터미널 글자 크기', el('div.inline', num('termFontSize', 8, 32), el('span.muted', 'px  (터미널에서 Ctrl+= / Ctrl+- 로도 조절)'))),
      row('터미널 글꼴', termFont.el, '이 PC 에 설치된 글꼴만 나옵니다. 한글 고정폭 글꼴(D2Coding 등)을 설치하면 정렬이 더 깔끔합니다.'))],
      files: ['파일', el('div.set-page',
      row('다운로드 위치', seg('downloadMode', [['pane', '내 PC 패널의 현재 폴더'], ['fixed', '지정한 폴더'], ['ask', '매번 묻기']]),
        '◀ 다운로드 버튼·F6·우클릭 다운로드에 적용됩니다. 내 PC 패널로 끌어다 놓으면 놓은 곳으로 받습니다.'),
      dlRow,
      row('같은 이름이 있으면', policy, '올리거나 받을 곳에 같은 이름의 파일이 있을 때 할 일입니다. 모든 서버에 적용됩니다.', '아래 전송 목록을 펼쳐도 바꿀 수 있습니다. "덮어쓰기"로 두면 더는 묻지 않습니다. 물어보는 창에서 Enter 를 눌러도 덮어쓰지는 않습니다.'),
      row('내 PC/서버 배치', seg('filesLayout', [['h', '좌/우'], ['v', '위/아래']]), '⋯ 파일 더보기에서도 바꿀 수 있습니다.'),
      row('폴더 한 줄로 합쳐 보기', seg('compactFolders', [['sftp', 'SFTP·내 PC'], ['all', 'FTP·클라우드 포함 모두'], ['off', '끄기']]),
        '하위 폴더가 하나뿐인 폴더를 "src/main/java/com/…" 한 줄로 보여 줍니다.', '더블클릭하면 맨 안쪽으로 바로 들어갑니다. FTP와 클라우드 저장소는 느려질 수 있습니다.'),
      row('저절로 새로 고침', el('div', mark('autoLocal', '내 PC 폴더가 바뀌면 목록에 바로 보이기'), mark('autoRemote', '터미널에서 명령을 실행하면 서버 파일 목록도 새로 고치기')),
        '보이는 폴더만 확인합니다. 새로 생긴 파일은 잠깐 색으로 표시합니다.', '서버는 명령의 출력이 나오는 동안 몇 초마다, 그리고 끝났을 때 다시 읽습니다. 다른 사람이나 예약 작업이 바꾼 것은 ' + Keys.label('files.refresh') + ' 로 새로 고치세요.'),
      row('', el('label.check', xferAlert, ' 전송을 작업 표시줄에 표시하고, 끝나면 알리기'),
        null, '보내거나 받는 동안 작업 표시줄 아이콘에 진행률이 보이고, 실패하면 빨갛게 바뀝니다. 다른 창을 보고 있을 때 끝나면 깜빡이고, 10초 넘게 걸린 것은 ' + PC.os + ' 알림으로도 알립니다.'),
      row('', el('label.check', remember, ' 서버마다 마지막으로 본 폴더 기억 (서버 시작 폴더가 비어 있을 때)')),
      bak.node,
      ow.node)],
      editor: ['편집기', el('div.set-page',
      row('자동 완성', mark('editorComplete', '치는 동안 낱말 제안 목록 보기'), 'Tab 이나 Enter 로 넣고 Esc 로 닫습니다.',
        '이 파일에 있는 이름, 그 언어의 키워드, 코드 틀(sout, fori, psvm 등)을 제안합니다. 꺼도 ' + Keys.label('edit.complete') + ' 로는 열 수 있습니다.'),
      row('화면 표시', el('div', mark('editorColor', '문법 색 입히기 (Java·C·Pro*C·JS·Python·SQL·셸 등)'), mark('editorBrackets', '괄호 짝 표시'), mark('editorSame', '커서가 놓인 단어와 같은 단어 표시'), mark('editorFold', '줄 번호 옆에 코드 접기 표시'))),
      row('입력', mark('editorAutoClose', '괄호와 따옴표를 열면 자동으로 닫기')),
      row('임시 보관', mark('editorDraft', '저장하지 않은 내용을 이 PC 에 보관했다가 되살리기'), '프로그램이 갑자기 꺼져도 고치던 내용이 남습니다.', '암호화해서 저장하고, 서버에 저장하거나 버리면 지웁니다. 30일이 지난 것도 지웁니다. 끄면 보관해 둔 것을 모두 지웁니다.'),
      row('통합 검색', mark('shiftShift', 'Shift 를 두 번 누르면 열기'), '기능·파일·서버·설정을 한 칸에서 찾아 바로 실행합니다.', '예) 편집기에서 Shift 두 번 → "리팩토링" → 이름 한꺼번에 바꾸기. 꺼도 ' + Keys.label('app.everywhere') + ' 로는 열 수 있습니다.'),
      row('편집기 단축키', seg('editStyle', [...Object.entries(EDIT_STYLES).map(([m, x]) => [m, x.label]), ...(editStyle0 === 'custom' ? [['custom', '직접 지정']] : [])]),
        '"IntelliJ 그대로"는 Ctrl+W 가 선택 넓히기, Ctrl+Y 가 줄 삭제입니다. 편집기 탭은 Ctrl+F4 로 닫습니다.', el('div', '하나씩 바꾸려면 ', el('button.btn.small', { type: 'button', onclick: () => Help.open('keys') }, '단축키 보기·바꾸기'))))],
      term: ['연결 · 터미널', el('div.set-page',
      row('서버를 열 때', seg('openMode', [['both', '터미널 + 파일'], ['term', '터미널만'], ['files', '파일만']]),
        'SSH 서버를 연결했을 때 보일 화면입니다.', '연 뒤에도 탭 바로 아래 🗂 파일 · ⌨ 터미널 버튼으로 언제든 켜고 끌 수 있습니다. FTP 서버와 클라우드 저장소(S3·WebDAV)는 항상 파일만 엽니다.'),
      row('켤 때 지난번 탭', seg('restoreTabs', [['ask', '물어보기'], ['auto', '바로 다시 열기'], ['off', '열지 않기']]),
        '프로그램을 끌 때 열려 있던 서버를 보던 폴더 그대로 다시 엽니다.', '비밀번호를 저장하지 않은 서버는 하나씩 묻습니다. 목록에 저장하지 않고 바로 연결한 주소는 다시 열지 않습니다. 직접 닫은 탭은 다시 열지 않습니다.'),
      row('', el('label.check', autoRe, ' 연결이 끊기면 자동으로 다시 연결 (터미널·파일 탭)'),
        null, '3초 → 10초 → 30초 → 1분 간격으로 시도합니다. 안 보이는 탭은 그 탭을 열 때 연결합니다. exit 로 직접 끝낸 셸과 비밀번호가 틀린 경우는 다시 연결하지 않습니다. 터미널은 끊기기 전 폴더로 돌아갑니다.'),
      row('터미널 단축키', seg('termStyle', [...Object.entries(TERM_STYLES).map(([m, x]) => [m, x.label]), ...(style0 === 'custom' ? [['custom', '직접 지정']] : [])]),
        '윈도우식은 Ctrl+C / Ctrl+V 로 복사·붙여넣기, 리눅스식은 Ctrl+Shift+C / Ctrl+Shift+V 입니다.', el('div', Keys.termStyleTable(),
          'Ctrl+C 는 두 방식 모두 글자를 선택했으면 복사, 아니면 실행 중인 명령을 멈춥니다. vi·screen 같은 전체 화면 프로그램 안에서는 복사·붙여넣기 말고는 Ctrl 키를 그 프로그램에 그대로 넘깁니다. 윈도우식에서 vi 의 블록 선택(Ctrl+V)은 Ctrl+Q 를 쓰세요. 키를 하나씩 바꾸려면 F1 → 단축키.')),
      row('', el('label.check', confirmTerm, ' 연결된 터미널 탭을 닫을 때 확인')),
      row('', el('label.check', confirmPaste, ' 터미널에 여러 줄을 붙여넣기 전에 내용을 보여 주고 확인')),
      row('', el('label.check', termSug, ' 터미널에서 전에 친 명령을 흐린 글씨로 제안'),
        '→ 또는 End 로 채웁니다.', 'Ctrl+→ 는 한 단어씩 채웁니다. Tab 은 셸의 원래 자동완성입니다. 기록은 이 PC에만 서버별로 저장되며, 화면에 안 보이는 입력(비밀번호)과 공백으로 시작하는 명령은 저장하지 않습니다. 터미널 우클릭 메뉴에서 지울 수 있습니다.'),
      row('', el('label.check', termLnk, ` 터미널에 나온 파일:줄 을 ${PC.mac ? '⌘' : 'Ctrl'}+클릭으로 편집기에서 열기`), '컴파일 오류나 스택 추적에 나온 파일의 그 줄을 엽니다.'),
      row('', mark('termJson', '터미널·로그의 JSON 에 마우스를 대면 [{ } 보기 좋게] 보이기'), '꺼도 우클릭 메뉴에서 볼 수 있습니다.'),
      row('서버에서 실행 중인 스크립트', el('div', mark('procCount', '서버 파일 아래에 개수 표시'), mark('procMark', '실행 중인 파일에 점을 찍고, 저장하거나 덮어쓰기 전에 알리기'), mark('procSudo', '다른 계정이 실행한 것도 sudo 로 멈추기·출력 보기')),
        '⋯ 더보기 → 🏃 서버에서 실행 중인 스크립트, 또는 ' + Keys.label('app.procs') + ' 로 엽니다.', '개수는 보고 있는 탭의 서버에만 1분마다 물어봅니다. sudo 는 이 계정에 권한이 있는 서버에서만 됩니다. 켜도 다른 계정 것을 멈추거나 출력을 볼 때만 쓰고, 비밀번호는 접속해 있는 동안만 기억합니다.'))],
      perf: ['고급', el('div.set-page',
      el('div.hint', '보통은 바꾸지 않아도 됩니다.'),
      row('기억할 줄 수', seg('termScrollback', [[1000, '1천'], [3000, '3천 (기본)'], [5000, '5천'], [10000, '1만'], [30000, '3만']]),
        '터미널에서 위로 올려 볼 수 있는 지나간 출력입니다.', '많을수록 메모리를 더 씁니다: 가득 찬 터미널 하나에 1천 줄마다 약 2MB. 줄이면 넘치는 줄은 지워집니다.'),
      row('커서 깜빡임', seg('cursorBlink', [['rest', '쉬면 멈춤 (기본)'], ['on', '늘 깜빡임'], ['off', '깜빡이지 않음']]),
        null, '깜빡이는 동안 CPU 를 조금씩 씁니다. "쉬면 멈춤"은 10초 동안 입력이 없으면 켜진 채로 멈추고, 키를 누르면 다시 깜빡입니다.'),
      boot.nodes)],
      security: ['보안', el('div.set-page',
      row('비밀번호가 만료되면', mark('autoPw', '비밀번호 목록에 있는 다른 비밀번호로 알아서 바꾸기'),
        '서버가 접속할 때 지금 바꾸라고 하면 바꾸고, 무엇으로 바꿨는지 알려 줍니다.', '비밀번호를 "여러 개 자동 시도"로 저장한 서버에서만 합니다. 목록에서 지금 것 바로 다음 것부터 쓰고, 서버가 받아들이지 않으면 그다음 것을 씁니다. 끄거나 목록에 쓸 것이 없으면 새 비밀번호를 묻습니다. "N일 후 만료" 안내만 있을 때는 바꾸지 않습니다. 같은 계정을 여럿이 쓰면 다른 사람도 새 비밀번호로 접속해야 합니다.'),
      row('서버 확인 정보', el('button.btn.small', { type: 'button', onclick: () => Profiles.knownHosts() }, '기억한 서버 확인 정보…'),
        '접속한 곳이 전과 같은 서버인지 확인하는 고유 키(호스트 키)입니다.', '처음 접속할 때 자동으로 기억하고, 다음에 키가 달라져 있으면 접속하기 전에 알려 줍니다. 서버를 다시 설치해서 키가 바뀐 것이라면 새 키로 바꾸면 됩니다.'))],
    };
    return { d, pages, before, style0, editStyle0, marks, ow, syncDl, termFont, dlDir, xferAlert, remember, confirmTerm, confirmPaste, termSug, termLnk, autoRe, bak, boot };
  },

  /** 켜지기 전에 정해야 해서 설정 파일이 따로인 것들 (main/startup.js). 다시 켜면 적용된다 */
  startupSection(row) {
    const gpu = el('input', { type: 'checkbox', disabled: true });
    const threads = el('select.input', { disabled: true, style: { width: 'auto' } }, [[2, '2개 (기본)'], [4, '4개'], [8, '8개']].map(([v, t]) => el('option', { value: v }, t)));
    let was = null;
    const now = () => ({ gpu: gpu.checked, threads: +threads.value });
    api.call('app:startup').then((s) => { gpu.checked = s.gpu; threads.value = String(s.threads); was = JSON.stringify(now()); gpu.disabled = threads.disabled = false; }).catch(() => {});
    const changed = () => was !== null && JSON.stringify(now()) !== was;
    return {
      nodes: [
        row('동시에 처리할 파일 작업 수', threads, PC.win ? '프로그램을 다시 켜면 적용됩니다.' : 'Windows 에서만 적용됩니다.',
          '느린 네트워크 드라이브를 여러 개 쓰면 늘려 보세요. 하나에 메모리를 8MB쯤 씁니다.'),
        row('그래픽 가속', el('label.check', gpu, ' 그래픽 카드로 화면 그리기'), '화면이 느리거나 끊길 때 켜 보세요. 메모리를 40MB쯤 더 씁니다. 프로그램을 다시 켜면 적용됩니다.'),
      ],
      changed,
      save: async () => { if (!changed()) return false; await api.call('app:setStartup', now()); return true; },
    };
  },

  /** 찾는 말이 모두 들어 있는 설정 항목 (비슷한 말도, hasWord). 이름에 그대로 있는 것 먼저. 반환 [{ tab, tabLabel, i, label }] */
  search(text, pages) {
    const words = searchWords(text);
    if (!words.length) return [];
    const out = [];
    for (const [tab, [tabLabel, page]] of Object.entries(pages)) {
      [...page.querySelectorAll('.form-row')].forEach((r, i) => {
        const hint = r.querySelector('.hint'), all = r.textContent.toLowerCase();
        if (!words.every((w) => hasWord(tabLabel + ' ' + all, w))) return;
        const label = r.querySelector('.form-label').textContent.trim() || [...r.querySelectorAll('.check')].map((c) => c.textContent.trim())[0];
        if (!label) return;
        const head = all.slice(0, hint ? all.length - hint.textContent.length : undefined);
        out.push({ tab, tabLabel, i, label, top: words.every((w) => head.includes(w)) ? 2 : words.every((w) => hasWord(head, w)) ? 1 : 0 });
      });
    }
    return out.sort((a, b) => b.top - a.top);
  },

  /** at: 도움말에서 찾은 항목 { tab, i } — 그 탭을 열고 그 줄을 보여 준다 */
  async open(at) {
    const { d, pages, before, style0, editStyle0, marks, ow, syncDl, termFont, dlDir, xferAlert, remember, confirmTerm, confirmPaste, termSug, termLnk, autoRe, bak, boot } = this.form();
    const tabs = el('div.seg.set-tabs');
    let cur;
    const show = (k) => {
      cur = k;
      hits.classList.add('hidden');
      for (const b of tabs.children) b.classList.toggle('on', b.dataset.k === k);
      for (const [id, [, page]] of Object.entries(pages)) page.classList.toggle('hidden', id !== k);
    };
    // 찾기: 치는 동안에는 찾은 것이 설정 자리에 나오고, 고르면 그 탭의 그 줄로 간다
    const q = el('input.input.set-find', { type: 'search', spellcheck: false, placeholder: '설정 찾기 — 예) 글꼴, 다운로드', 'aria-label': '설정 찾기' });
    const hits = el('div.set-hits.hidden'), st = { active: 0 };
    let found = [];
    const goTo = (h, focus) => {
      show(h.tab);
      for (const r of body.querySelectorAll('.form-row.found')) r.classList.remove('found');
      const r = pages[h.tab][1].querySelectorAll('.form-row')[h.i];
      if (!r) return;
      r.classList.add('found');
      r.scrollIntoView({ block: 'center' });
      const c = focus && r.querySelector('input:not([disabled]), select:not([disabled]), button');
      if (c) c.focus({ preventScroll: true });
    };
    const find = () => {
      const words = wordsOf(q.value);
      if (!words.length) return show(cur);
      found = this.search(q.value, pages);
      st.active = 0;
      for (const [, page] of Object.values(pages)) page.classList.add('hidden');
      for (const b of tabs.children) b.classList.remove('on');
      hits.classList.remove('hidden');
      hits.replaceChildren(...found.map((h, i) => pickRow({ name: h.label, sub: h.tabLabel }, !i, words, () => goTo(h, true))));
      if (!found.length) hits.append(el('div.muted.lp-none', '맞는 설정이 없습니다. 다른 말로 찾아 보세요.'));
    };
    q.addEventListener('input', find);
    q.addEventListener('click', () => { if (q.value) find(); }); // 고른 뒤에 다시 누르면 찾은 것을 또 보인다
    pickKeys(q, hits, st, () => { if (!hits.classList.contains('hidden') && found[st.active]) goTo(found[st.active], true); });
    // Enter 로 저장되거나 Esc 로 창이 닫히지 않게. 찾는 말이 없을 때의 Esc 는 그대로 창을 닫는다
    q.modalKey = (e) => {
      if (e.key === 'Enter' || e.isComposing) return true; // 한글을 조합하는 중의 Esc 는 입력기 것
      if (e.key !== 'Escape' || !q.value) return false;
      e.preventDefault(); e.stopPropagation();
      q.value = ''; find();
      return true;
    };
    for (const [k, [label]] of Object.entries(pages)) tabs.append(el('button', { type: 'button', dataset: { k }, onclick: () => show(k) }, label));
    const body = el('div.form.settings-grid', el('div.set-top', tabs, q), hits, Object.values(pages).map(([, page]) => page));
    show(at ? at.tab : 'view');
    syncDl();
    const snap = () => JSON.stringify([d, CHECKS().map((k) => marks[k].checked), termFont.get(), dlDir.value, xferAlert.checked, remember.checked, confirmTerm.checked, confirmPaste.checked, termSug.checked, autoRe.checked, ow.collect(), bak.changed(), boot.changed()]);
    const opened = snap();

    const ok = await modal({
      title: '⚙ 환경 설정', width: 720, body, dirty: () => snap() !== opened,
      onOpen: () => { if (at) goTo(at); },
      buttons: [{ label: '취소', value: false }, { label: '저장', primary: true, value: true }],
    });
    if (!ok) {
      // 미리보기로 바꾼 값 되돌리기
      this.data = before;
      localStorage.setItem('settings', JSON.stringify(this.data));
      this.apply();
      return;
    }
    d.termFont = termFont.get();
    d.downloadDir = dlDir.value.trim();
    d.xferAlert = xferAlert.checked;
    d.rememberLastDir = remember.checked;
    d.confirmCloseTerm = confirmTerm.checked;
    d.confirmPaste = confirmPaste.checked;
    d.termSuggest = termSug.checked;
    d.termLinks = termLnk.checked;
    d.autoReconnect = autoRe.checked;
    for (const k of CHECKS()) d[k] = marks[k].checked;
    if (d.downloadMode === 'fixed' && !d.downloadDir) { d.downloadMode = 'pane'; toast('다운로드 폴더가 비어 있어 "내 PC 패널의 현재 폴더"로 설정했습니다.', 'info'); }
    Object.assign(d, ow.collect());
    for (const k of [...CHECKS(), 'editorDefault', 'editorDiff', 'termScrollback', 'cursorBlink', 'openDefault', 'openScope', 'openRules', 'openFiles', 'termFont', 'downloadDir', 'xferAlert', 'rememberLastDir', 'confirmCloseTerm', 'confirmPaste', 'termSuggest', 'termLinks', 'autoReconnect', 'openMode', 'restoreTabs', 'downloadMode', 'compactFolders', 'filesLayout', 'theme']) this.data[k] = d[k];
    localStorage.setItem('settings', JSON.stringify(this.data));
    this.apply();
    this.tellMain();
    if (d.xferPolicy !== Transfers.policy) Transfers.setPolicy(d.xferPolicy);
    if (d.termStyle !== style0) Keys.setTermStyle(d.termStyle);
    if (d.editStyle !== editStyle0) Keys.setStyle(EDIT_STYLES, d.editStyle);
    try { await bak.save(); } catch (e) { return toast('이전 버전 보관 설정을 바꾸지 못했습니다: ' + e.message, 'error', 6000); }
    let restart = false;
    try { restart = await boot.save(); } catch (e) { return toast('고급 설정을 바꾸지 못했습니다: ' + e.message, 'error', 6000); }
    if (restart) toast('설정을 저장했습니다. 파일 작업 수와 그래픽 가속은 프로그램을 다시 켜면 적용됩니다.', 'ok', 5000);
    else toast('설정을 저장했습니다.', 'ok', 1500);
  },
};
