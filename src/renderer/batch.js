'use strict';
/* 일괄 명령 실행 탭: 여러 SSH 서버에 같은 명령을 동시에 실행 */

const BatchRuns = new Map(); // runId → BatchTab
let batchSeq = 0;

/** 고를 SSH 서버가 없을 때: 그 자리에서 추가. after: 추가한 뒤 다시 그리기 */
function noServers(after) {
  return el('div.no-servers', el('div.muted', '등록된 SSH 서버가 없습니다.'),
    el('button.btn.small.primary', { type: 'button', onclick: async () => { await Profiles.edit(null); after(); } }, '＋ 서버 추가'));
}

/** 여러 서버에서 실행하기 전 확인 창의 내용: 무엇을, 어느 서버에서 */
function runWhere(profiles, what) {
  return el('div', el('div', `다음 ${profiles.length}개 서버에서 실행합니다.`),
    el('div.run-where', profiles.map((p) => el('div', el('span.dot', { style: { background: p.color || '#5b8def' } }), el('b', p.name || p.host), el('span.muted.small', [p.group, Profiles.addrOf(p)].filter(Boolean).join(' · '))))),
    el('div.run-what.mono', what));
}

/** 버튼에 쓸 말: 한 대면 그 이름 */
const runOn = (list) => { const s = list[0] && (list[0].name || list[0].host); return list.length === 1 ? `${s.length > 18 ? s.slice(0, 17) + '…' : s} ` : `${list.length}개 서버`; };

class BatchTab {
  constructor() {
    this.kind = 'batch';
    this.title = '⚡ 일괄 명령';
    this.state = 'open';
    this.checked = new Set(JSON.parse(localStorage.getItem('batchChecked') || '[]'));
    this.restored = [...this.checked].sort().join(); // 지난번에 고른 그대로인지: 처음 한 번은 한 대라도 묻는다
    this.history = JSON.parse(localStorage.getItem('batchHistory') || '[]');
    this.build();
  }

  build() {
    this.cmd = el('textarea.input.mono.batch-cmd', {
      placeholder: `실행할 명령 (Ctrl+Enter 실행, ${PC.mac ? '⌥' : 'Alt+'}↑↓ 지난 명령)\n예) df -h; free -m; uptime`,
      rows: 3,
      onkeydown: (e) => {
        if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); this.run(); }
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); this.histNav(e.key === 'ArrowUp' ? 1 : -1); }
      },
    });
    this.timeout = el('input.input.port', { type: 'number', value: 60, min: 5, max: 3600, title: '서버별 제한 시간(초)' });
    this.histSel = el('select.input.hist', { onchange: () => { if (this.histSel.value) this.histTo(this.histSel.selectedIndex - 1); this.histSel.value = ''; this.cmd.focus(); } });
    this.runBtn = el('button.btn.primary', { onclick: () => this.run() }, '▶ 실행');
    this.results = el('div.batch-results');
    this.hosts = new ServerPick({ picked: this.checked, cls: 'batch-hosts', onChange: () => { this.save(); this.drawRun(); } });
    this.el = el('div.tabview.batch-view',
      el('div.batch-left', el('div.batch-left-head', el('b', '대상 서버 (SSH)')), this.hosts.bar, this.hosts.list),
      el('div.batch-right',
        el('div.batch-cmdbar', this.cmd,
          el('div.batch-cmdside',
            this.runBtn,
            el('label.muted', '제한(초) ', this.timeout),
            this.histSel)),
        el('div.hint', '⚠ 고른 모든 서버에서 바로 실행됩니다. 지우거나 끄는 명령은 조심하세요. 저장해 두고 되풀이할 명령은 왼쪽 아래 📜 스크립트에 만드세요.'),
        this.results));
    this.renderHist();
    if (BatchTab.last) this.adopt(BatchTab.last);
  }

  /** 닫았다가 다시 연 탭: 지난 결과를 이어서 보인다. 아직 도는 것도 여기로 온다 */
  adopt(old) {
    BatchTab.last = null;
    this.cards = old.cards;
    this.results.replaceChildren(...old.results.childNodes);
    this.cmd.value = old.cmd.value;
    for (const [id, t] of BatchRuns) if (t === old) BatchRuns.set(id, this);
    this.running = old.running;
    old.heir = this;
    this.drawRun();
  }
  /** 닫힌 사이에 다시 열었으면 새 탭 */
  get now() { return this.heir ? this.heir.now : this; }

  renderHist() {
    this.histSel.innerHTML = '';
    this.histSel.append(el('option', { value: '' }, `최근 명령 (${this.history.length})`));
    for (const h of this.history) this.histSel.append(el('option', { value: h }, h.length > 60 ? h.slice(0, 60) + '…' : h));
  }

  /** Alt+↑ 이전 명령, Alt+↓ 다음 명령. 끝까지 내려오면 쓰던 글 */
  histNav(d) { this.histTo(this.keepDraft() + d); }
  histTo(i) {
    this.keepDraft();
    this.hi = Math.max(-1, Math.min(this.history.length - 1, i));
    this.cmd.value = this.hi >= 0 ? this.history[this.hi] : this.draft;
  }
  /** 직접 쓴 글(지난 명령을 불러와 고친 것도)이면 기억해 둔다. 반환: 지금 몇 번째 지난 명령인지, 쓰던 글이면 -1 */
  keepDraft() {
    if (!(this.hi >= 0 && this.cmd.value === this.history[this.hi])) { this.hi = -1; this.draft = this.cmd.value; }
    return this.hi;
  }

  /** 버튼에 몇 대에서 돌릴지 보인다 */
  drawRun() {
    const list = this.hosts ? this.hosts.chosen() : [], n = list.length;
    this.runBtn.textContent = this.running ? '실행 중…' : n ? `▶ ${runOn(list)}에서 실행` : '▶ 실행';
    this.runBtn.disabled = !!this.running || !State.profiles.some((p) => Profiles.isSSH(p));
  }

  save() { localStorage.setItem('batchChecked', JSON.stringify([...this.checked])); }

  async run() {
    const command = this.cmd.value.trim();
    const ids = this.hosts.chosen().map((p) => p.id);
    if (!command) { this.cmd.focus(); return toast('명령을 입력하세요.', 'error'); }
    if (!ids.length) return toast('대상 서버를 선택하세요.', 'error');
    const noPw = ids.map((id) => Profiles.byId(id)).filter((p) => !p.has_password && !p.keyPath && !Profiles.usesList(p));
    if (noPw.length) return alertBox('비밀번호 필요', `다음 서버는 저장된 비밀번호/키가 없어 일괄 실행할 수 없습니다:\n${noPw.map((p) => '· ' + (p.name || p.host)).join('\n')}`);
    const where = ids.map((id) => Profiles.byId(id)), same = this.restored && [...this.checked].sort().join() === this.restored;
    if ((ids.length > 1 || same) && !(await confirmBox('일괄 실행', el('div', same ? el('div.hint', '지난번에 고른 서버가 그대로 골라져 있습니다.') : null, runWhere(where, command)), { ok: `${runOn(where)}에서 실행`, careful: true }))) return;
    this.restored = '';

    this.history = [command, ...this.history.filter((h) => h !== command)].slice(0, 50);
    localStorage.setItem('batchHistory', JSON.stringify(this.history));
    this.renderHist();
    this.hi = -1;

    const runId = 'b' + (++batchSeq);
    BatchRuns.set(runId, this);
    this.cards = new Map();
    this.results.innerHTML = '';
    this.results.append(el('div.batch-runhead', el('span.mono', '$ ' + command), el('span.muted', '  ' + new Date().toLocaleTimeString())));
    for (const id of ids) {
      const p = Profiles.byId(id);
      const card = { status: el('span.bstatus.running', '대기'), meta: el('span.muted'), out: el('pre.bout'), root: null };
      card.root = el('div.bcard',
        el('div.bcard-head', el('span.dot', { style: { background: p.color || '#5b8def' } }), el('b', p.name || p.host), el('span.muted', ` ${p.host}`), el('span.spacer'), card.meta, card.status,
          el('button.icon-btn.tiny', { title: '결과 복사', onclick: () => api.call('clip:write', card.out.textContent).then(() => toast('복사됨', 'info', 900)) }, '⧉')),
        card.out);
      this.cards.set(id, card);
      this.results.append(card.root);
    }
    this.running = true;
    this.drawRun();
    let done;
    try { done = await api.call('batch:run', runId, ids, command, parseInt(this.timeout.value, 10) || 60); }
    finally { const t = this.now; this.running = t.running = false; t.drawRun(); }
    const ok = done.filter(Boolean).length; // 화면의 카드는 결과가 조금 늦게 도착할 수 있어 세지 않는다
    const text = `일괄 실행 완료: 성공 ${ok} / ${done.length}`, type = ok === done.length ? 'ok' : 'error';
    if (App.tabs.includes(this.now)) toast(text, type); else toastAct(text, '결과 보기', () => App.openBatch(), type);
  }

  onResult(pid, r) {
    const c = this.cards && this.cards.get(pid);
    if (!c) return;
    if (r.status === 'running') { c.status.textContent = '실행 중…'; return; }
    if (r.status === 'error') {
      c.status.className = 'bstatus err'; c.status.textContent = '실패';
      c.out.textContent = r.error;
      c.out.classList.add('err');
      return;
    }
    const good = r.code === 0;
    c.status.className = 'bstatus ' + (good ? 'ok' : 'err');
    c.status.textContent = `종료코드 ${r.code ?? r.signal}`;
    c.meta.textContent = `${(r.ms / 1000).toFixed(1)}초  `;
    c.out.innerHTML = '';
    c.out.append(document.createTextNode(r.stdout || ''));
    if (r.stderr) c.out.append(el('span.stderr', r.stderr));
    if (!r.stdout && !r.stderr) c.out.append(el('span.muted', '(출력 없음)'));
  }

  onShow() { this.hosts.draw(); this.drawRun(); setTimeout(() => this.cmd.focus(), 0); }
  /** 닫아도 명령은 계속 돌고, 결과는 다시 열면 보인다 */
  async onClose() {
    if (this.cards) BatchTab.last = this;
    if (this.running) toast('명령은 서버에서 계속 실행 중입니다. ⚡ 일괄 명령을 다시 열면 결과가 보입니다.', 'info', 5000);
    return true;
  }
}

api.on('batch:result', (runId, pid, r) => { const t = BatchRuns.get(runId); if (t) t.onResult(pid, r); });
