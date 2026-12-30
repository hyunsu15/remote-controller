'use strict';
/**
 * 지난번 탭 다시 열기.
 * 열어 둔 탭(서버, 보던 폴더, 파일/터미널 모양, 고정, 바꾼 이름)을 그때그때 적어 두었다가, 다음에 켤 때 다시 연다.
 *  - 비밀번호는 적지 않는다. 저장한 서버만 (바로 연결한 주소는 비밀번호가 없어 뺀다)
 *  - 직접 모두 닫고 끄면 남는 것이 없다. 갑자기 꺼져도 마지막으로 적은 것이 남는다
 * 설정 restoreTabs: ask(첫 화면에서 묻기) | auto(바로 열기) | off
 */
const TabSave = {
  KEY: 'openTabs',
  last: null,   // 지난번 것 { tabs, active }. 다시 열거나 필요 없다고 하면 null
  dirty: false,
  used: false,  // 이번에 탭을 연 적이 있는지
  timer: null,

  /** 켤 때 한 번. 서버 목록을 읽은 뒤에 */
  start() {
    let was = null;
    try { was = JSON.parse(localStorage.getItem(this.KEY)); } catch (_) {}
    const tabs = was && Array.isArray(was.tabs) ? was.tabs.filter((x) => x && (!x.pid || Profiles.byId(x.pid))) : [];
    this.last = tabs.length && Settings.get('restoreTabs') !== 'off' ? { tabs, active: was.active } : null;
    window.addEventListener('beforeunload', () => this.save());
    window.addEventListener('blur', () => this.save());
    if (this.last && Settings.get('restoreTabs') === 'auto') return this.restore();
    this.draw();
  },

  /** 탭이 열리거나 닫히거나 폴더가 바뀜 → 잠시 뒤 적는다 */
  touch() {
    if (App.tabs.length) this.used = true;
    if (!this.used) return; // 켜고 아무 탭도 열지 않았으면 지난번 것을 빈 것으로 덮지 않는다
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), 700);
  },
  save() {
    clearTimeout(this.timer);
    if (!this.dirty) return;
    this.dirty = false;
    const list = App.tabs.map((t) => [t, this.pack(App.describe(t, t.dock && t.dock.view()))]).filter((x) => x[1]);
    localStorage.setItem(this.KEY, JSON.stringify({ tabs: list.map((x) => x[1]), active: Math.max(0, list.findIndex((x) => x[0] === App.active)) }));
  },

  /** 서버 정보 대신 번호만 적는다 */
  pack(info) {
    if (!info || (info.profile && info.profile.temp)) return null;
    const { profile, ...rest } = info;
    return profile ? { ...rest, pid: profile.id } : rest;
  },

  nameOf(x) { const p = x.pid && Profiles.byId(x.pid); return x.renamed || (p ? (x.kind === 'tail' ? '📜 ' + x.src.name : p.name || p.host) : { local: '내 PC', scripts: '스크립트', batch: '일괄 명령' }[x.kind]); },

  /** 첫 화면의 안내 */
  draw() {
    const box = $('#welcomeTabs'), l = this.last;
    Profiles.renderHome(); // 파란 버튼은 하나만
    if (!l) return box.replaceChildren();
    const names = l.tabs.map((x) => this.nameOf(x)), always = el('input', { type: 'checkbox' });
    box.replaceChildren(
      el('div.wt-text', { title: names.join('\n') }, el('b', `지난번에 열어 둔 탭 ${names.length}개`), el('div.muted.wt-names', names.join(' · '))),
      el('div.wt-btns',
        el('button.btn.primary', { type: 'button', onclick: () => { if (always.checked) Settings.set('restoreTabs', 'auto'); this.restore(); } }, '다시 열기'),
        el('button.btn', { type: 'button', onclick: () => this.forget() }, '필요 없음'),
        el('label.check.small', { title: '⚙ 환경 설정 → 연결 · 터미널에서 바꿀 수 있습니다' }, always, ' 다음부터 묻지 않고 열기')));
  },

  forget() { this.last = null; if (!App.tabs.length) localStorage.removeItem(this.KEY); this.draw(); },

  /** 하나씩 연다: 비밀번호를 물어야 하는 서버가 여럿이어도 창이 한꺼번에 뜨지 않게 */
  async restore() {
    const l = this.last;
    if (!l) return;
    this.last = null;
    this.draw();
    let want = null, mine = null, moved = false;
    for (const [i, x] of l.tabs.entries()) {
      const p = x.pid && Profiles.byId(x.pid);
      if (x.pid && !p) continue;
      moved = moved || (!!mine && App.active !== mine); // 여는 사이에 다른 탭을 보러 갔으면 그대로 둔다
      const keep = moved && App.active, tab = App.reopen({ ...x, profile: p || undefined });
      if (!tab) continue;
      if (i === l.active) want = tab;
      if (keep) App.activate(keep); else mine = tab;
      for (const t0 = Date.now(); tab.state === 'connecting' && App.tabs.includes(tab) && (Date.now() - t0 < 3000 || $('#modalRoot').children.length);) await new Promise((r) => setTimeout(r, 100));
    }
    if (!moved && App.active === mine && App.tabs.includes(want)) App.activate(want);
  },
};
