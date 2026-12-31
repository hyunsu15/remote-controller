'use strict';
/* 💻 내 PC 파일·터미널: 서버와 상관없이 이 PC 안에서 파일·폴더를 복사/이동하고 셸을 쓰는 탭
 *   - [⌨ 터미널] 을 켜면 지금 패널의 폴더에서 PowerShell/cmd/Git Bash. 여러 개를 탭·나란히로 (localterm.js)
 *   - 왼쪽/오른쪽 두 패널 사이로 끌어다 놓기 = 복사, Shift 누른 채 놓기 = 이동
 *   - 즐겨찾기 폴더 위로 바로 끌어다 놓기 (그 폴더를 열지 않아도 됨)
 *   - Ctrl+C / Ctrl+X / Ctrl+V, F6(반대쪽으로 복사) / Shift+F6(이동), Ctrl+Z 되돌리기
 * 즐겨찾기는 원격 서버 즐겨찾기와 따로 이 PC 에만 저장된다 (pcFavorites).
 */

/** 내 PC 안에서 복사·이동 (💻 내 PC 탭과 서버 화면의 내 PC 쪽이 함께 쓴다). 마지막 작업은 tab.lastOp 에 두고 되돌린다 */
const LocalOps = {
  /** 시작했으면 true. quietSame: 끌다가 제자리에 놓은 것은 조용히 무시 */
  async run(tab, items, destDir, move, { quietSame } = {}) {
    if (!destDir || destDir === '::drives') return void toast('대상 폴더를 먼저 여세요. (드라이브 목록에는 넣을 수 없습니다)', 'error');
    const norm = PC.key;
    const parent = (x) => x.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '') || '/';
    items = items.filter((x) => x.name && x.name !== '..' && norm(x.path) !== norm(destDir));
    const same = items.filter((x) => norm(parent(x.path)) === norm(destDir));
    if (same.length && (quietSame || move)) items = items.filter((x) => !same.includes(x));
    if (!items.length) return void (same.length && !quietSame && toast('이미 이 폴더에 있습니다.', 'info', 2500));
    try {
      const ids = await api.call('xfer:local', {
        tabUid: tab.uid, label: '내 PC', move,
        items: items.map((x) => ({ path: x.path, name: x.name, isDir: x.isDir, size: x.size, mtime: x.mtime })),
        destDir,
      });
      const what = items.length === 1 ? `"${items[0].name}"` : `${items.length}개`;
      const dname = destDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || destDir;
      tab.lastOp = { n: ++undoSeq, ids, move, destDir, text: `${what} ${move ? '이동' : '복사'} → ${dname}` };
      if (tab.drawButtons) tab.drawButtons();
      this.tell(tab); // 작은 파일은 벌써 끝났을 수 있다
      return true;
    } catch (e) { toast(`${move ? '이동' : '복사'} 시작 실패: ` + e.message, 'error'); }
  },

  /** 다 끝났으면 한 번 알린다. 💻 내 PC 탭에 받는 폴더가 보이면 그것으로 충분하다 (되돌리기 단추도 늘 있다) */
  tell(tab) {
    const op = tab.lastOp, jobs = op && op.ids.map((id) => Transfers.jobs.get(id));
    if (!op || op.told || jobs.some((j) => !j || ['queued', 'running'].includes(j.status))) return;
    op.told = true;
    const done = jobs.filter((j) => j.status === 'done'), panes = tab.kind === 'local' ? [tab.a, tab.b] : [tab.local];
    const shown = panes.some((p) => p.samePath(p.cwd, op.destDir));
    if (!done.length || (tab.kind === 'local' && shown)) return;
    let t;
    const B = (label, fn) => el('button.btn.small', { type: 'button', onclick: () => { t.remove(); fn(); } }, label);
    t = toast([`✔ ${done.length === 1 ? done[0].name : `${done.length}개`} ${op.move ? '옮김' : '복사함'}\n→ ${op.destDir}`,
      el('div.toast-btns', B('↶ 되돌리기', () => this.undo(tab, op)), shown ? '' : B('그 폴더 열기', () => (tab.kind === 'local' ? tab.activePane : tab.local).go(op.destDir)))], 'ok', 9000);
  },

  /** op: 알림에서 누른 작업 (묻지 않는다. 그 뒤에 다른 작업을 했으면 되돌리지 않는다) */
  async undo(tab, asked) {
    const op = tab.lastOp;
    if (!op) return toast('되돌릴 작업이 없습니다. 이 PC 에서 지운 파일은 휴지통에 있습니다.', 'info', 2500);
    if (asked && asked !== op) return toast('그 뒤에 다른 작업을 해서 되돌릴 수 없습니다.', 'info', 3000);
    if (!asked && !(await confirmBox('되돌리기', `${op.text}\n\n이 작업을 되돌릴까요?\n복사한 파일은 휴지통으로 가고, 옮긴 파일은 원래 자리로 돌아갑니다.`, { ok: '되돌리기' }))) return;
    try {
      const r = await api.call('xfer:undo', op.ids);
      tab.lastOp = null;
      if (tab.drawButtons) tab.drawButtons();
      const parts = [];
      if (r.restored) parts.push(`${r.restored}개 제자리로`);
      if (r.trashed) parts.push(`${r.trashed}개 휴지통으로`);
      toast(`되돌렸습니다${parts.length ? ': ' + parts.join(', ') : ''}.` + (r.binned ? `\n덮어쓴 파일 ${r.binned}개의 예전 내용은 휴지통에 있습니다.` : '') + (r.overwritten ? `\n덮어쓴 파일 ${r.overwritten}개의 예전 내용은 되살릴 수 없습니다.` : '') + (r.failed.length ? `\n되돌리지 못한 것 ${r.failed.length}개: ${r.failed[0]}` : ''), r.failed.length ? 'error' : 'ok', r.failed.length || r.overwritten ? 7000 : 2500);
    } catch (e) { toast('되돌리기 실패: ' + e.message, 'error', 5000); }
    this.refresh(tab);
  },

  refresh(tab) { if (tab.kind === 'local') { tab.a.refresh(); tab.b.refresh(); } else tab.local.refresh(); },
};

/** 왼쪽 목록에서 통째로 숨길 수 있는 칸 */
const SIDE_SECS = { places: '📍 빠른 위치', net: '🌐 네트워크 공유' };

class LocalFilesTab {
  constructor() {
    this.kind = 'local';
    this.title = '💻 내 PC';
    this.color = '#2bb3a3';
    this.state = 'local'; // 탭 점: 연결 표시(초록) 대신 내 PC 색
    this.uid = 'lt' + (++tabUidSeq);
    this.favKey = 'pcFavorites';
    // 처음: 예전 로컬 즐겨찾기를 가져와서 시작
    if (localStorage.getItem(this.favKey) == null) localStorage.setItem(this.favKey, localStorage.getItem('localBookmarks') || '[]');
    this.whenReady = new Promise((r) => { this.setReady = r; }); // 두 패널의 첫 폴더가 열림
    this.lastOp = null; // { ids, text } 되돌리기용
    this.build();
  }

  /* ---------- 화면 ---------- */
  build() {
    this.a = new Pane(this, 'local', { id: 'pcA', title: '왼쪽', cls: 'local' });
    this.b = new Pane(this, 'local', { id: 'pcB', title: '오른쪽', cls: 'local2' });
    // 경로 칸에 치거나 찾기 칸을 쓴 쪽도 "고른 패널" 이다
    for (const p of [this.a, this.b]) p.el.addEventListener('focusin', () => { this.activePane = p; });
    for (const pn of [this.a, this.b]) this.setupPlaceDrop(pn);
    this._active = this.a;

    this.copyBtn = el('button.btn.small.accent', { onclick: () => this.sendSelected(false) });
    this.moveBtn = el('button.btn.small', { onclick: () => this.sendSelected(true) });
    this.undoBtn = el('button.btn.small.pc-undo', { onclick: () => this.undo() }, '↶ 되돌리기');
    const split = el('div.splitter-v.inner');
    this.body = el('div.files-body', this.a.el, split, this.b.el);
    makeSplitter(split, {
      cursor: 'col-resize',
      onMove: (_dx, _dy, ev) => {
        const r = this.body.getBoundingClientRect();
        const v = Math.min(0.85, Math.max(0.15, (ev.clientX - r.left) / r.width));
        this.a.el.style.flexBasis = v * 100 + '%';
        localStorage.setItem('pcSplit', String(v));
      },
    });
    this.a.el.style.flexBasis = parseFloat(localStorage.getItem('pcSplit') || '0.5') * 100 + '%';

    this.sideList = {}; // 칸마다 지금 있는 항목
    this.side = el('div.pc-side', { oncontextmenu: (e) => { if (e.target.closest('.pc-item, input')) return; e.preventDefault(); showMenu(e.clientX, e.clientY, this.sideItems()); } });
    const sideSplit = el('div.splitter-v.inner.pc-side-split');
    this.side.style.width = (parseInt(localStorage.getItem('pcSideW'), 10) || 210) + 'px';
    makeSplitter(sideSplit, {
      cursor: 'col-resize',
      onMove: (_dx, _dy, ev) => {
        const w = Math.max(140, Math.min(420, ev.clientX - this.side.getBoundingClientRect().left));
        this.side.style.width = w + 'px';
        localStorage.setItem('pcSideW', String(Math.round(w)));
        this.fit();
      },
    });
    // 좁은 창: 즐겨찾기 칸을 접고 이 버튼으로 연다. 파일을 끌고 버튼 위에 오면 열려서 그대로 놓을 수 있다
    this.sideBtn = el('button.btn.small.pc-side-btn', { title: '즐겨찾기 · 빠른 위치 · 네트워크 공유 열기 / 닫기', onclick: () => this.peekSide(!this.sideOpen) }, '⭐ 즐겨찾기');
    this.sideBtn.addEventListener('dragenter', (e) => { if (FileDrag.isFiles(e)) this.peekSide(true); });

    this.tip = this.buildTip();
    this.dock = new LocalDock(this);
    this.el = el('div.tabview.files-view.pc-view',
      el('div.toolbar',
        el('span.pc-badge', { title: '이 탭은 서버에 연결하지 않습니다. 이 PC 의 폴더와 셸만 씁니다.' }, '💻 내 PC 전용'),
        this.sideBtn, this.copyBtn, this.moveBtn,
        el('button.btn.small.pc-wide', { title: '복사(Ctrl+C) / 잘라내기(Ctrl+X) 한 것을 지금 패널의 폴더에 붙여넣기 (Ctrl+V)', onclick: () => Clip.paste(this.activePane) }, '📥 붙여넣기'),
        el('button.btn.small.pc-cmp', { title: '고른 두 파일(왼쪽·오른쪽에서 하나씩, 또는 한쪽에서 두 개)의 내용을 비교합니다.\n고른 것이 없으면 왼쪽·오른쪽 폴더를 하위까지 비교합니다', onclick: () => Compare.open(this) }, '⇆ 비교'),
        this.undoBtn,
        el('span.spacer'),
        el('button.btn.small.pc-wide', { title: '하위 폴더까지 파일 이름으로 찾기 (Ctrl+P)', onclick: () => QuickOpen.open(this.activePane) }, '🔍 이름으로 찾기'),
        moreBtn('파일', () => this.moreItems())),
      this.tip,
      this.pcBody = el('div.pc-body', this.side, sideSplit, this.body),
      this.dock.split, this.dock.wrap);
    this.dock.attach();
    this.el.addEventListener('mousedown', (e) => { if (!this.side.contains(e.target) && !this.sideBtn.contains(e.target)) this.peekSide(false); });
    this.el.addEventListener('drop', () => setTimeout(() => this.peekSide(false), 0), true);
    this.el.addEventListener('dragend', () => this.peekSide(false));
    new ResizeObserver(() => this.fit()).observe(this.el);
    this.renderSide();
    this.drawButtons();
  }

  /** 창 너비에 맞추기: 툴바는 한 줄로 줄이고, 파일 목록 둘이 너무 좁아지면 즐겨찾기 칸을 접는다 */
  fit() {
    const w = this.el.clientWidth;
    if (!w) return; // 안 보이는 탭
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 13;
    this.el.classList.toggle('pc-compact', w < 82 * rem);
    this.el.classList.toggle('pc-narrow', (w - parseFloat(this.side.style.width)) / 2 < 27 * rem);
  }
  get sideOpen() { return this.pcBody.classList.contains('side-open'); }
  peekSide(v) { this.pcBody.classList.toggle('side-open', v); this.sideBtn.classList.toggle('on', v); }

  /** 툴바 [⋯ 파일 더보기] */
  moreItems() {
    return [
      this.el.classList.contains('pc-compact') && { label: '🔍 이름으로 찾기…', key: Keys.label('files.quickOpen'), action: () => QuickOpen.open(this.activePane) },
      this.el.classList.contains('pc-compact') && { label: '📥 붙여넣기', key: Keys.label('local.paste'), action: () => Clip.paste(this.activePane) },
      { label: '⇆ 고른 두 파일 비교…', action: () => { const p = Compare.pair(this); if (p) Compare.items(this, p); else toast(Compare.HOW, 'info', 5000); } },
      { label: '⇆ 왼쪽·오른쪽 폴더 비교…', action: () => Compare.folders(this, this.a.cwd, this.b.cwd) },
      '-',
      { label: '🔎 내용으로 찾기', key: Keys.label('files.grep'), action: () => ContentSearch.open(this.activePane) },
      '-',
      { label: '⇄ 왼쪽·오른쪽 폴더 맞바꾸기', action: () => this.swap() },
      { label: '⇉ 반대쪽도 지금 폴더로 열기', action: () => this.otherPane(this.activePane).go(this.activePane.cwd) },
      '-',
      ...this.sideItems(),
      '-',
      { label: '💡 사용법 보기', action: () => Help.open('guide', 3) },
    ];
  }

  /** 처음 한 번만 보이는 한 줄 안내. 자세한 것은 ⋯ 파일 더보기 → 사용법 보기 */
  buildTip() {
    const B = (t) => el('b', t);
    const text = el('span.srv-tip-text', '💡 반대쪽으로 ', B('끌어다 놓으면 복사'), ', ', el('kbd', 'Shift'), ' 를 누르면 ', B('이동'), ' · 잘못했으면 ', B('↶ 되돌리기'), ' · 자주 쓰는 폴더는 ', B('⭐ 즐겨찾기'), '로 · 자세한 사용법은 ', B('⋯ 파일 더보기'));
    text.title = text.textContent;
    const tip = el('div.pc-tip.one-line' + (localStorage.getItem('pcTipDone') ? '.hidden' : ''), text,
      el('button.btn.small.primary', { type: 'button', onmousedown: (e) => e.preventDefault(), onclick: () => { tip.classList.add('hidden'); localStorage.setItem('pcTipDone', '1'); } }, '알겠어요'));
    return tip;
  }

  /* ---------- 활성 패널 ---------- */
  get activePane() { return this._active; }
  set activePane(p) {
    if (!p || this._active === p) return;
    this._active = p;
    this.drawButtons();
  }

  otherPane(p) { return p === this.a ? this.b : this.a; }

  drawButtons() {
    const toRight = this._active === this.a;
    const arrowL = toRight ? '' : '◀ ', arrowR = toRight ? ' ▶' : '';
    const none = !this._active.selected().length;
    const where = toRight ? '오른쪽' : '왼쪽';
    this.copyBtn.disabled = this.moveBtn.disabled = none;
    this.copyBtn.replaceChildren(arrowL, el('span.pc-wide', `${where}으로 `), `복사${arrowR}`);
    this.copyBtn.title = none ? '먼저 복사할 파일을 고르세요. 반대쪽으로 끌어다 놓아도 됩니다' : `${toRight ? '왼쪽' : '오른쪽'} 패널에서 고른 파일을 ${where} 패널의 폴더로 복사 (${Keys.label('files.transfer')})`;
    this.moveBtn.replaceChildren(arrowL, el('span.pc-wide', `${where}으로 `), `이동${arrowR}`);
    this.moveBtn.title = none ? '먼저 옮길 파일을 고르세요. Shift 를 누른 채 반대쪽으로 끌어다 놓아도 됩니다' : `고른 파일을 ${where} 패널의 폴더로 옮기기 (${Keys.label('local.move')}). 원래 자리에서는 없어집니다.`;
    this.a.el.classList.toggle('pc-active', this._active === this.a);
    this.b.el.classList.toggle('pc-active', this._active === this.b);
    for (const p of [this.a, this.b]) p.el.classList.toggle('cur', p === this._active);
    if (this.side) { this.side.classList.toggle('to-a', this._active === this.a); this.side.classList.toggle('to-b', this._active === this.b); }
    const op = this.lastOp;
    this.undoBtn.disabled = !op;
    this.undoBtn.title = op ? `되돌리기: ${op.text} (${Keys.label('local.undo')})` : '되돌릴 작업이 없습니다';
  }

  /** 패널에서 고른 것이 바뀜 */
  onSel(pane) { if (pane === this._active) this.drawButtons(); }

  onLocalCwd(pane, p) {
    this.peekSide(false);
    localStorage.setItem('pcLast_' + pane.pid, p);
    if (pane === this.activePane && this.dock.filesDir()) this.dock.onFilesCwd(p);
    if (this.side) this.side.querySelectorAll('.pc-item').forEach((r) => this.markRow(r));
    // 처음 연 공유 폴더는 "🌐 네트워크 공유" 최근 목록에 나오도록
    if (NetShare.isUnc(p) && !NetShare.recent().some((x) => x.toLowerCase() === (NetShare.root(p) || '').toLowerCase())) setTimeout(() => this.renderSide(), 50);
  }

  /** 연결된 네트워크 드라이브 (net use) — 느릴 수 있어 따로 읽고 다시 그림 */
  async loadNet() {
    try { this.uses = await api.call('local:netUses'); } catch (_) { this.uses = []; }
    this.renderSide();
  }

  /* ---------- 즐겨찾기 / 빠른 위치 ---------- */
  favs() { return Bookmarks.norm(JSON.parse(localStorage.getItem(this.favKey) || '[]')); }
  setFavs(list) { localStorage.setItem(this.favKey, JSON.stringify(Bookmarks.clean(list))); this.onFavsChanged(); }
  onFavsChanged() { for (const t of App.tabs) if (t.kind === 'local') t.renderSide(); }
  favName(b) { return b.label || b.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || b.path; }

  addFavs(paths) {
    const list = this.favs();
    let n = 0;
    for (const p of paths) if (p && p !== '::drives' && !list.some((b) => PC.key(b.path) === PC.key(p))) { list.push({ path: p }); n++; }
    if (!n) return toast('이미 즐겨찾기에 있습니다.', 'info', 1500);
    this.setFavs(list);
    toast(`즐겨찾기에 ${n}개 추가했습니다. 이제 그 이름 위로 파일을 끌어다 놓으면 바로 들어갑니다.`, 'ok', 3000);
  }

  async renderSide() {
    if (!this.places) {
      try { this.places = await api.call('local:places'); } catch (_) { this.places = []; }
      try { this.drives = (await api.call('local:list', '::drives')).map((d) => d.path); } catch (_) { this.drives = []; }
    }
    const favs = this.favs();
    const q = (this.favFilter && this.favFilter.value.trim().toLowerCase()) || '';
    const side = this.side;
    const keepFocus = document.activeElement === this.favFilter;
    side.replaceChildren();

    // 열 곳: 사이드바 항목을 누르면 어느 패널에서 열리는지 (= 활성 패널). 눌러서 바꿀 수 있음
    side.append(el('div.pc-target', { title: '왼쪽 목록의 폴더를 누르면 여기서 고른 패널에서 열립니다.\n패널을 누르면 그쪽으로 바뀝니다. 항목 옆 ◀ ▶ 로 바로 골라 열 수도 있습니다.' },
      el('span.pc-target-label', '열 곳'),
      el('button.pc-to-a', { onclick: () => { this.activePane = this.a; this.a.listEl.focus({ preventScroll: true }); } }, '◀ 왼쪽'),
      el('button.pc-to-b', { onclick: () => { this.activePane = this.b; this.b.listEl.focus({ preventScroll: true }); } }, '오른쪽 ▶')));
    side.classList.toggle('to-a', this.activePane === this.a);
    side.classList.toggle('to-b', this.activePane === this.b);

    // ⭐ 즐겨찾기
    side.append(el('div.pc-sec',
      el('span', '⭐ 즐겨찾기'),
      el('span.muted.small', favs.length ? ` ${favs.length}` : ''),
      el('span.spacer'),
      el('button.icon-btn.tiny', { title: '지금 패널의 폴더를 즐겨찾기에 추가', onclick: () => this.addFavs([this.activePane.cwd]) }, '＋')));
    if (favs.length > 6) {
      this.favFilter = this.favFilter || el('input.filter-input.pc-fav-filter', { placeholder: '즐겨찾기 찾기', oninput: () => this.renderSide() });
      side.append(this.favFilter);
      if (keepFocus) setTimeout(() => this.favFilter.focus(), 0);
    }
    const list = el('div.pc-list');
    favs.forEach((b, i) => {
      if (q && !(this.favName(b) + ' ' + b.path).toLowerCase().includes(q)) return;
      list.append(this.placeItem({ icon: '📁', label: this.favName(b), path: b.path }, { fav: b, index: i }));
    });
    side.append(list);
    // 끌어다 놓아 추가하는 칸 (처음 쓰는 사람도 알 수 있게 항상 보임)
    const zone = el('div.pc-fav-drop', favs.length ? '＋ 폴더를 여기로 끌어 놓으면 추가' : '📂 자주 쓰는 폴더를\n여기로 끌어다 놓으세요\n\n그 뒤로는 이름 위로 파일을\n놓기만 하면 복사됩니다');
    this.setupFavZone(zone);
    side.append(zone);

    // 📍 빠른 위치
    const uses = this.uses || [];
    const placeItems = [...this.places];
    for (const d of this.drives) {
      const u = uses.find((x) => x.drive && d.toUpperCase().startsWith(x.drive.toUpperCase()));
      placeItems.push({ icon: u ? '🌐' : '💽', label: d.replace(/\\$/, '') + (u ? `  ${u.remote}` : ''), path: d });
    }
    this.sideList.places = placeItems;
    if (!this.secHidden('places')) side.append(this.secHead('places'), this.placeList('places', placeItems));

    // 🌐 네트워크 공유 폴더 (맥·리눅스는 PC 가 연결해 둔 폴더로 열린다)
    if (!PC.win) return;
    const netItems = [];
    const seen = new Set();
    for (const u of uses.filter((x) => !x.drive)) {
      seen.add(u.remote.toLowerCase());
      netItems.push({ icon: '🌐', label: u.remote.replace(/^\\\\/, ''), path: u.remote });
    }
    for (const r of NetShare.recent()) {
      if (seen.has(r.toLowerCase()) || uses.some((u) => u.drive && u.remote.toLowerCase() === r.toLowerCase())) continue;
      netItems.push({ icon: '🌐', label: r.replace(/^\\\\/, ''), path: r, recent: true });
    }
    this.sideList.net = netItems;
    if (!this.secHidden('net')) side.append(this.secHead('net', el('button.icon-btn.tiny', { title: '공유 폴더 열기 (\\서버\공유)', onclick: () => NetShare.open(this.activePane) }, '＋')), this.placeList('net', netItems), el('button.btn.small.pc-net-btn', { title: '탐색기 주소창에 넣던 \\서버\공유 주소로 열기. 로그인이 필요하면 물어봅니다.', onclick: () => NetShare.open(this.activePane) }, '🌐 공유 폴더 열기…'));
    if (!this.uses && !this._netLoading) { this._netLoading = true; this.loadNet(); }
  }

  /* 숨기기: 숨긴 것은 자리를 전혀 남기지 않는다. 다시 보이기는 숨길 때의 알림, ⋯ 파일 더보기, 왼쪽 목록의 우클릭에 있다 */
  /** 칸(빠른 위치·네트워크 공유)을 숨겼는지. 이 PC 에 기억 */
  secHidden(key) { return localStorage.getItem('pcFold_' + key) === '1'; }
  hideSec(key, v) {
    if (v) localStorage.setItem('pcFold_' + key, '1'); else localStorage.removeItem('pcFold_' + key);
    this.renderSide();
    if (v) this.toldHidden(`"${SIDE_SECS[key]}" 칸을`, () => this.hideSec(key, false));
  }
  toldHidden(what, undo) {
    toastAct(`${what} 숨겼습니다. 나중에 다시 보려면 ⋯ 파일 더보기`, '↶ 다시 보이기', undo, 'info', 7000);
  }

  secHead(key, ...extra) {
    return el('div.pc-sec', el('span', SIDE_SECS[key]), el('span.spacer'), ...extra,
      el('button.icon-btn.tiny.pc-hide', { title: '이 칸 숨기기 (⋯ 파일 더보기에서 다시 보이기)', onclick: () => this.hideSec(key, true) }, '－'));
  }

  /* 항목 하나씩 숨기기 (빠른 위치·네트워크 공유). 경로로 기억 */
  hiddenPlaces() { try { return new Set(JSON.parse(localStorage.getItem('pcHiddenPlaces') || '[]')); } catch (_) { return new Set(); } }
  isHiddenPlace(path) { return this.hiddenPlaces().has(String(path).toLowerCase()); }
  setHiddenPlaces(items, hide) {
    const set = this.hiddenPlaces();
    for (const p of items) { const k = String(p.path).toLowerCase(); if (hide) set.add(k); else set.delete(k); }
    localStorage.setItem('pcHiddenPlaces', JSON.stringify([...set]));
    if (hide) this.peekHidden = false; // 숨긴 것을 보던 중이어도 방금 숨긴 것은 바로 사라지게
    this.renderSide();
    if (hide) this.toldHidden(items.length === 1 ? `"${items[0].label.trim()}" 항목을` : `${items.length}개를`, () => this.setHiddenPlaces(items, false));
  }

  /** 숨긴 항목은 빼고 그린다. [숨긴 항목 보기] 를 켠 동안에만 흐리게 함께 보여 준다 */
  placeList(key, items) {
    const list = el('div.pc-list');
    for (const p of items) {
      const hidden = this.isHiddenPlace(p.path);
      if (!hidden || this.peekHidden) list.append(this.placeItem(p, { hideable: true, hidden }));
    }
    return list;
  }

  /** 왼쪽 목록에서 보일 것 고르기 (⋯ 파일 더보기, 왼쪽 목록 우클릭) */
  sideItems() {
    const keys = Object.keys(SIDE_SECS).filter((k) => k !== 'net' || PC.win);
    const hid = keys.filter((k) => !this.secHidden(k)).flatMap((k) => (this.sideList[k] || []).filter((p) => this.isHiddenPlace(p.path)));
    return [
      { label: '왼쪽 목록에 보이기', header: true },
      ...keys.map((k) => ({ label: `${this.secHidden(k) ? '☐' : '☑'} ${SIDE_SECS[k]}`, action: () => this.hideSec(k, !this.secHidden(k)) })),
      hid.length && { label: `${this.peekHidden ? '☑' : '☐'} 숨긴 항목 ${hid.length}개도 흐리게 보기`, action: () => { this.peekHidden = !this.peekHidden; this.renderSide(); } },
      hid.length && { label: `↺ 숨긴 항목 ${hid.length}개 모두 되살리기`, action: () => this.setHiddenPlaces(hid, false) },
    ].filter(Boolean);
  }

  /** 사이드바 한 줄: 누르면 지금 패널에서 열기, 파일을 끌어 놓으면 그 폴더로 복사/이동 */
  placeItem(p, { fav, index, hideable, hidden } = {}) {
    const row = el('div.pc-item', {
      title: `${p.path}\n클릭: "열 곳" 패널에서 열기 · ◀ ▶: 왼쪽/오른쪽에서 열기 (Ctrl+클릭: 반대쪽)\n패널로 끌어 놓으면 그 패널에서 열기 · 파일을 이 줄에 끌어 놓으면 이 폴더로 복사 (Shift: 이동)`,
      draggable: true,
      onclick: (e) => (e.ctrlKey ? this.otherPane(this.activePane) : this.activePane).go(p.path),
      onauxclick: (e) => { if (e.button === 1) this.otherPane(this.activePane).go(p.path); },
      oncontextmenu: (e) => { e.preventDefault(); this.placeMenu(e, p, fav, index, hideable); },
    }, el('span.pc-icon', p.icon || '📁'), el('span.pc-label', p.label),
    // ◀ ▶: 활성 패널과 상관없이 그쪽에서 열기. 그 패널이 지금 이 폴더면 계속 보임
    el('span.pc-lr',
      el('button.pc-go.pc-go-a', { title: '왼쪽 패널에서 열기', onclick: (e) => { e.stopPropagation(); this.openIn(this.a, p.path); } }, '◀'),
      el('button.pc-go.pc-go-b', { title: '오른쪽 패널에서 열기', onclick: (e) => { e.stopPropagation(); this.openIn(this.b, p.path); } }, '▶')),
    fav ? el('button.icon-btn.tiny.pc-x', { title: '즐겨찾기에서 빼기 (폴더는 그대로)', onclick: (e) => { e.stopPropagation(); this.setFavs(this.favs().filter((x) => x.path !== fav.path)); } }, '✕') : null,
    hideable ? el('button.icon-btn.tiny.pc-x' + (hidden ? '.pc-unhide' : ''), {
      title: hidden ? '다시 보이기' : '이 항목 숨기기 (폴더는 그대로, ⋯ 파일 더보기에서 되살림)',
      onclick: (e) => { e.stopPropagation(); this.setHiddenPlaces([p], !hidden); },
    }, hidden ? '↺' : '－') : null);
    row.dataset.path = p.path;
    if (hidden) row.classList.add('is-hidden');
    this.markRow(row);
    // 끌기: 패널에 놓으면 그 패널에서 열기, 즐겨찾기끼리는 순서 바꾸기
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-rm-place', p.path);
      if (fav) e.dataTransfer.setData('application/x-rm-fav', String(index));
      e.dataTransfer.effectAllowed = 'copyMove';
    });
    row.addEventListener('dragover', (e) => {
      const t = e.dataTransfer.types;
      if (fav && t.includes('application/x-rm-fav')) { e.preventDefault(); row.classList.add('reorder'); return; }
      if (!t.includes(DND_TYPE) && !t.includes('Files')) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = e.shiftKey ? 'move' : 'copy';
      FileDrag.hover(row);
      this.dragHint(e, `${p.label} 폴더 안에`);
    });
    row.addEventListener('dragleave', (e) => { if (row.contains(e.relatedTarget)) return; row.classList.remove('reorder'); if (FileDrag.hoverEl === row) FileDrag.leave(); });
    row.addEventListener('drop', (e) => {
      row.classList.remove('reorder');
      const t = e.dataTransfer.types;
      if (fav && t.includes('application/x-rm-fav')) {
        e.preventDefault();
        const from = parseInt(e.dataTransfer.getData('application/x-rm-fav'), 10);
        const list = this.favs();
        const [m] = list.splice(from, 1);
        list.splice(index, 0, m);
        return this.setFavs(list);
      }
      if (!t.includes(DND_TYPE) && !t.includes('Files')) return;
      e.preventDefault(); e.stopPropagation();
      this.dropData(this.dropDataOf(e), p.path);
    });
    return row;
  }

  /** 사이드바 줄: 왼쪽/오른쪽 패널이 지금 이 폴더인지 표시 */
  markRow(row) {
    const norm = PC.key;
    const p = norm(row.dataset.path);
    const inA = !!this.a.cwd && norm(this.a.cwd) === p, inB = !!this.b.cwd && norm(this.b.cwd) === p;
    row.classList.toggle('cur', inA || inB);
    row.classList.toggle('in-a', inA);
    row.classList.toggle('in-b', inB);
  }

  /** 이 패널에서 열고 그 패널을 활성으로 */
  openIn(pane, path) {
    this.activePane = pane;
    pane.go(path);
  }

  /** 사이드바 항목을 패널로 끌어 놓으면 그 패널에서 열기 */
  setupPlaceDrop(pane) {
    const isPlace = (e) => e.dataTransfer.types.includes('application/x-rm-place');
    pane.el.addEventListener('dragover', (e) => {
      if (!isPlace(e)) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      pane.el.classList.add('pc-place-hover');
    }, true);
    pane.el.addEventListener('dragleave', (e) => { if (!pane.el.contains(e.relatedTarget)) pane.el.classList.remove('pc-place-hover'); }, true);
    pane.el.addEventListener('drop', (e) => {
      if (!isPlace(e)) return;
      e.preventDefault(); e.stopPropagation();
      pane.el.classList.remove('pc-place-hover');
      this.openIn(pane, e.dataTransfer.getData('application/x-rm-place'));
    }, true);
    pane.el.addEventListener('dragend', () => pane.el.classList.remove('pc-place-hover'), true);
  }

  placeMenu(e, p, fav, index, hideable) {
    const list = this.favs();
    const hidden = hideable && this.isHiddenPlace(p.path);
    showMenu(e.clientX, e.clientY, [
      { label: '왼쪽에서 열기', action: () => this.a.go(p.path) },
      { label: '오른쪽에서 열기', action: () => this.b.go(p.path) },
      { label: '⌨ 이 폴더에서 터미널', action: () => this.dock.openHere(p.path) },
      { label: '탐색기에서 보기', action: () => api.call('local:reveal', p.path) },
      '-',
      this.activePane.selected().length && { label: `고른 ${this.activePane.selected().length}개를 여기로 복사`, action: () => this.run(this.activePane.selected(), p.path, false) },
      this.activePane.selected().length && { label: `고른 ${this.activePane.selected().length}개를 여기로 이동`, action: () => this.run(this.activePane.selected(), p.path, true) },
      Clip.pc && { label: `여기에 붙여넣기 (${Clip.pc.items.length}개 ${Clip.pc.move ? '옮기기' : '복사'})`, action: () => Clip.paste(this.activePane, p.path) },
      '-',
      !fav && { label: '⭐ 즐겨찾기에 추가', action: () => this.addFavs([p.path]) },
      fav && { label: '이름 바꾸기…', action: async () => {
        const v = await promptText('즐겨찾기 이름', p.path, fav.label || '', { hint: '비우면 폴더 이름을 씁니다.' });
        if (v == null) return;
        list[index].label = v.trim();
        this.setFavs(list);
      } },
      fav && index > 0 && { label: '위로', action: () => { list.splice(index - 1, 0, list.splice(index, 1)[0]); this.setFavs(list); } },
      fav && index < list.length - 1 && { label: '아래로', action: () => { list.splice(index + 1, 0, list.splice(index, 1)[0]); this.setFavs(list); } },
      fav && { label: '즐겨찾기에서 빼기 (폴더는 그대로)', action: () => this.setFavs(list.filter((x) => x.path !== fav.path)) },
      hideable && { label: hidden ? '↺ 다시 보이기' : '－ 이 항목 숨기기', action: () => this.setHiddenPlaces([p], !hidden) },
      p.recent && { label: '최근 공유 폴더 목록에서 빼기', action: () => { NetShare.forget(p.path); this.renderSide(); } },
      NetShare.isUnc(p.path) && { label: '🔑 다른 계정으로 로그인…', action: () => NetShare.open(this.activePane, { path: NetShare.root(p.path) || p.path, error: '로그인 정보를 넣어 주세요.' }) },
    ].filter((x, i, a) => x && !(x === '-' && (i === 0 || a[i - 1] === '-'))));
  }

  /** "여기로 끌어 놓으면 즐겨찾기에 추가" 칸 */
  setupFavZone(zone) {
    zone.addEventListener('dragover', (e) => {
      const t = e.dataTransfer.types;
      if (!t.includes(DND_TYPE) && !t.includes('Files')) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      FileDrag.hover(zone);
      this.dragHint(e, null, '⭐ 즐겨찾기에 추가 (복사하지 않음)');
    });
    zone.addEventListener('dragleave', () => { if (FileDrag.hoverEl === zone) FileDrag.leave(); });
    zone.addEventListener('drop', async (e) => {
      e.preventDefault(); e.stopPropagation();
      const items = await this.itemsFrom(this.dropDataOf(e));
      if (!items) return;
      const dirs = items.filter((x) => x.isDir).map((x) => x.path);
      if (!dirs.length) return toast('폴더만 즐겨찾기에 넣을 수 있습니다. 파일은 그 파일이 있는 폴더를 넣어 주세요.', 'info', 3500);
      this.addFavs(dirs);
    });
  }

  /* ---------- 끌어 놓기 안내 ---------- */
  dragHint(e, dest, fixed) {
    const src = FileDrag.source(e);
    if (src && src.isRemote && !fixed) return FileDrag.hint(e, `⬇ 다운로드 → ${dest}`);
    FileDrag.hint(e, fixed || `${e.shiftKey ? '✂ 이동' : '📋 복사'} → ${dest}${e.shiftKey ? '' : '   (Shift: 이동)'}`, !fixed && e.shiftKey);
  }

  /* ---------- 끌어 놓기 / 복사 / 이동 ---------- */
  dropDataOf(ev) { return { raw: ev.dataTransfer.getData(DND_TYPE), files: [...ev.dataTransfer.files], move: ev.shiftKey }; }

  async itemsFrom({ raw, files }) {
    if (raw) return JSON.parse(raw).items; // 다른 탭의 내 PC 패널에서 끌어온 것도 내 PC 경로
    // Windows 탐색기에서 끌어온 것
    const paths = files.map((f) => api.pathForFile(f)).filter(Boolean);
    if (!paths.length) return null;
    return api.call('local:statMany', paths);
  }

  /** Pane 의 setupDrop 과 왼쪽 목록에서 호출. data: { raw, files, move } */
  async dropData(data, destDir) {
    // 서버 파일 탭의 원격 패널에서 끌어옴 → 그 탭에서 여기로 다운로드
    if (data.raw) {
      const d = JSON.parse(data.raw);
      const src = d.tabUid !== this.uid && d.side === 'remote' && FilesTabs.get(d.tabUid);
      if (src) return src.transfer('down', d.items, destDir);
    }
    const items = await this.itemsFrom(data);
    if (items) this.run(items, destDir, data.move, { quietSame: true });
  }

  dropLocal() { return true; } // Pane 에게 "내 PC 탭" 임을 알림

  /** F6 / 버튼: 고른 것을 반대쪽 패널로 */
  sendSelected(move) {
    const from = this.activePane;
    const s = from.selected();
    if (!s.length) return toast(`${move ? '옮길' : '복사할'} 파일을 먼저 고르세요. (클릭, Ctrl+클릭으로 여러 개)`, 'info', 2500);
    this.run(s, this.otherPane(from).cwd, move);
  }

  /** Pane.transferSelected(F6) 가 부르는 이름 */
  transfer(_dir, items, destDir) { return this.run(items, destDir, false); }

  run(items, destDir, move, opts) { return LocalOps.run(this, items, destDir, move, opts); }
  undo() { return LocalOps.undo(this); }

  /* ---------- 패널 키 / 메뉴 ---------- */
  onPaneKey(e, pane) {
    const M = (id) => Keys.match(e, id);
    if (M('local.move')) { this.activePane = pane; this.sendSelected(true); return true; }
    if (M('files.transfer')) { this.activePane = pane; this.sendSelected(false); return true; }
    return false;
  }

  paneMenu(pane, s, one) {
    const other = this.otherPane(pane);
    const where = other === this.b ? '오른쪽' : '왼쪽', pair = Compare.pair(this, pane);
    return [
      s.length === 2 && pair && { label: `⇆ 고른 두 ${pair[0].isDir ? '폴더' : '파일'} 비교`, action: () => Compare.items(this, pair) },
      s.length && { label: `${where} 패널로 복사`, key: Keys.label('files.transfer'), action: () => this.run(s, other.cwd, false) },
      s.length && { label: `${where} 패널로 이동`, key: Keys.label('local.move'), action: () => this.run(s, other.cwd, true) },
      !s.length && pane.cwd !== '::drives' && { label: '⭐ 지금 폴더를 즐겨찾기에 추가', action: () => this.addFavs([pane.cwd]) },
      (one ? one.isDir : !s.length && pane.cwd !== '::drives') && { label: '⌨ 이 폴더에서 터미널', action: () => this.dock.openHere(one ? one.path : pane.cwd) },
    ];
  }

  /** 우클릭 → 더보기 ▸ 에 넣을 것 */
  paneMenuMore(s, pane) {
    const pair = s.length === 1 && Compare.pair(this, pane), it = pair && pair[pane === this.a ? 1 : 0];
    return [
      it && { label: `⇆ ${pane === this.a ? '오른쪽' : '왼쪽'} "${it.name.replace(/^(.{22}).{3,}$/, '$1…')}" 와 비교`, action: () => Compare.items(this, pair) },
      { label: '⭐ 즐겨찾기 폴더로 복사/이동…', action: () => this.sendToPicker(s) },
      s.length === 1 && s[0].isDir && !this.favs().some((b) => b.path === s[0].path) && { label: '⭐ 이 폴더를 즐겨찾기에 추가', action: () => this.addFavs([s[0].path]) },
    ];
  }

  /** 고른 파일을 즐겨찾기 / 빠른 위치 중 한 곳으로 */
  async sendToPicker(items) {
    const move = el('input', { type: 'checkbox' });
    const dests = [...this.favs().map((b) => ({ icon: '⭐', label: this.favName(b), path: b.path })), ...(this.places || []).map((p) => ({ ...p }))];
    let chosen = null;
    const list = el('div.pc-pick', dests.map((d) => el('div.pc-item', { title: d.path, onclick: (e) => { chosen = d.path; [...list.children].forEach((c) => c.classList.toggle('cur', c === e.currentTarget)); } },
      el('span.pc-icon', d.icon || '📁'), el('span.pc-label', d.label), el('span.muted.small.pc-path', d.path))));
    const r = await modal({
      title: `${items.length === 1 ? `"${items[0].name}"` : items.length + '개'} 보낼 곳`,
      width: 560,
      body: el('div', list, el('label.check', move, ' 복사하지 않고 옮기기 (원래 자리에서는 없어짐)'),
        el('div.hint', '목록에 없는 폴더는 "다른 폴더 고르기…" 로 고르세요.')),
      buttons: [
        { label: '취소', value: null },
        { label: '다른 폴더 고르기…', value: async () => api.call('dialog:openDir') },
        { label: '보내기', primary: true, value: () => chosen, validate: () => { if (!chosen) toast('보낼 곳을 고르세요.', 'info', 1500); return !!chosen; } },
      ],
    });
    const dest = await r;
    if (dest) this.run(items, dest, move.checked);
  }

  swap() {
    const ac = this.a.cwd, bc = this.b.cwd;
    if (bc) this.a.go(bc);
    if (ac) this.b.go(ac);
  }

  /* ---------- 탭 ---------- */
  async onShow() {
    if (!this.started) {
      this.started = true;
      const places = await api.call('local:places').catch(() => []);
      const find = (label) => (places.find((p) => p.label === label) || {}).path;
      const start = async (pane, def) => {
        let d = localStorage.getItem('pcLast_' + pane.pid) || def;
        if (!d || (d !== '::drives' && !(await api.call('local:exists', d)))) d = await api.call('local:home');
        await pane.go(d);
      };
      await Promise.all([start(this.a, find('바탕 화면')), start(this.b, find('다운로드'))]);
      this.setReady();
      this.renderSide();
    }
    this.focusMain();
    this.dock.onHostShow();
  }

  focusMain() { setTimeout(() => this.activePane.listEl.focus({ preventScroll: true }), 0); }
  /** Ctrl+Shift+R: 터미널을 다시 연다 (파일은 끊길 일이 없음) */
  reconnect() { return this.dock.reconnect(); }

  applySettings() { if (this.dock.panel) this.dock.panel.applySettings(); }

  async onClose(noConfirm) {
    const t = this.dock.panel;
    if (t && !noConfirm && !(await t.okToKill('탭 닫기', '닫기'))) return false;
    await this.dock.dispose();
    return true;
  }
}

const localSoon = new Map(); // 탭 → 잇달아 끝나는 동안 미뤄 둔 새로고침
api.on('xfer:finished', ({ sessId, more }) => {
  if (!String(sessId).startsWith('local:')) return;
  const uid = sessId.slice(6);
  const done = () => {
    localSoon.delete(uid);
    const t = App.tabs.find((x) => x.kind === 'local' && x.uid === uid);
    if (t) t.renderSide();
    const tab = t || FilesTabs.get(uid); // 서버 화면의 내 PC 쪽에서 한 것
    if (tab) { LocalOps.refresh(tab); if (!more) LocalOps.tell(tab); }
  };
  // 여러 개를 잇달아 하는 동안에는 1초에 한 번만 다시 읽는다. 마지막 것은 바로
  if (more) { if (!localSoon.has(uid)) localSoon.set(uid, setTimeout(done, 1000)); return; }
  clearTimeout(localSoon.get(uid));
  done();
});

/* ---------- 🌐 네트워크 공유 폴더 (\\서버\공유) ---------- */
const NetShare = {
  isUnc: (p) => PC.win && /^\\\\[^\\]/.test(String(p || '')),
  /** \\서버\공유\a\b → \\서버\공유 */
  root(p) { const m = /^(\\\\[^\\]+\\[^\\]+)/.exec(p || ''); return m ? m[1] : null; },
  server(p) { const m = /^\\\\([^\\]+)/.exec(p || ''); return m ? m[1] : ''; },

  /** 입력 정리: //srv/share, smb://srv/share, srv\share → \\srv\share */
  norm(v) {
    v = String(v || '').trim().replace(/^smb:/i, '').replace(/\//g, '\\');
    if (!v) return '';
    if (!v.startsWith('\\\\')) v = '\\\\' + v.replace(/^\\+/, '');
    return v.replace(/\\+$/, '');
  },

  recent() { try { return JSON.parse(localStorage.getItem('pcRecentShares') || '[]'); } catch (_) { return []; } },
  remember(p) {
    const r = this.root(p);
    if (!r) return;
    const list = this.recent().filter((x) => x.toLowerCase() !== r.toLowerCase());
    list.unshift(r);
    localStorage.setItem('pcRecentShares', JSON.stringify(list.slice(0, 8)));
  },
  forget(r) { localStorage.setItem('pcRecentShares', JSON.stringify(this.recent().filter((x) => x !== r))); },

  /** 로그인 때문에 못 연 것 같은 오류인지 */
  looksLogin(msg) { return /비밀번호|사용자 이름|접근이 거부|권한|EPERM|EACCES|UNKNOWN|logon|denied|not permitted/i.test(msg || ''); },

  /**
   * 공유 폴더 열기 창. pane: 열 패널, opts: { path, error, fav(즐겨찾기 체크 기본값) }
   * 로그인은 Windows 가 하고(net use), 이 앱은 비밀번호를 저장하지 않는다.
   */
  async open(pane, opts = {}) {
    const addr = el('input.input.mono', { value: opts.path || '', placeholder: '\\\\192.168.0.10\\공유폴더', spellcheck: false });
    const user = el('input.input', { placeholder: '사용자 (예: 홍길동 또는 회사도메인\\홍길동)', autocomplete: 'off' });
    const pass = el('input.input', { type: 'password', placeholder: '비밀번호', autocomplete: 'new-password' });
    const remember = el('input', { type: 'checkbox' });
    const fav = el('input', { type: 'checkbox', checked: opts.fav !== false && !!pane.tab.addFavs });
    const needLogin = !!opts.error && this.looksLogin(opts.error);
    const loginBox = el('div.ns-login' + (needLogin ? '' : '.hidden'),
      el('div.field-label', '로그인 (필요할 때만)'), user, pass,
      el('label.check', remember, ' 이 PC 에 기억하기 — Windows 자격 증명 관리자에 저장되어 탐색기에서도 다시 묻지 않습니다'));
    const toggle = el('button.btn.small', { type: 'button', onclick: () => { loginBox.classList.toggle('hidden'); if (!loginBox.classList.contains('hidden')) user.focus(); } }, '🔑 다른 계정으로 로그인…');
    const r = await modal({
      title: '🌐 공유 폴더 열기',
      width: 560,
      body: el('div.ns-form',
        opts.error ? el('div.ns-err', opts.error.split('\n')[0]) : null,
        el('div.field-label', '공유 폴더 주소'), addr,
        el('div.hint', '탐색기 주소창에 넣던 주소 그대로 넣으세요. \\\\서버 까지만 넣으면 그 서버의 공유 폴더 목록이 나옵니다. 드라이브로 연결해 둔 것(Z: 등)은 왼쪽 "📍 빠른 위치"에 이미 있습니다.'),
        needLogin ? null : toggle,
        loginBox,
        pane.tab.addFavs ? el('label.check', fav, ' ⭐ 즐겨찾기에 추가 (다음부터 왼쪽에서 바로 열기·끌어 놓기)') : null),
      buttons: [{ label: '취소', value: null }, {
        label: '열기', primary: true,
        value: () => ({ path: this.norm(addr.value), user: user.value.trim(), password: pass.value, remember: remember.checked, fav: fav.checked }),
        validate: () => { if (!this.norm(addr.value) || !/^\\\\[^\\]+/.test(this.norm(addr.value))) { toast('\\\\서버\\공유 형식으로 넣어 주세요.', 'error'); return false; } return true; },
      }],
      onOpen: () => setTimeout(() => (needLogin ? user : addr).focus(), 20),
    });
    if (!r) return;
    pass.value = '';
    if (r.user) {
      pane.setBusy(`${r.path} 로그인 중…`);
      try { await api.call('local:connectShare', { path: r.path, user: r.user, password: r.password, remember: r.remember }); }
      catch (e) { pane.setBusy(null); return this.open(pane, { ...opts, path: r.path, error: e.message, fav: r.fav }); }
      pane.setBusy(null);
    }
    const ok = await pane.go(r.path, { netRetry: true });
    if (ok === false) return;
    if (r.fav && pane.tab.addFavs) pane.tab.addFavs([r.path]);
  },

  /** Pane.go 가 공유 폴더를 못 열었을 때 */
  onGoError(pane, p, e) {
    if (!this.isUnc(p)) return false;
    if (!this.looksLogin(e.message)) return false;
    this.open(pane, { path: this.root(p) || p, error: e.message });
    return true;
  },
};
