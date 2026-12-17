'use strict';
/* 앱 셸: 탭 관리, 전역 단축키, 초기화 */

const App = {
  tabs: [],
  active: null,

  addTab(tab) {
    this.tabs.push(tab);
    tab.btn = el('div.tab', {
      onmousedown: (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(tab); } else if (e.button === 0) this.activate(tab); },
      oncontextmenu: (e) => { e.preventDefault(); this.tabMenu(tab, e); },
      title: tab.title,
    },
    el('span.tab-color', { style: { background: tab.color || 'transparent' } }),
    tab.dotEl = el('span.tab-dot'),
    tab.titleEl = el('span.tab-title', tab.title),
    el('span.tab-close', { title: '닫기 (Ctrl+W)', onmousedown: (e) => { e.stopPropagation(); }, onclick: (e) => { e.stopPropagation(); this.closeTab(tab); } }, '×'));
    $('#tabbar').append(tab.btn);
    $('#tabviews').append(tab.el);
    this.activate(tab);
    this.updateTab(tab);
    return tab;
  },

  activate(tab) {
    if (this.active === tab) return;
    this.active = tab;
    for (const t of this.tabs) {
      t.btn.classList.toggle('active', t === tab);
      t.el.classList.toggle('active', t === tab);
    }
    $('#welcome').style.display = 'none';
    tab.onShow && tab.onShow();
  },

  updateTab(tab) {
    if (!tab.btn) return;
    tab.dotEl.className = 'tab-dot ' + (tab.state || '');
  },

  async closeTab(tab) {
    if (tab.onClose && !(await tab.onClose())) return;
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    tab.btn.remove();
    tab.el.remove();
    if (this.active === tab) {
      this.active = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activate(next); else $('#welcome').style.display = '';
    }
  },

  tabMenu(tab, e) {
    showMenu(e.clientX, e.clientY, [
      tab.profile && { label: '같은 연결 새 탭', action: () => (tab.kind === 'term' ? this.openTerminal(tab.profile) : this.openFiles(tab.profile)) },
      tab.profile && Profiles.isSSH(tab.profile) && tab.kind === 'term' && { label: '파일 관리자 열기', action: () => this.openFiles(tab.profile) },
      tab.profile && Profiles.isSSH(tab.profile) && tab.kind === 'files' && { label: '터미널 열기', action: () => this.openTerminal(tab.profile) },
      tab.profile && !tab.profile.temp && { label: '프로파일 편집', action: () => Profiles.edit(Profiles.byId(tab.profile.id)) },
      tab.profile && tab.profile.temp && { label: '💾 프로파일로 저장…', action: () => saveTempProfile(tab.profile) },
      tab.kind === 'term' && { label: '▶ 스크립트 실행…', action: () => tab.scriptMenu() },
      '-',
      { label: '닫기', key: 'Ctrl+W', action: () => this.closeTab(tab) },
      { label: '다른 탭 모두 닫기', action: async () => { for (const t of [...this.tabs]) if (t !== tab) await this.closeTab(t); } },
    ].filter(Boolean));
  },

  openTerminal(profile) {
    return this.addTab(new TerminalTab(profile));
  },

  openFiles(profile, opts) {
    return this.addTab(new FilesTab(profile, opts));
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
    password: a.password, encoding: 'utf8', remoteDir: a.path || '',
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
  $('#btnScripts').addEventListener('click', () => App.openScripts());
  $('#btnSettings').addEventListener('click', () => Settings.open());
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
  $('#btnProfileMenu').addEventListener('click', (e) => {
    const r = e.target.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, [
      { label: '새 프로파일', key: 'Ctrl+N', action: () => Profiles.edit(null) },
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
    const k = e.key.toLowerCase();
    // 터미널 안에서는 Ctrl+N / Ctrl+W 등을 셸(bash)에 넘기고, Ctrl+Shift 조합만 앱이 사용
    const inTerm = !!(document.activeElement && document.activeElement.closest('.term-box'));
    if (e.ctrlKey && k === 'n' && (e.shiftKey || !inTerm)) { e.preventDefault(); Profiles.edit(null); }
    else if (e.ctrlKey && k === 'w' && (e.shiftKey || !inTerm)) { e.preventDefault(); if (App.active) App.closeTab(App.active); }
    else if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); App.cycle(e.shiftKey ? -1 : 1); }
    else if (e.ctrlKey && e.key === 'PageDown') { e.preventDefault(); App.cycle(1); }
    else if (e.ctrlKey && e.key === 'PageUp') { e.preventDefault(); App.cycle(-1); }
    else if (e.altKey && !e.ctrlKey && /^[1-9]$/.test(e.key)) {
      const t = App.tabs[parseInt(e.key, 10) - 1]; if (t) { e.preventDefault(); App.activate(t); }
    }
    else if (e.ctrlKey && e.shiftKey && k === 'p') { e.preventDefault(); $('#profileSearch').focus(); }
    else if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote') && App.active && App.active.kind === 'files' && App.active.isSSH) { e.preventDefault(); e.stopPropagation(); App.active.toggleTerm(); }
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
