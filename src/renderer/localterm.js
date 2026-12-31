'use strict';
/* ⌨ 내 PC 터미널: 💻 내 PC 탭에 붙는 PowerShell / cmd / Git Bash 패널.
 * 화면과 위치·높이 규칙은 서버 터미널과 같고(TerminalTab, Dock), 접속·비밀번호·인코딩만 없다.
 *  - LocalTerm: 셸 하나 (화면만. 툴바는 LocalTerms 가 하나를 같이 쓴다)
 *  - LocalTerms: 터미널 여러 개를 탭으로 묶은 패널. 두 개까지 나란히. Dock 에는 이것이 "터미널 패널 하나"로 보인다
 *  - LocalDock: 파일 ↔ 터미널. 폴더 맞추기는 언제나 마지막으로 고른 터미널(active) 하나만
 */
const LocalShells = {
  list: null,
  async load() { return this.list || (this.list = await api.call('localterm:shells')); },
  get id() { return localStorage.getItem('pcShell') || ''; },
  set id(v) { localStorage.setItem('pcShell', v); },
};
/** 같은 폴더인지 */
const samePcDir = (a, b) => PC.key(a) === PC.key(b);
/** 터미널 안에서 누르는 분할 키 (Shift 를 더한 것) */
const termSplitKey = () => { const k = Keys.label('app.split'); return !k || /Shift\+/.test(k) ? k : k.replace(/([^+]+|\+)$/, 'Shift+$1'); };

class LocalTerm extends TerminalTab {
  /** opts.group: LocalTerms, opts.dir: 처음 열 폴더, opts.shell: 처음 열 셸 (없으면 최근에 고른 것) */
  constructor(opts) {
    super({ id: null, name: '내 PC', host: '내 PC', encoding: 'auto' }, opts);
    this.startDir = opts.dir || null;
    this.shellId = opts.shell || null;
    this.running = false; // 탭의 "실행 중" 표시
  }
  get isLocal() { return true; }
  get group() { return this.opts.group; }

  build() {
    super.build();
    this.el.firstChild.remove(); // 툴바는 LocalTerms 것을 쓴다
    this.el.classList.add('lt-pane');
    // 누른 쪽이 활성 터미널. 찾기 칸을 눌러도 그 터미널로
    this.el.addEventListener('focusin', () => this.group.activate(this, false));
    const set = this.reBtn.setState;
    this.reBtn.setState = (st) => { set(st); this.reBtn.textContent = '⟳ 다시 열기'; this.reBtn.title = `셸을 다시 엽니다 (${Keys.label('app.reconnect')})`; };
    this.reBtn.setState('connecting');
    // 탭은 한 번만 만들고 글자만 고친다 (누르는 사이 다시 그려 클릭을 놓치지 않게)
    this.shellEl = el('span.lt-shell'); // 자리가 모자라면 숨기고 폴더 이름만 남긴다
    this.dirEl = el('span');
    this.nameEl = el('span.lt-name', this.shellEl, this.dirEl);
    this.tagEl = el('span.lt-tag.hidden');
    this.tabEl = el('div.lt-tab',
      el('button.lt-pick', { type: 'button', role: 'tab', onclick: () => this.group.activate(this) }, this.nameEl, this.tagEl),
      el('button.lt-x', { type: 'button', title: '이 터미널 끝내기', onclick: () => this.group.askClose(this) }, '✕'));
    this.tabEl.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // 가운데 단추의 자동 스크롤 막기
    this.tabEl.addEventListener('auxclick', (e) => { if (e.button === 1) this.group.askClose(this); });
    this.tabEl.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, this.tabItems()); });
  }

  get shell() { return (LocalShells.list || []).find((s) => s.id === this.shellId); }
  /** 탭에 보일 폴더. 셸이 뜨는 동안에는 열려고 하는 폴더 */
  get dirShown() { return this.cwd || this.startDir || this.openDir || ''; }
  get names() {
    const name = this.shell ? this.shell.short : '터미널', dir = this.dirShown;
    return dir ? [`${name} · `, dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || dir] : ['', name];
  }
  /** "PowerShell · api" */
  get label() { return this.names.join(''); }

  /** 탭 글자. no: 같은 이름이 여럿일 때 두 번째부터 붙는 번호 */
  drawTab(no) {
    const [shell, dir] = this.names, name = dir + (no > 1 ? ` ${no}` : '');
    const tag = this.state !== 'open' ? this.stateText || '' : this.running ? '실행 중' : '';
    if (this.shellEl.textContent !== shell) this.shellEl.textContent = shell;
    if (this.dirEl.textContent !== name) this.dirEl.textContent = name;
    if (this.tagEl.textContent !== tag) this.tagEl.textContent = tag;
    this.tagEl.className = 'lt-tag' + (tag ? '' : ' hidden') + (this.state === 'closed' ? ' closed' : '');
    this.nameEl.parentNode.title = [this.shell ? this.shell.label : '', this.dirShown, this.running ? '명령이 실행 중입니다' : ''].filter(Boolean).join('\n');
  }

  setStatus(state, text) {
    this.stateText = text;
    if (state !== 'open') this.setRunning(false);
    super.setStatus(state, text); // → opts.onState
  }

  /** 금방 끝나는 명령마다 깜박이지 않게 잠깐 두고 표시한다 */
  setRunning(on) {
    clearTimeout(this.runTimer);
    const set = (v) => { if (this.running !== v) { this.running = v; this.group.draw(); } };
    if (on) this.runTimer = setTimeout(() => set(true), 400); else set(false);
  }

  /** 셸이 프롬프트를 띄울 때마다 알려 주는 현재 폴더 (OSC 9;9;경로) */
  watchCwd() {
    this.cwd = null;
    this.tail = '';
    this.term.parser.registerOscHandler(9, (data) => {
      if (data.startsWith('9;') && data.length > 2) this.setCwd(PC.win ? data.slice(2).replace(/^"|"$/g, '').replace(/\//g, '\\') : data.slice(2));
      return true;
    });
  }
  setCwd(d) {
    if (!d || d === this.cwd) return;
    this.cwd = d;
    this.group.draw();
    if (this.group.active === this) this.link.onTermCwd(d); // 다른 터미널의 cd 는 파일을 옮기지 않는다
  }
  trackPrompt() {}
  retryText() { return 'Enter 를 누르면 다시 엽니다.'; }
  takeStartDir() { const d = this.startDir; this.startDir = null; return d; }

  async connect() {
    this.setStatus('connecting', '여는 중');
    const again = this.everOpen;
    const dir = this.startDir || (again && this.cwd) || this.link.filesDir();
    try {
      this.openDir = dir;
      await LocalShells.load();
      const r = await api.call('localterm:open', this.shellId || LocalShells.id, this.term.cols, this.term.rows, dir);
      if (this.gone) return api.call('term:close', r.id); // 여는 사이 닫음
      // 새 셸은 화면을 지우고 시작하므로 앞의 출력을 위로 밀어 남겨 둔다
      if (again) this.term.write(`\r\n\x1b[36m──── ${r.label} 새로 시작 ────\x1b[0m${'\r\n'.repeat(this.term.rows)}`);
      if (PC.win) this.term.options.windowsPty = { backend: 'conpty', buildNumber: r.build };
      this.termId = r.id;
      this.everOpen = true;
      this.cwd = null;
      this.shellId = r.shell;
      const next = this.takeStartDir(); // 여는 사이 다른 폴더로 옮겨 달라고 했으면 그 폴더
      this.setStatus('open', '');
      registerTerm(r.id, this);
      api.termResize(r.id, this.term.cols, this.term.rows);
      if (this.group.active === this) this.term.focus(); // 여는 사이 다른 터미널로 갔으면 커서를 뺏지 않는다
      if (next && next !== dir) this.cdTo(next);
    } catch (e) {
      this.setStatus('closed', '열지 못함');
      this.term.write(`\r\n\x1b[31m${e.message}\x1b[0m\r\n\x1b[90m${this.retryText()}\x1b[0m\r\n`);
    }
  }

  cdTo(dir) { return api.call('localterm:cd', this.termId, dir); }

  /** reason: 'exit'(직접 끝냄) | 'crash'(뜨지 못했거나 저절로 끝남: 여러 개여도 탭을 남겨 이유를 볼 수 있게) */
  onExit(msg, reason) {
    if (this.termId) { TermRegistry.delete(this.termId); api.call('term:close', this.termId).catch(() => {}); }
    this.termId = null;
    if (reason === 'exit' && this.group.terms.length > 1) return this.group.remove(this);
    this.setStatus('closed', reason === 'exit' ? '끝남' : '예기치 않게 끝남');
    this.term.write(`\r\n\x1b[33m[${msg}]\x1b[0m \x1b[90m${this.retryText()}\x1b[0m\r\n`);
  }

  async busy() { return !!this.termId && api.call('localterm:busy', this.termId).catch(() => false); }

  /** 실행 중인 명령이 있으면 끝내도 되는지 묻는다 */
  async okToKill(title, ok) {
    if (!(await this.busy())) return true;
    return confirmBox(title, `${this.label}\n\n이 터미널에서 명령이 실행 중입니다. 계속하면 ${hot('그 명령도 끝납니다')}.`, { ok, danger: true });
  }

  async askReconnect() { if (await this.okToKill('터미널 다시 열기', '다시 열기')) return this.reconnect(); }

  async pickShell(id) {
    if (id === this.shellId && this.state === 'open') return this.term.focus();
    if (!(await this.okToKill('셸 바꾸기', '바꾸기'))) return;
    LocalShells.id = id;
    this.shellId = id;
    this.reconnect();
  }

  shellItems() { return (LocalShells.list || []).map((s) => ({ label: (s.id === this.shellId ? '● ' : '○ ') + s.label, key: s.desc, action: () => this.pickShell(s.id) })); }

  tabItems() {
    return [
      { label: '이 터미널의 셸 바꾸기', sub: this.shellItems() },
      { label: '⟳ 새로 시작', action: () => this.askReconnect() },
      '-',
      { label: '✕ 이 터미널 끝내기', danger: true, action: () => this.group.askClose(this) },
    ];
  }

  rightClick(e) {
    showMenu(e.clientX, e.clientY, [
      { label: '복사', key: Keys.label('term.copy'), disabled: !this.term.hasSelection(), action: () => this.copy() },
      { label: '붙여넣기', key: Keys.label('term.paste'), action: () => this.paste() },
      { label: '모두 선택', key: Keys.label('term.selectAll'), action: () => this.term.selectAll() },
      { label: '출력에서 찾기', key: Keys.label('term.find'), action: () => this.find.open() },
      '-',
      this.group.newItem(),
      this.group.splitItem(),
      '-',
      { label: '화면 지우기', action: () => this.term.clear() },
      this.saveItem(),
      this.quietItem(),
      { label: '새로 시작', action: () => this.askReconnect() },
    ]);
  }

  async onClose() {
    this.gone = true;
    clearTimeout(this.runTimer);
    this.tabEl.remove();
    return super.onClose(true);
  }
}

api.on('localterm:busy', (id, on) => { const t = TermRegistry.get(id); if (t && t.setRunning) t.setRunning(on); });

/** 터미널 탭 묶음. 툴바: [탭…][＋ 새 터미널][▾] … [◫ 나란히][⋯] */
class LocalTerms {
  constructor(dock, onState) {
    this.dock = this.link = dock;
    this.onState = onState;
    this.kind = 'term';
    this.terms = [];
    this.active = null;
    this.split = null; // [왼쪽, 오른쪽]
    this.uses = 0;
    this.retry = { onShow() {} }; // 끊길 일이 없어 자동 재연결도 없다 (Dock 이 부름)
    this.newBtn = el('button.btn.small.lt-add', { type: 'button', onclick: () => this.add() });
    this.pickBtn = el('button.btn.small.lt-pickshell', { type: 'button', title: '셸을 골라 새 터미널 열기', onclick: (e) => this.shellMenu(e.currentTarget) }, '▾');
    this.splitBtn = el('button.btn.small', { type: 'button', onclick: () => this.toggleSplit() });
    this.linkBox = el('span.inline.link-tools.hidden');
    this.tabs = el('div.lt-tabs', { role: 'tablist' });
    this.tabs.addEventListener('wheel', (e) => { if (e.deltaY && !e.ctrlKey) { e.preventDefault(); this.tabs.scrollLeft += e.deltaY; } }, { passive: false });
    this.reBox = el('span.lt-re');
    this.bar = el('div.toolbar.compact.lt-bar',
      el('span.panel-title', { title: '끌어서 파일과 위/아래 자리 바꾸기' }, '⠿', el('span.pt-name', ' ⌨ 터미널')),
      this.tabs, el('span.lt-new', this.newBtn, this.pickBtn), this.reBox,
      this.room = el('span.spacer'),
      this.linkBox, this.splitBtn,
      moreBtn('터미널', (btn) => this.moreItems(btn)));
    this.handle = el('div.splitter-v.inner.lt-handle.hidden', { title: '끌어서 두 터미널의 폭 조절' });
    makeSplitter(this.handle, {
      cursor: 'col-resize',
      onMove: (_dx, _dy, ev) => {
        const r = this.panes.getBoundingClientRect();
        this.ratio = Math.min(0.85, Math.max(0.15, (ev.clientX - r.left) / r.width));
        localStorage.setItem('pcTermSplit', String(this.ratio));
        this.layout();
      },
    });
    this.ratio = parseFloat(localStorage.getItem('pcTermSplit')) || 0.5;
    this.panes = el('div.lt-panes', this.handle);
    this.el = el('div.term-panel', this.bar, this.panes);
    this.ro = new ResizeObserver(() => { this.fitBar(); this.reveal(); });
    this.ro.observe(this.bar);
  }

  /* ---------- Dock 이 터미널 하나로 다루는 것: 활성 터미널에 넘긴다 ---------- */
  get state() { return this.active ? this.active.state : 'connecting'; }
  get cwd() { return this.active ? this.active.cwd : null; }
  get term() { return this.active.term; }
  doFit() { for (const t of this.split || [this.active]) if (t) t.doFit(); }
  focusMain() { if (this.active) this.active.focusMain(); }
  applySettings() { for (const t of this.terms) t.applySettings(); }
  askReconnect() { return this.active && this.active.askReconnect(); }
  onShow() {
    if (!this.terms.length) return this.add(this.dock.takeStartDir());
    this.layout();
    this.active.onShow();
  }

  /** 실행 중인 명령이 있으면 모두 끝내도 되는지 한 번만 묻는다 */
  async okToKill(title, ok) {
    const on = await Promise.all(this.terms.map((t) => t.busy()));
    const list = this.terms.filter((_t, i) => on[i]);
    if (!list.length) return true;
    return confirmBox(title, list.length === 1 ? `내 PC 터미널에서 명령이 실행 중입니다. 계속하면 ${hot('그 명령도 끝납니다')}.`
      : `내 PC 터미널 ${list.length}개에서 명령이 실행 중입니다. 계속하면 ${hot('그 명령도 모두 끝납니다')}.`, { ok, danger: true });
  }

  async onClose() {
    this.ro.disconnect();
    const list = this.terms;
    this.terms = [];
    this.active = this.split = null;
    await Promise.all(list.map((t) => t.onClose()));
    return true;
  }

  /* ---------- 터미널 더하기·고르기·끝내기 ---------- */
  make(dir, shell) {
    const t = new LocalTerm({ embedded: true, link: this.dock, group: this, dir: dir || this.newDir(), shell: shell || LocalShells.id, onState: () => { this.draw(); this.onState(); } });
    this.terms.push(t);
    this.tabs.append(t.tabEl);
    this.panes.append(t.el);
    return t;
  }

  /** 새 터미널의 폴더: 고른 파일 패널의 폴더. 파일을 숨겼으면 보던 터미널의 폴더 */
  newDir() { return (this.dock.visible('files') && this.dock.filesDir()) || this.cwd || this.dock.filesDir(); }

  add(dir, shell) { const t = this.make(dir, shell); this.activate(t); return t; }

  /** t 를 활성으로. 나란히 보는 중에 다른 탭을 고르면 보던 쪽 자리에 들어온다 */
  activate(t, focus = true) {
    if (!this.terms.includes(t)) return;
    if (t !== this.active) {
      if (this.split && !this.split.includes(t)) this.split[Math.max(0, this.split.indexOf(this.active))] = t;
      this.active = t;
      t.used = ++this.uses;
      this.layout();
      this.reveal();
    }
    if (focus) t.onShow();
  }

  async askClose(t) {
    if (!(await t.okToKill('터미널 끝내기', '끝내기')) || !this.terms.includes(t)) return;
    if (this.terms.length === 1) return this.dock.closeAll(); // 마지막이면 터미널 칸을 접는다
    this.remove(t);
  }

  /** 묶음에서 빼고 셸을 끝낸다. 나란히 보던 중이면 남은 쪽 하나로 */
  remove(t) {
    const i = this.terms.indexOf(t);
    if (i < 0) return;
    const hadFocus = t.el.contains(document.activeElement) || t.tabEl.contains(document.activeElement);
    const left = this.split && this.split.includes(t) ? this.split.find((x) => x !== t) : null;
    this.terms.splice(i, 1);
    if (left) this.split = null;
    if (this.active === t) this.active = left || this.recent();
    t.el.remove();
    t.onClose().catch(() => {});
    this.layout();
    // 다른 곳(파일 목록 등)에서 일하던 중이면 커서는 그대로
    if (this.dock.visible('term')) { if (hadFocus || document.activeElement === document.body) this.active.onShow(); else this.doFit(); }
    this.onState();
  }

  /** 가장 최근에 본 터미널 (except 말고) */
  recent(except) { return this.terms.filter((x) => x !== except).sort((a, b) => (b.used || 0) - (a.used || 0))[0] || null; }

  /** ◫ 두 개를 나란히 ↔ 하나로. 하나뿐이면 새로 열어 오른쪽에 */
  toggleSplit() {
    if (this.split) { this.split = null; this.layout(); return this.active.onShow(); }
    const cur = this.active, other = this.recent(cur);
    if (!other) {
      const t = this.make();
      this.split = [cur, t];
      return this.activate(t);
    }
    this.split = [cur, other].sort((a, b) => this.terms.indexOf(a) - this.terms.indexOf(b)); // 탭 순서대로
    this.layout();
    cur.onShow();
  }

  /* ---------- 그리기 ---------- */
  layout() {
    const sp = this.split;
    this.panes.classList.toggle('split', !!sp);
    this.handle.classList.toggle('hidden', !sp);
    for (const t of this.terms) {
      const at = sp ? sp.indexOf(t) : t === this.active ? 0 : -1;
      t.el.classList.toggle('show', at >= 0);
      t.el.classList.toggle('active', t === this.active);
      t.el.style.order = at === 1 ? 2 : 0;
      t.el.style.flex = sp && at >= 0 ? `${at ? 1 - this.ratio : this.ratio} 1 0` : '';
    }
    this.draw();
  }

  draw() {
    const seen = new Map(), many = this.terms.length > 1;
    for (const t of this.terms) {
      const n = (seen.get(t.label) || 0) + 1;
      seen.set(t.label, n);
      t.drawTab(n);
      t.tabEl.classList.toggle('active', t === this.active);
      t.tabEl.classList.toggle('in-split', !!this.split && this.split.includes(t));
      t.tabEl.firstChild.setAttribute('aria-selected', String(t === this.active));
    }
    const key = Keys.label('app.newTerm'), sk = termSplitKey();
    this.newBtn.textContent = many ? '＋' : '＋ 새 터미널';
    this.newBtn.title = `터미널을 하나 더 엽니다 — 지금 고른 패널의 폴더에서${key ? ` (${key})` : ''}`;
    this.splitBtn.textContent = this.split ? '◫ 하나로 보기' : '◫ 나란히';
    this.splitBtn.classList.toggle('on', !!this.split);
    this.splitBtn.title = (this.split ? '고른 터미널만 크게 봅니다 — 다른 터미널은 탭에 그대로 있습니다' : many ? '터미널 두 개를 좌우로 나란히 봅니다' : '터미널을 하나 더 열어 좌우로 나란히 봅니다') + (sk ? ` (터미널에서 ${sk})` : '');
    const re = this.active && this.active.reBtn;
    if (re && this.reBox.firstChild !== re) this.reBox.replaceChildren(re);
    this.fitBar();
  }

  /** 자리가 모자라면 📂 버튼을 ⋯ 더보기 로 넘겨 탭 이름이 보이게 한다 */
  fitBar() {
    if (!this.bar.clientWidth) return;
    this.bar.classList.remove('narrow');
    this.bar.classList.toggle('narrow', this.room.clientWidth < 4); // 빈 자리가 없으면 탭이 줄어들기 시작한 것
  }

  /** 고른 탭이 보이게 (탭이 많아 옆으로 밀려 있을 때) */
  reveal() {
    if (!this.active) return;
    const t = this.active.tabEl.getBoundingClientRect(), b = this.tabs.getBoundingClientRect();
    if (t.left < b.left) this.tabs.scrollLeft -= b.left - t.left;
    else if (t.right > b.right) this.tabs.scrollLeft += t.right - b.right;
  }

  /* ---------- 메뉴 ---------- */
  newItem() { return { label: '＋ 새 터미널', key: Keys.label('app.newTerm'), action: () => this.add() }; }
  splitItem() { return { label: this.split ? '◫ 하나로 보기' : '◫ 나란히 보기', key: termSplitKey(), action: () => this.toggleSplit() }; }

  shellMenu(btn) {
    const r = btn.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, [
      { label: '새 터미널을 열 셸', header: true },
      ...(LocalShells.list || []).map((s) => ({ label: s.label, key: s.desc, action: () => { LocalShells.id = s.id; this.add(null, s.id); } })),
    ]);
  }

  moreItems(btn) {
    const L = this.dock, dock = L.menuItems('term'), t = this.active;
    return [
      ...(L.both && this.bar.classList.contains('narrow') ? [['a', '왼쪽'], ['b', '오른쪽']].map(([k, n]) => ({ label: `📂 ${n} 폴더로 이동`, key: (L.dirOf(k) || '').split(/[\\/]/).filter(Boolean).pop() || '', action: () => L.termCd(L.dirOf(k)) })) : []),
      { label: '🔍 출력에서 찾기', key: Keys.label('term.find'), action: () => t.find.open() },
      { label: '이 터미널의 셸 바꾸기', sub: t.shellItems() },
      { label: '⟳ 새로 시작', key: Keys.label('app.reconnect'), action: () => t.askReconnect() },
      '-',
      this.newItem(),
      this.splitItem(),
      '-',
      L.both && { label: `🔗 폴더 자동으로 맞추기: ${FOLLOW_LABEL[DockPrefs.follow]}…`, action: () => L.followMenu({ currentTarget: btn }) },
      ...dock.filter((x) => !x.last),
      '-',
      ...t.zoomItems(),
      '-',
      ...dock.filter((x) => x.last),
    ];
  }
}

/** 💻 내 PC 탭의 파일 ↔ 터미널 결합. 파일 쪽 폴더 = 지금 활성인 패널(왼쪽/오른쪽)의 폴더 */
class LocalDock extends Dock {
  constructor(host) {
    super(host, 'term');
    // 폴더가 둘이므로 어느 쪽으로 옮길지 바로 고른다 (서버 화면은 버튼 하나)
    const side = (k, label) => el('button.btn.small', { type: 'button', dataset: { side: k }, onclick: () => this.termCd(this.dirOf(k)), onmouseenter: (e) => { e.currentTarget.title = this.sideTitle(k); }, title: this.sideTitle(k) }, label);
    this.cdSides = { a: side('a', '◀ 왼쪽'), b: side('b', '오른쪽 ▶') };
    this.cdBtn = el('span.cd-sides', el('span.muted.small', '📂 이 폴더로'), el('span.cd-pair', this.cdSides.a, this.cdSides.b));
  }
  makeTerm(opts) { return new LocalTerms(this, opts.onState); }

  filesDir() { return this.realDir(this.host.activePane); }
  /** 왼쪽(a) · 오른쪽(b) 패널에 열린 폴더 */
  dirOf(k) { return this.realDir(this.host[k]); }
  realDir(pane) {
    const d = pane && pane.cwd;
    return !d || d === '::drives' || /^\\\\[^\\]+\\?$/.test(d) ? null : d; // 드라이브 목록·공유 목록은 폴더가 아님
  }
  takeStartDir() { const d = this.pendingCd; this.pendingCd = null; return d; }

  get paneName() { return '고른 패널'; }
  cdTitle() { return ''; }
  sideTitle(k) { const d = this.dirOf(k); return `${k === 'a' ? '왼쪽' : '오른쪽'} 패널에 열린 폴더로 터미널을 한 번 옮깁니다${d ? '\n' + d : ''}\n${FOLLOW_TIP}`; }

  syncView() {
    super.syncView();
    const key = Keys.label('app.togglePanel');
    this.viewBtns.files.title = `파일 ${this.visible('files') ? '숨기기' : '보이기'}`;
    this.viewBtns.term.title = (this.visible('term') ? '터미널 숨기기 — 실행 중인 명령은 계속됩니다' : this.panel ? '터미널 보이기 — 숨겨 둔 터미널이 그대로 나옵니다' : '터미널 보이기 — 지금 고른 패널의 폴더에서 ' + (PC.win ? 'PowerShell · cmd · Git Bash' : '셸(zsh, bash 등)을 엽니다')) + ` (${key})`;
    this.viewBtns.term.classList.toggle('connected', !!this.panel && this.panel.terms.some((t) => t.state === 'open'));
    if (this.panel) this.panel.fitBar();
    if (App.active && App.active.dock === this) Dock.drawBar(); // 설명을 바꿨으므로 한 번 더
  }

  menuItems() {
    const top = DockPrefs.termPos === 'top', n = this.panel ? this.panel.terms.length : 0;
    return [
      this.both && { label: top ? '⇅ 터미널을 아래로' : '⇅ 터미널을 위로', action: () => this.setTermPos(top ? 'bottom' : 'top') },
      { label: n > 1 ? `⏏ 터미널 ${n}개 모두 끄기` : '⏏ 터미널 끄기', danger: true, last: true, action: () => this.close() },
    ].filter(Boolean);
  }

  reconnect() { return this.panel ? this.panel.askReconnect() : undefined; }

  async close() {
    if (this.panel && !(await this.panel.okToKill('터미널 끄기', '끄기'))) return;
    return this.closeAll();
  }
  /** 묻지 않고 모두 끝내고 터미널 칸을 접는다 */
  closeAll() { return super.close(); }

  /** 단축키: 새 터미널. 꺼져 있었으면 켜는 것이 곧 새 터미널 */
  newTerm() {
    const had = !!this.panel;
    if (!this.visible('term')) this.setVisible('term', true);
    if (had) this.panel.add();
  }

  /** 폴더 우클릭 → 이 폴더에서 터미널. 보던 터미널이 바쁘면 새로 연다 */
  async openHere(dir) {
    const t = this.panel && this.panel.active;
    if (dir && t && t.state === 'open' && (await t.busy()) && this.panel) {
      if (!this.visible('term')) this.setVisible('term', true);
      this.panel.add(dir);
      return toast('보던 터미널에서 명령이 실행 중이라 새 터미널로 열었습니다. 앞의 터미널은 탭에 그대로 있습니다.', 'info', 4000);
    }
    return this.termCd(dir);
  }

  /** 활성 터미널을 dir 로. 꺼져 있으면 그 폴더에서 연다. quiet: 따라가기 */
  async termCd(dir, quiet) {
    if (!dir) { if (!quiet) toast('폴더를 먼저 여세요. (드라이브 목록에서는 옮길 곳이 없습니다)', 'info', 2500); return; }
    const t = this.panel && this.panel.active;
    if (quiet && (!t || t.state !== 'open' || !this.visible('term'))) return;
    if (!t) this.pendingCd = dir;
    if (!this.visible('term')) this.setVisible('term', true);
    if (!t) return;
    if (t.state !== 'open') { t.startDir = dir; if (t.state === 'closed') t.reconnect(); return; }
    if (!samePcDir(t.cwd, dir) && !(await t.cdTo(dir)) && !quiet) {
      toast('터미널에서 명령이 실행 중이라 폴더를 옮기지 않았습니다. ＋ 로 새 터미널을 열거나, 끝난 뒤 다시 누르세요.', 'info', 4000);
    }
    if (!quiet) t.term.focus();
  }

  onTermCwd(dir) {
    const f = DockPrefs.follow, pane = this.host.activePane;
    if ((f !== 't2f' && f !== 'both') || !this.visible('files') || !pane.cwd || samePcDir(dir, pane.cwd)) return;
    this.fromTerm = dir;
    pane.go(dir, { quiet: true }).then((ok) => { if (!ok && this.fromTerm === dir) this.fromTerm = null; });
  }
}
