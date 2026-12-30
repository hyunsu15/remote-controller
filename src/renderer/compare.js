'use strict';
/* 비교: 내 PC 의 두 파일, 내 PC 파일과 서버 파일, 내 PC 의 왼쪽·오른쪽 폴더. 보기만 하고 아무것도 바꾸지 않는다 (main/localcompare.js) */

const Compare = {
  SHOW: 1000, // 한 번에 그리는 줄 수
  HOW: '비교할 두 파일을 고르세요. 왼쪽과 오른쪽에서 하나씩, 또는 한쪽에서 Ctrl+클릭으로 두 개.',

  /**
   * 지금 고른 것으로 비교할 짝: [왼쪽, 오른쪽] 또는 null
   *  - 한 패널에서 두 개  - 양쪽에서 하나씩  - 한쪽에서만 하나면 반대쪽 폴더의 같은 이름
   */
  pair(tab, pane = tab.activePane) {
    const other = tab.otherPane(pane), s = pane.selected();
    let x;
    if (s.length === 2) x = s;
    else if (s.length === 1) {
      const o = other.selected(), t = o.length === 1 ? o[0] : o.length ? null : other.entries.find((e) => PC.key(e.name) === PC.key(s[0].name));
      if (t) x = pane === tab.a ? [s[0], t] : [t, s[0]];
    }
    return x && !!x[0].isDir === !!x[1].isDir && PC.key(x[0].path) !== PC.key(x[1].path) ? x : null;
  },

  /** 툴바 [⇆ 비교]: 고른 짝이 있으면 그것을, 고른 것이 없으면 열어 둔 두 폴더를 */
  open(tab) {
    const p = this.pair(tab);
    if (p) return this.items(tab, p);
    if (tab.a.selected().length || tab.b.selected().length) return toast(`${this.HOW}\n아무것도 고르지 않으면 왼쪽·오른쪽 폴더를 비교합니다.`, 'info', 6000);
    return this.folders(tab, tab.a.cwd, tab.b.cwd);
  },
  items(tab, [a, b]) { return a.isDir ? this.folders(tab, a.path, b.path) : this.files(a.path, b.path); },

  /** 창 안에 넣는 [⇆ 내용 비교]. 창을 닫지 않고 위에 겹쳐 보인다 */
  button(fn) { return el('div.cmp-open', el('button.btn.small', { type: 'button', onclick: fn }, '⇆ 내용 비교')); },

  /** 파일 탭의 우클릭 메뉴: 반대쪽(내 PC ↔ 서버)에서 고른 파일 하나, 없으면 같은 이름의 파일과 */
  menu(pane, one) {
    const tab = pane.tab, other = pane.isRemote ? tab.local : tab.remote;
    if (!one || one.isDir || !other || !tab.fsId || !other.isRemote === !pane.isRemote) return null;
    const s = other.selected(), it = s.length === 1 && !s[0].isDir ? s[0] : other.entries.find((e) => !e.isDir && e.name.toLowerCase() === one.name.toLowerCase());
    if (!it) return null;
    const [mine, theirs] = pane.isRemote ? [it, one] : [one, it];
    return { label: `⇆ ${pane.isRemote ? '내 PC' : '서버'} 파일과 내용 비교${it.name === one.name ? '' : ` — ${it.name}`}`, action: () => this.files(mine.path, theirs.path, { fsId: tab.fsId }) };
  },

  /** 두 파일. srv: { fsId, mine } 를 주면 a 는 내 PC(그 이름을 mine 으로 부른다), b 는 그 서버의 파일 */
  async files(a, b, srv) {
    const token = 'f' + Date.now() + Math.random().toString(36).slice(2, 7);
    const wait = toast(['비교할 내용을 읽는 중…', el('div.toast-btns', el('button.btn.small', { type: 'button', onclick: () => api.call('sync:cancel', token) }, '취소'))], 'info', 3600000);
    let r;
    const sides = srv ? [srv.mine || '내 PC', '서버'] : ['왼쪽', '오른쪽'], server = srv && (FilesRegistry.get(srv.fsId) || {}).profile;
    try { r = await (srv ? api.call('fs:compareFile', token, srv.fsId, a, b) : api.call('local:compareFiles', token, a, b)); } catch (e) { if (e.message !== 'cancelled') toast('비교하지 못했습니다: ' + e.message, 'error', 6000); return; } finally { wait.remove(); }
    const base = (p) => p.split(/[\\/]/).pop(), title = '파일 비교 — ' + (base(a) === base(b) ? base(a) : `${base(a)} ↔ ${base(b)}`);
    const at = (p, i) => (!srv ? p : i || !srv.mine ? `${sides[i]}: ${p}` : sides[0]);
    const label = (p, s, i) => `${at(p, i)} · ${fmtSize(s.size)}${s.enc ? ` · ${s.enc}` : ''}`;
    if (r.kind === 'text') {
      const bare = (s) => s.replace(/^\ufeff/, ''), left = bare(r.a.text), right = bare(r.b.text);
      return DiffView.show({ title, server, left: { label: label(a, r.a, 0), text: left }, right: { label: label(b, r.b, 1), text: right }, note: r.same ? '' : DiffView.hidden(left, right, r.a.enc, r.b.enc) });
    }
    const line = (side, p, s) => el('div.cmp-row.cmp-file', el('b', side), el('span', { title: p }, p), el('span', fmtSize(s.size)), el('span.muted', fmtDate(s.mtime)));
    return modal({
      title, server, width: 680,
      body: el('div', el('div', `${r.kind === 'big' ? '파일이 커서' : '글자 파일이 아니라서'} 나란히 보여 줄 수 없습니다.`), el('div.cmp', line(sides[0], srv && srv.mine ? '' : a, r.a), line(sides[1], b, r.b)), el('b.bak-verdict', r.same ? '내용이 완전히 같습니다.' : r.same === null ? '크기는 같습니다. 이 서버에서는 내용까지 확인할 수 없습니다.' : '내용이 다릅니다.')),
      buttons: [{ label: '닫기', value: null, primary: true }],
    });
  },

  /** 두 폴더: 하위까지 읽어 다른 것만 */
  async folders(tab, ldir, rdir) {
    const bad = (d) => !d || d === '::drives' || /^\\\\[^\\]+\\?$/.test(d);
    if (bad(ldir) || bad(rdir)) return toast('양쪽에 비교할 폴더를 먼저 여세요.', 'error', 4000);
    const key = (d) => PC.key(d).replace(/[\\/]+$/, '');
    if (key(ldir) === key(rdir)) return toast('왼쪽과 오른쪽이 같은 폴더입니다. 비교할 폴더를 한쪽에 여세요.', 'info', 4000);
    let res = null, token = null, done = false, only = '', shut;

    const by = el('select.enc-select', { title: '내용까지: 크기가 같은 파일은 안의 내용을 읽어 확인합니다. 정확하지만 큰 파일이 많으면 오래 걸립니다\n크기 + 수정 시간: 빠름', onchange: () => { localStorage.setItem('pcCmpBy', by.value); compare(); } },
      el('option', { value: 'hash' }, '내용까지'), el('option', { value: 'time' }, '크기 + 수정 시간'));
    by.value = localStorage.getItem('pcCmpBy') === 'time' ? 'time' : 'hash';
    const ex = el('input.input.sync-ex', { value: localStorage.getItem('pcCmpExclude') ?? State.info.syncExclude, title: '비교하지 않을 이름. 쉼표로 구분, * 사용 가능 (예: *.log, tmp)',
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); compare(); } } });
    const filter = el('input.filter-input', { placeholder: '이름으로 거르기', oninput: () => draw() });
    const seg = el('div.seg'), sum = el('div.sync-sum'), note = el('div.hint.sync-note'), list = el('div.sync-list');
    const KIND = [['', '모두'], ['diff', '내용이 다름'], ['l', '왼쪽에만'], ['r', '오른쪽에만']];

    /** 창을 닫고 양쪽 패널에서 그 파일이 있는 폴더를 연다 */
    const locate = async (r) => {
      shut(null);
      for (const [pane, p, on] of [[tab.a, r.lpath, r.l], [tab.b, r.rpath, r.r]]) if (on && await pane.go(pane.parentOf(p)) !== false) pane.selectByPath(p);
    };
    const info = (r, s, newer) => (!s ? el('span.muted', '없음') : r.isDir ? el('span.muted', '폴더') : el('span', { class: newer ? 'sync-new' : '' }, `${fmtSize(s.size)} · ${fmtDate(s.mtime)}`));
    const why = (r) => r.why || (r.kind !== 'diff' ? `${r.kind === 'l' ? '왼쪽' : '오른쪽'}에만 있음${r.isDir ? ' (빈 폴더)' : ''}` : `${r.content ? '내용이 다름' : r.l.size !== r.r.size ? '크기가 다름' : '수정 시간이 다름'}${r.newer ? ` · ${r.newer === 'l' ? '왼쪽' : '오른쪽'}이 더 새것` : ''}`);
    const draw = () => {
      list.replaceChildren(); note.replaceChildren();
      const rows = res ? res.rows : [], n = (k) => rows.filter((r) => !k || r.kind === k).length;
      seg.replaceChildren(...KIND.map(([k, l]) => el('button' + (k === only ? '.on' : ''), { type: 'button', disabled: !res, onclick: () => { only = k; draw(); } }, res ? `${l} ${n(k)}` : l)));
      if (!res) return;
      const unread = n('skip') + res.errors.length;
      sum.textContent = rows.length || unread || res.truncated ? `같은 파일 ${res.same}개${n('skip') ? `   ·   비교하지 못함 ${n('skip')}개` : ''}` : `✔ 두 폴더가 같습니다 (같은 파일 ${res.same}개)`;
      const q = filter.value.trim().toLowerCase(), vis = rows.filter((r) => (!only || r.kind === only) && (!q || r.rel.toLowerCase().includes(q)));
      for (const r of vis.slice(0, this.SHOW)) {
        const diff = r.kind === 'diff';
        list.append(el('div.sync-row.cmp-item' + (diff ? '.can' : ''), { ondblclick: () => diff && this.files(r.lpath, r.rpath) },
          diff ? el('button.btn.small', { type: 'button', onclick: () => this.files(r.lpath, r.rpath) }, '⇆ 비교') : el('button.btn.small', { type: 'button', title: '창을 닫고 이 항목이 있는 폴더를 엽니다', onclick: () => locate(r) }, '찾아가기'),
          el('span.sync-name', { title: `${r.lpath}\n${r.rpath}` }, (r.isDir ? '📁 ' : '') + r.rel), info(r, r.l, r.newer === 'l'), info(r, r.r, r.newer === 'r'), el('span.muted.sync-why', { title: why(r) }, why(r))));
      }
      if (vis.length > this.SHOW) list.append(el('div.hint', `… 외 ${vis.length - this.SHOW}개 (이름으로 거르면 볼 수 있습니다)`));
      else if (!vis.length && rows.length) list.append(el('div.hint', '여기에 해당하는 것이 없습니다.'));
      note.append(...[
        res.errors.length && `⚠ 읽지 못해 비교에서 뺀 폴더 ${res.errors.length}개: ${res.errors.slice(0, 3).join(' / ')}`,
        res.truncated && '⚠ 파일이 너무 많아 일부 폴더는 비교하지 못했습니다. 하위 폴더를 열고 나눠서 하세요.',
        res.by === 'time' && '크기와 수정 시간이 모두 같으면 같은 파일로 봅니다.',
        res.excluded && `제외한 항목 ${res.excluded}개는 비교하지 않았습니다.`,
      ].filter(Boolean).map((t) => el('div', t)));
    };
    const compare = async () => {
      if (token) api.call('sync:cancel', token);
      const my = token = 'c' + Date.now() + Math.random().toString(36).slice(2, 7);
      res = null; localStorage.setItem('pcCmpExclude', ex.value); draw(); sum.textContent = '비교하는 중…';
      try {
        const r = await api.call('local:compareDirs', my, ldir, rdir, { by: by.value, exclude: ex.value });
        if (my !== token || done) return;
        token = null; res = r; draw();
      } catch (e) {
        if (my !== token || done) return;
        token = null; sum.textContent = '비교하지 못했습니다: ' + e.message;
      }
    };
    this.onProgress = (t, p) => { if (t === token) sum.textContent = p.total ? `내용 확인하는 중… ${Math.floor((p.hash / p.total) * 100)}% (파일 ${p.total / 2}개)` : `비교하는 중… 폴더 ${p.dirs}개, 항목 ${p.files}개`; };

    await modal({
      title: '⇆ 폴더 비교', width: 1040, sticky: true,
      body: el('div.sync',
        el('div.sync-paths', el('div', el('b', '왼쪽'), el('span.mono', { title: ldir }, ldir)), el('div', el('b', '오른쪽'), el('span.mono', { title: rdir }, rdir))),
        el('div.sync-opts', el('span.muted', '비교 기준'), by, el('span.muted', '제외'), ex, el('button.btn.small', { type: 'button', onclick: () => compare() }, '⟳ 다시 비교')),
        el('div.sync-opts', seg, sum, filter),
        el('div.sync-row.sync-head', el('span'), el('span', '이름'), el('span', '왼쪽'), el('span', '오른쪽'), el('span', '설명')),
        list, note),
      buttons: [{ label: '닫기', value: null }],
      onOpen: (_box, close) => { shut = close; compare(); },
    });
    done = true;
    if (token) { api.call('sync:cancel', token); token = null; }
  },
};

if (typeof api !== 'undefined') api.on('sync:progress', (t, p) => { if (Compare.onProgress) Compare.onProgress(t, p); });
