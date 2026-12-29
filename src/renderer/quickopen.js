'use strict';
/**
 * 빠른 찾기 (IDE 의 "파일 이동" 처럼)
 * 현재 폴더 아래 전체를 한 번 수집해 두고, 입력할 때마다 이름 일부/약어로 즉시 걸러 보여준다.
 *  - Enter        : 그 위치로 이동 (파일이면 부모 폴더로 이동 후 선택)
 *  - Ctrl+Enter   : 파일 바로 열기(원격은 편집), 폴더는 이동
 *  - Shift+Enter  : 원격이면 다운로드, 로컬이면 업로드
 * SSH 서버는 find 명령으로 빠르게, FTP 는 폴더를 하나씩 조회해서 수집한다.
 */
const QuickOpen = {
  KEEP: 2,
  FRESH: 5 * 60 * 1000,
  cache: new Map(), // key → {entries, base, at, method, truncated}. 5만 개짜리 폴더 하나가 20MB쯤이라 최근 것 KEEP 개만

  key(pane) { return (pane.isRemote ? pane.tab.fsId : 'local') + '|' + pane.cwd; },

  /** 탭을 닫음 */
  forget(id) { for (const k of this.cache.keys()) if (k.startsWith(id + '|')) this.cache.delete(k); },

  /** base 아래의 파일·폴더 이름 모두 { entries, base, at, truncated }. 5분 동안은 읽어 둔 것을 쓴다 */
  async entriesOf(pane, base, force) {
    const k = (pane.isRemote ? pane.tab.fsId : 'local') + '|' + base, b = base.endsWith(pane.sep) ? base : base + pane.sep;
    let c = this.cache.get(k);
    if (force || !c || Date.now() - c.at > this.FRESH) {
      const r = pane.isRemote ? await api.call('fs:index', pane.tab.fsId, base) : await api.call('local:index', base);
      c = { ...r, at: Date.now() };
      for (const e of c.entries) e.rel = e.p.startsWith(b) ? e.p.slice(b.length) : e.p, e.lrel = e.rel.toLowerCase().replace(/\\/g, '/'), e.lbase = e.lrel.slice(e.lrel.lastIndexOf('/') + 1);
    }
    this.cache.delete(k); this.cache.set(k, c); // 방금 쓴 것을 맨 뒤로
    for (const old of this.cache.keys()) { if (this.cache.size <= this.KEEP) break; this.cache.delete(old); }
    return c;
  },

  /** query: 처음부터 넣어 둘 찾을 말 */
  async open(pane, query = '') {
    if (!pane || !pane.cwd || pane.cwd === '::drives') return toast('먼저 폴더를 여세요.', 'error');
    if (pane.isRemote && !pane.tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    const base = pane.cwd;
    const input = el('input.input.qo-input', { value: query, placeholder: '파일이나 폴더 이름의 일부 (예: 회의록)' });
    const status = el('div.qo-status');
    const list = el('div.qo-list');
    let entries = [];
    let results = [];
    let active = 0;
    let closeFn = null;

    const load = async (force) => {
      const old = this.cache.get(this.key(pane));
      if (force || !old || Date.now() - old.at > this.FRESH) {
        status.textContent = '⏳ 하위 폴더를 읽는 중… (큰 폴더는 몇 초 걸릴 수 있습니다)';
        list.innerHTML = '';
      }
      let c;
      try { c = await this.entriesOf(pane, base, force); } catch (err) {
        status.textContent = '하위 폴더를 읽지 못했습니다: ' + err.message;
        return;
      }
      entries = c.entries;
      status.innerHTML = '';
      status.append(
        el('span', `파일·폴더 ${entries.length.toLocaleString()}개${c.truncated ? ' (너무 많아 일부만 읽음 — 더 아래 폴더에서 찾으세요)' : ''}`),
        el('span.spacer'),
        el('span.muted', '찾는 곳: ' + base),
        el('button.btn.small', { type: 'button', title: '방금 바뀐 파일이 안 보이면 누르세요', onclick: () => load(true) }, '⟳ 새로 읽기'));
      filter();
    };

    const filter = () => {
      const q = input.value.trim().toLowerCase().replace(/\\/g, '/');
      const toks = q.split(/\s+/).filter(Boolean);
      if (!toks.length) {
        results = entries.filter((e) => !e.lrel.includes('/')).slice(0, 200); // 입력 전: 바로 아래 항목
      } else {
        const scored = [];
        for (const e of entries) {
          let total = 0;
          for (const t of toks) {
            const sc = scoreOf(e, t);
            if (sc < 0) { total = -1; break; }
            total += sc;
          }
          if (total >= 0) scored.push([total - e.lrel.length * 0.3 - (e.d ? 5 : 0), e]);
        }
        scored.sort((a, b) => b[0] - a[0]);
        results = scored.slice(0, 200).map((x) => x[1]);
      }
      active = 0;
      draw(toks);
    };

    const draw = (toks) => {
      list.innerHTML = '';
      const frag = document.createDocumentFragment();
      results.forEach((e, i) => {
        const name = e.rel.split(/[\\/]/).pop();
        const dir = e.rel.slice(0, e.rel.length - name.length);
        frag.append(el('div.qo-item' + (i === active ? '.active' : ''), {
          dataset: { i },
          onmousedown: (ev) => { ev.preventDefault(); active = i; choose(ev.ctrlKey ? 'open' : ev.shiftKey ? 'transfer' : 'go'); },
          onmousemove: () => { if (active !== i) { active = i; mark(); } },
        },
        el('span', e.d ? '📁' : '📄'),
        el('span.qo-name', highlight(name, toks)),
        el('span.qo-path', dir || '이 폴더')));
      });
      if (!results.length) frag.append(el('div.muted', { style: { padding: '10px' } }, entries.length ? '일치하는 항목이 없습니다.' : ''));
      list.append(frag);
    };

    const mark = () => {
      [...list.children].forEach((c, i) => c.classList.toggle('active', i === active));
      const c = list.children[active];
      if (c) c.scrollIntoView({ block: 'nearest' });
    };

    const choose = async (how) => {
      const e = results[active];
      if (!e) return;
      closeFn && closeFn(null);
      const parent = e.p.slice(0, e.p.length - e.rel.split(/[\\/]/).pop().length).replace(/[\\/]$/, '') || (pane.isRemote ? '/' : base);
      if (how === 'transfer') {
        const item = { path: e.p, name: e.p.split(/[\\/]/).pop(), isDir: e.d };
        if (pane.isRemote) {
          const dest = await Settings.downloadTarget(pane.tab.local.cwd);
          if (dest) pane.tab.transfer('down', [item], dest);
        } else pane.tab.transfer('up', [item], (pane.tab.remote || pane.tab.otherPane(pane)).cwd);
        return;
      }
      if (e.d) return pane.go(e.p);
      await pane.go(parent);
      pane.selectByPath(e.p);
      pane.listEl.focus();
      if (how === 'open') { const ent = pane.entries.find((x) => x.path === e.p); if (ent) pane.open(ent); }
    };

    let timer = null;
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(filter, 60); });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') { ev.preventDefault(); active = Math.min(results.length - 1, active + 1); mark(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); active = Math.max(0, active - 1); mark(); }
      else if (ev.key === 'PageDown') { ev.preventDefault(); active = Math.min(results.length - 1, active + 12); mark(); }
      else if (ev.key === 'PageUp') { ev.preventDefault(); active = Math.max(0, active - 12); mark(); }
      else if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); ev.stopPropagation(); choose(ev.ctrlKey ? 'open' : ev.shiftKey ? 'transfer' : 'go'); }
    });

    const other = pane.tab.local && pane.tab.remote ? (pane.isRemote ? pane.tab.local : pane.tab.remote) : null;
    modal({
      title: `🔍 이름으로 찾기 — ${pane.isRemote ? '서버' : '내 PC'}, 하위 폴더까지`,
      width: 820,
      body: el('div', input, status, list,
        el('div.hint', '단어를 띄어 쓰면 모두 들어간 것만, 경로(service/impl)나 줄임말(usi → UserServiceImpl)로도 찾습니다.'),
        el('div.hint', 'Enter: 이동 · Ctrl+Enter: 열기 · Shift+Enter: ' + (pane.isRemote ? '다운로드' : '업로드') + ' · .git / node_modules 등은 제외')),
      buttons: [other && other.cwd && { label: `${other.isRemote ? '서버' : '내 PC'}에서 찾기`, value: 'other' }, { label: '닫기', value: null }].filter(Boolean),
      onOpen: (_box, close) => { closeFn = close; },
    }).then((r) => { if (r === 'other') this.open(other, input.value); });
    setTimeout(() => input.focus(), 0);
    load(false);
  },
};

/** 점수: 이름 일치 > 이름 포함 > 경로 포함 > 약어(부분 순서) 일치. 불일치 -1 */
function scoreOf(e, t) {
  if (e.lbase === t) return 1000;
  if (e.lbase.startsWith(t)) return 700;
  let i = e.lbase.indexOf(t);
  if (i >= 0) return 500 - i;
  i = e.lrel.indexOf(t);
  if (i >= 0) return 300 - Math.min(i, 100) * 0.5;
  // 약어: 이름에서 글자 순서대로
  let s = subseq(e.lbase, t);
  if (s >= 0) return 150 + s;
  s = subseq(e.lrel, t);
  if (s >= 0) return 50 + s * 0.5;
  return -1;
}

function subseq(str, t) {
  let j = 0, gaps = 0, last = -1;
  for (let i = 0; i < str.length && j < t.length; i++) {
    if (str[i] === t[j]) { if (last >= 0) gaps += i - last - 1; last = i; j++; }
  }
  return j === t.length ? Math.max(0, 60 - gaps) : -1;
}

function highlight(name, toks) {
  if (!toks || !toks.length) return name;
  const lower = name.toLowerCase();
  const marks = new Array(name.length).fill(false);
  for (const t of toks) {
    const i = lower.indexOf(t);
    if (i >= 0) { for (let k = i; k < i + t.length; k++) marks[k] = true; continue; }
    let j = 0;
    for (let k = 0; k < lower.length && j < t.length; k++) if (lower[k] === t[j]) { marks[k] = true; j++; }
  }
  const frag = document.createDocumentFragment();
  let buf = '', on = false;
  const flush = () => { if (!buf) return; frag.append(on ? el('mark', buf) : document.createTextNode(buf)); buf = ''; };
  for (let k = 0; k < name.length; k++) {
    if (marks[k] !== on) { flush(); on = marks[k]; }
    buf += name[k];
  }
  flush();
  return frag;
}
