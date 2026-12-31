'use strict';
/* 앱 셸: 탭 관리, 전역 단축키, 초기화 */

const App = {
  tabs: [],
  active: null,
  closedStack: [], // 닫은 탭 다시 열기 (Ctrl+Shift+T)
  split: null,      // 좌우 분할: { left, right, ratio }
  broadcast: new Set(), // 동시 입력 중인 터미널 탭
  seenSeq: 0,

  addTab(tab, { activate = true } = {}) {
    this.tabs.push(tab);
    Profiles.used(tab.profile);
    tab.btn = el('div.tab', {
      draggable: true,
      onmousedown: (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(tab); } else if (e.button === 0) this.activate(tab); },
      oncontextmenu: (e) => { e.preventDefault(); this.tabMenu(tab, e); },
      title: tab.title,
    },
    tab.colorEl = el('span.tab-color', { style: { background: tab.color || 'transparent' } }),
    tab.dotEl = el('span.tab-dot'),
    tab.titleEl = el('span.tab-title'),
    tab.hintEl = el('span.tab-hint.hidden'),
    tab.noEl = el('span.tab-no.hidden'),
    tab.pinEl = el('span.tab-pin', { title: '고정된 탭 (일괄 닫기에서 제외). 우클릭 → 고정 해제' }, '📌'),
    el('span.tab-close', { title: '닫기 (Ctrl+W)', onmousedown: (e) => { e.stopPropagation(); }, onclick: (e) => { e.stopPropagation(); this.closeTab(tab); } }, '×'));
    this.setupDrag(tab);
    $('#tabbar').append(tab.btn);
    $('#tabviews').append(tab.el);
    // 분할 화면에서 패널 안을 클릭하면 그쪽이 활성 탭
    tab.el.addEventListener('mousedown', () => { if (this.split && this.active !== tab && this.isVisible(tab)) this.focusTab(tab); }, true);
    this.numberTabs();
    if (activate) this.activate(tab);
    this.updateTab(tab);
    return tab;
  },

  /** 제목이 같은 탭은 두 번째부터 2, 3 … 을 붙여 구분한다. 번호는 열려 있는 동안 바뀌지 않고, 하나만 남으면 없앤다 */
  numberTabs() {
    TabSave.touch();
    for (const t of this.tabs) { t.hint = this.hintOf(t); this.drawTitle(t); }
    const key = (t) => t.title + '\n' + t.hint;
    for (const t of this.tabs) if (t.noFor !== key(t)) { t.no = 0; t.noFor = key(t); }
    for (const t of this.tabs) {
      const same = this.tabs.filter((x) => x !== t && key(x) === key(t));
      if (!same.length) t.no = 1;
      else if (!t.no) for (t.no = 1; same.some((x) => x.no === t.no);) t.no++;
      t.noEl.textContent = t.no;
      t.noEl.classList.toggle('hidden', t.no < 2);
      t.btn.title = this.tabLabel(t) + (t.path && t.profile ? `\n${Profiles.who(t.profile)}\n${t.path}` : '') + (t.scriptName ? `\n▶ 스크립트: ${t.scriptName}` : '');
    }
  },
  /** 이름이 같은 서버 파일을 여럿 열었을 때 무엇이 다른지: 서버 이름, 같은 서버면 폴더 */
  hintOf(t) {
    if (!t.path || !t.profile) return '';
    const same = this.tabs.filter((x) => x !== t && x.title === t.title && x.path && x.profile);
    const p = Profiles.byId(t.profile.id) || t.profile;
    return [same.some((x) => x.profile.id !== t.profile.id) && (p.name || p.host),
      same.some((x) => x.profile.id === t.profile.id && x.path !== t.path) && (t.path.split('/').slice(-2, -1)[0] || '/')].filter(Boolean).join(' · ');
  },
  /** 좁으면 가운데를 줄인다: "운영 웹서버 1" 과 "운영 웹서버 2" 처럼 끝이 다른 이름도 구분되게 */
  drawTitle(t) {
    const parts = (s) => { const c = [...s], n = c.length < 6 ? 0 : Math.min(5, c.length >> 1); return [el('span.tt-head', c.slice(0, c.length - n).join('')), ...(n ? [el('span.tt-tail', c.slice(-n).join(''))] : [])]; };
    t.titleEl.replaceChildren(...parts(t.title));
    t.hintEl.replaceChildren(...parts(t.hint));
    t.hintEl.classList.toggle('hidden', !t.hint);
  },
  tabLabel(t) { return t.title + (t.hint ? ` — ${t.hint}` : '') + (t.no > 1 ? ` (${t.no})` : ''); },

  /* ---------- 좌우 분할 ---------- */
  isVisible(tab) { return this.split ? tab === this.split.left || tab === this.split.right : tab === this.active; },

  /** 안 보고 있는 탭에 새 출력이 왔다 → 탭에 점 (그 탭을 열면 지운다) */
  markNews(tab) {
    if (!tab || tab.news || !tab.btn || this.isVisible(tab)) return;
    tab.news = true;
    tab.btn.classList.add('news');
  },

  /** 분할 상태에서 보이는 탭끼리 포커스만 옮김 */
  focusTab(tab) {
    this.active = tab;
    this.layout();
  },

  layout() {
    const sp = this.split;
    if (this.active) this.active.seen = ++this.seenSeq; // 같은 서버 탭이 여럿일 때 최근에 본 탭 찾기
    const tv = $('#tabviews');
    tv.classList.toggle('split', !!sp);
    if (sp) tv.style.setProperty('--split', (sp.ratio * 100).toFixed(2) + '%');
    for (const t of this.tabs) {
      const vis = this.isVisible(t);
      if (vis && t.news) { t.news = false; t.btn.classList.remove('news'); }
      t.el.classList.toggle('active', vis);
      t.el.classList.toggle('split-l', !!sp && t === sp.left);
      t.el.classList.toggle('split-r', !!sp && t === sp.right);
      t.el.classList.toggle('split-focus', !!sp && t === this.active);
      t.btn.classList.toggle('active', t === this.active);
      t.btn.classList.toggle('visible', !!sp && vis && t !== this.active);
      t.btn.classList.toggle('in-split', !!sp && vis);
    }
    $('#splitHandle').classList.toggle('hidden', !sp);
    Dock.drawBar();
    Profiles.syncConn();
  },

  /** tab 을 오른쪽에 나란히. 왼쪽은 현재 탭 (tab 이 현재 탭이면 바로 앞에 보던 탭) */
  splitWith(tab) {
    let left = this.active && this.active !== tab ? this.active : this.tabs.find((t) => t !== tab);
    if (!left) return toast('나란히 볼 다른 탭이 없습니다.', 'info');
    if (this.split && (tab === this.split.left)) left = this.split.right;
    this.split = { left, right: tab, ratio: (this.split && this.split.ratio) || parseFloat(localStorage.getItem('splitRatio') || '0.5') };
    this.active = tab;
    this.layout();
    left.onShow && left.onShow();
    tab.onShow && tab.onShow();
  },

  /** 같은 연결로 새 탭을 열어 오른쪽에 */
  splitNew(tab) {
    if (!tab || !tab.profile) return;
    const t = tab.kind === 'files' ? new FilesTab(tab.profile, { remoteDir: tab.lastRemote }) : new TerminalTab(tab.profile);
    this.addTab(t, { activate: false });
    this.active = tab;
    this.splitWith(t);
  },

  unsplit() {
    if (!this.split) return;
    this.split = null;
    this.layout();
    if (this.active && this.active.onShow) this.active.onShow();
  },

  swapSplit() {
    if (!this.split) return;
    const { left, right } = this.split;
    this.split.left = right; this.split.right = left;
    this.layout();
  },

  /* ---------- 동시 입력 (터미널 여러 개에 같은 키 입력) ---------- */
  setBroadcast(tabs) {
    for (const t of this.broadcast) t.setBroadcast && t.setBroadcast(false);
    this.broadcast = new Set(tabs.filter((t) => t.kind === 'term'));
    if (this.broadcast.size < 2) this.broadcast.clear();
    for (const t of this.broadcast) t.setBroadcast(true, this.broadcast.size);
    for (const t of this.tabs) t.btn.classList.toggle('broadcast', this.broadcast.has(t));
    if (tabs.length && !this.broadcast.size) toast('동시 입력은 연결된 터미널이 2개 이상일 때 쓸 수 있습니다.', 'info');
    else if (this.broadcast.size) toast(`📡 터미널 ${this.broadcast.size}개에 동시 입력합니다. 한 곳에 치면 모두에 입력됩니다.`, 'info', 3000);
  },

  toggleBroadcast(tab) {
    const set = new Set(this.broadcast);
    if (set.has(tab)) set.delete(tab); else set.add(tab);
    if (set.size === 1 && !this.broadcast.size) {
      // 처음 켤 때: 분할로 보이는 다른 터미널이 있으면 같이
      const other = this.split && [this.split.left, this.split.right].find((t) => t !== tab && t.kind === 'term');
      if (other) set.add(other);
    }
    this.setBroadcast([...set]);
  },

  broadcastMenu(tab, x, y) {
    const terms = this.tabs.filter((t) => t.kind === 'term' && tabState(t) === 'open');
    const visTerms = this.split ? [this.split.left, this.split.right].filter((t) => t.kind === 'term') : [];
    showMenu(x, y, [
      { label: '📡 동시 입력', header: true },
      { label: this.broadcast.has(tab) ? '☑ 이 터미널 (클릭하면 빼기)' : '☐ 이 터미널 넣기', action: () => this.toggleBroadcast(tab) },
      visTerms.length === 2 && { label: '나란히 보이는 터미널 2개', action: () => this.setBroadcast(visTerms) },
      { label: `연결된 터미널 모두 (${terms.length}개)`, disabled: terms.length < 2, action: () => this.setBroadcast(terms) },
      tab.profile && tab.profile.group && { label: `"${tab.profile.group}" 그룹 터미널 모두`, action: () => this.setBroadcast(terms.filter((t) => t.profile && t.profile.group === tab.profile.group)) },
      '-',
      { label: '동시 입력 끄기', disabled: !this.broadcast.size, action: () => this.setBroadcast([]) },
    ].filter(Boolean));
  },

  /* ---- 탭 끌어서 순서 바꾸기 ---- */
  setupDrag(tab) {
    const b = tab.btn;
    b.addEventListener('dragstart', (e) => { this.dragTab = tab; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-rm-tab', '1'); b.classList.add('dragging'); });
    b.addEventListener('dragend', () => { this.dragTab = null; b.classList.remove('dragging'); document.querySelectorAll('.tab.drop-l,.tab.drop-r').forEach((x) => x.classList.remove('drop-l', 'drop-r')); });
    // 파일을 끌고 탭 위에 잠시 머물면 그 탭으로 바뀜 (다른 서버 탭에 놓아 서버 간 전송)
    let springTimer = null;
    const isFileDrag = (e) => !this.dragTab && (e.dataTransfer.types.includes(DND_TYPE) || e.dataTransfer.types.includes('Files'));
    b.addEventListener('dragenter', (e) => {
      if (!isFileDrag(e) || this.isVisible(tab)) return;
      clearTimeout(springTimer);
      b.classList.add('spring');
      springTimer = setTimeout(() => { b.classList.remove('spring'); this.activate(tab); }, 600);
    });
    b.addEventListener('dragleave', (e) => { if (!b.contains(e.relatedTarget)) { clearTimeout(springTimer); b.classList.remove('spring'); } });
    b.addEventListener('drop', () => { clearTimeout(springTimer); b.classList.remove('spring'); });
    b.addEventListener('dragover', (e) => {
      if (!this.dragTab || this.dragTab === tab || this.dragTab.pinned !== tab.pinned) return;
      e.preventDefault();
      const r = b.getBoundingClientRect();
      const right = e.clientX > r.left + r.width / 2;
      b.classList.toggle('drop-l', !right); b.classList.toggle('drop-r', right);
    });
    b.addEventListener('dragleave', () => b.classList.remove('drop-l', 'drop-r'));
    b.addEventListener('drop', (e) => {
      const src = this.dragTab;
      if (!src || src === tab || src.pinned !== tab.pinned) return;
      e.preventDefault(); e.stopPropagation();
      const right = b.classList.contains('drop-r');
      b.classList.remove('drop-l', 'drop-r');
      this.moveTab(src, tab, right);
    });
  },

  /** src 를 target 의 왼쪽/오른쪽으로 */
  moveTab(src, target, after) {
    this.tabs.splice(this.tabs.indexOf(src), 1);
    this.tabs.splice(this.tabs.indexOf(target) + (after ? 1 : 0), 0, src);
    this.syncTabOrder();
  },

  syncTabOrder() {
    const bar = $('#tabbar');
    for (const t of this.tabs) bar.append(t.btn);
  },

  togglePin(tab) {
    tab.pinned = !tab.pinned;
    tab.btn.classList.toggle('pinned', tab.pinned);
    // 고정 탭은 왼쪽에 모음
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    const lastPinned = this.tabs.reduce((n, t, i) => (t.pinned ? i + 1 : n), 0);
    this.tabs.splice(lastPinned, 0, tab);
    this.syncTabOrder();
  },

  /** 서버 정보를 고치면 열린 탭의 이름·색·머리글도 따라간다. 직접 바꾼 탭 이름은 그대로 */
  syncProfiles() {
    for (const t of this.tabs) {
      const old = t.profile, p = old && (old.temp ? Profiles.temps.get(old.id) : State.profiles.find((x) => x.id === old.id));
      if (!p) continue;
      const name = (x) => (t.kind === 'files' ? '🗂 ' : '') + (x.name || x.host);
      if (t.kind === 'files' || t.kind === 'term') {
        if (t.origTitle === name(old)) t.origTitle = name(p);
        if (t.title === name(old)) { t.title = name(p); }
        t.color = p.color;
        t.colorEl.style.background = t.color || 'transparent';
      }
      // 주소는 다시 연결할 때 바뀐다 (지금 연결된 곳은 옛 주소). 접속하면서 묻거나 고친 사용자 이름만 채운다
      for (const x of [t, t.dock && t.dock.panel].flatMap((x) => (x && x.deck ? [...new Set([x, ...x.deck.terms])] : [x]))) {
        if (!x || !x.profile || x.profile.id !== p.id) continue;
        x.profile = { ...x.profile, name: p.name, color: p.color, group: p.group, username: x.loginUser === p.username ? p.username : x.profile.username || p.username };
        const s = x.statusEl || x.status;
        if (x.state === 'open' && x.openLabel) s.textContent = s.title = x.openLabel();
      }
    }
    this.numberTabs();
  },

  async renameTab(tab) {
    const v = await promptText('탭 이름 바꾸기', '이름 (비우면 원래 이름)', tab.title);
    if (v == null) return;
    this.setTitle(tab, v.trim());
  },
  /** 비우면 원래 이름으로 */
  setTitle(tab, name) {
    if (!tab.origTitle) tab.origTitle = tab.title;
    tab.title = name || tab.origTitle;
    if (!name) tab.origTitle = null;
    this.numberTabs();
  },

  /**
   * 여러 탭 한꺼번에 닫기. 고정 탭은 건너뜀(includePinned 가 아니면).
   * 연결된 터미널이 있으면 한 번만 확인.
   */
  async closeTabs(list, { includePinned = false } = {}) {
    const skipped = includePinned ? 0 : list.filter((t) => t.pinned).length;
    list = list.filter((t) => includePinned || !t.pinned);
    if (!list.length) { if (skipped) toast('고정된 탭은 일괄 닫기에서 제외됩니다.', 'info', 1800); return; }
    const live = list.filter((t) => t.kind === 'term' && tabState(t) === 'open').length;
    const pc = list.find((t) => t.kind === 'local' && t.dock.panel); // 실행 중인 내 PC 명령은 따로 확인
    if (pc && !(await pc.dock.panel.okToKill('탭 닫기', '닫기'))) return;
    const files = list.map((t) => (t instanceof FilesTab ? t : t.kind === 'term' && t.dock && t.dock.files)).filter(Boolean), busy = Transfers.stopNote(files);
    if ((live && Settings.get('confirmCloseTerm')) || busy) {
      const note = await Edits.note(files, true);
      const ok = await confirmBox('탭 닫기', `탭 ${list.length}개를 닫습니다${live ? ` (연결된 터미널 ${live}개 포함)` : ''}. 계속할까요?${busy ? '\n\n' + busy : ''}${note ? '\n\n' + note : ''}`, busy ? { ok: '멈추고 닫기', cancel: '계속 전송', danger: true } : { ok: '닫기' });
      if (!ok) { for (const f of files) f.editsTold = false; return; }
    }
    if (!(await Editors.okToClose(list))) { for (const f of files) f.editsTold = false; return; }
    for (const t of list) await this.closeTab(t, { noConfirm: true });
    if (skipped) toast(`고정된 탭 ${skipped}개는 남겨 두었습니다.`, 'info', 1800);
  },

  /** 닫은 탭 정보 저장 (다시 열기용) */
  rememberClosed(tab) {
    const info = this.describe(tab, tab.lastView);
    if (!info) return;
    this.closedStack.push(info);
    if (this.closedStack.length > 20) this.closedStack.shift();
  },

  /** 나중에 같은 모양으로 다시 열 수 있게 적은 것 (편집기처럼 다시 열 수 없는 탭은 null). view: dock.view() */
  describe(tab, view) {
    let info = null;
    if ((tab.kind === 'term' || tab.kind === 'files') && tab.profile) {
      info = { kind: tab.kind, profile: tab.profile, title: tab.title, remoteDir: tab.kind === 'files' ? tab.lastRemote || tab.initialRemote : undefined, cwd: tab.kind === 'term' ? tab.cwd || tab.startCwd : undefined, view };
    } else if (tab.kind === 'tail' && tab.profile) {
      info = { kind: 'tail', profile: tab.profile, title: tab.title, src: { path: tab.path, raw: tab.raw, name: tab.title.replace(/^(📺|📜) /u, '') } };
    } else if (tab.kind === 'scripts' || tab.kind === 'batch' || tab.kind === 'local') info = { kind: tab.kind, title: tab.title, view };
    if (info && tab.origTitle) info.renamed = tab.title;
    if (info && tab.pinned) info.pinned = true;
    return info;
  },

  reopenClosed() {
    const info = this.closedStack.pop();
    if (!info) return toast('다시 열 탭이 없습니다.', 'info', 1500);
    if (info.profile && !(info.profile = info.profile.temp ? Profiles.temps.get(info.profile.id) || info.profile : Profiles.byId(info.profile.id))) return toast('서버 목록에서 삭제되어 다시 열 수 없습니다.', 'error');
    return this.reopen(info);
  },

  /** describe() 로 적은 탭을 다시 연다 */
  reopen(info) {
    const tab = this.reopenTab(info);
    if (!tab) return tab;
    if (info.renamed) this.setTitle(tab, info.renamed);
    if (info.pinned && !tab.pinned) this.togglePin(tab);
    return tab;
  },

  reopenTab(info) {
    if (info.kind === 'scripts') return this.openScripts();
    if (info.kind === 'batch') return this.openBatch();
    if (info.kind === 'local') {
      if (this.tabs.some((t) => t.kind === 'local')) return this.openLocal();
      const t = this.openLocal(), lv = info.view || {};
      if (lv.term) t.whenReady.then(() => { t.dock.toggle(true); if (lv.hostHidden) t.dock.setHost(false); });
      return t;
    }
    const p = info.profile;
    if (info.kind === 'tail') return this.openTail({ ...info.src, profile: p });
    // 닫을 때 보이던 파일/터미널 모양 그대로
    const v = info.view || {};
    let tab;
    if (info.kind === 'term') {
      const cwd = (Array.isArray(v.terms) && v.terms[0]) || info.cwd;
      tab = v.files ? this.openBoth(p, { remoteDir: v.filesDir, cwd }) : this.openTerminal(p, cwd);
    } else {
      tab = this.openFiles(p, { remoteDir: info.remoteDir });
      if (v.term) tab.dock.toggle(true);
    }
    if (v.hostHidden) tab.dock.setHost(false);
    const deck = tab.dock && tab.dock.termRoot && tab.dock.termRoot.deck;
    if (deck && Array.isArray(v.terms)) deck.restore(v.terms.slice(1, 20)); // 함께 열어 두었던 터미널은 고를 때 연결한다
    return tab;
  },

  tabList(e) {
    if (!this.tabs.length) return;
    const r = e.target.getBoundingClientRect();
    showMenu(Math.max(0, r.right - 280), r.bottom + 2, [
      { label: `열린 탭 ${this.tabs.length}개`, header: true },
      ...this.tabs.map((t) => ({
        label: `${t === this.active ? '● ' : '　'}${t.pinned ? '📌 ' : ''}${this.tabLabel(t)}${t.news ? '  · 새 출력' : ''}`,
        action: () => this.activate(t),
      })),
      '-',
      { label: '닫은 탭 다시 열기', key: Keys.label('app.reopenTab'), disabled: !this.closedStack.length, action: () => this.reopenClosed() },
      ...(TabSave.last ? [{ label: `지난번에 열어 둔 탭 ${TabSave.last.tabs.length}개 다시 열기`, action: () => TabSave.restore() }] : []),
      { label: '모두 닫기', action: () => this.closeTabs([...this.tabs]) },
    ]);
  },

  activate(tab) {
    // 왼쪽 서버 목록의 선택도 보고 있는 탭의 서버로
    if (tab.profile) Profiles.follow(tab.profile.id);
    if (this.active === tab) return this.showBtn();
    if (this.split && !this.isVisible(tab)) {
      // 분할 중: 지금 활성인 쪽에 새 탭을 보여줌
      if (this.active === this.split.left) this.split.left = tab; else this.split.right = tab;
    }
    this.active = tab;
    TabSave.touch();
    this.layout();
    this.showBtn();
    $('#welcome').style.display = 'none';
    tab.onShow && tab.onShow();
  },

  /** 탭이 많아 넘칠 때 지금 탭이 탭 줄 안에 보이게 */
  showBtn() { if (this.active) this.active.btn.scrollIntoView({ block: 'nearest', inline: 'nearest' }); },

  updateTab(tab) {
    if (!tab.btn) return;
    // 점은 서버 연결 상태만 뜻한다. 스크립트·일괄 명령·편집기 탭은 연결이 아니므로 점이 없음
    tab.dotEl.className = 'tab-dot ' + (['scripts', 'batch', 'edit'].includes(tab.kind) ? 'hidden' : tabState(tab) || '');
    if (tab.dock) tab.dock.syncView();
    Profiles.syncConn();
    TabSave.touch();
  },

  async closeTab(tab, { noConfirm = false } = {}) {
    if (!this.tabs.includes(tab)) return;
    if (tab.dock) tab.lastView = tab.dock.view(); // 닫으면 패널이 없어지므로 먼저 기억
    if (tab.onClose && !(await tab.onClose(noConfirm))) return;
    this.rememberClosed(tab);
    if (this.broadcast.has(tab)) { this.broadcast.delete(tab); this.setBroadcast([...this.broadcast]); }
    let keep = null;
    if (this.split && (tab === this.split.left || tab === this.split.right)) {
      keep = tab === this.split.left ? this.split.right : this.split.left;
      this.split = null;
    }
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    Profiles.syncConn();
    tab.btn.remove();
    tab.el.remove();
    this.numberTabs();
    if (keep) { this.active = null; this.activate(keep); this.layout(); return; }
    if (this.active === tab) {
      this.active = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activate(next); else { $('#welcome').style.display = ''; Dock.drawBar(); }
    }
  },

  tabMenu(tab, e) {
    const idx = this.tabs.indexOf(tab);
    const sameCount = tab.profile ? this.tabs.filter((t) => t.profile && t.profile.id === tab.profile.id).length : 0;
    const deadCount = this.tabs.filter((t) => tabState(t) === 'closed').length;
    const ssh = tab.profile && Profiles.isSSH(tab.profile);
    const n = this.tabs.length;
    // 자주 쓰는 것부터. 지금 쓸 수 없는 것은 흐리게 두지 않고 뺀다
    showMenu(e.clientX, e.clientY, tidyMenu([
      tab.profile && { label: '같은 연결 새 탭', action: () => this.openServer(tab.profile, !tab.dock ? 'files' : tab.dock.both ? 'both' : tab.dock.visible('term') ? 'term' : 'files') },
      tab.dock && !(tab.dock.visible('files') && !tab.dock.both) && { label: tab.dock.visible('files') ? '🗂 파일 숨기기' : '🗂 파일 보이기', action: () => tab.dock.setVisible('files', !tab.dock.visible('files')) },
      tab.dock && !(tab.dock.visible('term') && !tab.dock.both) && { label: tab.dock.visible('term') ? '⌨ 터미널 숨기기' : '⌨ 터미널 보이기', action: () => tab.dock.setVisible('term', !tab.dock.visible('term')) },
      { label: '탭 이름 바꾸기…', action: () => this.renameTab(tab) },
      { label: tab.pinned ? '📌 고정 해제' : '📌 탭 고정', action: () => this.togglePin(tab) },
      '-',
      { label: ['term', 'files'].includes(tab.kind) && tab.profile && tabState(tab) !== 'closed' ? '⏏ 연결 끊기 (탭 닫기)' : '닫기', key: Keys.label('app.closeTab', !!document.activeElement?.closest('.xterm')), action: () => this.closeTab(tab) },
      n > 1 && { label: '다른 탭 모두 닫기', action: () => this.closeTabs(this.tabs.filter((t) => t !== tab)) },
      deadCount && { label: `연결 끊긴 탭 모두 닫기 (${deadCount})`, action: () => this.closeTabs(this.tabs.filter((t) => tabState(t) === 'closed')) },
      this.closedStack.length && { label: '닫은 탭 다시 열기', key: Keys.label('app.reopenTab'), action: () => this.reopenClosed() },
      '-',
      n > 1 && !(this.split && this.isVisible(tab) && tab === this.split.right) && { label: '◫ 오른쪽에 나란히 보기', action: () => this.splitWith(tab) },
      tab.profile && { label: '◫ 같은 연결로 오른쪽 분할', action: () => this.splitNew(tab) },
      this.split && { label: '좌우 바꾸기', action: () => this.swapSplit() },
      this.split && { label: '분할 해제', action: () => this.unsplit() },
      tab.kind === 'term' && { label: '▶ 저장한 스크립트 실행…', action: () => curTerm(tab).scriptMenu() },
      tab.kind === 'term' && { label: this.broadcast.has(tab) ? '📡 동시 입력에서 빼기' : '📡 동시 입력…', action: () => { const r = tab.btn.getBoundingClientRect(); this.broadcastMenu(tab, r.left, r.bottom); } },
      '-',
      tab.profile && tab.profile.temp && { label: '💾 서버 목록에 저장…', action: () => saveTempProfile(tab.profile) },
      tab.profile && !tab.profile.temp && { label: '서버 편집', action: () => Profiles.edit(Profiles.byId(tab.profile.id)) },
      tab.profile && { label: '주소 복사', action: () => { const p = tab.profile; api.call('clip:write', isCloud(p) ? cloudUrl(p) + (p.bucket ? '/' + p.bucket : '') : `${p.username ? p.username + '@' : ''}${p.host}:${p.port}`); toast('복사됨', 'info', 900); } },
      tab.kind === 'term' && { label: '🔑 이 서버 비밀번호 변경…', action: () => PwChange.open(curTerm(tab), { reason: 'manual' }) },
      ssh && tab.kind === 'term' && { label: '파일 관리자 새 탭으로 열기', action: () => this.openFiles(tab.profile) },
      ssh && tab.kind === 'files' && { label: '터미널 새 탭으로 열기', action: () => this.openTerminal(tab.profile) },
      '-',
      n > 2 && idx < n - 1 && { label: '오른쪽 탭 모두 닫기', action: () => this.closeTabs(this.tabs.slice(idx + 1)) },
      n > 2 && idx > 0 && { label: '왼쪽 탭 모두 닫기', action: () => this.closeTabs(this.tabs.slice(0, idx)) },
      sameCount > 1 && sameCount < n && { label: `같은 서버 탭 모두 닫기 (${sameCount})`, action: () => this.closeTabs(this.tabs.filter((t) => t.profile && t.profile.id === tab.profile.id)) },
      n > 1 && { label: '모두 닫기', action: () => this.closeTabs([...this.tabs]) },
    ]));
  },

  /** 서버 연결. mode: both(터미널+파일 한 탭) | term | files — 안 주면 환경 설정 "서버를 열 때" */
  openServer(profile, mode = Settings.get('openMode')) {
    if (!Profiles.isSSH(profile) || mode === 'files') return this.openFiles(profile);
    return mode === 'term' ? this.openTerminal(profile) : this.openBoth(profile);
  },

  /**
   * 이 서버로 이미 열어 둔 탭 (최근에 본 순서). 로그 보기 탭은 빼고 센다.
   * 주소를 고친 뒤 남아 있는 옛 탭은 다른 서버이므로 주소까지 같아야 한다.
   * 저장한 서버끼리는 주소가 같아도 따로 본다 (이름·비밀번호·시작 명령이 다를 수 있음)
   */
  tabsOf(p) {
    const key = (x) => [x.protocol || 'ssh', String(x.host).toLowerCase(), +x.port || 0, x.username || '', x.bucket || '', x.basePath || ''].join('|');
    return this.tabs.filter((t) => t.profile && (t.kind === 'term' || t.kind === 'files') && key(t.profile) === key(p) && (!p.id || t.profile.id === p.id))
      .sort((a, b) => (b.seen || 0) - (a.seen || 0));
  },

  /** 직접 친 주소로 열어 둔 탭 (비밀번호나 폴더까지 적었으면 새로 연결하려는 것으로 본다) */
  tabAt(a, protocol = a.protocol || 'ssh') {
    if (a.password || (a.path && a.path !== '/')) return null;
    return this.tabsOf({ protocol, host: a.host, port: a.port || defaultPortOf(protocol, a.secure), username: a.username, basePath: a.basePath })[0] || null;
  },

  /** 서버 열기: 열린 탭이 있으면 그 탭으로, 없으면 새로 연결. mode 를 주면 그쪽(파일/터미널)을 켜서 보여 준다 */
  goServer(profile, mode) {
    const tab = this.tabsOf(profile)[0];
    return tab ? this.goTab(tab, mode) : this.openServer(profile, mode);
  },

  /** 열린 탭으로 이동. 끊겨 있으면 바로 다시 연결하고, 이미 보고 있던 탭이면 반짝여서 알려 준다 */
  goTab(tab, mode) {
    const seen = this.isVisible(tab);
    if (this.active === tab) tab.onShow && tab.onShow(); else this.activate(tab);
    this.showBtn();
    const d = tab.dock;
    if (d && (mode === 'files' || mode === 'term') && !d.visible(mode)) d.setVisible(mode, true);
    if (seen) {
      tab.btn.classList.remove('here');
      void tab.btn.offsetWidth; // 연달아 눌러도 처음부터 다시 반짝이게
      tab.btn.classList.add('here');
      clearTimeout(tab.hereTimer);
      tab.hereTimer = setTimeout(() => tab.btn.classList.remove('here'), 1000);
    }
    // 보이는 쪽만 살린다: 숨겨 둔 쪽(터미널을 못 쓰는 계정 등)까지 다시 시도하지 않게
    if (d && d.panel) {
      if (d.bothClosed) d.reconnect();
      else {
        const dead = ['term', 'files'].map((k) => d.visible(k) && d[k]).find((x) => x && x.state === 'closed');
        if (dead) d.reconnect(dead);
      }
    } else if (tab.state === 'closed') tab.reconnect();
    return tab;
  },

  /** 한 탭에 터미널 + 파일. 터미널이 먼저 접속하고 파일은 이어서 (비밀번호를 한 번만 묻고, 틀린 비밀번호를 두 번 보내지 않게) */
  openBoth(profile, { remoteDir, cwd } = {}) {
    const t = this.addTab(new TerminalTab(profile, { cwd }));
    t.dock.startDir = remoteDir;
    t.dock.toggle(true);
    t.focusMain();
    return t;
  },

  openTerminal(profile, cwd) {
    return this.addTab(new TerminalTab(profile, { cwd }));
  },

  /** 원격 로그 실시간 보기 */
  openTail(src) {
    return this.addTab(new TailTab(src));
  },

  openFiles(profile, opts) {
    return this.addTab(new FilesTab(profile, opts));
  },

  /** 💻 내 PC 파일·터미널 (서버 연결 없음) — 하나만 열고 다시 누르면 그 탭으로 */
  openLocal() {
    const ex = this.tabs.find((t) => t.kind === 'local');
    if (ex) return this.activate(ex);
    return this.addTab(new LocalFilesTab());
  },

  openScripts() {
    const ex = this.tabs.find((t) => t.kind === 'scripts');
    if (ex) return this.activate(ex);
    return this.addTab(new ScriptsTab());
  },

  openBatch() {
    const ex = this.tabs.find((t) => t.kind === 'batch');
    if (ex) return this.activate(ex);
    return this.addTab(new BatchTab());
  },

  /** 왼쪽 위 ⋯ 메뉴 */
  menuItems() {
    return [
      { label: '서버 추가', key: Keys.label('app.newServer'), action: () => Profiles.edit(null) },
      { label: '도움말 / 단축키', key: Keys.label('app.help'), action: () => Help.open() },
      '-',
      { label: '📥 다른 프로그램에서 가져오기 (PuTTY · WinSCP · FileZilla)…', action: () => Profiles.importApps() },
      { label: '📥 내보낸 파일(.json)에서 가져오기…', action: () => Profiles.importFile() },
      { label: '📤 서버 목록 내보내기…', action: () => Profiles.exportAll() },
      '-',
      { label: '🔔 지난 알림…', action: () => Notices.open() },
      { label: '기억한 서버 확인 정보…', action: () => Profiles.knownHosts() },
      { label: '⚙ 환경 설정', action: () => Settings.open() },
      { label: '데이터 폴더 열기', action: () => api.call('local:open', State.info.userData) },
      State.info.canRemove && '-',
      State.info.canRemove && { label: 'RemoteManager 제거…', danger: true, action: async () => {
        if (await confirmBox('RemoteManager 제거', '프로그램을 끄고 제거 창을 엽니다. 아직 지워지는 것은 없습니다.\n\n저장한 서버 목록까지 지울지는 그 창에서 고릅니다.\n내 PC 와 서버에 있는 파일은 지우지 않습니다.', { ok: '끄고 제거 창 열기', careful: true })) await api.call('app:remove');
      } },
    ];
  },

  cycle(d) {
    if (!this.tabs.length) return;
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + d + this.tabs.length) % this.tabs.length]);
  },
};

/* ---------- 빠른 연결 ---------- */
async function quickConnect(mode, str, proto) {
  const a = parseAddress(str);
  if (!a) return toast('형식: user@host:port  (예: root@192.168.0.10:22, ftp://user@host, WebDAV 는 https://user@host/폴더)', 'error');
  const protocol = a.protocol || proto || 'ssh';
  const port = a.port || defaultPortOf(protocol, a.secure);
  const open = App.tabAt(a, protocol);
  if (open) {
    $('#profileSearch').value = '';
    Profiles.render();
    return App.goTab(open, mode);
  }
  const prof = await api.call('profiles:temp', {
    protocol, host: a.host, port, username: a.username || '',
    password: a.password, encoding: 'auto', remoteDir: a.path || '',
    ...(protocol === 'webdav' && { secure: a.secure !== false, basePath: a.basePath || '' }),
  });
  Profiles.temps.set(prof.id, prof);
  // 최근 기록 (비밀번호 제외)
  const key = protocol === 'webdav' ? cloudUrl({ ...a, protocol }, a.username) : `${protocol === 'ssh' ? '' : protocol + '://'}${a.username ? a.username + '@' : ''}${a.host}${a.port ? ':' + a.port : ''}`;
  const hist = [key, ...JSON.parse(localStorage.getItem('quickHistory') || '[]').filter((h) => h !== key)].slice(0, 20);
  localStorage.setItem('quickHistory', JSON.stringify(hist));
  $('#profileSearch').value = '';
  Profiles.render();
  App.openServer(prof, mode);
}

async function saveTempProfile(p) {
  const name = await promptText('서버 목록에 저장', '이름', p.name || p.host);
  if (name == null) return;
  try {
    const saved = await api.call('profiles:saveTemp', p.id, { name: name || p.host });
    await Profiles.reload();
    toast('저장했습니다. 그룹·인코딩 등은 이 창에서 설정할 수 있습니다.', 'ok');
    Profiles.edit(Profiles.byId(saved.id));
  } catch (e) { toast(e.message, 'error'); }
}

async function init() {
  Settings.load();
  try {
    State.info = await api.call('app:info');
    State.encodings = State.info.encodings;
    await Profiles.reload();
    // 처음 쓰는 사람에게는 서버의 숨김 파일을 감추고 첫 안내를 보인다. 쓰던 사람의 화면은 그대로
    const known = State.profiles.length > 0;
    if (!localStorage.getItem('hidden_remote')) localStorage.setItem('hidden_remote', known ? 'yes' : 'no');
    if (known && localStorage.getItem('srvTipDone') && !localStorage.getItem('termTipDone')) localStorage.setItem('termTipDone', '1');
  } catch (e) {
    alertBox('초기화 오류', e.message);
  }
  Transfers.init();
  Everywhere.watch();
  Drafts.start();

  $('#btnAddProfile').addEventListener('click', () => Profiles.edit(null));
  $('#btnWelcomeAdd').addEventListener('click', () => Profiles.edit(null));
  $('#btnWelcomeImport').addEventListener('click', () => Profiles.importApps());
  $('#profileSearch').addEventListener('input', () => Profiles.render());
  $('#profileSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); Finder.enter(e.ctrlKey ? 'term' : e.shiftKey ? 'files' : undefined); }
    if (e.key === 'Escape') { e.target.value = ''; Profiles.render(); }
    if (e.key === 'ArrowDown') { const r = $('#profileList .profile'); if (r) { e.preventDefault(); r.focus(); } }
  });
  $('#btnBatch').addEventListener('click', () => App.openBatch());
  $('#btnLocalFiles').addEventListener('click', () => App.openLocal());
  $('#btnWelcomeLocal').addEventListener('click', () => App.openLocal());
  $('#btnScripts').addEventListener('click', () => App.openScripts());
  $('#btnSettings').addEventListener('click', () => Settings.open());
  $('#btnFind').addEventListener('click', () => Everywhere.open('acts'));
  $('#btnNotices').addEventListener('click', () => Notices.open());
  Notices.mark();
  $('#btnTabList').addEventListener('click', (e) => App.tabList(e));
  makeSplitter($('#splitHandle'), {
    cursor: 'col-resize',
    onMove: (_dx, _dy, ev) => {
      if (!App.split) return;
      const r = $('#tabviews').getBoundingClientRect();
      App.split.ratio = Math.min(0.85, Math.max(0.15, (ev.clientX - r.left) / r.width));
      localStorage.setItem('splitRatio', String(App.split.ratio));
      $('#tabviews').style.setProperty('--split', (App.split.ratio * 100).toFixed(2) + '%');
    },
  });
  // 탭 표시줄: 휠로 가로 스크롤, 빈 곳 더블클릭 → 닫은 탭 다시 열기
  $('#tabbar').addEventListener('wheel', (e) => { if (e.deltaY) { e.preventDefault(); $('#tabbar').scrollLeft += e.deltaY; } }, { passive: false });
  $('#tabbar').addEventListener('dblclick', (e) => { if (e.target.id === 'tabbar') App.reopenClosed(); });
  // 프로파일 파일(.json)을 사이드바에 끌어다 놓으면 가져오기
  const side = $('#sidebar');
  side.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); side.classList.add('drop-hover'); } });
  side.addEventListener('dragleave', (e) => { if (!side.contains(e.relatedTarget)) side.classList.remove('drop-hover'); });
  side.addEventListener('drop', (e) => {
    side.classList.remove('drop-hover');
    const f = e.dataTransfer.files[0];
    if (!f) return;
    e.preventDefault(); e.stopPropagation();
    const fp = api.pathForFile(f);
    if (/\.json$/i.test(fp)) return Profiles.importFile(fp);
    if (/\.(xml|ini|reg)$/i.test(fp)) return Profiles.importApps(fp);
    toast('내보낸 파일(.json)이나 sitemanager.xml · WinSCP.ini · .reg 만 가져올 수 있습니다.', 'error', 5000);
  });
  $('#btnHelp').addEventListener('click', () => Help.open());
  $('#btnProfileMenu').addEventListener('click', (e) => {
    const r = e.target.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, App.menuItems());
  });

  // 사이드바 폭 조절
  // 글자 크기에 맞춰 함께 늘어나게 rem 으로 기억한다 (예전에 px 로 저장한 폭은 지금 크기 그대로 옮김)
  const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 13;
  const oldPx = parseInt(localStorage.getItem('sideWidth'), 10);
  $('#sidebar').style.width = (parseFloat(localStorage.getItem('sideWidthRem')) || (oldPx ? oldPx / rem() : 20)) + 'rem';
  makeSplitter($('#splitter-side'), {
    cursor: 'col-resize',
    onMove: (_dx, _dy, ev) => {
      const w = Math.max(180, Math.min(520, ev.clientX));
      $('#sidebar').style.width = w / rem() + 'rem';
      localStorage.setItem('sideWidthRem', String(w / rem()));
    },
  });

  window.addEventListener('resize', () => App.showBtn());

  // 글을 쓰는 칸이 아닌 곳에서 Ctrl+Z / Ctrl+Y 를 누르면 브라우저가 다른 칸(서버 찾기 등)에 쳤던 글자를 되살리고 초점을 옮긴다 → 막는다
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && !e.altKey && ['KeyZ', 'KeyY'].includes(e.code) && !e.target.closest('textarea, input:not([type=checkbox], [type=radio], [type=color])')) e.preventDefault();
  }, true);

  // 전역 단축키
  document.addEventListener('keydown', (e) => {
    if ($('#modalRoot').children.length) return;
    // 터미널 안에서는 Ctrl+N / Ctrl+W 등을 셸(bash)에 넘기고, Shift 를 더한 조합만 앱이 사용 (Keys.match 의 inTerm)
    const inTerm = !!(document.activeElement && document.activeElement.closest('.term-box'));
    // 편집기 안에서는 편집기 단축키가 먼저 (IntelliJ 방식의 Ctrl+W 등)
    if (App.active && App.active.kind === 'edit' && App.active.el.contains(e.target) && App.active.actionOf(e)) return;
    const M = (id) => Keys.match(e, id, inTerm);
    const run = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
    if (M('app.help')) run(() => Help.open());
    else if (M('app.newServer')) run(() => Profiles.edit(null));
    else if (M('app.closeTab')) run(() => App.active && App.closeTab(App.active));
    else if (M('app.prevTab')) run(() => App.cycle(-1));
    else if (M('app.nextTab')) run(() => App.cycle(1));
    else if (e.altKey && !e.ctrlKey && /^Digit[1-9]$/.test(e.code)) {
      const t = App.tabs[parseInt(e.code.slice(5), 10) - 1]; if (t) { e.preventDefault(); App.activate(t); }
    }
    else if (!inTerm && M('app.everywhere')) run(() => Everywhere.open());
    else if (M('app.searchServer')) run(() => $('#profileSearch').focus());
    else if (M('app.reopenTab')) run(() => App.reopenClosed());
    else if (M('app.localFiles')) run(() => App.openLocal());
    else if (M('app.reconnect') && App.active && App.active.reconnect) run(() => (App.active.dock ? App.active.dock.reconnect() : App.active.reconnect()));
    else if (M('app.procs')) run(() => Procs.open());
    else if (M('app.newTerm') && App.active && App.active.dock) run(() => App.active.dock.newTerm());
    // 내 PC 탭: 터미널 두 개를 나란히. 창을 나눠 보는 중이면 터미널을 누르고 있을 때만
    else if (M('app.split') && App.active && App.active.kind === 'local' && App.active.dock.shown && (inTerm || !App.split)) run(() => App.active.dock.panel.toggleSplit());
    else if (M('app.split')) run(() => { if (App.split) App.unsplit(); else if (App.active) App.splitNew(App.active); });
    else if (M('app.togglePanel') && App.active && App.active.dock) run(() => App.active.dock.toggleKey());
  }, true);

  // 기본 드롭 동작(파일을 창에 놓으면 페이지 이동) 방지
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  // 테마/글꼴 변경 → 열린 터미널에 반영
  Settings.onChange(() => {
    for (const t of App.tabs) if (t.applySettings) t.applySettings();
  });
  api.on('auth:used', ({ profileId, label }) => {
    const p = Profiles.byId(profileId);
    toast(`🔑 ${p ? (p.name || p.host) + ' — ' : ''}비밀번호 목록의 "${label}" 로 접속했습니다. 다음에도 이것을 먼저 시도합니다.`, 'ok', 3500);
    Profiles.reload();
  });

  // 처음 접속한 서버의 호스트 키를 기억함 (키 값은 환경 설정 → 보안에서 볼 수 있음). 일괄 명령처럼 한꺼번에 여러 대면 한 번만 알림
  const newKeys = new Map();
  api.on('hostkey:new', ({ hostPort, fingerprint }) => {
    newKeys.set(hostPort, fingerprint);
    if (newKeys.size > 1) return;
    setTimeout(() => {
      const list = [...newKeys.keys()], print = newKeys.get(list[0]);
      newKeys.clear();
      toastActs((list.length === 1
        ? `🔒 처음 접속한 서버를 기억했습니다: ${list[0]}`
        : `🔒 처음 접속한 서버 ${list.length}대를 기억했습니다.`) + '\n다음에 다른 서버로 바뀌어 있으면 접속하기 전에 알려 줍니다.',
      [['확인 정보 보기', () => (list.length > 1 || !print ? Profiles.knownHosts() : alertBox('서버 확인 정보', `${list[0]}\n${print}\n\n서버 관리자가 알려 준 값(지문)과 같으면 맞는 서버입니다. 다르면 연결을 끊고 관리자에게 물어보세요.\n기억한 값은 ⚙ 설정 → 보안 에서 다시 볼 수 있습니다.`))]], 'info', 8000);
    }, 700);
  });
  api.on('notify', (n) => {
    if (n.relink && Profiles.byId(n.relink)) toastActs(n.text, [['⟳ 다시 연결', () => Editors.relink(n.relink)]], 'error', n.ms);
    else toast(n.text, n.type === 'error' ? 'error' : 'ok', n.ms || 4000);
    if (n.refreshFs) { const t = FilesRegistry.get(n.refreshFs); if (t) t.remote.refresh(); }
  });
  TabSave.start();
}

init();
Procs.start();
AutoRefresh.start();
// 창이 열리고 닫힐 때, 창 크기가 바뀔 때 떠 있는 알림의 자리를 다시 잡는다
new MutationObserver(placeToasts).observe($('#modalRoot'), { childList: true });
window.addEventListener('resize', placeToasts);
