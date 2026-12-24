'use strict';
/**
 * 서버 안에서 옮기기·복사
 *  - ServerClip: Ctrl+X / Ctrl+C 로 담아 두고 다른 폴더에서 붙여넣기. 담은 것은 그 탭(tab.clip)에만 있고,
 *    담겨 있는 동안 목록 위에 다음에 할 일이 보인다. 붙여넣기 전까지 서버에서는 아무것도 바뀌지 않는다.
 *  - SendTo: 지금 폴더를 떠나지 않고 보낼 폴더를 고르는 창. 옮길지 복사할지는 마지막 버튼으로 정한다.
 * 실제로 옮기고 복사하는 일은 Pane.place 가 한다.
 */
const ServerClip = {
  /** move: 잘라내기. 아니면 복사 */
  take(pane, move) {
    const s = pane.selected();
    if (!s.length) return toast('먼저 파일을 고르세요.', 'info', 1500);
    pane.tab.clip = { items: s.map(dropItem), move, from: pane.cwd };
    this.draw(pane);
  },

  clear(tab) { tab.clip = null; this.draw(tab.remote); },

  /** dir: 넣을 폴더 (없으면 지금 폴더) */
  async paste(pane, dir) {
    const tab = pane.tab, c = tab.clip, dest = dir || pane.cwd;
    if (!c) {
      const other = [...FilesTabs.values()].some((t) => t.clip);
      return toast(other ? '다른 탭에서 담아 둔 파일은 그 탭 안에서만 붙여넣을 수 있습니다. 다른 서버로 보내려면 우클릭 → 더보기 → "다른 서버로 보내기"를 쓰세요.'
        : `붙여넣을 것이 없습니다. 파일을 고르고 ${Keys.label('local.cut')}(잘라내기) 또는 ${Keys.label('local.copy')}(복사)를 먼저 누르세요.`, 'info', 4000);
    }
    const r = await pane.place(c.items, dest, { copy: !c.move });
    if (!c.move || !r || tab.clip !== c) return;
    // 잘라낸 것은 한 번만. 도중에 취소하거나 실패한 것이 있으면 못 옮긴 것만 남긴다
    const rest = c.items.filter((x) => !r.moved.includes(x.path));
    if ((r.cancelled || r.failed) && rest.length) { c.items = rest; this.draw(pane); } else this.clear(tab);
  },

  /** 담아 둔 것을 목록 위 한 줄과 흐린 줄로 보인다 */
  draw(pane) {
    if (!pane.clipBar) return;
    const c = pane.tab.clip, bar = pane.clipBar;
    bar.classList.toggle('hidden', !c);
    pane.paintCut();
    if (!c) return bar.replaceChildren();
    const n = c.items.length, here = c.move && pane.cwd === c.from;
    const what = n === 1 ? c.items[0].name : `${n}개`;
    bar.replaceChildren(
      el('span.clip-what', { title: `${c.from}\n${c.items.slice(0, 15).map((x) => x.name).join('\n')}${n > 15 ? '\n…' : ''}` }, `${c.move ? '✂' : '📋'} ${what} ${c.move ? '잘라 둠' : '복사해 둠'}`),
      here ? el('span.muted.clip-note', '— 옮길 폴더로 가세요') : '',
      el('span.spacer'),
      el('button.btn.small.accent', { type: 'button', disabled: here, title: here ? '지금은 원래 있던 폴더입니다' : `${pane.cwd} 에 붙여넣기 (${Keys.label('local.paste')})`, onclick: () => this.paste(pane) }, c.move ? '여기로 옮기기' : '여기에 복사'),
      el('button.btn.small', { type: 'button', title: '담아 둔 것을 비웁니다. 파일은 그대로입니다', onclick: () => { this.clear(pane.tab); pane.listEl.focus(); } }, '취소'));
  },
};

/** 끌기·담기·보내기에 넘기는 파일 정보 */
const dropItem = (x) => ({ path: x.path, name: x.name, isDir: x.isDir, isLink: x.isLink, size: x.size, mtime: x.mtime, mode: x.mode });

const SendTo = {
  MAX: 8,
  key: (tab) => 'sendTo_' + tab.profile.id,
  /** 이 서버에서 전에 보낸 폴더 (최근 것부터) */
  recent(tab) { try { return JSON.parse(localStorage.getItem(this.key(tab)) || '[]'); } catch (_) { return []; } },
  remember(tab, dir) {
    if (tab.profile.temp) return;
    localStorage.setItem(this.key(tab), JSON.stringify([dir, ...this.recent(tab).filter((x) => x !== dir)].slice(0, this.MAX)));
  },

  async open(pane, entries) {
    const tab = pane.tab;
    if (!tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    const items = entries.map(dropItem);
    if (!items.length) return;
    const from = pane.cwd, mine = new Set(items.map((x) => x.path));
    const slash = (d) => (d.endsWith('/') ? d : d + '/');
    const input = el('input.path-input', { spellcheck: false, value: slash(from), 'aria-label': '보낼 폴더' });
    const complete = new PathComplete(pane, input);
    const list = el('div.qo-list.sendto-list');
    const goal = el('div.sendto-goal');
    let dir = null, dirs = [], seq = 0, timer = null;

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
      const my = ++seq, sp = complete.split(input.value), want = sp ? sp.listDir : from, part = (sp ? sp.part : input.value).toLowerCase();
      const to = await complete.resolve(input.value);
      if (my !== seq) return;
      goal.replaceChildren('보낼 곳  ', el('b', to ? to.dir : '—'));
      if (want !== dir) {
        list.replaceChildren(el('div.muted.sendto-note', '불러오는 중…'));
        try { const r = await ls(want); if (my !== seq) return; dirs = r.filter((x) => x.isDir); dir = want; } catch (e) {
          if (my !== seq) return;
          dir = null;
          return list.replaceChildren(want !== '/' ? row('↰', '상위 폴더', posixDir(want)) : '', el('div.muted.sendto-note', `이 폴더를 열 수 없습니다: ${e.message}`));
        }
      }
      const coll = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
      const hit = dirs.filter((x) => !mine.has(x.path) && (pane.showHidden || part.startsWith('.') || !x.name.startsWith('.')) && x.name.toLowerCase().startsWith(part)).sort((a, b) => coll.compare(a.name, b.name));
      list.replaceChildren(dir !== '/' ? row('↰', '상위 폴더', posixDir(dir)) : '', ...hit.slice(0, 500).map((x) => row(x.isLink ? '📂' : '📁', x.name, x.path)),
        hit.length ? (hit.length > 500 ? el('div.muted.sendto-note', `… ${hit.length - 500}개 더 (이름을 치면 걸러집니다)`) : '') : el('div.muted.sendto-note', part ? '이렇게 시작하는 폴더가 없습니다.' : '하위 폴더가 없습니다.'));
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(show, 150); });

    // 즐겨찾기와 최근 폴더 (겹치면 한 번만)
    const seen = new Set([from]);
    const fresh = (p) => !seen.has(p) && seen.add(p);
    const chip = (label, path) => el('button.btn.small', { type: 'button', title: path, onclick: () => enter(path) }, label);
    const favs = pane.bookmarks().filter((b) => fresh(b.path)).slice(0, 12).map((b) => chip('★ ' + (b.label || b.path), b.path));
    const recent = [...this.recent(tab), ...[...pane.history].reverse()].filter(fresh).slice(0, this.MAX).map((p) => chip('↺ ' + p, p));

    let result = null;
    /** 보낼 수 있는 폴더인지 확인하고, 안 되면 이유를 입력칸 아래에 */
    const check = async (copy) => {
      const bad = (m) => fieldError(input, m);
      const r = await complete.resolve(input.value);
      if (!r) return bad('보낼 폴더를 고르거나 경로를 입력하세요.');
      const d = r.dir;
      if (r.select) return bad('폴더가 아니라 파일입니다. 폴더를 고르세요.');
      if (!copy && d === from) return bad('지금 있는 폴더입니다. 옮길 폴더를 고르세요.');
      const self = items.find((x) => x.isDir && (d + '/').startsWith(x.path + '/'));
      if (self) return bad(`"${self.name}" 폴더를 자기 자신 안으로 보낼 수 없습니다.`);
      if (d !== '/') {
        // 없는 폴더에도 빈 목록을 주는 FTP 서버가 있어 상위 폴더에서 먼저 찾는다
        let e = null, known = false;
        try { e = (await pane.fetchList(posixDir(d))).find((x) => x.path === d); known = true; } catch (_) { /* 상위 폴더는 못 읽을 수도 있다 */ }
        if (e && !e.isDir) return bad('폴더가 아니라 파일입니다. 폴더를 고르세요.');
        if (!e) {
          if (known && !tab.isSSH) return bad(`없는 폴더입니다: ${d}`);
          try { await pane.fetchList(d); } catch (err) { return bad(known ? `없는 폴더입니다: ${d}` : `폴더를 열 수 없습니다: ${err.message}`); }
        }
      }
      result = { dir: d, copy };
      return true;
    };
    const newDir = async () => {
      const base = dir || from;
      const name = (await promptText('새 폴더', `${base} 안에 만들 폴더 이름`, '새 폴더', { ok: '만들기' }) || '').trim();
      if (!name) return;
      if (name.includes('/')) return toast('이름에 / 를 쓸 수 없습니다.', 'error');
      const p = pane.join(base, name);
      try { await api.call('fs:mkdir', tab.fsId, p); } catch (e) { return toast('폴더 생성 실패: ' + e.message, 'error', 6000); }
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
    if (ok && result) await pane.place(items, result.dir, { copy: result.copy });
  },
};

/** 서버 경로의 상위 폴더 */
function posixDir(p) { return p.slice(0, p.lastIndexOf('/')) || '/'; }
