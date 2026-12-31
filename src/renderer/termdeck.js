'use strict';
/* 한 화면에 터미널 여러 개: 탭으로 오가고 두 개까지 나란히.
 *  - TermDeck: 고르기·나란히·끝내기·그리기. 내 PC(LocalTerms, localterm.js)와 서버(ServerTerms)가 같이 쓴다
 *  - ServerTerms: 서버 터미널. 처음 연 터미널(main)이 탭과 툴바를 갖고, 나머지는 그 안에 들어온다.
 *    새 터미널은 이미 열린 SSH 연결을 같이 쓴다 (비밀번호를 다시 묻지 않는다)
 */
class TermDeck {
  /** ratioKey: 나란히 볼 때의 폭을 기억할 이름 */
  constructor(ratioKey) {
    this.terms = [];
    this.active = null;
    this.split = null; // [왼쪽, 오른쪽]
    this.uses = 0;
    this.tabs = el('div.lt-tabs', { role: 'tablist' });
    this.tabs.addEventListener('wheel', (e) => { if (e.deltaY && !e.ctrlKey) { e.preventDefault(); this.tabs.scrollLeft += e.deltaY; } }, { passive: false });
    this.splitBtn = el('button.btn.small', { type: 'button', onclick: () => this.toggleSplit() });
    this.handle = el('div.splitter-v.inner.lt-handle.hidden', { title: '끌어서 두 터미널의 폭 조절' });
    makeSplitter(this.handle, {
      cursor: 'col-resize',
      onMove: (_dx, _dy, ev) => {
        const r = this.panes.getBoundingClientRect();
        this.ratio = Math.min(0.85, Math.max(0.15, (ev.clientX - r.left) / r.width));
        localStorage.setItem(ratioKey, String(this.ratio));
        this.layout();
      },
    });
    this.ratio = parseFloat(localStorage.getItem(ratioKey)) || 0.5;
    this.panes = el('div.lt-panes', this.handle);
  }

  /** 터미널 t 의 탭. 한 번만 만들고 글자만 고친다 (누르는 사이 다시 그려 클릭을 놓치지 않게) */
  makeTab(t, menu) {
    t.nameEl = el('span.lt-name');
    t.tagEl = el('span.lt-tag.hidden');
    t.tabEl = el('div.lt-tab',
      el('button.lt-pick', { type: 'button', role: 'tab', onclick: () => this.activate(t) }, t.nameEl, t.tagEl),
      el('button.lt-x', { type: 'button', title: '이 터미널 끝내기', onclick: () => this.askClose(t) }, '✕'));
    t.tabEl.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // 가운데 단추의 자동 스크롤 막기
    t.tabEl.addEventListener('auxclick', (e) => { if (e.button === 1) this.askClose(t); });
    t.tabEl.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, menu()); });
  }

  doFit() { for (const t of this.split || [this.active]) if (t) t.doFit(); }

  /** t 를 활성으로. 나란히 보는 중에 다른 탭을 고르면 보던 쪽 자리에 들어온다 */
  activate(t, focus = true) {
    if (!this.terms.includes(t)) return;
    if (t !== this.active) {
      if (this.split && !this.split.includes(t)) this.split[Math.max(0, this.split.indexOf(this.active))] = t;
      this.active = t;
      t.used = ++this.uses;
      this.layout();
      this.reveal();
    }
    if (focus) t.showTerm();
  }

  /** 가장 최근에 본 터미널 (except 말고) */
  recent(except) { return this.terms.filter((x) => x !== except).sort((a, b) => (b.used || 0) - (a.used || 0))[0] || null; }

  /** 묶음에서 빼고 셸을 끝낸다. 나란히 보던 중이면 남은 쪽 하나로. return: 뺐는지 */
  remove(t) {
    const i = this.terms.indexOf(t);
    if (i < 0) return false;
    const hadFocus = t.pane.contains(document.activeElement) || t.tabEl.contains(document.activeElement);
    const left = this.split && this.split.includes(t) ? this.split.find((x) => x !== t) : null;
    this.terms.splice(i, 1);
    if (left) this.split = null;
    if (this.active === t) this.active = left || this.recent();
    this.drop(t);
    this.layout();
    // 다른 곳(파일 목록 등)에서 일하던 중이면 커서는 그대로
    if (this.onScreen()) { if (hadFocus || document.activeElement === document.body) this.active.showTerm(); else this.doFit(); }
    return true;
  }

  /** ◫ 두 개를 나란히 ↔ 하나로. 하나뿐이면 새로 열어 오른쪽에 */
  toggleSplit() {
    if (this.split) { this.split = null; this.layout(); return this.active.showTerm(); }
    const cur = this.active, other = this.recent(cur);
    if (!other) {
      const t = this.make();
      this.split = [cur, t];
      return this.activate(t);
    }
    this.split = [cur, other].sort((a, b) => this.terms.indexOf(a) - this.terms.indexOf(b)); // 탭 순서대로
    this.layout();
    if (other.mount) other.mount();
    cur.showTerm();
  }

  layout() {
    const sp = this.split;
    this.panes.classList.toggle('split', !!sp);
    this.handle.classList.toggle('hidden', !sp);
    for (const t of this.terms) {
      const at = sp ? sp.indexOf(t) : t === this.active ? 0 : -1;
      if (at >= 0) t.news = false;
      t.pane.classList.toggle('show', at >= 0);
      t.pane.classList.toggle('active', t === this.active);
      t.pane.style.order = at === 1 ? 2 : 0;
      t.pane.style.flex = sp && at >= 0 ? `${at ? 1 - this.ratio : this.ratio} 1 0` : '';
    }
    this.draw();
  }

  drawTabs() {
    const seen = new Map();
    for (const t of this.terms) {
      const n = (seen.get(t.label) || 0) + 1;
      seen.set(t.label, n);
      t.drawTab(n);
      t.tabEl.classList.toggle('active', t === this.active);
      t.tabEl.classList.toggle('in-split', !!this.split && this.split.includes(t));
      t.tabEl.firstChild.setAttribute('aria-selected', String(t === this.active));
    }
    this.splitBtn.replaceChildren('◫', el('span.wide', this.split ? ' 하나로 보기' : ' 나란히'));
    this.splitBtn.classList.toggle('on', !!this.split);
  }

  /** 고른 탭이 보이게 (탭이 많아 옆으로 밀려 있을 때) */
  reveal() {
    if (!this.active) return;
    const t = this.active.tabEl.getBoundingClientRect(), b = this.tabs.getBoundingClientRect();
    if (t.left < b.left) this.tabs.scrollLeft -= b.left - t.left;
    else if (t.right > b.right) this.tabs.scrollLeft += t.right - b.right;
  }
}

class ServerTerms extends TermDeck {
  constructor(main) {
    super('srvTermSplit');
    this.main = main;
    this.terms = [main];
    this.active = main;
    this.panes.classList.add('srv-deck');
    this.newBtn = el('button.btn.small.lt-add', { type: 'button', onclick: () => this.add() });
    this.strip = el('span.lt-strip.srv-deck', this.tabs, this.newBtn);
    this.join(main);
  }
  /** main 의 도구는 늘 툴바에 있고, 나머지는 여기서 옆에 끼운다. 지금 고른 터미널 것만 보인다 */
  join(t) {
    this.makeTab(t, () => this.tabItems(t));
    this.tabs.append(t.tabEl);
    this.panes.append(t.pane);
    if (t === this.main) return;
    this.main.toolsA.after(t.toolsA);
    this.main.toolsB.after(t.toolsB);
  }

  get dock() { return this.main.link; }
  onScreen() { return !this.dock || this.dock.visible('term'); }

  /** 새 터미널의 폴더: 파일을 보고 있으면 그 폴더, 아니면 보던 터미널의 폴더 */
  newDir() { const d = this.dock; return (d && d.visible('files') && d.filesDir()) || this.active.cwd || null; }

  make(cwd) {
    const t = new TerminalTab(this.main.profile, { embedded: true, deck: this, link: this.dock, cwd: cwd === undefined ? this.newDir() : cwd, onState: () => this.changed() });
    this.terms.push(t);
    this.join(t);
    return t;
  }
  add(cwd) { const t = this.make(cwd); this.activate(t); this.changed(); return t; }
  /** 다시 연 탭: 있던 터미널들을 탭에만 두고, 고를 때 연결한다 */
  restore(cwds) { for (const d of cwds) this.make(d || null); this.layout(); }
  /** 다시 열 때 쓸 폴더들 (탭 순서대로) */
  dirs() { return this.terms.map((t) => t.cwd || t.startCwd || null); }

  /** 상태나 개수가 바뀜: 탭 점, 파일·터미널 버튼도 */
  changed() {
    this.draw();
    const m = this.main;
    if (m.embedded) { if (m.opts.onState) m.opts.onState(); } else { App.updateTab(m); if (m.dock) m.dock.syncView(); }
    TabSave.touch();
  }

  async askClose(t) {
    if (this.terms.length < 2) return;
    if (t.state === 'open' && !t.atPrompt()
      && !(await confirmBox('터미널 끝내기', `${t.label}\n\n이 터미널에서 명령이 실행 중인 것 같습니다. 계속하면 ${hot('그 명령도 끝날 수 있습니다')}.`, { ok: '끝내기', danger: true }))) return;
    if (this.terms.length > 1) this.remove(t);
  }
  remove(t) { if (super.remove(t)) this.changed(); }
  drop(t) {
    t.tabEl.remove();
    if (t === this.main) { t.pane.classList.remove('show', 'active'); return t.sleep(); } // 탭과 툴바의 주인이라 셸만 끝낸다
    t.pane.remove();
    t.toolsA.remove();
    t.toolsB.remove();
    t.onClose(true).catch(() => {});
  }
  /** 탭을 닫을 때: 처음 것 말고 모두 */
  async closeExtras() {
    const list = this.terms.filter((t) => t !== this.main);
    this.ro && this.ro.disconnect();
    this.terms = [this.main]; this.active = this.main; this.split = null;
    await Promise.all(list.map((t) => t.onClose(true).catch(() => {})));
  }

  draw() {
    const many = this.terms.length > 1, key = Keys.label('app.newTerm');
    this.drawTabs();
    if (this.bar) this.bar.classList.toggle('many', many);
    this.tabs.classList.toggle('hidden', !many);
    this.splitBtn.classList.toggle('hidden', !many);
    this.newBtn.replaceChildren('＋', many ? '' : el('span.wide', ' 새 터미널'));
    this.newBtn.title = `이 서버의 터미널을 하나 더 엽니다 — 다시 로그인하지 않고, 지금 보는 폴더에서${key ? ` (${key})` : ''}`;
    this.newBtn.setAttribute('aria-label', '새 터미널');
    this.splitBtn.title = this.split ? '고른 터미널만 크게 봅니다 — 다른 터미널은 탭에 그대로 있습니다' : '터미널 두 개를 좌우로 나란히 봅니다';
    for (const t of new Set([this.main, ...this.terms])) for (const x of [t.toolsA, t.toolsB]) if (x) x.classList.toggle('hidden', t !== this.active);
  }
  /** 툴바를 만든 뒤: 좁으면 [＋ 새 터미널] 을 [＋] 로 */
  watch(bar) {
    this.bar = bar;
    this.ro = new ResizeObserver(() => requestAnimationFrame(() => { bar.classList.toggle('slim', bar.clientWidth < 900); this.reveal(); }));
    this.ro.observe(bar);
    this.layout();
  }

  newItem() { return { label: '＋ 새 터미널 (이 탭 안에)', key: Keys.label('app.newTerm'), action: () => this.add() }; }
  splitItem() { return { label: this.split ? '◫ 하나로 보기' : '◫ 터미널 두 개를 나란히', action: () => this.toggleSplit() }; }
  tabItems(t) {
    return [
      this.newItem(), this.splitItem(), '-',
      { label: '⟳ 다시 연결', action: () => { this.activate(t); t.askReconnect(); } }, '-',
      { label: '✕ 이 터미널 끝내기', danger: true, action: () => this.askClose(t) },
    ];
  }
}

/** 탭의 연결 상태: 터미널이 여럿이면 하나라도 연결되어 있는지 */
const tabState = (t) => (t && t.deck ? t.deck.terms.some((x) => x.state === 'open') ? 'open' : t.deck.active.state : t && t.state);
/** 탭에서 지금 보는 터미널 */
const curTerm = (t) => (t && t.deck ? t.deck.active : t);
