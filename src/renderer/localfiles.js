'use strict';
/* 💻 내 PC 파일: 서버와 상관없이 이 PC 안에서 파일·폴더를 복사/이동하는 탭
 *   - 왼쪽/오른쪽 두 패널 사이로 끌어다 놓기 = 복사, Shift 누른 채 놓기 = 이동
 *   - 즐겨찾기 폴더 위로 바로 끌어다 놓기 (그 폴더를 열지 않아도 됨)
 *   - Ctrl+C / Ctrl+X / Ctrl+V, F6(반대쪽으로 복사) / Shift+F6(이동), Ctrl+Z 되돌리기
 * 즐겨찾기는 원격 서버 즐겨찾기와 따로 이 PC 에만 저장된다 (pcFavorites).
 */
const LocalClip = { items: null, move: false, from: null }; // 앱 안 클립보드 (내 PC 탭끼리 공유)

class LocalFilesTab {
  constructor() {
    this.kind = 'local';
    this.title = '💻 내 PC 파일';
    this.color = '#2bb3a3';
    this.state = 'local'; // 탭 점: 연결 표시(초록) 대신 내 PC 색
    this.uid = 'lt' + (++tabUidSeq);
    this.favKey = 'pcFavorites';
    // 처음: 예전 로컬 즐겨찾기를 가져와서 시작
    if (localStorage.getItem(this.favKey) == null) localStorage.setItem(this.favKey, localStorage.getItem('localBookmarks') || '[]');
    this.lastOp = null; // { ids, text } 되돌리기용
    this.running = new Map(); // 작업 id → 상태
    this.build();
  }

  /* ---------- 화면 ---------- */
  build() {
    this.a = new Pane(this, 'local', { id: 'pcA', title: '왼쪽', cls: 'local' });
    this.b = new Pane(this, 'local', { id: 'pcB', title: '오른쪽', cls: 'local2' });
    this._active = this.a;

    this.copyBtn = el('button.btn.small.accent', { onclick: () => this.sendSelected(false) });
    this.moveBtn = el('button.btn.small', { onclick: () => this.sendSelected(true) });
    this.undoBtn = el('button.btn.small', { onclick: () => this.undo() }, '↶ 되돌리기');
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

    this.side = el('div.pc-side');
    const sideSplit = el('div.splitter-v.inner');
    this.side.style.width = (parseInt(localStorage.getItem('pcSideW'), 10) || 210) + 'px';
    makeSplitter(sideSplit, {
      cursor: 'col-resize',
      onMove: (_dx, _dy, ev) => {
        const w = Math.max(140, Math.min(420, ev.clientX - this.side.getBoundingClientRect().left));
        this.side.style.width = w + 'px';
        localStorage.setItem('pcSideW', String(Math.round(w)));
      },
    });

    this.tip = this.buildTip();
    this.hint = el('div.pc-drag-hint.hidden');
    this.el = el('div.tabview.files-view.pc-view',
      el('div.toolbar',
        el('span.pc-badge', { title: '이 탭은 서버에 연결하지 않습니다. 이 PC 안의 폴더끼리만 복사/이동합니다.' }, '💻 내 PC 전용'),
        this.copyBtn, this.moveBtn,
        el('button.btn.small', { title: '복사(Ctrl+C) / 잘라내기(Ctrl+X) 한 것을 지금 패널의 폴더에 붙여넣기 (Ctrl+V)', onclick: () => this.paste(this.activePane) }, '📥 붙여넣기'),
        this.undoBtn,
        el('span.tb-sep'),
        el('button.btn.small', { title: '왼쪽과 오른쪽 폴더 맞바꾸기', onclick: () => this.swap() }, '⇄ 맞바꾸기'),
        el('button.btn.small', { title: '반대쪽 패널도 지금 폴더로 열기', onclick: () => this.otherPane(this.activePane).go(this.activePane.cwd) }, '⇉ 같은 폴더'),
        el('span.spacer'),
        el('button.btn.small', { title: '하위 폴더 전체에서 이름으로 찾기 (Ctrl+P)', onclick: () => QuickOpen.open(this.activePane) }, '🔍 빠른 찾기'),
        el('button.btn.small', { title: '파일 내용에서 찾기 (Ctrl+Shift+F)', onclick: () => ContentSearch.open(this.activePane) }, '🔎 내용 검색'),
        el('button.btn.small', { title: '사용법 다시 보기', onclick: () => { this.tip.classList.remove('hidden'); localStorage.removeItem('pcTipDone'); } }, '❔ 사용법')),
      this.tip,
      el('div.pc-body', this.side, sideSplit, this.body),
      this.hint);
    this.el.addEventListener('dragleave', (e) => { if (!this.el.contains(e.relatedTarget)) this.hideHint(); });
    this.el.addEventListener('drop', () => this.hideHint(), true);
    this.el.addEventListener('dragend', () => this.hideHint(), true);
    document.addEventListener('keyup', (e) => { if (e.key === 'Shift' && this._hintTarget) this.drawHint(e.shiftKey); });
    this.renderSide();
    this.drawButtons();
  }

  buildTip() {
    const tip = el('div.pc-tip' + (localStorage.getItem('pcTipDone') ? '.hidden' : ''),
      el('div.pc-tip-title', '💡 처음이세요? 이렇게 씁니다'),
      el('ol',
        el('li', el('b', '왼쪽'), '과 ', el('b', '오른쪽'), '에 각각 폴더를 엽니다. 위쪽 경로 칸의 폴더 이름을 누르거나, 왼쪽 ', el('b', '⭐ 즐겨찾기 / 📍 빠른 위치'), '를 누르세요.'),
        el('li', '파일을 반대쪽으로 ', el('b', '끌어다 놓으면 복사'), ', ', el('kbd', 'Shift'), ' 를 누른 채 놓으면 ', el('b', '이동'), '입니다. 위 버튼이나 ', el('kbd', 'F6'), ' (이동은 ', el('kbd', 'Shift+F6'), ') 도 됩니다.'),
        el('li', '자주 쓰는 폴더는 왼쪽 ', el('b', '⭐ 즐겨찾기'), '로 끌어다 놓아 두세요. 그다음부터는 폴더를 열 필요 없이 ', el('b', '즐겨찾기 이름 위로 파일을 바로 끌어다 놓으면'), ' 그 폴더로 들어갑니다.'),
        el('li', el('kbd', 'Ctrl+C'), ' / ', el('kbd', 'Ctrl+X'), ' → 넣을 폴더에서 ', el('kbd', 'Ctrl+V'), ' 도 탐색기처럼 됩니다. 실수했으면 ', el('b', '↶ 되돌리기'), ' (', el('kbd', 'Ctrl+Z'), ').')),
      el('button.btn.small.primary', { onclick: () => { tip.classList.add('hidden'); localStorage.setItem('pcTipDone', '1'); } }, '알겠어요'));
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
    const where = toRight ? '오른쪽' : '왼쪽';
    this.copyBtn.textContent = `${arrowL}${where}으로 복사${arrowR}`;
    this.copyBtn.title = `${toRight ? '왼쪽' : '오른쪽'} 패널에서 고른 파일을 ${where} 패널의 폴더로 복사 (${Keys.label('files.transfer')})`;
    this.moveBtn.textContent = `${arrowL}${where}으로 이동${arrowR}`;
    this.moveBtn.title = `고른 파일을 ${where} 패널의 폴더로 옮기기 (${Keys.label('local.move')}). 원래 자리에서는 없어집니다.`;
    this.a.el.classList.toggle('pc-active', this._active === this.a);
    this.b.el.classList.toggle('pc-active', this._active === this.b);
    const op = this.lastOp;
    this.undoBtn.disabled = !op;
    this.undoBtn.title = op ? `되돌리기: ${op.text} (${Keys.label('local.undo')})` : '되돌릴 작업이 없습니다';
  }

  onLocalCwd(pane, p) {
    localStorage.setItem('pcLast_' + pane.pid, p);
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
    for (const p of paths) if (p && p !== '::drives' && !list.some((b) => b.path.toLowerCase() === p.toLowerCase())) { list.push({ path: p }); n++; }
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
    side.append(el('div.pc-sec', el('span', '📍 빠른 위치')));
    const pl = el('div.pc-list');
    for (const p of this.places) pl.append(this.placeItem(p));
    const uses = this.uses || [];
    for (const d of this.drives) {
      const u = uses.find((x) => x.drive && d.toUpperCase().startsWith(x.drive.toUpperCase()));
      pl.append(this.placeItem({ icon: u ? '🌐' : '💽', label: d.replace(/\\$/, '') + (u ? `  ${u.remote}` : ''), path: d }));
    }
    side.append(pl);

    // 🌐 네트워크 공유 폴더
    side.append(el('div.pc-sec',
      el('span', '🌐 네트워크 공유'),
      el('span.spacer'),
      el('button.icon-btn.tiny', { title: '공유 폴더 열기 (\\서버\공유)', onclick: () => NetShare.open(this.activePane) }, '＋')));
    const nl = el('div.pc-list');
    const seen = new Set();
    for (const u of uses.filter((x) => !x.drive)) {
      seen.add(u.remote.toLowerCase());
      nl.append(this.placeItem({ icon: '🌐', label: u.remote.replace(/^\\\\/, ''), path: u.remote }));
    }
    for (const r of NetShare.recent()) {
      if (seen.has(r.toLowerCase()) || uses.some((u) => u.drive && u.remote.toLowerCase() === r.toLowerCase())) continue;
      nl.append(this.placeItem({ icon: '🌐', label: r.replace(/^\\\\/, ''), path: r, recent: true }));
    }
    side.append(nl);
    side.append(el('button.btn.small.pc-net-btn', { title: '탐색기 주소창에 넣던 \\서버\공유 주소로 열기. 로그인이 필요하면 물어봅니다.', onclick: () => NetShare.open(this.activePane) }, '🌐 공유 폴더 열기…'));
    if (!this.uses && !this._netLoading) { this._netLoading = true; this.loadNet(); }
  }

  /** 사이드바 한 줄: 누르면 지금 패널에서 열기, 파일을 끌어 놓으면 그 폴더로 복사/이동 */
  placeItem(p, { fav, index } = {}) {
    const row = el('div.pc-item', {
      title: `${p.path}\n클릭: 지금 패널에서 열기 · Ctrl+클릭: 반대쪽 패널에서 열기\n파일을 끌어 놓으면 이 폴더로 복사 (Shift: 이동)`,
      draggable: !!fav,
      onclick: (e) => (e.ctrlKey ? this.otherPane(this.activePane) : this.activePane).go(p.path),
      onauxclick: (e) => { if (e.button === 1) this.otherPane(this.activePane).go(p.path); },
      oncontextmenu: (e) => { e.preventDefault(); this.placeMenu(e, p, fav, index); },
    }, el('span.pc-icon', p.icon || '📁'), el('span.pc-label', p.label),
    fav ? el('button.icon-btn.tiny.pc-x', { title: '즐겨찾기에서 빼기 (폴더는 그대로)', onclick: (e) => { e.stopPropagation(); this.setFavs(this.favs().filter((x) => x.path !== fav.path)); } }, '✕') : null);
    row.classList.toggle('cur', [this.a.cwd, this.b.cwd].some((c) => c && c.toLowerCase() === p.path.toLowerCase()));
    // 즐겨찾기 순서 바꾸기 (끌어서)
    if (fav) {
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('application/x-rm-fav', String(index));
        e.dataTransfer.effectAllowed = 'move';
      });
    }
    row.addEventListener('dragover', (e) => {
      const t = e.dataTransfer.types;
      if (fav && t.includes('application/x-rm-fav')) { e.preventDefault(); row.classList.add('reorder'); return; }
      if (!t.includes(DND_TYPE) && !t.includes('Files')) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = e.shiftKey ? 'move' : 'copy';
      row.classList.add('drop-hover');
      this.dragHint(e, p.label);
    });
    row.addEventListener('dragleave', (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove('drop-hover', 'reorder'); });
    row.addEventListener('drop', (e) => {
      row.classList.remove('drop-hover', 'reorder');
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
      this.dropFromEvent(e, p.path);
    });
    return row;
  }

  placeMenu(e, p, fav, index) {
    const list = this.favs();
    showMenu(e.clientX, e.clientY, [
      { label: '왼쪽에서 열기', action: () => this.a.go(p.path) },
      { label: '오른쪽에서 열기', action: () => this.b.go(p.path) },
      { label: '탐색기에서 보기', action: () => api.call('local:reveal', p.path) },
      '-',
      this.activePane.selected().length && { label: `고른 ${this.activePane.selected().length}개를 여기로 복사`, action: () => this.run(this.activePane.selected(), p.path, false) },
      this.activePane.selected().length && { label: `고른 ${this.activePane.selected().length}개를 여기로 이동`, action: () => this.run(this.activePane.selected(), p.path, true) },
      LocalClip.items && { label: `여기에 붙여넣기 (${LocalClip.items.length}개 ${LocalClip.move ? '이동' : '복사'})`, action: () => this.pasteTo(p.path) },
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
      fav && { label: '즐겨찾기에서 빼기 (폴더는 그대로)', danger: true, action: () => this.setFavs(list.filter((x) => x.path !== fav.path)) },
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
      e.dataTransfer.dropEffect = 'link';
      zone.classList.add('drop-hover');
      this.dragHint(e, null, '⭐ 즐겨찾기에 추가 (복사하지 않음)');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('drop-hover'));
    zone.addEventListener('drop', async (e) => {
      zone.classList.remove('drop-hover');
      e.preventDefault(); e.stopPropagation();
      const items = await this.itemsFromEvent(e);
      if (!items) return;
      const dirs = items.filter((x) => x.isDir).map((x) => x.path);
      if (!dirs.length) return toast('폴더만 즐겨찾기에 넣을 수 있습니다. 파일은 그 파일이 있는 폴더를 넣어 주세요.', 'info', 3500);
      this.addFavs(dirs);
    });
  }

  /* ---------- 끌어 놓기 안내 ---------- */
  dragHint(e, destName, fixed) {
    this._hintTarget = { destName, fixed };
    this._hintPos = [e.clientX, e.clientY];
    this.drawHint(e.shiftKey);
  }

  drawHint(shift) {
    const t = this._hintTarget;
    if (!t) return;
    this.hint.textContent = t.fixed || `${shift ? '✂ 이동' : '📋 복사'} → ${t.destName || ''}${shift ? '' : '   (Shift: 이동)'}`;
    this.hint.classList.toggle('move', !t.fixed && shift);
    this.hint.classList.remove('hidden');
    const [x, y] = this._hintPos;
    this.hint.style.left = x + 16 + 'px';
    this.hint.style.top = y + 18 + 'px';
  }

  hideHint() { this._hintTarget = null; this.hint.classList.add('hidden'); }

  /* ---------- 끌어 놓기 / 복사 / 이동 ---------- */
  async itemsFromEvent(ev) {
    const raw = ev.dataTransfer.getData(DND_TYPE);
    if (raw) {
      const d = JSON.parse(raw);
      if (d.tabUid !== this.uid) { toast('서버 파일 탭에서는 여기로 바로 놓을 수 없습니다. 그 탭의 왼쪽(내 PC) 패널로 먼저 받으세요.', 'error', 5000); return null; }
      return d.items;
    }
    // Windows 탐색기에서 끌어온 것
    const paths = [...ev.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    if (!paths.length) return null;
    return api.call('local:statMany', paths);
  }

  /** Pane 의 setupDrop 에서 호출 */
  async dropFromEvent(ev, destDir) {
    const move = ev.shiftKey;
    this.hideHint();
    const items = await this.itemsFromEvent(ev);
    if (items) this.run(items, destDir, move, { quietSame: true });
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

  async run(items, destDir, move, { quietSame } = {}) {
    if (!destDir || destDir === '::drives') return toast('대상 폴더를 먼저 여세요. (드라이브 목록에는 넣을 수 없습니다)', 'error');
    const norm = (x) => x.replace(/[\\/]+$/, '').toLowerCase();
    const parent = (x) => x.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
    items = items.filter((x) => x.name && x.name !== '..' && norm(x.path) !== norm(destDir));
    // 같은 폴더에 다시 놓은 것은 무시 (끌다가 제자리에 놓은 경우)
    const same = items.filter((x) => norm(parent(x.path)) === norm(destDir));
    if (same.length && (quietSame || move)) items = items.filter((x) => !same.includes(x));
    if (!items.length) return;
    try {
      const ids = await api.call('xfer:local', {
        tabUid: this.uid, label: '내 PC', move,
        items: items.map((x) => ({ path: x.path, name: x.name, isDir: x.isDir, size: x.size, mtime: x.mtime })),
        destDir,
      });
      const what = items.length === 1 ? `"${items[0].name}"` : `${items.length}개`;
      const dname = destDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || destDir;
      this.lastOp = { ids, text: `${what} ${move ? '이동' : '복사'} → ${dname}` };
      for (const id of ids) this.running.set(id, true);
      this.drawButtons();
    } catch (e) { toast(`${move ? '이동' : '복사'} 시작 실패: ` + e.message, 'error'); }
  }

  onJobFinished() {
    this.a.refresh(); this.b.refresh();
  }

  /* ---------- 앱 안 클립보드 ---------- */
  clip(pane, move) {
    const s = pane.selected();
    if (!s.length) return toast('먼저 파일을 고르세요.', 'info', 1500);
    LocalClip.items = s.map((x) => ({ path: x.path, name: x.name, isDir: x.isDir, size: x.size, mtime: x.mtime }));
    LocalClip.move = move;
    toast(`${s.length}개를 ${move ? '잘라 두었습니다' : '복사해 두었습니다'}. 넣을 폴더를 열고 Ctrl+V`, 'info', 2200);
  }

  paste(pane) { return this.pasteTo(pane.cwd); }

  pasteTo(dir) {
    if (!LocalClip.items) return toast('붙여넣을 것이 없습니다. 파일을 고르고 Ctrl+C(복사) 또는 Ctrl+X(잘라내기)를 먼저 누르세요.', 'info', 3000);
    const { items, move } = LocalClip;
    if (move) LocalClip.items = null; // 잘라낸 것은 한 번만
    this.run(items, dir, move);
  }

  /* ---------- 되돌리기 ---------- */
  async undo() {
    const op = this.lastOp;
    if (!op) return toast('되돌릴 작업이 없습니다.', 'info', 1500);
    if (!(await confirmBox('되돌리기', `${op.text}\n\n이 작업을 되돌릴까요?\n복사한 파일은 휴지통으로 가고, 옮긴 파일은 원래 자리로 돌아갑니다.`, { ok: '되돌리기' }))) return;
    try {
      const r = await api.call('xfer:undo', op.ids);
      this.lastOp = null;
      this.drawButtons();
      const parts = [];
      if (r.restored) parts.push(`${r.restored}개 제자리로`);
      if (r.trashed) parts.push(`${r.trashed}개 휴지통으로`);
      toast(`되돌렸습니다${parts.length ? ': ' + parts.join(', ') : ''}.` + (r.overwritten ? `\n덮어쓴 파일 ${r.overwritten}개의 예전 내용은 되살릴 수 없습니다.` : '') + (r.failed.length ? `\n되돌리지 못한 것 ${r.failed.length}개: ${r.failed[0]}` : ''), r.failed.length ? 'error' : 'ok', r.failed.length || r.overwritten ? 7000 : 2500);
    } catch (e) { toast('되돌리기 실패: ' + e.message, 'error', 5000); }
    this.a.refresh(); this.b.refresh();
  }

  /* ---------- 패널 키 / 메뉴 ---------- */
  onPaneKey(e, pane) {
    const M = (id) => Keys.match(e, id);
    if (M('local.move')) { this.activePane = pane; this.sendSelected(true); return true; }
    if (M('local.copy')) { this.clip(pane, false); return true; }
    if (M('local.cut')) { this.clip(pane, true); return true; }
    if (M('local.paste')) { this.paste(pane); return true; }
    if (M('local.undo')) { this.undo(); return true; }
    if (M('files.transfer')) { this.activePane = pane; this.sendSelected(false); return true; }
    return false;
  }

  paneMenu(pane, s) {
    const other = this.otherPane(pane);
    const where = other === this.b ? '오른쪽' : '왼쪽';
    const favs = this.favs();
    return [
      s.length && { label: `${where} 패널로 복사`, key: Keys.label('files.transfer'), action: () => this.run(s, other.cwd, false) },
      s.length && { label: `${where} 패널로 이동`, key: Keys.label('local.move'), action: () => this.run(s, other.cwd, true) },
      s.length && { label: '⭐ 즐겨찾기 폴더로 복사/이동…', action: () => this.sendToPicker(s) },
      s.length && { label: '복사', key: Keys.label('local.copy'), action: () => this.clip(pane, false) },
      s.length && { label: '잘라내기', key: Keys.label('local.cut'), action: () => this.clip(pane, true) },
      LocalClip.items && { label: `붙여넣기 (${LocalClip.items.length}개)`, key: Keys.label('local.paste'), action: () => this.paste(pane) },
      s.length === 1 && s[0].isDir && !favs.some((b) => b.path === s[0].path) && { label: '⭐ 이 폴더를 즐겨찾기에 추가', action: () => this.addFavs([s[0].path]) },
      !s.length && pane.cwd !== '::drives' && { label: '⭐ 지금 폴더를 즐겨찾기에 추가', action: () => this.addFavs([pane.cwd]) },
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
      this.renderSide();
    }
    setTimeout(() => this.activePane.listEl.focus({ preventScroll: true }), 0);
  }

  applySettings() {}

  async onClose() { return true; }
}

api.on('xfer:finished', ({ sessId }) => {
  if (!String(sessId).startsWith('local:')) return;
  const uid = sessId.slice(6);
  const t = App.tabs.find((x) => x.kind === 'local' && x.uid === uid);
  if (t) { t.onJobFinished(); t.renderSide(); }
});

/* ---------- 🌐 네트워크 공유 폴더 (\\서버\공유) ---------- */
const NetShare = {
  isUnc: (p) => /^\\\\[^\\]/.test(String(p || '')),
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
