'use strict';
/**
 * 내장 편집기의 실행 칸: 저장하고, 그 파일의 폴더에서 명령을 실행하고, 결과의 "파일:줄" 을 누르면 그 줄로 간다.
 * 처음에는 명령을 보여 주기만 하고, 사용자가 한 번 실행한 명령만 단축키(Shift+F10)로 바로 다시 실행한다.
 */
let editRunSeq = 0;
const RUN_LINES = 5000; // 화면에 남기는 줄 수
const EditRuns = {
  live: new Map(), // runId → EditorTab
  read(k) { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch (_) { return {}; } },
  /** 이 파일에서 마지막으로 실행한 명령 */
  of(tab) { return this.read('editorRuns')[`${tab.profile.id}|${tab.path}`] || ''; },
  /** 같은 폴더의 다른 파일에서 쓴 명령 (make 등) */
  near(tab) { return (this.read('editorRunDirs')[`${tab.profile.id}|${tab.dir}`] || []).slice(0, 3); },
  keep(tab, cmd) {
    const put = (k, key, v) => { const o = this.read(k); delete o[key]; o[key] = v; localStorage.setItem(k, JSON.stringify(Object.fromEntries(Object.entries(o).slice(-200)))); };
    put('editorRuns', `${tab.profile.id}|${tab.path}`, cmd);
    put('editorRunDirs', `${tab.profile.id}|${tab.dir}`, [cmd, ...this.near(tab).filter((x) => x !== cmd)].slice(0, 3));
  },
};

Object.assign(EditorTab.prototype, {
  buildRun() {
    const B = (label, title, fn, cls = '') => el('button.btn.small' + cls, { type: 'button', title, onclick: fn }, label);
    this.runIn = el('input.input.mono', { spellcheck: false, placeholder: '서버에서 실행할 명령', value: EditRuns.of(this), onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); this.runCmd(this.runIn.value); } } });
    this.goBtn = B('▶ 저장하고 실행', '저장한 뒤 이 명령을 서버에서 실행 (Enter)', () => this.runCmd(this.runIn.value), '.primary');
    this.stopBtn = B('■ 멈추기', '실행 중인 명령 멈추기', () => this.stopRun(), '.danger.hidden');
    this.runState = el('span.ed-run-state');
    this.runOut = el('div.ed-run-out', { tabindex: 0 });
    this.runTips = el('span.ed-run-tips');
    this.runEl.append(
      el('div.ed-run-bar', this.runIn, this.goBtn, this.stopBtn, B('✕', '닫기 (Esc)', () => this.closeRun())),
      el('div.ed-run-bar', this.runTips, el('span.spacer'), this.runState), this.runOut);
  },
  drawTips() {
    const chip = (name, cmd) => el('button.btn.small', { type: 'button', title: cmd, onclick: () => { this.runIn.value = cmd; this.runIn.focus(); } }, name);
    const list = EditLang.commands(this.label, this.name), had = new Set(list.map((x) => x[1]));
    this.runTips.replaceChildren(...list.map(([n, c]) => chip(n, c)), ...EditRuns.near(this).filter((c) => !had.has(c)).map((c) => chip(c.length > 30 ? c.slice(0, 29) + '…' : c, c)));
    if (!this.runTips.children.length) this.runTips.append(el('span.muted.small', `${this.dir} 폴더에서 실행합니다. 예) make`));
  },

  openRun() {
    const f = Editors.filesOf(this.profile.id);
    if (!Profiles.isSSH(this.profile)) return toast('이 서버에서는 명령을 실행할 수 없습니다. SSH 서버에서만 됩니다.', 'info', 3500);
    if (!f) return toast('서버에 연결되어 있지 않습니다. 이 서버를 다시 연결한 뒤 하세요.', 'error', 4000);
    if (!this.runIn) this.buildRun();
    this.drawTips();
    if (!this.runIn.value) this.runIn.value = (EditLang.commands(this.label, this.name)[0] || [])[1] || '';
    this.runEl.classList.remove('hidden');
    this.cm.refresh();
    this.cm.scrollIntoView(null, 20);
    this.runIn.focus();
    this.runIn.select();
  },
  closeRun() {
    this.runEl.classList.add('hidden');
    this.clearErrs();
    this.cm.refresh();
    this.cm.focus();
  },
  /** 단축키: 이 파일에서 실행해 본 명령이 있으면 바로, 없으면 명령부터 보여 준다 */
  runKey() {
    const cmd = EditRuns.of(this);
    this.openRun();
    if (cmd && this.runIn && !this.runEl.classList.contains('hidden')) { this.runIn.value = cmd; this.runCmd(cmd); }
  },

  async runCmd(cmd) {
    cmd = cmd.trim();
    if (!cmd) return this.runIn.focus();
    if (this.runId) return toast('아직 실행 중입니다. 먼저 멈추세요.', 'info', 2000);
    this.runId = 'pending';
    try {
      if (this.dirty && !this.lossy && !(await this.save())) return;
      const f = Editors.filesOf(this.profile.id);
      if (!f) return toast('서버에 연결되어 있지 않습니다. 이 서버를 다시 연결한 뒤 하세요.', 'error', 4000);
      EditRuns.keep(this, cmd);
      this.clearErrs();
      this.runOut.replaceChildren();
      this.runTail = '';
      this.runCtx = { dir: this.dir, file: this.path };
      const id = this.runId = 'run' + (++editRunSeq) + '_' + Date.now().toString(36), t0 = Date.now();
      EditRuns.live.set(id, this);
      this.setRunState('실행 중…', '');
      this.goBtn.classList.add('hidden'); this.stopBtn.classList.remove('hidden');
      let state;
      try {
        const r = await api.call('editor:run', id, f.fsId, this.dir, cmd);
        this.addOut('', true);
        const bad = this.errs.filter((x) => x.bad).length, n = bad || this.errs.length, sec = ((Date.now() - t0) / 1000).toFixed(1);
        const tip = n ? ` · ${bad ? '오류' : '경고'} ${n}곳 (${Keys.label('edit.nextErr')} 로 이동)` : '';
        state = r.stopped ? ['멈췄습니다', ''] : r.code === 0 ? [`✔ 끝남 (${sec}초)${tip}`, 'ok'] : [`✘ 실패 (종료 코드 ${r.code ?? '?'}, ${sec}초)${tip}`, 'err'];
        if (!r.stopped && !this.runOut.children.length) this.runOut.append(el('div.muted', '출력이 없습니다.'));
      } catch (e) { this.addOut('', true); state = ['실행하지 못했습니다: ' + e.message, 'err']; } finally { EditRuns.live.delete(id); }
      this.setRunState(...state);
    } finally {
      this.runId = null;
      this.goBtn.classList.remove('hidden'); this.stopBtn.classList.add('hidden');
    }
  },
  setRunState(text, cls) { this.runState.textContent = text; this.runState.title = text; this.runState.className = 'ed-run-state ' + cls; },
  stopRun() { if (this.runId && this.runId !== 'pending') api.call('editor:stop', this.runId).catch(() => {}); },

  addOut(text, end) {
    const parts = ((this.runTail || '') + text).split('\n');
    this.runTail = end ? '' : parts.pop();
    if (end && parts[parts.length - 1] === '') parts.pop();
    if (!parts.length) return;
    const box = this.runOut, stick = box.scrollHeight - box.scrollTop - box.clientHeight < 30, frag = document.createDocumentFragment();
    for (let s of parts) {
      s = s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/^.*\r(?=[^\r])/, '').replace(/\r$/, '');
      const at = s.length < 2000 ? EditLang.place(s, this.runCtx) : null, div = el('div.run-line', s || '\u200b');
      if (at) this.addErr(at, div);
      frag.append(div);
    }
    box.append(frag);
    while (box.children.length > RUN_LINES) box.firstChild.remove();
    if (stick) box.scrollTop = box.scrollHeight;
  },
  addErr(at, div) {
    const err = { ...at, div };
    div.classList.add('go', at.bad ? 'bad' : 'warn');
    div.title = `${at.path} ${at.line}번째 줄로 가기`;
    div.addEventListener('click', () => this.goErr(err));
    if (at.path === this.path && at.line <= this.cm.lineCount()) {
      // 고치는 동안 줄이 밀려도 따라가게 줄 자체를 기억한다
      err.h = this.cm.addLineClass(at.line - 1, 'background', at.bad ? 'ed-err' : 'ed-warned');
    }
    this.errs.push(err);
  },
  clearErrs() {
    for (const e of this.errs) if (e.h) this.cm.removeLineClass(e.h, 'background', e.bad ? 'ed-err' : 'ed-warned');
    this.errs = [];
    this.errAt = -1;
  },
  goErr(e) {
    this.errAt = this.errs.indexOf(e);
    for (const x of this.runOut.querySelectorAll('.run-line.on')) x.classList.remove('on');
    e.div.classList.add('on');
    if (e.div.isConnected) e.div.scrollIntoView({ block: 'nearest' });
    if (e.path !== this.path) { Editors.leave(this); return Editors.openAt(this.profile.id, e.path, { line: e.line - 1, ch: Math.max(0, e.col - 1) }); }
    const n = e.h && this.cm.getLineNumber(e.h);
    return this.goTo({ line: n ?? e.line - 1, ch: e.col ? Math.min(e.col - 1, (this.cm.getLine(n ?? e.line - 1) || '').length) : 0 });
  },
  /** 오류가 있으면 오류만, 없으면 경고도 */
  stepErr(d) {
    const bad = this.errs.filter((e) => e.bad), list = bad.length ? bad : this.errs;
    if (!list.length) return toast(`오류 줄이 없습니다. ${Keys.label('edit.run')} 로 실행하거나 검사해 보세요.`, 'info', 2500);
    const i = list.indexOf(this.errs[this.errAt]);
    return this.goErr(list[i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length]);
  },
});

api.on('editor:out', (id, text) => { const t = EditRuns.live.get(id); if (t) t.addOut(text); });
