'use strict';
/* ⌨ 내 PC 터미널: 💻 내 PC 탭에 붙는 PowerShell / cmd / Git Bash 패널.
 * 화면과 위치·높이 규칙은 서버 터미널과 같고(TerminalTab, Dock), 접속·비밀번호·인코딩만 없다.
 */
const LocalShells = {
  list: null,
  async load() { return this.list || (this.list = await api.call('localterm:shells')); },
  get id() { return localStorage.getItem('pcShell') || ''; },
  set id(v) { localStorage.setItem('pcShell', v); },
};
/** 같은 폴더인지 (대소문자·끝의 \ 무시) */
const samePcDir = (a, b) => { const n = (x) => String(x || '').replace(/[\\/]+$/, '').toLowerCase(); return n(a) === n(b); };

class LocalTerm extends TerminalTab {
  constructor(opts) { super({ id: null, name: '내 PC', host: '내 PC', encoding: 'auto' }, opts); }
  get isLocal() { return true; }

  build() {
    super.build();
    this.shellBtn = el('button.btn.small', { title: '셸 바꾸기 (PowerShell · cmd · Git Bash)', onclick: (e) => this.shellMenu(e.currentTarget) }, '셸 ▾');
    this.status.after(this.shellBtn);
    const set = this.reBtn.setState;
    this.reBtn.setState = (st) => { set(st); this.reBtn.textContent = '⟳ 다시 열기'; this.reBtn.title = `셸을 다시 엽니다 (${Keys.label('app.reconnect')})`; };
    this.reBtn.setState('connecting');
  }

  setStatus(state, text) {
    super.setStatus(state, text);
    this.status.classList.toggle('hidden', state === 'open'); // 열려 있으면 셸 이름 버튼만으로 충분
  }

  /** 셸이 프롬프트를 띄울 때마다 알려 주는 현재 폴더 (OSC 9;9;경로) */
  watchCwd() {
    this.cwd = null;
    this.tail = '';
    this.term.parser.registerOscHandler(9, (data) => {
      if (data.startsWith('9;') && data.length > 2) this.setCwd(data.slice(2).replace(/^"|"$/g, '').replace(/\//g, '\\'));
      return true;
    });
  }
  trackPrompt() {}
  retryText() { return 'Enter 를 누르면 다시 엽니다.'; }

  async connect() {
    this.setStatus('connecting', '여는 중…');
    const again = this.everOpen;
    const dir = this.link.takeStartDir() || (again && this.cwd) || this.link.filesDir();
    try {
      const list = await LocalShells.load();
      const r = await api.call('localterm:open', LocalShells.id, this.term.cols, this.term.rows, dir);
      if (this.gone) return api.call('term:close', r.id); // 여는 사이 탭을 닫음
      // 새 셸은 화면을 지우고 시작하므로 앞의 출력을 위로 밀어 남겨 둔다
      if (again) this.term.write(`\r\n\x1b[36m──── ${r.label} 새로 시작 ────\x1b[0m${'\r\n'.repeat(this.term.rows)}`);
      this.term.options.windowsPty = { backend: 'conpty', buildNumber: r.build };
      this.termId = r.id;
      this.everOpen = true;
      this.cwd = null;
      this.shellId = r.shell;
      this.shellBtn.textContent = `${(list.find((x) => x.id === r.shell) || r).label} ▾`;
      this.setStatus('open', '');
      registerTerm(r.id, this);
      api.termResize(r.id, this.term.cols, this.term.rows);
      this.term.focus();
      const next = this.link.takeStartDir(); // 여는 사이 다른 폴더로 옮겨 달라고 함
      if (next) this.link.termCd(next, true);
    } catch (e) {
      this.setStatus('closed', '열지 못함');
      this.term.write(`\r\n\x1b[31m${e.message}\x1b[0m\r\n\x1b[90m${this.retryText()}\x1b[0m\r\n`);
    }
  }

  onExit(msg) {
    if (this.termId) { TermRegistry.delete(this.termId); api.call('term:close', this.termId).catch(() => {}); }
    this.termId = null;
    this.setStatus('closed', '셸 종료');
    this.term.write(`\r\n\x1b[33m[${msg}]\x1b[0m \x1b[90m${this.retryText()}\x1b[0m\r\n`);
  }

  async busy() { return !!this.termId && api.call('localterm:busy', this.termId).catch(() => false); }

  /** 실행 중인 명령이 있으면 끝내도 되는지 묻는다 */
  async okToKill(title, ok) {
    if (!(await this.busy())) return true;
    return confirmBox(title, '내 PC 터미널에서 명령이 실행 중입니다. 계속하면 그 명령도 끝납니다.', { ok });
  }

  async askReconnect() { if (await this.okToKill('터미널 다시 열기', '다시 열기')) return this.reconnect(); }

  async pickShell(id) {
    if (id === this.shellId && this.state === 'open') return this.term.focus();
    if (!(await this.okToKill('셸 바꾸기', '바꾸기'))) return;
    LocalShells.id = id;
    this.reconnect();
  }

  shellItems() { return (LocalShells.list || []).map((s) => ({ label: (s.id === this.shellId ? '● ' : '○ ') + s.label, action: () => this.pickShell(s.id) })); }
  shellMenu(btn) { const r = btn.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, this.shellItems()); }

  moreItems(btn) {
    const L = this.link, dock = L.menuItems('term');
    return [
      { label: '🔍 출력에서 찾기', key: Keys.label('term.find'), action: () => this.find.open() },
      { label: '셸 바꾸기', sub: this.shellItems() },
      { label: '⟳ 새로 시작', key: Keys.label('app.reconnect'), action: () => this.askReconnect() },
      '-',
      L.both && { label: `🔗 폴더 자동으로 맞추기: ${FOLLOW_LABEL[DockPrefs.follow]}…`, action: () => L.followMenu({ currentTarget: btn }) },
      ...dock.filter((x) => !x.danger),
      '-',
      ...this.zoomItems(),
      '-',
      ...dock.filter((x) => x.danger),
    ];
  }

  rightClick(e) {
    showMenu(e.clientX, e.clientY, [
      { label: '복사', key: Keys.label('term.copy'), disabled: !this.term.hasSelection(), action: () => this.copy() },
      { label: '붙여넣기', key: Keys.label('term.paste'), action: () => this.paste() },
      { label: '모두 선택', key: Keys.label('term.selectAll'), action: () => this.term.selectAll() },
      { label: '출력에서 찾기', key: Keys.label('term.find'), action: () => this.find.open() },
      '-',
      { label: '화면 지우기', action: () => this.term.clear() },
      { label: '새로 시작', action: () => this.askReconnect() },
    ]);
  }

  async onClose() { this.gone = true; return super.onClose(true); }
}

/** 💻 내 PC 탭의 파일 ↔ 터미널 결합. 파일 쪽 폴더 = 지금 활성인 패널(왼쪽/오른쪽)의 폴더 */
class LocalDock extends Dock {
  constructor(host) { super(host, 'term'); }
  makeTerm(opts) { return new LocalTerm({ embedded: true, link: this, onState: opts.onState }); }

  filesDir() {
    const d = this.host.activePane && this.host.activePane.cwd;
    return !d || d === '::drives' || /^\\\\[^\\]+\\?$/.test(d) ? null : d; // 드라이브 목록·공유 목록은 폴더가 아님
  }
  takeStartDir() { const d = this.pendingCd; this.pendingCd = null; return d; }

  get paneName() { return '고른 패널'; }
  cdTitle() { const d = this.filesDir(); return `지금 고른 패널에 열린 폴더로 터미널을 한 번 옮깁니다${d ? '\n' + d : ''}\n${FOLLOW_TIP}`; }

  syncView() {
    super.syncView();
    const key = Keys.label('app.togglePanel');
    this.viewBtns.files.title = `파일 ${this.visible('files') ? '숨기기' : '보이기'}`;
    this.viewBtns.term.title = (this.visible('term') ? '터미널 숨기기 — 실행 중인 명령은 계속됩니다' : '터미널 보이기 — 지금 고른 패널의 폴더에서 PowerShell · cmd · Git Bash') + ` (${key})`;
  }

  menuItems() {
    const top = DockPrefs.termPos === 'top';
    return [
      this.both && { label: top ? '⇅ 터미널을 아래로' : '⇅ 터미널을 위로', action: () => this.setTermPos(top ? 'bottom' : 'top') },
      { label: '⏏ 터미널 끄기', danger: true, action: () => this.close() },
    ].filter(Boolean);
  }

  reconnect() { return this.panel ? this.panel.askReconnect() : undefined; }

  async close() {
    if (this.panel && !(await this.panel.okToKill('터미널 끄기', '끄기'))) return;
    return super.close();
  }

  /** 터미널을 dir 로. 꺼져 있으면 그 폴더에서 연다. quiet: 따라가기 */
  async termCd(dir, quiet) {
    if (!dir) { if (!quiet) toast('폴더를 먼저 여세요. (드라이브 목록에서는 옮길 곳이 없습니다)', 'info', 2500); return; }
    const live = this.panel && this.panel.state === 'open';
    if (quiet && (!live || !this.visible('term'))) return;
    if (!live) this.pendingCd = dir;
    if (!this.visible('term')) this.setVisible('term', true);
    const t = this.panel;
    if (!live) { if (t.state === 'closed') t.reconnect(); return; }
    if (!samePcDir(t.cwd, dir) && !(await api.call('localterm:cd', t.termId, dir)) && !quiet) {
      toast('터미널에서 명령이 실행 중이라 폴더를 옮기지 않았습니다. 끝난 뒤 다시 누르세요.', 'info', 3500);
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
