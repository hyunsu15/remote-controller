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

class BatchTab {
  constructor() {
    this.kind = 'batch';
    this.title = '⚡ 일괄 명령';
    this.state = 'open';
    this.checked = new Set(JSON.parse(localStorage.getItem('batchChecked') || '[]'));
    this.history = JSON.parse(localStorage.getItem('batchHistory') || '[]');
    this.build();
  }

  build() {
    this.hostList = el('div.batch-hosts');
    this.cmd = el('textarea.input.mono.batch-cmd', {
      placeholder: '실행할 명령 (Ctrl+Enter 실행)\n예) df -h; free -m; uptime',
      rows: 3,
      onkeydown: (e) => {
        if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); this.run(); }
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); this.histNav(e.key === 'ArrowUp' ? 1 : -1); }
      },
    });
    this.timeout = el('input.input.port', { type: 'number', value: 60, min: 5, max: 3600, title: '서버별 제한 시간(초)' });
    this.histSel = el('select.input.hist', { onchange: () => { if (this.histSel.value) this.cmd.value = this.histSel.value; this.histSel.value = ''; this.cmd.focus(); } });
    this.runBtn = el('button.btn.primary', { onclick: () => this.run() }, '▶ 실행');
    this.results = el('div.batch-results');
    this.el = el('div.tabview.batch-view',
      el('div.batch-left',
        el('div.batch-left-head', el('b', '대상 서버 (SSH)'), el('span.spacer'),
          el('button.btn.small', { onclick: () => this.setAll(true) }, '전체'),
          el('button.btn.small', { onclick: () => this.setAll(false) }, '해제')),
        this.hostList),
      el('div.batch-right',
        el('div.batch-cmdbar', this.cmd,
          el('div.batch-cmdside',
            this.runBtn,
            el('label.muted', '제한(초) ', this.timeout),
            this.histSel)),
        el('div.hint', '⚠ 고른 모든 서버에서 바로 실행됩니다. 지우거나 끄는 명령은 조심하세요. 저장해 두고 되풀이할 명령은 왼쪽 아래 📜 스크립트에 만드세요.'),
        this.results));
    this.renderHosts();
    this.renderHist();
  }

  renderHosts() {
    this.hostList.innerHTML = '';
    const ssh = State.profiles.filter((p) => Profiles.isSSH(p));
    this.runBtn.disabled = !ssh.length || !!this.running;
    if (!ssh.length) this.hostList.append(noServers(() => this.renderHosts()));
    for (const [g, list] of Profiles.grouped(ssh)) {
      const gcb = el('input', { type: 'checkbox', checked: list.every((p) => this.checked.has(p.id)) });
      gcb.addEventListener('change', () => { list.forEach((p) => (gcb.checked ? this.checked.add(p.id) : this.checked.delete(p.id))); this.save(); this.renderHosts(); });
      this.hostList.append(el('label.batch-group', gcb, ' ', g || '(그룹 없음)'));
      for (const p of list) {
        const cb = el('input', { type: 'checkbox', checked: this.checked.has(p.id) });
        cb.addEventListener('change', () => { cb.checked ? this.checked.add(p.id) : this.checked.delete(p.id); this.save(); });
        this.hostList.append(el('label.batch-host', cb, el('span.dot', { style: { background: p.color || '#5b8def' } }),
          el('span', p.name || p.host), el('span.muted.small', ' ' + Profiles.addrOf(p))));
      }
    }
  }

  renderHist() {
    this.histSel.innerHTML = '';
    this.histSel.append(el('option', { value: '' }, `최근 명령 (${this.history.length})`));
    for (const h of this.history) this.histSel.append(el('option', { value: h }, h.length > 60 ? h.slice(0, 60) + '…' : h));
  }

  histNav(d) {
    this.hi = Math.max(-1, Math.min(this.history.length - 1, (this.hi ?? -1) + d));
    this.cmd.value = this.hi >= 0 ? this.history[this.hi] : '';
  }

  save() { localStorage.setItem('batchChecked', JSON.stringify([...this.checked])); }
  setAll(v) { State.profiles.filter((p) => Profiles.isSSH(p)).forEach((p) => (v ? this.checked.add(p.id) : this.checked.delete(p.id))); this.save(); this.renderHosts(); }

  async run() {
    const command = this.cmd.value.trim();
    const ids = State.profiles.filter((p) => Profiles.isSSH(p) && this.checked.has(p.id)).map((p) => p.id);
    if (!command) { this.cmd.focus(); return toast('명령을 입력하세요.', 'error'); }
    if (!ids.length) return toast('대상 서버를 선택하세요.', 'error');
    const noPw = ids.map((id) => Profiles.byId(id)).filter((p) => !p.has_password && !p.keyPath && !Profiles.usesList(p));
    if (noPw.length) return alertBox('비밀번호 필요', `다음 서버는 저장된 비밀번호/키가 없어 일괄 실행할 수 없습니다:\n${noPw.map((p) => '· ' + (p.name || p.host)).join('\n')}`);
    if (ids.length > 1 && !(await confirmBox('일괄 실행', runWhere(ids.map((id) => Profiles.byId(id)), command), { ok: `${ids.length}개 서버에서 실행`, careful: true }))) return;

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
    this.runBtn.disabled = true;
    let done;
    try { done = await api.call('batch:run', runId, ids, command, parseInt(this.timeout.value, 10) || 60); }
    finally { this.running = false; this.runBtn.disabled = false; }
    const ok = done.filter(Boolean).length; // 화면의 카드는 결과가 조금 늦게 도착할 수 있어 세지 않는다
    toast(`일괄 실행 완료: 성공 ${ok} / ${done.length}`, ok === done.length ? 'ok' : 'error');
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

  onShow() { this.renderHosts(); setTimeout(() => this.cmd.focus(), 0); }
  async onClose() { return true; }
}

api.on('batch:result', (runId, pid, r) => { const t = BatchRuns.get(runId); if (t) t.onResult(pid, r); });
