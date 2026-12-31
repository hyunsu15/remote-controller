'use strict';
/**
 * 터미널·로그에 나온 JSON 을 보기 좋게. 마우스를 대면 [{ } 보기 좋게] 가 뜨고, 누르면 정리한 창을 연다. 원래 출력은 바꾸지 않는다.
 *  - 앞뒤에 다른 글자가 있어도 JSON 부분만, 화면 폭 때문에 꺾인 줄은 이어서 읽는다
 *  - 글자 그대로 옮긴다: JSON.parse 를 거치면 긴 숫자(주문 번호 등)와 같은 이름의 키가 바뀐다. \uXXXX 로 적힌 한글만 읽히게 푼다
 *  - 중간에 끊겼거나 형식이 틀리면 거기까지만 정리하고 알린다
 */
const JsonView = {
  DEEP: 200,        // 이보다 깊으면 JSON 이 아닌 것으로 본다
  ROWS: 600,        // 터미널에서 위아래로 이어 볼 줄
  INLINE: 60,       // 안에 또 묶인 것이 없는 짧은 묶음은 한 줄로
  STR: /"[^"\\\x00-\x1f]*(?:\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})[^"\\\x00-\x1f]*)*"/y,
  LIT: /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])|(?:true|false|null|NaN|-?Infinity)(?!\w)/y,

  /* ---------- 읽기 ---------- */
  /** i 에서 시작하는 묶음 하나. { node, end, err } — err: 틀린 자리 (끝까지 갔으면 글의 길이). node: { t } 또는 { open, items: [{ key, v }], cut } */
  parse(s, i) {
    let err = -1;
    const space = () => { while (i < s.length && ' \t\r\n'.includes(s[i])) i++; };
    const take = (re) => { re.lastIndex = i; const m = re.exec(s); if (m) i += m[0].length; return m && m[0]; };
    const bad = () => {
      // 글자나 숫자를 적다가 끝난 것은 끊긴 것
      if (err < 0) err = /^(?:"(?:[^"\\\x00-\x1f]|\\.)*\\?|-?[\d.]*(?:[eE][+-]?)?|[a-zA-Z]{0,8})$/.test(s.slice(i, i + 20000)) ? s.length : i;
      return null;
    };
    const value = (deep) => {
      const c = s[i];
      if (c !== '{' && c !== '[') { const t = take(c === '"' ? this.STR : this.LIT); return t ? { t } : bad(); }
      if (deep > this.DEEP) return bad();
      const n = { open: c, items: [] }, close = c === '{' ? '}' : ']';
      i++; space();
      if (s[i] === close) { i++; return n; }
      for (;;) {
        let key = null;
        if (c === '{') {
          key = s[i] === '"' && take(this.STR);
          if (!key) { bad(); break; }
          space();
          if (s[i] !== ':') { bad(); break; }
          i++; space();
        }
        const v = value(deep + 1);
        if (v) n.items.push({ key, v });
        if (err >= 0) break;
        space();
        if (s[i] === close) { i++; return n; }
        if (s[i] !== ',') { bad(); break; }
        i++; space();
      }
      n.cut = true;
      return n;
    };
    const node = value(0);
    return { node, end: err < 0 ? i : err, err };
  },

  /** 정리해서 볼 만한 것인지 ([INFO], [1, 2], {} 같은 것은 빼고) */
  worth(n, len) {
    const deep = n.items.some((x) => x.v.items && x.v.items.length);
    if (n.open === '{') return n.items.length > 1 || (n.items.length === 1 && (deep || len >= 40));
    return n.items.some((x) => x.v.open === '{' && x.v.items.length) || (n.items.length > 1 && len >= 40 && n.items.every((x) => x.v.open || x.v.t[0] === '"'));
  },

  /** 글에서 JSON 들. [{ from, to, text, broken }]. any: 고른 글자처럼 짧은 것도 */
  find(s, any) {
    const out = [], start = /\{(?=\s*["}])|\[(?=\s*["{[\]\-\dtfn])/g;
    let m;
    while (out.length < 500 && (m = start.exec(s))) {
      const from = m.index, r = this.parse(s, from), n = r.node;
      if (r.err < 0) {
        if (any ? !n.items.length : !this.worth(n, r.end - from)) { if (any || n.items.length < 2) continue; start.lastIndex = r.end; continue; }
        out.push({ from, to: r.end, text: s.slice(from, r.end) });
      } else {
        // 끊기거나 틀린 것: "이름": 값 이 하나는 있고 어느 정도 길어야
        if (n.open !== '{' ? !(n.items.length && n.items[0].v.open === '{') : !n.items.length) continue;
        if (!any && r.end - from < 30) continue;
        out.push({ from, to: r.end, text: s.slice(from, r.err === s.length ? s.length : r.end + 300), broken: true });
      }
      start.lastIndex = Math.max(r.end, from + 1);
    }
    return out;
  },
  /** 고른 글자에서. 줄이 끊겨 들어온 것은 이어서 다시 본다 */
  pick(s) {
    const a = this.find(s, true);
    if (a.length && !a.some((x) => x.broken)) return a;
    const b = /\n/.test(s) ? this.find(s.replace(/\r?\n/g, ''), true) : [];
    return b.length && (!a.length || !b.some((x) => x.broken)) ? b : a;
  },

  /* ---------- 정리 ---------- */
  /** "\uc548\ub155" → "안녕". 눈에 안 보이는 글자와 짝 없는 반쪽은 그대로 */
  plain(t) {
    if (t[0] !== '"' || !t.includes('\\u')) return t;
    return t.replace(/\\\\|(?:\\u[0-9a-fA-F]{4})+/g, (m) => {
      if (m === '\\\\') return m;
      const s = m.replace(/\\u(....)/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      return [...s].map((c) => (/^[\p{L}\p{N}\p{P}\p{S}\p{M}]$/u.test(c) && c.codePointAt(0) > 0x7e ? c : c.split('').map((u) => '\\u' + u.charCodeAt(0).toString(16).padStart(4, '0')).join(''))).join('');
    });
  },
  /** { text, note } */
  format(s) {
    const r = this.parse(s, 0);
    const line = (n) => {
      if (n.t) return this.plain(n.t);
      const k = n.items.map((x) => (x.key ? this.plain(x.key) + ': ' : '') + line(x.v)).join(', ');
      return n.open === '{' ? (k ? `{ ${k} }` : '{}') : `[${k}]`;
    };
    const out = [];
    const write = (n, pad, head, tail) => {
      if (n.t) return out.push(pad + head + this.plain(n.t) + tail);
      if (!n.cut && (!n.items.length || (pad && n.items.every((x) => x.v.t)))) {
        const one = line(n);
        if (one.length <= this.INLINE) return out.push(pad + head + one + tail);
      }
      out.push(pad + head + n.open);
      n.items.forEach((x, i) => write(x.v, pad + '  ', x.key ? this.plain(x.key) + ': ' : '', i < n.items.length - 1 ? ',' : ''));
      if (!n.cut) out.push(pad + (n.open === '{' ? '}' : ']') + tail);
      return 0;
    };
    write(r.node, '', '', '');
    if (r.err < 0) return { text: out.join('\n'), note: '' };
    const at = out.length;
    if (r.err < s.length) { out.push(s.slice(r.err).trim()); return { text: out.join('\n'), note: `${at + 1}번째 줄부터는 JSON 형식이 맞지 않아 그대로 두었습니다.` }; }
    return { text: out.join('\n'), note: '끝까지 나오지 않은 JSON 입니다. 받은 데까지만 정리했습니다.' };
  },

  /* ---------- 터미널에서 ---------- */
  /** 화면의 y 번째 줄(0부터)이 든 글 전체와 줄마다 시작 자리. 다음 줄로 넘어간 표시가 없어도 끝 칸까지 찼으면 이어 본다 */
  rows(buf, y) {
    const full = (l) => !!l && !!l.length && !!(l.getCell(l.length - 1).getChars().trim() || !l.getCell(l.length - 1).getWidth());
    const joined = (r) => { const l = buf.getLine(r); return !!l && (l.isWrapped || full(buf.getLine(r - 1))); };
    let top = y, end = y;
    while (top > 0 && y - top < this.ROWS && joined(top)) top--;
    while (end - y < this.ROWS && joined(end + 1)) end++;
    let text = '';
    const at = [];
    for (let r = top; r <= end; r++) {
      const l = buf.getLine(r);
      if (!l) break;
      at.push(text.length);
      let t = l.translateToString(r === end);
      if (r < end && l.getCell(l.length - 1).getChars() === '' && l.getCell(l.length - 1).getWidth()) t = t.slice(0, -1); // 넓은 글자가 다음 줄로 넘어가 빈 칸
      text += t;
    }
    return { text, at, top };
  },
  /** 화면 (x, y) 칸에 있는 JSON */
  inBuffer(buf, x, y) {
    const l = buf.getLine(y);
    if (!l) return null;
    const { text, at, top } = this.rows(buf, y);
    if (!/[{[]\s*["{[]/.test(text)) return null;
    const pos = at[y - top] + l.translateToString(false, 0, x).length;
    return this.find(text).find((j) => pos >= j.from && pos < j.to) || null;
  },
  underTerm(tab, e) {
    const s = tab.box.querySelector('.xterm-screen');
    if (!s) return null;
    const r = s.getBoundingClientRect(), t = tab.term, h = r.height / t.rows, y = Math.floor((e.clientY - r.top) / h), x = Math.floor((e.clientX - r.left) / (r.width / t.cols));
    if (x < 0 || y < 0 || x >= t.cols || y >= t.rows) return null;
    const j = this.inBuffer(t.buffer.active, x, t.buffer.active.viewportY + y);
    return j && { list: [j], top: r.top + y * h, bottom: r.top + (y + 1) * h };
  },
  attach(tab) {
    this.watch(tab.box, (e) => this.underTerm(tab, e), () => tab.isLocal ? null : tab.profile);
    tab.term.onScroll(() => this.hideChip(tab.box));
  },
  /** 우클릭 메뉴. 고른 글자가 있으면 그것, 없으면 마우스 아래 */
  menuItem(sel, under, profile) {
    const list = sel && sel.trim() ? this.pick(sel) : (under && under.list) || [];
    return { label: '{ } JSON 보기 좋게', disabled: !list.length, action: () => this.open(list, profile) };
  },

  /* ---------- 로그 보기에서 ---------- */
  underLog(out, e) {
    const d = e.target instanceof Element && e.target.closest('.tl');
    if (!d || !out.contains(d)) return null;
    const list = d.textContent.length > 12 ? this.find(d.textContent) : [];
    const r = d.getBoundingClientRect();
    return list.length ? { list, top: Math.max(r.top, out.getBoundingClientRect().top), bottom: r.bottom, id: d } : null;
  },

  /* ---------- [{ } 보기 좋게] ---------- */
  chip: null, host: null, key: null, timer: null,
  watch(box, under, profile) {
    let last = 0, again = null;
    const look = (e) => { last = Date.now(); if (box.isConnected) this.hover(box, under(e), e, profile); };
    box.addEventListener('mousemove', (e) => {
      if (e.buttons || !Settings.get('termJson')) return;
      clearTimeout(again);
      const wait = 80 - (Date.now() - last); // 멈추지 않아도 뜨게: 움직이는 동안에도 가끔 본다
      if (wait <= 0) look(e); else again = setTimeout(() => look(e), wait);
    });
    box.addEventListener('mouseleave', () => { clearTimeout(again); this.later(); });
    for (const ev of ['mousedown', 'wheel']) box.addEventListener(ev, () => { clearTimeout(again); this.hideChip(); }, { capture: true, passive: true });
    box.addEventListener('keydown', () => this.hideChip(), true);
  },
  hover(box, hit, e, profile) {
    if (!hit) return this.later();
    clearTimeout(this.timer); this.timer = null;
    const text = hit.list.map((j) => j.text).join('\n'), c = this.chip;
    if (c && this.key === text && this.host === box) {
      const r = c.getBoundingClientRect(); // 긴 JSON 을 따라 멀리 갔으면 따라온다
      if (Math.abs(e.clientY - r.bottom) < 90 && e.clientX > r.left - 160 && e.clientX < r.right + 160) return;
    }
    this.hideChip();
    this.key = text; this.host = box;
    const b = this.chip = el('button.json-chip', {
      type: 'button', tabindex: -1, title: hit.list.some((j) => j.broken) ? '끝까지 나오지 않았거나 형식이 틀린 JSON 입니다. 읽히는 데까지 정리해 보여 줍니다' : '이 JSON 을 정리해서 새 창에 보여 줍니다. 원래 출력은 그대로입니다',
      onmousedown: (ev) => ev.preventDefault(), // 터미널의 커서와 고른 글자를 그대로 둔다
      onmouseenter: () => { clearTimeout(this.timer); this.timer = null; }, onmouseleave: () => this.later(),
      onclick: () => { this.hideChip(); this.open(hit.list, profile()); },
    }, '{ } 보기 좋게');
    document.body.append(b);
    const o = box.getBoundingClientRect(), h = b.offsetHeight;
    b.style.left = Math.max(4, Math.min(e.clientX + 10, innerWidth - b.offsetWidth - 8)) + 'px';
    b.style.top = (hit.top - h < o.top ? Math.min(hit.bottom, innerHeight - h) : hit.top - h) + 'px';
  },
  /** 버튼으로 가는 사이 잠깐 벗어나도 남아 있게 */
  later() { if (this.chip && !this.timer) this.timer = setTimeout(() => this.hideChip(), 500); },
  hideChip(box) {
    if (box && box !== this.host) return;
    clearTimeout(this.timer); this.timer = null;
    if (this.chip) this.chip.remove();
    this.chip = this.key = this.host = null;
  },

  /* ---------- 창 ---------- */
  open(list, profile) {
    this.hideChip();
    const done = list.map((j) => this.format(j.text)), text = done.map((d) => d.text).join('\n\n'), notes = [...new Set(done.map((d) => d.note).filter(Boolean))];
    const host = el('div.json-host'), q = el('input.input.json-find', { placeholder: '찾기 (Enter 다음 · Shift+Enter 이전)', spellcheck: false }), n = el('span.muted.small.json-n');
    let cm = null, marks = [], hits = [], at = -1;
    const go = (d) => { if (!hits.length) return; at = (at + d + hits.length) % hits.length; const h = hits[at]; cm.setSelection(h.from, h.to); cm.scrollIntoView({ from: h.from, to: h.to }, 80); n.textContent = `${at + 1}/${hits.length}`; };
    const find = () => {
      const w = q.value; hits = []; at = -1;
      cm.operation(() => {
        marks.forEach((m) => m.clear()); marks = [];
        if (w) for (const c = cm.getSearchCursor(w, { line: 0, ch: 0 }, { caseFold: true }); hits.length < 2000 && c.findNext();) { const h = { from: c.from(), to: c.to() }; hits.push(h); marks.push(cm.markText(h.from, h.to, { className: 'json-hit' })); }
      });
      n.textContent = w ? '없음' : '';
      if (hits.length) go(1); else cm.setCursor(0, 0);
    };
    q.addEventListener('input', find);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(e.shiftKey ? -1 : 1); } });
    // 맨 바깥은 두고 그 안의 묶음만 접는다
    const fold = (on) => cm.operation(() => { for (let i = 0; i < cm.lineCount(); i++) { const l = cm.getLine(i); if (on ? /^ {2}\S.*[{[]$/.test(l) : /[{[]$/.test(l)) cm.foldCode({ line: i, ch: 0 }, null, on ? 'fold' : 'unfold'); } });
    return modal({
      title: `{ } JSON${list.length > 1 ? ` ${list.length}개` : ''}`, server: profile || undefined, width: Math.min(1000, innerWidth - 60), buttons: [{ label: '닫기', value: null }], first: q,
      body: el('div.json-view',
        el('div.json-head', q, n, el('span.spacer'),
          el('button.btn.small', { type: 'button', title: '안쪽 묶음을 모두 접어 큰 모양만 봅니다. 줄 번호 옆의 ▾ 로 하나씩 접을 수도 있습니다', onclick: () => fold(true) }, '모두 접기'),
          el('button.btn.small', { type: 'button', onclick: () => fold(false) }, '펼치기'),
          el('button.btn.small', { type: 'button', title: '고른 곳이 있으면 그것만, 없으면 전부 복사합니다', onclick: async () => { const s = at < 0 && cm.somethingSelected() ? cm.getSelection() : text; await api.call('clip:write', s); toast('복사됨', 'info', 900); } }, '복사')),
        notes.map((t) => el('div.warn.json-note', '⚠ ' + t)), host),
      onOpen: () => {
        cm = this.cm = CodeMirror(host, { value: text, mode: 'application/json', readOnly: true, lineNumbers: true, lineWrapping: true, gutters: ['CodeMirror-linenumbers', 'CodeMirror-foldgutter'], theme: Settings.isLight() ? 'default' : 'rm-dark' });
        cm.refresh();
        cm.setOption('foldOptions', { widget: (from, to) => `⋯ ${to.line - from.line - 1}줄` });
        cm.setOption('foldGutter', true); // 창이 그려진 뒤에 켜야 ▾ 가 처음부터 보인다
      },
    });
  },
};

if (typeof module !== 'undefined') module.exports = { JsonView };
