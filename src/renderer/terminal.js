'use strict';
/* SSH 터미널 탭 (xterm.js) */

const TermRegistry = new Map(); // termId → TerminalTab
// term:open 응답보다 먼저 도착한 출력(접속 배너 등)을 잠시 보관
const TermPending = new Map();
function registerTerm(id, tab) {
  TermRegistry.set(id, tab);
  const p = TermPending.get(id);
  TermPending.delete(id);
  if (p) for (const ev of p) ev[0] === 'data' ? tab.onData(ev[1]) : tab.onExit(ev[1]);
}
function pendTerm(id, ev) {
  if (!TermPending.has(id)) {
    TermPending.set(id, []);
    setTimeout(() => TermPending.delete(id), 30000);
  }
  const a = TermPending.get(id);
  if (a.length < 5000) a.push(ev);
}

class TerminalTab {
  /**
   * opts.embedded: 파일 탭 아래 패널로 붙는 터미널 (탭 목록에 안 나옴)
   * opts.tools: 패널 툴바에 넣을 추가 버튼들, opts.onOpen: 연결될 때마다 호출, opts.onState: 상태 변경 알림
   */
  constructor(profile, opts = {}) {
    this.opts = opts;
    this.embedded = !!opts.embedded;
    this.kind = 'term';
    this.profile = profile;
    this.title = profile.name || profile.host;
    this.color = profile.color;
    this.termId = null;
    this.state = 'connecting';
    this.encoding = profile.encoding || 'utf8';
    this.fontSize = Settings.get('termFontSize') || 14;
    this.build();
  }

  build() {
    this.status = el('span.status.connecting', '연결 중…');
    this.encSel = encodingSelect(this.encoding, (v) => this.setEncoding(v));
    this.scriptChip = el('span.script-chip.hidden');
    this.scriptStop = el('button.btn.small.danger.hidden', { title: '스크립트 중지', onclick: () => this.termId && api.call('term:stopScript', this.termId) }, '■ 중지');
    const E = this.embedded;
    this.el = el(E ? 'div.term-panel' : 'div.tabview.term-view',
      el('div.toolbar' + (E ? '.compact' : ''),
        E ? el('span.panel-title', { title: '끌어서 파일과 위/아래 자리 바꾸기' }, '⠿ ⌨ 터미널') : null,
        this.status,
        this.scriptChip, this.scriptStop,
        el('span.spacer'),
        ...(E && this.opts.tools ? this.opts.tools : []),
        el('button.btn.small', { title: '자동화 스크립트 실행 (비밀번호 자동 입력 등)', onclick: (e) => this.scriptMenu(e) }, '▶ 스크립트'),
        E ? null : el('span.muted', '인코딩'), this.encSel,
        el('button.btn.small', { title: '글자 작게 (Ctrl+-)', onclick: () => this.zoom(-1) }, 'A-'),
        el('button.btn.small', { title: '글자 크게 (Ctrl+=)', onclick: () => this.zoom(1) }, 'A+'),
        E ? null : (this.filesBtn = el('button.btn.small', { title: 'IDE 처럼 아래에 같은 서버의 파일 관리자를 붙이거나 숨깁니다 (Ctrl+`)\n숨겨도 연결은 유지됩니다.', onclick: () => this.toggleFiles() }, '🗂 파일')),
        E ? null : el('button.btn.small', { title: '같은 서버로 새 터미널', onclick: () => App.openTerminal(this.profile) }, '＋ 복제'),
        E ? null : el('button.btn.small', { title: '같은 서버 터미널을 오른쪽에 나란히 (Ctrl+Shift+\\)', onclick: () => App.splitNew(this) }, '⫿ 분할'),
        E ? null : (this.bcBtn = el('button.btn.small', { title: '여러 터미널에 같은 입력 보내기', onclick: (e) => { const r = e.target.getBoundingClientRect(); App.broadcastMenu(this, r.left, r.bottom + 2); } }, '📡 동시 입력')),
        el('button.btn.small', { title: '재연결', onclick: () => this.reconnect() }, E ? '⟳' : '⟳ 재연결'),
        ...(E && this.opts.tailTools ? this.opts.tailTools : [])),
      this.box = el('div.term-box'),
      // 아래에 붙는 파일 관리자 패널 (파일 탭의 아래 터미널과 같은 방식)
      ...(E ? [] : [this.filesSplit = el('div.splitter-h.term-split.hidden'), this.filesWrap = el('div.term-files.hidden')]));
    if (!E) {
      this.filesWrap.style.height = (parseInt(localStorage.getItem('termFilesH'), 10) || 320) + 'px';
      this.filesPos = localStorage.getItem('termFilesPos') === 'top' ? 'top' : 'bottom';
      // 툴바를 끌어 위/아래에 놓으면 터미널 ↔ 파일 자리 바꾸기
      makeDockDrag(this.el.firstChild, this.el, (z) => this.setFilesPos(z === 'top' ? 'bottom' : 'top'), () => this.filesShown);
      makeSplitter(this.filesSplit, {
        cursor: 'row-resize',
        onMove: (_dx, _dy, ev) => {
          const r = this.el.getBoundingClientRect();
          const h = Math.max(160, Math.min(r.height - 120, this.filesPos === 'top' ? ev.clientY - r.top : r.bottom - ev.clientY));
          this.filesWrap.style.height = h + 'px';
          localStorage.setItem('termFilesH', String(Math.round(h)));
        },
      });
    }

    this.term = new Terminal({
      fontFamily: Settings.get('termFont'),
      fontSize: this.fontSize,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      theme: Settings.termTheme(),
      rightClickSelectsWord: false,
    });
    this.fit = new FitAddon.FitAddon();
    this.term.loadAddon(this.fit);
    this.term.onData((d) => {
      if (this.state === 'closed') { if (d === '\r') this.reconnect(); return; }
      if (!this.embedded && App.broadcast.has(this)) {
        for (const t of App.broadcast) if (t.termId && t.state === 'open') api.termWrite(t.termId, d);
        return;
      }
      if (this.termId) api.termWrite(this.termId, d);
    });
    this.term.onResize(({ cols, rows }) => { if (this.termId) api.termResize(this.termId, cols, rows); });
    this.term.attachCustomKeyEventHandler((e) => this.onKey(e));
    this.box.addEventListener('contextmenu', (e) => { e.preventDefault(); this.rightClick(e); });
    this.ro = new ResizeObserver(() => this.doFit());
    this.ro.observe(this.box);
  }

  /* ---------- 아래 파일 패널 ---------- */
  get filesShown() { return !!this.filesWrap && !this.filesWrap.classList.contains('hidden'); }

  applyFilesPos() {
    this.el.classList.toggle('dock-top', this.filesPos === 'top');
    this.el.classList.toggle('has-dock', this.filesShown);
  }

  setFilesPos(pos) {
    if (pos !== 'top' && pos !== 'bottom') return;
    this.filesPos = pos;
    localStorage.setItem('termFilesPos', pos);
    this.applyFilesPos();
    setTimeout(() => this.doFit(), 0);
  }

  toggleFiles(force) {
    if (this.embedded) return;
    const show = force == null ? !this.filesShown : !!force;
    this.filesWrap.classList.toggle('hidden', !show);
    this.filesSplit.classList.toggle('hidden', !show);
    this.filesBtn.classList.toggle('on', show);
    this.applyFilesPos();
    if (show) {
      if (!this.files) {
        this.files = new FilesTab(this.profile, {
          embedded: true, host: this,
          tailTools: [
            el('button.btn.small', { title: '같은 서버 파일 관리자를 새 탭으로 열기', onclick: () => App.openFiles(this.profile, { remoteDir: this.files && this.files.remote.cwd }) }, '↗ 새 탭'),
            el('button.btn.small', { title: '터미널과 파일 위/아래 자리 바꾸기 (툴바를 끌어서도 바꿀 수 있습니다)', onclick: () => this.setFilesPos(this.filesPos === 'top' ? 'bottom' : 'top') }, '⇅'),
            el('button.btn.small', { title: '숨기기 (연결 유지, Ctrl+`)', onclick: () => this.toggleFiles(false) }, '▾'),
            el('button.btn.small', { title: '파일 연결 종료', onclick: () => this.closeFiles() }, '✕'),
          ],
        });
        const orig = this.files.setStatus.bind(this.files);
        this.files.setStatus = (st, text) => { orig(st, text); this.filesBtn.classList.toggle('connected', st === 'open'); };
        this.filesWrap.append(this.files.el);
        makeDockDrag(this.files.el.firstChild, this.el, (z) => this.setFilesPos(z));
      }
      this.files.onShow();
    } else {
      setTimeout(() => this.term.focus(), 0);
    }
    setTimeout(() => this.doFit(), 0);
  }

  async closeFiles() {
    if (!this.files) return;
    const f = this.files;
    this.files = null;
    this.toggleFiles(false);
    await f.onClose();
    f.el.remove();
    this.filesBtn.classList.remove('connected');
  }

  /** 파일 패널에서 요청한 cd. quiet: 터미널로 포커스 옮기지 않음 */
  cdTo(dir, quiet) {
    if (!dir) return;
    if (this.state !== 'open') return quiet ? undefined : toast('터미널이 연결되어 있지 않습니다.', 'error');
    const q = "'" + dir.replace(/'/g, "'\\''") + "'";
    this.sendText(`cd ${q}\r`);
    if (!quiet) this.term.focus();
  }

  onKey(e) {
    if (e.type !== 'keydown') return true;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && e.shiftKey && k === 'c') { this.copy(); return false; }
    if ((e.ctrlKey && e.shiftKey && k === 'v') || (e.shiftKey && e.key === 'Insert')) { this.paste(); return false; }
    if (e.ctrlKey && !e.shiftKey && (k === '=' || k === '+')) { this.zoom(1); return false; }
    if (e.ctrlKey && !e.shiftKey && k === '-') { this.zoom(-1); return false; }
    if (e.ctrlKey && !e.shiftKey && k === 'c' && this.term.hasSelection()) { this.copy(); this.term.clearSelection(); return false; }
    return true;
  }

  async copy() {
    const s = this.term.getSelection();
    if (s) { await api.call('clip:write', s); toast('복사됨', 'info', 900); }
  }

  async paste() {
    const s = await api.call('clip:read');
    if (s && this.termId && this.state === 'open') this.term.paste(s);
  }

  rightClick(e) {
    showMenu(e.clientX, e.clientY, [
      { label: '복사', key: 'Ctrl+Shift+C', disabled: !this.term.hasSelection(), action: () => this.copy() },
      { label: '붙여넣기', key: 'Ctrl+Shift+V', action: () => this.paste() },
      { label: '모두 선택', action: () => this.term.selectAll() },
      '-',
      { label: '화면 지우기', action: () => this.term.clear() },
      { label: '재연결', action: () => this.reconnect() },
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
    this.term.options.theme = Settings.termTheme();
    this.doFit();
    if (this.files) this.files.applySettings();
  }

  /* ---------- 스크립트 ---------- */
  async scriptMenu(e) {
    const list = (await api.call('scripts:list')).filter((x) => x.kind === 'remote');
    const r = e && e.target ? e.target.getBoundingClientRect() : { left: 300, bottom: 80 };
    showMenu(r.left, r.bottom + 2, [
      { label: '원격 자동화 스크립트', header: true, disabled: true, action: () => {} },
      ...list.map((sc) => ({ label: '▶ ' + sc.name, disabled: this.state !== 'open', action: () => this.runScript(sc) })),
      list.length ? '-' : null,
      { label: '✎ 바로 입력해서 실행…', disabled: this.state !== 'open', action: () => this.quickScript() },
      { label: '📜 스크립트 관리…', action: () => App.openScripts() },
    ].filter(Boolean));
  }

  async quickScript() {
    const ta = el('textarea.input.mono', { rows: 8, placeholder: 'su - oracle\nsqlplus / as sysdba\n\n비밀번호 프롬프트에는 {password} 가 자동 입력됩니다.' }, localStorage.getItem('quickScript') || '');
    const v = await modal({
      title: '바로 실행 (원격 자동화)', width: 620,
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
      await api.call('term:runScript', this.termId, { content: sc.content, responders: sc.responders || [], useDefault: sc.useDefault !== false });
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
      if (st.state === 'error') toast(`${name} 실패: ${st.message}`, 'error', 6000);
      clearTimeout(this._chipTimer);
      this._chipTimer = setTimeout(() => chip.classList.add('hidden'), st.state === 'done' ? 5000 : 15000);
    }
  }

  doFit() {
    if (!this.el.isConnected || this.el.offsetParent === null) return;
    try { this.fit.fit(); } catch (_) {}
  }

  mount() {
    if (!this.opened) {
      this.term.open(this.box);
      this.opened = true;
      this.doFit();
      this.connect();
    }
  }

  onShow() {
    this.mount();
    setTimeout(() => { this.doFit(); this.term.focus(); }, 0);
  }

  setStatus(state, text) {
    this.state = state;
    this.status.className = 'status ' + state;
    this.status.textContent = text;
    if (this.embedded) { if (this.opts.onState) this.opts.onState(state); } else App.updateTab(this);
  }

  async connect() {
    const p = Profiles.byId(this.profile.id) || this.profile;
    this.profile = p;
    const override = await Profiles.credentialsFor(p);
    if (override == null) { this.setStatus('closed', '취소됨 — Enter 로 다시 연결'); return; }
    this.setStatus('connecting', `${p.host}:${p.port} 연결 중…`);
    this.term.write(`\x1b[90m${p.username ? p.username + '@' : ''}${p.host}:${p.port} 에 연결 중…\x1b[0m\r\n`);
    try {
      let r;
      try {
        r = await api.call('term:open', p.id, this.term.cols, this.term.rows, override);
      } catch (e) {
        if (!/인증 실패|로그인 실패/.test(e.message)) throw e;
        this.term.write(`\r\n\x1b[31m[${e.message}]\x1b[0m\r\n`);
        const ov = await Profiles.askAfterAuthFail(p, e.message);
        if (!ov) throw e;
        this.term.write('\x1b[90m다시 연결 중…\x1b[0m\r\n');
        r = await api.call('term:open', p.id, this.term.cols, this.term.rows, ov);
      }
      this.termId = r.id;
      if (this.encoding !== r.encoding) await api.call('term:setEncoding', r.id, this.encoding);
      this.setStatus('open', `● ${p.username ? p.username + '@' : ''}${p.host}`);
      registerTerm(r.id, this);
      this.term.focus();
      if (this.opts.onOpen) this.opts.onOpen(this);
    } catch (e) {
      this.term.write(`\r\n\x1b[31m[연결 실패] ${e.message}\x1b[0m\r\n\x1b[90mEnter 를 누르면 다시 연결합니다.\x1b[0m\r\n`);
      this.setStatus('closed', '연결 실패');
    }
  }

  async reconnect() {
    if (this.termId) {
      TermRegistry.delete(this.termId);
      await api.call('term:close', this.termId).catch(() => {});
      this.termId = null;
    }
    this.term.write('\r\n');
    this.connect();
  }

  onData(s) { this.term.write(s); }

  onExit(msg) {
    this.term.write(`\r\n\x1b[33m[${msg}]\x1b[0m \x1b[90mEnter 를 누르면 다시 연결합니다.\x1b[0m\r\n`);
    if (this.termId) TermRegistry.delete(this.termId);
    this.termId = null;
    this.setStatus('closed', '연결 끊김');
  }

  async setEncoding(v) {
    this.encoding = v;
    if (this.termId) await api.call('term:setEncoding', this.termId, v);
    toast(`터미널 인코딩: ${v.toUpperCase()} (이후 출력부터 적용)`, 'info', 1800);
    this.term.focus();
  }

  async onClose(noConfirm) {
    if (!noConfirm && this.state === 'open' && Settings.get('confirmCloseTerm')) {
      const ok = await confirmBox('터미널 닫기', `${this.title} 연결을 종료할까요?`, { ok: '닫기' });
      if (!ok) return false;
    }
    this.ro.disconnect();
    if (this.files) { const f = this.files; this.files = null; await f.onClose().catch(() => {}); }
    if (this.termId) { TermRegistry.delete(this.termId); await api.call('term:close', this.termId).catch(() => {}); }
    this.term.dispose();
    return true;
  }

  setBroadcast(on, n) {
    this.el.classList.toggle('broadcasting', !!on);
    if (this.bcBtn) { this.bcBtn.classList.toggle('on', !!on); this.bcBtn.textContent = on ? `📡 동시 입력 ${n}개` : '📡 동시 입력'; }
  }

  /** 일괄 명령/스니펫 등에서 입력 전송 */
  sendText(s) { if (this.termId && this.state === 'open') api.termWrite(this.termId, s); }
}

api.on('term:data', (id, s) => { const t = TermRegistry.get(id); if (t) t.onData(s); else pendTerm(id, ['data', s]); });
api.on('script:status', (id, st) => { const t = TermRegistry.get(id); if (t) t.onScriptStatus(st); });
api.on('term:exit', (id, msg) => { const t = TermRegistry.get(id); if (t) t.onExit(msg); else pendTerm(id, ['exit', msg]); });
