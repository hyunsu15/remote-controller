'use strict';
/**
 * 한 곳(서버 안, 또는 내 PC 안)에서 옮기기·복사
 *  - Clip: Ctrl+X / Ctrl+C 로 담아 두고 다른 폴더에서 붙여넣기. 담은 탭에서는 목록 위에 다음에 할 일이 보인다.
 *    서버 것은 그 탭(tab.clip) 안에서만, 내 PC 것(Clip.pc)은 어느 탭의 내 PC 쪽에서나 붙여넣는다.
 *    마지막에 담은 것만 남는다. 붙여넣기 전까지는 아무것도 바뀌지 않는다.
 *  - SendTo: 지금 폴더를 떠나지 않고 보낼 폴더를 고르는 창. 옮길지 복사할지는 마지막 버튼으로 정한다.
 * 실제로 옮기고 복사하는 일은 Pane.place 가 한다.
 */
const Clip = {
  pc: null,
  of(pane) { return pane.isRemote ? pane.tab.clip : this.pc; },

  /** move: 잘라내기. 아니면 복사 */
  take(pane, move) {
    const s = pane.selected();
    if (!s.length) return toast('먼저 파일을 고르세요.', 'info', 1500);
    if (pane.cwd === '::drives') return toast('드라이브는 옮기거나 복사할 수 없습니다. 안의 폴더를 고르세요.', 'info', 2500);
    const c = { items: s.map(dropItem), move, from: pane.cwd, uid: pane.tab.uid };
    pane.tab.clip = pane.isRemote ? c : null;
    this.pc = pane.isRemote ? null : c;
    this.redraw();
  },

  clear(pane) { if (pane.isRemote) pane.tab.clip = null; else this.pc = null; this.redraw(); },

  /** dir: 넣을 폴더 (없으면 지금 폴더) */
  async paste(pane, dir) {
    const c = this.of(pane), dest = dir || pane.cwd;
    if (!c) {
      const T = Keys.label('files.transfer');
      return toast(pane.isRemote
        ? (this.pc ? `내 PC 파일을 서버로 보내려면 내 PC 쪽에서 고르고 업로드(${T})를 쓰세요.`
          : [...FilesTabs.values()].some((t) => t.clip) ? '다른 탭에서 담아 둔 파일은 그 탭 안에서만 붙여넣을 수 있습니다. 다른 서버로 보내려면 우클릭 → 더보기 → "다른 서버로 보내기"를 쓰세요.' : this.none())
        : pane.tab.clip ? `서버 파일을 내 PC 로 받으려면 서버 쪽에서 고르고 다운로드(${T})를 쓰세요.` : this.none(), 'info', 4000);
    }
    const r = await pane.place(c.items, dest, { copy: !c.move });
    if (!c.move || !r || this.of(pane) !== c) return;
    // 잘라낸 것은 한 번만. 도중에 취소하거나 실패한 것이 있으면 못 옮긴 것만 남긴다
    const rest = c.items.filter((x) => !r.moved.includes(x.path));
    if ((r.cancelled || r.failed) && rest.length) { c.items = rest; this.redraw(); } else this.clear(pane);
  },
  none: () => `붙여넣을 것이 없습니다. 파일을 고르고 ${Keys.label('local.cut')}(잘라내기) 또는 ${Keys.label('local.copy')}(복사)를 먼저 누르세요.`,

  redraw() {
    for (const t of FilesTabs.values()) { this.draw(t.local); this.draw(t.remote); }
    for (const t of App.tabs) if (t.kind === 'local') { this.draw(t.a); this.draw(t.b); }
  },

  /** 담아 둔 것을 목록 위 한 줄과 흐린 줄로 보인다 (담은 탭에서만) */
  draw(pane) {
    const all = this.of(pane), c = all && all.uid === pane.tab.uid ? all : null, bar = pane.clipBar;
    bar.classList.toggle('hidden', !c);
    pane.paintCut(c);
    if (!c) return bar.replaceChildren();
    const n = c.items.length, here = c.move && pane.samePath(pane.cwd, c.from), nowhere = pane.cwd === '::drives';
    const what = n === 1 ? c.items[0].name : `${n}개`;
    const B = (label, title, fn, more) => el('button.btn.small', { type: 'button', title, onclick: fn, ...more }, label);
    const go = here ? B('폴더 고르기…', '지금 폴더에 그대로 있으면서 옮길 폴더를 고릅니다', () => SendTo.open(pane, c.items))
      : B(c.move ? '여기로 옮기기' : '여기에 복사', `${pane.displayPath()} 에 붙여넣기 (${Keys.label('local.paste')})`, () => this.paste(pane), { disabled: nowhere });
    go.classList.add('accent');
    bar.replaceChildren(
      el('span.clip-what', { title: `${c.from}\n${c.items.slice(0, 15).map((x) => x.name).join('\n')}${n > 15 ? '\n…' : ''}` }, `${c.move ? '✂' : '📋'} ${what} ${c.move ? '잘라 둠' : '복사해 둠'}`),
      here ? el('span.muted.clip-note', '— 옮길 폴더로 가세요') : '',
      el('span.spacer'), go,
      B('취소', '담아 둔 것을 비웁니다. 파일은 그대로입니다', () => { this.clear(pane); pane.listEl.focus(); }));
  },

  /** 우클릭 메뉴: 고른 파일(s)에 할 일, 고른 것이 없으면 지금 폴더에 붙여넣기 */
  menu(pane, s) {
    const c = this.of(pane), one = s.length === 1 ? s[0] : null, what = c && `(${c.items.length}개 ${c.move ? '옮기기' : '복사'})`;
    if (!s.length) return c && pane.cwd !== '::drives' ? [{ label: `붙여넣기 ${what}`, key: Keys.label('local.paste'), action: () => this.paste(pane) }] : [];
    if (pane.cwd === '::drives') return [];
    return [
      { label: '✂ 잘라내기', key: Keys.label('local.cut'), action: () => this.take(pane, true) },
      { label: '📋 복사', key: Keys.label('local.copy'), action: () => this.take(pane, false) },
      c && one && one.isDir && { label: `이 폴더 안에 붙여넣기 ${what}`, action: () => this.paste(pane, one.path) },
      { label: '➜ 다른 폴더로 보내기…', action: () => SendTo.open(pane, s) },
    ];
  },
};

/** 끌기·담기·보내기에 넘기는 파일 정보 */
const dropItem = (x) => ({ path: x.path, name: x.name, isDir: x.isDir, isLink: x.isLink, size: x.size, mtime: x.mtime, mode: x.mode });

const SendTo = {
  MAX: 8,
  key: (pane) => 'sendTo_' + (pane.isRemote ? pane.tab.profile.id : 'pc'),
  /** 이 서버(내 PC)에서 전에 보낸 폴더 (최근 것부터) */
  recent(pane) { try { return JSON.parse(localStorage.getItem(this.key(pane)) || '[]'); } catch (_) { return []; } },
  remember(pane, dir, items) {
    if (pane.isRemote && pane.tab.profile.temp) return;
    if (items.every((x) => pane.samePath(pane.parentOf(x.path), dir))) return; // 제자리에 사본을 만든 것
    localStorage.setItem(this.key(pane), JSON.stringify([dir, ...this.recent(pane).filter((x) => !pane.samePath(x, dir))].slice(0, this.MAX)));
  },

  async open(pane, entries) {
    const tab = pane.tab;
    if (pane.isRemote && !tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    const items = entries.map(dropItem);
    if (!items.length) return;
    const from = pane.cwd, mine = new Set(items.map((x) => x.path));
    const DRIVES = '내 PC'; // 드라이브 목록
    const slash = (d) => (d === '::drives' ? DRIVES : d.endsWith(pane.sep) ? d : d + pane.sep);
    const input = el('input.path-input', { spellcheck: false, value: slash(from), 'aria-label': '보낼 폴더' });
    const complete = new PathComplete(pane, input);
    const list = el('div.qo-list.sendto-list');
    const goal = el('div.sendto-goal');
    let dir = null, dirs = [], beside = [], seq = 0, timer = null;

    const ls = async (d) => {
      const c = complete.cache.get(d);
      if (c && Date.now() - c.t < 15000) return c.p;
      const r = await pane.fetchList(d);
      complete.cache.set(d, { t: Date.now(), p: Promise.resolve(r) });
      return r;
    };
    const enter = (d) => { input.value = slash(d); input.focus(); input.setSelectionRange(input.value.length, input.value.length); input.scrollLeft = input.scrollWidth; complete.hide(); show(); };
    const row = (icon, name, path, tip) => el('button.qo-item', { type: 'button', title: tip || path, onclick: () => enter(path) }, el('span', icon), el('span.qo-name', name));

    /** 친 경로의 폴더를 열어 하위 폴더를 보인다. 마지막 이름은 거르는 데 쓴다 */
    const show = async () => {
      const my = ++seq, top = input.value.trim() === DRIVES, sp = complete.split(input.value);
      const want = top ? '::drives' : sp && sp.listDir ? sp.listDir : from, part = (top ? '' : sp ? sp.part : input.value).toLowerCase();
      const to = await complete.resolve(input.value);
      if (my !== seq) return;
      goal.replaceChildren('보낼 곳  ', el('b', to && to.dir !== '::drives' ? to.dir : '—'));
      const parent = pane.parentOf(want);
      if (want !== dir) {
        list.replaceChildren(el('div.muted.sendto-note', '불러오는 중…'));
        try { const r = await ls(want); if (my !== seq) return; dirs = r.filter((x) => x.isDir); dir = want;
          // 처음에는 옆 폴더도 함께: a/b 에서 a/d 로 보내려고 위로 올라갔다 내려오지 않게
          beside = pane.samePath(want, from) && parent && parent !== '::drives' ? (await ls(parent).catch(() => [])).filter((x) => x.isDir && !pane.samePath(x.path, from)) : [];
          if (my !== seq) { dir = null; return; } } catch (e) {
          if (my !== seq) return;
          dir = null;
          return list.replaceChildren(parent ? row('↰', '상위 폴더', parent) : '', el('div.muted.sendto-note', `이 폴더를 열 수 없습니다: ${e.message}`));
        }
      }
      const coll = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
      const pick = (l) => l.filter((x) => !mine.has(x.path) && (pane.showHidden || part.startsWith('.') || !x.name.startsWith('.')) && x.name.toLowerCase().startsWith(part)).sort((a, b) => coll.compare(a.name, b.name));
      const hit = pick(dirs), next = part ? [] : pick(beside).slice(0, 200), rows = (l) => l.map((x) => row(dir === '::drives' ? '💽' : x.isLink ? '📂' : '📁', x.name, x.path));
      list.replaceChildren(parent ? row('↰', '상위 폴더', parent) : '', ...(next.length ? [el('div.sendto-sec', '옆 폴더'), ...rows(next), el('div.sendto-sec', '이 폴더 안')] : []), ...rows(hit.slice(0, 500)),
        hit.length ? (hit.length > 500 ? el('div.muted.sendto-note', `… ${hit.length - 500}개 더 (이름을 치면 걸러집니다)`) : '') : el('div.muted.sendto-note', part ? '이렇게 시작하는 폴더가 없습니다.' : '하위 폴더가 없습니다.'));
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(show, 150); });

    // 즐겨찾기와 최근 폴더 (겹치면 한 번만)
    const seen = new Set([from, '::drives']);
    const fresh = (p) => !seen.has(p) && seen.add(p);
    const chip = (label, path) => el('button.btn.small', { type: 'button', title: path, onclick: () => enter(path) }, label);
    const favs = pane.bookmarks().filter((b) => fresh(b.path)).slice(0, 12).map((b) => chip('★ ' + (b.label || b.path), b.path));
    const recent = [...this.recent(pane), ...[...pane.history].reverse()].filter(fresh).slice(0, this.MAX).map((p) => chip('↺ ' + p, p));

    let result = null;
    /** 보낼 수 있는 폴더인지 확인하고, 안 되면 이유를 입력칸 아래에 */
    const check = async (copy) => {
      const bad = (m) => fieldError(input, m);
      const r = await complete.resolve(input.value);
      if (!r) return bad('보낼 폴더를 고르거나 경로를 입력하세요.');
      const d = r.dir;
      if (d === '::drives') return bad('드라이브와 폴더를 고르세요.');
      if (r.select) return bad('폴더가 아니라 파일입니다. 폴더를 고르세요.');
      if (!copy && pane.samePath(d, from)) return bad('지금 있는 폴더입니다. 옮길 폴더를 고르세요.');
      const self = items.find((x) => x.isDir && pane.within(d, x.path));
      if (self) return bad(`"${self.name}" 폴더를 자기 자신 안으로 보낼 수 없습니다.`);
      const parent = pane.parentOf(d);
      if (parent) {
        // 없는 폴더에도 빈 목록을 주는 FTP 서버가 있어 상위 폴더에서 먼저 찾는다
        let e = null, known = false;
        try { e = (await pane.fetchList(parent)).find((x) => pane.samePath(x.path, d)); known = true; } catch (_) { /* 상위 폴더는 못 읽을 수도 있다 */ }
        if (e && !e.isDir) return bad('폴더가 아니라 파일입니다. 폴더를 고르세요.');
        if (!e) {
          if (known && pane.isRemote && !tab.isSSH) return bad(`없는 폴더입니다: ${d}`);
          try { await pane.fetchList(d); } catch (err) { return bad(known ? `없는 폴더입니다: ${d}` : `폴더를 열 수 없습니다: ${err.message}`); }
        }
      }
      result = { dir: d, copy };
      return true;
    };
    const newDir = async () => {
      const base = dir && dir !== '::drives' ? dir : from;
      const name = (await promptText('새 폴더', `${base} 안에 만들 폴더 이름`, '새 폴더', { ok: '만들기' }) || '').trim();
      if (!name) return;
      if (name.includes(pane.sep) || name.includes('/')) return toast(`이름에 ${pane.sep} 를 쓸 수 없습니다.`, 'error');
      const p = pane.join(base, name);
      try { await (pane.isRemote ? api.call('fs:mkdir', tab.fsId, p) : api.call('local:mkdir', p)); } catch (e) { return toast('폴더 생성 실패: ' + e.message, 'error', 6000); }
      complete.cache.delete(base);
      dir = null;
      if (base === pane.cwd) pane.refresh();
      enter(p);
    };

    show();
    const ok = await modal({
      title: `보낼 폴더 고르기 — ${items.length === 1 ? items[0].name : `${items.length}개`}`,
      width: 640,
      first: input,
      body: el('div.sendto',
        complete.box,
        favs.length || recent.length ? el('div.sendto-chips', favs, recent) : null,
        list,
        el('div.sendto-foot', goal, el('span.spacer'), el('button.btn.small', { type: 'button', onclick: newDir }, '＋ 새 폴더'))),
      buttons: [{ label: '취소', value: false },
        { label: '여기에 복사', value: true, validate: () => check(true) },
        { label: '여기로 옮기기', value: true, primary: true, validate: () => check(false) }],
    });
    clearTimeout(timer);
    seq++;
    if (!ok || !result) return;
    const c = Clip.of(pane), r = await pane.place(items, result.dir, { copy: result.copy });
    // 잘라 둔 것을 이 창으로 옮겼으면 담아 둔 것도 끝
    if (r && !result.copy && c && c.move && Clip.of(pane) === c && c.items.every((x) => mine.has(x.path))) Clip.clear(pane);
  },
};

/** 서버 경로의 상위 폴더 */
function posixDir(p) { return p.slice(0, p.lastIndexOf('/')) || '/'; }
