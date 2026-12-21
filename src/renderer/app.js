'use strict';
/* 앱 셸: 탭 관리, 전역 단축키, 초기화 */

const App = {
  tabs: [],
  active: null,
  closedStack: [], // 닫은 탭 다시 열기 (Ctrl+Shift+T)
  split: null,      // 좌우 분할: { left, right, ratio }
  broadcast: new Set(), // 동시 입력 중인 터미널 탭

  addTab(tab, { activate = true } = {}) {
    this.tabs.push(tab);
    tab.btn = el('div.tab', {
      draggable: true,
      onmousedown: (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(tab); } else if (e.button === 0) this.activate(tab); },
      oncontextmenu: (e) => { e.preventDefault(); this.tabMenu(tab, e); },
      title: tab.title,
    },
    el('span.tab-color', { style: { background: tab.color || 'transparent' } }),
    tab.dotEl = el('span.tab-dot'),
    tab.titleEl = el('span.tab-title', tab.title),
    tab.pinEl = el('span.tab-pin', { title: '고정된 탭 (일괄 닫기에서 제외). 우클릭 → 고정 해제' }, '📌'),
    el('span.tab-close', { title: '닫기 (Ctrl+W)', onmousedown: (e) => { e.stopPropagation(); }, onclick: (e) => { e.stopPropagation(); this.closeTab(tab); } }, '×'));
    this.setupDrag(tab);
    $('#tabbar').append(tab.btn);
    $('#tabviews').append(tab.el);
    // 분할 화면에서 패널 안을 클릭하면 그쪽이 활성 탭
    tab.el.addEventListener('mousedown', () => { if (this.split && this.active !== tab && this.isVisible(tab)) this.focusTab(tab); }, true);
    if (activate) this.activate(tab);
    this.updateTab(tab);
    return tab;
  },

  /* ---------- 좌우 분할 ---------- */
  isVisible(tab) { return this.split ? tab === this.split.left || tab === this.split.right : tab === this.active; },

  /** 분할 상태에서 보이는 탭끼리 포커스만 옮김 */
  focusTab(tab) {
    this.active = tab;
    this.layout();
  },

  layout() {
    const sp = this.split;
    const tv = $('#tabviews');
    tv.classList.toggle('split', !!sp);
    if (sp) tv.style.setProperty('--split', (sp.ratio * 100).toFixed(2) + '%');
    for (const t of this.tabs) {
      const vis = this.isVisible(t);
      t.el.classList.toggle('active', vis);
      t.el.classList.toggle('split-l', !!sp && t === sp.left);
      t.el.classList.toggle('split-r', !!sp && t === sp.right);
      t.el.classList.toggle('split-focus', !!sp && t === this.active);
      t.btn.classList.toggle('active', t === this.active);
      t.btn.classList.toggle('visible', !!sp && vis && t !== this.active);
      t.btn.classList.toggle('in-split', !!sp && vis);
    }
    $('#splitHandle').classList.toggle('hidden', !sp);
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
    const terms = this.tabs.filter((t) => t.kind === 'term' && t.state === 'open');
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

  async renameTab(tab) {
    const v = await promptText('탭 이름 바꾸기', '이름 (비우면 원래 이름)', tab.title);
    if (v == null) return;
    if (!tab.origTitle) tab.origTitle = tab.title;
    tab.title = v.trim() || tab.origTitle;
    tab.titleEl.textContent = tab.title;
    tab.btn.title = tab.title;
  },

  /**
   * 여러 탭 한꺼번에 닫기. 고정 탭은 건너뜀(includePinned 가 아니면).
   * 연결된 터미널이 있으면 한 번만 확인.
   */
  async closeTabs(list, { includePinned = false } = {}) {
    const skipped = includePinned ? 0 : list.filter((t) => t.pinned).length;
    list = list.filter((t) => includePinned || !t.pinned);
    if (!list.length) { if (skipped) toast('고정된 탭은 일괄 닫기에서 제외됩니다.', 'info', 1800); return; }
    const live = list.filter((t) => t.kind === 'term' && t.state === 'open').length;
    if (live && Settings.get('confirmCloseTerm')) {
      const ok = await confirmBox('탭 닫기', `탭 ${list.length}개를 닫습니다${live ? ` (연결된 터미널 ${live}개 포함)` : ''}. 계속할까요?`, { ok: '닫기' });
      if (!ok) return;
    }
    for (const t of list) await this.closeTab(t, { noConfirm: true });
    if (skipped) toast(`고정된 탭 ${skipped}개는 남겨 두었습니다.`, 'info', 1800);
  },

  /** 닫은 탭 정보 저장 (다시 열기용) */
  rememberClosed(tab) {
    let info = null;
    if ((tab.kind === 'term' || tab.kind === 'files') && tab.profile) {
      info = { kind: tab.kind, profile: tab.profile, title: tab.title, remoteDir: tab.kind === 'files' ? tab.lastRemote : undefined };
    } else if (tab.kind === 'tail' && tab.profile) {
      info = { kind: 'tail', profile: tab.profile, title: tab.title, src: { path: tab.path, raw: tab.raw, name: tab.title.replace(/^📜 /, '') } };
    } else if (tab.kind === 'scripts' || tab.kind === 'batch' || tab.kind === 'local') info = { kind: tab.kind, title: tab.title };
    if (!info) return;
    this.closedStack.push(info);
    if (this.closedStack.length > 20) this.closedStack.shift();
  },

  reopenClosed() {
    const info = this.closedStack.pop();
    if (!info) return toast('다시 열 탭이 없습니다.', 'info', 1500);
    if (info.kind === 'scripts') return this.openScripts();
    if (info.kind === 'batch') return this.openBatch();
    if (info.kind === 'local') return this.openLocal();
    const p = (info.profile.temp ? Profiles.temps.get(info.profile.id) || info.profile : Profiles.byId(info.profile.id));
    if (!p) return toast('프로파일이 삭제되어 다시 열 수 없습니다.', 'error');
    if (info.kind === 'tail') return this.openTail({ ...info.src, profile: p });
    if (info.kind === 'term') this.openTerminal(p);
    else this.openFiles(p, { remoteDir: info.remoteDir });
  },

  tabList(e) {
    if (!this.tabs.length) return;
    const r = e.target.getBoundingClientRect();
    showMenu(Math.max(0, r.right - 280), r.bottom + 2, [
      { label: `열린 탭 ${this.tabs.length}개`, header: true },
      ...this.tabs.map((t) => ({
        label: `${t === this.active ? '● ' : '　'}${t.pinned ? '📌 ' : ''}${t.title}`,
        action: () => { this.activate(t); t.btn.scrollIntoView({ inline: 'nearest' }); },
      })),
      '-',
      { label: '닫은 탭 다시 열기', key: Keys.label('app.reopenTab'), disabled: !this.closedStack.length, action: () => this.reopenClosed() },
      { label: '모두 닫기', action: () => this.closeTabs([...this.tabs]) },
    ]);
  },

  activate(tab) {
    if (this.active === tab) return;
    if (this.split && !this.isVisible(tab)) {
      // 분할 중: 지금 활성인 쪽에 새 탭을 보여줌
      if (this.active === this.split.left) this.split.left = tab; else this.split.right = tab;
    }
    this.active = tab;
    this.layout();
    $('#welcome').style.display = 'none';
    tab.onShow && tab.onShow();
  },

  updateTab(tab) {
    if (!tab.btn) return;
    tab.dotEl.className = 'tab-dot ' + (tab.state || '');
  },

  async closeTab(tab, { noConfirm = false } = {}) {
    if (!this.tabs.includes(tab)) return;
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
    tab.btn.remove();
    tab.el.remove();
    if (keep) { this.active = null; this.activate(keep); this.layout(); return; }
    if (this.active === tab) {
      this.active = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activate(next); else $('#welcome').style.display = '';
    }
  },

  tabMenu(tab, e) {
    const idx = this.tabs.indexOf(tab);
    const sameCount = tab.profile ? this.tabs.filter((t) => t.profile && t.profile.id === tab.profile.id).length : 0;
    const deadCount = this.tabs.filter((t) => t.state === 'closed').length;
    showMenu(e.clientX, e.clientY, [
      tab.profile && { label: '같은 연결 새 탭', action: () => (tab.kind === 'term' ? this.openTerminal(tab.profile) : this.openFiles(tab.profile)) },
      tab.kind === 'term' && { label: tab.filesShown ? '🗂 파일 관리자 패널 숨기기' : '🗂 파일 관리자 패널 붙이기', key: Keys.label('app.togglePanel'), action: () => tab.toggleFiles() },
      tab.kind === 'term' && { label: '🔑 이 서버 비밀번호 변경…', action: () => PwChange.open(tab, { reason: 'manual' }) },
      tab.kind === 'files' && tab.isSSH && { label: tab.termShown ? '⌨ 터미널 패널 숨기기' : '⌨ 터미널 패널 붙이기', key: Keys.label('app.togglePanel'), action: () => tab.toggleTerm() },
      tab.profile && Profiles.isSSH(tab.profile) && tab.kind === 'term' && { label: '파일 관리자 새 탭으로 열기', action: () => this.openFiles(tab.profile) },
      tab.profile && Profiles.isSSH(tab.profile) && tab.kind === 'files' && { label: '터미널 열기', action: () => this.openTerminal(tab.profile) },
      tab.profile && !tab.profile.temp && { label: '프로파일 편집', action: () => Profiles.edit(Profiles.byId(tab.profile.id)) },
      tab.profile && tab.profile.temp && { label: '💾 프로파일로 저장…', action: () => saveTempProfile(tab.profile) },
      tab.kind === 'term' && { label: '▶ 스크립트 실행…', action: () => tab.scriptMenu() },
      '-',
      tab.profile && { label: '⫿ 같은 연결로 오른쪽 분할', action: () => this.splitNew(tab) },
      this.tabs.length > 1 && !(this.split && this.isVisible(tab) && tab === this.split.right) && { label: '⫿ 오른쪽에 나란히 보기', action: () => this.splitWith(tab) },
      this.split && { label: '좌우 바꾸기', action: () => this.swapSplit() },
      this.split && { label: '분할 해제', action: () => this.unsplit() },
      tab.kind === 'term' && { label: this.broadcast.has(tab) ? '📡 동시 입력에서 빼기' : '📡 동시 입력…', action: () => { const r = tab.btn.getBoundingClientRect(); this.broadcastMenu(tab, r.left, r.bottom); } },
      tab.profile && { label: '주소 복사', action: () => { const p = tab.profile; api.call('clip:write', `${p.username ? p.username + '@' : ''}${p.host}:${p.port}`); toast('복사됨', 'info', 900); } },
      '-',
      { label: tab.pinned ? '📌 고정 해제' : '📌 탭 고정', action: () => this.togglePin(tab) },
      { label: '탭 이름 바꾸기…', action: () => this.renameTab(tab) },
      '-',
      { label: '닫기', key: Keys.label('app.closeTab'), action: () => this.closeTab(tab) },
      { label: '다른 탭 모두 닫기', disabled: this.tabs.length < 2, action: () => this.closeTabs(this.tabs.filter((t) => t !== tab)) },
      { label: '오른쪽 탭 모두 닫기', disabled: idx === this.tabs.length - 1, action: () => this.closeTabs(this.tabs.slice(idx + 1)) },
      { label: '왼쪽 탭 모두 닫기', disabled: idx === 0, action: () => this.closeTabs(this.tabs.slice(0, idx)) },
      tab.profile && { label: `같은 서버 탭 모두 닫기 (${sameCount})`, disabled: sameCount < 2, action: () => this.closeTabs(this.tabs.filter((t) => t.profile && t.profile.id === tab.profile.id)) },
      { label: `연결 끊긴 탭 모두 닫기 (${deadCount})`, disabled: !deadCount, action: () => this.closeTabs(this.tabs.filter((t) => t.state === 'closed')) },
      { label: '모두 닫기', action: () => this.closeTabs([...this.tabs]) },
      '-',
      { label: '닫은 탭 다시 열기', key: Keys.label('app.reopenTab'), disabled: !this.closedStack.length, action: () => this.reopenClosed() },
    ].filter(Boolean));
  },

  openTerminal(profile) {
    return this.addTab(new TerminalTab(profile));
  },

  /** 원격 로그 실시간 보기 */
  openTail(src) {
    return this.addTab(new TailTab(src));
  },

  openFiles(profile, opts) {
    return this.addTab(new FilesTab(profile, opts));
  },

  /** 💻 내 PC 파일 (서버 연결 없음) — 하나만 열고 다시 누르면 그 탭으로 */
  openLocal() {
    const ex = this.tabs.find((t) => t.kind === 'local');
    if (ex) return this.activate(ex);
    return this.addTab(new LocalFilesTab());
  },

  openScripts() {
    const ex = this.tabs.find((t) => t.kind === 'scripts');
    if (ex) return this.activate(ex);
    this.addTab(new ScriptsTab());
  },

  openBatch() {
    const ex = this.tabs.find((t) => t.kind === 'batch');
    if (ex) return this.activate(ex);
    this.addTab(new BatchTab());
  },

  cycle(d) {
    if (!this.tabs.length) return;
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + d + this.tabs.length) % this.tabs.length]);
  },
};

/* ---------- 빠른 연결 ---------- */
async function quickConnect(mode) {
  const input = $('#quickConnect');
  const a = parseAddress(input.value);
  if (!a) { toast('형식: user@host:port  (예: root@192.168.0.10:22, ftp://user@host)', 'error'); input.focus(); return; }
  const protocol = a.protocol || $('#quickProto').value;
  const prof = await api.call('profiles:temp', {
    protocol, host: a.host, port: a.port || (protocol === 'ssh' ? 22 : 21), username: a.username || '',
    password: a.password, encoding: 'auto', remoteDir: a.path || '',
  });
  Profiles.temps.set(prof.id, prof);
  // 최근 기록 (비밀번호 제외)
  const key = `${protocol === 'ssh' ? '' : protocol + '://'}${a.username ? a.username + '@' : ''}${a.host}${a.port ? ':' + a.port : ''}`;
  const hist = [key, ...JSON.parse(localStorage.getItem('quickHistory') || '[]').filter((h) => h !== key)].slice(0, 20);
  localStorage.setItem('quickHistory', JSON.stringify(hist));
  renderQuickHistory();
  input.value = '';
  const ssh = protocol === 'ssh';
  if (!ssh || mode === 'files') App.openFiles(prof);
  else if (mode === 'both') { App.openTerminal(prof); App.openFiles(prof); }
  else App.openTerminal(prof);
}

function renderQuickHistory() {
  const dl = $('#quickHistory');
  dl.innerHTML = '';
  for (const h of JSON.parse(localStorage.getItem('quickHistory') || '[]')) dl.append(el('option', { value: h }));
}

async function saveTempProfile(p) {
  const name = await promptText('프로파일로 저장', '이름', p.name || p.host);
  if (name == null) return;
  try {
    const saved = await api.call('profiles:saveTemp', p.id, { name: name || p.host });
    await Profiles.reload();
    toast('저장했습니다. 프로파일 편집에서 그룹/인코딩 등을 설정할 수 있습니다.', 'ok');
    Profiles.edit(Profiles.byId(saved.id));
  } catch (e) { toast(e.message, 'error'); }
}

async function init() {
  Settings.load();
  try {
    State.info = await api.call('app:info');
    State.encodings = State.info.encodings;
    await Profiles.reload();
  } catch (e) {
    alertBox('초기화 오류', e.message);
  }
  Transfers.init();

  $('#btnAddProfile').addEventListener('click', () => Profiles.edit(null));
  $('#btnWelcomeAdd').addEventListener('click', () => Profiles.edit(null));
  $('#profileSearch').addEventListener('input', () => Profiles.render());
  $('#profileSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('#profileList .profile'); if (first) Profiles.connectDefault(Profiles.byId(first.dataset.id)); }
    if (e.key === 'Escape') { e.target.value = ''; Profiles.render(); }
  });
  $('#btnBatch').addEventListener('click', () => App.openBatch());
  $('#btnLocalFiles').addEventListener('click', () => App.openLocal());
  $('#btnWelcomeLocal').addEventListener('click', () => App.openLocal());
  $('#btnScripts').addEventListener('click', () => App.openScripts());
  $('#btnSettings').addEventListener('click', () => Settings.open());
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
  $('#btnProfileIO').addEventListener('click', (e) => {
    const r = e.target.getBoundingClientRect();
    showMenu(r.left, r.top - 4 - 3 * 30, [
      { label: '📤 프로파일 내보내기…', action: () => Profiles.exportAll() },
      { label: '📥 프로파일 가져오기…', action: () => Profiles.importFile() },
      '-',
      { label: '📜 스크립트 내보내기/가져오기는 스크립트 탭에서', action: () => App.openScripts() },
    ]);
  });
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
    if (!/\.json$/i.test(fp)) return toast('프로파일 파일(.json)만 가져올 수 있습니다.', 'error');
    Profiles.importFile(fp);
  });
  $('#quickConnect').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); quickConnect(e.ctrlKey ? 'both' : e.shiftKey ? 'files' : 'term'); }
    if (e.key === 'Escape') e.target.value = '';
  });
  renderQuickHistory();
  $('#btnLocalOnly').addEventListener('click', () => Profiles.knownHosts());
  $('#btnHelp').addEventListener('click', () => Help.open());
  $('#btnProfileMenu').addEventListener('click', (e) => {
    const r = e.target.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, [
      { label: '서버 추가', key: Keys.label('app.newServer'), action: () => Profiles.edit(null) },
      { label: '❔ 도움말 / 단축키', key: Keys.label('app.help'), action: () => Help.open() },
      '-',
      { label: '📥 프로파일 가져오기…', action: () => Profiles.importFile() },
      { label: '📤 프로파일 내보내기…', action: () => Profiles.exportAll() },
      '-',
      { label: '신뢰하는 호스트 키 관리', action: () => Profiles.knownHosts() },
      { label: '⚙ 환경 설정', action: () => Settings.open() },
      { label: '데이터 폴더 열기', action: () => api.call('local:open', State.info.userData) },
    ]);
  });

  // 사이드바 폭 조절
  const sw = parseInt(localStorage.getItem('sideWidth') || '260', 10);
  $('#sidebar').style.width = sw + 'px';
  makeSplitter($('#splitter-side'), {
    cursor: 'col-resize',
    onMove: (_dx, _dy, ev) => {
      const w = Math.max(180, Math.min(520, ev.clientX));
      $('#sidebar').style.width = w + 'px';
      localStorage.setItem('sideWidth', String(w));
    },
  });

  // 전역 단축키
  document.addEventListener('keydown', (e) => {
    if ($('#modalRoot').children.length) return;
    // 터미널 안에서는 Ctrl+N / Ctrl+W 등을 셸(bash)에 넘기고, Shift 를 더한 조합만 앱이 사용 (Keys.match 의 inTerm)
    const inTerm = !!(document.activeElement && document.activeElement.closest('.term-box'));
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
    else if (M('app.searchServer')) run(() => $('#profileSearch').focus());
    else if (M('app.reopenTab')) run(() => App.reopenClosed());
    else if (M('app.localFiles')) run(() => App.openLocal());
    else if (M('app.reconnect') && App.active && App.active.reconnect) run(() => App.active.reconnect());
    else if (M('app.split')) run(() => { if (App.split) App.unsplit(); else if (App.active) App.splitNew(App.active); });
    else if (M('app.togglePanel') && App.active && App.active.kind === 'files' && App.active.isSSH) run(() => App.active.toggleTerm());
    else if (M('app.togglePanel') && App.active && App.active.kind === 'term') run(() => App.active.toggleFiles());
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

  api.on('notify', (n) => {
    toast(n.text, n.type === 'error' ? 'error' : 'ok', 4000);
    if (n.refreshFs) { const t = FilesRegistry.get(n.refreshFs); if (t) t.remote.refresh(); }
  });
}

init();
