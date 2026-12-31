'use strict';
/* 파일 관리자 탭: 왼쪽 로컬 / 오른쪽 원격 (SFTP/FTP), 드래그앤드롭 전송 */

const FilesRegistry = new Map(); // fsId → FilesTab
const FilesTabs = new Map(); // uid → FilesTab (탭·터미널에 붙은 패널 모두, 서버 간 전송에서 보내는 쪽 찾기)
const DND_TYPE = 'application/x-remotemanager';
let tabUidSeq = 0;
let undoSeq = 0; // Ctrl+Z 가 나중에 한 것부터 되돌리게 매기는 번호

/**
 * 파일 끌어 놓기 공통: 끄는 중인 패널, 놓일 곳 강조(언제나 한 군데만), 커서 옆 목적지 안내.
 * 끄는 동안 body.file-drag (탐색기에서 끌어오면 .file-drag-ext 도) 가 붙어 목록 위에 "현재 폴더에 놓기" 칸이 보인다.
 */
const FileDrag = {
  src: null, // 앱 안에서 끌 때 그 패널
  hoverEl: null,
  hintEl: null,
  isFiles: (ev) => ev.dataTransfer.types.includes(DND_TYPE) || ev.dataTransfer.types.includes('Files'),
  sprung: new Set(), // 끄는 동안 폴더 위에 멈춰서 열어 본 패널 (놓지 않으면 원래 폴더로 돌아간다)
  SPRING: 800, // 폴더 위에 이만큼 멈춰 있으면 연다 (ms)
  wait: null, // { node, timer }
  openedAt: null, // 방금 연 자리. 커서가 움직이기 전에는 새로 나온 폴더를 겨눈 것이 아니다
  still(ev) {
    if (this.openedAt && Math.hypot(ev.clientX - this.openedAt[0], ev.clientY - this.openedAt[1]) > 5) this.openedAt = null;
    return !!this.openedAt;
  },
  /** node(폴더) 위에 멈춰 있으면 pane 에서 그 폴더를 연다 */
  spring(ev, node, pane, path) {
    this.at = [ev.clientX, ev.clientY];
    if (this.wait && this.wait.node === node) return;
    this.unspring();
    node.classList.add('springing');
    this.wait = { node, timer: setTimeout(() => { this.unspring(); this.openedAt = this.at; this.leave(); pane.springGo(path); }, this.SPRING) };
  },
  unspring() {
    if (!this.wait) return;
    clearTimeout(this.wait.timer);
    this.wait.node.classList.remove('springing');
    this.wait = null;
  },
  source(ev) { return ev.dataTransfer.types.includes(DND_TYPE) ? this.src : null; },
  begin(pane) { this.end(); this.src = pane; pane.el.classList.add('drag-src'); },
  hover(node) {
    if (this.hoverEl === node) return;
    this.unspring();
    if (this.hoverEl) this.hoverEl.classList.remove('drop-hover');
    this.hoverEl = node;
    if (node) node.classList.add('drop-hover');
  },
  hint(ev, text, move) {
    if (!this.hintEl) document.body.append(this.hintEl = el('div.drag-hint.hidden'));
    const h = this.hintEl;
    h.textContent = text;
    h.classList.toggle('move', !!move);
    h.classList.remove('hidden');
    // 화면 오른쪽·아래 끝에서는 커서의 반대쪽에
    h.style.left = Math.max(4, Math.min(ev.clientX + 16, innerWidth - h.offsetWidth - 6)) + 'px';
    h.style.top = (ev.clientY + 18 + h.offsetHeight > innerHeight ? ev.clientY - h.offsetHeight - 10 : ev.clientY + 18) + 'px';
  },
  hideHint() { if (this.hintEl) this.hintEl.classList.add('hidden'); },
  leave() { this.hover(null); this.hideHint(); },
  end() {
    this.leave();
    if (this.src) this.src.el.classList.remove('drag-src');
    this.src = null;
    this.openedAt = null;
    for (const p of [...this.sprung]) p.springBack();
    document.body.classList.remove('file-drag', 'file-drag-ext');
  },
};
document.addEventListener('dragover', (ev) => {
  if (!FileDrag.isFiles(ev)) return;
  document.body.classList.add('file-drag');
  document.body.classList.toggle('file-drag-ext', !ev.dataTransfer.types.includes(DND_TYPE));
}, true);
document.addEventListener('dragover', () => FileDrag.leave()); // 여기까지 올라온 것은 아무 데도 놓을 수 없는 자리
document.addEventListener('dragleave', (ev) => { if (!ev.relatedTarget) { FileDrag.leave(); document.body.classList.remove('file-drag', 'file-drag-ext'); } });
document.addEventListener('dragend', () => FileDrag.end(), true);
// 끄는 동안에는 mousemove 가 오지 않는다. 끝난 것을 놓쳤어도(탐색기에서 끌어왔다가 취소 등) 열어 본 폴더를 되돌린다
document.addEventListener('mousemove', (ev) => { if (FileDrag.sprung.size && !ev.buttons) FileDrag.end(); }, true);
document.addEventListener('drop', () => setTimeout(() => FileDrag.end(), 0), true); // 놓은 곳이 먼저 처리한 뒤에

/** 서버에 로그인하는 데 쓰는 폴더(.ssh)나 그 안의 것이 들어 있으면 경고. 아니면 '' */
const sshWarn = (items, what) => (items.some((x) => /(^|\/)\.ssh(\/|$)/.test(x.path))
  ? `⚠ .ssh 는 ${hot('이 서버에 로그인하는 데 쓰는 폴더')}입니다. ${what} ${hot('다시 접속하지 못할 수 있습니다')}.` : '');

/** 파일이 이보다 많은 폴더는 보이는 줄과 그 위아래 SPARE 줄만 만든다 (2만 개면 화면 메모리가 700MB 까지 가던 것) */
const MANY_ROWS = 400, SPARE = 30;

class Pane {
  /** opts (내 PC 탭): { id: 저장 키, title: 패널 이름, cls: CSS 클래스 } */
  constructor(tab, side, opts = {}) {
    this.tab = tab;
    this.side = side; // 'local' | 'remote'
    this.opts = opts;
    this.pid = opts.id || side; // 같은 탭 안에서 패널 구분 (내 PC 탭은 왼쪽/오른쪽 둘 다 local)
    this.cwd = '';
    this.entries = [];
    this.view = [];
    this.sel = new Set();
    this.anchor = null;
    this.history = [];
    this.future = []; // 뒤로 간 폴더들 (앞으로 가기)
    const saved = JSON.parse(localStorage.getItem('sort_' + side) || 'null');
    this.sort = saved || { key: 'name', dir: 1 };
    const h = localStorage.getItem('hidden_' + side);
    this.showHidden = h ? h === 'yes' : side === 'remote'; // 서버 쪽 처음 값은 app.js init 이 정한다
    this.build();
  }

  get isRemote() { return this.side === 'remote'; }
  /** 경로가 / 로 이어지는지 (서버이거나, 내 PC 가 맥·리눅스) */
  get posix() { return this.isRemote || !PC.win; }
  get sep() { return this.posix ? '/' : '\\'; }

  join(dir, name) {
    if (dir === '::drives') return name;
    return dir.endsWith(this.sep) ? dir + name : dir + this.sep + name;
  }

  /** 상위 폴더. 맨 위면 null */
  parentOf(d) {
    if (this.posix) return d === '/' || d === '::drives' ? null : posixDir(d);
    if (d === '::drives') return null;
    if (/^[a-z]:\\?$/i.test(d) || /^\\\\[^\\]*$/.test(d)) return '::drives';
    const up = d.replace(/\\+$/, '').replace(/\\[^\\]*$/, '');
    return /^[a-z]:$/i.test(up) ? up + '\\' : up;
  }
  /** 같은 경로인지 (Windows·맥의 내 PC 는 대소문자를 가리지 않는다) */
  samePath(a, b) { return this.isRemote ? a === b : PC.key(a) === PC.key(b); }
  /** d 가 폴더 p 이거나 그 안인지 */
  within(d, p) { const k = (x) => (this.isRemote ? x : PC.key(x)) + this.sep; return k(d).startsWith(k(p)); }

  build() {
    this.pathInput = el('input.path-input', {
      spellcheck: false,
      title: '경로 입력 — 흐린 글씨는 Tab 이나 → 로 채우기, ↓/↑ 다른 후보, Ctrl+Backspace 한 단계 지우기',
      onkeydown: (e) => {
        if (e.key === 'Enter' && !e.isComposing) this.goTyped(this.pathInput.value);
        if (e.key === 'Escape') { this.pathInput.value = this.displayPath(); this.listEl.focus(); }
      },
    });
    this.complete = new PathComplete(this, this.pathInput);
    this.crumbs = new PathCrumbs(this, this.complete);
    this.filterInput = el('input.filter-input', { placeholder: '이 폴더에서 찾기', title: `지금 보이는 목록에서 이름으로 골라 봅니다 (${Keys.label('files.filter')}).\n*.log — .log 로 끝나는 것 · app 2026 — 둘 다 들어간 것 · app !gz — gz 가 들어간 것은 빼기\n하위 폴더까지 찾으려면 🔍 이름으로 찾기 (${Keys.label('files.quickOpen')})`, oninput: () => this.renderList() });
    const B = (label, title, fn) => el('button.icon-btn', { title, onclick: fn }, label);
    this.encSel = this.isRemote && !isCloud(this.tab.profile) ? encodingSelect(this.tab.encoding, (v) => this.tab.setEncoding(v)) : null;
    this.head = el('div.pane-head',
      el('div.pane-title', this.opts.title || (this.isRemote ? '서버' : '내 PC')),
      this.backBtn = B('←', '뒤로 (Alt+←)', () => this.back()),
      this.fwdBtn = B('→', '앞으로 (Alt+→)', () => this.forward()),
      B('↑', '상위 폴더 (Backspace)', () => this.up()),
      B('⟳', '새로고침 (F5)', () => this.refresh()),
      this.complete.box,
      B('★', '즐겨찾기 / 최근 폴더', (e) => this.bookmarkMenu(e)),
      this.tab.dropLocal ? el('button.icon-btn.pane-more', { title: '더보기 — 홈 폴더, 폴더 선택, 숨김 파일', onclick: (e) => this.moreMenu(e) }, '⋯') : null);
    // 고른 것이 있을 때만 보이는 버튼 (자리는 남겨 두어 목록이 움직이지 않게)
    this.renameBtn = el('button.btn.small.idle', { onclick: () => this.rename(), title: '이름 바꾸기 (F2)' }, '이름 바꾸기');
    this.removeBtn = el('button.btn.small.danger-text.idle', { onclick: () => this.remove(), title: this.isRemote ? '서버에서 삭제 (Delete)' : '휴지통으로 보냅니다 (Delete)' }, '삭제');
    this.tools = el('div.pane-tools',
      el('button.btn.small', { onclick: () => this.create('file'), title: '새 파일 또는 폴더 만들기 — 창에서 종류 선택 (Shift+F7 파일 / F7 폴더)' }, '＋ 새로', el('span.wide-only', ' 만들기')),
      this.tab.dropLocal ? null // 내 PC 탭은 위 툴바의 복사/이동 버튼을 씀
        : this.xferBtn = el('button.btn.small.accent', { disabled: true, onclick: () => this.transferSelected() }, this.isRemote ? '◀ 다운로드' : '업로드 ▶'),
      this.renameBtn, this.removeBtn,
      el('span.spacer'),
      this.filterInput);

    const cols = [['name', '이름'], ['size', '크기'], ['mtime', '수정한 날짜'], ...(this.isRemote ? [['perm', '권한'], ['owner', '소유자']] : [])];
    this.thead = el('div.frow.fhead', cols.map(([k, label]) => el('div.fc.c-' + k, {
      onclick: () => { this.sort = { key: k, dir: this.sort.key === k ? -this.sort.dir : 1 }; localStorage.setItem('sort_' + this.side, JSON.stringify(this.sort)); this.renderList(); },
    }, label, el('span.sort-ind'))));
    this.listEl = el('div.flist', { tabIndex: 0 });
    this.dropBar = el('div.drop-here'); // 끄는 동안 열 제목 자리에 보이는 "현재 폴더에 놓기"
    this.tableEl = el('div.ftable', this.thead, this.listEl, this.dropBar);
    // 아래 상태줄: 항목 수 + (서버) 한글 인코딩
    this.status = el('span.ps-text');
    this.runBtn = this.isRemote ? el('button.linkish.run-btn.hidden', { type: 'button', onclick: () => Procs.open(this.tab) }) : null; // 실행 중 N (procs.js)
    const foot = el('div.pane-status', this.status, this.runBtn, this.encSel ? labeledEnc(this.encSel) : null);
    this.clipBar = el('div.clip-bar.hidden'); // 잘라내거나 복사해 둔 것 (Clip)
    this.overlay = el('div.pane-overlay.hidden');
    this.tableEl.append(this.overlay); // 목록 자리만 덮는다 (위의 버튼 줄과 겹치지 않게)
    this.el = el('div.pane.' + (this.opts.cls || this.side), this.head, this.tools, this.clipBar, this.tableEl, foot);
    if (!this.isRemote && !this.tab.dropLocal) this.el.classList.add('no-ext'); // 서버 화면의 내 PC 쪽은 탐색기에서 끌어온 것을 받지 않는다

    this.listEl.addEventListener('keydown', (e) => this.onKey(e));
    // 버튼이나 경로 조각을 눌러도 초점은 목록에 둔다 (이어서 F2 · Delete · ↑↓ 가 바로 듣게)
    this.el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !e.target.closest('.pane-head button, .pane-tools button, .crumb, .crumb-sep, .crumb-more, .fhead')) return;
      e.preventDefault();
      this.tab.activePane = this;
      this.listEl.focus({ preventScroll: true });
    });
    this.drawNav();
    // 마우스 옆 단추: 뒤로 / 앞으로
    this.el.addEventListener('mouseup', (e) => { if (e.button === 3 || e.button === 4) { e.preventDefault(); if (e.button === 3) this.back(); else this.forward(); } });
    // 지금 쓰는 쪽 패널만 고른 줄을 파랗게, 반대쪽은 회색으로
    this.el.addEventListener('focusin', () => this.markCur());
    this.listEl.addEventListener('mousedown', (e) => { if (e.target === this.listEl) { this.sel.clear(); this.paintSel(); } this.tab.activePane = this; });
    // 파일 줄은 자기 메뉴를 띄우므로 여기는 빈 곳과 맨 위 ".." 줄 → 지금 폴더 메뉴
    this.listEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const row = menuKeyed && this.sel.size && ($$('.frow', this.listEl).find((r) => r.dataset.path === this.anchor) || $('.frow.sel', this.listEl));
      if (row) { const r = row.getBoundingClientRect(); return showMenu(r.left + 40, r.bottom, this.menuItems()); } // 메뉴 키: 고른 파일의 메뉴를 그 줄 아래에
      this.sel.clear(); this.paintSel(); this.menu(e);
    });
    this.setupDrop(this.listEl, null);
    this.setupDrop(this.dropBar, null);
    this.win = null; // 일부만 만들었을 때 { from, to, top, bottom }
    this.listEl.addEventListener('scroll', () => this.drawRows(), { passive: true });
    new ResizeObserver(() => this.drawRows()).observe(this.listEl);
  }

  /** 이 패널에 할 일. 서버 화면은 [⋯ 파일 더보기] 안에, 내 PC 파일 정리는 경로 줄의 [⋯] 에 */
  moreItems() {
    return tidyMenu([
      { label: '⌂ 홈 폴더로', action: () => this.home() },
      !this.isRemote && { label: '📂 폴더 선택…', action: async () => { const d = await api.call('dialog:openDir'); if (d) this.go(d); } },
      '-',
      { label: `${this.showHidden ? '☑' : '☐'} 숨김 파일 보기`, action: () => this.toggleHidden() },
    ]);
  }

  moreMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, this.moreItems());
  }

  toggleHidden() {
    this.showHidden = !this.showHidden;
    localStorage.setItem('hidden_' + this.side, this.showHidden ? 'yes' : 'no');
    this.renderList();
  }

  /** 현재 폴더 이름만 (맨 위 폴더면 경로 그대로) */
  dirName() { return this.cwd.split(/[\\/]/).filter(Boolean).pop() || this.cwd; }

  displayPath() { return this.cwd === '::drives' ? '내 PC' : this.cwd; }

  setBusy(text) {
    if (text) { this.overlay.textContent = text; this.overlay.classList.remove('hidden'); }
    else this.overlay.classList.add('hidden');
  }

  async fetchList(p) {
    return this.isRemote ? api.call('fs:list', this.tab.fsId, p) : api.call('local:list', p);
  }

  /** 성공하면 true, 실패하면 false */
  /**
   * 폴더를 연다. 겹치면 나중에 부른 것이 이긴다: 늦게 도착한 답(전송 뒤의 새로 고침 등)이 원래 폴더로 되돌려 놓지 않게.
   * 밀려난 것은 이긴 쪽이 끝나기를 기다려 그 결과를 돌려준다
   */
  go(p, opts = {}) { const run = this.goNow = this.goTo(p, opts, () => (this.goNow === run ? null : this.goNow)); return run; }

  /** newer(): 그 뒤에 부른 것이 있으면 그 Promise */
  async goTo(p, { keepSel = false, noHistory = false, netRetry = false, quiet = false, spring = false }, newer) {
    if (!p) return;
    if (!this.isRemote && (p === '내 PC')) p = '::drives';
    if (this.isRemote && !this.tab.fsId) return;
    this.setBusy('불러오는 중…');
    this.going = p;
    try {
      const entries = await this.fetchList(p);
      if (newer()) return newer();
      if (!noHistory && this.cwd && this.cwd !== p) { this.history.push(this.cwd); if (this.history.length > 100) this.history.shift(); this.future = []; }
      const prevSel = keepSel && this.cwd === p ? new Set(this.sel) : new Set();
      this.cwd = p;
      this.entries = entries;
      this.minorEnc = this.fewerEnc(entries);
      this.complete.cache.set(p, { t: Date.now(), p: Promise.resolve(entries) });
      this.sel = new Set([...prevSel].filter((x) => entries.some((e) => e.path === x)));
      this.pathInput.value = this.displayPath();
      this.drawNav();
      this.crumbs.render();
      this.dropBar.textContent = p === '::drives' ? '' : `📂 현재 폴더(${this.dirName()})에 놓기`;
      this.renderList();
      if (!spring) this.noteCwd();
      this.requestCompact();
      if (!this.isRemote && NetShare.isUnc(p)) NetShare.remember(p);
      return true;
    } catch (e) {
      if (newer()) return newer();
      this.setBusy(null);
      // 공유 폴더가 로그인을 요구하면 로그인 창 (한 번만: 로그인 직후 또 실패하면 오류만)
      if (!this.isRemote && !netRetry && NetShare.onGoError(this, p, e)) return false;
      if (!quiet) toast(`${this.isRemote ? '서버' : '내 PC'} 폴더를 열 수 없습니다: ${e.message}`, 'error', 5000);
      if (document.activeElement !== this.pathInput) this.pathInput.value = this.displayPath(); // 입력 중이면 친 값을 남겨 고칠 수 있게
      return false;
    } finally {
      if (!newer()) { this.setBusy(null); this.going = null; }
    }
  }

  /** 인코딩이 섞인 폴더: 적은 쪽 인코딩 이름에 작은 표시 */
  fewerEnc(entries) {
    const cnt = { utf8: 0, cp949: 0 };
    for (const e of entries) if (e.nameEnc) cnt[e.nameEnc]++;
    return cnt.utf8 && cnt.cp949 ? (cnt.cp949 <= cnt.utf8 ? 'cp949' : 'utf8') : null;
  }

  /**
   * 같은 폴더의 새 목록을 받아 달라진 것만 고친다 (autorefresh.js). 고른 것, 스크롤, 누르고 있던 줄이 그대로 남는다.
   * 달라진 것이 있었으면 true
   */
  takeList(list) {
    const old = new Map(this.entries.map((e) => [e.path, e])), fresh = [];
    let changed = list.length !== this.entries.length;
    const next = list.map((n) => {
      const o = old.get(n.path);
      if (o && Object.keys(n).every((k) => n[k] === o[k] || (typeof n[k] === 'object' && JSON.stringify(n[k]) === JSON.stringify(o[k])))) return o;
      changed = true;
      if (!o) fresh.push(n.path);
      return n;
    });
    if (!changed) return false;
    this.entries = next;
    this.complete.cache.set(this.cwd, { t: Date.now(), p: Promise.resolve(next) });
    const here = new Set(next.map((e) => e.path));
    for (const p of this.sel) if (!here.has(p)) this.sel.delete(p);
    // 새로 생긴 것은 잠깐 색으로
    this.fresh = new Set(fresh);
    clearTimeout(this.freshTimer);
    this.freshTimer = setTimeout(() => { this.fresh = null; for (const r of this.listEl.querySelectorAll('.frow.fresh')) r.classList.remove('fresh'); }, 2500);
    const enc = this.fewerEnc(next), sameEnc = enc === this.minorEnc;
    this.minorEnc = enc;
    if (sameEnc) this.patchList(); else this.renderList();
    this.requestCompact();
    return true;
  }

  /** 그대로인 줄은 두고 달라진 줄만 넣고 뺀다. 줄이 아주 많은 폴더는 어차피 보이는 줄만 그리므로 새로 그린다 */
  patchList() {
    const view = this.sorted();
    if (this.win || !view.length || view.length > MANY_ROWS) return this.renderList();
    this.view = view;
    const want = new Set(view), rows = new Map();
    for (const r of [...this.listEl.children]) if (want.has(r.entry)) rows.set(r.entry, r); else if (!r.classList.contains('parent')) r.remove();
    let at = this.listEl.firstChild;
    if (at && at.classList.contains('parent')) at = at.nextSibling;
    for (const e of view) {
      const r = rows.get(e) || this.renderRow(e);
      if (r === at) at = at.nextSibling; else this.listEl.insertBefore(r, at);
    }
    this.paintSel();
    Clip.draw(this);
  }

  /** 지금 폴더를 기억하고 터미널·옆 칸에 알린다 (끌면서 잠깐 열어 본 폴더는 알리지 않는다) */
  noteCwd() {
    const p = this.cwd;
    TabSave.touch();
    if (this.isRemote) {
      if (this.tab.lastRemote !== p) this.tab.onRemoteCwd(p);
      this.tab.lastRemote = p;
      if (Settings.get('rememberLastDir') && !this.tab.profile.temp) localStorage.setItem('lastDir_' + this.tab.profile.id, p);
    } else {
      this.tab.lastLocal = p;
      // 공유 폴더는 기억하지 않는다: 연결이 안 되는 곳이면 다음에 열 때 한참 기다리게 된다
      const pr = this.tab.profile;
      if (pr && !pr.temp && p !== '::drives' && !NetShare.isUnc(p) && Settings.get('rememberLastDir')) localStorage.setItem('lastLocal_' + pr.id, p);
      if (this.tab.onLocalCwd) this.tab.onLocalCwd(this, p);
    }
  }

  /* ---------- 끌면서 폴더 열기 ---------- */
  /** 끄는 동안 폴더 위에 멈춤 → 그 폴더를 연다. 놓지 않고 끝나면 springBack */
  async springGo(path) {
    const from = this.sprung || { dir: this.cwd, top: this.listEl.scrollTop, sel: [...this.sel] };
    this.sprung = from;
    FileDrag.sprung.add(this);
    this.springBusy = true; // 여는 동안에는 놓을 수 없다 (어느 폴더에 들어갈지 헷갈린다)
    await this.go(path, { noHistory: true, spring: true });
    this.springBusy = false;
    if (this.sprung !== from) return this.springRestore(from); // 여는 사이에 끌기가 끝남
    this.el.classList.toggle('drag-src', FileDrag.src === this && !this.springMoved);
  }
  get springMoved() { return !!this.sprung && !this.samePath(this.sprung.dir, this.cwd); }

  /** 여기에 놓았으니 연 폴더에 머문다. 원래 폴더는 뒤로 가기에. 옮겨 왔으면 true */
  springKeep() {
    const moved = this.springMoved, from = this.sprung;
    FileDrag.sprung.delete(this);
    this.sprung = null;
    if (moved) { this.history.push(from.dir); this.future = []; this.drawNav(); this.noteCwd(); }
    return moved;
  }
  springBack() {
    const from = this.sprung;
    FileDrag.sprung.delete(this);
    this.sprung = null;
    if (from) this.springRestore(from);
  }
  async springRestore(from) {
    if (this.samePath(from.dir, this.cwd)) return;
    await this.go(from.dir, { noHistory: true, spring: true });
    this.sel = new Set(this.view.filter((e) => from.sel.includes(e.path)).map((e) => e.path));
    this.paintSel();
    this.listEl.scrollTop = from.top;
  }

  /** 경로 칸에 친 값으로 이동 (상대 경로·~·파일 경로 처리) */
  async goTyped(v) {
    const r = await this.complete.resolve(v);
    if (!r) return;
    await this.go(r.dir);
    if (this.cwd !== r.dir) return; // 실패하면 입력칸에 그대로 두어 고칠 수 있게
    if (r.select) this.selectByPath(r.select);
    this.listEl.focus();
  }

  /** 다른 폴더로 가는 중이면 그것을 막지 않는다. 가지 못했을 때만 지금 폴더를 새로 고친다 */
  refresh() {
    if (this.going && this.going !== this.cwd) return this.goNow.then((ok) => ok || this.refresh());
    return this.go(this.cwd, { keepSel: true, noHistory: true, spring: !!this.sprung });
  }
  back() { return this.travel(this.history, this.future); }
  forward() { return this.travel(this.future, this.history); }
  /** 폴더를 열지 못하면 그대로 둔다 (지워진 폴더는 목록에서만 뺀다) */
  async travel(from, to) {
    const p = from.pop(), here = this.cwd;
    if (!p) return;
    if (await this.go(p, { noHistory: true }) && here && here !== this.cwd) to.push(here);
    this.drawNav();
  }
  drawNav() {
    this.backBtn.disabled = !this.history.length;
    this.fwdBtn.disabled = !this.future.length;
  }

  async up() {
    if (this.isRemote) {
      if (this.cwd === '/') return;
      const parts = this.cwd.split('/'); parts.pop();
      const parent = parts.join('/') || '/';
      const from = this.cwd;
      await this.go(parent);
      this.selectByPath(from);
    } else {
      const parent = await api.call('local:parent', this.cwd);
      if (parent === this.cwd) return;
      const from = this.cwd;
      await this.go(parent);
      this.selectByPath(from);
    }
  }

  home() {
    if (this.isRemote) this.go(this.tab.remoteHome || '/');
    else api.call('local:home').then((h) => this.go(h));
  }

  selectByPath(p) {
    if (this.entries.some((e) => e.path === p)) {
      this.sel = new Set([p]); this.anchor = p; this.paintSel();
      this.reveal(p);
    }
  }

  sorted() {
    const fits = nameFilter(this.filterInput.value);
    let v = this.entries.filter((e) => (this.showHidden || !e.name.startsWith('.')) && (!fits || fits(e.name)));
    const { key, dir } = this.sort;
    const coll = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
    v.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let r = 0;
      if (key === 'size' || key === 'mtime') r = (a[key] || 0) - (b[key] || 0);
      else r = coll.compare(String(a[key] || ''), String(b[key] || ''));
      if (r === 0) r = coll.compare(a.name, b.name);
      return r * dir;
    });
    return v;
  }

  /* ---------- IDE 방식 폴더 압축 표시 ---------- */
  compactEnabled() {
    const m = Settings.get('compactFolders');
    if (m === 'off' || this.cwd === '::drives') return false;
    if (!this.isRemote) return true;
    return m === 'all' || this.tab.kind_ === 'sftp';
  }

  async requestCompact() {
    if (!this.compactEnabled()) return;
    const gen = (this.compactGen = (this.compactGen || 0) + 1);
    const cwd = this.cwd;
    const dirs = this.entries.filter((e) => e.isDir && !e.isLink && !e.compact && !e.plain).map((e) => e.path);
    if (!dirs.length) return;
    let res;
    try {
      res = this.isRemote ? await api.call('fs:compact', this.tab.fsId, dirs) : await api.call('local:compact', dirs);
    } catch (_) { return; }
    if (gen !== this.compactGen || cwd !== this.cwd) return;
    let changed = false;
    const asked = new Set(dirs);
    for (const e of this.entries) if (res[e.path]) { e.compact = res[e.path]; changed = true; } else if (asked.has(e.path)) e.plain = true; // 다시 묻지 않게
    if (changed) {
      const st = this.listEl.scrollTop;
      this.renderList();
      this.listEl.scrollTop = st;
    }
  }

  /* ---------- 즐겨찾기 ---------- */
  bookmarks() {
    if (!this.isRemote) return Bookmarks.norm(JSON.parse(localStorage.getItem(this.tab.favKey || 'localBookmarks') || '[]'));
    const p = Profiles.byId(this.tab.profile.id) || this.tab.profile;
    return Bookmarks.norm(p.bookmarks);
  }

  async setBookmarks(list) {
    list = Bookmarks.clean(list);
    if (!this.isRemote) { localStorage.setItem(this.tab.favKey || 'localBookmarks', JSON.stringify(list)); if (this.tab.onFavsChanged) this.tab.onFavsChanged(); return; }
    const p = Profiles.byId(this.tab.profile.id) || this.tab.profile;
    p.bookmarks = list;
    this.tab.profile.bookmarks = list;
    if (!p.temp) { await api.call('profiles:save', { id: p.id, bookmarks: list }); await Profiles.reload(); }
  }

  bookmarkMenu(e) {
    const bm = this.bookmarks();
    const has = bm.some((b) => b.path === this.cwd);
    const recent = [...new Set([...this.history].reverse())].filter((x) => x !== this.cwd).slice(0, 10);
    const r = e.target.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, [
      this.cwd && this.cwd !== '::drives' && (has
        ? { label: '☆ 현재 폴더를 즐겨찾기에서 제거', action: () => this.setBookmarks(bm.filter((b) => b.path !== this.cwd)) }
        : { label: '★ 현재 폴더를 즐겨찾기에 추가…', action: () => Bookmarks.add(this) }),
      { label: '즐겨찾기 관리…', action: () => Bookmarks.manage(this) },
      { label: '즐겨찾기', header: true },
      ...(bm.length ? bm.map((b) => ({ label: '★ ' + Bookmarks.label(b), action: () => Bookmarks.go(this, b) })) : [{ label: '(없음)', disabled: true, action: () => {} }]),
      recent.length && '-',
      recent.length && { label: '최근 폴더', header: true },
      ...recent.map((x) => ({ label: '↺ ' + x, action: () => this.go(x) })),
    ].filter(Boolean));
  }

  renderList() {
    this.view = this.sorted();
    for (const c of this.thead.children) {
      const k = [...c.classList].find((x) => x.startsWith('c-')).slice(2);
      c.querySelector('.sort-ind').textContent = this.sort.key === k ? (this.sort.dir > 0 ? ' ▲' : ' ▼') : '';
    }
    const frag = document.createDocumentFragment();
    const parentRow = this.cwd !== '/' && this.cwd !== '::drives'
      ? el('div.frow.parent', { ondblclick: () => this.up() }, el('div.fc.c-name', el('span.ficon', '↰'), '..'))
      : null;
    if (parentRow) {
      this.setupDrop(parentRow, '..');
      frag.append(parentRow);
    }
    this.win = null;
    if (this.view.length > MANY_ROWS) {
      const top = this.listEl.scrollTop, win = { from: 0, to: 0, top: el('div.flist-gap'), bottom: el('div.flist-gap') };
      win.bottom.style.height = this.view.length * this.rowH() + 'px'; // 스크롤하던 자리가 지켜지게 먼저 자리를 잡아 둔다
      frag.append(win.top, win.bottom);
      this.listEl.replaceChildren(frag);
      this.listEl.scrollTop = top;
      this.win = win;
      this.drawRows();
    } else {
      for (const e of this.view) frag.append(this.renderRow(e));
      if (!this.view.length && this.cwd) frag.append(this.emptyNote());
      this.listEl.replaceChildren(frag);
    }
    this.paintSel();
    Clip.draw(this);
  }

  /** 잘라 둔 파일은 흐리게 */
  paintCut(c) {
    this.cut = new Set(c && c.move ? c.items.map((x) => x.path) : []);
    for (const r of this.listEl.children) r.classList.toggle('cut', this.cut.has(r.dataset.path));
  }

  /** 한 줄의 높이 (열 제목 줄도 같다). 브라우저가 쓰는 1/64px 단위로 맞춘다: 조금만 어긋나도 2만 줄이면 수백 px 이 된다 */
  rowH() { return Math.floor(parseFloat(getComputedStyle(this.thead).height) * 64 + 0.01) / 64; }

  /** 파일이 많은 폴더: 지금 보이는 자리의 줄을 만들고, 멀어진 줄은 없앤다 */
  drawRows() {
    const w = this.win;
    if (!w) return;
    const h = this.rowH(), n = this.view.length, box = this.listEl;
    const first = Math.max(0, Math.min(n - 1, Math.floor((box.scrollTop - w.top.offsetTop + box.offsetTop) / h))), last = Math.min(n, first + Math.ceil((box.clientHeight || 600) / h) + 1);
    const enough = (w.from === 0 || first - w.from > SPARE / 3) && (w.to === n || w.to - last > SPARE / 3);
    if (w.to && enough && w.h === h) return;
    let from = Math.max(0, first - SPARE), to = Math.min(n, last + SPARE);
    const over = from < w.to && to > w.from; // 지금 있는 줄과 이어지는지
    // 끄는 중에 그 줄이 없어지면 끌기가 끝난 것을 알 수 없다: 놓을 때까지는 더하기만 한다
    if (FileDrag.src === this && over) { from = Math.min(from, w.from); to = Math.max(to, w.to); }
    const rows = (a, b) => this.view.slice(a, b).map((e) => { const r = this.renderRow(e); r.classList.toggle('sel', this.sel.has(e.path)); r.classList.toggle('cut', !!this.cut && this.cut.has(e.path)); return r; });
    if (!over) {
      while (w.top.nextSibling !== w.bottom) w.top.nextSibling.remove();
      w.top.after(...rows(from, to));
    } else {
      for (let i = w.from; i < from; i++) w.top.nextSibling.remove();
      for (let i = w.to; i > to; i--) w.bottom.previousSibling.remove();
      if (from < w.from) w.top.after(...rows(from, w.from));
      if (to > w.to) w.bottom.before(...rows(w.to, to));
    }
    Object.assign(w, { from, to, h });
    w.top.style.height = from * h + 'px';
    w.bottom.style.height = (n - to) * h + 'px';
  }

  /** 그 파일이 보이게 스크롤 */
  reveal(p) {
    if (this.win) {
      const i = this.view.findIndex((e) => e.path === p), box = this.listEl;
      if (i < 0) return;
      const h = this.rowH(), y = this.win.top.offsetTop - box.offsetTop + i * h;
      if (y < box.scrollTop) box.scrollTop = i ? y : 0;
      else if (y + h > box.scrollTop + box.clientHeight) box.scrollTop = y + h - box.clientHeight;
      this.drawRows();
    }
    const row = this.listEl.querySelector(`[data-path="${CSS.escape(p)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  /** 보일 것이 없을 때: 왜 비었는지와 다음에 할 수 있는 일 */
  emptyNote() {
    const q = this.filterInput.value.trim(), fits = nameFilter(q), plain = isPlainFilter(q);
    const hidden = this.showHidden ? 0 : this.entries.filter((e) => e.name.startsWith('.') && (!fits || fits(e.name))).length;
    const B = (label, fn) => el('button.btn.small', { type: 'button', onclick: fn }, label);
    return el('div.list-empty',
      el('div', q ? (plain ? `이 폴더에 "${q}" 이(가) 들어간 이름이 없습니다.` : `이 폴더에 "${q}" 에 맞는 이름이 없습니다.`) : hidden ? `숨김 파일만 ${hidden}개 있습니다.` : '빈 폴더입니다.'),
      q && hidden ? el('div.hint', `숨김 파일 중에는 ${hidden}개 있습니다.`) : null,
      q || hidden ? el('div.list-empty-btns',
        q && plain && this.cwd !== '::drives' ? B('🔍 하위 폴더까지 찾기', () => QuickOpen.open(this, q)) : null,
        q ? B('찾기 지우기', () => { this.filterInput.value = ''; this.renderList(); this.listEl.focus(); }) : null,
        hidden ? B('숨김 파일 보기', () => this.toggleHidden()) : null) : null);
  }

  icon(e) {
    if (this.cwd === '::drives') return '💽';
    if (e.share) return '🌐';
    if (e.isDir) return e.isLink ? '📂' : '📁';
    const ext = (e.name.split('.').pop() || '').toLowerCase();
    if (['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg', 'ico'].includes(ext)) return '🖼';
    if (['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar', 'war'].includes(ext)) return '🗜';
    if (['sh', 'bash', 'py', 'js', 'ts', 'java', 'c', 'cpp', 'h', 'go', 'rb', 'php', 'pl', 'sql'].includes(ext)) return '📜';
    if (['log', 'txt', 'md', 'conf', 'cfg', 'ini', 'yml', 'yaml', 'json', 'xml', 'properties', 'csv'].includes(ext)) return '📄';
    return e.isLink ? '🔗' : '📃';
  }

  renderRow(e) {
    const cells = [
      el('div.fc.c-name', { title: e.badName ? '⚠ 현재 인코딩으로 해석할 수 없는 파일명입니다. 인코딩을 바꿔보세요.' : e.name + (e.nameEnc ? `\n이름 인코딩: ${encLabel(e.nameEnc)}` : '') + (this.isRemote && (e.perm || e.owner) ? `\n권한: ${e.perm || '-'}${e.owner ? `   소유자: ${e.owner}${e.group ? ':' + e.group : ''}` : ''}` : '') },
        el('span.ficon', this.icon(e)),
        e.compact
          ? el('span.fname', { title: `→ ${e.compact.path}\n(하위 폴더가 하나뿐인 폴더를 한 줄로 표시. 더블클릭하면 맨 안쪽으로 이동)` },
            e.name, el('span.cmp-seg', e.compact.label.slice(e.compact.label.indexOf('/'))))
          : el('span.fname', e.name),
        Procs.dotFor(this, e),
        e.isLink ? el('span.link-mark', ' →') : null,
        this.minorEnc && e.nameEnc === this.minorEnc ? el('span.enc-badge', { title: `이 이름은 ${encLabel(e.nameEnc)} 로 저장되어 있습니다. 자동 감지가 이름마다 따로 읽어 함께 보여 줍니다.` }, e.nameEnc === 'cp949' ? 'EUC-KR' : 'UTF-8') : null),
      el('div.fc.c-size', e.isDir ? '' : fmtSize(e.size)),
      mtimeCell(e.mtime),
    ];
    if (this.isRemote) cells.push(el('div.fc.c-perm.mono', e.perm || ''), el('div.fc.c-owner', e.owner ? `${e.owner}${e.group ? ':' + e.group : ''}` : ''));
    const row = el('div.frow' + (e.isDir ? '.dir' : '') + (e.badName ? '.bad' : ''), {
      dataset: { path: e.path }, draggable: this.cwd !== '::drives',
      onmousedown: (ev) => this.onRowDown(ev, e),
      ondblclick: () => this.enter(e),
      oncontextmenu: (ev) => { ev.preventDefault(); ev.stopPropagation(); if (!this.sel.has(e.path)) { this.sel = new Set([e.path]); this.anchor = e.path; this.paintSel(); } this.menu(ev); },
      ondragstart: (ev) => this.onDragStart(ev, e),
      ondragend: (ev) => { this.droppedOutside(ev); FileDrag.end(); }, // 끄는 사이에 목록이 바뀌어 이 줄이 빠졌으면 document 까지 올라가지 않는다
    }, cells);
    if (e.isDir) this.setupDrop(row, e);
    if (this.fresh && this.fresh.has(e.path)) row.classList.add('fresh');
    row.entry = e;
    return row;
  }

  onRowDown(ev, e) {
    this.tab.activePane = this;
    this.downAt = Date.now();
    if (ev.button === 2) return;
    if (ev.shiftKey && this.anchor) {
      const ia = this.view.findIndex((x) => x.path === this.anchor);
      const ib = this.view.findIndex((x) => x.path === e.path);
      if (ia >= 0 && ib >= 0) {
        if (!ev.ctrlKey) this.sel.clear();
        for (let i = Math.min(ia, ib); i <= Math.max(ia, ib); i++) this.sel.add(this.view[i].path);
      }
    } else if (ev.ctrlKey) {
      if (this.sel.has(e.path)) this.sel.delete(e.path); else this.sel.add(e.path);
      this.anchor = e.path;
    } else if (!this.sel.has(e.path)) {
      this.sel = new Set([e.path]);
      this.anchor = e.path;
    } else {
      // 이미 선택된 항목을 클릭: 드래그 가능하도록 유지, 마우스 업에서 단일 선택
      const once = () => { if (!this._dragging) { this.sel = new Set([e.path]); this.anchor = e.path; this.paintSel(); } document.removeEventListener('mouseup', once); };
      document.addEventListener('mouseup', once);
    }
    this.paintSel();
    this.listEl.focus({ preventScroll: true });
  }

  paintSel() {
    for (const r of this.listEl.children) {
      if (r.dataset.path) r.classList.toggle('sel', this.sel.has(r.dataset.path));
    }
    const selected = this.selected();
    const total = this.view.length;
    this.renameBtn.classList.toggle('idle', selected.length !== 1 || this.cwd === '::drives');
    this.removeBtn.classList.toggle('idle', !selected.length || this.cwd === '::drives');
    if (this.xferBtn) {
      this.xferBtn.disabled = !selected.length;
      this.xferBtn.title = !selected.length ? `먼저 ${this.isRemote ? '다운로드' : '업로드'}할 파일을 고르세요. 끌어다 놓아도 됩니다`
        : this.isRemote ? '선택 항목 다운로드 (F6) — 받는 위치는 ⚙ 설정에서 변경' : '선택 항목을 서버의 지금 폴더로 (F6)';
    }
    if (this.tab.onSel) this.tab.onSel(this);
    const bytes = selected.reduce((a, e) => a + (e.isDir ? 0 : e.size || 0), 0);
    const dirs = selected.filter((e) => e.isDir).length; // 폴더의 크기는 모른다
    if (selected.length) { this.status.textContent = `${dirs === selected.length ? `폴더 ${dirs}개 선택` : `${selected.length}개 선택 (${dirs ? '파일 ' : ''}${fmtSize(bytes)}${dirs ? `, 폴더 ${dirs}개` : ''})`} / 전체 ${total}개`; return; }
    const hidden = this.showHidden ? 0 : this.entries.reduce((n, e) => n + (e.name[0] === '.' ? 1 : 0), 0), found = this.entries.length - total - hidden;
    this.status.replaceChildren(`${total}개 항목${found > 0 ? ` (찾기로 안 보임 ${found}개)` : ''}`,
      ...(hidden ? [` · 숨김 파일 ${hidden}개 `, el('button.linkish', { type: 'button', title: '이름이 . 으로 시작하는 파일입니다. 대개 설정 파일이라 처음에는 감춰 둡니다', onclick: () => this.toggleHidden() }, '보기')] : []));
  }

  markCur() {
    if (this.tab.dropLocal) return; // 내 PC 화면은 활성 패널을 따로 정한다 (drawButtons)
    const o = this.tab.otherPane && this.tab.otherPane(this);
    if (o && o.el) o.el.classList.remove('cur');
    this.el.classList.add('cur');
  }

  selected() { return this.view.filter((e) => this.sel.has(e.path)); }

  current() {
    const s = this.selected();
    return s.length ? s[0] : null;
  }

  /** 글자를 치면 그 글자로 시작하는 파일로. 1초 안에 이어 치면 이어 붙인다. 처리했으면 true */
  typeTo(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    const code = /^Key([A-Z])$/.exec(e.code || ''), ch = e.key.length === 1 ? e.key : e.key === 'Process' && code ? code[1] : ''; // Process: 한글 입력 상태
    const going = this.typed && Date.now() - this.typedAt < 1000;
    if (!ch || (ch === ' ' && !going)) return false; // 처음 누른 스페이스는 미리보기
    this.typed = (going ? this.typed : '') + (/[ㄱ-ㅣ가-힣]/.test(ch) && code ? code[1] : ch).toLowerCase();
    this.typedAt = Date.now();
    const i = typedIndex(this.view.map((x) => x.name), this.typed, this.view.findIndex((x) => x.path === this.anchor));
    if (i < 0) return true;
    this._shiftBase = null;
    this.sel = new Set([this.anchor = this.view[i].path]);
    this.paintSel();
    this.reveal(this.anchor);
    return true;
  }

  onKey(e) {
    const k = e.key;
    if (k === ' ' && this.typeTo(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (!e.altKey && !e.ctrlKey && (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End' || k === 'PageDown' || k === 'PageUp')) {
      e.preventDefault();
      if (!this.view.length) return;
      let i = this.view.findIndex((x) => x.path === this.anchor);
      const page = Math.max(1, Math.floor(this.listEl.clientHeight / 24) - 1);
      if (k === 'ArrowDown') i = Math.min(this.view.length - 1, i + 1);
      if (k === 'ArrowUp') i = Math.max(0, i - 1);
      if (k === 'PageDown') i = Math.min(this.view.length - 1, i + page);
      if (k === 'PageUp') i = Math.max(0, i - page);
      if (k === 'Home') i = 0;
      if (k === 'End') i = this.view.length - 1;
      const p = this.view[i].path;
      if (e.shiftKey && this.anchor) {
        const ia = this.view.findIndex((x) => x.path === this._shiftBase || x.path === this.anchor);
        this._shiftBase = this._shiftBase || this.anchor;
        const ib = this.view.findIndex((x) => x.path === this._shiftBase);
        this.sel.clear();
        for (let j = Math.min(ib, i); j <= Math.max(ib, i); j++) this.sel.add(this.view[j].path);
        this.anchor = p;
        void ia;
      } else { this._shiftBase = null; this.sel = new Set([p]); this.anchor = p; }
      this.paintSel();
      this.reveal(p);
    } else if (k === 'Enter') { const c = this.current(); if (c) this.enter(c); }
    else {
      const M = (id) => Keys.match(e, id);
      const run = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
      if (this.tab.onPaneKey && this.tab.onPaneKey(e, this)) run(() => {});
      else if (M('local.cut')) run(() => Clip.take(this, true));
      else if (M('local.copy')) run(() => Clip.take(this, false));
      else if (M('local.paste')) run(() => Clip.paste(this));
      else if (M('local.undo')) run(() => this.undoKey());
      else if (M('files.newFile')) run(() => this.create('file'));
      else if (M('files.newFolder')) run(() => this.create('dir'));
      else if (M('files.rename')) run(() => this.rename());
      else if (M('files.delete')) run(() => this.remove());
      else if (M('files.refresh')) run(() => this.refresh());
      else if (M('files.transfer')) run(() => this.transferSelected());
      else if (M('files.preview')) run(() => { const c = this.current(); if (c && !c.isDir) Preview.openFromPane(this, c); });
      else if (M('files.quickOpen')) run(() => QuickOpen.open(this));
      else if (M('files.grep')) run(() => ContentSearch.open(this));
      else if (M('files.filter')) run(() => this.filterInput.focus());
      else if (M('files.editPath')) run(() => this.crumbs.edit());
      else if (M('files.selectAll')) run(() => { this.sel = new Set(this.view.map((x) => x.path)); this.paintSel(); });
      else if (M('files.up')) run(() => this.up());
      else if (M('files.back')) run(() => this.back());
      else if (M('files.forward')) run(() => this.forward());
      else if (M('files.otherPane')) run(() => { this.tab.otherPane(this).listEl.focus(); this.tab.activePane = this.tab.otherPane(this); });
      else if (this.typeTo(e)) run(() => {});
    }
  }

  /** 더블클릭 · Enter: 압축 파일은 여는 대신 바로 푼다 */
  enter(e) { return Archive.byOpen(this, e) ? Archive.open(this, e) : this.open(e); }

  /** opener: 지정하지 않으면 설정(파일별 > 확장자별 > 기본 편집 프로그램)에 따라 */
  async open(e, opener) {
    if (e.isDir) return this.go(e.compact ? e.compact.path : e.path);
    if (this.isRemote) {
      if (e.isLink) {
        // 링크 대상이 폴더인지 모르는 경우(FTP) 먼저 폴더로 시도
        try { const l = await api.call('fs:list', this.tab.fsId, e.path); if (l) return this.go(e.path); } catch (_) {}
      }
      return this.tab.editRemote(e, opener);
    }
    try { await api.call('local:open', e.path, opener || OpenWith.resolve(this, e).opener); } catch (err) { toast('열기 실패: ' + err.message, 'error', 6000); }
  }

  menu(ev) { showMenu(ev.clientX, ev.clientY, this.menuItems()); }

  /** 우클릭 메뉴. 기능 찾기(everywhere.js)에서도 쓴다 */
  menuItems() {
    const s = this.selected();
    const one = s.length === 1 ? s[0] : null;
    const dir = one && one.isDir ? one.path : this.cwd;
    // 서버: 파일을 고르면 그 파일에 할 일만(드문 것은 더보기 ▸), 빈 곳이면 지금 폴더에 할 일
    const items = this.isRemote ? (s.length ? [
      one && !one.isDir && { label: '👁 미리보기', key: Keys.label('files.preview'), action: () => Preview.openFromPane(this, one) },
      one && !one.isDir && { label: `열기 / 편집 — ${OpenWith.menuName(this, one)}`, key: Archive.byOpen(this, one) ? '' : 'Enter', action: () => this.tab.editRemote(one) },
      one && !one.isDir && this.tab.isSSH && { label: '📺 실시간 보기 (tail -f)', action: () => this.tab.openTail(one) },
      one && one.isDir && { label: '열기', key: 'Enter', action: () => this.go(one.path) },
      { label: '◀ 다운로드', key: Keys.label('files.transfer'), action: () => this.transferSelected() },
      '-',
      ...Archive.menu(this, s),
      '-',
      ...Clip.menu(this, s),
      '-',
      one && { label: '이름 바꾸기', key: Keys.label('files.rename'), action: () => this.rename() },
      { label: '삭제', key: Keys.label('files.delete'), danger: true, action: () => this.remove() },
      '-',
      one && !one.isDir && { label: '🕘 이전 버전…', action: () => Backups.versions(this.tab, one.path) },
      Compare.menu(this, one),
      { label: '경로 복사', action: () => api.call('clip:write', s.map((x) => x.path).join('\n')) },
      this.tab.isSSH && { label: '⌨ 터미널에서 이 폴더로 이동 (cd)', action: () => this.tab.termCd(dir) },
      '-',
      { label: '더보기', sub: [
        ...Archive.menuMore(this, s),
        one && !one.isDir && OpenWith.otherItem(this, one),
        one && !one.isDir && { label: '열기 프로그램 선택…', action: () => OpenWith.choose(this, one) },
        { label: '◀ 다른 위치로 다운로드…', action: () => this.transferSelected(true) },
        { label: '⇄ 다른 서버로 보내기…', action: () => this.tab.sendToOther(s) },
        this.tab.canChmod !== false && { label: '권한 변경 (chmod)', action: () => this.chmod() },
        one && one.isDir && { label: '🕘 이 폴더의 삭제한 파일 · 이전 버전…', action: () => Backups.folder(this.tab, dir) },
        one && one.isDir && this.tab.isSSH && { label: '🔎 이 폴더에서 내용으로 찾기', action: () => ContentSearch.open(this, dir) },
        one && one.isDir && this.tab.isSSH && { label: '🕒 이 폴더에서 최근 바뀐 파일…', action: () => Recent.open(this, dir) },
        this.tab.isSSH && { label: '이 폴더에서 터미널 새 탭 열기', action: () => this.tab.openTerminalHere(dir) },
      ] },
    ] : [
      ...Clip.menu(this, s),
      '-',
      { label: '🔍 이름으로 찾기', key: Keys.label('files.quickOpen'), action: () => QuickOpen.open(this) },
      this.tab.isSSH && { label: '🔎 내용으로 찾기', key: Keys.label('files.grep'), action: () => ContentSearch.open(this, this.cwd) },
      this.tab.isSSH && { label: '🕒 최근 바뀐 파일…', action: () => Recent.open(this, this.cwd) },
      { label: '★ 즐겨찾기에 현재 폴더 추가…', action: () => Bookmarks.add(this) },
      '-',
      { label: '새 파일…', key: Keys.label('files.newFile'), action: () => this.create('file') },
      { label: '새 폴더…', key: Keys.label('files.newFolder'), action: () => this.create('dir') },
      '-',
      { label: '🕘 삭제한 파일 · 이전 버전…', action: () => Backups.folder(this.tab, this.cwd) },
      { label: '경로 복사', action: () => api.call('clip:write', this.cwd) },
      this.tab.isSSH && { label: '⌨ 터미널에서 이 폴더로 이동 (cd)', action: () => this.tab.termCd(this.cwd) },
      this.tab.isSSH && { label: '이 폴더에서 터미널 새 탭 열기', action: () => this.tab.openTerminalHere(this.cwd) },
      { label: '새로고침', key: Keys.label('files.refresh'), action: () => this.refresh() },
    ]) : s.length ? [
      one && !one.isDir && { label: '👁 미리보기', key: Keys.label('files.preview'), action: () => Preview.openFromPane(this, one) },
      one && { label: one.isDir ? '열기' : `열기 — ${OpenWith.menuName(this, one)}`, key: Archive.byOpen(this, one) ? '' : 'Enter', action: () => this.open(one) },
      ...(this.tab.paneMenu ? this.tab.paneMenu(this, s, one) : [{ label: '서버로 업로드 ▶', key: Keys.label('files.transfer'), action: () => this.transferSelected() }]),
      '-',
      ...Archive.menu(this, s),
      '-',
      ...Clip.menu(this, s),
      '-',
      one && { label: '이름 바꾸기', key: Keys.label('files.rename'), action: () => this.rename() },
      { label: '휴지통으로 이동', key: Keys.label('files.delete'), danger: true, action: () => this.remove() },
      '-',
      Compare.menu(this, one),
      { label: '경로 복사', action: () => api.call('clip:write', s.map((x) => x.path).join('\n')) },
      { label: '더보기', sub: [
        ...Archive.menuMore(this, s),
        one && !one.isDir && { label: '열기 프로그램 선택…', action: () => OpenWith.choose(this, one) },
        { label: PC.files + '에서 보기', action: () => api.call('local:reveal', one ? one.path : this.cwd) },
        ...(this.tab.paneMenuMore ? this.tab.paneMenuMore(s, this) : []),
        one && one.isDir && { label: '🔎 이 폴더에서 내용으로 찾기', action: () => ContentSearch.open(this, one.path) },
      ] },
    ] : [
      ...Clip.menu(this, s),
      '-',
      { label: '🔍 이름으로 찾기', key: Keys.label('files.quickOpen'), action: () => QuickOpen.open(this) },
      { label: '🔎 내용으로 찾기', key: Keys.label('files.grep'), action: () => ContentSearch.open(this, this.cwd) },
      '-',
      ...(this.tab.paneMenu ? this.tab.paneMenu(this, s, one) : []),
      '-',
      { label: '새 파일…', key: Keys.label('files.newFile'), action: () => this.create('file') },
      { label: '새 폴더…', key: Keys.label('files.newFolder'), action: () => this.create('dir') },
      '-',
      { label: '경로 복사', action: () => api.call('clip:write', this.cwd) },
      { label: PC.files + '에서 보기', action: () => api.call('local:reveal', this.cwd) },
      { label: '새로고침', key: Keys.label('files.refresh'), action: () => this.refresh() },
    ];
    return tidyMenu(items);
  }

  mkdir() { return this.create('dir'); }
  mkfile() { return this.create('file'); }

  /** 새로 만들기 창: 파일 / 폴더를 창 안에서 고름 (기본: 파일) */
  async create(kind = 'file') {
    if (this.cwd === '::drives') return toast('드라이브 목록에는 만들 수 없습니다. 드라이브를 먼저 여세요.', 'error');
    if (!this.cwd || (this.isRemote && !this.tab.fsId)) return toast('아직 연결되지 않았습니다.', 'error');
    const DEF = { file: '새 파일.txt', dir: '새 폴더' };
    const input = el('input.input', { value: DEF[kind] });
    let touched = false;
    input.addEventListener('input', () => { touched = true; });
    const after = el('input', { type: 'checkbox' });
    const afterLabel = el('span');
    const hint = el('div.hint');
    const selectName = () => {
      const dot = kind === 'file' ? input.value.lastIndexOf('.') : -1;
      input.focus();
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    };
    const seg = el('div.seg.mk-kind');
    const sync = () => {
      [...seg.children].forEach((b) => b.classList.toggle('on', b.dataset.k === kind));
      after.checked = kind === 'file' ? localStorage.getItem('mkfileOpen') !== 'no' : localStorage.getItem('mkdirEnter') === 'yes';
      afterLabel.textContent = kind === 'file' ? ' 만든 뒤 바로 열기' : ' 만든 뒤 그 폴더로 들어가기';
      hint.textContent = `현재 폴더(${this.cwd})에 ${kind === 'file' ? '빈 파일을' : '폴더를'} 만듭니다.` + (kind === 'file' && this.isRemote ? ' 열어서 저장하면 자동으로 업로드됩니다.' : '');
    };
    for (const [k, label] of [['file', '📄 파일'], ['dir', '📁 폴더']]) {
      seg.append(el('button', { type: 'button', dataset: { k }, onclick: () => {
        if (kind === k) return;
        kind = k;
        if (!touched) input.value = DEF[k];
        sync();
        selectName();
      } }, label));
    }
    sync();
    let p = null, name = '', busy = false;
    // 만들지 못하면 창을 닫지 않고 이유를 입력칸 아래에 보인다
    const make = async () => {
      name = input.value.trim();
      if (!name) return fieldError(input, '이름을 입력하세요.');
      const bad = (this.posix ? /[\\/]/ : /[\\/:*?"<>|]/).exec(name);
      if (bad) return fieldError(input, `이름에 ${bad[0]} 를 쓸 수 없습니다.`);
      if (busy) return false;
      busy = true;
      try {
        const to = this.join(this.cwd, name);
        if (kind === 'file') await (this.isRemote ? api.call('fs:createFile', this.tab.fsId, to) : api.call('local:createFile', to));
        else await (this.isRemote ? api.call('fs:mkdir', this.tab.fsId, to) : api.call('local:mkdir', to));
        p = to;
        return true;
      } catch (e) { return fieldError(input, /EEXIST/.test(e.message) ? '같은 이름이 이미 있습니다.' : '만들지 못했습니다: ' + e.message); } finally { busy = false; }
    };
    await modal({
      title: `새로 만들기 (${this.isRemote ? '서버' : '내 PC'})`,
      body: el('div', seg, el('div.field-label', '이름'), input, el('label.check', after, afterLabel), hint),
      buttons: [{ label: '취소', value: null }, { label: '만들기', primary: true, validate: make, value: true }],
      onOpen: () => setTimeout(selectName, 10),
    });
    if (!p) return;
    this.renamed = null;
    localStorage.setItem(kind === 'file' ? 'mkfileOpen' : 'mkdirEnter', after.checked ? 'yes' : 'no');
    if (kind === 'dir' && after.checked) return this.go(p);
    await this.refresh();
    this.selectByPath(p);
    if (kind === 'file' && after.checked) {
      const ent = this.entries.find((x) => x.path === p) || { path: p, name, isDir: false, size: 0 };
      await this.open(ent);
    }
  }

  async rename() {
    const e = this.current();
    if (!e || this.cwd === '::drives') return;
    const input = el('input.input', { value: e.name });
    let to = null, busy = false;
    // 바꾸지 못하면 창을 닫지 않고 이유를 입력칸 아래에 보인다
    const apply = async () => {
      const name = input.value.trim();
      if (!name) return fieldError(input, '이름을 입력하세요.');
      if (name === e.name) return true;
      const bad = (this.isRemote ? /[\\/]/ : /[\\/:*?"<>|]/).exec(name);
      if (bad) return fieldError(input, `이름에 ${bad[0]} 를 쓸 수 없습니다.`);
      if (busy) return false;
      busy = true;
      try {
        const dst = this.join(this.cwd, name);
        await this.renameTo(e.path, dst);
        to = dst;
        return true;
      } catch (err) { return fieldError(input, err.message); } finally { busy = false; }
    };
    await modal({
      title: '이름 바꾸기', body: el('div', this.isRemote && sshWarn([e], '이름을 바꾸면') ? el('div.warn', rich(sshWarn([e], '이름을 바꾸면'))) : null, el('div.field-label', e.name + ' →'), input),
      buttons: [{ label: '취소', value: null }, { label: '변경', primary: true, validate: apply, value: true }],
      onOpen: () => setTimeout(() => { const dot = e.isDir ? -1 : e.name.lastIndexOf('.'); input.setSelectionRange(0, dot > 0 ? dot : e.name.length); }, 10),
    });
    if (!to) return;
    this.renamed = { from: e.path, to, n: ++undoSeq };
    await this.refresh();
    this.selectByPath(to);
  }

  /** 마지막으로 옮긴 것 (내 PC 쪽은 복사도). 되돌릴 것이 없으면 null */
  lastOp() { return (this.isRemote ? this.lastMove : this.tab.lastOp) || null; }

  /** 방금 지운 서버 파일을 되살린다. ask: 단추가 아니라 키로 눌렀을 때 */
  async undoRemove(d, ask) {
    if (ask && !(await confirmBox('되돌리기', `방금 지운 것을 ${d.dir} 에 되살릴까요?\n\n${d.items.slice(0, 5).map((x) => '· ' + x.name).join('\n')}${d.items.length > 5 ? `\n… 외 ${d.items.length - 5}개` : ''}`, { ok: '되살리기' }))) return;
    if (this.deleted === d) this.deleted = null;
    await Backups.undoDelete(this.tab, d.dir, d.items, d.since);
  }

  /** Ctrl+Z: 이름 바꾸기, 옮기기, 삭제(서버), 압축 풀기 가운데 나중에 한 것부터 되돌린다 */
  async undoKey() {
    const r = this.renamed, op = this.lastOp(), arc = (this.unpacked || []).slice(-1)[0], del = this.deleted, last = Math.max(...[r, op, arc, del].map((x) => (x && x.n) || 0));
    if (del && del.n === last) return this.undoRemove(del, true);
    if (arc && arc.n === last) return Archive.undo(this, arc, true);
    if (op && op.n === last) return this.isRemote ? this.undoMove() : LocalOps.undo(this.tab);
    if (!r) return toast(this.isRemote ? '되돌릴 것이 없습니다. 서버 파일은 우클릭 → 이전 버전…, 삭제한 파일은 ⋯ 파일 더보기 → 삭제한 파일 · 이전 버전… 에서 되돌립니다.' : '되돌릴 것이 없습니다. 이 PC 에서 삭제한 파일은 휴지통에 있습니다.', 'info', 3500);
    this.renamed = null;
    try { await this.renameTo(r.to, r.from); } catch (e) { return toast('이름을 되돌리지 못했습니다: ' + e.message, 'error', 6000); }
    await this.refresh();
    this.selectByPath(r.from);
    toast(`↶ 이름을 되돌렸습니다: ${r.from.split(/[\\/]/).pop()}`, 'ok');
  }

  /** over: 같은 이름의 파일을 덮어쓴다 (없으면 오류) */
  renameTo(from, to, over) { return this.isRemote ? Backups.rename(this.tab, from, to, over) : api.call('local:rename', from, to, over); }

  async remove() {
    const s = this.selected();
    if (!s.length || this.cwd === '::drives' || this.removing) return;
    // 서버: 지우기 전에 보관할 것과 못 할 것을 먼저 세어 확인 창에 보인다 (폴더는 안까지 읽느라 조금 걸릴 수 있다)
    let plan = null;
    if (this.isRemote) {
      this.removing = true;
      this.setBusy('지울 것을 확인하는 중…');
      try { plan = await Backups.planDelete(this.tab, s); } catch (e) { return toast('삭제 실패: ' + e.message, 'error', 6000); } finally { this.removing = false; this.setBusy(null); }
    }
    const names = s.slice(0, 12).map((x) => (x.isDir ? '📁 ' : '   ') + x.name).join('\n') + (s.length > 12 ? `\n… 외 ${s.length - 12}개` : '');
    const dirs = s.filter((x) => x.isDir && !x.isLink).length;
    // 공유 폴더(네트워크)는 휴지통이 없어 바로 지워진다
    const net = !this.isRemote && await api.call('local:isNetwork', this.cwd).catch(() => false);
    const msg = this.isRemote || net
      ? `${net ? '공유 폴더(네트워크)에는 휴지통이 없어 바로' : `"${this.tab.profile.name || this.tab.profile.host}" 서버의 ${this.cwd} 에서`} 다음 ${s.length}개 항목을 ${plan && plan.safe ? '' : '영구 '}삭제합니다.${dirs ? `\n(폴더 ${dirs}개는 하위 내용까지 모두 삭제)` : ''}\n${plan ? '\n' + plan.text : hot('되돌릴 수 없습니다') + '.'}\n${this.isRemote && sshWarn(s, '지우면') ? `\n${sshWarn(s, '지우면')}\n` : ''}\n${names}`
      : `다음 ${s.length}개 항목을 휴지통으로 옮깁니다.\n\n${names}`;
    // "영구" 는 정말 되돌릴 수 없는 것이 있을 때만
    const del = plan && plan.safe ? '삭제' : '영구 삭제';
    if (!(await confirmBox(this.isRemote ? '서버에서 ' + del : net ? '공유 폴더에서 영구 삭제' : '휴지통으로 이동', msg, { ok: net || this.isRemote ? del : '휴지통으로 이동', danger: true }))) return;
    this.setBusy('삭제 중…');
    const since = Date.now(), dir = this.cwd;
    let done = false;
    try {
      if (this.isRemote) await Backups.remove(this.tab, s, plan.opts);
      else if (net) await api.call('local:rmPermanent', s.map((x) => x.path));
      else await api.call('local:trash', s.map((x) => x.path));
      done = true;
    } catch (e) { toast('삭제 실패: ' + e.message, 'error', 6000); }
    this.setBusy(null);
    await this.refresh();
    const left = s.filter((x) => this.entries.some((e) => e.path === x.path)).length; // 보관하지 못해 그대로 둔 것
    if (!done || left === s.length) return;
    this.renamed = null;
    const gone = this.deleted = this.isRemote && plan.kept ? { n: ++undoSeq, dir, items: s, since } : null;
    const what = s.length - left === 1 && s.length === 1 ? s[0].name : `${s.length - left}개`;
    if (!this.isRemote) toast(net ? `삭제했습니다: ${what}` : `휴지통으로 옮겼습니다: ${what}`, 'ok');
    else if (gone) toastAct(`삭제했습니다: ${what}`, '↶ 되돌리기', () => this.undoRemove(gone));
    else toast(`삭제했습니다: ${what}`, 'ok');
  }

  /** 권한 변경. 여러 개의 권한이 서로 다르면 바꾼 칸만 적용하고 나머지는 저마다 그대로 둔다 */
  async chmod() {
    const s = this.selected();
    if (!s.length || !this.isRemote) return;
    const was = s.map((e) => (e.mode != null ? e.mode & 0o7777 : e.isDir ? 0o755 : 0o644)), ALL = 0o7777;
    let on = was.reduce((a, m) => a & m, ALL), known = ALL & ~(was.reduce((a, m) => a | m, 0) & ~on); // on: 켤 칸, known: 정해진 칸 (나머지는 서로 다름)
    const boxes = [];
    const note = el('div.hint');
    const octal = el('input.input.mono', { maxLength: 4, placeholder: '서로 다름', style: { width: '100px' }, oninput: () => {
      if (!/^[0-7]{3,4}$/.test(octal.value)) return;
      on = parseInt(octal.value, 8); known = ALL; draw(true);
    } });
    const box = (bit, ...label) => {
      const cb = el('input', { type: 'checkbox', onchange: () => { known |= bit; on = cb.checked ? on | bit : on & ~bit; draw(); } });
      boxes.push([cb, bit]);
      return label.length ? el('label.check', cb, ...label) : el('div', cb);
    };
    const draw = (typing) => {
      for (const [cb, bit] of boxes) { cb.checked = !!(on & bit); cb.indeterminate = !(known & bit); }
      if (!typing) octal.value = known === ALL ? on.toString(8).padStart(3, '0') : '';
      note.textContent = known === ALL ? '' : `고른 ${s.length}개의 권한이 서로 다릅니다. [-] 로 보이는 칸은 그대로 두고, 바꾼 칸만 적용합니다.`;
    };
    const grid = el('div.chmod-grid', el('div'), el('b', '읽기'), el('b', '쓰기'), el('b', '실행'),
      [['소유자', 6], ['그룹', 3], ['기타', 0]].map(([label, shift]) => [el('b', label), ...[4, 2, 1].map((bit) => box(bit << shift))]));
    const special = el('details.adv', { open: was.some((m) => m & 0o7000) }, el('summary', '특수 권한'),
      el('div', box(0o4000, ' setuid (실행하면 소유자 권한으로)')), el('div', box(0o2000, ' setgid (실행하면 그룹 권한으로, 폴더는 새 파일이 그룹을 물려받음)')), el('div', box(0o1000, ' 스티키 (폴더: 자기 파일만 지울 수 있음)')));
    draw();
    const ok = await modal({
      title: `권한 변경 (${s.length}개)`,
      body: el('div', grid, el('div.inline', el('span', '8진수'), octal), note, special),
      buttons: [{ label: '취소', value: false }, { label: '적용', primary: true, value: true, validate: () => (!octal.value || /^[0-7]{3,4}$/.test(octal.value)) || fieldError(octal, '755 처럼 0~7 의 숫자 3~4개로 적으세요.') }],
    });
    if (!ok) return;
    const bad = []; let n = 0;
    for (const [i, e] of s.entries()) {
      const mode = (was[i] & ~known) | (on & known);
      if (e.mode != null && mode === was[i]) continue;
      try { await api.call('fs:chmod', this.tab.fsId, e.path, mode); n++; } catch (err) { bad.push(`${e.name}: ${err.message}`); if (!this.tab.fsId || this.tab.state !== 'open') break; }
    }
    if (n) await this.refresh();
    if (bad.length) toast(`권한을 바꾸지 못했습니다${s.length > 1 ? ` (${n}개는 바꿈, ${bad.length}개 실패)` : ''}: ${bad[0]}`, 'error', 7000);
    else toast(n ? `권한을 바꿨습니다${n > 1 ? `: ${n}개` : ''}` : '바뀐 것이 없습니다.', n ? 'ok' : 'info');
  }

  /* ---------- 전송 / 드래그앤드롭 ---------- */
  async transferSelected(askDir) {
    const s = this.selected();
    if (!s.length) return toast('전송할 항목을 선택하세요.', 'info');
    const other = this.tab.otherPane(this);
    if (!this.isRemote) return this.tab.transfer('up', s, other.cwd);
    const dest = askDir ? await api.call('dialog:openDir') : await Settings.downloadTarget(other.cwd);
    if (!dest) return;
    if (dest !== other.cwd) toast(`다운로드 위치: ${dest}`, 'info', 2500);
    this.tab.transfer('down', s, dest);
  }

  onDragStart(ev, e) {
    if (!this.sel.has(e.path)) { this.sel = new Set([e.path]); this.anchor = e.path; this.paintSel(); }
    const items = this.selected().map(dropItem);
    this._dragging = true;
    setTimeout(() => (this._dragging = false), 0);
    FileDrag.begin(this);
    this.dragPaths = new Set(items.map((x) => x.path));
    ev.dataTransfer.effectAllowed = 'copyMove';
    ev.dataTransfer.setData(DND_TYPE, JSON.stringify({ tabUid: this.tab.uid, side: this.side, pid: this.pid, items }));
    ev.dataTransfer.setData('text/plain', items.map((x) => x.path).join('\n'));
    const ghost = el('div.drag-ghost', items.length === 1 ? items[0].name : `${items.length}개 항목`);
    document.body.append(ghost);
    ev.dataTransfer.setDragImage(ghost, -10, -10);
    setTimeout(() => ghost.remove(), 0);
  }

  /** 서버 파일을 창 밖(바탕 화면 등)에 놓음: 아무 일도 일어나지 않으므로 받는 방법을 알린다 */
  droppedOutside(ev) {
    if (!this.isRemote || ev.dataTransfer.dropEffect !== 'none') return;
    const out = ev.screenX < window.screenX || ev.screenY < window.screenY || ev.screenX > window.screenX + window.outerWidth || ev.screenY > window.screenY + window.outerHeight;
    if (out) toast('바탕 화면 같은 창 밖으로는 바로 놓을 수 없습니다.\n이 창의 내 PC 칸에 놓거나 [◀ 다운로드]를 누르세요.', 'info', 6000);
  }

  /** 폴더 줄에서 아이콘·이름 위인지. 그 옆의 빈 곳과 크기·날짜 칸은 "현재 폴더" 로 본다 (이름이 짧아도 잡기 쉽게 최소 폭을 둠) */
  overName(row, ev) {
    const n = row.querySelector('.fname');
    return ev.clientX <= Math.max(n.getBoundingClientRect().right + 6, row.getBoundingClientRect().left + 90);
  }

  /** 끌어 놓으면 할 일 (커서 옆 안내) */
  dropVerb(ev) {
    const src = FileDrag.source(ev);
    const fromServer = !!src && src.isRemote;
    if (this.tab.dropLocal && !fromServer) return ev.shiftKey ? '✂ 이동' : '📋 복사';
    if (src === this) return this.dragCopy(ev) ? '📋 복사' : '✂ 이동';
    if (this.isRemote) return fromServer ? '⇄ 서버로 전송' : '⬆ 업로드';
    return fromServer ? '⬇ 다운로드' : '📋 복사';
  }

  /** 서버 화면의 한쪽 안에서 끌 때 복사 키를 누르고 있는지 (맥은 Ctrl+클릭이 우클릭이라 ⌥) */
  dragCopy(ev) { return !this.tab.dropLocal && (PC.mac ? ev.altKey : ev.ctrlKey); }

  /** target: null(현재 폴더) | '..'(상위) | 폴더 entry (경로 칸은 {path, name}) */
  setupDrop(node, target) {
    const isRow = node.classList.contains('dir');
    const here = !target;
    const accept = (ev) => {
      const t = ev.dataTransfer.types;
      return t.includes(DND_TYPE) || (t.includes('Files') && (this.isRemote || !!this.tab.dropLocal));
    };
    // 폴더 줄이라도 이름이 아닌 곳이면 목록(현재 폴더)에 넘긴다. 같은 패널 안에서는 현재 폴더에 놓을 일이 없어 줄 전체가 폴더.
    // 멈춰 있어 폴더가 막 열렸으면, 커서를 움직이기 전에는 그 자리에 나온 줄이 아니라 연 폴더에 놓는 것으로 본다
    const pass = (ev) => isRow && (FileDrag.still(ev) || ((FileDrag.source(ev) !== this || this.springMoved) && !this.overName(node, ev)));
    // 멈춰 있으면 열 폴더
    const springDir = () => (here ? null : target === '..' ? this.parentOf(this.cwd) : target.compact ? target.compact.path : target.path);
    // 놓아도 바뀌는 것이 없거나 놓을 수 없는 곳
    const useless = (ev) => {
      if (this.springBusy || (here && (!this.cwd || this.cwd === '::drives'))) return true;
      if (FileDrag.source(ev) !== this) return false;
      if (here || target.path === this.cwd) return !this.springMoved;
      return isRow && this.dragPaths.has(target.path);
    };
    const label = () => {
      if (here) return `현재 폴더 ${this.dirName()} 에`;
      if (target === '..') return '상위 폴더에';
      return `${target.compact ? target.compact.label : target.name || target.path} 폴더 안에`;
    };
    node.addEventListener('dragover', (ev) => {
      if (!accept(ev) || pass(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (useless(ev)) { ev.dataTransfer.dropEffect = 'none'; return FileDrag.leave(); }
      const verb = this.dropVerb(ev), move = verb.endsWith('이동'), dir = springDir(), opens = !!dir && dir !== this.cwd && !FileDrag.still(ev);
      ev.dataTransfer.dropEffect = move ? 'move' : 'copy';
      FileDrag.hint(ev, `${verb} → ${label()}${verb.endsWith('복사') && this.tab.dropLocal ? '   (Shift: 이동)' : ''}${move && !this.tab.dropLocal ? `   (${PC.mac ? '⌥' : 'Ctrl'}: 복사)` : ''}${opens ? '   · 멈추면 열림' : ''}`, move);
      FileDrag.hover(here ? this.tableEl : node);
      if (opens) FileDrag.spring(ev, node, this, dir);
    });
    node.addEventListener('dragleave', (ev) => {
      const own = here ? this.tableEl : node;
      if (FileDrag.hoverEl === own && !own.contains(ev.relatedTarget)) FileDrag.leave();
    });
    node.addEventListener('drop', async (ev) => {
      if (!accept(ev) || pass(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (useless(ev)) return;
      let destDir = this.cwd;
      if (target === '..') {
        destDir = this.isRemote ? (this.cwd.split('/').slice(0, -1).join('/') || '/') : null;
      } else if (target) destDir = target.compact ? target.compact.path : target.path;
      // 끌어온 내용(dataTransfer)은 기다리는 동안 사라지므로 먼저 읽는다
      const raw = ev.dataTransfer.getData(DND_TYPE);
      const files = [...ev.dataTransfer.files];
      const move = ev.shiftKey, copy = this.dragCopy(ev);
      const opened = this.springKeep();
      if (!destDir) destDir = await api.call('local:parent', this.cwd);
      if (destDir === '::drives') return toast('드라이브 목록에는 놓을 수 없습니다.', 'error');

      if (this.tab.dropLocal) return this.tab.dropData({ raw, files, move }, destDir);
      if (raw) {
        const d = JSON.parse(raw);
        if (d.tabUid !== this.tab.uid) return this.tab.dropFromOtherTab(d, this, destDir);
        if (d.side === this.side) {
          const r = await (copy ? this.place(d.items, destDir, { copy }) : this.moveInto(d.items, destDir));
          if (!r && opened) this.back(); // 확인 창에서 취소 → 끌기 전 폴더로
          return;
        }
        return this.tab.transfer(this.isRemote ? 'up' : 'down', d.items, destDir);
      }
      // Windows 탐색기에서 끌어온 파일/폴더 → 업로드
      const paths = files.map((f) => api.pathForFile(f)).filter(Boolean);
      if (!paths.length) return;
      const items = await api.call('local:statMany', paths);
      this.tab.transfer('up', items, destDir);
    });
  }

  /** 같은 패널 안에서 폴더 위로 끌어 놓기 → 이동 (잘못 놓기 쉬우므로 묻는다) */
  moveInto(items, destDir) { return this.place(items, destDir, { ask: true }); }

  /**
   * 같은 쪽(서버 안, 또는 내 PC 안)에서 옮기거나 복사. 내 PC 안은 전송 칸의 작업으로 한다 (LocalOps).
   * 서버: 같은 이름을 먼저 모두 정한 뒤 복사를 시작하고, 이동은 하나씩 바로 한다.
   * 반환 { moved: [옮긴 원래 경로], cancelled, failed: 실패한 수 } | null(시작하지 않음)
   */
  async place(items, destDir, { copy = false, ask = false } = {}) {
    if (this.placing) return null;
    if (!this.isRemote) return this.placeLocal(items, destDir, copy, ask);
    if (!this.tab.fsId) { toast('서버에 연결되어 있지 않습니다.', 'error'); return null; }
    this.placing = true;
    try { return await this.placeNow(items, destDir, copy, ask); } finally { this.placing = false; }
  }

  async placeLocal(items, destDir, copy, ask) {
    if (items.some((x) => x.isDir && this.within(destDir, x.path))) { toast('폴더를 자기 자신 안으로 보낼 수 없습니다.', 'info', 2500); return null; }
    if (ask && !(await confirmBox('이동', `${items.length}개 항목을\n${destDir}\n폴더로 이동할까요?`, { ok: '이동' }))) return null;
    if (!(await LocalOps.run(this.tab, items, destDir, !copy))) return null;
    SendTo.remember(this, destDir, items);
    return { moved: [], cancelled: false };
  }

  async placeNow(items, destDir, copy, ask) {
    const inside = (x) => this.within(destDir, x.path);
    const here = (x) => x.path === this.join(destDir, x.name);
    const todo = items.filter((x) => !inside(x) && (copy || !here(x)));
    if (!todo.length) { toast(items.some(inside) ? '폴더를 자기 자신 안으로 보낼 수 없습니다.' : '이미 이 폴더에 있습니다.', 'info', 2500); return null; }
    const risk = copy ? '' : sshWarn(todo, '옮기면');
    if ((ask || risk) && !(await confirmBox('이동', `${todo.length}개 항목을\n${destDir}\n폴더로 이동할까요?${risk ? '\n\n' + risk : ''}`, { ok: '이동', danger: !!risk }))) return null;
    const fsId = this.tab.fsId, verb = copy ? '복사' : '이동';
    if (copy && !(await this.okThroughPc(todo))) return null;
    let have;
    try { have = new Map((await this.fetchList(destDir)).map((x) => [x.name, x])); }
    catch (e) { toast(`${verb} 실패: ${e.message}`, 'error', 6000); return null; }
    let all = null; // "나머지에도 같은 선택 적용"
    let cancelled = false, overs = 0;
    const done = [], jobs = [], errs = [];
    for (const [i, x] of todo.entries()) {
      let name = x.name, over = false;
      const ex = have.get(name), fresh = () => this.freeName(name, x.isDir, (n) => have.has(n));
      if (ex && copy && here(x)) name = fresh(); // 같은 폴더에 붙여넣기 → 사본
      else if (ex) {
        const folder = !!(ex.isDir || x.isDir), waiting = todo.slice(i + 1).filter((y) => have.has(y.name) && !(copy && here(y))).length;
        const r = all && !(folder && all !== 'skip' && all !== 'rename') ? { action: all }
          : await Transfers.conflictBox({ direction: copy ? 'copy' : 'move', onServer: true, server: this.tab.profile, dst: ex.path, src: x, existing: ex, folder, many: waiting > 0, several: todo.length > 1, waiting, newName: fresh() });
        if (!r || r.action === 'cancel') { cancelled = true; break; }
        if (r.applyAll) all = r.action;
        if (r.action === 'skip' || (r.action === 'newer' && ex.size === x.size && !((x.mtime || 0) - (ex.mtime || 0) > 2000))) continue;
        if (r.action === 'rename') name = fresh(); else over = true;
      }
      const to = this.join(destDir, name);
      if (copy) { jobs.push({ ...x, as: name, over }); have.set(name, { ...x, name, path: to }); continue; }
      try { await this.renameTo(x.path, to, over); if (over) overs++; done.push([x.path, to]); have.set(name, { ...x, name, path: to }); }
      catch (e) { errs.push([x.name, e.message]); }
    }
    if (done.length || jobs.length) SendTo.remember(this, destDir, todo);
    if (copy) {
      if (cancelled || !jobs.length) return { moved: [], cancelled };
      const p = this.tab.profile;
      try { await api.call('xfer:enqueue', { sessId: fsId, label: p.name || p.host, tabUid: this.tab.uid, direction: 'scopy', items: jobs, destDir }); }
      catch (e) { toast('복사 시작 실패: ' + e.message, 'error', 6000); return null; }
      return { moved: [], cancelled: false };
    }
    // 덮어쓴 것이 있으면 제자리로 옮겨도 예전 파일은 돌아오지 않으므로 되돌리기를 내놓지 않는다 (우클릭 → 이전 버전 에서 되찾는다)
    if (done.length) { this.lastMove = overs ? null : done; done.n = ++undoSeq; }
    await this.refresh();
    if (this.cwd === destDir) { const now = new Set(done.map((x) => x[1])); this.sel = new Set(this.entries.filter((e) => now.has(e.path)).map((e) => e.path)); this.paintSel(); }
    this.tellMoved(done, errs, destDir);
    return { moved: done.map((x) => x[0]), cancelled, failed: errs.length };
  }

  /** 서버가 직접 복사할 수 없어 이 PC 를 거쳐야 하면, 오래 걸릴 만한 것은 먼저 알린다 */
  async okThroughPc(items) {
    this.setBusy('복사 준비 중…');
    let direct = true;
    try { direct = await api.call('fs:canCopy', this.tab.fsId); } catch (_) { /* 연결 문제는 이어지는 단계에서 알린다 */ } finally { this.setBusy(null); }
    const dirs = items.filter((x) => x.isDir).length, size = items.reduce((a, x) => a + (x.isDir ? 0 : x.size || 0), 0);
    if (direct || (!dirs && size < 20 * 1024 * 1024)) return true;
    return confirmBox('이 PC 를 거쳐 복사합니다', `이 서버는 서버 안에서 바로 복사하는 명령을 쓸 수 없습니다.\n이 PC 로 읽어 다시 올리므로 시간이 걸릴 수 있습니다.\n\n${size ? `파일 ${fmtSize(size)}` : ''}${size && dirs ? ' + ' : ''}${dirs ? `폴더 ${dirs}개 (안의 크기는 아직 모름)` : ''}`, { ok: '복사' });
  }

  /** 서버에서 옮긴 결과. [되돌리기] 와 [그 폴더 열기] 를 함께 */
  tellMoved(done, errs, destDir) {
    const why = errs.length ? `${errs[0][0]}: ${errs[0][1]}` + (/작업 실패/.test(errs[0][1]) ? '\n옮길 곳이 서버의 다른 디스크라면 바로 옮길 수 없습니다. 그때는 복사한 뒤 원본을 지우세요.' : '') : '';
    const head = errs.length ? (done.length ? `${done.length}개를 옮기고 ${errs.length}개는 옮기지 못했습니다` : `${errs.length > 1 ? errs.length + '개를 ' : ''}옮기지 못했습니다`)
      : done.length === 1 ? `✔ ${done[0][1].split(this.sep).pop()} 옮김` : `✔ ${done.length}개 옮김`;
    if (!errs.length && !done.length) return;
    const text = head + (done.length ? `\n→ ${destDir}` : '') + (why ? '\n' + why : '');
    let t;
    const B = (label, fn) => el('button.btn.small', { type: 'button', onclick: () => { t.remove(); fn(); } }, label);
    const btns = done.length ? [this.lastMove && B('↶ 되돌리기', () => this.undoMove(done)), this.cwd !== destDir && B('그 폴더 열기', () => this.go(destDir))].filter(Boolean) : [];
    t = toast(btns.length ? [text, el('div.toast-btns', btns)] : text, errs.length ? 'error' : 'ok', errs.length || btns.length ? 9000 : 2500);
  }

  /** 마지막으로 옮긴 것을 제자리로. moves: 그 알림의 것이 아직 마지막일 때만 (없으면 확인하고) */
  async undoMove(moves) {
    const last = this.lastMove;
    if (!last || (moves && moves !== last)) return toast('그 뒤에 다른 것을 옮겨 되돌릴 수 없습니다.', 'info', 3500);
    if (!this.tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    if (!moves && !(await confirmBox('되돌리기', `마지막으로 옮긴 ${last.length}개를 원래 폴더로 되돌릴까요?\n\n${posixDir(last[0][1])}\n→ ${posixDir(last[0][0])}`, { ok: '되돌리기' }))) return;
    this.lastMove = null;
    const errs = [];
    for (const [from, to] of [...last].reverse()) { try { await this.renameTo(to, from); } catch (e) { errs.push(`${to}: ${e.message}`); } }
    await this.refresh();
    if (errs.length) toast(`${errs.length}개를 되돌리지 못했습니다.\n${errs[0]}`, 'error', 7000);
    else toast(`↶ ${last.length}개를 ${posixDir(last[0][0])} 로 되돌렸습니다.`, 'ok', 2500);
  }

  /** 겹치지 않는 이름: "보고서 (1).txt" */
  freeName(name, isDir, taken) {
    const dot = isDir ? -1 : name.lastIndexOf('.'), base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let i = 1;
    while (taken(`${base} (${i})${ext}`)) i++;
    return `${base} (${i})${ext}`;
  }
}

class FilesTab {
  /**
   * opts.embedded: 터미널 탭에 붙는 파일 패널 (탭 목록에 안 나옴)
   * opts.link: 터미널과 묶어 주는 Dock, opts.onState: 상태 변경 알림
   * opts.waitTerm: 터미널이 준비된 뒤 연결 (startAfterTerm)
   */
  constructor(profile, { remoteDir, localDir, embedded, link, onState, waitTerm } = {}) {
    this.kind = 'files';
    this.embedded = !!embedded;
    this.waitTerm = !!waitTerm;
    this.link = link || null;
    this.onStateCb = onState || null;
    this.uid = 'ft' + (++tabUidSeq);
    FilesTabs.set(this.uid, this);
    this.profile = profile;
    this.title = '🗂 ' + (profile.name || profile.host);
    this.color = profile.color;
    this.encoding = profile.encoding || 'auto';
    this.fsId = null;
    this.state = 'connecting';
    this.initialRemote = remoteDir;
    this.initialLocal = localDir;
    this.isSSH = Profiles.isSSH(profile);
    this.build();
    this.initConv();
  }

  build() {
    this.local = new Pane(this, 'local');
    this.remote = new Pane(this, 'remote');
    this.activePane = this.remote;
    this.remote.markCur();
    this.statusEl = el('span.status.connecting', '연결 중…');
    const split = el('div.splitter-v.inner');
    this.body = el('div.files-body', this.local.el, split, this.remote.el);
    // 로컬/원격 배치: 좌/우(기본) 또는 위/아래 — 비율은 배치마다 따로 기억
    makeSplitter(split, {
      cursor: () => (this.vertical ? 'row-resize' : 'col-resize'),
      onMove: (_dx, _dy, ev) => {
        const r = this.body.getBoundingClientRect();
        const pos = this.vertical ? (ev.clientY - r.top) / r.height : (ev.clientX - r.left) / r.width;
        const v = Math.min(0.85, Math.max(0.15, pos));
        this.local.el.style.flexBasis = v * 100 + '%';
        localStorage.setItem(this.vertical ? 'filesSplitV' : 'filesSplit', String(v));
      },
    });
    const E = this.embedded;
    // 같은 서버 터미널 패널 (SSH 만, 터미널 탭에 붙는 파일 패널과 같은 Dock)
    if (this.isSSH && !E) this.link = this.dock = new Dock(this, 'term');
    this.reBtn = reconnectBtn(() => (this.link ? this.link.reconnect(this) : this.reconnect()), E);
    this.retry = new AutoReconnect(this, (st) => {
      if (st.left) this.setStatus('closed', `연결 끊김 · ${st.left}초 후 다시 연결`);
      else if (st.hidden) this.setStatus('closed', '연결 끊김 · 탭을 열면 다시 연결');
      else if (st.cancelled) this.setStatus('closed', '연결 끊김');
    });
    this.el = el(E ? 'div.files-panel' : 'div.tabview.files-view',
      el('div.toolbar' + (E ? '.compact' : ''),
        E ? el('span.panel-title', { title: '끌어서 터미널과 위/아래 자리 바꾸기' }, '⠿', el('span.pt-name', ' 🗂 파일')) : null,
        this.statusEl,
        this.reBtn, this.retry.cancelBtn,
        el('span.spacer'),
        this.convBtn = el('button.btn.small', { onclick: (e) => this.convMenu(e.currentTarget) }),
        el('button.btn.small', { title: `하위 폴더까지 파일 이름으로 찾기 (${Keys.label('files.quickOpen')})`, onclick: () => QuickOpen.open(this.activePane) }, '🔍 이름으로 찾기'),
        moreBtn('파일', (btn) => this.moreItems(btn))),
      this.tipEl = this.buildTip(),
      this.body, ...(this.dock ? [this.dock.split, this.dock.wrap] : []));
    this.applyLayout();
    if (this.dock) this.dock.attach();
  }

  /** 처음 한 번만 보이는 한 줄 안내. 접속된 탭 하나에만 보이고(syncTip), 닫으면 다시 나오지 않는다 */
  buildTip() {
    if (localStorage.getItem('srvTipDone')) return null;
    const B = (t) => el('b', t);
    const text = el('span.srv-tip-text', '💡 파일을 ', B('반대쪽으로 끌어다 놓으면'), ' 보내거나 받습니다. 서버 파일을 고치려면 ', B('더블클릭'), '하세요.');
    text.title = text.textContent; // 칸이 좁아 잘리면 마우스를 올려 전부 볼 수 있게
    return el('div.pc-tip.srv-tip.hidden', text,
      el('button.btn.small.primary', { type: 'button', onmousedown: (e) => e.preventDefault() /* 치고 있던 곳(터미널)의 커서를 그대로 */, onclick: () => { localStorage.setItem('srvTipDone', '1'); document.querySelectorAll('.srv-tip').forEach((x) => x.remove()); syncTermTips(); } }, '알겠어요'));
  }

  /** 첫 안내는 접속된 뒤에, 한 번에 한 탭에서만 */
  syncTip() {
    if (!this.tipEl) return;
    const other = $$('.srv-tip:not(.hidden)').some((x) => x !== this.tipEl);
    this.tipEl.classList.toggle('hidden', this.state !== 'open' || other);
  }

  /** 툴바 [⋯ 더보기] */
  moreItems(btn) {
    const L = this.link;
    const items = L ? L.menuItems('files') : [];
    return [
      { label: '🔎 내용으로 찾기', key: Keys.label('files.grep'), action: () => ContentSearch.open(this.activePane) },
      this.isSSH && { label: '🕒 서버에서 최근 바뀐 파일…', action: () => Recent.open(this.remote, this.remote.cwd) },
      { label: '🔃 폴더 비교 / 동기화…', action: () => Sync.open(this) },
      ...(this.isSSH ? [{ label: '🏃 서버에서 실행 중인 스크립트…', key: Keys.label('app.procs'), action: () => Procs.open(this) }] : []),
      { label: '🕘 삭제한 파일 · 이전 버전…', action: () => Backups.folder(this, this.remote.cwd) },
      { label: `⇄ 파일 내용 인코딩 변환: ${this.convOn ? '켜짐' : '꺼짐'}…`, action: () => this.convMenu(btn) },
      '-',
      { label: '내 PC 패널', sub: this.local.moreItems() },
      { label: '서버 패널', sub: this.remote.moreItems() },
      ...(this.remote.encSel ? [this.remote.encSel.menuItem()] : []), // 클라우드 저장소의 이름은 늘 UTF-8
      '-',
      { label: this.vertical ? '⇆ 내 PC / 서버를 좌우로 놓기' : '⇅ 내 PC / 서버를 위아래로 놓기', action: () => Settings.set('filesLayout', this.vertical ? 'h' : 'v') },
      ...items,
    ];
  }

  /** 로컬/원격 좌우 ↔ 위아래 (환경 설정 filesLayout) */
  applyLayout() {
    this.vertical = Settings.get('filesLayout') === 'v';
    this.body.classList.toggle('vertical', this.vertical);
    const ratio = parseFloat(localStorage.getItem(this.vertical ? 'filesSplitV' : 'filesSplit') || '0.5');
    this.local.el.style.flexBasis = ratio * 100 + '%';
  }

  /* ---------- 붙는 터미널 패널 (Dock) ---------- */
  get term() { return this.dock ? this.dock.panel : null; }
  get termShown() { return !!this.dock && this.dock.shown; }
  toggleTerm(force) { if (this.dock) this.dock.toggle(force); }
  closeTerm() { return this.dock ? this.dock.close() : undefined; }
  focusMain() { setTimeout(() => this.activePane.listEl.focus({ preventScroll: true }), 0); }

  /** 묶인 터미널에서 cd (파일 탭이면 터미널 패널을 열고). quiet: 자동 이동 */
  termCd(dir, quiet) {
    if (!dir || !this.isSSH) return;
    if (this.link) this.link.termCd(dir, quiet);
    else if (!quiet) this.openTerminalHere(dir);
  }

  onRemoteCwd(dir) { if (this.link) this.link.onFilesCwd(dir); }

  applySettings() {
    if (this.term) this.term.applySettings();
    if (this.vertical !== (Settings.get('filesLayout') === 'v')) this.applyLayout();
  }

  otherPane(p) { return p === this.local ? this.remote : this.local; }

  /* ---------- 내용 인코딩 변환 ---------- */
  initConv() {
    const p = this.profile;
    this.conv = {
      remote: p.convRemote || (p.encoding && p.encoding !== 'utf8' && p.encoding !== 'auto' ? p.encoding : 'euc-kr'),
      local: p.convLocal || 'utf8',
      exts: p.convExts || '',
    };
    this.convOn = !!p.convEnabled;
    this.drawConv();
  }

  drawConv() {
    const L = (e) => (State.encodings.find((x) => x.id === e) || { label: e }).label.replace(' (MS949)', '');
    this.convBtn.textContent = this.convOn ? `⇄ 내용 변환: ${L(this.conv.remote)}→${L(this.conv.local)}` : '⇄ 내용 변환: 끔';
    this.convBtn.classList.toggle('on', this.convOn);
    this.convBtn.classList.toggle('hidden', !this.convOn); // 켜는 것은 ⋯ 메뉴에서, 켜져 있을 때만 툴바에 보임
    this.convBtn.title = '다운로드/업로드/편집할 때 텍스트 파일 내용의 인코딩을 변환합니다.\n(서버 인코딩 → 이 PC 인코딩, 올릴 때는 반대로)\n바이너리·이미 변환된 파일은 자동으로 건너뜁니다.';
  }

  convMenu(btn) {
    const r = btn.getBoundingClientRect();
    const pairs = [['euc-kr', 'utf8'], ['cp949', 'utf8'], ['utf8', 'cp949'], ['utf8', 'euc-kr']];
    const L = (x) => (State.encodings.find((y) => y.id === x) || { label: x }).label;
    showMenu(r.left, r.bottom + 2, [
      { label: this.convOn ? '☑ 변환 켜짐 (클릭하면 끔)' : '☐ 변환 꺼짐 (클릭하면 켬)', action: () => { this.convOn = !this.convOn; this.drawConv(); } },
      '-',
      { label: '서버 → 이 PC', header: true },
      ...pairs.map(([a, b]) => ({
        label: `${this.conv.remote === a && this.conv.local === b ? '● ' : '○ '}서버 ${L(a)} → PC ${L(b)}`,
        action: () => { this.conv.remote = a; this.conv.local = b; this.convOn = true; this.drawConv(); },
      })),
      '-',
      { label: '대상 확장자 설정…', action: async () => {
        const v = await promptText('변환할 파일 확장자', '쉼표로 구분. 비우면 기본 목록, * 는 모든 텍스트 파일', this.conv.exts, { hint: '기본: ' + State.info.defaultConvExts });
        if (v != null) this.conv.exts = v.trim();
      } },
      !this.profile.temp && { label: '이 서버의 기본값으로 저장', action: async () => {
        await api.call('profiles:save', { id: this.profile.id, convEnabled: this.convOn, convRemote: this.conv.remote, convLocal: this.conv.local, convExts: this.conv.exts });
        await Profiles.reload();
        toast('저장했습니다. 다음에 이 서버를 열 때도 이 설정을 씁니다.', 'ok', 2000);
      } },
    ].filter(Boolean));
  }

  convertOpt() { return this.convOn && this.conv.remote !== this.conv.local ? { ...this.conv } : null; }

  onShow() {
    if (!this.started) {
      this.started = true;
      this.connect();
    }
    setTimeout(() => this.activePane.listEl.focus({ preventScroll: true }), 0);
    this.retry.onShow();
    if (this.dock) this.dock.onHostShow();
    Procs.poll(true);
  }

  openLabel() { return `${this.kindLabel}  ${Profiles.who(this.profile, this.loginUser || this.profile.username)}`; }

  setStatus(state, text) {
    this.state = state;
    this.statusEl.className = 'status ' + state;
    this.statusEl.textContent = this.statusEl.title = text;
    if (this.reBtn) this.reBtn.setState(state);
    this.syncTip();
    Transfers.summary(); // 실패 줄의 "다시 시도" ↔ "연결 후 다시 시도"
    if (this.embedded) { if (this.onStateCb) this.onStateCb(state); } else App.updateTab(this);
  }

  /** 다시 연결할 때도 터미널 먼저: 준비될 때까지 기다린다 */
  waitForTerm() {
    this.retry.stop();
    this.waitTerm = true;
    this.termDown = false;
    this.connect();
  }

  /** 터미널이 준비됨: 로그인에 쓴 비밀번호로 이어서 연결 (null 이면 저장된 것 또는 물어보기) */
  startAfterTerm(override) {
    if (!this.waitTerm) return;
    this.waitTerm = false;
    this.connect(false, override);
  }

  /** 터미널 연결이 안 됨: 같은 이유로 또 실패하지 않게 기다린다 (터미널이 연결되면 이어서) */
  termFailed(msg, wait) {
    this.termDown = true;
    this.setStatus('closed', msg ? '연결 실패' : '취소됨');
    this.showFail(msg, wait > 0 ? `${wait}초 후 자동으로 다시 연결합니다.` : '터미널이 연결되면 파일도 이어서 연결합니다.');
  }

  /** 서버 칸에 연결하지 못한 이유와 다음에 할 일을 보여 준다. msg 가 없으면 사용자가 취소한 것 */
  showFail(msg, note) {
    const p = this.profile;
    const { title, why, steps, hint = [], raw } = msg ? Profiles.failInfo(p, String(msg)) : { title: '연결을 취소했습니다' };
    if (msg) Notices.add(title + (why ? `\n${why}` : ''), { where: Profiles.who(p) });
    // 처음 연결하는 서버가 안 되면 적은 정보가 틀렸을 때가 많고, 되던 서버면 잠깐 안 되는 것일 때가 많다
    const fixFirst = !!msg && !p.temp && !Profiles.everConnected(p);
    const again = el('button.btn' + (fixFirst ? '' : '.primary'), { type: 'button', onclick: () => (this.link ? this.link.reconnect(this) : this.reconnect()) }, '⟳ 다시 연결');
    // 바로 연결(저장 안 한 주소)은 고칠 정보가 없다
    const fix = p.temp ? null : el('button.btn' + (fixFirst ? '.primary' : ''), { type: 'button', title: '주소·포트·사용자·비밀번호를 고칩니다. 저장하면 바로 다시 연결합니다', onclick: () => this.fixServer() }, '✎ 서버 정보 고치기');
    this.remote.overlay.replaceChildren(el('div.conn-fail', { role: 'alert' },
      el('div.conn-fail-title', title),
      why ? el('div.conn-fail-msg', why) : null,
      steps ? el('ol.conn-fail-steps', steps.map((s) => el('li', s))) : null,
      hint.length ? el('div.conn-fail-hint', hint.join('\n')) : null,
      el('div.conn-fail-btns', fixFirst ? [fix, again] : [again, fix],
        steps ? el('button.btn', { type: 'button', title: '주소와 오류를 복사합니다. 비밀번호와 사용자 이름은 들어가지 않습니다', onclick: () => api.call('clip:write', Profiles.failReport(p, msg)).then(() => toast('오류 내용을 복사했습니다.', 'info', 1500)) }, '⧉ 오류 내용 복사') : null),
      note ? el('div.muted.small', note) : null,
      raw ? el('details.conn-fail-raw', el('summary', '자세히'), el('code', raw)) : null));
    this.remote.overlay.classList.remove('hidden');
  }

  /** 서버 정보를 고쳐 저장하면 바로 다시 연결 */
  async fixServer() {
    const id = this.profile.id;
    const saved = await Profiles.edit(Profiles.byId(id) || this.profile);
    if (!saved || saved.id !== id || this.state !== 'closed') return;
    if (this.link) this.link.reconnect(this); else this.reconnect();
  }

  /** 붙어 있는 터미널이 열려 있으면 그 연결을 같이 쓴다 (다시 로그인하지 않아 빨리 열린다) */
  openTermId() { const t = this.link && this.link.term; return t && t.state === 'open' ? t.termId : null; }

  /** auto: 끊긴 뒤 자동 재연결 시도, given: 물어보지 않고 쓸 접속 정보 */
  async connect(auto, given) {
    const p = Profiles.byId(this.profile.id) || this.profile;
    this.profile = p;
    // 로컬 패널 먼저
    if (!this.local.cwd) {
      let ld = this.initialLocal || p.localDir || (Settings.get('rememberLastDir') && !p.temp && localStorage.getItem('lastLocal_' + p.id));
      if (!ld || !(await api.call('local:exists', ld))) ld = await api.call('local:start');
      this.local.go(ld);
    }
    if (this.waitTerm) {
      if (this.termDown) return; // 내 PC 쪽을 여는 사이 터미널이 이미 실패함: 실패 안내를 덮지 않는다
      this.setStatus('connecting', '터미널 연결 후 이어서 연결…');
      this.remote.setBusy('터미널에 먼저 접속하고 있습니다…');
      return;
    }
    this.setStatus('connecting', `${isCloud(p) ? Profiles.fullAddr(p) : `${p.host}:${p.port}`} 연결 중…`);
    this.remote.setBusy('연결 중…');
    try {
      let used = given || await Profiles.credentialsFor(p);
      if (used == null) { this.setStatus('closed', '취소됨'); this.showFail(null); return; }
      let r;
      try {
        r = await api.call('fs:open', p.id, used, this.openTermId());
      } catch (e) {
        if (!/인증 실패|로그인 실패/.test(e.message)) throw e;
        this.remote.setBusy(null);
        const ov = await Profiles.askAfterAuthFail(p, e.message, used);
        if (!ov) throw e;
        this.remote.setBusy('다시 연결 중…');
        used = ov;
        r = await api.call('fs:open', p.id, ov, this.openTermId());
      }
      this.loginUser = used.username;
      Profiles.keepPassword(p, used);
      this.kind_ = r.kind;
      this.fsId = r.id;
      FilesRegistry.set(r.id, this);
      this.remoteHome = r.home;
      this.kindLabel = isCloud(p) ? Profiles.protoLabel(p) : r.kind.toUpperCase();
      this.canChmod = r.canChmod;
      if (this.encoding !== r.encoding) await api.call('fs:setEncoding', r.id, this.encoding);
      else if (r.encoding === 'auto' && r.detected !== 'utf8') this.onAutoEncoding(r.detected);
      this.setStatus('open', this.openLabel());
      this.retry.reset();
      this.remote.setBusy(null);
      setTimeout(() => Procs.poll(true), 1500);
      let start = this.lastRemote || this.initialRemote;
      // 터미널 폴더(~, ~/x)에서 시작하는 경우
      if (start && start[0] === '~') start = start === '~' ? r.home : (r.home === '/' ? '' : r.home.replace(/\/+$/, '')) + '/' + start.slice(2);
      if (!start && !p.remoteDir && Settings.get('rememberLastDir') && !p.temp) {
        const last = localStorage.getItem('lastDir_' + p.id);
        if (last && await this.remote.go(last, { noHistory: true, quiet: true })) return;
      }
      await this.remote.go(start || r.start || r.home, { noHistory: true });
    } catch (e) {
      this.remote.setBusy(null);
      this.setStatus('closed', '연결 실패');
      // 인증 실패는 다시 시도하지 않는다
      const wait = auto && !isAuthError(e.message) ? this.retry.start() : 0;
      this.showFail(e.message, wait > 0 ? `${wait}초 후 자동으로 다시 연결합니다.` : '');
      if (!wait && !this.remote.el.offsetParent) toast('연결 실패: ' + plainAuth(e.message), 'error', 6000); // 다른 탭을 보고 있을 때만
    }
  }

  async reconnect(auto) {
    this.retry.stop();
    this.waitTerm = false;
    if (this.fsId) {
      FilesRegistry.delete(this.fsId); QuickOpen.forget(this.fsId);
      await api.call('fs:close', this.fsId).catch(() => {});
      this.fsId = null;
    }
    this.connect(auto === true);
  }

  /** 서버 쪽에서 끊김 (FTP 유휴 시간 초과, 네트워크 끊김 등) */
  onClosed() {
    FilesRegistry.delete(this.fsId); QuickOpen.forget(this.fsId);
    this.fsId = null;
    Procs.drop(this);
    this.setStatus('closed', '연결 끊김');
    this.retry.start();
  }

  async setEncoding(v) {
    this.encoding = v;
    Clip.clear(this.remote); // 이름을 읽는 법이 바뀌면 담아 둔 경로도 달라진다
    this.remote.lastMove = this.remote.unpacked = null;
    if (this.remote.encSel) this.remote.encSel.setDetected(null);
    if (this.fsId) {
      await api.call('fs:setEncoding', this.fsId, v);
      await this.remote.refresh();
      toast(v === 'auto' ? '서버 파일명 인코딩: 자동 감지' : `서버 파일명 인코딩: ${encLabel(v)}로 고정`, 'info', 1800);
    }
  }

  /** 자동 감지가 파일명 인코딩을 바꿨을 때 */
  onAutoEncoding(e) {
    Clip.clear(this.remote);
    this.remote.lastMove = this.remote.unpacked = null;
    if (this.remote.encSel) this.remote.encSel.setDetected(e);
    toast(`이 서버의 한글 이름은 주로 ${encLabel(e)} 입니다.\n자동 감지는 이름마다 따로 읽으므로 UTF-8·EUC-KR 이 섞여 있어도 모두 제대로 보이고, 새로 만드는 이름은 그 폴더의 인코딩을 따릅니다.`, 'info', 6000);
  }

  /** 원격 파일을 실시간 보기 탭으로 (tail -F) */
  async openTail(entry) {
    if (!this.isSSH) return toast('실시간 보기는 SSH 서버에서만 쓸 수 있습니다.', 'error');
    try {
      const raw = await api.call('fs:rawPath', this.fsId, entry.path);
      App.openTail({ profile: this.profile, path: entry.path, raw, name: entry.name });
    } catch (e) { toast(e.message, 'error'); }
  }

  openTerminalHere(dir) {
    const t = App.openTerminal(this.profile);
    if (dir) {
      const q = "'" + dir.replace(/'/g, "'\\''") + "'";
      const tryCd = () => { if (t.state === 'open') setTimeout(() => t.sendText(`cd ${q}\r`), 300); else if (t.state === 'connecting') setTimeout(tryCd, 300); };
      setTimeout(tryCd, 300);
    }
  }

  async transfer(direction, items, destDir) {
    if (!this.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    if (!destDir || destDir === '::drives') return toast('대상 폴더를 먼저 여세요.', 'error');
    items = items.filter((x) => x.name && x.name !== '..');
    if (!items.length) return;
    try {
      return await api.call('xfer:enqueue', {
        sessId: this.fsId, label: this.profile.name || this.profile.host, tabUid: this.uid,
        direction, items, destDir,
        convert: this.convertOpt(),
      });
    } catch (e) { toast('전송 시작 실패: ' + e.message, 'error'); }
  }

  /* ---------- 다른 탭에서 끌어온 것 ---------- */
  /**
   * 다른 파일 탭(또는 터미널에 붙은 파일 패널)에서 끌어다 놓음.
   *  원격 → 이 탭 원격: 서버 간 직접 전송 / 내 PC → 이 탭 원격: 업로드 / 원격 → 이 탭 내 PC: 그 탭에서 다운로드
   */
  async dropFromOtherTab(d, pane, destDir) {
    // 내 PC 쪽 (다른 파일 탭의 왼쪽 패널, 내 PC 탭)
    if (d.side === 'local') {
      if (pane.isRemote) return this.transfer('up', d.items, destDir);
      return api.call('xfer:local', { tabUid: this.uid, label: '내 PC', move: false, items: d.items, destDir }).catch((e) => toast(e.message, 'error'));
    }
    const src = FilesTabs.get(d.tabUid);
    if (!src) return toast('끌어온 파일 탭이 닫혔습니다.', 'error');
    if (!pane.isRemote) return src.transfer('down', d.items, destDir);
    return this.relayFrom(src, d.items, destDir);
  }

  /** src 탭 서버의 items 를 이 탭 서버의 destDir 로 바로 보냄 (내 PC 를 거치지 않음) */
  async relayFrom(src, items, destDir) {
    if (!this.fsId) return toast('이 탭이 서버에 연결되어 있지 않습니다.', 'error');
    if (!src.fsId) return toast('보내는 쪽 파일 탭이 서버에 연결되어 있지 않습니다.', 'error');
    if (!destDir || destDir === '::drives') return toast('대상 폴더를 먼저 여세요.', 'error');
    items = items.filter((x) => x.name && x.name !== '..');
    if (!items.length) return;
    const from = src.profile.name || src.profile.host;
    const to = this.profile.name || this.profile.host;
    if (src.fsId === this.fsId) return toast('같은 연결입니다. 같은 패널 안에서 끌면 이동됩니다.', 'info');
    if (localStorage.getItem('relayNoAsk') !== '1') {
      const noAsk = el('input', { type: 'checkbox' });
      const what = items.length === 1 ? `${items[0].isDir ? '📁 ' : ''}${items[0].name}` : `${items.length}개 항목`;
      const ok = await modal({
        title: '⇄ 서버 간 전송',
        width: 520,
        body: el('div',
          el('div', `${what}`),
          el('div.xfer-route', el('b', from), ' → ', el('b', to), el('span.muted', `  ${destDir}`)),
          el('div.hint', '내 PC 를 거치지 않고 한 서버에서 읽는 대로 다른 서버에 씁니다. 파일 내용은 바이트 그대로 보내고(인코딩 변환 없음), 이름은 받는 서버의 인코딩으로 만듭니다.'),
          el('label.check', noAsk, ' 다음부터 묻지 않기')),
        buttons: [{ label: '취소', value: false }, { label: '보내기', primary: true, value: true }],
      });
      if (!ok) return;
      if (noAsk.checked) localStorage.setItem('relayNoAsk', '1');
    }
    try {
      await api.call('xfer:enqueue', {
        sessId: this.fsId, srcSessId: src.fsId, direction: 'relay',
        label: `${from} → ${to}`, srcLabel: from, tabUid: this.uid,
        items, destDir,
      });
    } catch (e) { toast('전송 시작 실패: ' + e.message, 'error'); }
  }

  /** 선택한 원격 항목을 다른 서버로 (연결된 다른 파일 탭 고르기) */
  async sendToOther(items) {
    const others = [...FilesTabs.values()].filter((t) => t !== this && t.fsId && t.fsId !== this.fsId && t.remote.cwd);
    if (!others.length) {
      return alertBox('다른 서버로 보내기', '받을 서버의 파일 관리자 탭(또는 터미널의 🗂 파일 패널)을 먼저 열어 받을 폴더로 가세요.\n그다음 이 메뉴를 쓰거나, 파일을 그 탭으로 끌어다 놓으면 됩니다 (탭 제목 위에 잠시 올리면 그 탭으로 바뀝니다).');
    }
    let pick = 0;
    const rows = others.map((t, i) => el('label.check.relay-pick',
      el('input', { type: 'radio', name: 'relaypick', checked: i === 0, onchange: () => { pick = i; } }),
      el('b', ` ${t.profile.name || t.profile.host}`),
      el('span.muted.small', `  ${t.embedded ? '(터미널의 파일 패널) ' : ''}${t.remote.cwd}`)));
    const v = await modal({
      title: '⇄ 다른 서버로 보내기',
      width: 560,
      body: el('div',
        el('div.hint', `${items.length === 1 ? items[0].name : items.length + '개 항목'} 을(를) 받을 곳 — 그 탭의 서버 패널에 열린 폴더로 보냅니다.`),
        el('div.relay-list', rows)),
      buttons: [{ label: '취소', value: null }, { label: '다음', primary: true, value: () => pick }],
    });
    if (v == null) return;
    const dst = others[v];
    if (!FilesTabs.has(dst.uid)) return toast('받을 탭이 닫혔습니다.', 'error');
    return dst.relayFrom(this, items, dst.remote.cwd);
  }

  /** why: 내장 편집기로 열 수 없어 외부 프로그램으로 여는 까닭 (알림에 함께 보인다) */
  async editRemote(e, opener, force, why = '') {
    if (!opener) ({ opener, why = '' } = OpenWith.resolve(this.remote, e));
    if (opener && opener.kind === 'builtin') return Editors.open(this, e);
    if (e.size > 50 * 1024 * 1024 && !(await confirmBox('큰 파일 열기', `${e.name} (${fmtSize(e.size)}) 은 큰 파일입니다. 내려받아 열까요?`))) return;
    this.remote.setBusy(`${e.name} 내려받는 중…`);
    try {
      const r = await api.call('fs:edit', this.fsId, e.path, e.mtime, this.convertOpt(), opener, force);
      if (r.unsent) {
        this.remote.setBusy(null);
        if (await confirmBox('올리지 않은 수정이 있습니다', `${e.name} 을(를) 고친 내용이 아직 서버에 올라가지 않았습니다.\n서버 파일을 새로 받아 열면 ${hot('고친 내용은 사라집니다')}.`, { ok: '버리고 새로 열기', danger: true })) await this.editRemote(e, opener || { kind: 'system' }, true, why);
        return;
      }
      if (VIEW_ONLY_EXTS.has(OpenWith.ext(e.name))) toast(`${why}${e.name} 을(를) 열었습니다. 내 PC 에 두려면 ◀ 다운로드 를 누르세요.`, 'info', 3500);
      else toast(`${why}${e.name} 을(를) 열었습니다${r.converted ? ` (${this.conv.remote.toUpperCase()}→${this.conv.local.toUpperCase()} 변환됨)` : ''}. 편집 후 저장하면 자동으로 업로드됩니다.`, 'info', 4500);
    } catch (err) { toast('열기 실패: ' + err.message, 'error'); }
    this.remote.setBusy(null);
  }

  async onClose(noConfirm) {
    if (!noConfirm && !(await Transfers.okToStop([this]))) return false;
    this.retry.stop();
    if (!this.editsTold) { const note = await Edits.note([this]); if (note) toast(note, 'info', 9000); }
    FilesTabs.delete(this.uid);
    if (this.dock) await this.dock.dispose();
    if (this.fsId) {
      FilesRegistry.delete(this.fsId); QuickOpen.forget(this.fsId);
      await api.call('fs:close', this.fsId).catch(() => {});
    }
    return true;
  }
}

/** 서버 파일을 열어 고치는 중일 때의 확인과 안내 */
const Edits = {
  /** 이 탭들을 닫으면 더는 올라가지 않는 파일 안내 (없으면 ''). 확인 창에 보였으면 닫을 때 또 알리지 않는다 */
  async note(tabs, told) {
    const names = new Set();
    for (const t of tabs) {
      for (const n of await api.call('edit:affected', t.fsId, t.profile).catch(() => [])) names.add(n);
      if (told) t.editsTold = true;
    }
    if (!names.size) return '';
    const list = [...names];
    return `편집하려고 연 파일 ${list.length}개(${list.slice(0, 3).join(', ')}${list.length > 3 ? ' …' : ''})는 탭을 닫으면 저장해도 바로 올라가지 않습니다.\n이 서버를 다시 열면 이어서 올립니다.`;
  },
  async conflict(id, { name, path, gone, size, fsId, local }) {
    const over = gone ? null : await Backups.overNote(true, size);
    const yes = await modal({
      title: gone ? '서버에서 없어진 파일입니다' : '서버 파일이 그사이 바뀌었습니다', server: (FilesRegistry.get(fsId) || {}).profile,
      body: el('div.pre', rich(gone
        ? `${path}\n\n이 파일을 연 뒤에 서버에서 지워졌거나 이름이 바뀌었습니다. 고친 내용으로 다시 만들까요?`
        : `${path}\n\n이 파일을 연 뒤에 다른 사람이나 프로그램이 고쳤습니다.\n${over.text}`),
      el('div.hint', '올리지 않아도 고친 내용은 편집기에 그대로 있습니다. 다시 저장하면 또 물어봅니다.'),
      gone || !local ? null : Compare.button(() => Compare.files(local, path, { fsId, mine: '고친 내용' }))),
      buttons: [{ label: '올리지 않기', value: false, focus: true }, { label: gone ? '다시 만들기' : '덮어쓰기', value: true, danger: true }],
      sticky: true,
    });
    if (!yes) toast(`${name} 을(를) 올리지 않았습니다.`, 'info', 4000);
    await api.call('edit:answer', id, !!yes);
  },
};
api.on('edit:conflict', (id, info) => Edits.conflict(id, info));

api.on('fs:autoEncoding', (id, e) => { const t = FilesRegistry.get(id); if (t) t.onAutoEncoding(e); });
api.on('fs:closed', (id) => { const t = FilesRegistry.get(id); if (t) t.onClosed(); });
api.on('xfer:finished', ({ sessId, direction, more }) => {
  const t = FilesRegistry.get(sessId);
  if (!t) return;
  const p = ['up', 'relay', 'scopy'].includes(direction) ? t.remote : t.local;
  // 여러 파일을 잇달아 보내는 동안에는 1초에 한 번만 다시 읽는다. 마지막 것은 바로
  if (more) { if (!p.soon) p.soon = setTimeout(() => { p.soon = null; if (FilesRegistry.get(sessId) === t) p.refresh(); }, 1000); return; }
  clearTimeout(p.soon);
  p.soon = null;
  p.refresh();
});
