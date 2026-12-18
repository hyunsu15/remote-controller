'use strict';
/* SSH 터미널 탭 (xterm.js) */

const TermRegistry = new Map(); // termId → TerminalTab
// term:open 응답보다 먼저 도착한 출력(접속 배너 등)을 잠시 보관
const TermPending = new Map();
function registerTerm(id, tab) {
  TermRegistry.set(id, tab);
  const p = TermPending.get(id);
  TermPending.delete(id);
  if (p) for (const ev of p) ev[0] === 'data' ? tab.onData(ev[1]) : ev[0] === 'enc' ? tab.onAutoEncoding(ev[1]) : tab.onExit(ev[1], ev[2]);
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
    this.encoding = profile.encoding || 'auto';
    this.fontSize = Settings.get('termFontSize') || 14;
    this.build();
  }

  build() {
    this.status = el('span.status.connecting', '연결 중…');
    this.encSel = encodingSelect(this.encoding, (v) => this.setEncoding(v));
    this.scriptChip = el('span.script-chip.hidden');
    this.scriptStop = el('button.btn.small.danger.hidden', { title: '스크립트 중지', onclick: () => this.termId && api.call('term:stopScript', this.termId) }, '■ 중지');
    const E = this.embedded;
    this.reBtn = reconnectBtn(() => this.reconnect(), E);
    this.retry = new AutoReconnect(this, (st) => {
      if (st.left) this.setStatus('closed', `연결 끊김 · ${st.left}초 후 다시 연결`);
      else if (st.hidden) this.setStatus('closed', '연결 끊김 · 탭을 열면 다시 연결');
      else if (st.cancelled) { this.setStatus('closed', '연결 끊김'); this.term.write('\x1b[90m[자동 재연결을 취소했습니다. Enter 를 누르면 다시 연결합니다.]\x1b[0m\r\n'); }
    });
    this.el = el(E ? 'div.term-panel' : 'div.tabview.term-view',
      el('div.toolbar' + (E ? '.compact' : ''),
        E ? el('span.panel-title', { title: '끌어서 파일과 위/아래 자리 바꾸기' }, '⠿ ⌨ 터미널') : null,
        this.status,
        this.reBtn, this.retry.cancelBtn,
        this.scriptChip, this.scriptStop,
        el('span.spacer'),
        ...(E && this.opts.tools ? this.opts.tools : []),
        el('button.btn.small', { title: '자동화 스크립트 실행 (비밀번호 자동 입력 등)', onclick: (e) => this.scriptMenu(e) }, '▶ 스크립트'),
        E ? null : (this.filesBtn = el('button.btn.small', { title: 'IDE 처럼 아래에 같은 서버의 파일 관리자를 붙이거나 숨깁니다 (Ctrl+`)\n숨겨도 연결은 유지됩니다.', onclick: () => this.toggleFiles() }, '🗂 파일')),
        E ? null : el('button.btn.small', { title: '같은 서버로 새 터미널', onclick: () => App.openTerminal(this.profile) }, '＋ 복제'),
        E ? null : el('button.btn.small', { title: '같은 서버 터미널을 오른쪽에 나란히 (Ctrl+Shift+\\)', onclick: () => App.splitNew(this) }, '⫿ 분할'),
        E ? null : (this.bcBtn = el('button.btn.small', { title: '여러 터미널에 같은 입력 보내기', onclick: (e) => { const r = e.target.getBoundingClientRect(); App.broadcastMenu(this, r.left, r.bottom + 2); } }, '📡 동시 입력')),
        // 자주 바꾸지 않는 표시 설정은 맨 뒤
        el('span.tb-sep'),
        this.encSel,
        el('button.btn.small.tb-mini', { title: `글자 작게 (${Keys.label('term.zoomOut')})`, onclick: () => this.zoom(-1) }, 'A-'),
        el('button.btn.small.tb-mini', { title: `글자 크게 (${Keys.label('term.zoomIn')})`, onclick: () => this.zoom(1) }, 'A+'),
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
      if (this.state === 'closed') {
        if (d === '\r') this.reconnect();
        else if (d === '\x1b' && this.retry.pending) this.retry.stop(true);
        return;
      }
      if (!this.embedded && App.broadcast.has(this)) {
        this.suggest.onInput(d);
        for (const t of App.broadcast) if (t.termId && t.state === 'open') api.termWrite(t.termId, d);
        return;
      }
      if (this.termId) {
        this.suggest.onInput(d);
        api.termWrite(this.termId, d);
      }
    });
    this.suggest = new TermSuggest(this);
    this.watchCwd();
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
    if (Keys.match(e, 'term.copy')) { this.copy(); return false; }
    if (Keys.match(e, 'term.paste')) { this.paste(); return false; }
    if (Keys.match(e, 'term.zoomIn')) { this.zoom(1); return false; }
    if (Keys.match(e, 'term.zoomOut')) { this.zoom(-1); return false; }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyC' && this.term.hasSelection()) { this.copy(); this.term.clearSelection(); return false; }
    // 흐린 글씨 제안 채우기 (→ / End / Ctrl+→)
    if (this.state === 'open' && this.suggest.onKey(e)) { e.preventDefault(); return false; }
    // 앱 전체 단축키(F1 등)는 셸로 보내지 않음 — 전역 처리기에서 실행
    if (['app.help', 'app.nextTab', 'app.prevTab', 'app.reopenTab', 'app.searchServer', 'app.togglePanel', 'app.reconnect', 'app.localFiles'].some((id) => Keys.match(e, id, true))) return false;
    if (['app.newServer', 'app.closeTab', 'app.split'].some((id) => Keys.match(e, id, true))) return false;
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
      { label: '복사', key: Keys.label('term.copy'), disabled: !this.term.hasSelection(), action: () => this.copy() },
      { label: '붙여넣기', key: Keys.label('term.paste'), action: () => this.paste() },
      { label: '모두 선택', action: () => this.term.selectAll() },
      '-',
      { label: '화면 지우기', action: () => this.term.clear() },
      { label: '이 서버의 명령 제안 기록 지우기', action: async () => {
        if (await confirmBox('명령 제안 기록 지우기', `${this.profile.host} 에서 친 명령 기록(흐린 글씨 제안에 쓰는 것)을 지울까요?\n서버의 셸 기록(~/.bash_history)은 그대로입니다.`, { ok: '지우기' })) {
          TermHistory.clear(this.profile); this.suggest.clear(); toast('지웠습니다.', 'ok', 1200);
        }
      } },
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
    this.retry.onShow();
    if (this.files && this.filesShown) this.files.retry.onShow();
  }

  /* ---------- 현재 폴더 추적 (재연결 때 그 폴더로 돌아가기) ---------- */
  watchCwd() {
    this.cwd = null;
    const take = (d) => { if (d && (d[0] === '/' || d[0] === '~') && this.state === 'open') this.cwd = d.replace(/\s+$/, ''); };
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
    if (m && this.state === 'open') this.cwd = m[1];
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

  setStatus(state, text) {
    this.state = state;
    this.status.className = 'status ' + state;
    this.status.textContent = text;
    this.reBtn.setState(state);
    if (this.embedded) { if (this.opts.onState) this.opts.onState(state); } else App.updateTab(this);
  }

  /** auto: 끊긴 뒤 자동 재연결 시도 */
  async connect(auto) {
    const p = Profiles.byId(this.profile.id) || this.profile;
    this.profile = p;
    const override = await Profiles.credentialsFor(p);
    if (override == null) { this.setStatus('closed', '취소됨 — Enter 로 다시 연결'); return; }
    this.setStatus('connecting', `${p.host}:${p.port} 연결 중…`);
    // 다시 연결할 때는 성공하면 구분선만 남긴다
    if (!this.everOpen) this.term.write(`\x1b[90m${p.username ? p.username + '@' : ''}${p.host}:${p.port} 에 연결 중…\x1b[0m\r\n`);
    const cwd = this.everOpen ? this.cwd : null;
    const opts = { cwd };
    try {
      let r;
      try {
        r = await api.call('term:open', p.id, this.term.cols, this.term.rows, override, opts);
      } catch (e) {
        if (!/인증 실패|로그인 실패/.test(e.message)) throw e;
        this.term.write(`\r\n\x1b[31m[${e.message.split('\n')[0]}]\x1b[0m\r\n`);
        const ov = await Profiles.askAfterAuthFail(p, e.message);
        if (!ov) throw e;
        this.term.write('\x1b[90m다시 연결 중…\x1b[0m\r\n');
        r = await api.call('term:open', p.id, this.term.cols, this.term.rows, ov, opts);
      }
      this.termId = r.id;
      if (this.everOpen) this.writeSeparator(cwd);
      this.everOpen = true;
      this.lostAt = null;
      this.retry.reset();
      this.tail = '';
      if (this.encoding !== r.encoding) await api.call('term:setEncoding', r.id, this.encoding);
      this.setStatus('open', `● ${p.username ? p.username + '@' : ''}${p.host}`);
      registerTerm(r.id, this);
      this.term.focus();
      if (this.opts.onOpen) this.opts.onOpen(this);
    } catch (e) {
      const [msg, ...hint] = e.message.split('\n');
      this.setStatus('closed', '연결 실패');
      // 인증 실패는 다시 시도하지 않는다 (계속 틀리면 서버가 IP 를 막을 수 있음)
      const wait = auto && !isAuthError(e.message) ? this.retry.start() : 0;
      this.term.write(`\r\n\x1b[31m[연결 실패] ${msg}\x1b[0m\r\n${hint.length ? `\x1b[33m${hint.join('\r\n')}\x1b[0m\r\n` : ''}\x1b[90m${this.retryText(wait)}\x1b[0m\r\n`);
    }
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

  onData(s) { this.term.write(s); this.trackPrompt(s); }

  /** reason: 'exit'(사용자가 exit/logout) | 'lost'(연결 끊김) */
  onExit(msg, reason) {
    if (this.termId) TermRegistry.delete(this.termId);
    this.termId = null;
    this.lostAt = new Date();
    const byUser = reason === 'exit';
    this.setStatus('closed', byUser ? '셸 종료' : '연결 끊김');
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
    if (!noConfirm && this.state === 'open' && Settings.get('confirmCloseTerm')) {
      const ok = await confirmBox('터미널 닫기', `${this.title} 연결을 종료할까요?`, { ok: '닫기' });
      if (!ok) return false;
    }
    this.retry.stop();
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
api.on('term:autoEncoding', (id, e) => { const t = TermRegistry.get(id); if (t) t.onAutoEncoding(e); else pendTerm(id, ['enc', e]); });
api.on('term:exit', (id, msg, reason) => { const t = TermRegistry.get(id); if (t) t.onExit(msg, reason); else pendTerm(id, ['exit', msg, reason]); });
