'use strict';
/* 스크립트 탭: 원격 자동화 / 로컬 스크립트(cmd, ps1, py, js, sh, vbs) 작성·실행 */

const LocalRuns = new Map(); // runId → ScriptsTab
let localRunSeq = 0;

const REMOTE_HELP = `한 줄에 명령 하나씩 터미널에 입력합니다. 셸 프롬프트($ # >)가 다시 나오면 다음 줄로 넘어갑니다.
# 주석
@expect 패턴 => 응답     출력에 패턴이 나오면 응답 입력 (이후 계속 유효)
@wait 패턴               출력에 패턴이 나올 때까지 대기
@send 텍스트             그대로 입력 + 엔터 (프롬프트를 기다리지 않음)
@type 텍스트             엔터 없이 입력
@key ctrl-c | ctrl-d | enter | tab | esc
@sleep 2                 2초 대기
@timeout 300             이후 명령의 제한 시간(초, 기본 120)
@prompt 패턴             셸 프롬프트 모양 직접 지정 (예: SQL> )
@echo 메시지             상태 표시줄에 메시지
치환: {password} = 접속에 성공한 비밀번호, {pw:목록이름} = 서버 비밀번호 목록의 항목, {user} {host} {port}
      {ask:이름} = 실행할 때 물어보는 값 (저장하지 않음, 예약 실행에서는 쓸 수 없음)
패턴은 정규식, 앞에 (?i) 를 붙이면 대소문자 무시.
비밀번호 프롬프트(Password:, 암호:, 비밀번호:)는 "기본 자동 응답"이 켜져 있으면 {password} 로 자동 입력됩니다.

예)
@expect (?i)password for .*: => {password}
sudo -i
@prompt SQL>\\s*$
sqlplus / as sysdba
select sysdate from dual;
exit`;

const LOCAL_HELP = `이 PC에서 스크립트를 실행하고 출력을 아래 창에 보여줍니다. 출력 창에 직접 입력할 수도 있습니다.
프롬프트 자동 응답: 출력 끝이 패턴과 맞으면 응답을 입력합니다. (cmd 의 set /p, PowerShell Read-Host, Python input() 등)
환경변수: RM_HOST RM_PORT RM_USER RM_PROTOCOL RM_PASSWORD  (대상 서버를 고른 경우)
          RM_PW_1, RM_PW_1_LABEL, RM_PW_2 …   (대상 서버의 비밀번호 목록, 옵션을 켠 경우)
비밀번호는 임시 파일에 쓰지 않고 환경변수/표준입력으로만 전달됩니다.

cmd 예)  set /p PW=Password:     → 자동 응답으로 비밀번호가 들어감
         echo %RM_USER%@%RM_HOST%
PowerShell 예)  $pw = Read-Host "Password"
Python 예)  import os; print(os.environ["RM_HOST"]); pw = input("Password: ")`;

class ScriptsTab {
  constructor() {
    this.kind = 'scripts';
    this.title = '📜 스크립트';
    this.state = 'open';
    this.items = [];
    this.cur = null;
    this.runId = null;
    this.build();
    this.reload();
  }

  async reload(selectId) {
    this.items = await api.call('scripts:list');
    this.renderList();
    const sel = this.items.find((x) => x.id === (selectId || (this.cur && this.cur.id))) || this.items[0];
    if (sel) this.select(sel); else this.newScript('remote');
  }

  build() {
    this.list = el('div.sc-list', { title: '스크립트 파일(.json .cmd .ps1 .py .sh …)을 여기에 끌어다 놓으면 가져옵니다' });
    this.list.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); this.list.classList.add('drop-hover'); } });
    this.list.addEventListener('dragleave', () => this.list.classList.remove('drop-hover'));
    this.list.addEventListener('drop', (e) => {
      this.list.classList.remove('drop-hover');
      const f = e.dataTransfer.files[0];
      if (!f) return;
      e.preventDefault(); e.stopPropagation();
      this.importScripts(api.pathForFile(f));
    });
    this.editor = el('div.sc-editor');
    // 고칠 때마다 저장 안 한 내용이 있는지 확인해 목록에 ● 를 붙인다 (✕·규칙 추가처럼 누르는 것도 있어 click 까지)
    for (const ev of ['input', 'change', 'click']) this.editor.addEventListener(ev, () => this.markDirty());
    this.runInfo = el('span.muted.small');
    this.stopBtn = el('button.btn.small.danger.hidden', { onclick: () => this.runId && api.call('local:stop', this.runId) }, '■ 중지');
    this.out = el('div.sc-out');
    this.outHead = el('div.sc-run-head', el('b', '실행 결과'), this.runInfo, el('span.spacer'), this.stopBtn,
      el('button.btn.small', { onclick: () => { if (this.term) this.term.clear(); if (!this.runId) this.showOut(false); } }, '지우기'));
    this.showOut(false);
    this.el = el('div.tabview.scripts-view',
      el('div.sc-left',
        el('div.batch-left-head', el('b', '스크립트'), el('span.spacer'),
          el('button.btn.small', { onclick: (e) => {
            const r = e.target.getBoundingClientRect();
            showMenu(r.left, r.bottom + 2, [
              { label: '서버 자동화 (SSH 터미널)', action: () => this.newScript('remote') },
              { label: '배포 (백업 → 올리기 → 재시작 → 로그 확인)', action: () => this.newScript('deploy') },
              { label: '빌드 → 접속 → 배포 (내 PC 에서 빌드부터)', action: () => this.newScript('build') },
              { label: 'SQL*Plus 실행 → 결과 파일을 서버로 보내기', action: () => this.newScript('sql') },
              { label: `내 PC 스크립트 (${PC.win ? 'cmd/ps1/py/js/sh' : 'sh/py/js'})`, action: () => this.newScript('local') },
            ]);
          } }, '+ 새로')),
        this.list,
        el('div.side-foot',
          el('button.btn.small', { title: '스크립트 가져오기 (묶음 .json 또는 .cmd .bat .ps1 .py .sh … 파일). 목록에 끌어다 놓아도 됩니다', onclick: () => this.importScripts() }, '📥 가져오기'),
          el('button.btn.small', { title: '스크립트 내보내기 (골라서 .json 하나로)', onclick: () => this.exportScripts() }, '📤 내보내기'),
          el('button.btn.small', { title: '배포한 기록을 보고 이전 버전으로 되돌립니다', onclick: () => Deploy.openHistory() }, '🚀 배포 기록 · 되돌리기'))),
      el('div.sc-right', this.editor, this.deployEl = Deploy.panel(), this.outHead, this.out));
  }

  /** 실행 결과 칸. 내 PC 스크립트를 실행한 뒤에만 보이고, 그 전에는 접어서 편집 칸을 넓게 쓴다 */
  showOut(on) {
    this.hasOut = on;
    const show = on && !!this.cur && this.cur.kind === 'local';
    this.outHead.classList.toggle('hidden', !show);
    this.out.classList.toggle('hidden', !show);
    if (!show) return;
    this.initTerm();
    try { this.fit.fit(); } catch (_) {}
  }

  initTerm() {
    if (this.term) return;
    this.term = new Terminal({
      fontFamily: Settings.get('termFont'), fontSize: Math.max(10, (Settings.get('termFontSize') || 14) - 1),
      theme: Settings.termTheme(), convertEol: true, scrollback: Settings.get('termScrollback'), cursorBlink: true,
    });
    this.fit = new FitAddon.FitAddon();
    this.term.loadAddon(this.fit);
    this.term.open(this.out);
    TermLight.attach(this.term);
    // 입력: 로컬 에코 후 줄 단위로 전송 (stdin 이 파이프라서 직접 에코해야 함)
    let line = '';
    this.term.onData((d) => {
      if (!this.runId) return;
      for (const ch of d) {
        if (ch === '\r') { this.term.write('\r\n'); api.localInput(this.runId, line + '\r\n'); line = ''; }
        else if (ch === '\x7f' || ch === '\b') { if (line) { line = line.slice(0, -1); this.term.write('\b \b'); } }
        else if (ch === '\x03') { api.call('local:stop', this.runId); }
        else if (ch >= ' ' || ch === '\t') { line += ch; this.term.write(ch); }
      }
    });
    new ResizeObserver(() => { try { this.fit.fit(); } catch (_) {} }).observe(this.out);
  }

  applySettings() {
    if (!this.term) return;
    this.term.options.theme = Settings.termTheme();
    this.term.options.scrollback = Settings.get('termScrollback');
    if (this.term.wakeCursor) this.term.wakeCursor();
    this.term.options.fontFamily = Settings.get('termFont');
    this.term.options.fontSize = Math.max(10, (Settings.get('termFontSize') || 14) - 1);
    try { this.fit.fit(); } catch (_) {}
  }

  onShow() { setTimeout(() => this.showOut(this.hasOut), 0); }

  renderList() {
    this.list.innerHTML = '';
    for (const sc of this.items) {
      this.list.append(el('div.sc-item' + (this.cur && this.cur.id === sc.id ? '.active' : ''), {
        dataset: { id: sc.id },
        onclick: () => this.pick(sc),
        oncontextmenu: (e) => {
          e.preventDefault();
          showMenu(e.clientX, e.clientY, [
            { label: '▶ 실행', action: async () => { if (await this.pick(sc)) this.run(); } },
            { label: '📤 내보내기 (.json)…', action: () => this.exportScripts([sc.id]) },
            { label: `💾 ${sc.kind === 'local' ? '원본 스크립트 파일' : '텍스트 파일'}로 저장…`, action: () => this.saveRaw(sc) },
            { label: '복제', action: async () => { if (!(await this.leave())) return; const { id, ...rest } = this.items.find((x) => x.id === sc.id) || sc; const n = await api.call('scripts:save', { ...rest, name: sc.name + ' (복사)' }); this.reload(n.id); } },
            '-',
            { label: '삭제', danger: true, action: () => this.remove(sc) },
          ]);
        },
      }, el('span.sc-kind' + (sc.kind === 'local' ? '.local' : ''), sc.kind === 'local' ? '내 PC' : '서버'), el('span.sc-dirty', { title: '저장하지 않은 내용이 있습니다' }, '●'), el('span.sc-name', sc.name),
      sc.schedule && sc.schedule.enabled ? el('span.sc-sched', { title: Schedule.describe(sc.schedule) + (Schedule.next[sc.id] ? '\n다음 실행: ' + fmtDate(Schedule.next[sc.id]) : '\n⚠ 실행되지 않습니다. ' + Schedule.noNext(sc)) }, Schedule.next[sc.id] ? '⏰' : '⚠') : null));
    }
    this.markDirty();
  }

  /* ---------- 저장하지 않은 내용 ---------- */
  get dirty() { return !!this.collect && JSON.stringify(this.collect()) !== this.opened; }

  markDirty() {
    const on = this.dirty;
    for (const r of this.list.children) r.classList.toggle('dirty', on && !!this.cur && r.dataset.id === this.cur.id);
    if (this.saveBtn) this.saveBtn.textContent = (on ? '● ' : '💾 ') + '저장 (Ctrl+S)';
  }

  /** 다른 스크립트로 옮기거나 탭을 닫기 전에: 고친 내용이 있으면 묻는다. false = 그대로 머문다 */
  async leave(go = '이동') {
    if (!this.dirty) return true;
    const r = await modal({
      title: '저장하지 않은 스크립트',
      body: el('div.pre', `"${this.collect().name}" 에 고친 내용이 있습니다. 저장할까요?`),
      buttons: [{ label: '계속 편집', value: null }, { label: '버리기', danger: true, value: 'drop' }, { label: `저장하고 ${go}`, primary: true, focus: true, value: 'save' }],
    });
    if (!r) return false;
    if (r === 'drop') return true;
    try { await this.save(true); return true; } catch (e) { toast('저장 실패: ' + e.message, 'error'); return false; }
  }

  /** 목록에서 고르기. 이미 보고 있는 것이면 고치던 내용을 그대로 둔다 */
  async pick(sc) {
    if (this.cur && sc.id && this.cur.id === sc.id) return true;
    if (!(await this.leave())) return false;
    this.select(this.items.find((x) => x.id === sc.id) || sc);
    return true;
  }

  /* ---------- 내보내기 / 가져오기 ---------- */
  async exportScripts(preselect) {
    if (!this.items.length) return toast('내보낼 스크립트가 없습니다.', 'error');
    const sel = new Set(preselect && preselect.length ? preselect : this.items.map((x) => x.id));
    const list = el('div.target-list.pick-list');
    const count = el('span.muted.small');
    const draw = () => {
      list.innerHTML = '';
      for (const sc of this.items) {
        const cb = el('input', { type: 'checkbox', checked: sel.has(sc.id) });
        cb.addEventListener('change', () => { cb.checked ? sel.add(sc.id) : sel.delete(sc.id); draw(); });
        list.append(el('label.pick-item', { style: { paddingLeft: '4px' } }, cb, el('span.sc-kind' + (sc.kind === 'local' ? '.local' : ''), sc.kind === 'local' ? '내 PC' : '서버'), el('span', sc.name)));
      }
      count.textContent = `${sel.size} / ${this.items.length}개 선택`;
    };
    draw();
    const ok = await modal({
      title: '📤 스크립트 내보내기', width: 560,
      body: el('div',
        el('div.hint', '고른 스크립트를 파일(.json) 하나로 저장합니다. 대상 서버는 호스트/사용자 정보로 저장되어, 다른 PC의 목록에 같은 서버가 있으면 자동으로 연결됩니다. 비밀번호는 들어가지 않습니다 (자동 응답 규칙에 직접 적은 값은 그대로 들어가니 주의하세요).'),
        el('div.inline', { style: { margin: '8px 0 4px' } },
          el('button.btn.small', { type: 'button', onclick: () => { this.items.forEach((x) => sel.add(x.id)); draw(); } }, '전체 선택'),
          el('button.btn.small', { type: 'button', onclick: () => { sel.clear(); draw(); } }, '선택 해제'),
          el('span.spacer'), count),
        list),
      buttons: [{ label: '취소', value: false }, { label: '파일로 저장…', primary: true, value: true,
        validate: () => { if (!sel.size) { toast('내보낼 스크립트를 고르세요.', 'error'); return false; } return true; } }],
    });
    if (!ok) return;
    try {
      const ids = [...sel];
      const one = ids.length === 1 ? this.items.find((x) => x.id === ids[0]) : null;
      const res = await api.call('scripts:export', ids, one ? one.name.replace(/[\\/:*?"<>|\s]+/g, '_') : 'remote-scripts');
      if (res) toast(`스크립트 ${res.count}개를 내보냈습니다.\n${res.file}`, 'ok', 5000);
    } catch (e) { toast('내보내기 실패: ' + e.message, 'error'); }
  }

  async importScripts(file) {
    if (!(await this.leave())) return;
    let peek;
    try {
      peek = await api.call('scripts:pickImport', file || null);
      if (!peek) return;
    } catch (e) { return toast('가져오기 실패: ' + e.message, 'error', 5000); }
    const opts = {};
    if (peek.type === 'bundle') {
      const sel = new Set(peek.items.map((it) => it.idx));
      const list = el('div.target-list.pick-list');
      for (const it of peek.items) {
        const cb = el('input', { type: 'checkbox', checked: true });
        cb.addEventListener('change', () => { cb.checked ? sel.add(it.idx) : sel.delete(it.idx); });
        list.append(el('label.pick-item', { style: { paddingLeft: '4px' } }, cb, el('span.sc-kind' + (it.kind === 'local' ? '.local' : ''), it.kind === 'local' ? '내 PC' : '서버'), el('span', it.name),
          it.kind !== 'local' && it.runsHere ? el('span.dup-mark', { title: '이 스크립트에는 이 PC 에서 실행하는 명령(@local)이 들어 있습니다. 실행하기 전에 내용을 확인하세요' }, '내 PC 명령 있음') : null,
          it.dup ? el('span.dup-mark', { title: '같은 이름이 있어 이름 뒤에 (2) 를 붙여 추가합니다' }, '같은 이름 있음') : null));
      }
      const ok = await modal({
        title: '📥 스크립트 가져오기', width: 560,
        body: el('div', el('div.hint.break', peek.file), list,
          el('div.hint', '새 스크립트로 추가합니다. 대상 서버는 이 PC의 서버 목록에서 같은 호스트/사용자를 찾아 연결합니다.')),
        buttons: [{ label: '취소', value: false }, { label: '가져오기', primary: true, value: true,
          validate: () => { if (!sel.size) { toast('가져올 스크립트를 고르세요.', 'error'); return false; } return true; } }],
      });
      if (!ok) return;
      opts.indices = [...sel];
    } else {
      // 스크립트 파일 하나: 어디서 실행할지 고름
      const nm = 'k' + Math.random().toString(36).slice(2);
      const local = el('input', { type: 'radio', name: nm, checked: peek.items[0].kind === 'local' });
      const remote = el('input', { type: 'radio', name: nm, checked: peek.items[0].kind !== 'local' });
      const interpLabel = peek.interp ? (State.info.interps.find((x) => x.id === peek.interp) || {}).label : null;
      const kind = await modal({
        title: '📥 스크립트 파일 가져오기', width: 520,
        body: el('div', el('div.hint.break', peek.file),
          el('div.field-label', { style: { marginTop: '8px' } }, '어디서 실행할까요?'),
          el('div.radio-row', { style: { flexDirection: 'column', gap: '6px' } },
            el('label', local, `이 PC에서 실행 (내 PC 스크립트${interpLabel ? ' · ' + interpLabel : ''})`),
            el('label', remote, '서버의 SSH 터미널에 한 줄씩 입력 (서버 자동화)')),
          el('div.hint', '파일 내용이 스크립트로 복사됩니다. 한글은 UTF-8 / CP949(메모장 ANSI) 를 자동으로 알아봅니다.')),
        buttons: [{ label: '취소', value: null }, { label: '가져오기', primary: true, value: () => (local.checked ? 'local' : 'remote') }],
      });
      if (!kind) return;
      opts.kind = kind;
    }
    try {
      const res = await api.call('scripts:import', peek.file, opts);
      await this.reload(res.ids[0]);
      toast(`스크립트 ${res.count}개를 가져왔습니다.` + (res.unmatched ? `\n대상 서버 ${res.unmatched}개는 이 PC의 목록에 같은 서버가 없어 비워 두었습니다.` : ''), 'ok', 5000);
    } catch (e) { toast('가져오기 실패: ' + e.message, 'error', 5000); }
  }

  async saveRaw(sc) {
    try {
      if (this.cur && this.cur.id === sc.id) await this.save(true);
      const f = await api.call('scripts:saveRaw', sc.id);
      if (f) toast('저장했습니다: ' + f, 'ok', 4000);
    } catch (e) { toast('저장 실패: ' + e.message, 'error'); }
  }

  async newScript(kind) {
    if (!(await this.leave())) return;
    const deploy = { deploy: '새 배포', build: '새 빌드·배포', sql: '새 SQL 결과 보내기' }[kind];
    if (deploy) return this.select({ ...(await api.call('deploy:example', kind)), name: deploy, targets: [] });
    this.select(kind === 'local'
      ? { name: '새 내 PC 스크립트', kind: 'local', interp: State.info.defaultInterp, content: PC.win ? '@echo off\r\necho %RM_USER%@%RM_HOST%\r\n' : 'echo "$RM_USER@$RM_HOST"\n', useDefault: true, responders: [] }
      : { name: '새 서버 자동화', kind: 'remote', content: '# 한 줄에 명령 하나\n', useDefault: true, responders: [], targets: [] });
  }

  select(sc) {
    this.cur = JSON.parse(JSON.stringify(sc));
    this.collect = null;
    this.renderList();
    this.renderEditor();
    this.opened = JSON.stringify(this.collect());
    this.markDirty();
  }

  renderEditor() {
    const sc = this.cur;
    const ed = this.editor;
    ed.innerHTML = '';
    const row = (label, input, hint) => el('div.form-row', el('label.form-label', label), el('div.form-input', input, hint ? el('div.hint', hint) : null));
    const f = {};
    f.name = el('input.input', { value: sc.name || '' });
    f.content = el('textarea.input.sc-content', { spellcheck: false }, sc.content || '');
    f.content.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); }
      if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); this.run(); }
      if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); this.save(); }
    });
    f.useDefault = el('input', { type: 'checkbox', checked: sc.useDefault !== false });

    // 대상 프로파일
    const targets = new Set(sc.targets || []);
    const profs = Profiles.grouped(State.profiles).flatMap(([, ps]) => ps); // 왼쪽 서버 목록과 같은 순서
    let pick = null;
    const runBtn = el('button.btn.primary', { onclick: () => this.run() }, sc.kind === 'local' ? '▶ 실행 (Ctrl+Enter)' : '▶ 대상 서버에서 실행');
    // 한 서버씩: 직접 고르지 않았으면 배포 단계가 있을 때만 켜진다. 서버를 둘 이상 골랐을 때만 보인다
    let one = sc.oneByOne;
    const oneCb = el('input', { type: 'checkbox' });
    const oneRow = el('label.check.sc-one', oneCb, ' 한 서버씩 차례로 실행하고, 실패하면 남은 서버는 시작하지 않음');
    const syncOne = () => { oneCb.checked = one == null ? Deploy.has(f.content.value) : one; oneRow.classList.toggle('hidden', targets.size < 2); drawBlind(); };
    oneCb.addEventListener('change', () => { one = oneCb.checked; drawBlind(); });
    f.failStop = el('input', { type: 'checkbox', checked: !!sc.failStop, onchange: () => drawBlind() });
    const failRow = el('label.check.sc-fail', { title: '명령마다 종료 코드를 확인합니다. 찾는 글이 없을 때의 grep 처럼 오류가 아니어도 0 이 아닌 명령이 있으면 거기서 멈춥니다.\nsqlplus 같은 프로그램 안에서 입력하는 줄은 확인하지 않습니다' }, f.failStop, ' 명령이 실패하면(종료 코드가 0 이 아니면) 거기서 멈춤');
    const blindEl = el('div.hint.warn-text', BLIND_NOTE);
    const drawBlind = () => blindEl.classList.toggle('hidden', targets.size < 2 || !oneCb.checked || f.failStop.checked);
    f.content.addEventListener('input', syncOne);
    syncOne();
    if (sc.kind === 'local') {
      f.target = el('select.input', el('option', { value: '' }, '(없음 — 환경변수 RM_* 미제공)'),
        profs.map((p) => el('option', { value: p.id }, `${p.group ? p.group + ' / ' : ''}${p.name || p.host}  (${p.username || ''}@${p.host})`)));
      f.target.value = sc.target || '';
    } else {
      pick = new ServerPick({ picked: targets, cls: 'target-list', few: 5, onChange: (n) => {
        const one = n === 1 && State.profiles.find((p) => targets.has(p.id));
        runBtn.disabled = !State.profiles.some((p) => Profiles.isSSH(p));
        runBtn.textContent = n ? `▶ ${one ? runOn([one]) : `${n}개 서버`}에서 실행` : '▶ 대상 서버에서 실행';
        syncOne();
      } });
    }

    // 자동 응답 표
    const rules = (sc.responders || []).map((r) => ({ ...r }));
    const rtable = el('table.resp-table');
    const drawRules = () => {
      rtable.innerHTML = '';
      rtable.append(el('tr', el('td.muted.small', '출력 패턴 (정규식, (?i)=대소문자 무시)'), el('td.muted.small', '응답 ({password} {pw:목록이름} 사용 가능)'), el('td')));
      rules.forEach((r, i) => {
        const pi = el('input.input', { value: r.pattern || '', placeholder: '예) (?i)continue\\? \\(y/n\\)' });
        const ri = el('input.input', { value: r.response || '', placeholder: '예) y' });
        pi.addEventListener('input', () => { r.pattern = pi.value; });
        ri.addEventListener('input', () => { r.response = ri.value; });
        rtable.append(el('tr', el('td', pi), el('td', ri), el('td', el('button.icon-btn.tiny.del', { type: 'button', title: '삭제', onclick: () => { rules.splice(i, 1); drawRules(); } }, '✕'))));
      });
      rtable.append(el('tr', el('td', { colSpan: 3 }, el('button.btn.small', { onclick: () => { rules.push({ pattern: '', response: '' }); drawRules(); } }, '+ 규칙 추가'))));
    };
    drawRules();

    // 이름·명령·대상 서버만 먼저 보이고 나머지는 접어 둔다. 쓰고 있는 것이 있으면 펼친 채로
    const fold = (title, state, open, ...rows) => el('details.adv', { open: !!open }, el('summary', title, el('span.muted.small', '  ' + state)), ...rows);
    const autoState = (sc.useDefault !== false ? '비밀번호 자동 입력 켜짐' : '비밀번호 자동 입력 꺼짐') + (rules.length ? ` · 규칙 ${rules.length}개` : '');
    const autoUsed = rules.length > 0 || sc.useDefault === false;
    const parts = [row('이름', f.name)];
    if (sc.kind === 'local') {
      f.interp = el('select.input', { style: { width: 'auto' } }, el('option', { value: 'auto' }, '자동 (파일 확장자)'),
        State.info.interps.map((it) => el('option', { value: it.id }, it.label)),
        sc.interp && sc.interp !== 'auto' && !State.info.interps.some((it) => it.id === sc.interp) ? el('option', { value: sc.interp }, sc.interp + ' (Windows 에서만 실행)') : null);
      f.interp.value = sc.interp || State.info.defaultInterp;
      f.filePath = el('input.input', { value: sc.filePath || '', placeholder: '비워두면 아래 내용을 실행. 기존 파일을 실행하려면 경로 지정' });
      const pick = el('button.btn.small', { type: 'button', onclick: async () => {
        const r = await api.call('dialog:openFile', { filters: [{ name: '스크립트', extensions: ['cmd', 'bat', 'ps1', 'py', 'js', 'sh', 'vbs', 'exe'] }, { name: '모든 파일', extensions: ['*'] }] });
        if (r) { f.filePath.value = r; f.interp.value = 'auto'; syncFile(); }
      } }, '찾아보기');
      f.args = el('input.input.mono', { value: sc.args || '', placeholder: `인수 (예: -v "${PC.win ? 'D:\\' : '/home/me/'}작업 폴더")` });
      f.cwd = el('input.input', { value: sc.cwd || '', placeholder: '작업 폴더 (비우면 스크립트 폴더 또는 홈)' });
      f.outEnc = el('select.input', { style: { width: 'auto' } }, el('option', { value: '' }, '자동'), State.encodings.map((e) => el('option', { value: e.id }, e.label)));
      f.outEnc.value = sc.outEnc || '';
      f.vaultEnv = el('input', { type: 'checkbox', checked: !!sc.vaultEnv });
      const contentRow = row('내용', f.content);
      const syncFile = () => { contentRow.style.display = f.filePath.value.trim() ? 'none' : ''; };
      f.filePath.addEventListener('input', syncFile);
      parts.push(
        row('실행 방식', el('div.inline', f.interp, el('span.muted', '출력 인코딩'), f.outEnc)),
        row('파일', el('div.inline', f.filePath, pick)),
        contentRow,
        row('대상 서버', f.target, '고르면 RM_HOST / RM_USER / RM_PASSWORD 등이 환경변수로 들어가고 {password} 자동 응답에 쓰입니다.'),
        row('', el('details.help', el('summary', '도움말'), el('pre', LOCAL_HELP))),
        fold('실행 옵션', '인수, 작업 폴더, 자동 응답 …', sc.args || sc.cwd || sc.vaultEnv || autoUsed,
          row('인수', f.args),
          row('작업 폴더', f.cwd),
          row('자동 응답', el('div', el('label.check', f.useDefault, ' 비밀번호 프롬프트(Password: / 암호: …)에 {password} 기본 응답'), rtable)),
          row('', el('label.check', f.vaultEnv, ' 대상 서버의 비밀번호 목록 전체를 환경변수(RM_PW_1, RM_PW_2 …)로 제공'))));
      syncFile();
    } else {
      parts.push(
        row('명령', f.content),
        row('', el('div.sc-under', el('details.help', el('summary', '문법 도움말'), el('pre', REMOTE_HELP + DEPLOY_HELP)), el('button.btn.small', { type: 'button', title: '파일 올리기, 로그 확인 같은 배포 단계를 골라 커서 자리에 넣습니다', onclick: () => Deploy.addStep(f.content) }, '＋ 배포 단계 추가'))),
        row('대상 서버', el('div', pick.bar, pick.list, oneRow, failRow, blindEl), '실행하면 고른 서버마다 터미널 탭을 열고 스크립트를 실행합니다. 열린 터미널에서는 ⋯ 터미널 더보기의 "▶ 스크립트 실행"으로도 실행할 수 있습니다.'),
        fold('자동 응답', autoState, autoUsed,
          row('', el('div', el('label.check', f.useDefault, ' 비밀번호 프롬프트(Password: / 암호: …)에 {password} 기본 응답'), rtable))));
    }
    const sched = this.sched = Schedule.editor(sc, () => this.save(true), () => this.confirmRun());
    const schedFold = fold('⏰ 예약 실행 · 실행 기록', Schedule.describe(sc.schedule), sc.schedule && sc.schedule.enabled, row('', sched.el));
    sched.onState = (s) => { schedFold.querySelector('summary').lastChild.textContent = '  ' + Schedule.describe(s); };
    parts.push(schedFold);
    parts.push(el('div.inline.sc-actions',
      runBtn,
      this.saveBtn = el('button.btn', { onclick: () => this.save() }, '💾 저장 (Ctrl+S)'),
      el('span.spacer'),
      sc.id ? el('button.btn.danger', { onclick: () => this.remove(sc) }, '삭제') : null));
    ed.append(...parts);
    if (sc.kind !== 'local') Deploy.history(() => this.cur && this.cur.id, schedFold);

    this.collect = () => {
      const o = { ...sc, name: f.name.value.trim() || '이름 없음', content: f.content.value, useDefault: f.useDefault.checked,
        responders: rules.filter((r) => r.pattern), schedule: sched.get() };
      if (sc.kind === 'local') Object.assign(o, { interp: f.interp.value, filePath: f.filePath.value.trim(), args: f.args.value, cwd: f.cwd.value.trim(), outEnc: f.outEnc.value, target: f.target.value, vaultEnv: f.vaultEnv.checked });
      else { o.targets = [...targets]; if (one != null) o.oneByOne = one; if (f.failStop.checked || sc.failStop) o.failStop = f.failStop.checked; }
      return o;
    };
    this.showOut(this.hasOut);
  }

  async save(silent) {
    const o = this.collect();
    const now = JSON.stringify(o);
    if (this.cur && this.cur.id) o.id = this.cur.id; // 새로 만든 것을 저장한 뒤 또 저장해도 하나로
    const saved = await api.call('scripts:save', o);
    this.cur = saved;
    this.opened = now; // 저장하는 사이에 더 고친 것은 아직 저장 안 된 내용
    this.items = await api.call('scripts:list');
    this.sched.update(saved, o.schedule.enabled);
    if (o.schedule.enabled !== saved.schedule.enabled) this.opened = JSON.stringify({ ...JSON.parse(now), schedule: { ...o.schedule, enabled: saved.schedule.enabled } }); // 이미 끝난 예약이라 꺼졌다
    this.renderList();
    const no = Schedule.noNext(saved);
    if (no) toast(`저장했습니다. 하지만 예약은 실행되지 않습니다. ${no}`, 'error', 8000);
    else if (!silent) toast('저장했습니다.' + (Schedule.next[saved.id] ? ` 다음 실행: ${fmtDate(Schedule.next[saved.id])}` : ''), 'ok', Schedule.next[saved.id] ? 3000 : 1200);
    return saved;
  }

  /** 본체가 예약을 끝냈을 때(한 번만): 열어 둔 편집 화면의 체크도 끈다. 그대로 두면 저장할 때 다시 켜진다 */
  async syncSched() {
    this.items = await api.call('scripts:list');
    const it = this.cur && this.cur.id && this.collect && this.items.find((x) => x.id === this.cur.id), was = it && JSON.parse(this.opened);
    if (it && it.schedule && !it.schedule.enabled && was.schedule && was.schedule.enabled && was.schedule.type === 'once') {
      was.schedule.enabled = false;
      this.opened = JSON.stringify(was);
      this.sched.done(it);
    } else if (it) this.sched.drawNext();
    this.renderList();
  }

  /** 여러 서버나 배포는 ▶ 실행과 같이 어디서 하는지 보이고 묻는다 */
  async confirmRun(sc = this.cur) {
    if (sc.kind === 'local') return true;
    const targets = (sc.targets || []).map((id) => Profiles.byId(id)).filter(Boolean);
    if (!targets.length) { toast('대상 서버를 하나 이상 고르세요.', 'error'); return false; }
    let chk;
    try { chk = await api.call('deploy:check', sc, targets.map((p) => p.id)); } catch (e) { toast('실행하지 않았습니다. ' + e.message, 'error', 8000); return false; }
    if (targets.length < 2 && !chk.deploy) return true;
    return confirmBox(chk.deploy ? '백그라운드로 배포' : '백그라운드로 실행', el('div', runWhere(targets, '📜 ' + sc.name), chk.oneByOne && chk.blind && targets.length > 1 ? el('div.hint.warn-text', BLIND_NOTE) : null), { ok: `${targets.length}개 서버에서 ${chk.deploy ? '배포' : '실행'}`, careful: true });
  }

  async remove(sc) {
    if (!sc.id) return;
    if (!(await confirmBox('스크립트 삭제', `"${sc.name}" 을(를) 삭제할까요?\n삭제하면 ${hot('되돌릴 수 없습니다')}.`, { ok: '삭제', danger: true }))) return;
    await api.call('scripts:delete', sc.id);
    if (this.cur && this.cur.id !== sc.id) { this.items = await api.call('scripts:list'); return this.renderList(); } // 고치던 것은 그대로
    this.cur = this.collect = null; // 지운 것의 고친 내용은 묻지 않는다
    this.reload();
  }

  async run() {
    const sc = await this.save(true);
    if (sc.kind === 'local') return this.runLocal(sc);
    const targets = (sc.targets || []).map((id) => Profiles.byId(id)).filter(Boolean);
    if (!targets.length) return toast('대상 서버를 하나 이상 고르세요.', 'error');
    let chk;
    try { chk = await api.call('deploy:check', sc, targets.map((p) => p.id)); } catch (e) { return toast('실행하지 않았습니다. ' + e.message, 'error', 8000); }
    if (chk.deploy || (targets.length > 1 && chk.oneByOne)) return Deploy.start(this, sc, targets, chk);
    if (targets.length > 1 && !(await confirmBox('스크립트 실행', runWhere(targets, '📜 ' + sc.name), { ok: `${targets.length}개 서버에서 실행`, careful: true }))) return;
    const answers = await Deploy.askAnswers(chk.asks, '📜 ' + sc.name);
    if (!answers) return;
    for (const p of targets) {
      const tab = App.openTerminal(p);
      tab.scriptName = sc.name;
      this.runWhenOpen(tab, { ...sc, answers });
    }
    App.numberTabs(); // 탭 설명에 스크립트 이름
  }

  /** 터미널이 연결되면 스크립트 실행 */
  runWhenOpen(tab, sc) {
    const started = Date.now();
    const iv = setInterval(() => {
      if (tab.state === 'open' && tab.termId) { clearInterval(iv); tab.runScript(sc); }
      else if (tab.state === 'closed' || Date.now() - started > 120000) clearInterval(iv);
    }, 300);
  }

  async runLocal(sc) {
    if (this.runId) {
      if (!(await confirmBox('실행 중', '이미 실행 중인 스크립트가 있습니다.\n새로 실행하면 ' + hot('지금 돌고 있는 것은 중간에 멈춥니다') + '.', { ok: '멈추고 새로 실행', danger: true }))) return;
      await api.call('local:stop', this.runId);
    }
    this.showOut(true);
    const runId = 'lr' + ++localRunSeq + '_' + Date.now();
    this.term.reset();
    this.term.write(`\x1b[90m── ${sc.name} ── ${new Date().toLocaleTimeString()}\x1b[0m\r\n`);
    LocalRuns.set(runId, this);
    this.runId = runId;
    this.stopBtn.classList.remove('hidden');
    this.runInfo.textContent = '실행 중…';
    try {
      await api.call('local:run', runId, sc, sc.target || null);
      this.term.focus();
    } catch (e) {
      LocalRuns.delete(runId);
      this.runId = null;
      this.stopBtn.classList.add('hidden');
      this.runInfo.textContent = '';
      this.term.write(`\x1b[91m실행 실패: ${e.message}\x1b[0m\r\n`);
    }
  }

  onLocalData(text) { this.term && this.term.write(text); }
  onLocalInfo(msg) { this.term && this.term.write(`\x1b[36m[${msg}]\x1b[0m\r\n`); }
  onLocalExit(code) {
    this.runId = null;
    this.stopBtn.classList.add('hidden');
    this.runInfo.textContent = `종료 코드 ${code}`;
    if (this.term) this.term.write(`\r\n\x1b[${code === 0 ? '32' : '91'}m── 종료 (코드 ${code}) ──\x1b[0m\r\n`);
  }

  async onClose() {
    if (this.dirty) { App.activate(this); if (!(await this.leave('닫기'))) return false; }
    if (this.runId) await api.call('local:stop', this.runId);
    return true;
  }
}

api.on('local:data', (id, t) => { const tab = LocalRuns.get(id); if (tab) tab.onLocalData(t); });
api.on('local:info', (id, m) => { const tab = LocalRuns.get(id); if (tab) tab.onLocalInfo(m); });
api.on('local:exit', (id, c) => { const tab = LocalRuns.get(id); if (tab) { LocalRuns.delete(id); tab.onLocalExit(c); } });


/** 한 서버씩 실행하지만 명령의 종료 코드는 보지 않을 때 */
const BLIND_NOTE = '⚠ 지금은 명령이 실패해도 다음 서버로 넘어갑니다. 접속이 안 되거나 @check·@log 가 실패할 때만 멈춥니다.';

/* ---------- 예약 실행 ---------- */
const Schedule = {
  next: {}, // scriptId → 다음 실행 시각
  DAYS: ['일', '월', '화', '수', '목', '금', '토'],

  describe(s) {
    if (!s || !s.enabled) return '예약 안 함';
    if (s.type === 'interval') return `${s.every || 60}분마다`;
    if (s.type === 'once') return `한 번: ${(s.at || '').replace('T', ' ')}`;
    if (s.type === 'weekly') return `매주 ${(s.days || []).map((d) => this.DAYS[d]).join('·')} ${s.time || ''}`;
    return `매일 ${s.time || ''}`;
  },

  /** 켜 두었지만 실행될 시각이 없으면 그 까닭 */
  noNext(sc) {
    const s = sc.schedule;
    if (!s || !s.enabled || this.next[sc.id]) return '';
    if (s.type === 'weekly' && !(s.days || []).length) return '요일을 고르세요.';
    if (s.type === 'once') return s.at ? '이미 지난 시각입니다.' : '날짜와 시각을 고르세요.';
    return '시각을 고르세요.';
  },

  /** 스크립트 편집기 안의 예약 설정 + 실행 기록. ask(): 지금 실행하기 전에 확인 */
  editor(sc, saveFn, ask) {
    const s = { enabled: false, type: 'daily', time: '09:00', days: [1, 2, 3, 4, 5], every: 60, at: '', timeoutMin: 10, notify: 'always', ...(sc.schedule || {}) };
    const on = el('input', { type: 'checkbox', checked: !!s.enabled });
    const type = el('select.input', { style: { width: 'auto' } }, [['daily', '매일'], ['weekly', '요일 지정'], ['interval', 'n분마다'], ['once', '한 번만']].map(([v, l]) => el('option', { value: v }, l)));
    type.value = s.type;
    const time = el('input.input', { type: 'time', value: s.time || '09:00', style: { width: '7.5rem' } });
    const every = el('input.input', { type: 'number', min: 1, value: s.every || 60, style: { width: '6rem' } });
    const at = el('input.input', { type: 'datetime-local', value: s.at || '', style: { width: '14rem' } });
    const days = new Set(s.days || []);
    const dayBox = el('span.inline.sch-days', this.DAYS.map((d, i) => {
      const cb = el('input', { type: 'checkbox', checked: days.has(i) });
      cb.addEventListener('change', () => { cb.checked ? days.add(i) : days.delete(i); });
      return el('label', cb, d);
    }));
    const timeout = el('input.input', { type: 'number', min: 1, value: s.timeoutMin || 10, style: { width: '5rem' } });
    const notify = el('select.input', { style: { width: 'auto' } }, [['always', '항상 알림'], ['error', '실패할 때만 알림'], ['never', '알림 안 함']].map(([v, l]) => el('option', { value: v }, l)));
    notify.value = s.notify || 'always';
    const nextEl = el('span.muted.small');
    const timeWrap = el('span.inline', el('span.muted', '시각'), time);
    const everyWrap = el('span.inline', every, el('span.muted', '분마다'));
    const atWrap = el('span.inline', at);
    const sync = () => {
      const t = type.value;
      timeWrap.style.display = t === 'daily' || t === 'weekly' ? '' : 'none';
      dayBox.style.display = t === 'weekly' ? '' : 'none';
      everyWrap.style.display = t === 'interval' ? '' : 'none';
      atWrap.style.display = t === 'once' ? '' : 'none';
      drawNext();
    };
    const KEYS = ['enabled', 'type', 'time', 'every', 'at'], key = (x) => JSON.stringify([...KEYS.map((k) => x[k]), [...(x.days || [])].sort()]);
    const get = () => ({
      enabled: on.checked, type: type.value, time: time.value, days: [...days].sort(), every: Math.max(1, parseInt(every.value, 10) || 60),
      at: at.value, timeoutMin: Math.max(1, parseFloat(timeout.value) || 10), notify: notify.value,
    });
    let saved = sc.schedule; // 저장되어 있는 예약
    const drawNext = () => {
      const now = get(), n = this.next[sc.id], kept = sc.id && saved && key(saved) === key(now);
      nextEl.textContent = !now.enabled ? (saved && saved.enabled ? '저장하면 예약을 끕니다.' : '') : !kept ? '저장하면 예약됩니다.' : n ? `다음 실행: ${fmtDate(n)}` : `⚠ 실행되지 않습니다. ${this.noNext(sc)}`;
      nextEl.classList.toggle('warn-text', !!(kept && now.enabled && !n));
    };
    for (const x of [type, on]) x.addEventListener('change', sync);
    for (const x of [time, every, at]) x.addEventListener('input', () => drawNext());
    dayBox.addEventListener('change', () => drawNext());
    sync();

    const hist = el('div.sch-hist');
    let histSeq = 0;
    const drawHist = async () => {
      const my = ++histSeq;
      if (!sc.id) return;
      const list = await api.call('schedule:history', sc.id, 20);
      if (my !== histSeq) return; // 더 나중에 시작한 갱신이 있음
      hist.innerHTML = '';
      if (!list.length) { hist.append(el('div.muted.small', '실행 기록이 없습니다.')); return; }
      for (const e of list) {
        const bad = e.runs.filter((r) => r.status !== 'ok');
        hist.append(el('div.sch-row' + (e.status === 'ok' ? '.ok' : '.err'),
          el('span.sch-st', e.status === 'ok' ? '✔' : '✘'),
          el('span', fmtDate(e.startedAt)),
          el('span.muted.small', e.trigger === 'schedule' ? '예약' : '수동'),
          el('span.sch-msg', e.status === 'ok' ? `완료 · ${e.runs.length}곳 · ${Math.round((e.endedAt - e.startedAt) / 1000)}초` : bad.map((r) => `${r.target}: ${r.message}`).join(' / ')),
          el('button.btn.small', { type: 'button', onclick: () => this.showOutput(e) }, '출력 보기')));
      }
    };
    drawHist();
    const runNow = el('button.btn.small', { type: 'button', title: '예약 실행과 똑같이 (터미널 탭 없이 백그라운드로) 지금 한 번 실행해 봅니다' }, '⏵ 지금 백그라운드로 실행');
    runNow.addEventListener('click', async () => {
      const saved = await saveFn();
      if (!saved || !saved.id || !(await ask())) return;
      runNow.disabled = true; runNow.textContent = '실행 중…';
      try {
        const e = await api.call('schedule:runNow', saved.id);
        toast(e.status === 'ok' ? `✔ ${saved.name} 완료` : `✘ ${saved.name} 실패`, e.status === 'ok' ? 'ok' : 'error', 3000);
      } catch (err) { toast('실행 실패: ' + err.message, 'error'); }
      runNow.disabled = false; runNow.textContent = '⏵ 지금 백그라운드로 실행';
      drawHist();
    });

    const box = el('div.sch',
      el('div.inline', el('label.check', on, ' 예약 사용'), type, timeWrap, everyWrap, atWrap, nextEl),
      el('div', dayBox),
      el('div.inline', { style: { marginTop: '4px' } }, el('span.muted', '제한 시간'), timeout, el('span.muted', '분'), notify, el('span.spacer'), runNow),
      el('div.hint', sc.kind === 'local'
        ? '정한 시각에 이 PC에서 실행합니다. 프로그램이 켜져 있을 때만 실행되고, 1시간 넘게 놓친 예약은 건너뜁니다.'
        : '정한 시각에 대상 서버마다 터미널 탭 없이 백그라운드로 접속해서 실행하고, 출력과 결과를 아래 기록에 남깁니다. 프로그램이 켜져 있을 때만 실행되고, 1시간 넘게 놓친 예약은 건너뜁니다. 전과 호스트 키가 달라진 서버에는 접속하지 않습니다.'),
      el('div.field-label', { style: { marginTop: '6px' } }, '실행 기록'),
      hist);
    this.refreshHist = (id) => { if (id === sc.id) drawHist(); };
    const api_ = {
      el: box, get, drawNext,
      /** 저장한 뒤. 이미 끝난 한 번짜리는 저장할 때 꺼진다 */
      update: (x, asked) => {
        sc = { ...sc, id: x.id, schedule: x.schedule };
        saved = x.schedule;
        if (saved && !saved.enabled && asked && saved.type === 'once') { on.checked = false; toast('이 예약은 이미 실행했습니다. 또 실행하려면 날짜와 시각을 바꾸고 켜세요.', 'info', 6000); }
        drawNext();
        if (api_.onState) api_.onState(saved);
      },
      /** 한 번만 하는 예약이 끝남. 그사이 화면에서 시각을 바꿔 두었으면 그대로 둔다 */
      done: (x) => {
        if (saved && type.value === 'once' && at.value === saved.at) on.checked = false;
        sc = { ...sc, schedule: x.schedule };
        saved = x.schedule;
        drawNext();
        if (api_.onState) api_.onState(saved);
      },
    };
    return api_;
  },

  async showOutput(e) {
    const body = el('div.sch-out');
    for (const r of e.runs) {
      body.append(el('div.sch-out-head' + (r.status === 'ok' ? '.ok' : '.err'), `${r.status === 'ok' ? '✔' : '✘'} ${r.target} — ${r.message}`));
      body.append(el('pre.sch-pre', r.output || '(출력 없음)'));
    }
    await modal({ title: `${e.name} — ${fmtDate(e.startedAt)} (${e.trigger === 'schedule' ? '예약' : '수동'})`, width: Math.min(1000, window.innerWidth - 80), body, buttons: [{ label: '닫기', value: null, primary: true }] });
  },
};

api.on('schedule:next', (m) => {
  Schedule.next = m || {};
  const st = App.tabs.find((t) => t.kind === 'scripts');
  if (st && st.items) st.syncSched().catch(() => {});
});
api.on('schedule:started', ({ name, trigger }) => { if (trigger === 'schedule') toast(`⏰ 예약 실행 시작: ${name}`, 'info', 2500); });
api.on('schedule:ran', (e) => {
  if (e.trigger === 'schedule') toast(`${e.status === 'ok' ? '✔' : '✘'} 예약 실행 ${e.status === 'ok' ? '완료' : '실패'}: ${e.name}`, e.status === 'ok' ? 'ok' : 'error', 5000);
  if (Schedule.refreshHist) Schedule.refreshHist(e.scriptId);
});
api.call('schedule:next').then((m) => { Schedule.next = m || {}; }).catch(() => {});
