'use strict';
/* 프로파일 목록(사이드바) + 편집 대화상자 + 가져오기/내보내기 */

const Profiles = {
  collapsed: new Set(JSON.parse(localStorage.getItem('collapsedGroups') || '[]')),

  async reload() {
    State.profiles = await api.call('profiles:list');
    App.syncProfiles(); // 열린 탭의 이름·색
    this.render();
  },

  temps: new Map(), // 빠른 연결 임시 프로파일

  byId(id) { return State.profiles.find((p) => p.id === id) || this.temps.get(id); },

  /** 비밀번호 여러 개(목록) 자동 시도 방식이고 목록이 있으면 true */
  usesList(p) { return p.pwMode === 'multi' && (p.pwList || []).length > 0; },

  /** 어느 서버인지: "운영 웹서버 · test@10.0.0.5". 이름이 주소와 같으면 주소만 */
  who(p, user = p.username) {
    const addr = p.protocol === 's3' ? p.bucket || p.host : (user ? user + '@' : '') + p.host; // 액세스 키는 화면에 늘 띄워 두지 않는다
    return !p.name || p.name === p.host || p.name === addr || p.name === `${addr}:${p.port}` ? addr : `${p.name} · ${addr}`;
  },

  isSSH(p) { return !p.protocol || p.protocol === 'ssh'; },

  protoLabel(p) { return { ssh: 'SSH', ftp: 'FTP', ftps: 'FTPS', s3: 'S3', webdav: 'WebDAV' }[p.protocol || 'ssh']; },

  /** 이름을 짓지 않은 서버의 이름 */
  autoName(p) { return p.protocol === 's3' ? p.bucket || p.host : (p.username ? p.username + '@' : '') + p.host; },
  /** 어디에 접속하는지 한 줄로: 사용자@주소:포트, WebDAV 는 …/폴더, S3 는 주소/버킷 */
  fullAddr(p) {
    const port = isCloud(p) && (!+p.port || +p.port === defaultPortOf(p.protocol, p.secure)) ? '' : ':' + p.port;
    if (p.protocol === 's3') return `${p.host}${port}${p.bucket ? '/' + p.bucket : ''}`;
    return `${p.username ? p.username + '@' : ''}${p.host}${port}${p.protocol === 'webdav' ? p.basePath || '' : ''}`;
  },
  /** 로그인 칸의 이름 */
  loginLabels(p) { return p.protocol === 's3' ? { user: '액세스 키', userObj: '액세스 키를', pw: '비밀 키' } : { user: '사용자 이름', userObj: '사용자 이름을', pw: '비밀번호' }; },

  render() {
    const raw = $('#profileSearch').value.trim();
    const q = raw.toLowerCase();
    const list = $('#profileList');
    list.innerHTML = '';
    const items = State.profiles.filter((p) => !q ||
      [p.name, p.host, p.group, p.username, p.bucket, p.basePath].some((s) => (s || '').toLowerCase().includes(q)));
    // 주소를 치면 맨 위에 "바로 연결", 전에 바로 연결한 주소도 함께
    const addr = Finder.address(raw);
    if (addr) list.append(this.renderQuick(raw, addr));
    if (q) for (const h of Finder.history(q).filter((h) => h.toLowerCase() !== q)) list.append(this.renderQuick(h, parseAddress(h), true));
    const groups = this.grouped(items);
    for (const [g, ps] of groups) {
      const collapsed = this.collapsed.has(g) && !q;
      if (g || groups.length > 1) {
        list.append(el('div.group-head', {
          onclick: () => {
            if (this.collapsed.has(g)) this.collapsed.delete(g); else this.collapsed.add(g);
            localStorage.setItem('collapsedGroups', JSON.stringify([...this.collapsed]));
            this.render();
          },
          oncontextmenu: (e) => { e.preventDefault(); if (g) this.groupMenu(g, e.clientX, e.clientY); },
          title: g ? '우클릭: 그룹 이름 바꾸기' : '',
        }, el('span.caret', collapsed ? '▸' : '▾'), g || '(그룹 없음)', el('span.count', String(ps.length))));
      }
      if (collapsed) continue;
      for (const p of ps) list.append(this.renderItem(p));
    }
    if (!State.profiles.length && !q) {
      list.append(el('div.empty', '등록된 서버가 없습니다.', el('br'),
        el('button.btn.small', { style: { marginTop: '8px' }, onclick: () => this.edit(null) }, '＋ 서버 추가')));
    } else if (q && !list.childElementCount) {
      const act = Everywhere.has(raw); // 서버 칸에 기능 이름을 친 것
      if (act) list.append(el('button.btn.small.find-acts', { type: 'button', onclick: () => { $('#profileSearch').value = ''; this.render(); Everywhere.open('acts', raw); } }, `🔍 기능에서 "${raw}" 찾기`));
      list.append(el('div.empty', '맞는 서버가 없습니다.', el('div.small', { style: { marginTop: '6px' } }, '바로 연결하려면 사용자@주소 로 입력하세요.', el('br'), '예) root@192.168.0.10')));
    }
    // 고른 서버는 [연결] 버튼이 늘 보인다. 고른 적이 없으면 맨 위 서버
    if (!q) {
      const rows = [...list.querySelectorAll('.profile[data-id]')];
      const on = rows.find((r) => r.dataset.id === this.selId) || (this.byId(this.selId) ? null : rows[0]);
      if (on) on.classList.add('selected');
    }
    // Enter 를 누르면 연결될 줄 표시
    const target = q && Finder.target(raw);
    if (target) { target.classList.add('enter-target'); target.append(el('span.enter-hint', 'Enter')); }
    this.syncConn();
    const n = State.profiles.length;
    for (const id of ['#btnWelcomeAdd', '#btnWelcomeImport', '#welcomeStepAdd']) $(id).style.display = n ? 'none' : '';
    for (const id of ['#btnBatch', '#btnScripts']) $(id).classList.toggle('hidden', !n); // 서버가 있어야 쓸 수 있는 것
    this.renderHome();
  },

  /** 그룹별로 묶어 왼쪽 목록과 같은 순서로: [[그룹 이름, 서버들], …]. 그룹 없는 서버('')는 맨 뒤 */
  grouped(items) {
    const m = new Map();
    for (const p of items) { const g = p.group || ''; if (!m.has(g)) m.set(g, []); m.get(g).push(p); }
    return [...m].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'ko')));
  },

  inGroup(g) { return State.profiles.filter((p) => (p.group || '') === g); },

  groupMenu(g, x, y) {
    showMenu(x, y, [
      { label: '그룹 이름 바꾸기…', action: () => this.renameGroup(g) },
      { label: `📤 "${g}" 그룹 내보내기…`, action: () => this.exportAll(this.inGroup(g).map((p) => p.id)) },
    ]);
  },

  async renameGroup(g) {
    const to = ((await promptText('그룹 이름 바꾸기', `${g} →`, g)) || '').trim();
    if (!to || to === g) return;
    const n = this.inGroup(to).length;
    if (n && !(await confirmBox('그룹 합치기', `"${to}" 그룹이 이미 있습니다 (서버 ${n}개). 두 그룹을 합칠까요?`, { ok: '합치기' }))) return;
    try {
      for (const p of this.inGroup(g)) await api.call('profiles:save', { id: p.id, group: to });
      if (this.collapsed.delete(g) && !n) this.collapsed.add(to);
      localStorage.setItem('collapsedGroups', JSON.stringify([...this.collapsed]));
    } catch (e) { toast('그룹 이름을 바꾸지 못했습니다: ' + e.message, 'error', 5000); }
    await this.reload();
  },

  /** 새 서버의 기본 색: 같은 그룹이면 그 그룹의 색, 새 그룹이면 아직 안 쓴 색 */
  COLORS: ['#e5534b', '#3fb950', '#e3a008', '#a371f7', '#2bb3a3', '#e06fae', '#f0883e', '#8b98a9'],
  groupColor(g) {
    if (!g) return '#5b8def';
    const same = this.inGroup(g).map((p) => p.color || '#5b8def');
    if (same.length) return same.sort((a, b) => same.filter((c) => c === b).length - same.filter((c) => c === a).length)[0];
    const used = new Set(State.profiles.map((p) => p.color));
    return this.COLORS.find((c) => !used.has(c)) || this.COLORS[new Set(State.profiles.map((p) => p.group).filter(Boolean)).size % this.COLORS.length];
  },

  /** 열린 탭이 없을 때 가운데 화면: 최근에 쓴 서버 몇 개를 [연결] 버튼과 함께 */
  HOME_MAX: 5,
  renderHome() {
    const n = State.profiles.length, max = this.HOME_MAX;
    $('#welcomeHave').textContent = !n ? '' : n > max ? `최근 서버 — 저장한 ${n}개는 왼쪽 목록에 있습니다` : `저장한 서버 ${n}개`;
    const ids = this.recent();
    const at = (p) => { const i = ids.indexOf(p.id); return i < 0 ? ids.length : i; };
    const list = [...State.profiles].sort((a, b) => at(a) - at(b)).slice(0, max); // 쓴 적이 없는 서버는 목록 순서대로
    $('#welcomeServers').replaceChildren(...list.map((p, i) => el('div.home-srv', { dataset: { id: p.id }, ondblclick: () => this.connectDefault(p) },
      el('span.dot', { style: { background: p.color || '#5b8def' } }),
      el('div.pinfo', el('div.pname', p.name || p.host), el('div.psub', this.addrOf(p))),
      el('button.btn' + (i || TabSave.last ? '' : '.primary'), { type: 'button', onclick: () => this.connectDefault(p), ondblclick: (e) => e.stopPropagation() }, '연결'))));
  },
  recent() { try { return JSON.parse(localStorage.getItem('recentServers')) || []; } catch (_) { return []; } },
  /** 서버를 열 때마다 맨 앞에 기억 */
  used(p) {
    if (!p || p.temp || !this.byId(p.id)) return;
    localStorage.setItem('recentServers', JSON.stringify([p.id, ...this.recent().filter((id) => id !== p.id)].slice(0, 20)));
    this.renderHome();
  },

  /** ↑↓ 로 위아래 서버로 */
  arrow(e) {
    const d = { ArrowUp: -1, ArrowDown: 1 }[e.key], rows = d ? [...document.querySelectorAll('#profileList .profile')] : [], to = rows[rows.indexOf(e.currentTarget) + d];
    if (!d || e.target !== e.currentTarget) return;
    e.preventDefault();
    if (to) to.focus();
  },

  selId: localStorage.getItem('selServer'),
  select(id) {
    this.selId = id;
    localStorage.setItem('selServer', id);
    for (const r of document.querySelectorAll('#profileList .profile[data-id]')) r.classList.toggle('selected', r.dataset.id === id);
  },

  /** 보고 있는 탭의 서버를 목록에서도 고른다. 목록에 없는 바로 연결은 그대로 둔다 */
  follow(id) {
    if (!this.byId(id)) return;
    this.select(id);
    const row = document.querySelector('#profileList .profile.selected');
    if (row) row.scrollIntoView({ block: 'nearest' });
  },

  /** 이름 옆·아래에 붙는 주소. 이름에 이미 나온 부분은 빼고 보여 준다 */
  addrOf(p) {
    const name = p.name || p.host, user = p.username ? p.username + '@' : '';
    if (isCloud(p)) {
      const full = this.fullAddr(p), auto = this.autoName(p);
      if (p.protocol === 's3') return name === p.bucket ? this.fullAddr({ ...p, bucket: '' }) : name === p.host ? '모든 버킷' : full;
      return name !== auto ? full : full.slice(auto.length) || cloudUrl(p).split('://')[0];
    }
    if (name === user + p.host) return `포트 ${p.port}`;
    if (name === p.host) return `${p.username ? p.username + ' · ' : ''}포트 ${p.port}`;
    return `${user}${p.host}:${p.port}`;
  },

  /** 저장하지 않고 바로 연결하는 줄 */
  renderQuick(text, a, old) {
    const go = (mode) => quickConnect(mode, text, sel ? sel.value : undefined);
    const sel = a.protocol ? null : el('select', { title: '연결 방식', onclick: (e) => e.stopPropagation() },
      [['ssh', 'SSH'], ['ftp', 'FTP'], ['ftps', 'FTPS']].map(([v, l]) => el('option', { value: v }, l)));
    if (sel) sel.value = a.port === 21 ? 'ftp' : 'ssh';
    const sub = el('div.psub');
    const drawSub = () => { sub.textContent = App.tabAt(a, a.protocol || sel.value) ? '열린 탭으로 이동' : old ? '전에 바로 연결한 주소' : '저장하지 않고 바로 연결'; };
    if (sel) sel.addEventListener('change', drawSub);
    drawSub();
    const row = el('div.profile.quick-row', { tabIndex: 0, title: '서버 목록에 저장하지 않고 바로 연결합니다. 이미 열려 있으면 그 탭으로 이동합니다', onclick: () => go(), onkeydown: (e) => { if (e.key === 'Enter' && e.target === row) go(); } },
      el('span.quick-ico', old ? '🕘' : '⚡'),
      el('div.pinfo', el('div.pname', text.replace(/:[^:@/]*@/, '@')), sub), sel);
    row.go = go;
    return row;
  },

  renderItem(p) {
    const item = el('div.profile', {
      dataset: { id: p.id }, tabIndex: 0,
      onmousedown: () => this.select(p.id),
      onfocus: () => this.select(p.id),
      ondblclick: () => this.connectDefault(p),
      onkeydown: (e) => { if (e.key === 'Enter') this.connectDefault(p); if (e.key === 'Delete') this.remove(p); if (e.key === 'F2') this.edit(p); this.arrow(e); },
      oncontextmenu: (e) => { e.preventDefault(); this.menu(p, e.clientX, e.clientY); },
    },
    el('span.dot', { style: { background: p.color || '#5b8def' } }),
    el('span.conn-dot'),
    el('div.pinfo',
      el('div.pname', p.name || p.host),
      el('div.psub', this.addrOf(p))),
    this.usesList(p) ? el('span.badge.vault', { title: `비밀번호 ${p.pwList.length}개 중 자동 시도` }, '🔑') : null,
    el('span.badge.tab-count.hidden'),
    el('span.badge.' + (p.protocol || 'ssh'), this.protoLabel(p)),
    el('div.pactions',
      el('button.btn.small.primary.pact.go', { onclick: (e) => { e.stopPropagation(); this.connectDefault(p); } }, '연결'),
      el('button.btn.small.pact.more', { onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, [...this.openItems(p), '-', ...this.editItems(p)]); } }, '▾')));
    // 버튼을 빠르게 두 번 눌러도 두 번 연결되지 않게
    item.lastChild.addEventListener('dblclick', (e) => e.stopPropagation());
    return item;
  },

  /** 목록의 점 = 지금 연결 상태 (열린 탭 기준), 열린 서버는 [연결] 대신 [탭 보기], 탭이 여럿이면 개수. 서버 색은 왼쪽 세로 띠 */
  syncConn() {
    const best = new Map();
    const rank = { closed: 1, connecting: 2, open: 3 };
    for (const t of App.tabs) {
      if (!t.profile) continue;
      for (const st of [t.state, t.dock && t.dock.panel && t.dock.panel.state]) {
        if ((rank[st] || 0) > (rank[best.get(t.profile.id)] || 0)) best.set(t.profile.id, st);
      }
    }
    for (const row of document.querySelectorAll('#profileList .profile[data-id]')) {
      const p = this.byId(row.dataset.id);
      const n = p ? App.tabsOf(p).length : 0;
      if (p && row.dataset.tabs !== String(n)) {
        row.dataset.tabs = n;
        row.title = `${p.name || p.host}\n더블클릭 또는 Enter: ${n ? '열린 탭으로 이동' : '연결'} · 우클릭: 메뉴${n ? ' (새 탭으로 열기)' : ''}`;
        const go = row.querySelector('.go'), more = row.querySelector('.more'), c = row.querySelector('.tab-count');
        go.textContent = n ? '탭 보기' : '연결';
        go.title = n ? '이 서버의 열린 탭 보기 (더블클릭과 같음)' : '이 서버에 연결 (더블클릭과 같음)';
        more.title = `${n ? '새 탭으로 열기' : this.isSSH(p) ? '터미널만 / 파일만 골라서 열기' : '파일 열기'} · 편집 · 복제 · 삭제`;
        c.classList.toggle('hidden', n < 2);
        c.textContent = `탭 ${n}`;
        c.title = `이 서버로 탭 ${n}개가 열려 있습니다`;
      }
      const st = best.get(row.dataset.id) || '';
      // 지금 보고 있는 서버면 [탭 보기]는 할 일이 없으므로 숨긴다. 끊겨 있으면 [다시 연결]
      const go = row.querySelector('.go');
      if (n) go.textContent = st === 'closed' ? '다시 연결' : '탭 보기';
      row.classList.toggle('viewing', !!n && st !== 'closed' && !!App.active && !!App.active.profile && App.active.profile.id === row.dataset.id);
      const d = row.querySelector('.conn-dot');
      if (d.dataset.st === st) continue;
      d.dataset.st = st;
      d.className = 'conn-dot ' + st;
      d.title = { open: '연결됨', connecting: '연결 중', closed: '연결 끊김' }[st] || '연결 안 됨';
    }
  },

  /** 더블클릭·Enter·[연결/탭 보기] */
  connectDefault(p) { App.goServer(p); },

  /** 여는 방식 고르기. Enter 표시는 기본(환경 설정 "서버를 열 때") */
  openItems(p) {
    const tabs = App.tabsOf(p);
    if (tabs.length) return this.openedItems(p, tabs);
    if (!this.isSSH(p)) return [{ label: '🗂  파일 열기', key: 'Enter', action: () => App.openFiles(p) }];
    const def = Settings.get('openMode');
    return [['both', '⧉  터미널 + 파일'], ['term', '⌨  터미널만'], ['files', '🗂  파일만']]
      .map(([mode, label]) => ({ label, key: mode === def ? 'Enter' : undefined, action: () => App.openServer(p, mode) }));
  },

  /** 이미 열린 서버: 그 탭으로 이동이 먼저, 새 탭은 그 아래 */
  openedItems(p, tabs) {
    const NAME = { both: '터미널 + 파일', term: '터미널만', files: '파일만' };
    const STATE = { open: '연결됨', connecting: '연결 중', closed: '끊김' };
    const what = (t) => {
      const d = t.dock, side = d && d.hostHidden && d.panel ? d.panel : t;
      return [d ? NAME[d.both ? 'both' : d.visible('term') ? 'term' : 'files'] : '', STATE[side.state], t === App.active ? '보는 중' : ''].filter(Boolean).join(' · ');
    };
    const def = Settings.get('openMode');
    return [
      ...(tabs.length === 1 ? [{ label: '→  열린 탭으로 이동', key: 'Enter', action: () => App.goTab(tabs[0]) }] : [
        { label: `열린 탭 ${tabs.length}개 — 이동할 탭`, header: true },
        ...tabs.slice(0, 10).map((t, i) => ({ label: `→  ${App.tabs.indexOf(t) + 1}번째 탭 (${what(t)})`, key: i ? undefined : 'Enter', action: () => App.goTab(t) })),
        '-',
      ]),
      { label: '＋  새 탭으로 열기', action: () => App.openServer(p) },
      ...(this.isSSH(p) ? ['both', 'term', 'files'].filter((m) => m !== def).map((m) => ({ label: `＋  새 탭: ${NAME[m]}`, action: () => App.openServer(p, m) })) : []),
      '-',
      { label: tabs.length > 1 ? `⏏  연결 끊기 (탭 ${tabs.length}개 닫기)` : '⏏  연결 끊기 (탭 닫기)', action: () => (tabs.length > 1 ? App.closeTabs(tabs) : App.closeTab(tabs[0])) },
    ];
  },

  menu(p, x, y) {
    showMenu(x, y, [
      ...this.openItems(p),
      ...(Bookmarks.norm(p.bookmarks).length ? [
        '-',
        { label: '📁 즐겨찾기 폴더로 열기', header: true },
        ...Bookmarks.norm(p.bookmarks).slice(0, 15).map((b) => ({ label: '★ ' + Bookmarks.label(b), action: () => App.openFiles(p, { remoteDir: b.path, localDir: b.local }) })),
      ] : []),
      '-',
      this.isSSH(p) && { label: '🔑 서버 비밀번호 변경…', action: () => PwChange.forProfile(p) },
      ...this.editItems(p).slice(0, 2),
      { label: '그룹 옮기기', sub: this.groupItems(p) },
      { label: '📤 이 서버 정보 내보내기…', action: () => this.exportAll([p.id]) },
      p.group && { label: `📤 "${p.group}" 그룹 내보내기…`, action: () => this.exportAll(State.profiles.filter((x) => x.group === p.group).map((x) => x.id)) },
      this.editItems(p)[2],
    ]);
  },

  /** 그룹 옮기기: 있는 그룹 중에서 고르거나 새로 만든다 */
  groupItems(p) {
    const cur = p.group || '';
    return [
      ...this.grouped(State.profiles).filter(([g]) => g).map(([g]) => ({ label: (g === cur ? '● ' : '○ ') + g, action: () => this.moveToGroup(p, g) })),
      { label: (cur ? '○ ' : '● ') + '그룹 없음', action: () => this.moveToGroup(p, '') },
      '-',
      { label: '＋ 새 그룹…', action: async () => { const g = ((await promptText('새 그룹으로 옮기기', '그룹 이름')) || '').trim(); if (g) this.moveToGroup(p, g); } },
    ];
  },

  async moveToGroup(p, group) {
    if (group === (p.group || '')) return;
    try { await api.call('profiles:save', { id: p.id, group }); } catch (e) { return toast('그룹을 옮기지 못했습니다: ' + e.message, 'error', 5000); }
    // 접어 둔 그룹으로 옮기면 서버가 사라진 것처럼 보이므로 펼친다
    if (this.collapsed.delete(group)) localStorage.setItem('collapsedGroups', JSON.stringify([...this.collapsed]));
    await this.reload();
    const row = $(`#profileList .profile[data-id="${p.id}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
    toast(group ? `"${group}" 그룹으로 옮겼습니다.` : '그룹에서 뺐습니다.', 'ok', 1800);
  },

  editItems(p) {
    return [
      { label: '편집', key: 'F2', action: () => this.edit(p) },
      { label: '복제', action: () => this.duplicate(p) },
      { label: '삭제', key: 'Del', danger: true, action: () => this.remove(p) },
    ];
  },

  async duplicate(p) {
    try { await api.call('profiles:duplicate', p.id); await this.reload(); } catch (e) { toast(e.message, 'error'); }
  },

  async remove(p) {
    if (!(await confirmBox('목록에서 삭제', `"${p.name || p.host}" 을(를) 서버 목록에서 삭제할까요?\n${hot('저장된 비밀번호도 함께 삭제됩니다')}. 서버에 있는 파일은 그대로입니다.`, { ok: '삭제', danger: true }))) return;
    await api.call('profiles:delete', p.id);
    await this.reload();
  },

  /** 사용자 이름이 비어 있어 물어봐야 하는지 (FTP 는 비우면 익명 접속, WebDAV 는 로그인 없는 서버도 있다) */
  noUser(p) { return (this.isSSH(p) || p.protocol === 's3') && !p.username; },
  hasSecret(p) { return !!(p.has_password || p.keyPath || this.usesList(p)); },

  /** 접속 직전: 사용자 이름이나 비밀번호(키)가 없으면 물어본다. 반환: override 객체 | null(취소) */
  async credentialsFor(p) {
    if (this.hasSecret(p) && !this.noUser(p)) return {};
    return this.askOnce('cred:' + p.id, async () => {
      await api.call('conn:probe', p.host, p.port); // 꺼진 서버·틀린 주소면 비밀번호를 묻기 전에 알린다 (오류로 끝남)
      return this.askPassword(p);
    });
  },

  /**
   * 물어본 비밀번호는 접속에 성공한 뒤에 저장한다 (틀린 비밀번호가 저장된 채 남지 않게).
   * 서버 id → { override, fn, password: 비밀번호도 저장하는지 }. 접속한 쪽이 keepPassword(접속에 쓴 override) 를 부른다
   */
  toSave: new Map(),
  saveIfOk(p, override, fn) {
    this.toSave.delete(p.id);
    // 물어본 사용자 이름은 비밀이 아니므로 늘 저장. 바로 연결은 틀린 이름을 고쳤을 때만 (이번에 연 탭에서만 씀)
    const user = (!p.temp || p.username) && override.username;
    if (fn || user) this.toSave.set(p.id, { override, password: !!fn, fn: async () => {
      if (user) {
        const v = await api.call('profiles:save', { id: p.id, username: user });
        if (p.temp) this.temps.set(p.id, v);
      }
      if (fn) await fn();
    } });
    return override;
  },
  async keepPassword(p, override) {
    if (!p.temp) localStorage.setItem('connected_' + p.id, '1');
    const w = this.toSave.get(p.id);
    if (!w || w.override !== override) return;
    this.toSave.delete(p.id);
    try {
      await w.fn();
      await this.reload();
      if (w.password) toast('🔑 비밀번호를 저장했습니다. 다음부터 묻지 않습니다.', 'ok', 2500);
    } catch (e) { toast('비밀번호를 저장하지 못했습니다: ' + e.message, 'error', 5000); }
  },

  /** 같은 서버의 터미널·파일이 함께 다시 연결할 때 같은 질문을 한 번만 */
  asking: new Map(),
  askOnce(key, fn) {
    if (!this.asking.has(key)) this.asking.set(key, fn().finally(() => this.asking.delete(key)));
    return this.asking.get(key);
  },

  async askPassword(p) {
    const pw = el('input.input', { type: 'password' });
    const save = el('input', { type: 'checkbox', checked: !!this.wantSave.get(p.id) });
    const user = this.noUser(p) && this.userInput(), needPw = !this.hasSecret(p), L = this.loginLabels(p);
    let blank = false;
    const v = await modal({
      title: `${p.name || p.host} ${user ? '로그인' : L.pw}`,
      body: el('div',
        user ? [el('div.field-label', `${p.host} 의 ${L.user}`), user, !p.temp && el('div.hint', '접속되면 서버 정보에 저장합니다.')] : null,
        !needPw ? null : [el('div.field-label', user ? L.pw : `${isCloud(p) ? this.fullAddr(p) : (p.username ? p.username + '@' : '') + p.host} 의 ${L.pw}`), pwField(pw)],
        !needPw ? null : p.temp ? el('div.hint', '바로 연결은 비밀번호를 저장하지 않습니다. 저장하려면 탭 우클릭 → "서버 목록에 저장"을 고르세요.') : el('label.check', save, ` 접속되면 이 ${L.pw} 저장 (이 PC 에 암호화)`)),
      buttons: [{ label: '취소', value: null }, { label: '연결', primary: true, value: () => ({ password: pw.value, save: save.checked }),
        validate: () => {
          if (user && !user.value.trim()) return fieldError(user, `${L.userObj} 입력하세요.`);
          // 비워 두고 Enter 를 누르면 "거부"만 나온다. 비밀번호가 없는 서버도 있으므로 두 번째는 그대로 연결한다
          if (needPw && !pw.value && !blank && (this.isSSH(p) || p.protocol === 's3')) { blank = true; return fieldError(pw, `${L.pw} 칸이 비어 있습니다. 비밀번호 없이 로그인하는 서버면 [연결]을 한 번 더 누르세요.`); }
          return true;
        } }],
    });
    if (!v) return null;
    if (!needPw) return this.saveIfOk(p, { username: user.value.trim() });
    this.wantSave.set(p.id, v.save);
    return this.saveIfOk(p, { password: v.password, ...(user && { username: user.value.trim() }) }, v.save && !p.temp && (() => api.call('profiles:save', { id: p.id, password: v.password })));
  },
  userInput(value = '') { return el('input.input', { value, placeholder: '예) root', spellcheck: false, autocomplete: 'off' }); },
  /** 키 파일 + 키 암호 칸. 고르자마자 쓸 수 있는 키인지 알린다. id: 저장된 서버면 저장된 키 암호로도 본다 */
  keyFields(p, passField) {
    const path = el('input.input', { value: p.keyPath || '', placeholder: '받은 키 파일 — .pem 이나 id_rsa · id_ed25519', spellcheck: false });
    const pass = el('input.input', { type: 'password', placeholder: !p.keyPath || !p.has_passphrase ? '키에 암호가 걸려 있을 때만' : passField ? '●●●● 저장됨 (👁 로 확인)' : '●●●● 저장됨' });
    const note = el('div.key-note.hidden');
    let turn = 0;
    const check = async () => {
      const f = path.value.trim(), t = ++turn;
      if (!f) { note.classList.add('hidden'); return ''; }
      const r = await api.call('key:check', f, pass.value, p.id || null).catch(() => ({ state: 'ok' }));
      if (t !== turn) return r.state;
      note.textContent = r.state === 'ok' ? '✔ 쓸 수 있는 키입니다.' : r.message;
      note.className = 'key-note ' + (r.state === 'ok' ? 'ok' : 'err');
      if (r.state === 'locked' && document.activeElement !== path) pass.focus();
      return r.state;
    };
    path.addEventListener('change', check);
    pass.addEventListener('change', check);
    const pick = el('button.btn', { type: 'button', onclick: async () => {
      const f = await api.call('dialog:openFile', { title: '키 파일 고르기' });
      if (f) { path.value = f; await check(); path.dispatchEvent(new Event('input', { bubbles: true })); }
    } }, '파일 고르기…');
    return { path, pass, note, check, row: el('div', el('div.inline', path, pick), note), passRow: passField ? passField(pass) : pwField(pass) };
  },
  wantSave: new Map(), // 비밀번호를 묻는 서버: 지난번에 저장을 골랐는지 (서버 id → bool)

  /**
   * 인증 실패 후 비밀번호를 직접 입력받아 재시도. 맞으면 저장한다 (목록 방식이면 목록 맨 앞에, 하나 방식이면 바꿔서).
   * 사용자 이름이 틀린 경우도 많으므로 함께 고칠 수 있다. used: 방금 실패한 접속에 쓴 override (물어본 사용자 이름)
   * return override | null
   */
  askAfterAuthFail(p, message, used) { return this.askOnce('fail:' + p.id, () => this.askRetryPassword(p, message, used)); },

  /** 오류 안내글. 바로 연결은 고칠 서버 정보가 없으므로 먼저 저장하라고 안내한다 */
  failText(p, m) { const msg = plainAuth(m); return p.temp ? msg.replace('서버 편집 → 고급 설정에서', '탭 우클릭 → "서버 목록에 저장" 한 뒤 고급 설정에서').replace('서버 편집의 "로그인 방법"에서 키 파일을 고르세요', '다시 연결한 뒤 [🔑 키 파일로 로그인…]을 누르세요') : msg; },

  /** 접속에 성공한 적이 있는 서버인지 (처음이면 적은 주소가 틀렸을 때가 많다) */
  everConnected(p) { return !!(localStorage.getItem('connected_' + p.id) || localStorage.getItem('lastDir_' + p.id)); },

  /** 연결하지 못했을 때 보일 것. 반환 { title: 무엇이 안 됐는지, why, steps: 확인할 순서(주소·포트 문제일 때), hint, raw: 영어 원문 } */
  failInfo(p, msg) {
    const [first, ...hint] = this.failText(p, msg).split('\n');
    const [head, raw] = splitErr(first);
    const cloud = isCloud(p), port = p.port || defaultPortOf(p.protocol || 'ssh', p.secure);
    if (isAuthError(msg)) return { title: '로그인하지 못했습니다', why: head.replace(/^로그인하지 못했습니다(: )?/, ''), hint, raw };
    if (!/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|연결 거부|연결 시간 초과|주소를 찾을 수 없|서버에 닿지/.test(msg)) return { title: '서버에 연결하지 못했습니다', why: head, hint, raw };
    const noName = /ENOTFOUND|EAI_AGAIN|주소를 찾을 수 없/.test(msg), usual = { ssh: 'SSH는 보통 22번', ftp: 'FTP는 보통 21번', ftps: 'FTPS는 보통 21번' }[p.protocol || 'ssh'];
    return {
      title: noName ? `"${p.host}" 주소를 찾지 못했습니다` : `${p.host}의 ${port}번 포트에 연결하지 못했습니다`, why: head, hint: [], raw,
      steps: [
        noName ? '주소의 철자가 맞는지 보세요.' : cloud ? `주소와 포트가 맞는지 보세요. 지금은 ${port}번입니다.` : `주소와 포트가 맞는지 보세요. ${usual}이고, 지금은 ${port}번입니다.`,
        '회사 안에서만 쓰는 서버라면 VPN이 켜져 있는지 보세요.',
        '그래도 안 되면 서버 담당자에게 오류 내용을 보내 물어보세요.',
      ],
    };
  },
  /** 담당자에게 보낼 글 */
  failReport(p, msg) { return `서버: ${isCloud(p) ? this.fullAddr(p) : `${p.host}:${p.port}`} (${this.protoLabel(p)})\n시각: ${new Date().toLocaleString('ko-KR')}\n오류: ${String(msg).split('\n')[0]}`; },

  async askRetryPassword(p, message, used) {
    const user = this.userInput((used && used.username) || p.username || '');
    const isTemp = !!p.temp, L = this.loginLabels(p);
    const n = (p.pwList || []).length;
    const pw = el('input.input', { type: 'password', placeholder: `${L.pw} 다시 입력` });
    const multi = p.pwMode === 'multi';
    // 저장된 비밀번호가 틀린 것이면 기본으로 바꿔 둔다. 저장하지 않고 쓰던 서버는 처음 물을 때 고른 대로
    const save = el('input', { type: 'checkbox', checked: multi || p.has_password || this.wantSave.get(p.id) !== false });
    const keepOld = el('input', { type: 'checkbox' });
    // 비밀번호 대신 키 파일로
    const K = this.isSSH(p) ? this.keyFields(p) : null;
    let byKey = !!K && !!p.keyPath && !p.has_password && !multi;
    const saveKey = el('input', { type: 'checkbox', checked: true });
    const lLabel = el('input.input', { placeholder: '목록에 넣을 이름 (예: 2027년 1월)', value: `비밀번호 ${n + 1}` });
    const oldRow = el('label.check', keepOld, ' 예전 비밀번호도 남겨 두고 둘 다 시도 (비밀번호가 자주 바뀌는 서버)');
    const sync = () => {
      oldRow.classList.toggle('hidden', multi || !p.has_password || !save.checked || p.protocol === 's3');
      lLabel.classList.toggle('hidden', !save.checked || !(multi || (p.has_password && keepOld.checked)));
    };
    save.addEventListener('change', sync);
    keepOld.addEventListener('change', sync);
    sync();
    const pwPart = el('div', el('div.field-label', `${L.pw}를 입력하면 다시 시도합니다.`), pwField(pw),
      isTemp ? null : [
        el('label.check', save, multi ? ` 접속되면 이 서버의 비밀번호 목록에 추가${n ? ` (지금 ${n}개)` : ''}` : p.has_password ? ` 접속되면 저장된 ${L.pw}를 이것으로 바꾸기` : ` 접속되면 이 ${L.pw} 저장 (이 PC 에 암호화)`),
        oldRow, lLabel]);
    const keyPart = K && el('div', el('div.field-label', '키 파일'), K.row, el('div.field-label', '키 암호 (있을 때만)'), K.passRow,
      isTemp ? null : el('label.check', saveKey, ' 접속되면 다음부터 이 키로 로그인'));
    const swap = el('button.btn.small.auth-swap', { type: 'button', onclick: () => { byKey = !byKey; showPart(); (byKey ? K.path : pw).focus(); } });
    const showPart = () => {
      pwPart.classList.toggle('hidden', byKey);
      if (keyPart) keyPart.classList.toggle('hidden', !byKey);
      swap.textContent = byKey ? '비밀번호로 로그인…' : '🔑 키 파일로 로그인…';
    };
    showPart();
    if (byKey) K.check();
    const v = await modal({
      title: `${p.name || p.host} — 로그인하지 못했습니다`,
      width: 520,
      body: el('div',
        el('div.err.auth-msg', this.failText(p, message).replace(/서버 편집의 "로그인 방법"에서 키 파일을 고르세요|다시 연결한 뒤 (?=\[🔑)/, (s) => (s[0] === '서' ? '아래 [🔑 키 파일로 로그인…]을 누르세요' : '아래 '))),
        el('div.field-label', `${p.host} 의 ${L.user}`), user,
        isTemp ? null : el('div.hint', '고치면 접속된 뒤 서버 정보에도 저장합니다.'),
        pwPart, keyPart, K ? swap : null),
      buttons: [{ label: '취소', value: null }, { label: '다시 연결', primary: true, value: () => ({ password: pw.value }),
        validate: async () => {
          if ((this.isSSH(p) || p.protocol === 's3') && !user.value.trim()) return fieldError(user, `${L.userObj} 입력하세요.`);
          if (!byKey) return !!pw.value || fieldError(pw, `${L.pw}를 입력하세요.`);
          if (!K.path.value.trim()) return fieldError(K.path, '키 파일을 고르세요.');
          return await K.check() === 'ok'; // 왜 안 되는지는 칸 아래에 보인다
        } }],
      first: byKey ? K.path : pw,
    });
    if (!v) return null;
    if (byKey) {
      const keyPath = K.path.value.trim(), passphrase = K.pass.value, name = user.value.trim();
      return this.saveIfOk(p, { keyPath, passphrase, ...(name !== p.username && { username: name }) }, !isTemp && saveKey.checked && (() => api.call('profiles:save', { id: p.id, keyPath, ...((passphrase || keyPath !== p.keyPath) && { passphrase }) })));
    }
    if (!isTemp) this.wantSave.set(p.id, save.checked);
    const toList = multi || (p.has_password && keepOld.checked);
    const name = user.value.trim();
    return this.saveIfOk(p, { password: v.password, ...(name && name !== p.username && { username: name }) }, !isTemp && save.checked && (async () => {
      if (!toList) return api.call('profiles:save', { id: p.id, password: v.password });
      if (!multi) await api.call('profiles:save', { id: p.id, pwMode: 'multi' }); // 예전 비밀번호를 목록으로 옮김
      return api.call('profiles:addPwFront', p.id, { label: lLabel.value.trim(), password: v.password });
    }));
  },

  /* ---------------- 편집 대화상자 ---------------- */
  async edit(p) {
    const isNew = !p || !p.id;
    p = p || {};
    const f = {};
    // 👁 로 꺼내 본 값은 기억해 두고, 바꾸지 않았으면 다시 저장하지 않음
    const revealed = {};
    const canReveal = (k) => (p.id ? async () => (revealed[k] = await api.call('profiles:revealPw', p.id, k)) : null);
    const row = (label, input, hint) => el('div.form-row', el('label.form-label', label), el('div.form-input', input, hint ? el('div.hint', hint) : null));
    const isS3 = () => f.protocol.value === 's3', isCl = () => isS3() || f.protocol.value === 'webdav';
    const byKey = () => f.protocol.value === 'ssh' && f.pwKey.checked;
    const multiPw = () => (f.pwMulti.checked || (byKey() && p.pwMode === 'multi')) && !isS3(); // 키는 짝이 정해져 있어 여러 개를 시도할 것이 없다
    // 이름을 짓지 않은 서버(사용자@주소)는 빈칸으로 두어, 사용자나 주소를 고치면 이름도 따라가게
    f.name = el('input.input', { value: p.host && p.name === this.autoName(p) ? '' : p.name || '', placeholder: '(선택) 예) 운영 웹서버 1 — 비우면 사용자@주소' });
    f.group = el('input.input', { value: p.group || '', placeholder: '예) 운영 / 개발', list: 'groupList' });
    const groupList = el('datalist#groupList', [...new Set(State.profiles.map((x) => x.group).filter(Boolean))].map((g) => el('option', { value: g })));
    f.protocol = el('select.input',
      el('option', { value: 'ssh' }, 'SSH — 파일 + 명령 (잘 모르면 이것)'),
      el('option', { value: 'ftp' }, 'FTP — 파일만, 암호화 안 됨'),
      el('option', { value: 'ftps' }, 'FTPS — 파일만, 암호화됨'),
      el('option', { value: 's3' }, 'S3 — 클라우드 저장소 (AWS · MinIO · R2)'),
      el('option', { value: 'webdav' }, 'WebDAV — NAS · Nextcloud'));
    f.protocol.value = p.protocol || 'ssh';
    f.host = el('input.input', { value: isCloud(p) ? '' : p.host || '', placeholder: '192.168.0.10 또는 example.com' });
    f.port = el('input.input.port', { type: 'number', value: (!isCloud(p) && p.port) || 22, min: 1, max: 65535 });
    // 클라우드 저장소: 주소 한 줄, S3 는 지역·버킷까지
    f.url = el('input.input', { value: isCloud(p) && p.host && !(p.protocol === 's3' && isAwsHost(p)) ? cloudUrl(p) : '', spellcheck: false });
    f.region = el('input.input', { value: p.region || '', placeholder: '예) ap-northeast-2 (서울) — 비우면 us-east-1', spellcheck: false });
    f.bucket = el('input.input', { value: p.bucket || '', placeholder: '비우면 버킷 목록이 맨 위에 폴더로 보임', spellcheck: false });
    f.pathStyle = el('input', { type: 'checkbox', checked: p.protocol === 's3' && !isAwsHost(p) ? !!p.pathStyle : true });
    f.username = el('input.input', { value: p.username || '', placeholder: '예) root — 비우면 접속할 때 물어봄' });
    f.password = el('input.input', { type: 'password', placeholder: p.has_password ? '●●●● 저장됨 (👁 로 확인, 바꾸려면 입력)' : '비워두면 접속 시 물어봄' });
    f.clearPw = el('input', { type: 'checkbox' });
    const K = this.keyFields(p, (pass) => pwField(pass, { reveal: p.has_passphrase ? canReveal('passphrase') : null }));
    f.keyPath = K.path; f.passphrase = K.pass;
    f.encoding = el('select.input', el('option', { value: 'auto' }, '자동 감지 (권장)'), State.encodings.map((e) => el('option', { value: e.id }, e.label)));
    f.encoding.value = p.encoding || 'auto';
    f.remoteDir = el('input.input', { value: p.remoteDir || '', placeholder: '(선택) /var/www  — 비우면 홈 폴더' });
    f.localDir = el('input.input', { value: p.localDir || '', placeholder: '(선택) D:\\work — 비우면 마지막에 본 폴더, 처음에는 다운로드' });
    const pickLocal = el('button.btn.small', { type: 'button', onclick: async () => {
      const r = await api.call('dialog:openDir'); if (r) f.localDir.value = r;
    } }, '찾아보기');
    f.startupCmd = el('textarea.input', { rows: 2, placeholder: '(선택) 접속 후 자동 실행할 명령, 줄마다 하나\n예) export LANG=ko_KR.UTF-8' }, p.startupCmd || '');
    f.ftpsInsecure = el('input', { type: 'checkbox', checked: !!p.ftpsInsecure });
    // 로그인 방법: 비밀번호 하나 / 키 파일 / 비밀번호 여러 개(목록) 중 자동 시도
    const pwModeName = 'pwm' + Math.random().toString(36).slice(2);
    f.pwSingle = el('input', { type: 'radio', name: pwModeName, checked: !p.keyPath && p.pwMode !== 'multi' });
    f.pwKey = el('input', { type: 'radio', name: pwModeName, checked: !!p.keyPath });
    f.pwMulti = el('input', { type: 'radio', name: pwModeName, checked: !p.keyPath && p.pwMode === 'multi' });
    const pwItems = (p.pwList || []).map((e) => ({ id: e.id, label: e.label, lastOk: e.lastOk, password: '', shown: false }));
    f.pwBox = el('div');
    let showAll = false;
    const pwFields = [];
    const drawList = () => {
      f.pwBox.innerHTML = '';
      pwFields.length = 0;
      pwItems.forEach((it, i) => {
        const lab = el('input.input.pw-label', { value: it.label, placeholder: `비밀번호 ${i + 1}` });
        const val = el('input.input.pw-val', { type: 'password', value: it.password, placeholder: it.id ? '●●●● 저장됨' : '비밀번호', title: it.id ? '바꾸려면 새 비밀번호 입력, 👁 로 확인' : '' });
        lab.addEventListener('input', () => { it.label = lab.value; });
        val.addEventListener('input', () => { it.password = val.value; });
        const fld = pwField(val, { reveal: it.id && p.id ? async () => (it.revealed = await api.call('profiles:revealPw', p.id, it.id)) : null, onToggle: (v) => { it.shown = v; } });
        fld.classList.add('pw-val-wrap');
        if (it.shown || showAll) fld.setShown(true);
        pwFields.push(fld);
        f.pwBox.append(el('div.pw-row',
          el('span.muted.small', { style: { width: '1.4rem', textAlign: 'right' } }, String(i + 1)),
          lab, fld,
          el('span.pw-ok', it.lastOk ? '✔ 최근' : ''),
          el('button.icon-btn.tiny', { type: 'button', title: '위로 (먼저 시도)', disabled: i === 0, onclick: () => { pwItems.splice(i - 1, 0, ...pwItems.splice(i, 1)); drawList(); } }, '▲'),
          el('button.icon-btn.tiny', { type: 'button', title: '아래로', disabled: i === pwItems.length - 1, onclick: () => { pwItems.splice(i + 1, 0, ...pwItems.splice(i, 1)); drawList(); } }, '▼'),
          el('button.icon-btn.tiny.del', { type: 'button', title: '삭제', onclick: () => { pwItems.splice(i, 1); drawList(); } }, '✕')));
      });
      f.pwBox.append(el('div.inline', { style: { marginTop: '4px' } },
        el('button.btn.small', { type: 'button', onclick: () => {
          pwItems.push({ label: '', password: '' });
          drawList();
          const rows = f.pwBox.querySelectorAll('.pw-val');
          rows[rows.length - 1].focus();
        } }, '+ 비밀번호 추가'),
        pwItems.length ? el('button.btn.small', { type: 'button', onclick: async () => {
          showAll = !showAll;
          pwItems.forEach((it) => { it.shown = showAll; });
          await Promise.all(pwFields.map((x) => x.setShown(showAll)));
          drawList();
        } }, showAll ? '🙈 모두 숨기기' : '👁 모두 보기') : null,
        p.has_password ? el('span.muted.small', '저장된 단일 비밀번호는 저장할 때 목록 맨 앞으로 옮겨집니다.') : null));
    };
    drawList();
    // 내용 인코딩 변환
    f.convEnabled = el('input', { type: 'checkbox', checked: !!p.convEnabled });
    const encOpts = () => State.encodings.map((e) => el('option', { value: e.id }, e.label));
    f.convRemote = el('select.input', { style: { width: 'auto' } }, encOpts());
    f.convRemote.value = p.convRemote || (p.encoding && p.encoding !== 'utf8' && p.encoding !== 'auto' ? p.encoding : 'euc-kr');
    f.convLocal = el('select.input', { style: { width: 'auto' } }, encOpts());
    f.convLocal.value = p.convLocal || 'utf8';
    f.convExts = el('input.input.mono', { value: p.convExts || '', placeholder: '비우면 기본 텍스트 확장자 (txt, log, java, xml, sql, sh, properties …)  /  * = 모든 텍스트 파일' });
    // 한 줄로 된 주소를 칸마다 나눠 채움
    const fillFromAddr = (str) => {
      const a = parseAddress(str);
      if (!a) return false;
      if (a.protocol === 'webdav') f.url.value = cloudUrl(a);
      if (a.protocol) { f.protocol.value = a.protocol; f.protocol.dispatchEvent(new Event('change')); }
      if (a.protocol !== 'webdav') f.host.value = a.host;
      if (a.port && a.protocol !== 'webdav') f.port.value = a.port;
      if (a.username) f.username.value = a.username;
      if (a.password) {
        if (f.pwMulti.checked) { pwItems.push({ label: '', password: a.password }); drawList(); }
        else f.password.value = a.password;
      }
      if (a.path) f.remoteDir.value = a.path;
      return true;
    };
    // 서버 주소 칸에 user@host:port 를 붙여넣으면 자동 분리
    const splitHost = () => {
      if (isCl()) return splitUrl();
      const h = f.host.value.trim(); if (/[@:]/.test(h) && !/^[0-9a-f:]+$/i.test(h)) fillFromAddr(h);
    };
    f.host.addEventListener('change', splitHost);
    // 주소에 함께 적은 사용자·비밀번호는 제 칸으로 옮기고, S3 는 버킷도 나눈다. 주소가 아니면 null
    const parseUrl = () => {
      const s = f.url.value.trim();
      if (!s && isS3()) return { protocol: 's3', secure: true, host: awsHost(f.region.value.trim()), port: 443, aws: true };
      const a = parseAddress(/^[a-z0-9]+:\/\//i.test(s) ? s : 'https://' + s);
      if (!a || a.protocol !== 'webdav') return null;
      const o = { ...a, protocol: f.protocol.value, port: a.port || defaultPortOf('webdav', a.secure) };
      return { ...o, aws: isS3() && isAwsHost(o) };
    };
    const splitUrl = () => {
      const s3 = /^s3:\/\/([^/]+)\/?(.*)$/i.exec(f.url.value.trim());
      if (s3 && isS3()) { f.bucket.value = s3[1]; f.remoteDir.value = s3[2] && '/' + s3[2].replace(/\/+$/, ''); f.url.value = ''; }
      if (/^(ssh|sftp|ftps?):\/\//i.test(f.url.value.trim())) { const s = f.url.value; f.url.value = ''; fillFromAddr(s); return; }
      const a = parseUrl();
      if (a && f.url.value.trim()) {
        if (a.username) f.username.value = a.username;
        if (a.password) { if (multiPw()) { pwItems.push({ label: '', password: a.password }); drawList(); } else f.password.value = a.password; }
        if (isS3() && a.basePath) { // 버킷까지 적은 주소
          const [b, ...rest] = a.basePath.slice(1).split('/');
          if (!f.bucket.value.trim()) { f.bucket.value = b; if (rest.length) f.remoteDir.value = '/' + rest.join('/'); }
          a.basePath = '';
        }
        const region = isS3() && /^s3[.-]([a-z]{2}-[a-z-]+-\d)\.amazonaws\.com/i.exec(a.host);
        if (region && !f.region.value.trim()) f.region.value = region[1];
        f.url.value = cloudUrl(a);
      }
      syncCloud();
    };
    f.url.addEventListener('change', splitUrl);
    f.url.addEventListener('input', () => syncCloud());
    f.color = el('input', { type: 'color', value: p.color || (isNew ? this.groupColor(p.group || '') : '#5b8def') });
    // 새 서버: 색을 직접 고르기 전에는 그룹을 따라간다
    let autoColor = isNew && !p.color;
    f.color.addEventListener('input', () => { autoColor = false; });
    f.group.addEventListener('input', () => { if (autoColor) f.color.value = this.groupColor(f.group.value.trim()); });

    const sshOnly = [];
    const pwRow = row('비밀번호', pwField(f.password, { reveal: p.has_password ? canReveal('profile') : null }),
      p.has_password ? el('label.check', f.clearPw, ' 저장된 비밀번호 삭제') : null);
    const listRow = row('비밀번호 목록', f.pwBox,
      '접속할 때 위에서부터 차례로 시도하고, 성공한 비밀번호를 기억해 다음 접속 때 가장 먼저 씁니다. 비밀번호가 바뀌면 여기에 새로 추가만 하면 됩니다.' +
      (!Settings.get('autoPw') ? '' : ' 서버가 "비밀번호가 만료됐다"고 하면 서버의 비밀번호도 이 목록의 다른 것으로 바꿉니다. 원하지 않으면 ⚙ 설정 → 보안 에서 끌 수 있습니다.'));
    const syncPw = () => {
      const multi = multiPw(), key = byKey();
      keyRow.style.display = ppRow.style.display = key ? '' : 'none';
      // 키로 로그인하면서 비밀번호도 저장해 둔 서버: 키가 안 될 때 비밀번호로 이어서 해 본다
      listRow.style.display = multi && (!key || pwItems.length) ? '' : 'none';
      pwRow.style.display = multi || (key && !p.has_password) ? 'none' : '';
      if (multi && !key && !pwItems.length) { pwItems.push({ label: '', password: '' }); drawList(); }
    };
    f.pwSingle.addEventListener('change', syncPw);
    f.pwMulti.addEventListener('change', syncPw);
    f.pwKey.addEventListener('change', () => { syncPw(); if (!f.keyPath.value) f.keyPath.focus(); });
    const keyRow = row('키 파일', K.row), ppRow = row('키 암호', K.passRow);
    if (p.keyPath) K.check();
    const scRow = row('접속 후 명령', f.startupCmd); sshOnly.push(scRow);
    const insRow = row('', el('label.check', f.ftpsInsecure, ' 서버 인증서 검증 안 함 (자체 서명 인증서)')); // FTPS 와 https 저장소
    const hostRow = row('서버 주소', el('div.inline', f.host, el('span.muted', '포트'), f.port, el('span.muted.small', '보통 그대로 둡니다')), 'IP 또는 도메인. user@host:port 나 ftp://… 를 붙여넣으면 사용자·포트까지 나눠 채웁니다.');
    const urlHint = el('div.hint'), plainWarn = el('div.warn.plain-http');
    const urlRow = el('div.form-row', el('label.form-label', '주소'), el('div.form-input', f.url, urlHint, plainWarn));
    const regionRow = row('지역 (region)', f.region), bucketRow = row('버킷', f.bucket);
    const styleRow = row('', el('label.check', f.pathStyle, ' 버킷 이름을 주소 앞에 붙이지 않기 (path-style)'), 'MinIO 처럼 직접 운영하는 저장소는 대개 켜야 합니다. 저장소 안내에 "virtual-hosted" 라고 되어 있으면 끄세요.');
    const userRow = row('사용자', f.username), encRow = row('인코딩', f.encoding, '기본은 자동 감지: 한글이 깨져 보이면 EUC-KR(CP949)로 알아서 바꿉니다. 직접 고르면 그 값으로 고정됩니다. (탭에서도 바로 변경 가능)');
    const keyLabel = el('label', f.pwKey, '키 파일 (.pem 등)');
    const modeRow = row('로그인 방법', el('div.radio-row',
      el('label', f.pwSingle, '비밀번호'),
      keyLabel,
      el('label', { title: '비밀번호가 자주 바뀌는 서버에' }, f.pwMulti, '비밀번호 여러 개 자동 시도')));
    const advHint = el('span.muted.small');

    const bmEd = Bookmarks.editor(p.bookmarks, { remote: true });
    // 고급 설정: 처음 쓰는 사람은 몰라도 되는 항목. 값이 들어 있으면 펼친 채로 연다
    const hasAdv = !!((p.encoding && p.encoding !== 'auto' && p.encoding !== 'utf8') || p.remoteDir || p.localDir ||
      (p.bookmarks || []).length || p.convEnabled || p.startupCmd || p.ftpsInsecure);
    const testOut = el('span.small.conn-test-out');
    const testBtn = el('button.btn.small', { type: 'button', onclick: () => testConn() }, '🔌 연결 테스트');
    const body = el('div.form', groupList,
      isNew ? el('div.form-intro', '서버를 준 곳(회사 담당자, 호스팅·클라우드 업체)에서 받은 ', el('b', '주소 · 사용자 · 비밀번호(또는 키 파일)'), '를 넣으세요.') : null,
      row('연결 방식', f.protocol),
      hostRow, urlRow, regionRow, bucketRow, styleRow,
      userRow, modeRow,
      keyRow, ppRow,
      pwRow,
      listRow,
      row('이름', f.name),
      row('그룹', el('div.inline', f.group, el('span.muted', '색상'), f.color)),
      row('', el('div.inline', testBtn, testOut)),
      el('details.adv', { open: hasAdv },
        el('summary', '고급 설정', advHint),
      encRow,
      row('서버 시작 폴더', f.remoteDir),
      row('즐겨찾기 폴더', bmEd.el, '파일 화면의 ★ 메뉴와 서버 목록의 우클릭 메뉴에 나옵니다. 내 PC 폴더를 짝지어 두면 양쪽 패널이 함께 이동합니다. 서버 목록을 내보내면 함께 들어갑니다.'),
      row('파일 내용 변환', el('div',
        el('label.check', { style: { marginTop: '5px' } }, f.convEnabled, ' 다운로드/업로드/편집 시 텍스트 파일 내용의 인코딩 변환'),
        el('div.inline', { style: { marginTop: '6px' } }, el('span.muted', '서버'), f.convRemote, el('span', '⇄'), el('span.muted', '이 PC'), f.convLocal),
        el('div', { style: { marginTop: '6px' } }, f.convExts)),
        '예) 서버의 EUC-KR 소스/로그를 PC에서는 UTF-8로 받고, 올릴 때는 다시 EUC-KR로. 바이너리와 이미 변환된 파일은 건너뜁니다. ⋯ 파일 더보기에서도 켜고 끌 수 있습니다.'),
      row('내 PC 시작 폴더', el('div.inline', f.localDir, pickLocal)),
      scRow, insRow),
      State.info && !State.info.encryptAvailable ? el('div.warn', '⚠ 이 시스템에서 OS 암호화를 사용할 수 없어 비밀번호가 난독화만 된 상태로 저장됩니다.') : null);

    const show = (r, on) => { r.style.display = on ? '' : 'none'; };
    const placeholders = [f.username.placeholder, f.password.placeholder, f.name.placeholder, f.remoteDir.placeholder];
    /** 주소에 따라 달라지는 것: 암호화 경고, 인증서 옵션, 버킷 붙이는 방식 */
    const syncCloud = () => {
      const a = isCl() ? parseUrl() : null, http = !!a && a.secure === false;
      show(styleRow, isS3() && !(a && a.aws));
      show(insRow, f.protocol.value === 'ftps' || (isCl() && !http && !(a && a.aws)));
      plainWarn.textContent = !http ? '' : isS3() ? '⚠ http 주소는 암호화되지 않아 파일 내용과 이름이 그대로 오갑니다. 가능하면 https 를 쓰세요.' : '⚠ http 주소는 암호화되지 않아 비밀번호와 파일 내용이 그대로 오갑니다. 가능하면 https 를 쓰세요.';
      show(plainWarn, http);
    };
    let lastProto = isCl() ? 'ssh' : f.protocol.value, was = f.protocol.value;
    const syncProto = () => {
      const v = f.protocol.value, cl = isCl(), s3 = isS3();
      keyLabel.style.display = v === 'ssh' ? '' : 'none';
      if (v !== 'ssh' && f.pwKey.checked) (p.pwMode === 'multi' ? f.pwMulti : f.pwSingle).checked = true;
      sshOnly.forEach((r) => show(r, v === 'ssh'));
      [[hostRow, !cl], [urlRow, cl], [regionRow, s3], [bucketRow, s3], [encRow, !cl], [modeRow, !s3]].forEach(([r, on]) => show(r, on));
      // 이미 친 주소는 방식을 바꿔도 이어서 쓴다
      const a = cl ? null : parseAddress(/:\/\//.test(f.url.value) ? f.url.value.trim() : '');
      if (cl && v === 'webdav' && !f.url.value && f.host.value.trim()) f.url.value = 'https://' + f.host.value.trim();
      if (!cl && !f.host.value && a) f.host.value = a.host;
      userRow.firstChild.textContent = s3 ? '액세스 키' : '사용자';
      pwRow.firstChild.textContent = s3 ? '비밀 키' : '비밀번호';
      urlRow.firstChild.textContent = s3 ? '서비스 주소' : '주소';
      f.url.placeholder = s3 ? '비우면 AWS. 예) https://minio.example.com:9000' : 'https://nas.example.com:5006/자료';
      urlHint.textContent = s3 ? 'AWS 가 아니면 저장소 안내의 엔드포인트(endpoint)를 적으세요.' : '폴더까지 적습니다. Nextcloud 는 …/remote.php/dav/files/사용자';
      f.username.placeholder = s3 ? 'Access Key ID' : v === 'webdav' ? '로그인이 필요 없는 서버면 비움' : placeholders[0];
      f.password.placeholder = s3 ? placeholders[1].replace('비워두면', 'Secret Access Key — 비워두면') : placeholders[1];
      f.name.placeholder = s3 ? '(선택) 예) 백업 저장소 — 비우면 버킷 이름' : placeholders[2];
      f.remoteDir.placeholder = cl ? '(선택) /백업/2026 — 비우면 맨 위 폴더' : placeholders[3];
      advHint.textContent = cl ? '  시작 폴더, 즐겨찾기, 내용 변환, 인증서 …' : '  한글 인코딩, 시작 폴더, 즐겨찾기, 내용 변환 …';
      if (!cl) {
        const defPort = (x) => defaultPortOf(x);
        if (String(f.port.value) === String(defPort(lastProto)) || !f.port.value) f.port.value = defPort(v);
        lastProto = v;
      }
      if (was !== v) { was = v; testOut.textContent = ''; syncPw(); }
      syncCloud();
    };
    f.protocol.addEventListener('change', syncProto);
    syncProto();
    syncPw();

    // 연결 테스트: 저장하지 않고 지금 입력한 값으로 접속해 본다
    let testing = false;
    const testConn = async () => {
      if (testing) return;
      splitHost();
      if (!addrOk()) return;
      if (byKey() && !f.keyPath.value.trim()) return fieldError(f.keyPath, '키 파일을 고르세요.');
      if (f.protocol.value === 'ssh' && !f.username.value.trim()) return fieldError(f.username, '사용자 이름을 입력하세요.');
      const d = collect(false);
      const plain = { password: multiPw() ? '' : f.password.value, pwListPlain: multiPw() ? pwItems.map((it) => it.password).filter(Boolean) : [], passphrase: f.passphrase.value };
      const hasSaved = p.has_password || (p.pwList || []).length;
      if (!plain.password && !plain.pwListPlain.length && !hasSaved && !d.keyPath && (f.protocol.value !== 'webdav' || d.username)) {
        const pw = await promptText('연결 테스트', isS3() ? `${this.fullAddr(d)} 비밀 키` : `${d.username || '(사용자 없음)'}@${d.host} 비밀번호`, '', { password: true, hint: '테스트에만 쓰고 저장하지 않습니다.' });
        if (pw == null) return;
        plain.password = pw;
      }
      testing = true;
      testBtn.disabled = true;
      testOut.className = 'small conn-test-out';
      testOut.textContent = '접속하는 중…';
      testOut.title = '';
      try {
        const r = await api.call('conn:test', { ...d, ...plain, id: p.id || null });
        testOut.className = 'small conn-test-out ok';
        testOut.textContent = `✔ 연결 성공 (${(r.ms / 1000).toFixed(1)}초) · 처음 열리는 폴더: ${r.home}` + (r.encoding && r.encoding !== 'utf8' ? ` · 한글 ${encLabel(r.encoding)} 감지` : '');
      } catch (e) {
        testOut.className = 'small conn-test-out err';
        const [first, ...hint] = e.message.split('\n'), [head, raw] = splitErr(first);
        testOut.title = raw;
        testOut.textContent = '✘ ' + plainAuth([head, ...hint].join('\n')).replaceAll('서버 편집 → 고급 설정', '아래 고급 설정').replaceAll('서버 편집의 "', '위의 "'); // 이미 그 창 안이다
      }
      testing = false;
      testBtn.disabled = false;
    };

    // 입력한 것이 있는지: 열었을 때와 비교 (👁 로 꺼내 본 저장된 값은 바뀐 것이 아님)
    const snap = () => JSON.stringify([collect(false), f.clearPw.checked]);
    const opened = snap();
    let connect = false; // [저장하고 연결]
    const result = await modal({
      title: isNew ? '새 서버 추가' : '서버 편집',
      width: 620,
      body,
      first: f.host,
      dirty: () => snap() !== opened,
      buttons: [
        { label: '취소', value: null },
        !isNew && { label: '다른 이름으로 저장', value: () => collect(true) },
        { label: '저장', primary: !isNew, value: () => collect(false), validate: () => valid() },
        isNew && { label: '저장하고 연결', primary: true, value: () => { connect = true; return collect(false); }, validate: () => valid() },
      ].filter(Boolean),
    });
    function addrOk() {
      if (!isCl()) return !!f.host.value.trim() || fieldError(f.host, '서버 주소를 입력하세요.');
      if (!f.url.value.trim() && !isS3()) return fieldError(f.url, '주소를 입력하세요.');
      if (!parseUrl()) return fieldError(f.url, 'https:// 로 시작하는 주소를 입력하세요.');
      if (isS3() && !f.username.value.trim()) return fieldError(f.username, '액세스 키를 입력하세요.');
      return true;
    }
    function valid() {
      splitHost(); // 칸을 벗어나지 않고 바로 Enter 를 누른 경우
      if (!addrOk()) return false;
      if (byKey() && !f.keyPath.value.trim()) return fieldError(f.keyPath, '키 파일을 고르세요.');
      const blank = multiPw() ? pwItems.findIndex((it) => !it.id && !it.password && it.label.trim()) : -1;
      if (blank >= 0) return fieldError(f.pwBox.querySelectorAll('.pw-val')[blank], '이름만 있고 비밀번호가 비어 있습니다.');
      return true;
    }
    function collect(asNew) {
      const cl = isCl(), a = (cl && parseUrl()) || {}, bucket = isS3() ? f.bucket.value.trim() : '';
      const where = cl ? {
        host: a.host || '', port: a.port || 443, secure: a.secure !== false, basePath: isS3() ? '' : a.basePath || '',
        region: isS3() ? f.region.value.trim() : '', bucket, pathStyle: isS3() && !a.aws && f.pathStyle.checked,
      } : { host: f.host.value.trim(), port: parseInt(f.port.value, 10), ...(isCloud(p) && { secure: true, basePath: '', region: '', bucket: '', pathStyle: false }) }; // 방식을 바꾸면 옛 저장소의 값은 지운다
      const out = {
        id: asNew ? undefined : p.id,
        name: f.name.value.trim() || Profiles.autoName({ protocol: f.protocol.value, username: f.username.value.trim(), ...where }),
        group: f.group.value.trim(),
        protocol: f.protocol.value,
        ...where,
        username: f.username.value.trim(),
        keyPath: byKey() ? f.keyPath.value.trim() : '',
        encoding: cl ? 'auto' : f.encoding.value,
        remoteDir: f.remoteDir.value.trim(),
        localDir: f.localDir.value.trim(),
        startupCmd: f.startupCmd.value,
        ftpsInsecure: f.ftpsInsecure.checked,
        color: f.color.value,
        pwMode: multiPw() ? 'multi' : 'single',
        pwList: pwItems.filter((it) => it.id || it.password).map((it) => ({ id: it.id, label: it.label.trim(), password: it.password && it.password !== it.revealed ? it.password : undefined })),
        convEnabled: f.convEnabled.checked,
        convRemote: f.convRemote.value,
        convLocal: f.convLocal.value,
        convExts: f.convExts.value.trim(),
        bookmarks: bmEd.get(),
      };
      if (!multiPw()) {
        if (f.clearPw.checked && !f.password.value) out.password = '';
        else if (f.password.value && f.password.value !== revealed.profile) out.password = f.password.value;
      }
      if (!byKey()) { if (p.keyPath) out.passphrase = ''; } // 키를 안 쓰기로 하면 키 암호도 지운다
      else if (f.passphrase.value && f.passphrase.value !== revealed.passphrase) out.passphrase = f.passphrase.value;
      // 다른 이름으로 저장: 저장된 비밀번호(단일/목록)를 이어받으려면 복제 후 수정
      const pwUnchanged = !f.password.value || f.password.value === revealed.profile;
      if (asNew && ((pwUnchanged && p.has_password) || p.has_passphrase || (p.pwList || []).length)) out._copyFrom = p.id;
      return out;
    }
    if (!result) return null;
    try {
      let saved;
      if (result._copyFrom) {
        // 다른 이름으로 저장 + 비밀번호 유지: 복제 후 수정
        const dup = await api.call('profiles:duplicate', result._copyFrom);
        delete result._copyFrom;
        saved = await api.call('profiles:save', { ...result, id: dup.id });
      } else {
        saved = await api.call('profiles:save', result);
      }
      await this.reload();
      if (connect) { App.goServer(this.byId(saved.id)); return saved; }
      toast(isNew ? '저장했습니다. 목록에서 더블클릭하거나 Enter 를 누르면 연결됩니다.' : '저장했습니다.', 'ok', isNew ? 3500 : 1500);
      const row = isNew && $(`#profileList .profile[data-id="${saved.id}"]`);
      if (row) { row.scrollIntoView({ block: 'nearest' }); row.focus(); }
      return saved;
    } catch (e) {
      toast('저장 실패: ' + e.message, 'error');
      return null;
    }
  },

  /* ---------------- 가져오기/내보내기 ---------------- */
  /**
   * 프로파일 내보내기 (빼내기). preselect: 처음에 체크해 둘 프로파일 id 목록 (없으면 전체)
   */
  async exportAll(preselect) {
    if (!State.profiles.length) return toast('내보낼 서버가 없습니다.', 'error');
    const sel = new Set(preselect && preselect.length ? preselect : State.profiles.map((p) => p.id));
    const list = el('div.target-list.pick-list');
    const count = el('span.muted.small');
    const groups = this.grouped(State.profiles);
    const draw = () => {
      list.innerHTML = '';
      for (const [g, ps] of groups) {
        const gcb = el('input', { type: 'checkbox', checked: ps.every((p) => sel.has(p.id)) });
        gcb.indeterminate = !gcb.checked && ps.some((p) => sel.has(p.id));
        gcb.addEventListener('change', () => { ps.forEach((p) => (gcb.checked ? sel.add(p.id) : sel.delete(p.id))); draw(); });
        list.append(el('label.pick-group', gcb, el('b', g || '(그룹 없음)'), el('span.muted.small', ` ${ps.length}개`)));
        for (const p of ps) {
          const cb = el('input', { type: 'checkbox', checked: sel.has(p.id) });
          cb.addEventListener('change', () => { cb.checked ? sel.add(p.id) : sel.delete(p.id); draw(); });
          const pw = this.usesList(p) ? `🔑${p.pwList.length}` : p.has_password ? '🔒' : '';
          list.append(el('label.pick-item', cb, el('span.dot', { style: { background: p.color || '#888' } }),
            el('span', p.name || p.host), el('span.muted.small', ` ${this.protoLabel(p)} ${this.fullAddr(p)}`),
            pw ? el('span.small', { title: '저장된 비밀번호' }, ' ' + pw) : null));
        }
      }
      count.textContent = `${sel.size} / ${State.profiles.length}개 선택`;
    };
    draw();
    const inc = el('input', { type: 'checkbox' });
    const pass = el('input.input', { type: 'password', placeholder: '내보내기 파일 암호', disabled: true });
    const pass2 = el('input.input', { type: 'password', placeholder: '암호 확인', disabled: true });
    inc.addEventListener('change', () => { pass.disabled = pass2.disabled = !inc.checked; if (inc.checked) pass.focus(); });
    const r = await modal({
      title: '📤 서버 목록 내보내기',
      width: 620,
      body: el('div',
        el('div.hint', '고른 서버를 파일(.json) 하나로 저장합니다. 다른 PC로 옮기거나 백업, 동료에게 전달할 때 쓰세요.'),
        el('div.inline', { style: { margin: '8px 0 4px' } },
          el('button.btn.small', { type: 'button', onclick: () => { State.profiles.forEach((p) => sel.add(p.id)); draw(); } }, '전체 선택'),
          el('button.btn.small', { type: 'button', onclick: () => { sel.clear(); draw(); } }, '선택 해제'),
          el('span.spacer'), count),
        list,
        el('label.check', inc, ' 비밀번호 포함 (비밀번호 목록 포함, AES-256 암호화)'),
        el('div.hint', '저장된 비밀번호는 이 PC의 Windows 계정에 묶여 있어서, 함께 옮기려면 별도 암호로 다시 암호화합니다. 가져올 때 이 암호가 필요합니다.'),
        pwField(pass), pwField(pass2)),
      buttons: [{ label: '취소', value: null }, { label: '파일로 저장…', primary: true, value: () => ({ inc: inc.checked, pass: pass.value }),
        validate: () => {
          if (!sel.size) { toast('내보낼 서버를 고르세요.', 'error'); return false; }
          if (inc.checked && !pass.value) return fieldError(pass, '암호를 입력하세요.');
          if (inc.checked && pass.value !== pass2.value) return fieldError(pass2, '위에 넣은 암호와 다릅니다.');
          return true;
        } }],
    });
    if (!r) return;
    try {
      const ids = [...sel];
      const one = ids.length === 1 ? this.byId(ids[0]) : null;
      const suggest = one ? String(one.name || one.host).replace(/[\\/:*?"<>|\s]+/g, '_') : 'remote-profiles';
      const res = await api.call('profiles:export', r.inc, r.pass, ids, suggest);
      if (res) toast(`서버 ${res.count}개를 내보냈습니다${r.inc ? ' (비밀번호 포함)' : ''}.\n${res.file}`, 'ok', 5000);
    } catch (e) { toast('내보내기 실패: ' + e.message, 'error'); }
  },

  /** 프로파일 가져오기 (넣기). file 을 주면 그 파일 (끌어다 놓기) */
  async importFile(file) {
    let peek;
    try {
      peek = await api.call('profiles:pickImport', file || null);
      if (!peek) return;
    } catch (e) { return toast('가져오기 실패: ' + e.message, 'error'); }
    if (!peek.items.length) return toast('파일에 서버가 없습니다.', 'error');
    const sel = new Set(peek.items.filter((it) => !it.dup).map((it) => it.idx));
    const list = el('div.target-list.pick-list');
    const count = el('span.muted.small');
    const draw = () => {
      list.innerHTML = '';
      for (const it of peek.items) {
        const cb = el('input', { type: 'checkbox', checked: sel.has(it.idx) });
        cb.addEventListener('change', () => { cb.checked ? sel.add(it.idx) : sel.delete(it.idx); draw(); });
        const pw = it.pwCount ? `🔑${it.pwCount}` : it.hasPassword ? '🔒' : '';
        list.append(el('label.pick-item', cb,
          el('span', it.name), el('span.muted.small', ` ${it.group ? it.group + ' · ' : ''}${this.protoLabel(it)} ${this.fullAddr(it)}`),
          pw ? el('span.small', ' ' + pw) : null,
          it.dup ? el('span.dup-mark', { title: `이미 있는 서버: ${it.dup.name}` }, '이미 있음') : null));
      }
      count.textContent = `${sel.size} / ${peek.items.length}개 선택`;
    };
    draw();
    const dups = peek.items.filter((it) => it.dup).length;
    const dupName = 'dup' + Math.random().toString(36).slice(2);
    const dupReplace = el('input', { type: 'radio', name: dupName, checked: true });
    const dupNew = el('input', { type: 'radio', name: dupName });
    const pass = el('input.input', { type: 'password', placeholder: '내보낼 때 지정한 암호' });
    let result = null;
    const r = await modal({
      title: '📥 서버 목록 가져오기',
      width: 620,
      body: el('div',
        el('div.hint.break', `${peek.file}${peek.exportedAt ? '  ·  ' + peek.exportedAt.slice(0, 16).replace('T', ' ') + ' 에 내보냄' : ''}`),
        el('div.inline', { style: { margin: '8px 0 4px' } },
          el('button.btn.small', { type: 'button', onclick: () => { peek.items.forEach((it) => sel.add(it.idx)); draw(); } }, '전체 선택'),
          el('button.btn.small', { type: 'button', onclick: () => { sel.clear(); draw(); } }, '선택 해제'),
          el('span.spacer'), count),
        list,
        dups ? el('div', { style: { marginTop: '8px' } },
          el('div.field-label', `주소·포트·사용자가 같은 서버가 이미 ${dups}개 있습니다. 체크한 경우:`),
          el('div.radio-row', el('label', dupReplace, '기존 서버 정보를 덮어쓰기'), el('label', dupNew, '새 서버로 따로 추가'))) : null,
        peek.encrypted ? el('div', { style: { marginTop: '8px' } }, el('div.field-label', '🔒 비밀번호가 들어 있는 파일입니다. 암호를 입력하세요.'), pwField(pass)) : null),
      buttons: [{ label: '취소', value: null }, { label: '가져오기', primary: true, value: () => result,
        // 가져오기를 여기서 실행: 암호가 틀리면 창을 닫지 않고 다시 입력받음 (틀리면 아무것도 바뀌지 않음)
        validate: async () => {
          if (!sel.size) { toast('가져올 서버를 고르세요.', 'error'); return false; }
          if (peek.encrypted && !pass.value) return fieldError(pass, '암호를 입력하세요.');
          try {
            result = await api.call('profiles:import', peek.file, pass.value, [...sel], dupReplace.checked ? 'replace' : 'new');
            return true;
          } catch (e) {
            toast('가져오기 실패: ' + e.message, 'error', 5000);
            if (peek.encrypted) { pass.select(); pass.focus(); }
            return false;
          }
        } }],
      onOpen: () => setTimeout(() => { if (peek.encrypted) pass.focus(); }, 0),
    });
    if (!r) return;
    await this.reload();
    toast(`서버 ${r.added}개 추가${r.replaced ? `, ${r.replaced}개 덮어씀` : ''}.`, 'ok', 4000);
  },

  /** PuTTY · WinSCP · FileZilla 에 저장된 서버 가져오기. file 을 주면 이 PC 대신 그 파일(.xml/.ini/.reg)에서 */
  async importApps(file) {
    let peek;
    try {
      peek = await api.call('profiles:scanApps', file || null);
      if (!peek) return;
    } catch (e) { return toast('가져오기 실패: ' + e.message, 'error', 6000); }
    const items = peek.items;
    const sel = new Set(items.filter((it) => !it.dup && !it.twin).map((it) => it.idx));
    const PICK = 'file';
    const pickBtn = { label: '📂 파일에서 찾기…', value: PICK };
    let r;
    if (!items.length) {
      r = await modal({
        title: '📥 다른 프로그램에서 가져오기', width: 560,
        body: el('div',
          el('p', file ? '이 파일에는 가져올 수 있는 서버가 없습니다.' : '이 PC 에서 PuTTY · WinSCP · FileZilla 에 저장된 서버를 찾지 못했습니다.'),
          this.skippedNote(peek),
          el('div.hint', '다른 PC 에 있거나 설치하지 않고 쓰는(포터블) 버전이면 "파일에서 찾기" 로 파일을 직접 고르세요.', el('br'),
            'FileZilla: sitemanager.xml  ·  WinSCP: WinSCP.ini  ·  PuTTY: 레지스트리에서 내보낸 .reg 파일')),
        buttons: [{ label: '닫기', value: null }, { ...pickBtn, primary: true }],
      });
    } else {
      const list = el('div.target-list.pick-list');
      const count = el('span.muted.small');
      const pwCb = el('input', { type: 'checkbox', checked: true });
      const pwText = el('span');
      const pwRow = el('label.check', pwCb, pwText);
      const draw = () => {
        const top = list.scrollTop;
        list.innerHTML = '';
        for (const src of [...new Set(items.map((it) => it.source))]) {
          const its = items.filter((it) => it.source === src);
          const gcb = el('input', { type: 'checkbox', checked: its.every((it) => sel.has(it.idx)) });
          gcb.indeterminate = !gcb.checked && its.some((it) => sel.has(it.idx));
          gcb.addEventListener('change', () => { its.forEach((it) => (gcb.checked ? sel.add(it.idx) : sel.delete(it.idx))); draw(); });
          list.append(el('label.pick-group', gcb, el('b', src), el('span.muted.small', ` ${its.length}개`)));
          for (const it of its) {
            const cb = el('input', { type: 'checkbox', checked: sel.has(it.idx) });
            cb.addEventListener('change', () => { cb.checked ? sel.add(it.idx) : sel.delete(it.idx); draw(); });
            list.append(el('label.pick-item', cb, el('span', it.name),
              el('span.muted.small', ` ${it.group ? it.group + ' · ' : ''}${this.protoLabel(it)} ${this.fullAddr(it)}`),
              it.hasPassword ? el('span.small', { title: '저장된 비밀번호 있음' }, ' 🔒') : null,
              it.keyNote ? el('span.small.key-note', { title: it.keyNote }, ' ⚠ 키 파일') : it.hasKey ? el('span.small', { title: '키 파일로 로그인' }, ' 🗝') : null,
              it.dup ? el('span.dup-mark', { title: `이미 있는 서버: ${it.dup.name}\n체크하면 하나 더 추가합니다.` }, '이미 있음')
                : it.twin ? el('span.dup-mark', { title: '같은 서버(주소·포트·사용자)가 이 목록에 또 있습니다. 체크하면 하나 더 추가합니다.' }, `${it.twin} 와 같음`) : null));
          }
        }
        list.scrollTop = top;
        count.textContent = `${sel.size} / ${items.length}개 선택`;
        const n = items.filter((it) => it.hasPassword && sel.has(it.idx)).length;
        pwRow.classList.toggle('hidden', !n);
        pwText.textContent = ` 저장된 비밀번호도 가져오기 (${n}개) — 이 PC 의 Windows 계정으로 암호화해 저장합니다`;
      };
      draw();
      const warn = items.some((it) => it.keyNote);
      r = await modal({
        title: '📥 다른 프로그램에서 가져오기', width: 640,
        body: el('div',
          el('div.hint', '가져올 서버를 고르세요. 원래 프로그램의 목록은 그대로 둡니다.'),
          el('div.inline', { style: { margin: '8px 0 4px' } },
            el('button.btn.small', { type: 'button', onclick: () => { items.forEach((it) => sel.add(it.idx)); draw(); } }, '전체 선택'),
            el('button.btn.small', { type: 'button', onclick: () => { sel.clear(); draw(); } }, '선택 해제'),
            el('span.spacer'), count),
          list, pwRow,
          warn ? el('div.hint', '⚠ 키 파일: PuTTY 형식(.ppk) 키는 그대로 쓸 수 없는 경우가 있습니다. 연결이 안 되면 PuTTYgen 의 Conversions → Export OpenSSH key 로 바꾼 뒤 서버 편집에서 지정하세요.') : null,
          this.skippedNote(peek)),
        buttons: [pickBtn, { label: '취소', value: null }, { label: '가져오기', primary: true,
          value: () => ({ ids: [...sel], pw: pwCb.checked }),
          validate: () => sel.size > 0 || (toast('가져올 서버를 고르세요.', 'error'), false) }],
      });
    }
    if (r === PICK) {
      let f;
      try { f = await api.call('profiles:pickAppFile'); } catch (e) { return toast(e.message, 'error'); }
      return f ? this.importApps(f) : undefined;
    }
    if (!r) return;
    try {
      const res = await api.call('profiles:importApps', peek.token, r.ids, r.pw);
      await this.reload();
      const noPw = res.added - res.withPw - res.withKey;
      toast(`서버 ${res.added}개를 가져왔습니다.${noPw > 0 ? `\n비밀번호가 없는 ${noPw}개는 처음 연결할 때 물어봅니다.` : ''}`, 'ok', 5000);
    } catch (e) { toast('가져오기 실패: ' + e.message, 'error', 6000); }
  },

  skippedNote(peek) {
    const n = [...peek.skipped.map((s) => `${s.source} "${s.name}" (${s.why})`), ...peek.errors];
    if (!n.length) return null;
    return el('div.hint', { title: n.join('\n') }, `가져올 수 없는 항목 ${n.length}개: ${n.slice(0, 3).join(', ')}${n.length > 3 ? ' …' : ''}`);
  },

  async knownHosts() {
    const map = await api.call('knownhosts:list');
    const body = el('div.kh-list');
    const draw = (m) => {
      body.innerHTML = '';
      const keys = Object.keys(m);
      if (!keys.length) body.append(el('div.muted', '기억한 서버가 아직 없습니다. 처음 접속할 때 자동으로 기억합니다.'));
      for (const k of keys) {
        body.append(el('div.kh-row', el('div', el('b', k), el('div.mono.small', m[k])),
          el('button.btn.small.danger-text', { title: '다음에 접속할 때 새로 기억합니다', onclick: async () => { await api.call('knownhosts:remove', k); delete m[k]; draw(m); } }, '삭제')));
      }
    };
    draw(map);
    await modal({ title: '기억한 서버 확인 정보 (호스트 키)', width: 620, body, buttons: [{ label: '닫기', value: true, primary: true }] });
  },
};
