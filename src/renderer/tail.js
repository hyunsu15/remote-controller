'use strict';
/**
 * 원격 로그 실시간 보기 탭 (tail -F).
 * 파일 관리자에서 파일 우클릭 → "📺 실시간 보기" 로 연다.
 *  - 필터(일치하는 줄만, 앞뒤 줄도 함께), 강조 단어, ERROR/WARN 색, 일시정지(그동안 온 줄 수 표시)
 *  - 위로 스크롤하면 자동 스크롤을 멈추고 "▼ 새 줄 N개" 버튼
 *  - 🔔 고른 글자가 새로 나오면 알림. 켜 두면 다른 탭을 보고 있어도 다시 연결한다
 *  - 끊기면 자동 재연결 (이미 받은 줄은 두고 그 뒤부터)
 */
const TailRegistry = new Map(); // id → TailTab
let tailSeq = 0;
const TAIL_KEEP = 50000;   // 기억하는 줄
const TAIL_DOM = 5000;     // 화면에 그리는 줄
const TAIL_BELL = 30000;   // 🔔 알림은 이 시간에 한 번만 (그동안 더 나온 것은 모아서)

class TailTab {
  /** src: { profile, path(표시 경로), raw(서버 바이트 경로), name } */
  constructor(src) {
    this.kind = 'tail';
    this.profile = src.profile;
    this.path = src.path;
    this.raw = src.raw;
    this.title = '📺 ' + (src.name || src.path.split('/').pop());
    this.tailId = 'tail' + (++tailSeq) + '_' + Date.now().toString(36);
    this.lines = [];
    this.base = 0;            // 오래되어 버린 줄 수 (줄 번호 = base + 자리)
    this.seen = { last: -1, after: 0 }; // 필터: 마지막으로 그린 줄 번호, 앞으로 더 그릴 뒷줄 수
    this.bell = null;         // 🔔 { text, match, n, at, more, timer, el }
    this.skip = null;         // 처음에 받는 지난 줄 { left, till }: 알리지 않는다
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
    this.ctxSel = el('select.input', { title: '필터에 맞는 줄의 앞뒤 줄도 함께 보기 (오류 앞에서 무엇을 했는지)', style: { width: 'auto' }, onchange: () => { localStorage.setItem('tailCtx', this.ctxSel.value); this.redraw(); } },
      [0, 3, 20].map((n) => el('option', { value: n }, `앞뒤 ${n}줄`)));
    this.ctxSel.value = ['3', '20'].includes(localStorage.getItem('tailCtx')) ? localStorage.getItem('tailCtx') : '0';
    this.hl = el('input.input.tail-filter', { placeholder: '강조 단어 (쉼표로 여러 개)', oninput: () => this.redraw() });
    this.pauseBtn = el('button.btn.small', { title: '화면 멈춤 (받기는 계속, 풀면 한꺼번에 표시) — Space', onclick: () => this.setPaused(!this.paused) }, '⏸ 일시정지');
    this.bellBtn = el('button.btn.small.tail-bell', { onclick: () => this.askBell() });
    this.wrapBtn = el('button.btn.small', { title: '긴 줄 접기', onclick: () => { this.out.classList.toggle('wrap'); this.wrapBtn.classList.toggle('on'); localStorage.setItem('tailWrap', this.out.classList.contains('wrap') ? '1' : '0'); } }, '↵ 줄바꿈');
    this.linesSel = el('select.input', { title: '처음 열 때(다시 열 때) 보여 줄 마지막 줄 수', style: { width: 'auto' }, onchange: () => { this.initial = parseInt(this.linesSel.value, 10); localStorage.setItem('tailLines', this.initial); this.restart(true); } },
      [100, 500, 2000, 10000].map((n) => el('option', { value: n }, `마지막 ${n}줄`)));
    this.linesSel.value = String([100, 500, 2000, 10000].includes(this.initial) ? this.initial : 500);
    this.encSel = encodingSelect('auto', (v) => { this.encoding = v; this.restart(true); });
    this.encSel.always = true; // 이 탭에는 대신 고를 ⋯ 더보기 가 없다
    this.encSel.title = '로그의 한글 인코딩. "자동"은 줄마다 판단하므로 UTF-8 과 EUC-KR 이 섞여 있어도 읽힙니다. 그래도 깨지면 직접 고르세요.';
    this.countEl = el('span.muted.small');
    this.bellEl = el('button.linkish.small.hidden', { type: 'button', title: '마지막으로 나온 곳으로', onclick: () => this.toBell() });
    this.out = el('div.tail-out', { tabindex: 0 });
    if (localStorage.getItem('tailWrap') === '1') { this.out.classList.add('wrap'); this.wrapBtn.classList.add('on'); }
    this.newBtn = el('button.btn.small.tail-new.hidden', { onclick: () => this.toBottom() });
    this.out.addEventListener('scroll', () => {
      const atEnd = this.out.scrollHeight - this.out.scrollTop - this.out.clientHeight < 30;
      JsonView.hideChip(this.out);
      if (atEnd !== this.follow) { this.follow = atEnd; if (atEnd) { this.unseen = 0; this.drawNew(); } }
    });
    this.out.addEventListener('keydown', (e) => {
      if (e.key === ' ' && !e.ctrlKey) { e.preventDefault(); this.setPaused(!this.paused); }
      else if (e.key === 'End') { e.preventDefault(); this.toBottom(); }
    });
    JsonView.watch(this.out, (e) => JsonView.underLog(this.out, e), () => this.profile);
    this.out.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sel = String(window.getSelection() || '').trim();
      showMenu(e.clientX, e.clientY, [
        { label: '복사', disabled: !sel, action: () => api.call('clip:write', sel) },
        sel && sel.length < 80 && { label: `"${sel.slice(0, 30)}" 로 필터`, action: () => { this.filter.value = sel; this.redraw(); } },
        sel && sel.length < 80 && { label: `"${sel.slice(0, 30)}" 강조`, action: () => { this.hl.value = [this.hl.value, sel].filter(Boolean).join(', '); this.redraw(); } },
        sel && sel.length < 80 && !/[\r\n]/.test(sel) && { label: `🔔 "${sel.slice(0, 30)}" 나오면 알리기`, action: () => this.setBell(sel) },
        JsonView.menuItem(sel, JsonView.underLog(this.out, e), this.profile),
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
        this.filter, this.ctxSel, this.hl,
        this.bellBtn, this.pauseBtn, this.wrapBtn,
        el('button.btn.small', { title: '화면 비우기 (받은 줄 지우기)', onclick: () => this.clear() }, '🧹 비우기'),
        el('button.btn.small', { title: '받은 줄을 내 PC 파일로 저장합니다. 필터를 쓰고 있으면 맞는 줄만', onclick: () => this.save() }, '💾 저장'),
        el('span.tb-sep'), this.linesSel, labeledEnc(this.encSel)),
      el('div.tail-body', this.out, this.newBtn),
      el('div.tail-foot', this.countEl, this.bellEl));
    this.drawBell();
  }

  /* ---------- 연결 ---------- */
  async start(again) {
    const p = Profiles.byId(this.profile.id) || this.profile;
    this.profile = p;
    this.setStatus('connecting', `${p.host} 연결 중…`);
    this.ended = false;
    this.skip = again ? null : { left: this.initial, till: Infinity };
    try {
      const override = await Profiles.credentialsFor(p);
      if (override == null) { this.setStatus('closed', '취소됨'); return this.bellStopped(); }
      // 다시 연결할 때는 이미 본 줄 뒤부터 (줄 수 0)
      const r = await api.call('tail:start', p.id, this.raw, { id: this.tailId, lines: again ? 0 : this.initial, encoding: this.encoding, override });
      this.mode = r.mode;
      if (this.skip) this.skip.till = Date.now() + 2000; // 파일이 짧으면 줄 수를 다 채우지 못한다
      Profiles.keepPassword(p, override);
      this.retry.reset();
      this.setStatus('open', `● ${r.mode === 'poll' ? '1초마다 확인 (SFTP)' : 'tail -F'}`);
      if (again) this.mark('다시 연결됨 — 끊긴 동안의 줄은 빠졌을 수 있습니다');
    } catch (e) {
      this.setStatus('closed', '연결 실패');
      this.mark('연결 실패: ' + plainAuth(e.message));
      if (isAuthError(e.message) || !this.retry.start()) this.bellStopped();
    }
  }

  /** 줄 수·인코딩을 바꿈 → 처음부터 다시 */
  async restart(fresh) {
    await api.call('tail:stop', this.tailId).catch(() => {});
    if (fresh) { this.lines = []; this.seen = { last: -1, after: 0 }; this.base = 0; this.partial = ''; this.out.textContent = ''; this.held = 0; this.unseen = 0; this.drawNew(); }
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
    if (!this.retry.start()) this.bellStopped();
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
    if (cls !== 'mark') this.ring(items);
    for (const it of items) this.lines.push(it);
    if (this.lines.length > TAIL_KEEP) { const n = this.lines.length - TAIL_KEEP; this.lines.splice(0, n); this.base += n; }
    if (cls !== 'mark') App.markNews(this);
    if (this.paused) { this.held += items.length; this.drawPause(); return; }
    this.append(items);
  }

  mark(text) { this.add(['── ' + text + ' ──'], 'mark'); }

  /* ---------- 그리기 ---------- */
  matcher(f = this.filter.value) {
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

  /**
   * from 번째 줄부터 보일 줄을 고른다: 필터에 맞는 줄과 그 앞뒤 줄. 반환: [{ it, ctx(앞뒤 줄), gap(앞에 건너뛴 줄이 있음) }]
   * st: 어디까지 그렸는지. 이어서 받을 때 앞줄을 두 번 그리지 않고, 뒷줄은 다음 묶음에서도 잇는다
   */
  pick(from, st) {
    const match = this.matcher(), L = this.lines, n = match ? +this.ctxSel.value : 0, out = [];
    from = Math.max(0, from);
    if (!match) { for (let k = from; k < L.length; k++) out.push({ it: L[k] }); return out; }
    const put = (k, ctx) => { const no = this.base + k; out.push({ it: L[k], ctx, gap: n > 0 && st.last >= 0 && no > st.last + 1 }); st.last = no; };
    for (let k = from; k < L.length; k++) {
      if (L[k].cls === 'mark') put(k);
      else if (match(L[k].t)) {
        for (let j = Math.max(0, k - n, st.last + 1 - this.base); j < k; j++) put(j, true);
        put(k); st.after = n;
      } else if (st.after > 0) { st.after--; put(k, true); }
    }
    return out;
  }

  lineEl({ it, ctx, gap }, hl) {
    const lvl = it.cls || (/\b(ERROR|FATAL|SEVERE|CRIT(ICAL)?|Exception|에러|오류|실패)\b/i.test(it.t) ? 'err' : /\b(WARN(ING)?|경고)\b/i.test(it.t) ? 'warn' : '');
    const d = el('div.tl' + (lvl ? '.' + lvl : '') + (ctx ? '.near' : '') + (gap ? '.gap' : '') + (it.bell ? '.bell' : ''));
    if (hl && it.cls !== 'mark') {
      it.t.split(hl).forEach((part, i) => { if (part) d.append(i % 2 ? el('mark', part) : document.createTextNode(part)); });
    } else d.textContent = it.t || ' ';
    return d;
  }

  append(items) {
    const hl = this.hlRegex();
    const show = this.pick(this.lines.length - items.length, this.seen);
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
    return this.pick(0, { last: -1, after: 0 }).flatMap((x) => (x.gap ? ['--', x.it.t] : [x.it.t]));
  }

  redraw() {
    const hl = this.hlRegex();
    this.ctxSel.disabled = !this.filter.value;
    this.seen = { last: -1, after: 0 };
    const show = this.pick(0, this.seen).slice(-TAIL_DOM);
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
    const f = this.filter.value ? ` · 필터에 맞는 줄 ${this.out.childElementCount - this.out.getElementsByClassName('near').length}${this.out.childElementCount >= TAIL_DOM ? '+' : ''}` : '';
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

  /* ---------- 🔔 글자가 나오면 알리기 ---------- */
  /** 켜 두면 보고 있지 않아도 다시 연결한다 (AutoReconnect) */
  get keepAwake() { return !!this.bell; }

  async askBell() {
    const i = el('input.input', { value: this.bell ? this.bell.text : this.filter.value || localStorage.getItem('tailBell') || 'ERROR', spellcheck: false });
    const v = await modal({
      title: '🔔 이 글자가 나오면 알리기',
      body: el('div', i, el('div.hint', '새로 쌓이는 줄에 이 글자가 있으면 알립니다. /ERROR|시작 완료/ 처럼 쓰면 정규식입니다.\n다른 탭을 보거나 창을 내려 두어도 알리고, 여러 번 나와도 30초에 한 번만 알립니다. 이 탭을 닫으면 멈춥니다.')),
      buttons: [{ label: '취소', value: null }, this.bell && { label: '알림 끄기', value: 'off' }, { label: '알리기', primary: true, value: 'on', validate: () => (i.value.trim() ? !this.badRe(i.value.trim()) || fieldError(i, '정규식이 올바르지 않습니다.') : fieldError(i, '알릴 글자를 입력하세요.')) }].filter(Boolean),
    });
    if (v === 'on') this.setBell(i.value.trim()); else if (v === 'off') this.setBell('');
  }
  badRe(t) { const m = /^\/(.+)\/([a-z]*)$/.exec(t); if (m) try { new RegExp(m[1]); } catch (_) { return true; } return false; }

  setBell(text) {
    if (this.bell) clearTimeout(this.bell.timer);
    this.bell = text ? { text, match: this.matcher(text), n: 0, more: 0 } : null;
    if (text) localStorage.setItem('tailBell', text);
    if (this.state === 'open') this.skip = null; // 지난 줄은 이미 다 받았다
    this.drawBell();
    if (!text) return toast('로그 알림을 껐습니다.', 'info');
    toast(`🔔 "${text}" 이(가) 새로 나오면 알립니다.`, 'ok');
    if (this.state === 'closed' && !this.retry.timer) this.reconnect(); // 끊긴 채로 두면 지켜볼 수 없다
  }

  /** 받은 줄에서 찾는다. 처음에 받는 지난 줄은 뺀다 */
  ring(items) {
    let from = 0;
    if (this.skip) {
      if (Date.now() > this.skip.till) this.skip = null;
      else { from = Math.min(items.length, this.skip.left); this.skip.left -= from; if (!this.skip.left) this.skip = null; }
    }
    const b = this.bell;
    if (!b) return;
    let last = null, n = 0;
    for (let i = from; i < items.length; i++) if (b.match(items[i].t)) { items[i].bell = true; last = items[i]; n++; }
    if (!n) return;
    b.n += n; b.at = Date.now(); b.more += n; b.last = last.t.trim().slice(0, 200);
    this.drawBell();
    if (!b.timer) this.tellBell();
  }
  tellBell() {
    const b = this.bell, head = `${this.profile.name || this.profile.host} · ${this.path.split('/').pop()}: "${b.text}"${b.more > 1 ? ` ${b.more}줄` : ''}`;
    b.more = 0;
    b.timer = setTimeout(() => { b.timer = null; if (this.bell === b && b.more) this.tellBell(); }, TAIL_BELL);
    toastAct(`🔔 ${head}\n${b.last}`, '보기', () => this.toBell(), 'info');
    api.call('app:notify', head, b.last);
  }
  /** 더 지켜볼 수 없게 되었다: 조용히 멈추지 않는다 */
  bellStopped() {
    if (!this.bell || !App.tabs.includes(this)) return;
    const head = `${this.path.split('/').pop()}: 연결이 끊겨 로그 알림이 멈췄습니다`;
    toastAct(`⚠ ${head}`, '다시 연결', () => { App.activate(this); this.reconnect(); }, 'error');
    api.call('app:notify', head, this.profile.name || this.profile.host);
  }
  toBell() {
    if (!App.tabs.includes(this)) return toast('그 로그 탭은 닫혔습니다.', 'info');
    App.activate(this);
    if (this.paused) this.setPaused(false);
    const all = this.out.querySelectorAll('.tl.bell'), d = all[all.length - 1];
    if (!d) return toast(this.filter.value ? '필터에 가려져 있습니다. 필터를 지우면 보입니다.' : '화면에서 지워진 줄입니다.', 'info');
    d.scrollIntoView({ block: 'center' });
  }
  drawBell() {
    const b = this.bell;
    this.bellBtn.textContent = b ? `🔔 ${b.text}` : '🔔 알리기';
    this.bellBtn.title = b ? `"${b.text}" 이(가) 새로 나오면 알립니다. 눌러서 바꾸거나 끄기` : '고른 글자가 새로 나오면 알립니다 (다른 일을 하고 있어도)';
    this.bellBtn.classList.toggle('on', !!b);
    this.bellEl.classList.toggle('hidden', !b || !b.n);
    if (b && b.n) this.bellEl.textContent = `🔔 ${b.n}줄 · 마지막 ${new Date(b.at).toTimeString().slice(0, 8)}`;
  }

  save() { return saveOutput(`${this.profile.name || this.profile.host} ${this.path.split('/').pop()}`, this.visibleLines().join('\n')); }

  clear() {
    this.base += this.lines.length;
    this.lines = [];
    this.seen = { last: -1, after: 0 };
    this.out.textContent = '';
    this.held = 0; this.unseen = 0;
    this.drawNew(); this.drawPause(); this.drawCount();
  }

  onShow() { this.retry.onShow(); setTimeout(() => this.out.focus({ preventScroll: true }), 0); }

  async onClose() {
    if (this.bell) clearTimeout(this.bell.timer);
    this.bell = null;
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
