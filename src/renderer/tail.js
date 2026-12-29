'use strict';
/**
 * 원격 로그 실시간 보기 탭 (tail -F).
 * 파일 관리자에서 파일 우클릭 → "📜 실시간 보기" 로 연다.
 *  - 필터(일치하는 줄만), 강조 단어, ERROR/WARN 색, 일시정지(그동안 온 줄 수 표시)
 *  - 위로 스크롤하면 자동 스크롤을 멈추고 "▼ 새 줄 N개" 버튼
 *  - 끊기면 자동 재연결 (이미 받은 줄은 두고 그 뒤부터)
 */
const TailRegistry = new Map(); // id → TailTab
let tailSeq = 0;
const TAIL_KEEP = 50000;   // 기억하는 줄
const TAIL_DOM = 5000;     // 화면에 그리는 줄

class TailTab {
  /** src: { profile, path(표시 경로), raw(서버 바이트 경로), name } */
  constructor(src) {
    this.kind = 'tail';
    this.profile = src.profile;
    this.path = src.path;
    this.raw = src.raw;
    this.title = '📜 ' + (src.name || src.path.split('/').pop());
    this.tailId = 'tail' + (++tailSeq) + '_' + Date.now().toString(36);
    this.lines = [];
    this.partial = '';
    this.paused = false;
    this.held = 0;
    this.unseen = 0;
    this.follow = true;
    this.encoding = 'auto';
    this.initial = parseInt(localStorage.getItem('tailLines'), 10) || 500;
    this.retry = new AutoReconnect(this, (st) => {
      if (st.left) this.setStatus('closed', `끊김 · ${st.left}초 후 다시 연결`);
      else if (st.hidden) this.setStatus('closed', '끊김 · 탭을 열면 다시 연결');
      else if (st.cancelled) this.setStatus('closed', '끊김');
    });
    this.build();
    TailRegistry.set(this.tailId, this);
    this.start();
  }

  build() {
    this.status = el('span.status.connecting', '연결 중…');
    this.reBtn = reconnectBtn(() => this.reconnect());
    this.filter = el('input.input.tail-filter', { placeholder: '필터 (일치하는 줄만, /정규식/)', title: '이 글자가 있는 줄만 보여 줍니다. /ERROR|WARN/ 처럼 쓰면 정규식', oninput: () => this.redraw() });
    this.hl = el('input.input.tail-filter', { placeholder: '강조 단어 (쉼표로 여러 개)', oninput: () => this.redraw() });
    this.pauseBtn = el('button.btn.small', { title: '화면 멈춤 (받기는 계속, 풀면 한꺼번에 표시) — Space', onclick: () => this.setPaused(!this.paused) }, '⏸ 일시정지');
    this.wrapBtn = el('button.btn.small', { title: '긴 줄 접기', onclick: () => { this.out.classList.toggle('wrap'); this.wrapBtn.classList.toggle('on'); localStorage.setItem('tailWrap', this.out.classList.contains('wrap') ? '1' : '0'); } }, '↵ 줄바꿈');
    this.linesSel = el('select.input', { title: '처음 열 때(다시 열 때) 보여 줄 마지막 줄 수', style: { width: 'auto' }, onchange: () => { this.initial = parseInt(this.linesSel.value, 10); localStorage.setItem('tailLines', this.initial); this.restart(true); } },
      [100, 500, 2000, 10000].map((n) => el('option', { value: n }, `마지막 ${n}줄`)));
    this.linesSel.value = String([100, 500, 2000, 10000].includes(this.initial) ? this.initial : 500);
    this.encSel = encodingSelect('auto', (v) => { this.encoding = v; this.restart(true); });
    this.countEl = el('span.muted.small');
    this.out = el('div.tail-out', { tabindex: 0 });
    if (localStorage.getItem('tailWrap') === '1') { this.out.classList.add('wrap'); this.wrapBtn.classList.add('on'); }
    this.newBtn = el('button.btn.small.tail-new.hidden', { onclick: () => this.toBottom() });
    this.out.addEventListener('scroll', () => {
      const atEnd = this.out.scrollHeight - this.out.scrollTop - this.out.clientHeight < 30;
      if (atEnd !== this.follow) { this.follow = atEnd; if (atEnd) { this.unseen = 0; this.drawNew(); } }
    });
    this.out.addEventListener('keydown', (e) => {
      if (e.key === ' ' && !e.ctrlKey) { e.preventDefault(); this.setPaused(!this.paused); }
      else if (e.key === 'End') { e.preventDefault(); this.toBottom(); }
    });
    this.out.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sel = String(window.getSelection() || '').trim();
      showMenu(e.clientX, e.clientY, [
        { label: '복사', disabled: !sel, action: () => api.call('clip:write', sel) },
        sel && sel.length < 80 && { label: `"${sel.slice(0, 30)}" 로 필터`, action: () => { this.filter.value = sel; this.redraw(); } },
        sel && sel.length < 80 && { label: `"${sel.slice(0, 30)}" 강조`, action: () => { this.hl.value = [this.hl.value, sel].filter(Boolean).join(', '); this.redraw(); } },
        '-',
        { label: '보이는 줄 모두 복사', action: () => api.call('clip:write', this.visibleLines().join('\n')) },
        { label: '💾 보이는 줄을 파일로 저장…', action: () => this.save() },
        { label: '화면 비우기', action: () => this.clear() },
      ]);
    });
    this.el = el('div.tabview.tail-view',
      el('div.toolbar',
        this.status, this.reBtn, this.retry.cancelBtn,
        el('span.tail-path', { title: this.path }, this.path),
        el('span.spacer'),
        this.filter, this.hl,
        this.pauseBtn, this.wrapBtn,
        el('button.btn.small', { title: '화면 비우기 (받은 줄 지우기)', onclick: () => this.clear() }, '🧹 비우기'),
        el('button.btn.small', { title: '받은 줄을 내 PC 파일로 저장합니다. 필터를 쓰고 있으면 맞는 줄만', onclick: () => this.save() }, '💾 저장'),
        el('span.tb-sep'), this.linesSel, labeledEnc(this.encSel)),
      el('div.tail-body', this.out, this.newBtn),
      el('div.tail-foot', this.countEl));
  }

  /* ---------- 연결 ---------- */
  async start(again) {
    const p = Profiles.byId(this.profile.id) || this.profile;
    this.profile = p;
    this.setStatus('connecting', `${p.host} 연결 중…`);
    this.ended = false;
    try {
      const override = await Profiles.credentialsFor(p);
      if (override == null) return this.setStatus('closed', '취소됨');
      // 다시 연결할 때는 이미 본 줄 뒤부터 (줄 수 0)
      const r = await api.call('tail:start', p.id, this.raw, { id: this.tailId, lines: again ? 0 : this.initial, encoding: this.encoding, override });
      this.mode = r.mode;
      Profiles.keepPassword(p, override);
      this.retry.reset();
      this.setStatus('open', `● ${r.mode === 'poll' ? '1초마다 확인 (SFTP)' : 'tail -F'}`);
      if (again) this.mark('다시 연결됨 — 끊긴 동안의 줄은 빠졌을 수 있습니다');
    } catch (e) {
      this.setStatus('closed', '연결 실패');
      this.mark('연결 실패: ' + plainAuth(e.message));
      if (!isAuthError(e.message)) this.retry.start();
    }
  }

  /** 줄 수·인코딩을 바꿈 → 처음부터 다시 */
  async restart(fresh) {
    await api.call('tail:stop', this.tailId).catch(() => {});
    if (fresh) { this.lines = []; this.partial = ''; this.out.textContent = ''; this.held = 0; this.unseen = 0; this.drawNew(); }
    this.ended = true;
    this.start(!fresh);
  }

  reconnect(auto) { this.retry.stop(); this.restart(false); }

  setStatus(state, text) {
    this.state = state;
    this.status.className = 'status ' + state;
    this.status.textContent = text;
    this.reBtn.setState(state);
    App.updateTab(this);
  }

  onEnd(msg) {
    if (this.ended) return;
    this.ended = true;
    this.flushPartial();
    this.setStatus('closed', '끊김');
    this.mark(msg || '연결이 끊겼습니다.');
    this.retry.start();
  }

  /* ---------- 줄 받기 ---------- */
  onData(s) {
    const parts = (this.partial + s).split(/\r?\n/);
    this.partial = parts.pop();
    this.add(parts);
    // 줄바꿈 없이 끝난 줄(진행 표시 등)은 잠시 뒤 그대로 보여 준다
    clearTimeout(this.partialTimer);
    if (this.partial) this.partialTimer = setTimeout(() => this.flushPartial(), 800);
  }

  flushPartial() {
    clearTimeout(this.partialTimer);
    if (this.partial) { const p = this.partial; this.partial = ''; this.add([p]); }
  }

  add(lines, cls) {
    if (!lines.length) return;
    const items = lines.map((t) => ({ t: t.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''), cls }));
    this.lines.push(...items);
    if (this.lines.length > TAIL_KEEP) this.lines.splice(0, this.lines.length - TAIL_KEEP);
    if (cls !== 'mark') App.markNews(this);
    if (this.paused) { this.held += items.length; this.drawPause(); return; }
    this.append(items);
  }

  mark(text) { this.add(['── ' + text + ' ──'], 'mark'); }

  /* ---------- 그리기 ---------- */
  matcher() {
    const f = this.filter.value;
    if (!f) return null;
    const m = /^\/(.+)\/([a-z]*)$/.exec(f);
    if (m) { try { const re = new RegExp(m[1], m[2].includes('i') ? 'i' : ''); return (t) => re.test(t); } catch (_) { return () => true; } }
    const lo = f.toLowerCase();
    return (t) => t.toLowerCase().includes(lo);
  }

  hlRegex() {
    const words = this.hl.value.split(',').map((w) => w.trim()).filter(Boolean);
    if (!words.length) return null;
    return new RegExp('(' + words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  }

  lineEl(it, hl) {
    const lvl = it.cls || (/\b(ERROR|FATAL|SEVERE|CRIT(ICAL)?|Exception|에러|오류|실패)\b/i.test(it.t) ? 'err' : /\b(WARN(ING)?|경고)\b/i.test(it.t) ? 'warn' : '');
    const d = el('div.tl' + (lvl ? '.' + lvl : ''));
    if (hl && it.cls !== 'mark') {
      it.t.split(hl).forEach((part, i) => { if (part) d.append(i % 2 ? el('mark', part) : document.createTextNode(part)); });
    } else d.textContent = it.t || ' ';
    return d;
  }

  append(items) {
    const match = this.matcher();
    const hl = this.hlRegex();
    const show = match ? items.filter((it) => it.cls === 'mark' || match(it.t)) : items;
    if (!show.length) return;
    const frag = document.createDocumentFragment();
    for (const it of show.slice(-TAIL_DOM)) frag.append(this.lineEl(it, hl));
    this.out.append(frag);
    let extra = this.out.childElementCount - TAIL_DOM;
    while (extra-- > 0) this.out.firstChild.remove();
    if (this.follow) this.out.scrollTop = this.out.scrollHeight;
    else { this.unseen += show.length; this.drawNew(); }
    this.drawCount();
  }

  visibleLines() {
    const match = this.matcher();
    return this.lines.filter((it) => !match || it.cls === 'mark' || match(it.t)).map((it) => it.t);
  }

  redraw() {
    const match = this.matcher();
    const hl = this.hlRegex();
    const show = [];
    for (let i = this.lines.length - 1; i >= 0 && show.length < TAIL_DOM; i--) {
      const it = this.lines[i];
      if (!match || it.cls === 'mark' || match(it.t)) show.push(it);
    }
    show.reverse();
    const frag = document.createDocumentFragment();
    for (const it of show) frag.append(this.lineEl(it, hl));
    this.out.textContent = '';
    this.out.append(frag);
    this.toBottom();
  }

  toBottom() {
    this.follow = true;
    this.unseen = 0;
    this.out.scrollTop = this.out.scrollHeight;
    this.drawNew();
    this.drawCount();
  }

  drawNew() {
    this.newBtn.classList.toggle('hidden', !this.unseen);
    this.newBtn.textContent = `▼ 새 줄 ${this.unseen}개`;
  }

  drawCount() {
    const f = this.filter.value ? ` · 필터에 맞는 줄 ${this.out.childElementCount}${this.out.childElementCount >= TAIL_DOM ? '+' : ''}` : '';
    this.countEl.textContent = `받은 줄 ${this.lines.length.toLocaleString()}${this.lines.length >= TAIL_KEEP ? ' (오래된 줄은 버림)' : ''}${f}`;
  }

  drawPause() {
    this.pauseBtn.textContent = this.paused ? `▶ 계속${this.held ? ` (+${this.held})` : ''}` : '⏸ 일시정지';
    this.pauseBtn.classList.toggle('on', this.paused);
  }

  setPaused(v) {
    this.paused = v;
    if (!v && this.held) { const n = this.held; this.held = 0; this.append(this.lines.slice(-n)); }
    this.drawPause();
  }

  save() { return saveOutput(`${this.profile.name || this.profile.host} ${this.path.split('/').pop()}`, this.visibleLines().join('\n')); }

  clear() {
    this.lines = [];
    this.out.textContent = '';
    this.held = 0; this.unseen = 0;
    this.drawNew(); this.drawPause(); this.drawCount();
  }

  onShow() { this.retry.onShow(); setTimeout(() => this.out.focus({ preventScroll: true }), 0); }

  async onClose() {
    this.retry.stop();
    this.ended = true;
    TailRegistry.delete(this.tailId);
    await api.call('tail:stop', this.tailId).catch(() => {});
    return true;
  }
}

api.on('tail:data', (id, s) => { const t = TailRegistry.get(id); if (t) t.onData(s); });
api.on('tail:info', (id, msg) => { const t = TailRegistry.get(id); if (t) t.mark(msg); });
api.on('tail:end', (id, msg) => { const t = TailRegistry.get(id); if (t) t.onEnd(msg); });
api.on('tail:encoding', (id, e) => { const t = TailRegistry.get(id); if (t) t.encSel.setDetected(e); });
