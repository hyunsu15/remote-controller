'use strict';
/**
 * 터미널 ↔ 파일 결합 패널 (한 탭 안에 위/아래로 붙는 패널).
 * 터미널 탭에 파일을 붙이든, 파일 탭에 터미널을 붙이든 같은 규칙으로 동작한다.
 *  - 붙은 패널 툴바: ⠿ 이름 · 상태 · ⟳ … [그 패널의 버튼] │ ↗ 새 탭 · ⇅ · ▾ · ✕
 *  - 📂 현재 폴더로 · 🔗 따라가기 는 어느 쪽이 위든 항상 "터미널" 툴바에 있다
 *  - 위/아래 위치·따라가기 설정은 두 경우가 같이 쓴다 (높이만 패널 종류마다 따로)
 *  - 열 때 먼저 열린 쪽 폴더에 맞춘다: 터미널에서 파일을 열면 터미널 폴더에서 시작,
 *    파일에서 터미널을 열면 원격 패널 폴더로 cd
 */
const DockPrefs = {
  migrated: false,
  migrate() {
    if (this.migrated) return;
    this.migrated = true;
    const ls = localStorage;
    if (ls.getItem('dockPos') == null) { const p = ls.getItem('filesTermPos') || ls.getItem('termFilesPos'); if (p) ls.setItem('dockPos', p); }
    if (ls.getItem('dockH_term') == null && ls.getItem('filesTermH')) ls.setItem('dockH_term', ls.getItem('filesTermH'));
    if (ls.getItem('dockH_files') == null && ls.getItem('termFilesH')) ls.setItem('dockH_files', ls.getItem('termFilesH'));
    if (ls.getItem('dockFollow') == null) ls.setItem('dockFollow', ls.getItem('filesTermFollow') === '1' ? 'f2t' : 'off');
  },
  get pos() { this.migrate(); return localStorage.getItem('dockPos') === 'top' ? 'top' : 'bottom'; },
  set pos(v) { localStorage.setItem('dockPos', v === 'top' ? 'top' : 'bottom'); },
  height(kind) { this.migrate(); return parseInt(localStorage.getItem('dockH_' + kind), 10) || (kind === 'term' ? 240 : 320); },
  setHeight(kind, h) { localStorage.setItem('dockH_' + kind, String(Math.round(h))); },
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
    this.split = el('div.splitter-h.dock-split.hidden');
    this.wrap = el('div.dock-wrap.hidden');
    this.wrap.style.height = DockPrefs.height(kind) + 'px';
    makeSplitter(this.split, {
      cursor: 'row-resize',
      onMove: (_dx, _dy, ev) => {
        const r = this.host.el.getBoundingClientRect();
        const top = DockPrefs.pos === 'top';
        const h = Math.max(120, Math.min(r.height - 140, top ? ev.clientY - r.top : r.bottom - ev.clientY));
        this.wrap.style.height = h + 'px';
        DockPrefs.setHeight(kind, h);
      },
    });
    // 터미널 툴바에 들어가는 연결 버튼 (어느 쪽이 위든 터미널 쪽)
    this.cdBtn = el('button.btn.small', { title: '터미널을 파일 패널(원격)의 현재 폴더로 cd', onclick: () => this.termCd(this.files && this.files.remote.cwd) }, '📂 현재 폴더로');
    this.followBtn = el('button.btn.small', { onclick: (e) => this.followMenu(e) });
    this.drawFollow();
    Dock.all.add(this);
  }

  get shown() { return !this.wrap.classList.contains('hidden'); }
  get termHost() { return this.host.kind === 'term'; }
  get term() { return this.termHost ? this.host : this.panel; }
  get files() { return this.termHost ? this.panel : this.host; }

  /** host.el 을 만든 뒤 호출 */
  attach() {
    this.applyPos();
    // 탭 툴바를 끌어 위/아래에 놓으면 자리 바꾸기 (탭 쪽 툴바를 놓은 자리의 반대편으로 패널이 간다)
    makeDockDrag(this.host.el.firstChild, this.host.el, (z) => this.setPos(z === 'top' ? 'bottom' : 'top'), () => this.shown);
    this.syncLinkTools();
  }

  applyPos() {
    const h = this.host.el;
    if (!h) return;
    h.classList.toggle('dock-top', DockPrefs.pos === 'top');
    h.classList.toggle('has-dock', this.shown);
  }

  /** 위치는 모든 결합 패널이 같이 쓴다 */
  setPos(pos) {
    if (pos !== 'top' && pos !== 'bottom') return;
    DockPrefs.pos = pos;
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
    this.syncLinkTools();
    this.fit();
  }

  create() {
    const h = this.host;
    const what = this.kind === 'term' ? '터미널' : '파일 관리자';
    const tail = [
      el('button.btn.small', { title: `같은 서버 ${what}를 새 탭으로 열기`, onclick: () => this.popOut() }, '↗ 새 탭'),
      el('button.btn.small', { title: '위/아래 자리 바꾸기 (툴바를 끌어서도 바꿀 수 있습니다)', onclick: () => this.setPos(DockPrefs.pos === 'top' ? 'bottom' : 'top') }, '⇅'),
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
    makeDockDrag(this.panel.el.firstChild, h.el, (z) => this.setPos(z));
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

/** 셸에 넘길 경로 (작은따옴표로 감쌈) */
function shellQuote(dir) { return "'" + String(dir).replace(/'/g, "'\\''") + "'"; }
