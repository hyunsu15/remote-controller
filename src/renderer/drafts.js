'use strict';
/** 저장하지 않은 편집 내용을 이 PC 에 임시로 보관했다가, 프로그램이 갑자기 꺼졌으면 되살린다 (main/drafts.js 가 암호화해 저장) */
const Drafts = {
  WAIT: 600, LONG: 5000,
  get on() { return Settings.get('editorDraft') !== false; },
  mark(text) { let h = 5381; for (let i = 0; i < text.length; i++) h = (h * 33 ^ text.charCodeAt(i)) >>> 0; return `${text.length}.${h}`; },

  /** 고칠 때마다 불린다. 멈추면 0.6초 뒤, 계속 치는 중이면 5초마다 보관. 서버와 같아지면 지운다 */
  track(tab) {
    if (tab.lossy || tab.profile.temp || tab.dropped) return;
    if (!tab.dirty) { this.forget(tab); if (tab.hasDraft) this.drop(tab); return; }
    if (!this.on) return;
    const gen = tab.cm.changeGeneration();
    if (gen === tab.draftGen) return;
    tab.draftGen = gen;
    const now = Date.now(), big = tab.cm.lineCount() > 20000;
    tab.draftFrom = tab.draftFrom || now;
    clearTimeout(tab.draftTimer);
    tab.draftTimer = setTimeout(() => this.save(tab), Math.max(0, Math.min(big ? 3000 : this.WAIT, tab.draftFrom + this.LONG - now)));
  },
  async save(tab) {
    this.forget(tab);
    if (!this.on || !tab.dirty || tab.dropped) return;
    tab.hasDraft = true;
    await api.call('draft:save', { profileId: tab.profile.id, path: tab.path, name: tab.name, text: tab.cm.getValue('\n'), base: this.mark(tab.savedText) }).catch(() => {});
  },
  /** 예약한 것만 거둔다 */
  forget(tab) { clearTimeout(tab.draftTimer); tab.draftTimer = null; tab.draftFrom = 0; },
  drop(tab) { this.forget(tab); tab.hasDraft = false; tab.draftGen = null; return api.call('draft:drop', tab.profile.id, tab.path).catch(() => {}); },
  /** 창을 떠나거나 프로그램을 끌 때 */
  flushAll() { return Promise.all([...Editors.tabs.values()].filter((t) => t.draftTimer).map((t) => this.save(t))).then(() => true); },

  /** 파일을 열었을 때 보관해 둔 내용이 있으면 물어본다 */
  async offer(tab) {
    if (!this.on || tab.lossy || tab.profile.temp) return;
    const d = await api.call('draft:get', tab.profile.id, tab.path).catch(() => null);
    if (!d || tab.dirty || !Editors.tabs.has(tab.key)) return;
    if (d.text === tab.savedText) return this.drop(tab);
    const moved = d.base !== this.mark(tab.savedText);
    const v = await modal({
      title: '고치던 내용이 있습니다', width: 520, sticky: true,
      body: el('div', el('div', rich(`${tab.name} 을(를) 고치다가 저장하지 않은 내용을 보관해 두었습니다.`)), el('div.muted.small', `${fmtDate(d.at)} 에 마지막으로 고침`),
        moved ? el('div.hint', '그 뒤에 서버 파일이 바뀌었습니다. 되살린 다음 저장할 때 바뀐 줄을 꼭 확인하세요.') : null),
      buttons: [{ label: '버리고 서버 내용으로', value: 'drop', lose: true }, { label: '되살리기', value: 'keep', primary: true, focus: true }],
    });
    if (v === 'drop') return this.drop(tab);
    if (tab.dirty) return; // 묻는 동안 다른 길로 고쳐졌다
    tab.hasDraft = true;
    tab.mustDiff = moved;
    const pos = tab.cm.getCursor();
    tab.cm.setValue(d.text);
    tab.cm.setCursor(pos);
    toast('고치던 내용을 되살렸습니다. 아직 서버에는 저장하지 않았습니다.', 'ok', 4000);
  },

  /** 설정에서 끄면 보관해 둔 것을 지우고, 켜면 고치던 것부터 보관한다 */
  toggled() {
    if (this.was === this.on) return;
    this.was = this.on;
    for (const t of Editors.tabs.values()) { this.forget(t); t.hasDraft = false; t.draftGen = null; }
    if (this.on) for (const t of Editors.tabs.values()) this.track(t); else api.call('draft:clear').catch(() => {});
    Editors.report();
  },

  /** 프로그램을 켰을 때 */
  async start() {
    this.was = this.on;
    Settings.onChange(() => this.toggled());
    window.addEventListener('blur', () => this.flushAll());
    if (!this.on) return;
    const list = await api.call('draft:list').catch(() => []), mine = [];
    for (const d of list) if (Profiles.byId(d.profileId)) mine.push(d); else api.call('draft:drop', d.profileId, d.path).catch(() => {});
    if (mine.length) toastAct(`저장하지 않고 꺼진 파일 ${mine.length}개를 보관해 두었습니다.`, '보기', () => this.showList(mine), 'info', 20000);
  },
  showList(list) {
    return ListPick.open({
      title: '저장하지 않은 내용', placeholder: '파일 이름', width: 760, note: '고르면 그 서버에 연결해 파일을 열고 되살릴지 묻습니다. 30일이 지나면 지워집니다.',
      rows: list.map((d) => { const p = Profiles.byId(d.profileId); return { icon: '✎', name: d.name, sub: `${fmtDate(d.at)} · ${p.name || p.host}: ${d.path}`, run: () => Editors.openAt(d.profileId, d.path) }; }),
    });
  },
};
