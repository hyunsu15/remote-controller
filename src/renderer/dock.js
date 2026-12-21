'use strict';
/**
 * 터미널 ↔ 파일 결합 패널 (한 탭 안에 위/아래로 붙는 패널).
 * 터미널 탭에 파일을 붙이든, 파일 탭에 터미널을 붙이든 같은 규칙으로 동작한다.
 *  - 붙은 패널 툴바: ⠿ 이름 · 상태 · ⟳ … [그 패널의 버튼] │ ↗ 새 탭 · ⇅ · ▾ · ✕
 *  - 📂 현재 폴더로 · 🔗 따라가기 는 어느 쪽이 위든 항상 "터미널" 툴바에 있다
 *  - IDE 처럼 "터미널" 기준 규칙 하나: 터미널 위치(위/아래)와 터미널 높이를 두 경우가 같이 쓴다.
 *    터미널 탭에서 파일을 붙이든 파일 탭에서 터미널을 붙이든 터미널은 같은 자리·같은 높이에 온다.
 *    경계선을 끌면 언제나 터미널 높이가 바뀌고, 나머지는 파일이 채운다.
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

const FOLLOW_LABEL = { off: '끔', f2t: '파일→터미널', t2f: '터미널→파일', both: '양쪽' };

class Dock {
  /** host: 패널을 품는 탭 (TerminalTab | FilesTab), kind: 붙일 패널 'files' | 'term' */
  constructor(host, kind) {
    this.host = host;
    this.kind = kind;
    this.panel = null;
    this.btn = null; // 탭 툴바의 켜기/끄기 버튼 (🗂 파일 / ⌨ 터미널)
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
    this.cdBtn = el('button.btn.small', { title: '터미널을 파일 패널(원격)의 현재 폴더로 cd', onclick: () => this.termCd(this.files && this.files.remote.cwd) }, '📂 현재 폴더로');
    this.followBtn = el('button.btn.small', { onclick: (e) => this.followMenu(e) });
    this.drawFollow();
    Dock.all.add(this);
  }

  get shown() { return !this.wrap.classList.contains('hidden'); }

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
    } else if (this.host.box) {
      const tb = this.host.el.firstChild.offsetHeight || 32;
      this.host.box.style.flex = this.shown ? `0 1 ${Math.max(40, h - tb)}px` : '';
    }
    if (this.shown) this.fit();
  }

  /** 지금 보이는 터미널 높이 (툴바 포함) */
  termHeightNow() {
    if (this.kind === 'term') return this.wrap.getBoundingClientRect().height;
    return this.host.el.firstChild.offsetHeight + this.host.box.getBoundingClientRect().height;
  }

  /** 경계선 더블클릭: 터미널을 작게(몇 줄만) ↔ 직전 크기 */
  snap() {
    const small = 150; // 터미널 툴바 + 6~7줄
    const cur = this.termHeightNow();
    if (Math.abs(cur - small) < 12 && this.prevH) { this.setTermH(this.prevH); this.prevH = null; }
    else { this.prevH = cur; this.setTermH(small); }
  }
  get termHost() { return this.host.kind === 'term'; }
  get term() { return this.termHost ? this.host : this.panel; }
  get files() { return this.termHost ? this.panel : this.host; }

  /** host.el 을 만든 뒤 호출 */
  attach() {
    this.applyPos();
    // 탭 툴바를 끌어 위/아래에 놓으면 그 툴바 쪽(탭 본체)이 그 자리로
    makeDockDrag(this.host.el.firstChild, this.host.el, (z) => this.dropRegion(z, true), () => this.shown);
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
    h.classList.toggle('has-dock', this.shown);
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
    const t = this.term;
    if (t && t.doFit) setTimeout(() => t.doFit(), 0);
  }

  toggle(force) {
    const show = force == null ? !this.shown : !!force;
    this.wrap.classList.toggle('hidden', !show);
    this.split.classList.toggle('hidden', !show);
    if (this.btn) this.btn.classList.toggle('on', show);
    this.applyPos();
    if (show) {
      if (!this.panel) this.create();
      this.panel.onShow();
    } else if (this.host.focusMain) this.host.focusMain();
    this.applyHeight();
    this.syncLinkTools();
    this.fit();
  }

  create() {
    const h = this.host;
    const what = this.kind === 'term' ? '터미널' : '파일 관리자';
    const tail = [
      el('button.btn.small', { title: `같은 서버 ${what}를 새 탭으로 열기`, onclick: () => this.popOut() }, '↗ 새 탭'),
      el('button.btn.small', { title: '터미널을 위/아래로 (툴바를 끌어서도 바꿀 수 있습니다, 모든 탭에 같이 적용)', onclick: () => this.setTermPos(DockPrefs.termPos === 'top' ? 'bottom' : 'top') }, '⇅'),
      el('button.btn.small', { title: `숨기기 (연결 유지, ${Keys.label('app.togglePanel')})`, onclick: () => this.toggle(false) }, '▾'),
      el('button.btn.small', { title: `${this.kind === 'term' ? '터미널' : '파일'} 연결 종료`, onclick: () => this.close() }, '✕'),
    ];
    const onState = (st) => { if (this.btn) this.btn.classList.toggle('connected', st === 'open'); };
    if (this.kind === 'files') {
      // 터미널이 있는 폴더에서 시작 (~ 는 파일 쪽이 홈을 알게 된 뒤 풀린다)
      this.panel = new FilesTab(h.profile, { embedded: true, link: this, remoteDir: this.term && this.term.cwd || undefined, tailTools: tail, onState });
    } else {
      this.panel = new TerminalTab(h.profile, {
        embedded: true, link: this, tailTools: tail, onState,
        onOpen: (t) => {
          if (t._dockOpened) return; // 처음 연결될 때만 (다시 연결되면 끊기기 전 폴더로 돌아간다)
          t._dockOpened = true;
          const d = this.pendingCd || (this.files && this.files.remote.cwd);
          this.pendingCd = null;
          if (d) setTimeout(() => this.termCd(d, true), 250);
          else this.cdOnFirstRemote = true; // 원격 패널이 아직 연결 중이면 첫 폴더가 열릴 때 이동
        },
      });
    }
    this.panel.link = this;
    this.wrap.append(this.panel.el);
    makeDockDrag(this.panel.el.firstChild, h.el, (z) => this.dropRegion(z, false));
  }

  /** 📂·🔗 버튼을 터미널 툴바에 둔다. 터미널이 탭 본체면 파일 패널이 보일 때만 보인다 */
  syncLinkTools() {
    const t = this.term;
    if (!t || !t.linkBox) return;
    if (this.cdBtn.parentNode !== t.linkBox) t.linkBox.append(this.cdBtn, this.followBtn);
    t.linkBox.classList.toggle('hidden', this.termHost && !this.shown);
  }

  popOut() {
    if (this.kind === 'files') {
      App.openFiles(this.host.profile, { remoteDir: this.panel && this.panel.remote.cwd });
    } else {
      const f = this.files;
      f.openTerminalHere(this.absDir(this.panel && this.panel.cwd) || f.remote.cwd);
    }
  }

  async close() {
    if (!this.panel) return;
    const p = this.panel;
    this.panel = null;
    this.pendingCd = null;
    this.cdOnFirstRemote = false;
    this.toggle(false);
    await p.onClose(true);
    p.el.remove();
    if (this.btn) this.btn.classList.remove('connected');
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
      this.panel.retry.onShow();
      this.fit();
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
    if (!this.termHost && !this.shown) { if (quiet) return; this.toggle(true); }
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

  /** 파일 패널(원격)의 폴더가 바뀜 */
  onFilesCwd(dir) {
    const t = this.term;
    if (!t || t.state !== 'open') return;
    if (this.cdOnFirstRemote) { this.cdOnFirstRemote = false; this.termCd(dir, true); return; }
    if (this.fromTerm === dir) { this.fromTerm = null; return; } // 터미널을 따라 옮긴 것 → 다시 cd 하지 않음
    const f = DockPrefs.follow;
    if ((f === 'f2t' || f === 'both') && (this.termHost || this.shown)) this.termCd(dir, true);
  }

  /** 터미널 프롬프트의 폴더가 바뀜 */
  onTermCwd(cwd) {
    const f = DockPrefs.follow;
    if (f !== 't2f' && f !== 'both') return;
    const files = this.files;
    if (!files || !files.fsId || (this.termHost && !this.shown)) return;
    const abs = this.absDir(cwd);
    if (!abs || abs === files.remote.cwd) return;
    this.fromTerm = abs;
    files.remote.go(abs, { quiet: true }).then((ok) => { if (!ok && this.fromTerm === abs) this.fromTerm = null; });
  }

  followMenu(e) {
    const r = e.target.getBoundingClientRect();
    const cur = DockPrefs.follow;
    const opt = (v, label) => ({
      label: (cur === v ? '● ' : '○ ') + label,
      action: () => {
        DockPrefs.follow = v;
        for (const d of Dock.all) d.drawFollow();
        // 켜는 순간 한 번 맞춘다
        if (v === 'f2t' || v === 'both') this.termCd(this.files && this.files.remote.cwd, true);
        else if (v === 't2f' && this.term) this.onTermCwd(this.term.cwd);
      },
    });
    showMenu(r.left, r.bottom + 2, [
      { label: '🔗 따라가기 — 한쪽에서 폴더를 옮기면 다른 쪽도', header: true },
      opt('off', '끔'),
      opt('f2t', '파일 → 터미널   (원격 패널에서 폴더를 옮기면 터미널이 cd)'),
      opt('t2f', '터미널 → 파일   (터미널에서 cd 하면 원격 패널이 따라옴)'),
      opt('both', '양쪽 모두'),
    ]);
  }

  drawFollow() {
    const f = DockPrefs.follow;
    this.followBtn.textContent = '🔗 따라가기: ' + FOLLOW_LABEL[f];
    this.followBtn.classList.toggle('on', f !== 'off');
    this.followBtn.title = '한쪽에서 폴더를 옮기면 다른 쪽도 따라갑니다 (눌러서 방향 선택).\n' +
      '파일→터미널: 터미널에 cd 를 입력하므로 vi 같은 프로그램이 실행 중이면 그 안에 입력되니 주의.\n' +
      '터미널→파일: 프롬프트(user@host:/path$)나 창 제목에서 폴더를 읽습니다.';
  }
}
Dock.all = new Set();
Dock.MIN = 80; // 패널 최소 높이 (툴바 + 두세 줄)

/** 셸에 넘길 경로 (작은따옴표로 감쌈) */
function shellQuote(dir) { return "'" + String(dir).replace(/'/g, "'\\''") + "'"; }
