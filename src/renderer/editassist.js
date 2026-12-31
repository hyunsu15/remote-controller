'use strict';
/**
 * 내장 편집기의 편한 기능들 (IntelliJ 를 본뜸): 자동 완성, 같은 단어 표시·고르기·바꾸기, 만든 곳·쓰인 곳, 줄 편집, 선택 넓히기, 접기.
 * EditorTab(editor.js)에 덧붙인다. 단축키는 keys.js 의 '내장 편집기' 묶음, 언어별 규칙은 editlang.js.
 */
const Pos = CodeMirror.Pos, cmpPos = CodeMirror.cmpPos;
const SAME_MAX = 1000;          // 한꺼번에 놓을 수 있는 커서 수
const WORD_RANGE = 3000;        // 자동 완성에서 위아래로 살펴볼 줄 수
const NOT_NAME = new RegExp(`(?!${NAME_CH.source})[\\s\\S]`);

/** 동작 id → 하는 일. bar: 찾기 칸에서도 되는 것, write: 읽기 전용이면 안 되는 것, on(t): 지금 할 수 있는지 */
const EDIT_RUN = {
  'edit.save': { bar: true, run: (t) => t.save() },
  'edit.undo': { run: (t) => t.cm.undo() },
  'edit.redo': { run: (t) => t.cm.redo() },
  'edit.find': { bar: true, run: (t) => t.openFind(false) },
  'edit.replace': { bar: true, run: (t) => t.openFind(true) },
  'edit.findNext': { bar: true, run: (t) => (t.finding ? t.step(1) : t.openFind(false)) },
  'edit.findPrev': { bar: true, run: (t) => (t.finding ? t.step(-1) : t.openFind(false)) },
  'edit.gotoLine': { bar: true, run: (t) => t.gotoLine() },
  'edit.complete': { write: true, run: (t) => t.complete(false) },
  'edit.refactor': { run: (t) => t.refactorMenu() },
  'edit.rename': { write: true, run: (t) => t.renameWord(), on: (t) => !!t.wordAt() },
  'edit.nextSame': { run: (t) => t.selectNextSame(), on: (t) => t.cm.somethingSelected() || !!t.wordAt() },
  'edit.unselSame': { run: (t) => t.unselectSame() },
  'edit.allSame': { run: (t) => t.selectAllSame(), on: (t) => t.cm.somethingSelected() || !!t.wordAt() },
  'edit.extractVar': { write: true, run: (t) => t.extractVar(), on: (t) => t.canExtract() },
  'edit.format': { write: true, run: (t) => t.format(), on: (t) => ['JSON', 'XML'].includes(t.label) },
  'edit.decl': { run: (t) => t.goDecl(), on: (t) => !!t.wordAt() },
  'edit.usages': { run: (t) => t.showUsages(), on: (t) => !!t.wordAt() },
  'edit.structure': { run: (t) => t.showStructure() },
  'edit.recent': { bar: true, run: () => Editors.showRecent() },
  'edit.findInFiles': { bar: true, run: (t) => t.findInFiles() },
  'edit.back': { run: () => Editors.travel(-1) },
  'edit.forward': { run: () => Editors.travel(1) },
  'edit.prevFn': { run: (t) => t.stepFn(-1) },
  'edit.nextFn': { run: (t) => t.stepFn(1) },
  'edit.dup': { write: true, run: (t) => t.cm.execCommand('duplicateLine') },
  'edit.deleteLine': { write: true, run: (t) => t.cm.execCommand('deleteLine') },
  'edit.lineUp': { write: true, run: (t) => t.cm.execCommand('swapLineUp') },
  'edit.lineDown': { write: true, run: (t) => t.cm.execCommand('swapLineDown') },
  'edit.join': { write: true, run: (t) => t.cm.execCommand('joinLines') },
  'edit.lineBelow': { write: true, run: (t) => t.newLine(1) },
  'edit.lineAbove': { write: true, run: (t) => t.newLine(-1) },
  'edit.comment': { write: true, run: (t) => t.comment(false) },
  'edit.blockComment': { write: true, run: (t) => t.comment(true) },
  'edit.case': { write: true, run: (t) => t.toggleCase() },
  'edit.expand': { run: (t) => t.expandSel() },
  'edit.shrink': { run: (t) => t.shrinkSel() },
  'edit.fold': { run: (t) => t.foldHere('fold') },
  'edit.unfold': { run: (t) => t.foldHere('unfold') },
  'edit.foldAll': { run: (t) => t.cm.execCommand('foldAll') },
  'edit.unfoldAll': { run: (t) => t.cm.execCommand('unfoldAll') },
  'edit.run': { bar: true, run: (t) => t.runKey() },
  'edit.nextErr': { bar: true, run: (t) => t.stepErr(1) },
  'edit.prevErr': { bar: true, run: (t) => t.stepErr(-1) },
};

/* ---------------- 탭들이 함께 쓰는 것: 지나온 위치, 최근 파일, 다른 파일 열기 ---------------- */
Object.assign(Editors, {
  past: [], future: [],
  RECENT: 40,

  /** 자리를 옮기기 직전에 지금 자리를 남긴다 */
  leave(tab) {
    if (this.travelling) return;
    const here = this.spot(tab), last = this.past[this.past.length - 1];
    if (!last || last.key !== here.key || last.line !== here.line) this.past.push(here);
    if (this.past.length > 100) this.past.shift();
    this.future = [];
  },
  spot(tab) { const { line, ch } = tab.cm.getCursor(); return { key: tab.key, line, ch }; },
  travel(d) {
    const from = d < 0 ? this.past : this.future, to = d < 0 ? this.future : this.past;
    let s;
    while ((s = from.pop()) && !this.tabs.has(s.key));
    if (!s) return toast(d < 0 ? '이전 위치가 없습니다.' : '다음 위치가 없습니다.', 'info', 1500);
    if (App.active.kind === 'edit') to.push(this.spot(App.active));
    const t = this.tabs.get(s.key);
    this.travelling = true;
    try { App.activate(t); t.goTo(s); } finally { this.travelling = false; }
  },

  /** 최근 연 파일. 이 PC 에만 (서버 목록에 없는 임시 접속은 남기지 않는다) */
  recent() { try { return JSON.parse(localStorage.getItem('editorRecent') || '[]').filter((r) => Profiles.byId(r.id)); } catch (_) { return []; } },
  remember(profile, e) {
    if (profile.temp) return;
    const list = this.recent().filter((r) => r.id !== profile.id || r.path !== e.path);
    localStorage.setItem('editorRecent', JSON.stringify([{ id: profile.id, path: e.path, name: e.name }, ...list].slice(0, this.RECENT)));
  },
  recentRows() {
    return this.recent().map((r) => {
      const p = Profiles.byId(r.id);
      return { icon: '📄', name: r.name, sub: `${p.name || p.host}: ${r.path}`, run: () => this.openAt(r.id, r.path) };
    });
  },
  showRecent() {
    const cur = App.active && App.active.kind === 'edit' ? App.active : null;
    const rows = this.recentRows().filter((r) => !cur || r.sub !== `${cur.profile.name || cur.profile.host}: ${cur.path}`);
    if (!rows.length) return toast('다른 최근 파일이 없습니다.', 'info', 2000);
    return ListPick.open({ title: '최근 연 파일', rows, placeholder: '파일 이름' });
  },

  /** 이 서버에 연결된 파일 화면 (없으면 null) */
  filesOf(profileId) { return [...FilesTabs.values()].find((f) => f.profile.id === profileId && f.fsId && f.state === 'open') || null; },

  /** 끊긴 서버를 보던 자리에서 다시 연결한다. 올리지 못한 저장은 연결되면 main 이 이어서 올린다 */
  async relink(profileId) {
    const f = [...FilesTabs.values()].find((x) => x.profile.id === profileId), was = App.active;
    if (f && f.state === 'connecting') return;
    if (f) return f.reconnect();
    if (await this.connect(profileId) && was && App.tabs.includes(was)) App.activate(was);
  },

  /** 이 서버의 파일 화면. 연결되어 있지 않으면 먼저 연결한다 (안 되면 알리고 null) */
  async connect(profileId) {
    let files = this.filesOf(profileId);
    if (!files) {
      const p = Profiles.byId(profileId);
      if (!p) { toast('서버 목록에서 삭제된 서버의 파일입니다.', 'error'); return null; }
      toast(`${p.name || p.host} 에 연결한 뒤 엽니다…`, 'info', 2500);
      App.goServer(p, 'files');
      for (let i = 0; i < 300 && !files; i++) { await new Promise((r) => setTimeout(r, 100)); files = this.filesOf(profileId); }
      if (!files) toast('서버에 연결되지 않아 파일을 열지 못했습니다.', 'error', 5000);
    }
    return files;
  },

  /** 서버의 파일을 그 자리(at)로 연다 */
  async openAt(profileId, path, at) {
    const open = [...this.tabs.values()].find((t) => t.profile.id === profileId && t.path === path);
    if (open) { App.activate(open); if (at) open.goTo(at); return open; }
    const files = await this.connect(profileId);
    if (!files) return;
    const st = await api.call('editor:stat', files.fsId, path).catch(() => undefined);
    if (st === null) return toast(`서버에 이 파일이 없습니다: ${path}`, 'error', 5000);
    const e = { name: path.split('/').pop(), path, mtime: st && st.mtime, size: st && st.size, isDir: false };
    const why = OpenWith.notBuiltin(e);
    return why ? files.editRemote(e, { kind: 'system' }, false, why) : this.open(files, e, at);
  },

  /** 이 파일이 든 프로젝트 폴더로 볼 곳. 파일 화면에 열어 둔 폴더가 위쪽이면 그 폴더 */
  roots: new Map(),
  rootOf(tab) {
    const dir = tab.dir, inside = (r) => r && (dir === r || dir.startsWith(r.replace(/\/$/, '') + '/'));
    const kept = this.roots.get(tab.profile.id), f = this.filesOf(tab.profile.id);
    if (inside(kept)) return kept;
    const cwd = f && f.remote.cwd;
    return inside(cwd) && cwd.split('/').filter(Boolean).length >= 2 ? cwd : dir;
  },
});

/* ---------------- 편집기 탭 하나 ---------------- */
Object.defineProperties(EditorTab.prototype, Object.getOwnPropertyDescriptors({
  initAssist() {
    const cm = this.cm;
    this.errs = [];
    cm.on('inputRead', (_cm, ch) => {
      if (ch.origin !== '+input' || ch.text.length !== 1 || !/^[\w$]$/.test(ch.text[0])) return;
      if (Settings.get('editorComplete') && !cm.state.completionActive) this.complete(true);
    });
    cm.on('cursorActivity', () => this.sameSoon());
    cm.on('change', () => this.sameSoon());
    cm.on('mousedown', (_cm, e) => {
      if (e.button !== 0 || !(PC.mac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
      const p = cm.coordsChar({ left: e.clientX, top: e.clientY }, 'window');
      if (!this.wordAt(p)) return;
      e.preventDefault();
      cm.setCursor(p); cm.focus();
      this.goDecl();
    });
    cm.setOption('configureMouse', (_cm, _n, e) => (e.altKey && e.shiftKey ? { addNew: true, extend: false, unit: 'char' } : {}));
  },

  /** 설정에서 켜고 끄는 것들을 지금 편집기에 */
  applyAssist() {
    const cm = this.cm, S = (k) => Settings.get(k) !== false, set = (k, v) => { if (JSON.stringify(cm.getOption(k)) !== JSON.stringify(v)) cm.setOption(k, v); };
    if (this.label === undefined) return;
    set('mode', S('editorColor') ? this.mode : null);
    set('matchBrackets', S('editorBrackets'));
    set('autoCloseBrackets', !!Settings.get('editorAutoClose'));
    const fold = S('editorFold') && S('editorColor') && !!this.mode;
    set('gutters', fold ? ['CodeMirror-linenumbers', 'CodeMirror-foldgutter'] : []);
    set('foldGutter', fold);
    if (!S('editorComplete') && this.autoHint) cm.closeHint();
    this.sameKey = null;
    this.markSame();
  },

  get dir() { return this.path.replace(/\/[^/]*$/, '') || '/'; },
  get hinting() { const c = this.cm.state.completionActive; return !!(c && c.widget); },

  /* ---------- 동작 ---------- */
  /** 이 키가 편집기의 어느 동작인지. 찾기 칸·실행 칸에서는 글자를 고치는 동작을 하지 않는다 */
  actionOf(e) {
    const c = Keys.combo(e);
    if (!c) return null;
    const k = PC.mac ? c.replace('Meta+', 'Ctrl+') : c;
    const inText = this.host.contains(e.target);
    return Object.keys(EDIT_RUN).find((id) => (inText || EDIT_RUN[id].bar) && (Keys.get(id).includes(k) || Keys.get(id).includes(c))) || null;
  },
  can(id) { const a = EDIT_RUN[id]; return !(a.write && this.lossy) && (!a.on || a.on(this)); },
  act(id) {
    const a = EDIT_RUN[id];
    if (a.write && this.lossy) return toast('읽기 전용입니다. 다른 인코딩을 고르면 고칠 수 있습니다.', 'error');
    this.cm.closeHint();
    return a.run(this);
  },
  menuItem(id, label) { return { label: label || Keys.action(id).label, key: Keys.label(id), disabled: !this.can(id), action: () => { this.cm.focus(); this.act(id); } }; },
  assistMenu() {
    const I = (...ids) => ids.map((id) => (id === '-' ? '-' : this.menuItem(id)));
    return [
      { label: '리팩토링', sub: I('edit.rename', 'edit.nextSame', 'edit.allSame', 'edit.extractVar', 'edit.format') },
      { label: '이동', sub: I('edit.decl', 'edit.usages', 'edit.structure', 'edit.recent', 'edit.gotoLine', '-', 'edit.back', 'edit.forward', 'edit.prevFn', 'edit.nextFn') },
      { label: '줄 편집', sub: I('edit.comment', 'edit.blockComment', 'edit.dup', 'edit.deleteLine', 'edit.lineUp', 'edit.lineDown', 'edit.join', 'edit.case') },
      { label: '선택 · 접기', sub: I('edit.expand', 'edit.shrink', '-', 'edit.fold', 'edit.unfold', 'edit.foldAll', 'edit.unfoldAll') },
      this.menuItem('edit.run'),
      this.menuItem('edit.findInFiles'),
      { label: '통합 검색…', key: Settings.get('shiftShift') !== false ? 'Shift 두 번' : Keys.label('app.everywhere'), action: () => Everywhere.open() },
    ];
  },
  /** 커서 자리에서 할 수 있는 것만 (Ctrl+Alt+Shift+T) */
  refactorMenu() {
    const rows = ['edit.rename', 'edit.nextSame', 'edit.allSame', 'edit.extractVar', 'edit.usages', 'edit.format', 'edit.comment', 'edit.dup', 'edit.lineUp', 'edit.lineDown', 'edit.join', 'edit.case'].filter((id) => this.can(id))
      .map((id) => { const a = Keys.action(id); return { icon: '✎', name: a.label, key: Keys.label(id), find: a.alias, run: () => { this.cm.focus(); this.act(id); } }; });
    const w = this.wordAt();
    return ListPick.open({ title: `리팩토링${w ? ` — ${w.word}` : ''}`, rows, placeholder: '할 일', width: 560 });
  },

  /* ---------- 낱말 ---------- */
  wordAt(pos = this.cm.getCursor()) {
    const s = this.cm.getLine(pos.line);
    if (s === undefined) return null;
    let a = Math.min(pos.ch, s.length), b = a;
    while (a && NAME_CH.test(s[a - 1])) a--;
    while (b < s.length && NAME_CH.test(s[b])) b++;
    return a < b ? { word: s.slice(a, b), from: Pos(pos.line, a), to: Pos(pos.line, b) } : null;
  },
  /** 골라 둔 것이 한 낱말이면 그것, 아니면 커서 자리의 낱말 */
  target() {
    const sel = this.cm.getSelection();
    if (sel && !NOT_NAME.test(sel)) return { word: sel, from: this.cm.getCursor('from'), to: this.cm.getCursor('to') };
    return this.wordAt();
  },
  inNote(line, ch) { return /comment|string/.test(this.cm.getTokenTypeAt(Pos(line, ch + 1)) || ''); },
  /** 이 파일에서 word 가 나오는 곳 [{ line, ch, note(주석·문자열 안) }] */
  occurrences(word, max = 20000) {
    const re = wholeWord(word, EditLang.anyCase(this.label) ? 'gi' : 'g'), out = [];
    this.cm.eachLine((h) => {
      if (out.length >= max || !re.test(h.text)) { re.lastIndex = 0; return; }
      re.lastIndex = 0;
      const line = h.lineNo();
      for (let m; (m = re.exec(h.text)) && out.length < max;) out.push({ line, ch: m.index });
    });
    return out;
  },

  /* ---------- 자동 완성 ---------- */
  /** auto: 치는 동안 저절로 뜬 것 */
  complete(auto) {
    if (this.lossy || this.cm.listSelections().length > 1) return;
    this.autoHint = auto;
    const enter = (cm, h) => {
      // 설정 파일이나 이미 다 친 낱말에서는 Enter 가 줄바꿈이다. 화살표로 고른 뒤에는 늘 넣는다
      if (auto && !this.hintMoved && (!EditLang.isCode(this.label) || this.hintKnown)) { cm.closeHint(); return CodeMirror.Pass; }
      h.pick();
    };
    const move = (d) => (_cm, h) => { this.hintMoved = true; h.moveFocus(d); };
    this.cm.showHint({
      hint: () => this.hints(auto), completeSingle: false, closeCharacters: NOT_NAME,
      extraKeys: { Enter: enter, Up: move(-1), Down: move(1), Home: () => CodeMirror.Pass, End: () => CodeMirror.Pass },
    });
    if (!auto && !this.hinting) { this.cm.closeHint(); toast('제안할 낱말이 없습니다.', 'info', 1500); }
  },

  hints(auto) {
    const cm = this.cm, cur = cm.getCursor(), line = cm.getLine(cur.line), label = this.label;
    let start = cur.ch;
    while (start && NAME_CH.test(line[start - 1])) start--;
    const word = line.slice(start, cur.ch), lower = word.toLowerCase(), code = EditLang.isCode(label);
    this.hintMoved = false;
    this.hintKnown = false;
    if (auto) {
      if (word.length < 2 || /^\d/.test(word) || label === '일반 글자' || label === 'Markdown') return null;
      const type = cm.getTokenTypeAt(cur) || '';
      if (/comment/.test(type) || (code && /string/.test(type))) return null;
    }
    const rank = (w) => {
      if (w.startsWith(word)) return 0;
      if (w.toLowerCase().startsWith(lower)) return 1;
      if (word.length < 2) return -1;
      // 머리글자로도: gun → getUserName, ucnt → user_cnt
      const heads = w.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[ _$]+/).map((x) => x[0]).join('').toLowerCase();
      return heads.length > 1 && heads.startsWith(lower) ? 2 : -1;
    };
    const found = new Map(), any = EditLang.anyCase(label);
    const add = (w, kind, near) => {
      const r = rank(w), k = any ? w.toLowerCase() : w;
      if (r < 0) return;
      if (k === (any ? lower : word)) { this.hintKnown = true; return; }
      const score = r * 1e6 + near, old = found.get(k);
      if (!old || old.score > score) found.set(k, { text: w, score, kind });
    };
    const from = Math.max(0, cur.line - WORD_RANGE), to = Math.min(cm.lineCount(), cur.line + WORD_RANGE);
    let n = from;
    cm.eachLine(from, to, (h) => {
      const far = Math.abs(n - cur.line);
      if (h.text.length < 5000) for (const m of h.text.matchAll(NAME_RE)) if (m[0].length > 1 && !/^\d/.test(m[0]) && !(n === cur.line && m.index === start)) add(m[0], '', far);
      n++;
    });
    let words = EditLang.words(cm, label);
    if (label === 'Pro*C' && cm.getModeAt(cur).name === 'sql') words = words.concat(EditLang.words(cm, 'SQL').map((w) => w.toUpperCase()));
    const upper = word && word === word.toUpperCase();
    for (const w of words) add(any ? (upper ? w.toUpperCase() : w.toLowerCase()) : w, '키워드', 4000);
    const list = [...found.values()].sort((a, b) => a.score - b.score || a.text.length - b.text.length || (a.text < b.text ? -1 : 1)).slice(0, 40);
    if (code && word.length > 1) {
      for (const [k, body] of Object.entries(EditLang.snippets(label)).reverse()) {
        if (!k.startsWith(word)) continue;
        const it = { text: k, kind: '코드 틀', body };
        if (k === word) list.unshift(it); else list.push(it);
      }
    }
    if (!list.length) return null;
    return {
      from: Pos(cur.line, start), to: cur,
      list: list.map((x) => ({
        text: x.text,
        render: (li) => li.append(el('span.hint-word', x.text), x.kind ? el('span.hint-kind', x.kind) : ''),
        ...(x.body ? { hint: (_cm, data) => this.putSnippet(x.body, data.from, data.to) } : {}),
      })),
    };
  },

  /** 코드 틀을 넣는다. 들여쓰기는 이 줄에 맞추고 커서는 | 자리에 */
  putSnippet(body, from, to) {
    const cm = this.cm, pad = /^\s*/.exec(cm.getLine(from.line))[0].slice(0, from.ch);
    const text = body.replace(/\t/g, this.tab()).replace(/\n/g, '\n' + pad), at = text.indexOf('|'), clean = text.replace('|', '');
    cm.replaceRange(clean, from, to, 'complete');
    const head = clean.slice(0, at < 0 ? clean.length : at).split('\n');
    cm.setCursor(Pos(from.line + head.length - 1, (head.length === 1 ? from.ch : 0) + head[head.length - 1].length));
  },
  tab() { return this.cm.getOption('indentWithTabs') ? '\t' : ' '.repeat(this.cm.getOption('indentUnit')); },

  /* ---------- 같은 단어 ---------- */
  sameSoon() { clearTimeout(this.sameTimer); this.sameTimer = setTimeout(() => this.markSame(), 150); },
  markSame() {
    const cm = this.cm;
    let word = null;
    if (Settings.get('editorSame') !== false && cm.lineCount() < 100000) {
      const t = this.target();
      if (t && cm.listSelections().length === 1 && !/^\d+$/.test(t.word) && !/keyword/.test(cm.getTokenTypeAt(t.to) || '')) word = t.word;
    }
    const key = word && word + '\n' + cm.changeGeneration();
    if (key === this.sameKey) return;
    this.sameKey = key;
    // 하나뿐이면 표시하지 않는다
    const many = word && this.occurrences(word, 2).length > 1;
    if (!many) word = null;
    if (word === this.sameWord) return;
    this.sameWord = word;
    cm.operation(() => {
      if (this.sameOv) { cm.removeOverlay(this.sameOv); this.sameOv = null; }
      if (!word) return;
      const re = wholeWord(word, EditLang.anyCase(this.label) ? 'gi' : 'g');
      cm.addOverlay(this.sameOv = { token: (s) => {
        re.lastIndex = s.pos;
        const m = re.exec(s.string);
        if (!m) s.skipToEnd(); else if (m.index > s.pos) s.pos = m.index; else { s.pos += word.length; return 'same-word'; }
        return null;
      } });
    });
  },

  /** 고른 글자와 같은 것을 하나씩 더 고른다 (Alt+J). 고른 것이 없으면 커서 자리의 낱말부터 */
  selectNextSame() {
    const cm = this.cm;
    if (!cm.somethingSelected()) {
      const w = this.wordAt();
      if (!w) return;
      cm.setSelection(w.from, w.to);
      this.sameSel = { whole: true, order: [w.from], sel: cm.doc.sel };
      return;
    }
    if (!this.sameSel || this.sameSel.sel !== cm.doc.sel) this.sameSel = { whole: false, order: [cm.getCursor('from')], sel: null };
    const s = this.sameSel, text = cm.getRange(cm.getCursor('from'), cm.getCursor('to'));
    if (text.includes('\n')) return toast('한 줄 안의 글자를 고르세요.', 'info', 2000);
    const re = s.whole ? wholeWord(text) : new RegExp(reEsc(text), 'g');
    const all = [];
    cm.eachLine((h) => { re.lastIndex = 0; for (let m; (m = re.exec(h.text));) all.push(Pos(h.lineNo(), m.index)); });
    const had = cm.listSelections().map((r) => r.from()), last = s.order[s.order.length - 1];
    const left = all.filter((p) => !had.some((q) => !cmpPos(p, q)));
    const next = left.find((p) => cmpPos(p, last) > 0) || left[0];
    if (!next) return toast('더 고를 것이 없습니다.', 'info', 1500);
    cm.addSelection(next, Pos(next.line, next.ch + text.length));
    cm.scrollIntoView(next, 60);
    s.order.push(next);
    s.sel = cm.doc.sel;
  },
  unselectSame() {
    const cm = this.cm, s = this.sameSel, list = cm.listSelections();
    if (list.length < 2) return;
    const drop = s && s.sel === cm.doc.sel ? s.order.pop() : list[list.length - 1].from();
    const keep = list.filter((r) => cmpPos(r.from(), drop)), back = s && s.order.length ? s.order[s.order.length - 1] : keep[keep.length - 1].from();
    cm.setSelections(keep.map((r) => ({ anchor: r.anchor, head: r.head })), Math.max(0, keep.findIndex((r) => !cmpPos(r.from(), back))));
    cm.scrollIntoView(back, 60);
    if (s) s.sel = cm.doc.sel;
  },
  selectAllSame() {
    const cm = this.cm, picked = cm.getSelection(), t = picked ? null : this.wordAt(), text = picked || (t && t.word);
    if (!text || text.includes('\n')) return;
    const re = t || (this.sameSel && this.sameSel.whole && this.sameSel.sel === cm.doc.sel) ? wholeWord(text) : new RegExp(reEsc(text), 'g'), all = [];
    cm.eachLine((h) => { re.lastIndex = 0; for (let m; (m = re.exec(h.text));) all.push(Pos(h.lineNo(), m.index)); });
    if (all.length > SAME_MAX) return toast(`${all.length.toLocaleString()}곳은 너무 많아 동시에 고를 수 없습니다. ${Keys.label('edit.rename')} 나 바꾸기를 쓰세요.`, 'error', 4500);
    const cur = cm.getCursor('from'), i = Math.max(0, all.findIndex((p) => p.line === cur.line && p.ch <= cur.ch && p.ch + text.length >= cur.ch));
    cm.setSelections(all.map((p) => ({ anchor: p, head: Pos(p.line, p.ch + text.length) })), i, { scroll: false });
    toast(`${all.length}곳을 골랐습니다. 글자를 치면 함께 바뀝니다 (Esc: 그만)`, 'info', 2500);
  },

  /** 같은 이름을 한꺼번에: 바꿀 곳을 줄마다 고를 수 있다 (Shift+F6) */
  async renameWord() {
    const t = this.target();
    if (!t) return toast('바꿀 이름에 커서를 두세요.', 'info', 2000);
    const old = t.word, code = EditLang.isCode(this.label), len = old.length;
    const all = this.occurrences(old);
    for (const o of all) { o.note = this.inNote(o.line, o.ch); o.on = !(code && o.note); }
    // 커서가 주석·문자열 안의 낱말에 있으면 그쪽도 바꾸려는 것이다
    if (code && this.inNote(t.from.line, t.from.ch)) for (const o of all) o.on = true;
    const notes = code ? all.filter((o) => o.note).length : 0;
    const input = el('input.input.mono', { value: old, spellcheck: false });
    const noteBox = el('input', { type: 'checkbox', checked: notes > 0 && all.every((o) => o.on), onchange: () => { for (const o of all) if (o.note) o.on = noteBox.checked; draw(); } });
    const info = el('div.rn-info'), list = el('div.rn-list'), SHOW = 500;
    const boxes = all.slice(0, SHOW).map((o) => {
      const s = this.cm.getLine(o.line), a = Math.max(0, o.ch - 60);
      const box = el('input', { type: 'checkbox', onchange: () => { o.on = box.checked; tell(); } });
      list.append(el('label.rn-row', box, el('span.sr-ln', o.line + 1), el('span.rn-text', (a ? '…' : '') + s.slice(a, o.ch).replace(/^\s+/, ''), el('mark', s.slice(o.ch, o.ch + len)), s.slice(o.ch + len, o.ch + len + 120)), o.note && code ? el('span.muted.small', '주석·문자열') : null));
      return box;
    });
    if (all.length > SHOW) list.append(el('div.muted.small.rn-row', `그 밖에 ${(all.length - SHOW).toLocaleString()}곳`));
    const tell = () => {
      const n = all.filter((o) => o.on).length, now = input.value, bits = [`${all.length.toLocaleString()}곳 가운데 ${n.toLocaleString()}곳을 바꿉니다.`];
      if (now && now !== old && !/[\s]/.test(now) && this.occurrences(now, 1).length) bits.push(hot(`"${now}" 은(는) 이미 이 파일에 있는 이름입니다.`));
      info.replaceChildren(...bits.map((b) => el('div', rich(b))));
    };
    const draw = () => { boxes.forEach((b, i) => { b.checked = all[i].on; }); tell(); };
    input.addEventListener('input', tell);
    draw();
    const ok = await modal({
      title: `이름 한꺼번에 바꾸기 — ${old}`, width: 720,
      body: el('div', el('div.field-label', '새 이름'), input, info,
        notes ? el('label.check', noteBox, ` 주석·문자열 안의 ${notes}곳도 바꾸기`) : null, list,
        el('div.hint', '이 파일 안에서 글자가 같은 곳을 찾은 것입니다. 이름만 같은 다른 변수가 있으면 체크를 끄세요. 다른 파일은 바뀌지 않습니다.')),
      buttons: [{ label: '취소', value: null }, { label: '다른 파일에서도 찾아보기', value: 'files' }, { label: '바꾸기', value: 'ok', primary: true, validate: () => {
        if (!input.value) { toast('새 이름을 넣으세요.', 'error', 2000); return false; }
        if (code && /[\s;(){}'"]/.test(input.value)) { toast('이름에 쓸 수 없는 글자가 있습니다.', 'error', 2500); return false; }
        return true;
      } }],
      onOpen: () => setTimeout(() => { const r = list.children[all.findIndex((o) => o.line === t.from.line && o.ch === t.from.ch)]; if (r) r.scrollIntoView({ block: 'center' }); }, 0),
    });
    if (ok === 'files') return this.findInFiles(old);
    if (ok !== 'ok' || input.value === old) return this.cm.focus();
    const todo = all.filter((o) => o.on), now = input.value;
    this.cm.operation(() => { for (const o of todo.reverse()) this.cm.replaceRange(now, Pos(o.line, o.ch), Pos(o.line, o.ch + len), '*rename'); });
    this.cm.focus();
    toast(todo.length ? `${todo.length}곳을 바꿨습니다. 되돌리려면 ${Keys.label('edit.undo')}` : '바꾼 곳이 없습니다.', todo.length ? 'ok' : 'info', 2500);
  },

  /* ---------- 변수로 뽑기 ---------- */
  canExtract() {
    const cm = this.cm, l = this.label;
    if (cm.listSelections().length !== 1 || !cm.somethingSelected() || cm.getCursor('from').line !== cm.getCursor('to').line || !cm.getSelection().trim()) return false;
    return (EditLang.C.has(l) && cm.getModeAt(cm.getCursor()).name !== 'sql') || EditLang.JVM.has(l) || EditLang.JS.has(l) || l === 'Python' || l === '셸';
  },
  async extractVar() {
    const cm = this.cm, l = this.label;
    if (!this.canExtract()) return toast('변수로 뽑을 식을 한 줄 안에서 골라 주세요. (Java·C·JS·Python·셸)', 'info', 3000);
    const raw = cm.getSelection(), expr = raw.trim(), a = cm.getCursor('from'), from = Pos(a.line, a.ch + raw.indexOf(expr)), to = Pos(a.line, from.ch + expr.length);
    if (/;/.test(expr) || !EditLang.balanced(expr)) return toast('식 하나를 온전히 골라 주세요 (괄호 짝이 맞고 ; 는 빼고).', 'error', 3500);
    const typed = EditLang.C.has(l) || ['Java', 'C#'].includes(l);
    const guess = /^".*"$/.test(expr) ? (EditLang.C.has(l) ? 'const char *' : l === 'Java' ? 'String' : 'string') : /^-?\d+$/.test(expr) ? 'int' : /^-?\d*\.\d+$/.test(expr) ? 'double' : /^(true|false)$|[=!<>]=|&&|\|\|/.test(expr) ? (EditLang.C.has(l) ? 'int' : l === 'Java' ? 'boolean' : 'bool') : EditLang.C.has(l) ? 'int' : 'var';
    const name = el('input.input.mono', { value: 'value', spellcheck: false }), type = typed ? el('input.input.mono', { value: guess, spellcheck: false }) : null;
    // 넣을 줄: 문장이 시작하는 줄. 앞줄이 문장의 끝이 아니면 위로 올라간다
    let at = from.line;
    if (l !== 'Python' && l !== '셸') while (at > 0 && !/^\s*$|[;{}:]\s*(\/\/.*|\/\*.*\*\/\s*)?$|\*\/\s*$|^\s*(\/\/|#|@\w)/.test(cm.getLine(at - 1))) at--;
    const pad = /^\s*/.exec(cm.getLine(at))[0];
    // 같은 식: 넣은 줄부터 이 블록이 끝날 때까지만
    const same = [];
    for (let i = at; i < cm.lineCount(); i++) {
      const s = cm.getLine(i);
      if (i > at && s.trim() && /^\s*/.exec(s)[0].length < pad.length && !/^\s*#/.test(s)) break;
      for (let k = s.indexOf(expr); k >= 0; k = s.indexOf(expr, k + expr.length)) {
        const p = Pos(i, k), edge = (x, y) => x && y && NAME_CH.test(x) && NAME_CH.test(y);
        if (edge(s[k - 1], expr[0]) || edge(expr[expr.length - 1], s[k + expr.length]) || (this.inNote(i, k) && !this.inNote(from.line, from.ch))) continue;
        same.push(p);
      }
    }
    const allBox = el('input', { type: 'checkbox', checked: true });
    const ok = await modal({
      title: '변수로 뽑기', width: 480,
      body: el('div', el('div.mono.small.rn-expr', expr), type ? [el('div.field-label', '타입'), type] : null, el('div.field-label', '변수 이름'), name,
        same.length > 1 ? el('label.check', allBox, ` 같은 식 ${same.length}곳을 모두 바꾸기 (이 블록 안)`) : null,
        el('div.hint', `${at + 1}번째 줄 위에 변수를 만듭니다.`)),
      buttons: [{ label: '취소', value: null }, { label: '뽑기', value: true, primary: true, validate: () => (/^[A-Za-z_$가-힣][\w$가-힣]*$/.test(name.value) && (!type || type.value.trim()) ? true : (toast('변수 이름과 타입을 확인하세요.', 'error', 2500), false)) }],
      first: name,
    });
    if (!ok) return cm.focus();
    const v = name.value, inStr = l === '셸' && this.inNote(from.line, from.ch) && !/^["']/.test(expr);
    const ty = type && type.value.trim();
    const decl = l === '셸' ? `${v}=${inStr ? `"${expr}"` : expr}` : l === 'Python' ? `${v} = ${expr}` : EditLang.JS.has(l) ? `const ${v} = ${expr};` : l === 'Kotlin' || l === 'Scala' ? `val ${v} = ${expr}` : l === 'Groovy' ? `def ${v} = ${expr}` : `${ty}${/\*$/.test(ty) ? '' : ' '}${v} = ${expr};`;
    const use = l === '셸' ? (inStr ? `\${${v}}` : `"$${v}"`) : v;
    cm.operation(() => {
      const list = same.length > 1 && allBox.checked ? same : [from];
      for (const p of [...list].reverse()) cm.replaceRange(use, p, Pos(p.line, p.ch + expr.length), '*extract');
      cm.replaceRange(pad + decl + '\n', Pos(at, 0), Pos(at, 0), '*extract');
      const k = pad.length + decl.indexOf(v);
      cm.setSelection(Pos(at, k), Pos(at, k + v.length));
    });
    cm.focus();
  },

  format() {
    const cm = this.cm, l = this.label;
    if (!['JSON', 'XML'].includes(l)) return toast('들여쓰기 정렬은 JSON 과 XML 파일에서만 할 수 있습니다.', 'info', 3000);
    let out;
    const src = cm.getValue('\n');
    try { out = l === 'JSON' ? EditLang.formatJson(src, this.tab()) : EditLang.formatXml(src, this.tab()); } catch (e) {
      const p = /position (\d+)/.exec(e.message);
      if (p) cm.setCursor(cm.posFromIndex(+p[1]));
      return toast(l === 'JSON' ? `JSON 이 올바르지 않아 정렬하지 않았습니다.${p ? ` ${cm.getCursor().line + 1}번째 줄을 확인하세요.` : ''}` : e.message, 'error', 5000);
    }
    if (out === src) return toast('이미 정렬되어 있습니다.', 'info', 1500);
    const cur = cm.getCursor();
    cm.operation(() => { cm.setValue(out); cm.setCursor(cur); });
    toast(`정렬했습니다. 되돌리려면 ${Keys.label('edit.undo')}`, 'ok', 2000);
  },

  /* ---------- 이동 ---------- */
  lines() { const out = []; this.cm.eachLine((h) => { out.push(h.text); }); return out; },
  outline() {
    const gen = this.cm.changeGeneration();
    if (!this.outl || this.outl.gen !== gen || this.outl.label !== this.label) this.outl = { gen, label: this.label, list: EditLang.outline(this.lines(), this.label, (l, c) => this.inNote(l, c)) };
    return this.outl.list;
  },
  showStructure() {
    const list = this.outline(), at = this.cm.getCursor().line;
    if (!list.length) return toast('이 파일에서 함수나 구역을 찾지 못했습니다.', 'info', 2500);
    const rows = list.map((x) => ({ icon: '', name: x.name, tag: x.kind, sub: `${x.line + 1}줄`, depth: x.depth, run: () => this.goTo({ line: x.line, ch: Math.max(0, this.cm.getLine(x.line).indexOf(x.name)) }) }));
    let on = 0;
    list.forEach((x, i) => { if (x.line <= at) on = i; });
    return ListPick.open({ title: `파일 구조 — ${this.name}`, rows, active: on, placeholder: '함수 이름', width: 620 });
  },
  stepFn(d) {
    const at = this.cm.getCursor().line, l = this.outline(), x = d > 0 ? l.find((o) => o.line > at) : [...l].reverse().find((o) => o.line < at);
    if (x) this.goTo({ line: x.line, ch: Math.max(0, this.cm.getLine(x.line).indexOf(x.name)) }); else toast(d > 0 ? '아래에 함수가 없습니다.' : '위에 함수가 없습니다.', 'info', 1500);
  },
  /** 줄 목록에 쓸 행. rows: [{ line, ch }] */
  lineRows(list, len) {
    return list.map((o) => ({ icon: '', tag: String(o.line + 1), mono: true, name: this.cm.getLine(o.line).trim().slice(0, 300), run: () => this.goTo({ line: o.line, ch: o.ch, to: o.ch + len }) }));
  },
  /** 만든 곳으로. 이 파일에 없으면 서버의 다른 파일에서 찾는다. 이미 만든 곳에 있으면 쓰인 곳을 보여 준다 */
  goDecl() {
    const t = this.target();
    if (!t) return;
    const hits = this.occurrences(t.word).filter((o) => EditLang.declares(this.cm.getLine(o.line), t.word, this.label) && !this.inNote(o.line, o.ch));
    if (hits.some((o) => o.line === t.from.line && o.ch === t.from.ch)) return this.showUsages();
    // 가까운 위쪽 것 먼저 (지역 변수), 없으면 아래쪽 첫 번째
    const near = [...hits].reverse().find((o) => o.line <= t.from.line) || hits[0];
    if (near) return this.goTo({ line: near.line, ch: near.ch, to: near.ch + t.word.length });
    return this.findDeclOutside(t.word);
  },
  showUsages() {
    const t = this.target();
    if (!t) return;
    const seen = new Set(), all = this.occurrences(t.word), list = all.filter((o) => !seen.has(o.line) && seen.add(o.line));
    const ssh = Editors.filesOf(this.profile.id);
    return ListPick.open({
      title: `쓰인 곳 — ${t.word} (이 파일 ${all.length}곳)`, rows: this.lineRows(list, t.word.length), active: Math.max(0, list.findIndex((o) => o.line === t.from.line)), placeholder: '줄 내용', width: 820,
      buttons: ssh && ssh.isSSH ? [{ label: '서버의 다른 파일에서도 찾기', run: () => this.findOutside(t.word) }] : [],
    });
  },
  /** 서버의 같은 종류 파일들에서 word 가 든 줄 */
  async grepWord(word, root) {
    const f = Editors.filesOf(this.profile.id);
    if (!f) throw new Error('서버에 연결되어 있지 않습니다. 이 서버를 다시 연결한 뒤 하세요.');
    if (!f.isSSH) throw new Error('이 파일 안에는 없습니다. 다른 파일에서 찾기는 SSH 서버에서만 됩니다.');
    const N = '[^A-Za-z0-9_$]';
    const r = await api.call('fs:grep', f.fsId, root, { pattern: `(^|${N})${word.replace(/\$/g, '\\$')}(${N}|$)`, regex: true, ignoreCase: EditLang.anyCase(this.label), include: EditLang.family(this.label, this.name), maxResults: 2000 });
    return r;
  },
  outsideRows(results, word, root) {
    const rel = (p) => (p.startsWith(root.replace(/\/$/, '') + '/') ? p.slice(root.replace(/\/$/, '').length + 1) : p);
    return results.map((r) => ({ icon: '', tag: `${rel(r.path)}:${r.line}`, mono: true, name: r.text.trim().slice(0, 300), run: () => { Editors.leave(this); Editors.openAt(this.profile.id, r.path, { line: r.line - 1, ch: Math.max(0, r.text.search(wholeWord(word, ''))) }); } }));
  },
  /** decl: 만든 곳만 골라 하나면 바로 간다 */
  async findOutside(word, decl, root = Editors.rootOf(this)) {
    const wait = toast(`${root} 에서 "${word}" 찾는 중…`, 'info', 60000);
    let r;
    try { r = await this.grepWord(word, root); } catch (e) { return toast(e.message, 'error', 5000); } finally { wait.remove(); }
    const isDecl = (x) => EditLang.declares(x.text, word, this.label);
    let list = r.results.filter((x) => x.path !== this.path), note = '';
    const decls = decl ? list.filter(isDecl) : [];
    if (decl && decls.length === 1) return this.outsideRows(decls, word, root)[0].run();
    if (decls.length) list = decls; else if (decl) note = '만든 곳으로 보이는 줄이 없어 쓰인 곳을 모두 보여 드립니다.';
    const up = root.replace(/\/[^/]+$/, ''), wider = up.split('/').filter(Boolean).length ? up : null;
    const more = wider ? [{ label: `한 단계 위(${wider})에서 찾기`, run: () => { Editors.roots.set(this.profile.id, wider); this.findOutside(word, decl, wider); } }] : [];
    return ListPick.open({
      title: `${decls.length ? '만든 곳' : '쓰인 곳'} — ${word}`, width: 900, placeholder: '파일 이름이나 줄 내용',
      note: list.length ? `${note} 찾은 폴더: ${root}${r.truncated ? ' (너무 많아 일부만)' : ''}`.trim() : `${root} 의 다른 파일에는 없습니다.`,
      rows: this.outsideRows(list, word, root), buttons: more,
    });
  },
  findDeclOutside(word) { return this.findOutside(word, true); },
  findInFiles(text) {
    const f = Editors.filesOf(this.profile.id), sel = this.cm.getSelection();
    if (!f) return toast('서버에 연결되어 있지 않습니다. 이 서버를 다시 연결한 뒤 하세요.', 'error', 4000);
    return ContentSearch.open(f.remote, Editors.rootOf(this), text || (sel && !sel.includes('\n') ? sel : undefined));
  },

  /* ---------- 줄 편집 ---------- */
  newLine(d) {
    const cm = this.cm, l = cm.getCursor().line, pad = /^\s*/.exec(cm.getLine(l))[0];
    if (d > 0) { cm.replaceRange('\n' + pad, Pos(l), Pos(l), '+input'); cm.setCursor(Pos(l + 1, pad.length)); } else { cm.replaceRange(pad + '\n', Pos(l, 0), Pos(l, 0), '+input'); cm.setCursor(Pos(l, pad.length)); }
  },
  comment(block) {
    const cm = this.cm, mode = cm.getModeAt(cm.getCursor('from'));
    const opts = { indent: true, padding: ' ', ...(['설정', 'nginx', 'Dockerfile', 'YAML'].includes(this.label) ? { lineComment: '#' } : {}) };
    if (!opts.lineComment && !mode.lineComment && !mode.blockCommentStart) return toast(`${this.label} 파일은 주석을 어떻게 다는지 몰라 할 수 없습니다.`, 'info', 2500);
    if (!block) return cm.toggleComment(opts);
    if (!mode.blockCommentStart) return cm.toggleComment(opts);
    cm.operation(() => {
      for (const r of cm.listSelections()) {
        const a = r.empty() ? Pos(r.from().line, 0) : r.from(), b = r.empty() ? Pos(r.from().line) : r.to(), s = cm.getRange(a, b), S = mode.blockCommentStart, E = mode.blockCommentEnd, t = s.trim();
        const pre = s.slice(0, s.length - s.trimStart().length), post = s.slice(s.trimEnd().length);
        cm.replaceRange(t.startsWith(S) && t.endsWith(E) ? pre + t.slice(S.length, -E.length).replace(/^ | $/g, '') + post : `${pre}${S} ${t} ${E}${post}`, a, b, '*comment');
      }
    });
  },
  toggleCase() {
    const cm = this.cm;
    if (!cm.somethingSelected()) { const w = this.wordAt(); if (!w) return; cm.setSelection(w.from, w.to); }
    const s = cm.getSelections(), up = s.some((x) => x !== x.toUpperCase());
    cm.replaceSelections(s.map((x) => (up ? x.toUpperCase() : x.toLowerCase())), 'around');
  },

  /* ---------- 선택 넓히기 / 접기 ---------- */
  expandSel() {
    const cm = this.cm, a = cm.getCursor('from'), b = cm.getCursor('to');
    if (!this.selPath || this.selPath.sel !== cm.doc.sel) this.selPath = { list: [] };
    const opts = [], bigger = (f, t) => cmpPos(f, a) <= 0 && cmpPos(t, b) >= 0 && (cmpPos(f, a) || cmpPos(t, b));
    const add = (f, t) => { if (bigger(f, t)) opts.push([f, t]); };
    const w = this.wordAt(a);
    if (w) add(w.from, w.to);
    if (a.line === b.line) {
      const tk = cm.getTokenAt(Pos(a.line, a.ch + (cmpPos(a, b) || a.ch === 0 ? 1 : 0)));
      if (/string/.test(tk.type || '')) {
        // 따옴표 안쪽 → 따옴표까지 (줄 전체가 아니라 이 문자열만)
        const s = cm.getLine(a.line);
        for (const q of ['"', "'", '`']) { const i = s.lastIndexOf(q, a.ch - (s[a.ch] === q && cmpPos(a, b) ? 0 : 1)), k = s.indexOf(q, Math.max(b.ch, i + 1)); if (i >= 0 && k > i && /string/.test(cm.getTokenTypeAt(Pos(a.line, i + 1)) || '')) { add(Pos(a.line, i + 1), Pos(a.line, k)); add(Pos(a.line, i), Pos(a.line, k + 1)); } }
      }
    }
    // 둘러싼 괄호: 안쪽 → 괄호까지
    let p = a;
    for (let i = 0; i < 3; i++) {
      const o = cm.scanForBracket(p, -1, undefined, { bracketRegex: /[(){}[\]]/, maxScanLines: 5000 });
      if (!o) break;
      const c = cm.scanForBracket(Pos(o.pos.line, o.pos.ch + 1), 1, undefined, { bracketRegex: /[(){}[\]]/, maxScanLines: 5000 });
      if (c) { add(Pos(o.pos.line, o.pos.ch + 1), c.pos); add(o.pos, Pos(c.pos.line, c.pos.ch + 1)); }
      p = o.pos;
    }
    const s1 = cm.getLine(a.line), s2 = cm.getLine(b.line);
    add(Pos(a.line, Math.min(a.ch, s1.search(/\S|$/))), Pos(b.line, Math.max(b.ch, s2.trimEnd().length)));
    add(Pos(a.line, 0), b.line < cm.lastLine() && (b.ch || a.line === b.line) ? Pos(b.line + 1, 0) : Pos(b.line));
    // 빈 줄로 나뉜 덩어리
    let x = a.line, y = b.ch ? b.line : Math.max(a.line, b.line - 1);
    while (x > 0 && cm.getLine(x - 1).trim()) x--;
    while (y < cm.lastLine() && cm.getLine(y + 1).trim()) y++;
    add(Pos(x, 0), y < cm.lastLine() ? Pos(y + 1, 0) : Pos(y));
    add(Pos(0, 0), Pos(cm.lastLine()));
    if (!opts.length) return;
    const size = ([f, t]) => cm.indexFromPos(t) - cm.indexFromPos(f);
    const best = opts.reduce((m, o) => (size(o) < size(m) ? o : m));
    this.selPath.list.push([a, b]);
    cm.setSelection(best[0], best[1], { scroll: false });
    this.selPath.sel = cm.doc.sel;
  },
  shrinkSel() {
    const s = this.selPath;
    if (!s || s.sel !== this.cm.doc.sel || !s.list.length) return;
    const [a, b] = s.list.pop();
    this.cm.setSelection(a, b, { scroll: false });
    s.sel = this.cm.doc.sel;
  },
  foldHere(how) {
    const cm = this.cm, at = cm.getCursor().line;
    if (how === 'unfold') return cm.foldCode(Pos(at, 0), null, 'unfold');
    for (let l = at; l >= 0; l--) {
      const r = CodeMirror.fold.auto(cm, Pos(l, 0));
      if (r && r.to.line > r.from.line && r.to.line >= at) { cm.foldCode(Pos(l, 0), null, 'fold'); return cm.setCursor(Pos(l)); }
    }
  },
}));
