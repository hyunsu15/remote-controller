'use strict';
/* SSH 터미널 탭 (xterm.js) */

const TermRegistry = new Map(); // termId → TerminalTab
// term:open 응답보다 먼저 도착한 출력(접속 배너 등)을 잠시 보관
const TermPending = new Map();
function registerTerm(id, tab) {
  TermRegistry.set(id, tab);
  const p = TermPending.get(id);
  TermPending.delete(id);
  if (p) for (const ev of p) ev[0] === 'data' ? tab.onData(ev[1]) : ev[0] === 'enc' ? tab.onAutoEncoding(ev[1]) : ev[0] === 'pwx' ? tab.onPwExpired(ev[1]) : ev[0] === 'pww' ? tab.setPwWarn(ev[1]) : tab.onExit(ev[1], ev[2]);
}
/** 단축키로 하는 터미널 동작 (키는 keys.js). 단어 지우기는 셸의 편집 키를 대신 보냄 */
const TERM_ACTIONS = {
  'term.selectAll': (t) => t.selectAll(),
  'term.find': (_t, tab) => tab.find.open(),
  'term.wordBack': (t) => t.input('\x17'),  // Ctrl+W
  'term.wordNext': (t) => t.input('\x1bd'), // Alt+D
  'term.top': (t) => t.scrollToTop(),
  'term.bottom': (t) => t.scrollToBottom(),
  'term.lineUp': (t) => t.scrollLines(-1),
  'term.lineDown': (t) => t.scrollLines(1),
};
function pendTerm(id, ev) {
  if (!TermPending.has(id)) {
    TermPending.set(id, []);
    setTimeout(() => TermPending.delete(id), 30000);
  }
  const a = TermPending.get(id);
  if (a.length < 5000) a.push(ev);
}

/** 터미널 출력·로그를 내 PC 파일로. name: 파일 이름의 앞부분 */
async function saveOutput(name, text) {
  if (!text.trim()) return toast('저장할 내용이 없습니다.', 'info');
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  const file = `${name.replace(/[^\w가-힣. -]+/g, ' ').trim() || '출력'}_${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.txt`;
  try {
    const p = await api.call('file:saveText', file, text + '\n');
    if (p) toastAct('저장했습니다: ' + p, '폴더 열기', () => api.call('local:reveal', p));
  } catch (e) { toast('저장하지 못했습니다: ' + e.message, 'error', 6000); }
}

/** 파일 안내를 닫은 뒤: 기다리던 터미널 안내를 지금 보는 탭에 */
function syncTermTips() {
  const t = App.active && App.active.dock && App.active.dock.term;
  if (t && t.syncTip) t.syncTip();
}

class TerminalTab {
  /**
   * opts.embedded: 파일 탭에 붙는 터미널 패널 (탭 목록에 안 나옴)
   * opts.link: 파일과 묶어 주는 Dock
   * opts.deck: 이 터미널이 들어갈 묶음 (ServerTerms. 처음 연 터미널은 스스로 만든다: this.deck)
   * opts.onOpen: 연결될 때마다 호출, opts.onState: 상태 변경 알림
   */
  constructor(profile, opts = {}) {
    this.opts = opts;
    this.embedded = !!opts.embedded;
    this.deck = null;
    this.link = opts.link || null;
    this.kind = 'term';
    this.profile = profile;
    this.title = profile.name || profile.host;
    this.color = profile.color;
    this.startCwd = opts.cwd || null;
    this.termId = null;
    this.state = 'connecting';
    this.encoding = profile.encoding || 'auto';
    this.fontSize = Settings.get('termFontSize') || 14;
    this.build();
  }

  /** 이 터미널이 든 묶음, 묶음의 첫 터미널(탭·툴바의 주인), 그 탭에서 지금 보는 터미널인지 */
  get group() { return this.deck || this.opts.deck || null; }
  get root() { return this.opts.deck ? this.opts.deck.main : this; }
  get isCur() { const g = this.group; return !g || g.active === this; }

  build() {
    this.status = el('span.status.connecting', '연결 중…');
    this.encSel = encodingSelect(this.encoding, (v) => this.setEncoding(v));
    this.scriptChip = el('span.script-chip.hidden');
    this.scriptStop = el('button.btn.small.danger.hidden', { title: '스크립트 중지', onclick: () => this.termId && api.call('term:stopScript', this.termId) }, '■ 중지');
    const E = this.embedded, extra = !!this.opts.deck;
    this.reBtn = reconnectBtn(() => this.askReconnect(), E, true);
    this.retry = new AutoReconnect(this, (st) => {
      if (st.left) this.setStatus('closed', `연결 끊김 · ${st.left}초 후 다시 연결`);
      else if (st.hidden) this.setStatus('closed', '연결 끊김 · 탭을 열면 다시 연결');
      else if (st.cancelled) { this.setStatus('closed', '연결 끊김'); this.term.write('\x1b[90m[자동 연결을 취소했습니다. Enter 를 누르면 다시 연결합니다.]\x1b[0m\r\n'); }
    });
    // 파일과 묶인 경우 📂 터미널을 이 폴더로 · 🔗 따라가기 (Dock 이 채움)
    this.linkBox = extra ? this.root.linkBox : el('span.inline.link-tools.hidden');
    this.pwChip = el('button.btn.small.pw-chip.hidden', { onclick: () => PwChange.open(this, { reason: 'warn' }) });
    this.box = el('div.term-box');
    this.toolsA = el('span.term-tools', this.status, this.reBtn, this.retry.cancelBtn, this.scriptChip, this.scriptStop, this.pwChip);
    this.toolsB = el('span.term-tools', labeledEnc(this.encSel));
    if (!this.isLocal) this.pane = el('div.lt-pane.srv-pane', this.box);
    if (!this.isLocal && !extra) this.deck = new ServerTerms(this);
    if (!E) this.link = this.dock = new Dock(this, 'files');
    this.el = extra ? this.pane : el(E ? 'div.term-panel' : 'div.tabview.term-view',
      el('div.toolbar' + (E ? '.compact' : ''),
        E ? el('span.panel-title', { title: '끌어서 파일과 위/아래 자리 바꾸기' }, '⠿', el('span.pt-name', ' ⌨ 터미널')) : null,
        this.deck && this.deck.strip,
        this.toolsA,
        el('span.spacer'),
        this.linkBox,
        this.bcBtn = el('button.btn.small.on.hidden', { title: '여러 터미널에 같은 입력을 보내는 중 — 눌러서 바꾸거나 끄기', onclick: (e) => this.bcMenu(e.currentTarget) }),
        this.deck && this.deck.splitBtn,
        this.toolsB,
        moreBtn('터미널', (btn) => this.moreItems(btn))),
      this.tipEl = this.buildTip(),
      this.deck ? this.deck.panes : this.box,
      // 같은 서버 파일 관리자 패널 (파일 탭의 터미널 패널과 같은 Dock)
      ...(this.dock ? [this.dock.split, this.dock.wrap] : []));
    if (this.isLocal) this.pane = this.el;
    if (!this.isLocal) this.box.addEventListener('focusin', () => this.group.activate(this, false)); // 나란히 볼 때 누른 쪽이 지금 터미널
    if (this.dock) this.dock.attach();

    this.term = new Terminal({
      fontFamily: Settings.get('termFont'),
      fontSize: this.fontSize,
      cursorBlink: true,
      scrollback: Settings.get('termScrollback'),
      allowProposedApi: true,
      theme: Settings.termTheme(),
      rightClickSelectsWord: false,
    });
    this.fit = new FitAddon.FitAddon();
    this.term.loadAddon(this.fit);
    this.term.onData((d) => {
      if (this.state === 'closed') {
        if (d === '\r') this.askReconnect();
        else if (d === '\x1b' && this.retry.pending) this.retry.stop(true);
        return;
      }
      if (this.broadcasting) {
        this.suggest.onInput(d);
        for (const t of [...App.broadcast].map(curTerm)) if (t.termId && t.state === 'open') { AutoRefresh.typed(t, d); api.termWrite(t.termId, d); }
        return;
      }
      if (this.termId) {
        this.suggest.onInput(d);
        AutoRefresh.typed(this, d);
        api.termWrite(this.termId, d);
      }
    });
    this.suggest = new TermSuggest(this);
    this.find = new TermFind(this);
    TermLinks.attach(this);
    JsonView.attach(this);
    this.watchCwd();
    this.term.onResize(({ cols, rows }) => { if (this.termId) api.termResize(this.termId, cols, rows); });
    this.term.attachCustomKeyEventHandler((e) => this.onKey(e));
    // Ctrl+휠: 글자 크기 (xterm 이 스크롤로 쓰기 전에 가로챔)
    this.box.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      this.zoom(e.deltaY < 0 ? 1 : -1);
    }, { capture: true, passive: false });
    // 맥의 ⌘V: 메뉴의 붙여넣기로 들어온다. 여러 줄 확인을 거치도록 같은 길로 보낸다
    if (PC.mac) this.box.addEventListener('paste', (e) => { e.preventDefault(); e.stopPropagation(); this.paste(); }, true);
    this.box.addEventListener('contextmenu', (e) => { e.preventDefault(); this.rightClick(e); });
    this.ro = new ResizeObserver(() => this.doFit());
    this.ro.observe(this.box);
    if (this.deck) this.deck.watch(this.el.firstChild);
  }

  /** 이 터미널에 치는 것이 여러 탭에 함께 들어가는지 (탭마다 지금 보는 터미널 하나씩) */
  get broadcasting() { const r = this.root; return !r.embedded && this.isCur && App.broadcast.has(r); }
  bcMenu(btn) { const r = btn.getBoundingClientRect(); App.broadcastMenu(this, r.left, r.bottom + 2); }

  /** 툴바 [⋯ 더보기]. 여러 개면 지금 보는 터미널 것 */
  moreItems(btn) {
    const c = curTerm(this);
    if (c !== this) return c.termItems(btn, this);
    return this.termItems(btn, this);
  }
  /** host: 탭·툴바의 주인 */
  termItems(btn, host) {
    const E = host.embedded, L = this.link;
    return [
      { label: '🔍 출력에서 찾기', key: Keys.label('term.find'), action: () => this.find.open() },
      { label: '▶ 저장한 스크립트 실행…', action: () => this.scriptMenu({ target: btn }) },
      ...(this.isLocal ? [] : [{ label: '🏃 서버에서 실행 중인 스크립트…', key: Keys.label('app.procs'), disabled: this.state !== 'open', action: () => Procs.open(this) }]),
      this.saveItem(),
      this.quietItem(),
      this.encSel.menuItem(),
      { label: '⟳ 다시 연결', key: Keys.label('app.reconnect'), action: () => this.askReconnect() },
      '-',
      ...(this.group && !this.isLocal ? [this.group.newItem(), this.group.splitItem()] : []),
      !E && { label: '↗ 같은 서버 터미널을 새 탭으로', action: () => App.openTerminal(this.profile) },
      !E && { label: '◫ 새 탭으로 오른쪽에 나란히', key: Keys.label('app.split'), action: () => App.splitNew(host) },
      !E && { label: '📡 여러 터미널에 동시 입력…', action: () => host.bcMenu(btn) },
      '-',
      L && L.both && { label: `🔗 폴더 자동으로 맞추기: ${FOLLOW_LABEL[DockPrefs.follow]}…`, action: () => L.followMenu({ currentTarget: btn }) },
      ...(L ? L.menuItems('term').filter((x) => x === '-' || !x.last) : []),
      '-',
      ...this.zoomItems(),
      '-',
      ...(L ? L.menuItems('term').filter((x) => x.last) : []),
    ];
  }

  zoomItems() {
    return [
      { label: `글자 크게 (지금 ${this.fontSize})`, key: Keys.label('term.zoomIn'), action: () => this.zoom(1) },
      { label: '글자 작게', key: Keys.label('term.zoomOut'), action: () => this.zoom(-1) },
      this.fontSize !== 14 && { label: '글자 기본 크기(14)로', action: () => Settings.set('termFontSize', 14) },
    ];
  }

  /* ---------- 처음 한 번만 보이는 안내 ---------- */
  buildTip() {
    if (this.isLocal || this.opts.deck || localStorage.getItem('termTipDone')) return null;
    const done = () => { localStorage.setItem('termTipDone', '1'); document.querySelectorAll('.term-tip').forEach((x) => x.remove()); };
    const B = (cls, label, fn) => el('button.btn.small' + cls, { type: 'button', onmousedown: (e) => e.preventDefault(), onclick: () => { done(); fn(); } }, label);
    return el('div.pc-tip.term-tip.hidden', el('span.srv-tip-text', '💡 여기는 서버에 ', el('b', '명령을 입력하는 곳'), '입니다. 파일만 옮길 거라면 닫아도 됩니다.'),
      this.tipHide = B('', '터미널 숨기기', () => { if (this.link) this.link.setVisible('term', false); }), B('.primary', '알겠어요', () => this.term.focus()));
  }
  /** 접속된 뒤에 한 탭에서만. 파일 안내가 보이는 동안은 기다린다 (한 번에 하나) */
  syncTip() {
    if (!this.tipEl || !this.tipEl.isConnected) return;
    const other = [...document.querySelectorAll('.term-tip:not(.hidden)')].some((x) => x !== this.tipEl);
    const both = !!this.link && this.link.both;
    this.tipEl.classList.toggle('hidden', this.state !== 'open' || other || (both && !localStorage.getItem('srvTipDone')));
    this.tipHide.classList.toggle('hidden', !both);
  }

  /** 자주 쓰는 명령: 입력만 하고 실행은 하지 않는다. 모두 보기만 하는 명령 */
  commandItems() {
    return {
      label: '자주 쓰는 명령', disabled: this.state !== 'open',
      sub: [['이 폴더의 파일 보기', 'ls -al'], ['지금 폴더 위치', 'pwd'], ['디스크 남은 용량', 'df -h'], ['메모리', 'free -h'], ['CPU 많이 쓰는 프로그램', 'ps aux --sort=-%cpu | head'], ['이 폴더에서 큰 것', 'du -sh * | sort -h | tail'], ['열려 있는 포트', 'ss -ltn']]
        .map(([label, cmd]) => ({ label, key: cmd, action: () => { this.term.paste(cmd); this.term.focus(); toast('명령을 입력했습니다. Enter 를 누르면 실행됩니다.', 'info', 2500); } })),
    };
  }

  /** 버튼·Enter 로 다시 연결: 파일도 끊겨 있으면 같이 */
  askReconnect() { return this.link ? this.link.reconnect(this) : this.reconnect(); }

  /* ---------- 붙는 파일 패널 (Dock) ---------- */
  get files() { return this.dock ? this.dock.panel : null; }
  get filesShown() { return !!this.dock && this.dock.shown; }
  toggleFiles(force) { if (this.dock) this.dock.toggle(force); }
  closeFiles() { return this.dock ? this.dock.close() : undefined; }
  focusMain() { setTimeout(() => curTerm(this).term.focus(), 0); }

  /** 프롬프트·창 제목에서 읽은 현재 폴더 */
  setCwd(d) {
    if (d) this.markReady(); // 프롬프트가 떴다
    if (!d || d === this.cwd) return;
    this.cwd = d;
    if (this.group) this.group.draw(); // 탭 이름
    if (this.link && this.isCur) this.link.onTermCwd(d); // 다른 터미널의 cd 는 파일을 옮기지 않는다
  }

  /* ---------- 준비됨: 셸을 쓸 수 있게 된 시점 (같이 연 파일 패널이 이때 이어서 연결) ---------- */
  /** 셸이 열림. 프롬프트가 보이거나, 폴더를 알 수 없는 프롬프트면 잠시 뒤 준비된 것으로 본다 */
  armReady(override) {
    this.ready = false;
    this.pwHold = false; // 비밀번호 만료: 바꾸기 전에는 파일을 연결하지 않음
    this.loginPw = { ...override }; // 물어본 사용자 이름·비밀번호
    clearTimeout(this.readyTimer);
    this.readyTimer = setTimeout(() => this.markReady(), 1200);
    this.seePrompt('');
  }

  /** "$ " 처럼 폴더가 없는 프롬프트: $ # % > 로 끝난 채 잠깐 조용하면 준비된 것으로 보고, 위의 1.2초를 다 기다리지 않는다 */
  seePrompt(s) {
    if (this.ready) return;
    this.tail = ((this.tail || '') + s).slice(-200);
    clearTimeout(this.promptTimer);
    if (/[$#%>❯] ?$/.test(this.tail.replace(/\x1b(?:\[[\d;?]*[a-zA-Z]|\][^\x07]*\x07)/g, ''))) this.promptTimer = setTimeout(() => this.markReady(), 120);
  }

  markReady() {
    if (this.ready || this.pwHold || this.state !== 'open' || !this.loginPw) return;
    clearTimeout(this.readyTimer);
    this.ready = true;
    this.tail = '';
    const ov = this.loginPw;
    this.loginPw = null;
    if (this.link) this.link.onTermReady(ov);
  }

  onPwExpired(info) {
    if (!this.ready) this.pwHold = true;
    PwChange.open(this, { reason: 'expired', text: info.text });
  }

  /** 툴바의 "🔑 N일 후 만료" 표시. days 가 null 이면 숨김 (비밀번호를 바꿨거나 연결이 끊김) */
  setPwWarn(days) {
    this.pwWarnDays = days;
    this.pwChip.classList.toggle('hidden', days == null);
    if (days == null) return;
    this.pwChip.textContent = `🔑 ${days}일 후 만료`;
    this.pwChip.title = '비밀번호가 곧 만료됩니다. 눌러서 지금 바꾸기 (새 비밀번호는 목록에 저장)';
  }

  /** 비밀번호를 바꿈 → 새 비밀번호로 이어서 (직접 바꿔 새 비밀번호를 모르면 저장된 것/물어보기) */
  releaseHold(password) {
    if (!this.pwHold) return;
    this.pwHold = false;
    if (this.loginPw) this.loginPw = password ? { ...this.loginPw, password } : null;
    if (this.loginPw) this.markReady();
    else { this.ready = true; if (this.link) this.link.onTermReady(null); }
  }

  onKey(e) {
    if (e.type !== 'keydown') return true;
    // Ctrl+C: 선택한 글자가 있으면 복사, 없으면 셸에 넘겨 명령 중단 (복사 키로 지정해 두어도 같음)
    const ctrlC = e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyC';
    if (ctrlC && this.term.hasSelection()) { e.preventDefault(); this.copy(); this.term.clearSelection(); return false; }
    if (!ctrlC && Keys.match(e, 'term.copy')) { e.preventDefault(); this.copy(); return false; }
    // preventDefault: 브라우저의 기본 붙여넣기까지 되어 두 번 들어가지 않게
    if (Keys.match(e, 'term.paste')) { e.preventDefault(); this.paste(); return false; }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyV' && this.pasteHintDue()) { e.preventDefault(); this.pasteHint(); return false; }
    // 전체 화면 프로그램(vi, screen 등) 안에서는 Ctrl+A 같은 키를 그 프로그램에 넘긴다 (Ctrl+Shift 조합은 앱이 받음)
    if (this.term.buffer.active.type === 'normal' || (e.ctrlKey && e.shiftKey)) {
      const act = Object.keys(TERM_ACTIONS).find((id) => Keys.match(e, id));
      if (act) { e.preventDefault(); TERM_ACTIONS[act](this.term, this); return false; }
    }
    if (Keys.match(e, 'term.zoomIn')) { this.zoom(1); return false; }
    if (Keys.match(e, 'term.zoomOut')) { this.zoom(-1); return false; }
    // 흐린 글씨 제안 채우기 (→ / End / Ctrl+→)
    if (this.state === 'open' && this.suggest.onKey(e)) { e.preventDefault(); return false; }
    // 앱 전체 단축키(F1 등)는 셸로 보내지 않음 — 전역 처리기에서 실행
    if (['app.help', 'app.nextTab', 'app.prevTab', 'app.reopenTab', 'app.searchServer', 'app.togglePanel', 'app.reconnect', 'app.localFiles'].some((id) => Keys.match(e, id, true))) return false;
    if (['app.newServer', 'app.closeTab', 'app.split'].some((id) => Keys.match(e, id, true))) return false;
    return true;
  }

  /** 리눅스식에서 Ctrl+V 를 누르면 아무 일도 없어 보인다 → 한 번 답할 때까지 안내. PowerShell 은 스스로 붙여넣으므로 제외 */
  pasteHintDue() {
    return localStorage.getItem('pasteHintDone') !== '1' && Keys.termStyle() === 'linux' && this.state === 'open' && this.term.buffer.active.type === 'normal'
      && !(this.isLocal && ['powershell', 'pwsh'].includes(this.shellId));
  }

  pasteHint() {
    document.querySelector('.toast.paste-hint')?.remove();
    const pick = (label, fn, cls = '') => el('button.btn.small' + cls, { type: 'button', onclick: () => { localStorage.setItem('pasteHintDone', '1'); t.remove(); this.term.focus(); fn(); } }, label);
    const t = toast([`터미널에서 붙여넣기는 ${Keys.label('term.paste')} 입니다.\nCtrl+V 로 붙여넣으려면 단축키를 윈도우식으로 바꾸세요. ⚙ 설정에서 되돌릴 수 있습니다.`,
      el('div.toast-btns', pick('윈도우식으로 바꾸고 붙여넣기', () => { Keys.setTermStyle('windows'); this.paste(); }, '.primary'), pick('그대로 쓰기', () => {}))], 'info', 15000);
    t.classList.add('paste-hint');
  }

  async copy() {
    const s = this.term.getSelection();
    if (s) { await api.call('clip:write', s); toast('복사됨', 'info', 900); }
  }

  async paste() {
    const s = await api.call('clip:read');
    if (!s || !this.termId || this.state !== 'open') return;
    if (!(await this.confirmPaste(s))) return;
    if (this.termId && this.state === 'open') this.term.paste(s); // 묻는 동안 끊겼을 수 있음
  }

  /** 여러 줄이면 줄마다 바로 실행될 수 있어 내용을 보여 주고 묻는다. vi 같은 전체 화면 프로그램 안에서는 묻지 않음 */
  async confirmPaste(s) {
    const lines = s.replace(/[\r\n]+$/, '').split(/\r\n|\r|\n/);
    if (lines.length < 2 || !Settings.get('confirmPaste') || this.term.buffer.active.type !== 'normal') return true;
    const never = el('input', { type: 'checkbox' });
    const n = this.broadcasting ? App.broadcast.size : 1;
    const SHOW = 200;
    const ok = await modal({
      title: `${lines.length}줄을 붙여넣을까요?`, width: 620,
      body: el('div',
        el('div', `${this.profile.name || this.profile.host} 터미널에 붙여넣습니다. ${this.isLocal ? '셸' : '서버'}에 따라 줄마다 바로 실행될 수 있습니다.`),
        n > 1 ? el('div.warn', `⚠ 동시 입력 중이라 터미널 ${n}개에 똑같이 들어갑니다.`) : null,
        el('div.paste-view.mono', lines.slice(0, SHOW).join('\n') + (lines.length > SHOW ? `\n… (${lines.length - SHOW}줄 더 있음)` : '')),
        el('label.check', never, ' 다음부터 묻지 않음 (⚙ 환경 설정 → 연결 · 터미널에서 다시 켜기)')),
      buttons: [{ label: '취소', value: false, focus: true }, { label: '붙여넣기', primary: true, value: true }],
    });
    if (ok && never.checked) Settings.set('confirmPaste', false);
    return !!ok;
  }

  rightClick(e) {
    JsonView.hideChip();
    showMenu(e.clientX, e.clientY, [
      { label: '복사', key: Keys.label('term.copy'), disabled: !this.term.hasSelection(), action: () => this.copy() },
      { label: '붙여넣기', key: Keys.label('term.paste'), action: () => this.paste() },
      { label: '모두 선택', key: Keys.label('term.selectAll'), action: () => this.term.selectAll() },
      { label: '출력에서 찾기', key: Keys.label('term.find'), action: () => this.find.open() },
      JsonView.menuItem(this.term.getSelection(), JsonView.underTerm(this, e), this.profile),
      '-',
      { label: '화면 지우기', action: () => this.term.clear() },
      this.saveItem(),
      this.quietItem(),
      this.commandItems(),
      { label: '다시 연결', action: () => this.askReconnect() },
      '-',
      this.group.newItem(),
      this.group.splitItem(),
      '-',
      { label: '🔑 이 서버 비밀번호 변경…', disabled: this.state !== 'open', action: () => PwChange.open(this, { reason: 'manual' }) },
      '-',
      { label: '이 서버의 명령 제안 기록 지우기…', danger: true, action: async () => {
        if (await confirmBox('명령 제안 기록 지우기', `${this.profile.host} 에서 친 명령 기록(흐린 글씨 제안에 쓰는 것)을 지울까요? ${hot('되돌릴 수 없습니다')}.\n서버의 셸 기록(~/.bash_history)은 그대로입니다.`, { ok: '지우기', danger: true })) {
          TermHistory.clear(this.profile); this.suggest.clear(); toast('지웠습니다.', 'ok', 1200);
        }
      } },
    ]);
  }

  zoom(d) {
    Settings.set('termFontSize', Math.max(8, Math.min(32, (Settings.get('termFontSize') || 14) + d)));
  }

  /** 설정(테마/글꼴) 변경 반영 */
  applySettings() {
    this.fontSize = Settings.get('termFontSize') || 14;
    this.term.options.fontSize = this.fontSize;
    this.term.options.fontFamily = Settings.get('termFont');
    this.term.options.theme = this.find.theme();
    this.term.options.scrollback = Settings.get('termScrollback');
    if (this.term.wakeCursor) this.term.wakeCursor();
    this.doFit();
    if (this.deck) for (const t of this.deck.terms) if (t !== this) t.applySettings();
    if (this.files) this.files.applySettings();
  }

  /* ---------- 스크립트 ---------- */
  async scriptMenu(e) {
    const list = (await api.call('scripts:list')).filter((x) => x.kind === 'remote');
    const r = e && e.target ? e.target.getBoundingClientRect() : { left: 300, bottom: 80 };
    showMenu(r.left, r.bottom + 2, [
      { label: '서버 자동화 스크립트', header: true, disabled: true, action: () => {} },
      ...list.map((sc) => ({ label: '▶ ' + sc.name, disabled: this.state !== 'open', action: () => this.runScript(sc) })),
      list.length ? '-' : null,
      { label: '✎ 바로 입력해서 실행…', disabled: this.state !== 'open', action: () => this.quickScript() },
      { label: '📜 스크립트 관리…', action: () => App.openScripts() },
    ].filter(Boolean));
  }

  async quickScript() {
    const ta = el('textarea.input.mono', { rows: 8, placeholder: 'su - oracle\nsqlplus / as sysdba\n\n비밀번호 프롬프트에는 {password} 가 자동 입력됩니다.' }, localStorage.getItem('quickScript') || '');
    const v = await modal({
      title: '바로 실행 (서버 자동화)', width: 620,
      body: el('div', ta, el('div.hint', '한 줄에 명령 하나. 셸 프롬프트가 나오면 다음 줄을 입력합니다. 문법은 스크립트 탭의 도움말을 참고하세요.')),
      buttons: [{ label: '취소', value: null }, { label: '▶ 실행', primary: true, value: () => ta.value }],
    });
    if (!v) return;
    localStorage.setItem('quickScript', v);
    this.runScript({ name: '바로 실행', content: v, useDefault: true, responders: [] });
  }

  async runScript(sc) {
    if (!this.termId || this.state !== 'open') return toast('터미널이 연결되어 있지 않습니다.', 'error');
    this.scriptName = sc.name;
    try {
      const answers = sc.answers || await Deploy.askAnswers(await api.call('scripts:asks', sc), '📜 ' + sc.name);
      if (!answers) return;
      await api.call('term:runScript', this.termId, { answers, id: sc.id, name: sc.name, content: sc.content, responders: sc.responders || [], useDefault: sc.useDefault !== false });
      this.term.focus();
    } catch (err) { toast('스크립트 실행 실패: ' + err.message, 'error', 6000); }
  }

  onScriptStatus(st) {
    const chip = this.scriptChip;
    chip.classList.remove('hidden', 'error', 'done');
    const name = this.scriptName || '스크립트';
    if (st.state === 'running') {
      chip.textContent = `▶ ${name} (${st.step}/${st.total}) ${st.message || ''}`;
      this.scriptStop.classList.remove('hidden');
    } else if (st.state === 'info') {
      chip.title = st.message;
      toast(`${name}: ${st.message}`, 'info', 2500);
      return;
    } else {
      this.scriptStop.classList.add('hidden');
      chip.classList.add(st.state === 'done' ? 'done' : 'error');
      chip.textContent = st.state === 'done' ? `✔ ${name} 완료` : st.state === 'stopped' ? `■ ${name} 중지됨` : `✘ ${name}: ${st.message}`;
      chip.title = st.message || '';
      if (st.state === 'error' && !Deploy.watching(this)) toast(`${name} 실패: ${st.message}`, 'error', 6000);
      clearTimeout(this._chipTimer);
      this._chipTimer = setTimeout(() => chip.classList.add('hidden'), st.state === 'done' ? 5000 : 15000);
    }
  }

  doFit() {
    if (!this.box.isConnected || this.box.offsetParent === null) return;
    try { this.fit.fit(); } catch (_) {}
  }

  mount() {
    if (!this.opened) {
      this.term.open(this.box);
      TermLight.attach(this.term);
      this.opened = true;
      this.doFit();
      this.connect();
    }
  }

  onShow() {
    curTerm(this).showTerm();
    if (this.dock) this.dock.onHostShow();
  }
  /** 이 터미널이 보이게 됨: 처음이면 연결하고, 미뤄 둔 다시 연결도 한다 */
  showTerm() {
    this.mount();
    setTimeout(() => { this.doFit(); this.term.focus(); }, 0);
    this.retry.onShow();
  }

  /* ---------- 터미널 여러 개 (termdeck.js) ---------- */
  /** 탭 이름: 보고 있는 폴더. 모르면 "터미널" */
  get label() { const d = this.cwd || this.startCwd; return d ? d.replace(/\/+$/, '').split('/').pop() || '/' : '터미널'; }
  drawTab(no) {
    const name = this.label + (no > 1 ? ` ${no}` : ''), lost = this.opened && this.state === 'closed';
    const tag = lost ? '끊김' : this.opened && this.state === 'connecting' ? '연결 중' : this.news ? '새 출력' : '';
    if (this.nameEl.textContent !== name) this.nameEl.textContent = name;
    if (this.tagEl.textContent !== tag) this.tagEl.textContent = tag;
    this.tagEl.className = 'lt-tag' + (tag ? '' : ' hidden') + (lost ? ' closed' : '');
    this.nameEl.parentNode.title = [this.cwd || this.startCwd, this.profile.name || this.profile.host].filter(Boolean).join('\n');
  }
  /** 셸이 명령을 기다리는 중인지 (커서가 있는 줄이 프롬프트로 끝남) */
  atPrompt() {
    const b = this.term.buffer.active, l = b.getLine(b.baseY + b.cursorY);
    return b.type === 'normal' && !!l && /[$#%>❯]\s*$/.test(l.translateToString(true, 0, b.cursorX));
  }
  /** 이미 연결된 옆 터미널 (그 연결을 같이 쓴다) */
  mate() { const g = this.group; return (g && !this.isLocal && g.terms.find((t) => t !== this && t.state === 'open' && t.termId)) || null; }
  /** 묶음에서 빠진 첫 터미널: 탭은 남기고 셸만 끝낸다 */
  sleep() {
    this.gone = true;
    this.retry.stop();
    this.quietOn = false;
    for (const x of [this.readyTimer, this.promptTimer, this.quietTimer]) clearTimeout(x);
    if (this.termId) { TermRegistry.delete(this.termId); api.call('term:close', this.termId).catch(() => {}); }
    this.termId = null;
    this.state = 'closed';
  }

  /* ---------- 현재 폴더 추적 (재연결 때 그 폴더로 돌아가기) ---------- */
  watchCwd() {
    this.cwd = null;
    const take = (d) => { if (d && (d[0] === '/' || d[0] === '~') && this.state === 'open') this.setCwd(d.replace(/\s+$/, '')); };
    // 1) OSC 7 (file://host/path) — 일부 배포판 셸이 보내 준다
    try {
      this.term.parser.registerOscHandler(7, (data) => {
        try { const u = new URL(data); if (u.protocol === 'file:') take(decodeURIComponent(u.pathname)); } catch (_) {}
        return true;
      });
    } catch (_) {}
    // 2) 창 제목 "user@host: ~/dir" (우분투 기본)
    this.term.onTitleChange((t) => { const m = /^[\w.-]+@[\w.-]+:\s*((?:~|\/).*)$/.exec(t || ''); if (m) take(m[1]); });
    this.tail = '';
  }

  /** 3) 프롬프트에서 폴더 읽기: user@host:/path$ , [user@host /path]$ */
  trackPrompt(s) {
    this.tail = (this.tail + s).slice(-600);
    const plain = this.tail
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]/g, '')
      .replace(/\x1b[()][0-9A-Za-z]/g, '')
      .replace(/\x1b./g, '');
    const line = plain.split(/\r\n|\r|\n/).pop();
    if (!line || line.length > 400) return;
    const m = /(?:^|\s)[\w.-]+@[\w.-]+:\s?((?:~|\/)[^\r\n]*?)\s?[$#%>]\s?$/.exec(line)
      || /\[[\w.-]+@[\w.-]+\s+((?:~|\/)[^\]]*)\]\s?[$#]\s?$/.exec(line);
    if (m && this.state === 'open') this.setCwd(m[1]);
  }

  /** 다시 연결된 지점 표시 (위는 이전 셸 로그) */
  writeSeparator(cwd) {
    const hms = (d) => d.toTimeString().slice(0, 8);
    const now = new Date();
    let label = this.lostAt ? ` ${hms(this.lostAt)} 끊김 → ${hms(now)} 다시 연결됨 · 새 셸` : ` ${hms(now)} 다시 연결됨 · 새 셸`;
    if (cwd && cwd !== '~') label += ` · ${cwd} 로 이동`;
    label += ' ';
    const width = (str) => [...str].reduce((n, ch) => n + (ch.codePointAt(0) >= 0x1100 && !/[─→·]/.test(ch) ? 2 : 1), 0);
    const total = Math.max(20, (this.term.cols || 80) - 1);
    const side = Math.max(3, Math.floor((total - width(label)) / 2));
    const rest = Math.max(3, total - side - width(label));
    this.term.write(`\r\n\x1b[36m${'─'.repeat(side)}${label}${'─'.repeat(rest)}\x1b[0m\r\n`);
  }

  openLabel() { return Profiles.who(this.profile, this.loginUser || this.profile.username); }

  setStatus(state, text) {
    this.state = state;
    this.status.className = 'status ' + state;
    this.status.textContent = this.status.title = text;
    this.reBtn.setState(state);
    this.syncTip();
    if (state !== 'open') this.setPwWarn(null); // 다시 연결하면 서버가 새로 알려 준다
    if (this.deck) this.deck.changed(); else if (this.embedded) { if (this.opts.onState) this.opts.onState(state); } else App.updateTab(this);
  }

  /** auto: 끊긴 뒤 자동 재연결 시도 */
  async connect(auto) {
    const p = Profiles.byId(this.profile.id) || this.profile;
    this.profile = p;
    let used;
    this.setStatus('connecting', `${p.host}:${p.port} 연결 중…`);
    // 다시 연결할 때는 성공하면 구분선만 남긴다
    if (!this.everOpen) this.term.write(`\x1b[90m${p.username ? p.username + '@' : ''}${p.host}:${p.port} 에 연결 중…\x1b[0m\r\n`);
    const cwd = this.everOpen ? this.cwd : this.startCwd || null; // startCwd: 다시 연 탭이 있던 폴더
    const opts = { cwd };
    try {
      // 옆에 연결된 터미널이 있으면 그 연결로 셸만 하나 더 연다 (다시 로그인하지 않게). 서버가 막으면 따로 연결한다
      const mate = this.mate(), more = mate && await api.call('term:openMore', mate.termId, this.term.cols, this.term.rows, cwd).catch(() => null);
      if (more) return await this.afterOpen(more, { username: mate.loginUser }, cwd, true);
      const override = await Profiles.credentialsFor(p);
      if (override == null) {
        this.setStatus('closed', '취소됨 — Enter 로 다시 연결');
        this.term.write('\x1b[90m연결을 취소했습니다. Enter 를 누르면 다시 연결합니다.\x1b[0m\r\n');
        if (this.link) this.link.onTermFail();
        return;
      }
      used = override;
      let r;
      try {
        r = await api.call('term:open', p.id, this.term.cols, this.term.rows, override, opts);
      } catch (e) {
        if (!/인증 실패|로그인 실패/.test(e.message)) throw e;
        this.term.write(`\r\n\x1b[31m[${plainAuth(e.message.split('\n')[0])}]\x1b[0m\r\n`);
        const ov = await Profiles.askAfterAuthFail(p, e.message, used);
        if (!ov) throw e;
        this.term.write('\x1b[90m다시 연결 중…\x1b[0m\r\n');
        used = ov;
        r = await api.call('term:open', p.id, this.term.cols, this.term.rows, ov, opts);
      }
      Profiles.keepPassword(p, used);
      await this.afterOpen(r, used, cwd);
    } catch (e) {
      const { title, why, steps, hint, raw } = Profiles.failInfo(p, e.message), msg = title + (why ? ` — ${why}` : '');
      let told = false;
      if (steps) hint.push(...steps.map((s, i) => `${i + 1}. ${s}`));
      this.setStatus('closed', '연결 실패');
      Notices.add(title + (why ? `\n${why}` : ''), { where: Profiles.who(p) });
      // 인증 실패는 다시 시도하지 않는다 (계속 틀리면 서버가 IP 를 막을 수 있음)
      const wait = auto && !isAuthError(e.message) ? this.retry.start() : 0;
      // 파일 칸이 같은 까닭과 할 일을 크게 보여 주면 여기에는 한 줄만 (같은 안내가 위아래로 두 번 나오지 않게)
      const noShell = /셸을 열 수 없/.test(msg), L = this.link;
      if (hint.length && !noShell && L && L.both && L.files && L.files.waitTerm) { hint.splice(0, hint.length, `확인할 것은 ${DockPrefs.termPos === 'top' ? '아래' : '위'} 파일 칸에 있습니다.`); told = true; }
      this.term.write(`\r\n\x1b[31m[연결 실패] ${msg}\x1b[0m\r\n${hint.length ? `\x1b[33m${hint.join('\r\n')}\x1b[0m\r\n` : ''}\x1b[90m${raw && !told ? `자세히: ${raw}\r\n` : ''}${this.retryText(wait)}\x1b[0m\r\n`);
      if (L) L.onTermFail(used, noShell, e.message, wait);
    }
  }

  /** 셸이 열림. shared: 옆 터미널의 연결을 같이 씀 (로그인·비밀번호 만료는 이미 지나갔다) */
  async afterOpen(r, used, cwd, shared) {
    if (this.gone) return api.call('term:close', r.id); // 여는 사이 닫음
    this.termId = r.id;
    this.loginUser = used.username;
    api.termResize(r.id, this.term.cols, this.term.rows); // 접속하는 사이 패널이 붙어 크기가 바뀌었을 수 있음
    if (this.everOpen) this.writeSeparator(cwd);
    this.everOpen = true;
    this.lostAt = null;
    this.retry.reset();
    this.tail = '';
    if (this.encoding !== r.encoding) await api.call('term:setEncoding', r.id, this.encoding);
    this.setStatus('open', this.openLabel());
    if (shared) this.ready = true; else this.armReady(used);
    registerTerm(r.id, this);
    if (this.isCur) this.term.focus(); // 여는 사이 다른 터미널로 갔으면 커서를 뺏지 않는다
    if (this.opts.onOpen) this.opts.onOpen(this);
  }

  retryText(wait) {
    if (wait > 0) return `${wait}초 후 자동으로 다시 연결합니다. (Enter: 지금 연결 · Esc: 취소)`;
    if (wait < 0) return '이 탭을 열면 자동으로 다시 연결합니다. (Enter: 지금 연결 · Esc: 취소)';
    return 'Enter 를 누르면 다시 연결합니다.';
  }

  async reconnect(auto) {
    this.retry.stop();
    if (this.termId) {
      TermRegistry.delete(this.termId);
      await api.call('term:close', this.termId).catch(() => {});
      this.termId = null;
    }
    this.term.write('\r\n');
    this.connect(auto === true);
  }

  onData(s) {
    this.term.write(s); this.trackPrompt(s); this.seePrompt(s);
    if (!this.isLocal && !this.news && this.ready && this.group && !this.pane.classList.contains('show')) { this.news = true; this.group.draw(); }
    App.markNews(this.root.embedded ? this.link && this.link.host : this.root);
    if (this.quietOn) this.waitQuiet();
    AutoRefresh.output(this, s);
  }

  /* ---------- 출력이 멈추면 알리기 (오래 걸리는 빌드·압축 등) ---------- */
  QUIET = 10;
  quietItem() {
    return { label: `${this.quietOn ? '☑' : '☐'} 출력이 ${this.QUIET}초 멈추면 알리기`, disabled: this.state !== 'open', action: () => {
      this.quietOn = !this.quietOn;
      clearTimeout(this.quietTimer);
      toast(this.quietOn ? `이제부터 나온 출력이 ${this.QUIET}초 멈추면 한 번 알립니다.` : '알리지 않습니다.', 'info', 2500);
    } };
  }
  waitQuiet() {
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => this.tellQuiet('출력이 멈췄습니다'), this.QUIET * 1000);
  }
  tellQuiet(what) {
    clearTimeout(this.quietTimer);
    if (!this.quietOn) return;
    this.quietOn = false;
    const last = this.lastLine();
    toast(`🔔 ${this.title}: ${what}${last ? '\n' + last : ''}`, 'info', 8000);
    api.call('app:notify', `${this.title}: ${what}`, last);
  }
  /** 화면에 마지막으로 나온 글 (프롬프트는 빼고) */
  lastLine() {
    const lines = this.outputText(30).split('\n').filter((x) => x.trim());
    return (lines.length > 1 && /[$#%>❯]\s*$/.test(lines[lines.length - 1]) ? lines[lines.length - 2] : lines[lines.length - 1] || '').trim().slice(0, 200);
  }

  /* ---------- 출력 저장 ---------- */
  /** 지나간 출력까지 글자로. 길어서 접힌 줄은 한 줄로 잇는다. last: 마지막 몇 줄만 */
  outputText(last) {
    const b = this.term.buffer.normal, out = [];
    for (let i = last ? Math.max(0, b.length - last) : 0; i < b.length; i++) {
      const l = b.getLine(i), next = b.getLine(i + 1), s = l.translateToString(!(next && next.isWrapped));
      if (l.isWrapped && out.length) out[out.length - 1] += s; else out.push(s);
    }
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out.join('\n');
  }
  saveItem() { return { label: '💾 출력을 파일로 저장…', action: () => saveOutput(this.isLocal ? '내 PC 터미널' : this.title, this.outputText()) }; }

  /** reason: 'exit'(사용자가 exit/logout) | 'lost'(연결 끊김) */
  onExit(msg, reason) {
    if (this.termId) TermRegistry.delete(this.termId);
    this.termId = null;
    this.lostAt = new Date();
    const byUser = reason === 'exit', g = this.group;
    if (byUser && this.ready && g && g.terms.length > 1) { this.tellQuiet('셸이 끝났습니다'); return g.remove(this); } // 여럿이면 exit 한 터미널의 탭만 닫는다
    this.tellQuiet(byUser ? '셸이 끝났습니다' : '연결이 끊겼습니다');
    this.setStatus('closed', byUser ? '셸 종료' : '연결 끊김');
    // 프롬프트도 못 보고 바로 끝난 셸: 터미널을 막아 둔 계정(SFTP 전용)
    clearTimeout(this.readyTimer); clearTimeout(this.promptTimer); this.tail = '';
    if (!this.ready && this.link) this.link.onTermFail(this.loginPw, byUser && !this.pwHold, msg);
    const wait = byUser ? 0 : this.retry.start();
    this.term.write(`\r\n\x1b[33m[${msg}]\x1b[0m \x1b[90m${this.retryText(wait)}\x1b[0m\r\n`);
  }

  async setEncoding(v) {
    this.encoding = v;
    this.encSel.setDetected(null);
    if (this.termId) await api.call('term:setEncoding', this.termId, v);
    toast(v === 'auto' ? '터미널 인코딩: 자동 감지 (한글이 깨지면 알아서 바꿉니다)' : `터미널 인코딩: ${encLabel(v)}로 고정 (이후 출력부터 적용)`, 'info', 2200);
    this.term.focus();
  }

  /** 자동 감지가 인코딩을 바꿨을 때 */
  onAutoEncoding(e) {
    this.encSel.setDetected(e);
    toast(`한글이 깨져 보여 터미널 인코딩을 ${encLabel(e)}(으)로 자동 전환했습니다.\n다르면 위쪽 인코딩 칸에서 직접 고르세요.`, 'info', 6000);
  }

  async onClose(noConfirm) {
    const live = tabState(this) === 'open', n = this.deck ? this.deck.terms.length : 1;
    const files = this.dock && this.dock.files, busy = files ? Transfers.stopNote([files]) : ''; // 전송 중이면 확인을 꺼 두었어도 묻는다
    if (!noConfirm && ((live && Settings.get('confirmCloseTerm')) || busy)) {
      const note = files ? await Edits.note([files], true) : '';
      const ok = await confirmBox('탭 닫기', `${App.tabLabel(this)} 연결을 종료할까요?${n > 1 ? ` 터미널 ${n}개가 모두 닫힙니다.` : ''}${files ? ' 파일과 터미널이 함께 닫힙니다.' : ''}${busy ? '\n\n' + busy : ''}${note ? '\n\n' + note : ''}`, busy ? { ok: '멈추고 닫기', cancel: '계속 전송', danger: true } : { ok: '닫기' });
      if (!ok) { if (files) files.editsTold = false; return false; }
    }
    this.gone = true;
    if (this.deck) await this.deck.closeExtras();
    this.retry.stop();
    this.quietOn = false;
    clearTimeout(this.readyTimer); clearTimeout(this.promptTimer); clearTimeout(this.quietTimer);
    this.ro.disconnect();
    if (this.dock) await this.dock.dispose();
    if (this.termId) { TermRegistry.delete(this.termId); await api.call('term:close', this.termId).catch(() => {}); }
    this.term.dispose();
    return true;
  }

  setBroadcast(on, n) {
    this.el.classList.toggle('broadcasting', !!on);
    this.bcBtn.classList.toggle('hidden', !on);
    this.bcBtn.textContent = on ? `📡 동시 입력 ${n}개` : '';
  }

  /** 일괄 명령/스니펫 등에서 입력 전송 */
  sendText(s) { if (this.termId && this.state === 'open') { AutoRefresh.typed(this, s); api.termWrite(this.termId, s); } }
}

api.on('term:data', (id, s) => { const t = TermRegistry.get(id); if (t) t.onData(s); else pendTerm(id, ['data', s]); });
api.on('script:status', (id, st) => { const t = TermRegistry.get(id); if (t) t.onScriptStatus(st); });
api.on('term:autoEncoding', (id, e) => { const t = TermRegistry.get(id); if (t) t.onAutoEncoding(e); else pendTerm(id, ['enc', e]); });
// 비밀번호: 로그인하자마자 만료 → 변경 창, N일 후 만료 → 툴바 표시, 직접 passwd 성공 → 새 비밀번호 저장 제안
api.on('term:pwExpired', (id, info) => { const t = TermRegistry.get(id); if (t) t.onPwExpired(info); else pendTerm(id, ['pwx', info]); });
api.on('term:pwWarn', (id, days) => {
  const t = TermRegistry.get(id);
  if (t) t.setPwWarn(days); else pendTerm(id, ['pww', days]);
});
api.on('term:pwChanged', (id) => { const t = TermRegistry.get(id); if (t) PwChange.clearWarn([t.profile.id]); if (t && !PwChange.busy) PwChange.afterManual(t).finally(() => t.releaseHold()); });
api.on('term:exit', (id, msg, reason) => { const t = TermRegistry.get(id); if (t) t.onExit(msg, reason); else pendTerm(id, ['exit', msg, reason]); });
