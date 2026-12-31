'use strict';
/**
 * 터미널 ↔ 파일 결합 패널 (한 탭 안에 위/아래로 붙는 패널).
 * 터미널 탭에 파일을 붙이든, 파일 탭에 터미널을 붙이든 같은 규칙으로 동작한다.
 *  - 툴바에는 자주 쓰는 것만 두고 나머지(새 탭 · 위아래 바꾸기 · 연결 끊기 …)는 [⋯ 더보기] 에 모은다
 *  - 📂 터미널을 이 폴더로 는 항상 "터미널" 툴바에. 🔗 따라가기 는 (화면 이름: 폴더 자동으로 맞추기) 켰을 때만 보이고, 켜는 것은 터미널 ⋯ 메뉴에서
 *  - IDE 처럼 "터미널" 기준 규칙 하나: 터미널 위치(위/아래)와 터미널 높이를 두 경우가 같이 쓴다.
 *    터미널 탭에서 파일을 붙이든 파일 탭에서 터미널을 붙이든 터미널은 같은 자리·같은 높이에 온다.
 *    경계선을 끌면 언제나 터미널 높이가 바뀌고, 나머지는 파일이 채운다.
 *  - 파일·터미널은 [🗂 파일][⌨ 터미널] 버튼으로 각각 켜고 끈다 (둘 중 하나는 항상 보임).
 *    버튼은 맨 위에 보이는 툴바의 맨 앞에 두어, 무엇을 켜고 끄든 늘 탭 왼쪽 위 같은 자리에 있다.
 *    맨 아래 전송 줄의 오른쪽에도 같은 버튼이 있다(Dock.drawBar): 아래에서 닫고 그 자리에서 다시 켠다.
 *    탭 본체를 끄면 본체(툴바 포함)만 숨기고 붙은 패널이 탭 전체를 쓴다. 숨겨도 연결은 유지된다.
 *  - 터미널이 연결되는 중에 파일을 붙이면 터미널이 준비된 뒤 같은 비밀번호로 이어서 연결한다
 *  - 열 때 먼저 열린 쪽 폴더에 맞춘다: 터미널에서 파일을 열면 터미널 폴더에서 시작,
 *    파일에서 터미널을 열면 원격 패널 폴더로 cd
 */
const DockPrefs = {
  migrated: false,
  migrate() {
    if (this.migrated) return;
    this.migrated = true;
    const ls = localStorage;
    // 예전 "파일 탭의 터미널 위치·높이"가 곧 터미널 기준 값
    if (ls.getItem('dockTermPos') == null && ls.getItem('filesTermPos') === 'top') ls.setItem('dockTermPos', 'top');
    if (ls.getItem('dockTermH') == null) { const h = ls.getItem('dockH_term') || ls.getItem('filesTermH'); if (h) ls.setItem('dockTermH', h); }
    if (ls.getItem('dockFollow') == null) ls.setItem('dockFollow', ls.getItem('filesTermFollow') === '1' ? 'f2t' : 'off');
  },
  /** 터미널 자리: 'top' | 'bottom' (기본: IDE 처럼 아래) */
  get termPos() { this.migrate(); return localStorage.getItem('dockTermPos') === 'top' ? 'top' : 'bottom'; },
  set termPos(v) { localStorage.setItem('dockTermPos', v === 'top' ? 'top' : 'bottom'); },
  /** 터미널 높이 (툴바 포함) */
  get termH() { this.migrate(); return parseInt(localStorage.getItem('dockTermH'), 10) || 260; },
  set termH(h) { localStorage.setItem('dockTermH', String(Math.round(h))); },
  /** off | f2t(파일→터미널) | t2f(터미널→파일) | both */
  get follow() { this.migrate(); const v = localStorage.getItem('dockFollow'); return ['f2t', 't2f', 'both'].includes(v) ? v : 'off'; },
  set follow(v) { localStorage.setItem('dockFollow', v); },
};

const FOLLOW_TIP = '늘 같은 폴더로 맞추려면 ⋯ 터미널 더보기 → 폴더 자동으로 맞추기';
const FOLLOW_LABEL = { off: '끔', f2t: '파일→터미널', t2f: '터미널→파일', both: '양쪽' };

class Dock {
  /** host: 패널을 품는 탭 (TerminalTab | FilesTab), kind: 붙일 패널 'files' | 'term' */
  constructor(host, kind) {
    this.host = host;
    this.kind = kind;
    this.panel = null;
    this.hostHidden = false; // 탭 본체를 숨기고 붙은 패널만 보는 중
    this.split = el('div.splitter-h.dock-split.hidden', { title: '끌어서 터미널 높이 조절 · 더블클릭: 터미널 작게 ↔ 원래 크기' });
    this.wrap = el('div.dock-wrap.hidden' + (kind === 'files' ? '.grow' : ''));
    makeSplitter(this.split, {
      cursor: 'row-resize',
      onMove: (_dx, _dy, ev) => {
        // 경계선에서 터미널 쪽 끝까지 = 터미널 높이
        const r = this.host.el.getBoundingClientRect();
        const h = DockPrefs.termPos === 'top' ? ev.clientY - r.top : r.bottom - ev.clientY;
        this.setTermH(h);
      },
    });
    this.split.addEventListener('dblclick', () => this.snap());
    // 터미널 툴바에 들어가는 연결 버튼 (어느 쪽이 위든 터미널 쪽)
    this.cdBtn = el('button.btn.small', {
      onclick: () => this.termCd(this.filesDir()),
      onmouseenter: (e) => { e.currentTarget.title = this.cdTitle(); },
      title: this.cdTitle(),
    }, '📂 터미널도 이 폴더로 이동');
    this.followBtn = el('button.btn.small', { onclick: (e) => this.followMenu(e) });
    this.drawFollow();
    // [🗂 파일][⌨ 터미널] 켜기/끄기
    const vb = (k, label) => el('button.btn.view-btn', { type: 'button', dataset: { view: k }, onclick: () => this.flip(k) }, label);
    this.viewBtns = { files: vb('files', '🗂 파일'), term: vb('term', '⌨ 터미널') };
    this.viewBox = el('span.view-toggles', this.viewBtns.files, this.viewBtns.term);
    Dock.all.add(this);
  }

  /** 파일 쪽에 지금 열린 폴더 (터미널을 옮길 곳). 내 PC 는 LocalDock 이 바꿔 쓴다 */
  filesDir() { return this.files && this.files.remote.cwd; }
  /** 터미널 쪽 (여러 개면 그 묶음의 주인). term 은 그 가운데 지금 보는 것 */
  get termRoot() { return this.termHost ? this.host : this.panel; }
  makeTerm(opts) { return new TerminalTab(this.host.profile, opts); }

  cdTitle() {
    const d = this.filesDir();
    return `서버 파일 패널에 열린 폴더로 터미널을 한 번 옮깁니다${d ? `\ncd ${d}` : ' (cd)'}\n${FOLLOW_TIP}`;
  }

  get shown() { return !this.wrap.classList.contains('hidden'); }
  get both() { return this.shown && !this.hostHidden; }

  /** kind('files' | 'term') 쪽이 지금 보이는지 */
  visible(kind) { return kind === this.kind ? this.shown : !this.hostHidden; }

  /** 버튼 클릭: 켜져 있으면 끄고 꺼져 있으면 켠다 */
  flip(kind) {
    const on = !this.visible(kind);
    if (!on && !this.both) return toast('파일과 터미널 중 하나는 켜져 있어야 합니다. 다른 쪽을 먼저 켜세요.', 'info', 2500);
    this.setVisible(kind, on);
  }

  /** 버튼을 맨 위에 보이는 툴바로 옮긴다 */
  placeView() {
    const onPanel = !!this.panel && this.shown && (this.hostHidden || this.panelPos === 'top');
    const bar = (onPanel ? this.panel : this.host).el.firstChild;
    if (this.viewBox.parentNode === bar) return;
    if (this.viewBox.parentNode) this.viewBox.parentNode.classList.remove('has-view');
    bar.prepend(this.viewBox);
    bar.classList.add('has-view');
  }

  /** 버튼에 켜짐·연결 상태 표시 */
  syncView() {
    // 셸을 못 쓰는 계정(SFTP 전용): 파일이 열리면 쓸 수 없는 터미널은 치워 둔다
    if (this.noShell && this.files && this.files.state === 'open') {
      this.noShell = false;
      this.setVisible('term', false);
      toast('이 계정은 터미널을 쓸 수 없어 파일만 열었습니다.', 'info', 5000);
    }
    if (this.host.el) this.host.el.classList.toggle('both-closed', this.bothClosed && this.both);
    if (this.panel) Profiles.syncConn();
    for (const [kind, name] of [['files', '파일'], ['term', '터미널']]) {
      const b = this.viewBtns[kind], side = this[kind], on = this.visible(kind);
      const live = !!side && tabState(kind === 'term' ? this.termRoot : side) === 'open';
      const key = kind === this.kind || this.hostHidden ? Keys.label('app.togglePanel') : '';
      b.classList.toggle('on', on);
      b.classList.toggle('connected', live);
      b.setAttribute('aria-pressed', String(on));
      b.title = (on ? `${name} 숨기기 — 연결은 유지됩니다` : `${name} 보이기${live ? ' — 연결되어 있음' : ''}`) + (key ? ` (${key})` : '');
    }
    if (App.active && App.active.dock === this) Dock.drawBar();
  }

  /** 맨 아래 줄의 [🗂 파일][⌨ 터미널]: 지금 보는 탭 것을 켜고 끈다. 파일·터미널이 없는 탭이면 숨긴다 */
  static drawBar() {
    const box = $('#barView'), d = App.active && App.active.dock;
    box.classList.toggle('hidden', !d);
    if (!d) return;
    if (!box.firstChild) {
      for (const [k, icon, name] of [['files', '🗂', '파일'], ['term', '⌨', '터미널']]) {
        box.append(el('button.btn.small.view-btn', { type: 'button', dataset: { view: k }, onclick: () => App.active && App.active.dock && App.active.dock.flip(k) }, icon, el('span.wide', ' ' + name)));
      }
    }
    for (const b of box.children) {
      const top = d.viewBtns[b.dataset.view];
      for (const c of ['on', 'connected']) b.classList.toggle(c, top.classList.contains(c));
      b.title = top.title;
      b.setAttribute('aria-label', top.textContent);
      b.setAttribute('aria-pressed', top.getAttribute('aria-pressed'));
    }
  }

  get bothClosed() { return !!this.panel && tabState(this.host) === 'closed' && tabState(this.panel) === 'closed'; }

  /**
   * 다시 연결. 끊긴 쪽만, 둘 다 끊겼으면 한 번에 둘 다 (터미널 먼저, 파일은 이어서).
   * 둘 다 살아 있으면 from(누른 쪽), 단축키면 지금 보이는 쪽을 새로 연결
   */
  reconnect(from) {
    const { term, files } = this;
    if (this.bothClosed) {
      files.waitForTerm();
      return term.reconnect();
    }
    const dead = [this.host, this.panel].map(curTerm).find((x) => x && x.state === 'closed');
    return (from || dead || curTerm(this.hostHidden ? this.panel : this.host)).reconnect();
  }

  /** [⋯ 더보기] 에 넣을 항목. kind: 메뉴를 연 쪽. last: 메뉴 맨 아래에 둘 것 */
  menuItems(kind) {
    const what = kind === 'term' ? '터미널' : '파일';
    const mine = kind === this.kind;
    return [
      this.both && { label: DockPrefs.termPos === 'top' ? '⇅ 터미널을 아래로' : '⇅ 터미널을 위로', action: () => this.setTermPos(DockPrefs.termPos === 'top' ? 'bottom' : 'top') },
      mine && { label: `↗ ${what} 새 탭으로 열기`, action: () => this.popOut() },
      mine && '-',
      mine && { label: `⏏ ${what} 연결 끊기`, last: true, action: () => this.close() },
    ].filter(Boolean);
  }

  /** 닫은 탭 다시 열기용: 지금 모양 */
  view() {
    const t = this.termRoot;
    return { terms: t && t.deck ? t.deck.dirs() : undefined, [this.kind]: this.shown, hostHidden: this.hostHidden, filesDir: this.files ? this.files.lastRemote || this.files.initialRemote : undefined };
  }

  /** kind 쪽을 켜거나 끈다. 마지막 남은 하나를 끄면 다른 쪽이 대신 보인다 */
  setVisible(kind, on) { if (kind === this.kind) this.toggle(on); else this.setHost(on); }

  /** 탭 본체 보이기/숨기기 */
  setHost(show) {
    if (show === !this.hostHidden) return;
    if (!show && !this.shown) this.toggle(true);
    this.hostHidden = !show;
    if (!show && App.broadcast.has(this.host)) App.toggleBroadcast(this.host); // 안 보이는 터미널에 입력되지 않게
    this.applyPos();
    this.applyHeight();
    this.syncLinkTools();
    this.fit();
    const front = show ? this.host : this.panel;
    if (front && front.focusMain) front.focusMain();
    this.syncView();
  }

  /** 터미널 높이를 바꿔 모든 결합 패널에 반영 */
  setTermH(h) {
    const total = this.host.el.getBoundingClientRect().height;
    DockPrefs.termH = Math.max(Dock.MIN, Math.min(Math.max(Dock.MIN, total - Dock.MIN), h));
    for (const d of Dock.all) d.applyHeight();
  }

  /**
   * 터미널이 붙은 패널이면 그 패널(wrap) 높이를, 터미널이 탭 본체면 터미널 화면(box) 높이를 정한다.
   * flex-shrink 를 남겨 창이 작아지면 함께 줄어든다.
   */
  applyHeight() {
    const h = DockPrefs.termH;
    if (this.kind === 'term') {
      this.wrap.style.flex = `0 1 ${h}px`;
    } else if (this.host.deck) {
      const tb = this.host.el.firstChild.offsetHeight || 32;
      this.host.deck.panes.style.flex = this.shown ? `0 1 ${Math.max(40, h - tb)}px` : '';
    }
    if (this.shown) this.fit();
  }

  /** 지금 보이는 터미널 높이 (툴바 포함) */
  termHeightNow() {
    if (this.kind === 'term') return this.wrap.getBoundingClientRect().height;
    return this.host.el.firstChild.offsetHeight + this.host.deck.panes.getBoundingClientRect().height;
  }

  /** 경계선 더블클릭: 터미널을 작게(몇 줄만) ↔ 직전 크기 */
  snap() {
    const small = 150; // 터미널 툴바 + 6~7줄
    const cur = this.termHeightNow();
    if (Math.abs(cur - small) < 12 && this.prevH) { this.setTermH(this.prevH); this.prevH = null; }
    else { this.prevH = cur; this.setTermH(small); }
  }
  get paneName() { return '서버 패널'; }
  get termHost() { return this.host.kind === 'term'; }
  get term() { return curTerm(this.termRoot); }
  get files() { return this.termHost ? this.panel : this.host; }

  /** host.el 을 만든 뒤 호출 */
  attach() {
    this.applyPos();
    // 탭 툴바를 끌어 위/아래에 놓으면 그 툴바 쪽(탭 본체)이 그 자리로
    makeDockDrag(this.host.el.firstChild, this.host.el, (z) => this.dropRegion(z, true), () => this.both);
    this.syncLinkTools();
  }

  /** 붙은 패널의 자리: 터미널이면 터미널 자리, 파일이면 그 반대 */
  get panelPos() {
    const t = DockPrefs.termPos;
    return this.kind === 'term' ? t : (t === 'top' ? 'bottom' : 'top');
  }

  applyPos() {
    const h = this.host.el;
    if (!h) return;
    h.classList.toggle('dock-top', this.panelPos === 'top');
    h.classList.toggle('has-dock', this.both);
    h.classList.toggle('host-hidden', this.hostHidden);
    this.placeView();
    this.syncView();
  }

  /** 툴바를 끌어 놓음. isHost: 탭 본체 툴바인지 (아니면 붙은 패널 툴바) */
  dropRegion(z, isHost) {
    const isTerm = isHost ? this.termHost : this.kind === 'term';
    this.setTermPos(isTerm ? z : (z === 'top' ? 'bottom' : 'top'));
  }

  /** 터미널 자리는 모든 결합 패널이 같이 쓴다 */
  setTermPos(pos) {
    if (pos !== 'top' && pos !== 'bottom') return;
    DockPrefs.termPos = pos;
    for (const d of Dock.all) { d.applyPos(); d.fit(); }
  }

  fit() {
    const t = this.termRoot;
    if (t && t.doFit) setTimeout(() => (t.deck || t).doFit(), 0);
  }

  toggle(force) {
    const show = force == null ? !this.shown : !!force;
    if (!show) this.hostHidden = false; // 빈 탭이 되지 않게 본체를 다시 보임
    this.wrap.classList.toggle('hidden', !show);
    this.split.classList.toggle('hidden', !show);
    this.applyPos();
    if (show) {
      if (!this.panel) { this.create(); this.applyPos(); }
      this.panel.onShow();
    } else if (this.host.focusMain) this.host.focusMain();
    this.applyHeight();
    this.syncLinkTools();
    this.fit();
    this.syncView();
  }

  /** 단축키: 본체를 숨긴 상태면 본체를 다시 보이고, 아니면 붙은 패널을 켜고 끈다 */
  toggleKey() { if (this.hostHidden) this.setHost(true); else this.toggle(); }

  create() {
    const h = this.host;
    const onState = () => this.syncView();
    if (this.kind === 'files') {
      // 터미널이 있는 폴더에서 시작 (~ 는 파일 쪽이 홈을 알게 된 뒤 풀린다)
      this.panel = new FilesTab(h.profile, {
        embedded: true, link: this, onState,
        remoteDir: this.startDir || (this.term && this.term.cwd) || undefined,
        waitTerm: this.term.state === 'connecting' || (this.term.state === 'open' && !this.term.ready),
      });
    } else {
      this.panel = this.makeTerm({
        embedded: true, link: this, onState,
        onOpen: (t) => {
          if (t._dockOpened) return; // 처음 연결될 때만 (다시 연결되면 끊기기 전 폴더로 돌아간다)
          t._dockOpened = true;
          const d = this.pendingCd || this.filesDir();
          this.pendingCd = null;
          if (d) setTimeout(() => this.termCd(d, true), 250);
          else this.cdOnFirstRemote = true; // 원격 패널이 아직 연결 중이면 첫 폴더가 열릴 때 이동
        },
      });
    }
    this.panel.link = this;
    this.wrap.append(this.panel.el);
    makeDockDrag(this.panel.el.firstChild, h.el, (z) => this.dropRegion(z, false), () => this.both);
  }

  /** 터미널을 쓸 수 있게 됨 → 기다리던 파일 연결 (로그인에 쓴 비밀번호 그대로) */
  onTermReady(override) {
    if (this.files) this.files.startAfterTerm(override);
  }

  /** 터미널이 준비되기 전에 실패. noShell: 로그인은 됐지만 셸이 없는 계정 → 파일만 연결. msg: 이유 (없으면 사용자가 취소) */
  onTermFail(override, noShell, msg, wait) {
    const f = this.files;
    if (!f || !f.waitTerm) return;
    if (noShell) { this.noShell = true; f.startAfterTerm(override); } else f.termFailed(msg, wait);
  }

  /** 📂·🔗 버튼을 터미널 툴바에 둔다. 둘 다 보일 때만 보인다 */
  syncLinkTools() {
    const t = this.term;
    if (!t || !t.linkBox) return;
    if (this.cdBtn.parentNode !== t.linkBox) t.linkBox.append(this.cdBtn, this.followBtn);
    t.linkBox.classList.toggle('hidden', !this.both);
  }

  popOut() {
    if (this.kind === 'files') {
      App.openFiles(this.host.profile, { remoteDir: this.panel && this.panel.remote.cwd });
    } else {
      const f = this.files;
      f.openTerminalHere(this.absDir(this.term && this.term.cwd) || f.remote.cwd);
    }
  }

  async close() {
    if (!this.panel || (this.panel instanceof FilesTab && !(await Transfers.okToStop([this.panel], '파일 연결 끊기'))) || !this.panel) return;
    const p = this.panel;
    this.panel = null;
    this.pendingCd = null;
    this.cdOnFirstRemote = false;
    this.toggle(false);
    await p.onClose(true);
    p.el.remove();
    this.syncView();
  }

  /** 탭을 닫을 때 */
  async dispose() {
    Dock.all.delete(this);
    if (!this.panel) return;
    const p = this.panel;
    this.panel = null;
    await p.onClose(true).catch(() => {});
  }

  /** 탭이 다시 보일 때 */
  onHostShow() {
    this.applyPos();
    if (this.shown) this.applyHeight();
    if (this.panel && this.shown) {
      curTerm(this.panel).retry.onShow();
      this.fit();
      if (this.hostHidden && this.panel.focusMain) this.panel.focusMain();
    }
  }

  /* ---------- 폴더 맞추기 ---------- */
  /** 터미널 프롬프트의 폴더(~ 포함)를 원격 절대 경로로 */
  absDir(d) {
    if (!d) return null;
    if (d[0] === '/') return d;
    const home = this.files && this.files.remoteHome;
    if (!home) return null;
    if (d === '~') return home;
    if (d.startsWith('~/')) return (home === '/' ? '' : home.replace(/\/+$/, '')) + '/' + d.slice(2);
    return null;
  }

  /** 터미널을 dir 로 cd. quiet: 따라가기 등 자동 이동 (패널을 열지 않고, 터미널로 포커스를 옮기지 않음) */
  termCd(dir, quiet) {
    if (!dir) return;
    if (!this.visible('term')) { if (quiet) return; this.setVisible('term', true); }
    const t = this.term;
    if (!t) return;
    if (t.state !== 'open') {
      if (this.termHost) { if (!quiet) toast('터미널이 연결되어 있지 않습니다.', 'error'); }
      else this.pendingCd = dir;
      return;
    }
    t.sendText(`cd ${shellQuote(dir)}\r`);
    if (!quiet) t.term.focus();
  }

  /** 단축키: 새 터미널. 꺼져 있었으면 켜는 것이 곧 새 터미널 */
  newTerm() {
    const had = !!this.termRoot;
    if (!this.visible('term')) this.setVisible('term', true);
    if (had && this.termRoot.deck) this.termRoot.deck.add();
  }

  /** 파일 패널(원격)의 폴더가 바뀜 */
  onFilesCwd(dir) {
    const t = this.term;
    if (!t || t.state !== 'open') return;
    if (this.cdOnFirstRemote) { this.cdOnFirstRemote = false; this.termCd(dir, true); return; }
    if (this.fromTerm === dir) { this.fromTerm = null; return; } // 터미널을 따라 옮긴 것 → 다시 cd 하지 않음
    const f = DockPrefs.follow;
    if (f === 'f2t' || f === 'both') this.termCd(dir, true);
  }

  /** 터미널 프롬프트의 폴더가 바뀜 */
  onTermCwd(cwd) {
    const f = DockPrefs.follow;
    if (f !== 't2f' && f !== 'both') return;
    const files = this.files;
    if (!files || !files.fsId || !this.visible('files')) return;
    const abs = this.absDir(cwd);
    if (!abs || abs === files.remote.cwd) return;
    this.fromTerm = abs;
    files.remote.go(abs, { quiet: true }).then((ok) => { if (!ok && this.fromTerm === abs) this.fromTerm = null; });
  }

  followMenu(e) {
    const r = (e.currentTarget || e.target).getBoundingClientRect();
    const cur = DockPrefs.follow;
    const opt = (v, label) => ({
      label: (cur === v ? '● ' : '○ ') + label,
      action: () => {
        DockPrefs.follow = v;
        for (const d of Dock.all) d.drawFollow();
        // 켜는 순간 한 번 맞춘다
        if (v === 'f2t' || v === 'both') this.termCd(this.filesDir(), true);
        else if (v === 't2f' && this.term) this.onTermCwd(this.term.cwd);
      },
    });
    showMenu(r.left, r.bottom + 2, [
      { label: '🔗 폴더 자동으로 맞추기 — 한쪽에서 옮기면 다른 쪽도', header: true },
      opt('off', '끔'),
      opt('f2t', `파일 → 터미널   (${this.paneName}에서 폴더를 옮기면 터미널이 cd)`),
      opt('t2f', `터미널 → 파일   (터미널에서 cd 하면 ${this.paneName}이 따라옴)`),
      opt('both', '양쪽 모두'),
    ]);
  }

  drawFollow() {
    const f = DockPrefs.follow;
    this.followBtn.textContent = '🔗 자동 맞춤: ' + FOLLOW_LABEL[f];
    this.followBtn.classList.toggle('on', f !== 'off');
    this.followBtn.classList.toggle('hidden', f === 'off');
    this.followBtn.title = '한쪽에서 폴더를 옮기면 다른 쪽도 따라갑니다 (눌러서 방향 선택).\n' +
      '파일→터미널: 터미널에 cd 를 입력하므로 vi 같은 프로그램이 실행 중이면 그 안에 입력되니 주의.\n' +
      '터미널→파일: 프롬프트(user@host:/path$)나 창 제목에서 폴더를 읽습니다.';
  }
}
Dock.all = new Set();
Dock.MIN = 80; // 패널 최소 높이 (툴바 + 두세 줄)

/** 셸에 넘길 경로 (작은따옴표로 감쌈) */
function shellQuote(dir) { return "'" + String(dir).replace(/'/g, "'\\''") + "'"; }
