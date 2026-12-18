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

const Settings = {
  defaults: {
    theme: 'dark',          // dark | light | system
    uiFontSize: 13,
    termFontSize: 14,
    termFont: '"D2Coding", "D2Coding ligature", Consolas, "Malgun Gothic", "맑은 고딕", monospace',
    downloadMode: 'pane',   // pane(로컬 패널 현재 폴더) | fixed(지정 폴더) | ask(매번 묻기)
    downloadDir: '',
    compactFolders: 'sftp', // sftp(SFTP·로컬) | all | off
    rememberLastDir: true,
    confirmCloseTerm: true,
    termSuggest: true,      // 터미널에서 전에 친 명령을 흐린 글씨로 제안 (→ 로 채우기)
    autoReconnect: true,    // 끊기면 자동으로 다시 연결 (exit 로 끝낸 셸, 인증 실패는 제외)
    filesTermAuto: false,   // 파일 탭을 열 때 아래 터미널도 같이 열기 (SSH)
    filesLayout: 'h',       // 로컬/원격 배치: h(좌/우) | v(위/아래)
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
  },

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
      toast('설정의 다운로드 폴더가 없습니다: ' + this.data.downloadDir + '\n로컬 패널 폴더로 받습니다.', 'error', 5000);
    }
    if (m === 'ask') return api.call('dialog:openDir');
    return paneCwd;
  },

  async open() {
    const d = { ...this.data };
    const row = (label, input, hint) => el('div.form-row', el('label.form-label', label), el('div.form-input', input, hint ? el('div.hint', hint) : null));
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
    const termFont = el('input.input', { value: d.termFont });
    const dlDir = el('input.input', { value: d.downloadDir, placeholder: '예) D:\\다운로드' });
    const dlPick = el('button.btn.small', { type: 'button', onclick: async () => { const r = await api.call('dialog:openDir'); if (r) dlDir.value = r; } }, '찾아보기');
    const dlRow = row('', el('div.inline', dlDir, dlPick));
    const syncDl = () => { dlRow.style.display = d.downloadMode === 'fixed' ? '' : 'none'; };
    const remember = el('input', { type: 'checkbox', checked: d.rememberLastDir });
    const confirmTerm = el('input', { type: 'checkbox', checked: d.confirmCloseTerm });
    const termSug = el('input', { type: 'checkbox', checked: d.termSuggest !== false });
    const autoRe = el('input', { type: 'checkbox', checked: d.autoReconnect !== false });
    const filesTerm = el('input', { type: 'checkbox', checked: !!d.filesTermAuto });
    const before = { ...this.data };
    const ow = OpenWith.settingsSection(d);

    const body = el('div.form.settings-grid',
      el('div.form-sep', '화면'),
      row('테마', seg('theme', [['dark', '어두운'], ['light', '밝은'], ['system', 'Windows 설정 따름']])),
      row('화면 글자 크기', el('div.inline', num('uiFontSize', 10, 22), el('span.muted', 'px  (기본 13)'))),
      row('터미널 글자 크기', el('div.inline', num('termFontSize', 8, 32), el('span.muted', 'px  (터미널에서 Ctrl+= / Ctrl+- 로도 조절)'))),
      row('터미널 글꼴', termFont, 'CSS 글꼴 목록. 한글 고정폭 글꼴(D2Coding 등)을 설치하면 정렬이 더 깔끔합니다.'),
      el('div.form-sep', '파일'),
      row('다운로드 위치', seg('downloadMode', [['pane', '로컬 패널의 현재 폴더'], ['fixed', '지정한 폴더'], ['ask', '매번 묻기']]),
        '◀ 다운로드 버튼·F6·우클릭 다운로드에 적용됩니다. 로컬 패널로 끌어다 놓으면 놓은 곳으로 받습니다.'),
      dlRow,
      row('로컬/원격 배치', seg('filesLayout', [['h', '좌/우'], ['v', '위/아래']]), '파일 창 툴바의 ⇆/⇅ 버튼으로도 바꿀 수 있습니다.'),
      row('폴더 압축 표시', seg('compactFolders', [['sftp', 'SFTP·로컬'], ['all', 'FTP 포함 모두'], ['off', '끄기']]),
        'IDE처럼 하위 폴더가 하나뿐인 폴더를 "src/main/java/com/…" 한 줄로 보여주고, 더블클릭하면 맨 안쪽으로 바로 들어갑니다. FTP는 느려질 수 있습니다.'),
      row('', el('label.check', remember, ' 프로파일별 마지막 원격 폴더 기억 (원격 시작 폴더가 비어 있을 때)')),
      ow.node,
      el('div.form-sep', '연결 · 터미널'),
      row('', el('label.check', autoRe, ' 연결이 끊기면 자동으로 다시 연결 (터미널·파일 탭)'),
        '3초 → 10초 → 30초 → 1분 간격으로 시도합니다. 안 보이는 탭은 그 탭을 열 때 연결합니다. exit 로 직접 끝낸 셸과 비밀번호가 틀린 경우는 다시 연결하지 않습니다. 터미널은 끊기기 전 폴더로 돌아갑니다.'),
      row('', el('label.check', confirmTerm, ' 연결된 터미널 탭을 닫을 때 확인')),
      row('', el('label.check', termSug, ' 터미널에서 전에 친 명령을 흐린 글씨로 제안'),
        '→ 또는 End 로 전부, Ctrl+→ 로 한 단어씩 채웁니다. Tab 은 셸의 원래 자동완성입니다. 기록은 이 PC에만 서버별로 저장되며, 화면에 안 보이는 입력(비밀번호)과 공백으로 시작하는 명령은 저장하지 않습니다. 터미널 우클릭 메뉴에서 지울 수 있습니다.'),
      row('', el('label.check', filesTerm, ' 파일 탭(SSH)을 열 때 아래에 터미널도 같이 열기'), '꺼 두어도 파일 탭 툴바의 "⌨ 터미널" 버튼이나 Ctrl+` 로 언제든 켜고 끌 수 있습니다.'),
      el('div.form-sep', '보안'),
      row('호스트 키', el('button.btn.small', { type: 'button', onclick: () => Profiles.knownHosts() }, '신뢰하는 호스트 키 관리…')));
    syncDl();

    const ok = await modal({
      title: '⚙ 환경 설정', width: 720, body,
      buttons: [{ label: '취소', value: false }, { label: '저장', primary: true, value: true }],
    });
    if (!ok) {
      // 미리보기로 바꾼 값 되돌리기
      this.data = before;
      localStorage.setItem('settings', JSON.stringify(this.data));
      this.apply();
      return;
    }
    d.termFont = termFont.value.trim() || this.defaults.termFont;
    d.downloadDir = dlDir.value.trim();
    d.rememberLastDir = remember.checked;
    d.confirmCloseTerm = confirmTerm.checked;
    d.termSuggest = termSug.checked;
    d.autoReconnect = autoRe.checked;
    d.filesTermAuto = filesTerm.checked;
    if (d.downloadMode === 'fixed' && !d.downloadDir) { d.downloadMode = 'pane'; toast('다운로드 폴더가 비어 있어 "로컬 패널의 현재 폴더"로 설정했습니다.', 'info'); }
    Object.assign(d, ow.collect());
    for (const k of ['openDefault', 'openScope', 'openRules', 'openFiles', 'termFont', 'downloadDir', 'rememberLastDir', 'confirmCloseTerm', 'termSuggest', 'autoReconnect', 'filesTermAuto', 'downloadMode', 'compactFolders', 'filesLayout', 'theme']) this.data[k] = d[k];
    localStorage.setItem('settings', JSON.stringify(this.data));
    this.apply();
    toast('설정을 저장했습니다.', 'ok', 1500);
  },
};
