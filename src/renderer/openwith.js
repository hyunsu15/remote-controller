'use strict';
/*
 * 열기 프로그램 지정
 * 우선순위: 파일별 지정 > 확장자별 규칙 > 기본 편집 프로그램 > 내장 편집기(서버의 글자 파일) > Windows 기본 연결 프로그램
 * opener: null | {kind:'system'} | {kind:'builtin'} | {program, args, name}
 * 설정(Settings): editorDefault, editorDiff, openDefault, openScope('text'|'all'), openRules [{exts, opener}], openFiles {key: {opener, label}}
 */

/** "기본 편집 프로그램"을 텍스트 파일에만 쓸 때 제외할 확장자 (Windows 기본 프로그램으로 엶) */
const OPEN_BINARY_EXTS = new Set(('png jpg jpeg gif bmp webp ico tif tiff psd heic mp3 wav flac ogg m4a aac mp4 mkv avi mov wmv webm '
  + 'pdf doc docx xls xlsx xlsm ppt pptx hwp hwpx odt ods odp rtf zip 7z rar tar gz tgz bz2 xz zst jar war ear '
  + 'exe dll msi iso img bin class so o a db sqlite mdb accdb ttf otf woff woff2 lnk').split(' '));

/** 보통 고치지 않고 보기만 하는 파일. 열 때 "편집 후 저장하면…" 안내를 하지 않는다 (고쳐서 저장하면 올라가는 것은 같음) */
const VIEW_ONLY_EXTS = new Set(('png jpg jpeg gif bmp webp ico tif tiff heic mp3 wav flac ogg m4a aac mp4 mkv avi mov wmv webm '
  + 'pdf zip 7z rar tar gz tgz bz2 xz zst jar war ear exe dll msi iso img').split(' '));

const OpenWith = {
  editors: null,

  async loadEditors() {
    if (!this.editors) { try { this.editors = await api.call('open:editors'); } catch (_) { this.editors = []; } }
    return this.editors;
  },

  ext(name) { const n = String(name).toLowerCase(); const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1) : ''; },
  /** "html, .htm *.xml Makefile" → ['html', '.htm', '.xml', 'makefile'] */
  tokens(exts) { return String(exts || '').toLowerCase().split(/[\s,;]+/).map((t) => t.replace(/^\*(?=\.)/, '')).filter(Boolean); },
  /** "html" → *.html, ".bashrc" → 이름이 .bashrc 로 끝남, "makefile" → 이름이 makefile 인 파일도 */
  matchToken(name, t) {
    const n = String(name).toLowerCase();
    if (t.startsWith('.')) return n.endsWith(t);
    return n === t || n.endsWith('.' + t);
  },
  /** 이 파일에 쓸 확장자 규칙 토큰 (예: html / .bashrc / makefile) */
  ruleToken(name) {
    const e = this.ext(name);
    if (e) return e;
    return String(name).toLowerCase();
  },

  fileKey(pane, p) { return pane.isRemote ? `r:${pane.tab.profile.id}:${p}` : 'l:' + p.toLowerCase(); },
  fileLabel(pane, p) { return pane.isRemote ? `${pane.tab.profile.name || pane.tab.profile.host}: ${p}` : p; },

  name(o) {
    if (!o || o.kind === 'system') return `${PC.os} 기본 프로그램`;
    if (o.kind === 'builtin') return '내장 편집기';
    if (o.kind === 'ask') return 'Windows 연결 프로그램 창';
    return o.name || String(o.program || '').split(/[\\/]/).pop().replace(/\.exe$/i, '');
  },

  /** external: 내장 편집기는 빼고 외부 프로그램 중에서만 */
  resolve(pane, entry, external) {
    const f = (Settings.get('openFiles') || {})[this.fileKey(pane, entry.path)];
    if (f && f.opener) return { opener: f.opener, source: 'file' };
    for (const r of Settings.get('openRules') || []) {
      if (r.opener && this.tokens(r.exts).some((t) => this.matchToken(entry.name, t))) return { opener: r.opener, source: 'ext', rule: r };
    }
    const d = Settings.get('openDefault');
    if (d && d.program && (Settings.get('openScope') === 'all' || !OPEN_BINARY_EXTS.has(this.ext(entry.name)))) return { opener: d, source: 'default' };
    if (external || !pane.isRemote || Settings.get('editorDefault') === 'external') return { opener: null, source: 'system' };
    const why = this.notBuiltin(entry);
    return why ? { opener: null, source: 'system', why } : { opener: { kind: 'builtin' }, source: 'builtin' };
  },

  /** 내장 편집기로 열지 않는 까닭 (열 수 있으면 '') */
  notBuiltin(entry) {
    if (OPEN_BINARY_EXTS.has(this.ext(entry.name))) return '글자 파일이 아니어서 외부 프로그램으로 엽니다.\n';
    if (entry.size > EDITOR_MAX) return `내장 편집기로 열기에는 커서(${fmtSize(entry.size)}) 외부 프로그램으로 엽니다.\n`;
    return '';
  },

  /** 우클릭 → 더보기: 더블클릭했을 때와 다른 쪽(내장 편집기 ↔ 외부 프로그램)으로 열기 */
  otherItem(pane, entry) {
    const cur = this.resolve(pane, entry).opener;
    if (cur && cur.kind === 'builtin') {
      const ext = this.resolve(pane, entry, true).opener || { kind: 'system' };
      return { label: `외부 프로그램으로 열기 — ${this.name(ext)}`, action: () => pane.tab.editRemote(entry, ext) };
    }
    return this.notBuiltin(entry) ? null : { label: '✎ 내장 편집기로 열기', action: () => pane.tab.editRemote(entry, { kind: 'builtin' }) };
  },

  sourceText(r) {
    return { file: '이 파일만 지정', ext: `확장자 규칙 (${r.rule ? r.rule.exts : ''})`, default: '기본 편집 프로그램', builtin: '⚙ 설정 → 파일', system: `${PC.os} 기본 연결` }[r.source];
  },

  /** 등록된 프로그램 후보: 설치된 편집기 + 설정에 쓰인 프로그램 (중복 제거) */
  async candidates(extra = []) {
    const list = [];
    const seen = new Set();
    const add = (o) => {
      if (!o || !o.program) return;
      const k = o.program.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      list.push({ program: o.program, name: this.name(o), args: o.args || '' });
    };
    extra.forEach(add);
    add(Settings.get('openDefault'));
    (Settings.get('openRules') || []).forEach((r) => add(r.opener));
    Object.values(Settings.get('openFiles') || {}).forEach((f) => add(f.opener));
    (await this.loadEditors()).forEach(add);
    return list;
  },

  /**
   * 프로그램 고르기 칸 (설정 창에서 사용). value: opener|null
   * 반환 요소의 .get() → opener|null
   */
  picker(value, { allowSystem = true, systemLabel = `${PC.os} 기본 프로그램` } = {}) {
    let cur = value && value.program ? { ...value } : null;
    const btn = el('button.btn.small.ow-pick', { type: 'button' });
    const args = el('input.input.ow-args.mono', { placeholder: '인수 (선택, %f = 파일)', title: '프로그램에 넘길 인수. %f 자리에 파일 경로가 들어가고, %f 가 없으면 맨 뒤에 붙습니다.', value: (cur && cur.args) || '' });
    const sync = () => {
      btn.textContent = (cur ? this.name(cur) : systemLabel) + ' ▾';
      btn.title = cur ? cur.program : systemLabel;
      args.style.display = cur ? '' : 'none';
    };
    btn.addEventListener('click', async () => {
      const cands = await this.candidates(cur ? [cur] : []);
      const r = btn.getBoundingClientRect();
      showMenu(r.left, r.bottom + 2, [
        ...cands.map((c) => ({ label: (cur && cur.program.toLowerCase() === c.program.toLowerCase() ? '✓ ' : '   ') + c.name, key: c.program.length > 48 ? '…' + c.program.slice(-46) : c.program, action: () => { cur = { program: c.program, name: c.name, args: args.value.trim() || c.args || '' }; args.value = cur.args; sync(); } })),
        cands.length && '-',
        { label: `찾아보기…${PC.win ? ' (exe 선택)' : ''}`, action: async () => { const p = await api.call('open:pickProgram'); if (p) { cur = { program: p, name: this.name({ program: p }), args: '' }; args.value = ''; sync(); } } },
        allowSystem && { label: (cur ? '   ' : '✓ ') + systemLabel, action: () => { cur = null; sync(); } },
      ].filter(Boolean));
    });
    const wrap = el('div.inline.ow-picker', btn, args);
    wrap.get = () => (cur ? { program: cur.program, name: cur.name, args: args.value.trim() } : null);
    sync();
    return wrap;
  },

  /** 우클릭 "열기 프로그램 선택…": 고른 프로그램으로 열고, 범위에 따라 기억 */
  async choose(pane, entry) {
    const cur = this.resolve(pane, entry);
    const cands = await this.candidates();
    const token = this.ruleToken(entry.name);
    const extLabel = this.ext(entry.name) ? `모든 .${token} 파일은 항상 이 프로그램으로` : `이름이 "${entry.name}" 인 파일은 항상 이 프로그램으로`;
    let options = [...cands, { system: true, name: `${PC.os} 기본 프로그램` }];
    let sel = cur.opener && cur.opener.program
      ? options.findIndex((o) => o.program && o.program.toLowerCase() === cur.opener.program.toLowerCase())
      : (['system', 'builtin'].includes(cur.source) ? -1 : options.length - 1);
    if (sel < 0) sel = cands.length ? 0 : options.length - 1;

    const list = el('div.ow-list');
    const args = el('input.input.mono', { placeholder: '인수 (선택) — %f 자리에 파일 경로, 없으면 맨 뒤에 붙음' });
    const renderList = () => {
      list.innerHTML = '';
      options.forEach((o, i) => {
        const radio = el('input', { type: 'radio', name: 'ow-prog', checked: i === sel });
        radio.addEventListener('change', () => { sel = i; args.value = o.args || ''; argsRow.style.display = o.system ? 'none' : ''; });
        list.append(el('label.ow-item', radio, el('span.ow-name', o.name), el('span.ow-path.muted.small', o.system ? '확장자에 연결된 프로그램 (브라우저일 수 있음)' : o.program)));
      });
    };
    const argsRow = el('div', { style: { marginTop: '6px' } }, args);
    const browse = el('button.btn.small', { type: 'button', onclick: async () => {
      const p = await api.call('open:pickProgram');
      if (!p) return;
      const i = options.findIndex((o) => o.program && o.program.toLowerCase() === p.toLowerCase());
      if (i >= 0) sel = i;
      else { options = [{ program: p, name: this.name({ program: p }), args: '' }, ...options]; sel = 0; }
      args.value = options[sel].args || '';
      argsRow.style.display = options[sel].system ? 'none' : '';
      renderList();
    } }, `찾아보기…${PC.win ? ' (exe)' : ''}`);
    const askBtn = el('button.btn.small', { type: 'button', title: 'Windows 의 "연결 프로그램" 창으로 이번만 열기' }, 'Windows 연결 프로그램 창…');

    const scopes = [['once', '이번만 이 프로그램으로 열기'], ['file', '이 파일은 항상 이 프로그램으로'], ['ext', extLabel], ['default', '모든 파일의 기본 편집 프로그램으로 (⚙ 설정)']];
    let scope = localStorage.getItem('owScope') || 'ext';
    const scopeBox = el('div.ow-scopes', scopes.map(([v, label]) => {
      const r = el('input', { type: 'radio', name: 'ow-scope', checked: scope === v });
      r.addEventListener('change', () => { scope = v; });
      return el('label.check', r, ' ' + label);
    }));

    renderList();
    if (options[sel]) { args.value = options[sel].args || ''; argsRow.style.display = options[sel].system ? 'none' : ''; }

    const body = el('div',
      el('div.muted.small', { style: { marginBottom: '6px' } }, `지금: ${this.name(cur.opener)}  ·  ${this.sourceText(cur)}`),
      list,
      el('div.inline', { style: { marginTop: '6px' } }, browse, PC.win ? askBtn : null),
      argsRow,
      el('div.form-sep', { style: { marginTop: '12px' } }, '적용 범위'),
      scopeBox,
      cur.source === 'file' ? el('div.hint', '이 파일에 따로 지정된 프로그램이 있습니다. "' + PC.os + ' 기본 프로그램 + 이 파일은 항상"을 고르거나 ⚙ 설정에서 지정을 지울 수 있습니다.') : null);

    const res = await modal({
      title: '열기 프로그램 선택 — ' + entry.name, width: 600, body,
      onOpen: (_box, close) => askBtn.addEventListener('click', () => close('ask')),
      buttons: [{ label: '취소', value: null }, { label: '열기', primary: true, value: () => 'ok' }],
    });
    if (!res) return;
    if (res === 'ask') return this.run(pane, entry, { kind: 'ask' });

    const o = options[sel];
    const opener = o.system ? null : { program: o.program, name: o.name, args: args.value.trim() };
    localStorage.setItem('owScope', scope);
    this.remember(pane, entry, opener, scope);
    return this.run(pane, entry, opener || { kind: 'system' });
  },

  remember(pane, entry, opener, scope) {
    if (scope === 'file') {
      const files = { ...(Settings.get('openFiles') || {}) };
      files[this.fileKey(pane, entry.path)] = { opener: opener || { kind: 'system' }, label: this.fileLabel(pane, entry.path) };
      Settings.set('openFiles', files);
      toast(`이 파일은 앞으로 ${this.name(opener)}(으)로 엽니다.`, 'ok', 2500);
    } else if (scope === 'ext') {
      const tok = this.ruleToken(entry.name); // 확장자, 없으면 파일 이름 전체
      const rules = (Settings.get('openRules') || []).map((r) => ({ ...r, exts: this.tokens(r.exts).filter((x) => x.replace(/^\./, '') !== tok).join(' ') })).filter((r) => r.exts);
      rules.unshift({ exts: tok, opener: opener || { kind: 'system' } });
      Settings.set('openRules', rules);
      // 이 파일에 따로 지정한 것이 있으면 확장자 규칙이 먹도록 지움
      const files = { ...(Settings.get('openFiles') || {}) };
      if (files[this.fileKey(pane, entry.path)]) { delete files[this.fileKey(pane, entry.path)]; Settings.set('openFiles', files); }
      toast(`${this.ext(entry.name) ? '.' + tok + ' 파일' : '"' + entry.name + '"'}은(는) 앞으로 ${this.name(opener)}(으)로 엽니다.`, 'ok', 2500);
    } else if (scope === 'default') {
      Settings.set('openDefault', opener);
      if (!opener) Settings.set('editorDefault', 'external');
      toast(opener ? `기본 편집 프로그램: ${this.name(opener)}` : `기본 편집 프로그램을 쓰지 않습니다 (${PC.os} 기본).`, 'ok', 2500);
    }
  },

  /** 정해진 프로그램으로 열기 */
  run(pane, entry, opener) {
    if (pane.isRemote) return pane.tab.editRemote(entry, opener);
    return pane.open(entry, opener);
  },

  /** 메뉴 표시용 이름 */
  menuName(pane, entry) { return this.name(this.resolve(pane, entry).opener); },

  /* ---------- 설정 창 구역 ---------- */
  settingsSection(data) {
    let editor = data.editorDefault || 'builtin';
    const editorSeg = el('div.seg', [['builtin', '내장 편집기'], ['external', '외부 프로그램']].map(([v, label]) => {
      const b = el('button' + (editor === v ? '.on' : ''), { type: 'button' }, label);
      b.addEventListener('click', () => { editor = v; [...b.parentNode.children].forEach((x) => x.classList.toggle('on', x === b)); });
      return b;
    }));
    const diff = el('input', { type: 'checkbox', checked: data.editorDiff !== false });
    const defPick = this.picker(data.openDefault, { systemLabel: `지정 안 함 (${PC.os} 기본)` });
    let scope = data.openScope || 'text';
    const scopeSeg = el('div.seg', [['text', '텍스트 파일만'], ['all', '모든 파일']].map(([v, label]) => {
      const b = el('button' + (scope === v ? '.on' : ''), { type: 'button' }, label);
      b.addEventListener('click', () => { scope = v; [...b.parentNode.children].forEach((x) => x.classList.toggle('on', x === b)); });
      return b;
    }));

    // 확장자 규칙
    const rules = (data.openRules || []).map((r) => ({ ...r }));
    const rulesBox = el('div.ow-rules');
    const rows = [];
    const renderRules = () => {
      rulesBox.innerHTML = '';
      rows.length = 0;
      if (!rules.length) rulesBox.append(el('div.muted.small', '규칙이 없습니다. 파일을 우클릭 → "열기 프로그램 선택…"에서 "모든 .확장자 파일은 항상"을 고르면 여기에 추가됩니다.'));
      rules.forEach((r, i) => {
        const exts = el('input.input.mono.ow-exts', { value: r.exts, placeholder: '예) html htm xml' });
        const pick = this.picker(r.opener && r.opener.program ? r.opener : null);
        const del = el('button.icon-btn.tiny', { type: 'button', title: '규칙 삭제', onclick: () => { collectRules(); rules.splice(i, 1); renderRules(); } }, '✕');
        rows.push({ exts, pick });
        rulesBox.append(el('div.inline.ow-rule', exts, pick, del));
      });
    };
    const collectRules = () => {
      rows.forEach((x, i) => { rules[i].exts = this.tokens(x.exts.value).join(' '); rules[i].opener = x.pick.get() || { kind: 'system' }; });
    };
    renderRules();
    const addRule = el('button.btn.small', { type: 'button', onclick: () => { collectRules(); rules.push({ exts: '', opener: null }); renderRules(); rows[rows.length - 1].exts.focus(); } }, '+ 규칙 추가');

    // 파일별 지정
    const files = { ...(data.openFiles || {}) };
    const filesBox = el('div.ow-files');
    const renderFiles = () => {
      filesBox.innerHTML = '';
      const keys = Object.keys(files);
      if (!keys.length) { filesBox.append(el('div.muted.small', '따로 지정한 파일이 없습니다. 파일을 우클릭 → "열기 프로그램 선택…"에서 "이 파일은 항상"을 고르면 여기에 추가됩니다.')); return; }
      for (const k of keys) {
        filesBox.append(el('div.inline.ow-file',
          el('span.mono.small.ow-file-path', { title: files[k].label || k }, files[k].label || k),
          el('span.small', '→ ' + this.name(files[k].opener)),
          el('button.icon-btn.tiny', { type: 'button', title: '지정 해제', onclick: () => { delete files[k]; renderFiles(); } }, '✕')));
      }
    };
    renderFiles();

    const row = (label, input, hint) => el('div.form-row', el('label.form-label', label), el('div.form-input', input, hint ? el('div.hint', hint) : null));
    const node = el('div',
      el('div.form-sep', '열기 프로그램'),
      row('서버 글자 파일', editorSeg, '서버 파일을 더블클릭했을 때 엽니다. 아래에서 프로그램을 정해 둔 파일은 그 프로그램으로 엽니다. 글자 파일이 아니거나 5MB 가 넘으면 늘 외부 프로그램으로 엽니다. 다른 쪽으로 한 번만 열려면 파일 우클릭 → 더보기.'),
      row('', el('label.check', diff, ' 내장 편집기에서 저장하기 전에 바뀐 줄을 보여 주고 확인')),
      row('기본 편집 프로그램', defPick, '파일을 열 때(서버 파일 편집 포함) 쓸 프로그램. Windows 에서 확장자가 브라우저 등에 연결되어 편집할 수 없을 때 지정하세요.'),
      row('적용 대상', scopeSeg, `"텍스트 파일만"이면 그림·PDF·오피스·압축 파일 등은 그대로 ${PC.os} 기본 프로그램으로 엽니다.`),
      row('확장자별', el('div', rulesBox, addRule), '여러 확장자는 띄어쓰기로 구분 (html htm). 확장자 없는 파일은 이름 그대로 (Makefile, .bashrc). 위에 있는 규칙이 먼저 적용됩니다.'),
      row('파일별 지정', filesBox, `우선순위: 파일별 지정 > 확장자별 > 기본 편집 프로그램 > 내장 편집기 > ${PC.os} 기본.`));

    return {
      node,
      collect: () => {
        collectRules();
        return {
          editorDefault: editor,
          editorDiff: diff.checked,
          openDefault: defPick.get(),
          openScope: scope,
          openRules: rules.filter((r) => this.tokens(r.exts).length),
          openFiles: files,
        };
      },
    };
  },
};
