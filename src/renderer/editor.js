'use strict';
/**
 * 내장 편집기 탭: 서버의 글자 파일을 앱 안에서 고친다.
 * 파일을 더블클릭하면 열리고(⚙ 설정 → 파일 → 서버 글자 파일), Ctrl+S 로 바뀐 줄을 확인한 뒤 서버에 올린다.
 *  - 서버 탭과 따로 있는 탭이라 서버 탭을 닫거나 연결이 끊겨도 고친 내용은 그대로 남는다
 *  - 인코딩·BOM·줄바꿈을 지키는 일과 올리기는 메인 쪽(main/texteditor.js → editor.js)이 한다
 */
const EDITOR_MAX = 5 * 1024 * 1024; // main/texteditor.js 의 MAX 와 같게
const EDITOR_ENCODINGS = [['utf8', 'UTF-8'], ['cp949', 'EUC-KR (CP949)'], ['utf-16le', 'UTF-16 LE'], ['utf-16be', 'UTF-16 BE'], ['latin1', 'ISO-8859-1']];
const EOL_NAMES = { '\r\n': 'CRLF', '\n': 'LF', '\r': 'CR' };
const EDITOR_FIND_LIMIT = 5000; // 찾은 곳을 세는 한도

/** 파일 이름 → 색칠할 말 [CodeMirror 모드, 보이는 이름]. 위에 있는 것이 먼저 */
const EDITOR_MODES = [
  [/^(dockerfile|containerfile)(\..+)?$|\.dockerfile$/i, 'text/x-dockerfile', 'Dockerfile'],
  [/^nginx.*\.conf$/i, 'text/x-nginx-conf', 'nginx'],
  [/\.(sh|bash|zsh|ksh|csh|profile)$|^\.?(bashrc|bash_profile|bash_logout|bash_aliases|zshrc|zprofile|profile|kshrc|cshrc)$/i, 'text/x-sh', '셸'],
  [/\.(properties|ini|conf|cnf|cfg|env|toml|service|timer|desktop|repo|editorconfig)$|^\.env(\..+)?$|^(hosts|fstab|crontab|sshd_config|ssh_config)$/i, 'text/x-properties', '설정'],
  [/\.ya?ml$/i, 'text/x-yaml', 'YAML'],
  [/\.(json|map)$/i, 'application/json', 'JSON'],
  [/\.(html?|xhtml|jspf?|asp|aspx|php|vue|ftl|tpl)$/i, 'text/html', 'HTML'],
  [/\.(xml|xsd|xsl|xslt|wsdl|svg|pom|plist|config|jrxml|csproj)$/i, 'application/xml', 'XML'],
  [/\.css$/i, 'text/css', 'CSS'],
  [/\.scss$/i, 'text/x-scss', 'SCSS'],
  [/\.less$/i, 'text/x-less', 'LESS'],
  [/\.(js|mjs|cjs|jsx)$/i, 'text/javascript', 'JavaScript'],
  [/\.(ts|tsx)$/i, 'text/typescript', 'TypeScript'],
  [/\.java$/i, 'text/x-java', 'Java'],
  [/\.(kt|kts)$/i, 'text/x-kotlin', 'Kotlin'],
  [/\.(c|h)$/i, 'text/x-csrc', 'C'],
  [/\.pc$/i, 'text/x-proc', 'Pro*C'],
  [/\.(cc|cpp|cxx|hpp|hh|ino)$/i, 'text/x-c++src', 'C++'],
  [/\.cs$/i, 'text/x-csharp', 'C#'],
  [/\.(scala|sc)$/i, 'text/x-scala', 'Scala'],
  [/\.(gradle|groovy)$/i, 'text/x-java', 'Groovy'],
  [/\.(py|pyw)$/i, 'text/x-python', 'Python'],
  [/\.(sql|ddl|dml|pls|pks|pkb)$/i, 'text/x-sql', 'SQL'],
  [/\.(md|markdown)$/i, 'text/x-markdown', 'Markdown'],
];
function editorMode(filePath, text) {
  const name = filePath.split('/').pop();
  if (/\/nginx\//i.test(filePath) && /\.conf$|\/sites-(available|enabled)\//i.test(filePath)) return ['text/x-nginx-conf', 'nginx'];
  if (/\.pc$/i.test(name) && (/\/pkgconfig\//.test(filePath) || /^\s*(prefix|Name)\s*[=:]/m.test(text.slice(0, 500)))) return ['text/x-properties', '설정']; // pkg-config 파일도 .pc 다
  const hit = EDITOR_MODES.find(([re]) => re.test(name));
  if (hit) return [hit[1], hit[2]];
  // 확장자가 없으면 첫 줄(#!/bin/sh, <?xml …)로
  const first = text.slice(0, 200).split('\n')[0];
  if (/^#!.*\bpython/.test(first)) return ['text/x-python', 'Python'];
  if (/^#!.*\bnode/.test(first)) return ['text/javascript', 'JavaScript'];
  if (/^#!.*sh\b/.test(first)) return ['text/x-sh', '셸'];
  if (/^<\?xml/.test(first)) return ['application/xml', 'XML'];
  return [null, '일반 글자'];
}

/** 이 파일이 쓰는 들여쓰기: { tabs, unit } */
function editorIndent(text) {
  let tabs = 0, spaces = 0, unit = 8;
  for (const l of text.slice(0, 200000).split('\n')) {
    if (l[0] === '\t') tabs++;
    else { const m = /^ +(?=[^ *])/.exec(l); if (m && m[0].length > 1) { spaces++; unit = Math.min(unit, m[0].length); } }
  }
  return { tabs: tabs > spaces, unit: spaces && unit < 8 ? unit : 4 };
}

/** 열린 편집기 탭들 */
const Editors = {
  tabs: new Map(), // 메인 쪽 열쇠 → EditorTab
  told: '',

  /** 파일 패널에서 열기. 이미 열려 있으면 그 탭으로. at: { line, ch } 그 자리로 */
  async open(files, e, at) {
    const pane = files.remote;
    pane.setBusy(`${e.name} 여는 중…`);
    let r;
    try {
      r = await api.call('editor:open', files.fsId, e.path, e.mtime, files.convertOpt());
      if (r.opened && !this.tabs.has(r.key)) { // 화면을 새로 읽어 탭만 없어진 경우
        await api.call('editor:close', r.key);
        r = await api.call('editor:open', files.fsId, e.path, e.mtime, files.convertOpt());
      }
    } catch (err) { return toast('열기 실패: ' + err.message, 'error', 6000); } finally { pane.setBusy(null); }
    if (r.skip) {
      const why = r.skip === 'big' ? '내장 편집기로 열기에는 커서(5MB 초과) 외부 프로그램으로 엽니다.\n' : '글자 파일이 아니어서 외부 프로그램으로 엽니다.\n';
      return files.editRemote(e, OpenWith.resolve(pane, e, true).opener || { kind: 'system' }, false, why);
    }
    const tab = this.tabs.get(r.key);
    this.remember(files.profile, e);
    if (tab) {
      App.activate(tab);
      await tab.refresh();
      if (at) tab.goTo(at);
      return tab;
    }
    const t = App.addTab(new EditorTab({ profile: files.profile, path: e.path, name: e.name }, r));
    if (at) t.goTo(at);
    await Drafts.offer(t);
    return t;
  },

  /** 저장하지 않은 파일이 달라지면 메인에 알린다 (프로그램을 끌 때 물어보려고) */
  report() {
    const names = [...this.tabs.values()].filter((t) => t.dirty).map((t) => t.name), s = JSON.stringify(names);
    const keep = Drafts.on;
    if (s + keep === this.told) return;
    this.told = s + keep;
    api.call('editor:unsaved', names, keep).catch(() => {});
  },

  /** 탭을 닫기 전에: 저장하지 않은 것이 있으면 한 번만 묻는다. false 면 닫지 않는다 */
  async okToClose(tabs) {
    const list = tabs.filter((t) => t.kind === 'edit' && t.dirty);
    if (!list.length) return true;
    const v = await modal({
      title: '저장하지 않은 내용이 있습니다',
      body: el('div', el('div', `서버에 저장하지 않은 파일 ${list.length}개를 닫으려고 합니다.`),
        el('ul.ed-list', list.slice(0, 8).map((t) => el('li', el('span.dot', { style: { background: t.color || '#5b8def' } }), ' ', t.name, el('span.muted.small', `  ${t.profile.name || t.profile.host}: ${t.path}`)))),
        list.length > 8 ? el('div.muted.small', `그 밖에 ${list.length - 8}개`) : null),
      buttons: [{ label: '취소', value: null }, { label: '저장하지 않고 닫기', value: 'drop', danger: true }, { label: '저장하고 닫기', value: 'save', primary: true }],
      sticky: true,
    });
    if (!v) return false;
    for (const t of list) {
      if (v === 'drop') { t.dropped = true; Drafts.drop(t); continue; }
      App.activate(t);
      if (!(await t.save())) return false; // 올리지 못했으면 닫지 않는다
    }
    return true;
  },
};

class EditorTab {
  /** src: { profile, path, name }, doc: editor:open 결과 */
  constructor(src, doc) {
    this.kind = 'edit';
    this.profile = src.profile;
    this.color = src.profile.color;
    this.path = src.path;
    this.name = src.name;
    this.title = '✎ ' + src.name;
    this.key = doc.key;
    this.rev = 0;
    this.sent = new Map(); // 저장 번호 → { gen, text } (올라간 것을 알면 그때 글자를 "저장됨"으로)
    this.pending = 0;      // 올리지 못해 다시 연결되기를 기다리는 저장 번호
    this.saving = false;
    this.build();
    Editors.tabs.set(this.key, this);
    this.setDoc(doc);
    this.checkWrite();
  }

  /** 다 고친 뒤 저장할 때에야 알지 않게, 고칠 권한이 없으면 열 때 알린다 (여는 것을 기다리게 하지 않는다) */
  async checkWrite() {
    const no = await api.call('editor:locked', this.key).catch(() => false);
    this.locked.classList.toggle('hidden', !no);
    this.cm.refresh();
  }

  build() {
    const B = (label, title, fn) => el('button.btn.small', { type: 'button', title, onclick: () => { fn(); } }, label);
    this.saveBtn = B('💾 저장', '서버에 올리기 (Ctrl+S)', () => this.save());
    this.undoBtn = B('↶', '되돌리기 (Ctrl+Z)', () => { this.cm.undo(); this.cm.focus(); });
    this.redoBtn = B('↷', '다시 하기 (Ctrl+Y)', () => { this.cm.redo(); this.cm.focus(); });
    this.wrapBtn = B('↵ 줄바꿈', '긴 줄 접기', () => this.setWrap(!this.cm.getOption('lineWrapping')));
    this.status = el('span.ed-status');
    this.relinkBtn = el('button.btn.small.hidden', { type: 'button', title: '이 서버에 다시 연결합니다. 연결되면 올리지 못한 내용을 이어서 올립니다', onclick: () => Editors.relink(this.profile.id) }, '⟳ 다시 연결');
    this.eolEl = el('span.ed-eol', { title: '줄바꿈 방식. 저장할 때 그대로 지킵니다 (CRLF: Windows, LF: 리눅스)' });
    this.encSel = el('select.enc-select', { title: '파일 내용 인코딩. 글자가 깨져 보이면 다른 것을 골라 다시 읽으세요. 저장할 때도 이 인코딩으로 씁니다.', onchange: () => this.changeEncoding(this.encSel.value) },
      EDITOR_ENCODINGS.map(([v, label]) => el('option', { value: v }, label)));
    this.warn = el('div.ed-warn.hidden', '이 인코딩으로 읽으면 깨지는 글자가 있어 읽기만 할 수 있습니다. 위쪽에서 다른 인코딩을 골라 보세요.');
    this.locked = el('div.ed-warn.hidden', `이 계정(${this.profile.username || '지금 계정'})은 이 파일을 고칠 권한이 없어, 고쳐도 서버에 저장되지 않습니다. 고치기 전에 권한부터 확인하세요.`);
    this.posEl = el('span.ed-pos', { title: '줄 번호로 가기 (Ctrl+G)', onclick: () => this.gotoLine() });
    this.modeEl = el('span.muted');
    this.host = el('div.ed-host');
    this.el = el('div.tabview.edit-view',
      el('div.toolbar',
        this.saveBtn, this.undoBtn, this.redoBtn, el('span.tb-sep'),
        B('🔍 찾기', '찾기 (Ctrl+F)', () => this.openFind(false)),
        B('⇄ 바꾸기', '찾아서 바꾸기 (Ctrl+H)', () => this.openFind(true)),
        this.wrapBtn,
        B('⟳ 다시 읽기', '서버에 있는 내용으로 다시 읽기', () => this.reload()),
        this.runBtn = B('▶ 실행', '저장하고 서버에서 명령을 실행한 뒤 오류 난 줄로 가기', () => this.openRun()),
        this.moreBtn = el('button.btn.small', { type: 'button', title: '이름 바꾸기, 줄 편집, 이동 같은 다른 기능', onclick: () => { const r = this.moreBtn.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, tidyMenu(this.assistMenu())); } }, '⋯ 더보기'),
        this.status, this.relinkBtn, el('span.spacer'), this.encSel, this.eolEl),
      this.buildFind(), this.warn, this.locked, this.host, this.runEl = el('div.ed-run.hidden'),
      el('div.tail-foot.ed-foot', el('span.ed-path', { title: this.path }, `${this.profile.name || this.profile.host}: ${this.path}`), el('span.spacer'), this.modeEl, this.posEl));
    this.cm = CodeMirror(this.host, {
      lineNumbers: true, theme: this.theme(), lineWrapping: localStorage.getItem('editorWrap') === '1',
      smartIndent: false, electricChars: false, // 이미 있는 줄의 들여쓰기를 저절로 바꾸지 않게
      dragDrop: false, undoDepth: 2000, styleSelectedText: false,
      extraKeys: {
        Tab: (cm) => {
          if (cm.somethingSelected()) return cm.execCommand('indentMore');
          if (cm.getOption('indentWithTabs')) return cm.execCommand('insertTab');
          const p = cm.getCursor(), n = cm.getOption('indentUnit'); // insertSoftTab 은 탭 폭을 쓰므로 직접 넣는다
          cm.replaceSelection(' '.repeat(n - (CodeMirror.countColumn(cm.getLine(p.line), p.ch, cm.getOption('tabSize')) % n)));
        },
        'Shift-Tab': 'indentLess',
        // 단축키는 onKey 에서 처리한다: 사용자가 지운 키가 CodeMirror 의 다른 뜻으로 동작하지 않게
        ...(PC.mac ? {} : Object.fromEntries(['Ctrl-D', 'Ctrl-Y', 'Ctrl-Z', 'Shift-Ctrl-Z', 'Ctrl-U', 'Shift-Ctrl-U', 'Alt-U', 'Ctrl-F', 'Ctrl-G', 'Shift-Ctrl-G', 'Shift-Ctrl-F', 'Shift-Ctrl-R'].map((k) => [k, false]))),
      },
      foldOptions: { widget: ' ⋯ ' },
    });
    this.wrapBtn.classList.toggle('on', this.cm.getOption('lineWrapping'));
    this.cm.on('change', () => { this.sync(); this.findSoon(); });
    this.cm.on('cursorActivity', () => this.drawPos());
    this.el.addEventListener('keydown', (e) => this.onKey(e), true);
    this.host.addEventListener('contextmenu', (e) => this.menu(e));
    this.initAssist();
  }

  theme() { return Settings.isLight() ? 'default' : 'rm-dark'; }
  applySettings() { this.cm.setOption('theme', this.theme()); this.applyAssist(); this.cm.refresh(); }

  /* ---------- 내용 ---------- */
  setDoc(doc) {
    const pos = this.cm.getCursor(), top = this.cm.getScrollInfo().top;
    const indent = editorIndent(doc.text);
    const [mode, label] = editorMode(this.path, doc.text);
    this.lossy = doc.lossy;
    this.cm.setOption('readOnly', doc.lossy);
    this.cm.setOption('indentWithTabs', indent.tabs);
    this.cm.setOption('indentUnit', indent.unit);
    this.label = label;
    this.mode = mode;
    this.modeEl.textContent = label;
    this.applyAssist();
    this.sent.clear();
    this.pending = 0;
    this.cm.setValue(doc.text);
    this.cm.clearHistory();
    this.markSaved(doc.text, this.cm.changeGeneration(true));
    this.cm.setCursor(pos);
    this.cm.scrollTo(null, top);
    this.encSel.options[0].textContent = doc.enc === 'utf8' && doc.bom ? 'UTF-8 (BOM)' : 'UTF-8';
    this.encSel.value = this.enc = doc.enc;
    this.warn.classList.toggle('hidden', !doc.lossy);
    this.drawEol(doc);
    this.drawPos();
  }

  drawEol({ eol, mixed }) { this.eolEl.textContent = EOL_NAMES[eol] + (mixed ? ' (섞임)' : ''); }
  drawPos() { const p = this.cm.getCursor(); this.posEl.textContent = `줄 ${p.line + 1}, 칸 ${p.ch + 1}`; }

  markSaved(text, gen) { this.savedText = text; this.savedGen = gen; this.sync(); }

  /** 서버에 있는 내용과 다른지 */
  get dirty() { return !!this.pending || !this.cm.isClean(this.savedGen); }

  sync() {
    if (this.savedGen === undefined) return;
    const d = this.dirty, h = this.cm.historySize();
    if (this.btn) this.btn.classList.toggle('dirty', d);
    this.status.textContent = this.saving ? '저장 중…' : this.lossy ? '읽기 전용' : this.pending ? '서버에 올리지 못함' : d ? '● 저장 안 됨' : '';
    this.status.className = 'ed-status' + (this.pending ? ' err' : d ? ' dirty' : '');
    this.relinkBtn.classList.toggle('hidden', !this.pending || this.saving);
    this.saveBtn.classList.toggle('primary', d && !this.lossy);
    this.saveBtn.disabled = !!this.lossy;
    this.undoBtn.disabled = !h.undo;
    this.redoBtn.disabled = !h.redo;
    Editors.report();
    Drafts.track(this);
  }

  /* ---------- 저장 ---------- */
  /** return true: 서버에 올라감 (바뀐 것이 없어도) */
  async save() {
    if (this.saving) return false;
    if (this.lossy) { toast('읽기 전용입니다. 다른 인코딩을 고르면 고칠 수 있습니다.', 'error'); return false; }
    const text = this.cm.getValue('\n'), gen = this.cm.changeGeneration(true);
    if (!this.pending && text === this.savedText) {
      if (this.dirty) this.markSaved(text, gen); // 고쳤다가 손으로 되돌린 경우
      else toast('바뀐 내용이 없습니다.', 'info', 1500);
      return true;
    }
    this.saving = true;
    try {
      const chk = await api.call('editor:save', this.key, text, 0, true);
      if (chk.state === 'bad') { this.showBad(chk.bad); return false; }
      if (!(await Procs.okToSave(this, text))) return false;
      const now = this.pending ? null : await api.call('editor:peek', this.key);
      if (now) { if (!(await this.confirmOver(text, now))) return false; }
      else if ((Settings.get('editorDiff') || this.mustDiff) && text !== this.savedText && !(await this.confirmDiff(text))) return false;
      this.mustDiff = false;
      const rev = ++this.rev;
      this.sent.set(rev, { gen, text });
      this.sync();
      const r = await api.call('editor:save', this.key, text, rev, false, !!now);
      if (r.state === 'bad') { this.showBad(r.bad); return false; }
      this.onState(r);
      if (r.state === 'sent') this.locked.classList.add('hidden');
      return r.state === 'sent';
    } catch (e) {
      toast('저장 실패: ' + e.message, 'error', 6000);
      return false;
    } finally { this.saving = false; this.sync(); }
  }

  /** 바뀐 줄을 보여 주고 확인 */
  async confirmDiff(text) {
    const noAsk = el('input', { type: 'checkbox' });
    const ok = await DiffView.show({
      title: `서버에 저장 — ${this.name}`, server: this.profile,
      left: { label: `서버에 있던 내용 (${this.path})`, text: this.savedText },
      right: { label: '저장할 내용', text },
      note: el('label.check', noAsk, ' 다음부터 묻지 않기 (⚙ 설정 → 파일에서 다시 켤 수 있습니다)'),
      buttons: [{ label: '계속 고치기', value: false }, { label: '저장', value: true, primary: true, focus: true }],
    });
    if (ok && noAsk.checked) Settings.set('editorDiff', false);
    return !!ok;
  }

  /** 연 뒤에 서버 쪽이 바뀌었다: 서버의 지금 내용과 견주어 보여 주고 덮어쓸지 묻는다 */
  async confirmOver(text, now) {
    const over = await Backups.overNote(true, now.size);
    const ok = await DiffView.show({
      title: `서버 파일이 그사이 바뀌었습니다 — ${this.name}`, server: this.profile, sticky: true,
      left: { label: `서버의 지금 내용 (${this.path})`, text: now.text }, right: { label: '저장할 내용', text },
      note: rich(`이 파일을 연 뒤에 다른 사람이나 프로그램이 고쳤습니다. 덮어쓰면 왼쪽에만 있는 것은 사라집니다. ${over.text}`),
      buttons: [{ label: '올리지 않기', value: false, focus: true }, { label: '덮어쓰기', value: true, danger: true }],
    });
    if (!ok) toast(`${this.name} 을(를) 올리지 않았습니다. 고친 내용은 편집기에 그대로 있습니다.`, 'info', 4000);
    return !!ok;
  }

  /** 이 파일의 인코딩에 없는 글자: 저장하지 않고 그 자리를 보여 준다 */
  async showBad(bad) {
    const name = this.encSel.selectedOptions[0].textContent;
    if (bad.length) { this.cm.setSelection({ line: bad[0].line, ch: bad[0].col }, { line: bad[0].line, ch: bad[0].col + bad[0].ch.length }); }
    await alertBox('저장하지 않았습니다', `이 파일은 ${name} 인데, 이 인코딩에 없는 글자가 있습니다.\n\n${bad.map((b) => `${b.line + 1}번째 줄: ${b.ch}`).join('\n')}\n\n그대로 저장하면 이 글자가 깨지므로 올리지 않았습니다. 지우거나 다른 글자로 바꾼 뒤 저장하세요.`);
    this.cm.focus();
  }

  /** 올린 결과. 끊겨 있다가 다시 연결되어 이어서 올렸을 때도 온다 */
  onState({ rev, state, eol, mixed }) {
    if (state === 'sent') {
      const s = this.sent.get(rev);
      if (!s) return;
      for (const k of this.sent.keys()) if (k <= rev) this.sent.delete(k);
      if (this.pending <= rev) this.pending = 0;
      this.drawEol({ eol, mixed });
      this.markSaved(s.text, s.gen);
    } else {
      if (state !== 'declined') this.pending = rev; else if (this.pending <= rev) this.pending = 0;
      this.sync();
    }
  }

  /* ---------- 다시 읽기 / 인코딩 ---------- */
  async okToDrop(what) {
    return !this.dirty || confirmBox('고친 내용 버리기', `${this.name} 에 저장하지 않은 내용이 있습니다.\n${what} ${hot('고친 내용은 사라집니다')}.`, { ok: '버리고 다시 읽기', danger: true, server: this.profile });
  }

  async reload() {
    if (this.saving || !(await this.okToDrop('서버 내용을 다시 읽으면'))) return;
    this.cm.setOption('readOnly', true);
    try { this.setDoc(await api.call('editor:reload', this.key, false)); toast('서버 내용을 다시 읽었습니다.', 'ok', 1500); this.checkWrite(); } catch (e) { this.cm.setOption('readOnly', this.lossy); toast(e.message, 'error', 5000); }
    this.cm.focus();
  }

  /** 열린 파일을 또 열었을 때: 고치지 않았고 서버 파일이 바뀌었으면 새 내용으로 */
  async refresh() {
    if (this.dirty || this.saving) return;
    this.cm.setOption('readOnly', true);
    const doc = await api.call('editor:reload', this.key, true).catch(() => null);
    if (doc) { this.setDoc(doc); toast(`${this.name}: 서버에서 바뀐 내용으로 다시 읽었습니다.`, 'info', 2500); } else this.cm.setOption('readOnly', this.lossy);
  }

  async changeEncoding(enc) {
    if (this.saving || !(await this.okToDrop('다른 인코딩으로 다시 읽으면'))) { this.encSel.value = this.enc; return; }
    try { this.setDoc(await api.call('editor:reread', this.key, enc)); } catch (e) { this.encSel.value = this.enc; toast(e.message, 'error', 5000); }
    this.cm.focus();
  }

  /* ---------- 찾기 / 바꾸기 ---------- */
  buildFind() {
    const B = (label, title, fn) => el('button.btn.small', { type: 'button', title, onclick: () => { fn(); } }, label);
    const flag = (label, title) => { const b = B(label, title, () => { b.classList.toggle('on'); this.find(); this.findIn.focus(); }); return b; };
    this.findIn = el('input.input', { placeholder: '찾을 글자', spellcheck: false, title: 'Enter: 다음 · Shift+Enter: 이전 · Esc: 닫기', oninput: () => this.find(true) });
    this.replIn = el('input.input', { placeholder: '바꿀 글자', spellcheck: false, title: 'Enter: 바꾸고 다음으로' });
    this.caseBtn = flag('Aa', '대소문자 구분');
    this.reBtn = flag('.*', '정규식 (바꿀 글자에 $1 · \\n · \\t 를 쓸 수 있음)');
    this.findCount = el('span.find-count');
    this.replRow = el('span.ed-repl', this.replIn,
      B('바꾸기', '지금 찾은 곳을 바꾸고 다음으로 (Enter)', () => this.replaceOne()),
      B('모두 바꾸기', '찾은 곳을 모두 바꾸기', () => this.replaceAll()));
    this.findBar = el('div.pv-find.ed-find.hidden', this.findIn, this.caseBtn, this.reBtn, this.findCount,
      B('▲', '이전 (Shift+Enter)', () => this.step(-1)), B('▼', '다음 (Enter)', () => this.step(1)),
      this.replRow, el('span.spacer'), B('✕', '닫기 (Esc)', () => this.closeFind()));
    this.hits = [];
    return this.findBar;
  }

  get finding() { return !this.findBar.classList.contains('hidden'); }

  openFind(replace) {
    const sel = this.cm.getSelection();
    this.findBar.classList.remove('hidden');
    this.replRow.classList.toggle('hidden', !replace || this.lossy);
    if (sel && !sel.includes('\n') && !this.reBtn.classList.contains('on')) this.findIn.value = sel;
    this.find();
    this.findIn.focus();
    this.findIn.select();
    this.cm.refresh();
  }

  closeFind() {
    this.findBar.classList.add('hidden');
    this.find();
    this.cm.refresh();
    this.cm.focus();
  }

  /** 찾을 정규식. 없으면 null */
  query() {
    const q = this.findIn.value;
    if (!this.finding || !q) return null;
    return new RegExp(this.reBtn.classList.contains('on') ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), this.caseBtn.classList.contains('on') ? '' : 'i');
  }

  /** 찾은 곳을 색칠하고 센다. go: 커서에서 가장 가까운 다음 자리로 */
  find(go) {
    clearTimeout(this.findTimer);
    if (this.overlay) { this.cm.removeOverlay(this.overlay); this.overlay = null; }
    this.hits = [];
    this.findCount.textContent = '';
    this.findCount.classList.remove('none');
    let re;
    try { re = this.query(); } catch (_) { this.findCount.textContent = '정규식 오류'; this.findCount.classList.add('none'); return; }
    if (!re) return;
    const g = new RegExp(re.source, re.flags + 'g');
    this.overlay = { token: (s) => {
      g.lastIndex = s.pos;
      const m = g.exec(s.string);
      if (!m || !m[0]) s.skipToEnd();
      else if (m.index > s.pos) s.pos = m.index;
      else { s.pos += m[0].length; return 'searching'; }
      return null;
    } };
    this.cm.addOverlay(this.overlay);
    const cur = this.cm.getSearchCursor(re, { line: 0, ch: 0 }, { multiline: false });
    while (this.hits.length < EDITOR_FIND_LIMIT && cur.findNext()) this.hits.push([cur.from(), cur.to()]);
    if (go && this.hits.length) this.step(1, true); else this.drawCount();
  }

  /** 글자를 고치는 동안에는 잠시 뒤에 한 번만 다시 센다 */
  findSoon() {
    if (!this.finding) return;
    clearTimeout(this.findTimer);
    this.findTimer = setTimeout(() => this.find(), 200);
  }

  drawCount() {
    const from = this.cm.getCursor('from'), to = this.cm.getCursor('to');
    const at = this.hits.findIndex(([a, b]) => !CodeMirror.cmpPos(a, from) && !CodeMirror.cmpPos(b, to));
    const n = this.hits.length >= EDITOR_FIND_LIMIT ? EDITOR_FIND_LIMIT + '+' : this.hits.length;
    this.findCount.classList.toggle('none', !this.hits.length);
    this.findCount.textContent = !this.findIn.value ? '' : !this.hits.length ? '없음' : at < 0 ? `${n}곳` : `${at + 1} / ${n}`;
  }

  /** 다음(1)·이전(-1)으로. here: 지금 자리에 있는 것도 (글자를 치는 동안 자꾸 넘어가지 않게) */
  step(d, here) {
    let re;
    try { re = this.query(); } catch (_) { return; }
    if (!re) return;
    const end = { line: this.cm.lastLine() + 1, ch: 0 }, start = { line: 0, ch: 0 };
    const seek = (pos) => { const c = this.cm.getSearchCursor(re, pos, { multiline: false }); return c.find(d < 0) && c; };
    const c = seek(this.cm.getCursor(d < 0 || here ? 'from' : 'to')) || seek(d < 0 ? this.cm.clipPos(end) : start);
    if (c) { this.cm.setSelection(c.from(), c.to()); this.cm.scrollIntoView({ from: c.from(), to: c.to() }, 80); }
    this.drawCount();
  }

  replacement(m) {
    const s = this.replIn.value;
    if (!this.reBtn.classList.contains('on')) return s;
    return s.replace(/\\([nt\\])|\$(\d|&|\$)/g, (_x, esc, n) => (esc ? { n: '\n', t: '\t', '\\': '\\' }[esc] : n === '$' ? '$' : n === '&' ? m[0] : m[n] || ''));
  }

  replaceOne() {
    let re;
    try { re = this.query(); } catch (_) { return; }
    if (!re || this.lossy) return;
    const from = this.cm.getCursor('from'), c = this.cm.getSearchCursor(re, from, { multiline: false }), m = c.findNext();
    // 지금 고른 것이 찾은 글자일 때만 바꾸고, 아니면 먼저 그 자리를 보여 준다
    if (m && !CodeMirror.cmpPos(c.from(), from) && !CodeMirror.cmpPos(c.to(), this.cm.getCursor('to'))) { c.replace(this.replacement(m)); this.cm.setCursor(c.to()); }
    this.step(1);
  }

  replaceAll() {
    let re;
    try { re = this.query(); } catch (_) { return; }
    if (!re || this.lossy) return;
    let n = 0;
    this.cm.operation(() => {
      const c = this.cm.getSearchCursor(re, { line: 0, ch: 0 }, { multiline: false });
      for (let m; (m = c.findNext()); n++) c.replace(this.replacement(m));
    });
    toast(n ? `${n}곳을 바꿨습니다. 되돌리려면 Ctrl+Z` : '바꿀 것이 없습니다.', n ? 'ok' : 'info', 2500);
  }

  async gotoLine() {
    const v = await promptText('줄 번호로 가기', `1 ~ ${this.cm.lineCount()}`, String(this.cm.getCursor().line + 1), { ok: '가기' });
    const n = parseInt(v, 10);
    if (n > 0) this.goTo({ line: n - 1 });
  }

  /** 그 자리로 옮기고 화면 가운데쯤에 보인다. 떠난 자리는 "이전 위치"에 남는다 */
  goTo({ line, ch = 0, to }) {
    Editors.leave(this);
    line = Math.max(0, Math.min(line, this.cm.lastLine()));
    if (to) this.cm.setSelection({ line, ch }, { line, ch: to }); else this.cm.setCursor({ line, ch });
    this.cm.scrollIntoView({ line, ch }, Math.max(40, this.host.clientHeight / 3));
    this.cm.focus();
  }

  /* ---------- 화면 ---------- */
  setWrap(on) {
    this.cm.setOption('lineWrapping', on);
    this.wrapBtn.classList.toggle('on', on);
    localStorage.setItem('editorWrap', on ? '1' : '0');
    this.cm.focus();
  }

  /** 한글 입력 상태에서도 되도록 e.code 로 본다. 단축키는 keys.js 의 '내장 편집기' 묶음 */
  onKey(e) {
    const run = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
    const id = this.actionOf(e);
    if (id) return run(() => this.act(id));
    if (e.isComposing) return;
    if (e.key === 'Escape' && !this.hinting) {
      if (this.finding) run(() => this.closeFind());
      else if (!this.runEl.classList.contains('hidden') && (this.runEl.contains(e.target) || !this.cm.somethingSelected())) run(() => this.closeRun());
    } else if (e.key === 'Enter' && e.target === this.findIn) run(() => this.step(e.shiftKey ? -1 : 1));
    else if (e.key === 'Enter' && e.target === this.replIn) run(() => this.replaceOne());
  }

  menu(e) {
    e.preventDefault();
    const sel = this.cm.getSelection(), ro = this.lossy;
    showMenu(e.clientX, e.clientY, tidyMenu([
      { label: '잘라내기', key: 'Ctrl+X', disabled: !sel || ro, action: () => { api.call('clip:write', sel); this.cm.replaceSelection(''); this.cm.focus(); } },
      { label: '복사', key: 'Ctrl+C', disabled: !sel, action: () => { api.call('clip:write', sel); this.cm.focus(); } },
      { label: '붙여넣기', key: 'Ctrl+V', disabled: ro, action: async () => { this.cm.replaceSelection(await api.call('clip:read'), 'end', 'paste'); this.cm.focus(); } },
      { label: '모두 선택', key: 'Ctrl+A', action: () => { this.cm.execCommand('selectAll'); this.cm.focus(); } },
      '-',
      { label: '찾기…', key: Keys.label('edit.find'), action: () => this.openFind(false) },
      { label: '바꾸기…', key: Keys.label('edit.replace'), disabled: ro, action: () => this.openFind(true) },
      '-',
      ...this.assistMenu(),
      '-',
      { label: '서버 경로 복사', action: () => api.call('clip:write', this.path) },
    ]));
  }

  onShow() {
    for (const f of FilesTabs.values()) if (f.profile.id === this.profile.id) f.retry.onShow(); // 이 탭을 볼 때까지 미뤄 둔 다시 연결
    this.sync(); this.cm.refresh(); setTimeout(() => { if (!$('#modalRoot').children.length) this.cm.focus(); }, 0);
  }

  async onClose() {
    if (this.dirty && !this.dropped && !(await Editors.okToClose([this]))) return false;
    clearTimeout(this.findTimer);
    this.stopRun();
    this.cm.closeHint();
    Drafts.forget(this);
    Editors.tabs.delete(this.key);
    Editors.report();
    await api.call('editor:close', this.key).catch(() => {});
    return true;
  }
}

api.on('editor:state', (r) => { const t = Editors.tabs.get(r.key); if (t) t.onState(r); });
