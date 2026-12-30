'use strict';
/**
 * 새로 고침을 누르지 않아도 파일 목록이 따라오게.
 *  - 내 PC: 보이는 폴더가 바뀌면 (무엇으로 바꾸든) 메인이 새 목록을 보내 준다 (main/localwatch.js)
 *  - 서버: 같은 서버의 터미널에서 명령을 실행하면, 출력이 나오는 동안 가끔, 그리고 멈추거나 끝났을 때 다시 읽는다
 * 달라진 줄만 고친다 (Pane.takeList). 끄는 중이거나 막 누른 때는 조금 뒤에 한다.
 */
const AUTO_SETTINGS = ['autoLocal', 'autoRemote'];

const AutoRefresh = {
  TICK: 1000,
  QUIET: 700,     // 출력이 이만큼 멈추면
  EVERY: 3000,    // 출력이 이어지는 동안. 달라진 것이 없으면 두 배씩 뜸하게
  SLOWEST: 30000,
  key: '',
  shown: new Set(),

  start() {
    api.on('local:changed', (dir, list) => { for (const p of this.panes(App.tabs)) if (!p.isRemote && p.cwd === dir) this.give(p, dir, list); });
    setInterval(() => this.sync(), this.TICK);
    document.addEventListener('visibilitychange', () => this.sync());
    Settings.onChange(() => this.sync());
  },

  /** 탭에 든 파일 패널들 (터미널 탭에 붙은 파일 화면도) */
  panes(tabs) { return tabs.flatMap((t) => [t, t.dock && t.dock.panel]).filter(Boolean).flatMap((t) => [t.a, t.b, t.local, t.remote]).filter((p) => p instanceof Pane); },
  /** 지금 눈에 보이는 것 */
  visible() { return document.hidden ? [] : this.panes(App.tabs.filter((t) => App.isVisible(t))).filter((p) => p.cwd && p.el.isConnected && p.listEl.clientHeight > 0); },

  /** 지켜볼 폴더가 달라졌으면 메인에 알린다 */
  sync() {
    const now = this.visible();
    const mine = Settings.get('autoLocal') ? now.filter((p) => !p.isRemote && p.cwd !== '::drives' && !/^\\\\[^\\]+\\?$/.test(p.cwd)) : [];
    const key = JSON.stringify(mine.map((p) => p.cwd)), fresh = mine.filter((p) => !this.shown.has(p));
    this.shown = new Set(mine);
    if (key !== this.key || fresh.length) {
      this.key = key;
      api.call('local:watch', [...new Set(mine.map((p) => p.cwd))], fresh.map((p) => p.cwd)).catch(() => {});
    }
    for (const p of now) if (p.isRemote && p.behind) this.load(p); // 안 보이는 동안 터미널에서 무언가 한 서버
  },

  /** 새 목록을 넘긴다. 손대는 중이면 조금 뒤에. 달라진 것이 있었으면 true */
  give(p, dir, list) {
    clearTimeout(p.giveLater);
    if (p.cwd !== dir || (p.going && p.going !== dir)) return false;
    if (this.inUse(p)) { this.later(p, dir); return true; }
    return p.takeList(list);
  },
  inUse(p) { return p.going || p.sprung || FileDrag.src || document.body.classList.contains('file-drag') || Date.now() - (p.downAt || 0) < 500; },
  /** 미룬 목록은 그사이 옛것이 되므로(방금 푼 폴더가 잠깐 사라져 보인다) 놓은 뒤에 새로 읽는다 */
  later(p, dir) {
    clearTimeout(p.giveLater);
    p.giveLater = setTimeout(async () => {
      if (p.cwd !== dir) return;
      if (this.inUse(p)) return this.later(p, dir);
      if (p.isRemote) return this.load(p);
      const run = p.goNow, list = await p.fetchList(dir).catch(() => null);
      if (list && p.goNow === run) this.give(p, dir, list);
    }, 500);
  },

  /** 서버 폴더를 조용히 다시 읽는다. 실패해도 알리지 않는다 (직접 누른 것이 아니다) */
  async load(p) {
    if (!p.tab.fsId || p.tab.state !== 'open') return false;
    if (p.autoBusy || p.going) { p.behind = true; return false; } // 끝난 뒤에 (sync)
    const dir = p.cwd, id = p.tab.fsId, run = p.goNow;
    p.autoBusy = true; p.behind = false;
    try {
      const list = await p.fetchList(dir);
      return !p.going && p.goNow === run && p.tab.fsId === id && this.give(p, dir, list);
    } catch (_) { return false; } finally { p.autoBusy = false; }
  },

  /* ---------- 터미널 ---------- */
  /** 터미널에 친 것. Enter(또는 Ctrl+C) 뒤에 나오는 출력부터 명령의 출력으로 본다 */
  typed(term, d) {
    if (term.isLocal) return;
    if (/[\r\n\x03\x04]/.test(d)) { if (term.auto) clearTimeout(term.auto.timer); term.auto = { start: Date.now(), at: 0, every: 0 }; }
    else if (term.auto) term.auto.echo = Date.now() + 400; // 친 글자가 되돌아온 것
  },
  output(term, s) {
    const a = term.auto, now = Date.now();
    if (!a || !Settings.get('autoRemote') || now < (a.echo || 0) || term.term.buffer.active.type === 'alternate') return; // vi·top 같은 전체 화면
    const due = a.at + a.every, ended = /[$#%>❯] ?$/.test(s.slice(-80).replace(/\x1b(?:\[[\d;?]*[a-zA-Z]|\][^\x07]*\x07)/g, ''));
    clearTimeout(a.timer);
    a.timer = setTimeout(() => this.follow(term, a), ended ? this.QUIET : Math.max(this.QUIET, due - now));
    if (now >= due && now - a.start >= this.EVERY) this.follow(term, a);
  },
  /** 이 터미널의 서버를 보고 있는 파일 패널을 다시 읽는다 */
  async follow(term, a) {
    clearTimeout(a.timer);
    const t = Date.now(), eye = this.visible();
    a.at = t; a.every = Math.max(this.EVERY, a.every);
    const same = this.panes(App.tabs).filter((p) => p.isRemote && p.cwd && p.tab.profile.id === term.profile.id);
    for (const p of same) if (!eye.includes(p)) p.behind = true;
    const got = await Promise.all(same.filter((p) => eye.includes(p)).map((p) => this.load(p)));
    const least = Math.max(this.EVERY, (Date.now() - t) * 10); // 느린 서버는 더 뜸하게
    a.every = got.includes(true) ? least : Math.min(this.SLOWEST, Math.max(least, a.every * 2));
  },
};
