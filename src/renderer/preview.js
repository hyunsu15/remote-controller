'use strict';
/**
 * 파일 미리보기 (내려받지 않고 앞부분만 읽어서 보기)
 * - 텍스트: 인코딩 자동 판별(UTF-8 / EUC-KR·CP949 / UTF-16), 줄 번호, 특정 줄 강조
 * - 이미지: png jpg gif bmp webp svg ico
 * - 그 밖: 앞부분 16진수 보기
 */
const Preview = {
  IMG: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon' },
  TEXT_MAX: 1024 * 1024,
  TEXT_MORE: 8 * 1024 * 1024,
  IMG_MAX: 20 * 1024 * 1024,
  FIND_MAX: 5000, // 찾기에서 색칠하고 세는 개수의 한도

  ext(name) { const m = /\.([^.\\/]+)$/.exec(name || ''); return m ? m[1].toLowerCase() : ''; },

  /** 파일 패널에서 미리보기. 같은 패널의 파일을 ◀ ▶ 로 넘겨 볼 수 있음 */
  openFromPane(pane, entry, opts = {}) {
    if (!entry || entry.isDir) return;
    const files = () => pane.view.filter((e) => !e.isDir);
    const tab = pane.tab;
    const src = (e) => ({
      name: e.name, path: e.path, size: e.size,
      read: (max) => (pane.isRemote ? api.call('fs:readHead', tab.fsId, e.path, max) : api.call('local:readHead', e.path, max)),
      encoding: pane.isRemote ? (tab.convOn ? tab.conv.remote : tab.encoding) : 'auto',
    });
    return this.show(src(entry), {
      line: opts.line,
      nav: (cur, d) => {
        const list = files();
        const i = list.findIndex((x) => x.path === cur.path);
        const n = list[i + d];
        if (!n) return null;
        pane.selectByPath(n.path);
        return src(n);
      },
      actions: (cur) => [
        { label: pane.isRemote ? '✎ 편집' : '열기', run: () => { const e = pane.entries.find((x) => x.path === cur.path); if (e) pane.open(e); } },
        pane.isRemote && { label: '◀ 다운로드', run: () => { pane.selectByPath(cur.path); pane.transferSelected(); } },
        pane.isRemote && tab.isSSH && { label: '📜 실시간 보기', run: () => tab.openTail(cur) },
        { label: '경로 복사', run: () => { api.call('clip:write', cur.path); toast('복사됨', 'info', 900); } },
      ].filter(Boolean),
    });
  },

  /**
   * src: { name, path, size, read(max) → {data(base64), size, truncated}, encoding }
   * opts.line: 강조할 줄, opts.nav(cur, ±1) → 다음 src, opts.actions(cur) → [{label, run}]
   */
  async show(src, opts = {}) {
    let cur = src;
    let state = null; // { bytes, size, truncated }
    let encSel = 'auto';
    let wrap = localStorage.getItem('previewWrap') === '1';
    let closeFn = null;
    const titleEl = el('div.pv-name');
    const infoEl = el('span.muted.small');
    const content = el('div.pv-content', { tabIndex: 0 });
    const encBox = el('select.input.pv-enc', { title: '글자 인코딩' },
      [['auto', '자동'], ['utf-8', 'UTF-8'], ['euc-kr', 'EUC-KR / CP949'], ['utf-16le', 'UTF-16 LE'], ['utf-16be', 'UTF-16 BE']].map(([v, l]) => el('option', { value: v }, l)));
    const wrapBtn = el('button.btn.small', { title: '긴 줄 줄바꿈' }, '↵ 줄바꿈');
    const moreBtn = el('button.btn.small.hidden', {}, '더 불러오기 (최대 8MB)');
    const prevBtn = el('button.btn.small', { title: '이전 파일 (←)' }, '◀');
    const nextBtn = el('button.btn.small', { title: '다음 파일 (→)' }, '▶');
    const actBox = el('span.inline');

    /* 글자 찾기 (Ctrl+F). 본문은 글자 덩어리 하나이므로 찾은 자리만 색칠한다 (CSS Highlight) */
    let hits = [], at = -1;
    const findInput = el('input.input', { placeholder: '이 파일에서 찾기', spellcheck: false, title: 'Enter: 다음 · Shift+Enter: 이전 · Esc: 찾기 닫기', oninput: () => search() });
    const findCount = el('span.find-count');
    const findBar = el('div.pv-find.hidden', findInput, findCount,
      el('button.btn.small', { type: 'button', title: '이전 (Shift+Enter)', onclick: () => step(-1) }, '▲'),
      el('button.btn.small', { type: 'button', title: '다음 (Enter)', onclick: () => step(1) }, '▼'),
      el('button.btn.small', { type: 'button', title: '찾기 닫기 (Esc)', onclick: () => closeFind() }, '✕'));
    const findBtn = el('button.btn.small', { type: 'button', title: '이 파일에서 글자 찾기 (Ctrl+F)', onclick: () => openFind() }, '🔍 찾기');
    const findOpen = () => !findBar.classList.contains('hidden');
    const textNode = () => { const x = content.querySelector('.pv-text, .pv-hex'); return x && x.firstChild; };
    const rangeOf = ([from, len]) => { const r = new Range(), t = textNode(); r.setStart(t, from); r.setEnd(t, from + len); return r; };
    const unpaint = () => { CSS.highlights.delete('pv-all'); CSS.highlights.delete('pv-cur'); };
    const search = () => {
      hits = []; at = -1;
      unpaint();
      findCount.textContent = '';
      const q = findInput.value, t = textNode();
      if (!findOpen() || !q || !t) return;
      for (const m of t.data.matchAll(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'))) {
        hits.push([m.index, m[0].length]);
        if (hits.length >= this.FIND_MAX) break;
      }
      findCount.classList.toggle('none', !hits.length);
      if (!hits.length) { findCount.textContent = state.truncated ? '없음 (불러온 앞부분만 찾음)' : '없음'; return; }
      const all = new Highlight();
      for (const h of hits) all.add(rangeOf(h));
      CSS.highlights.set('pv-all', all);
      step(1);
    };
    const step = (d) => {
      if (!hits.length) return;
      at = (at + d + hits.length) % hits.length;
      const r = rangeOf(hits[at]), cur1 = new Highlight(r);
      cur1.priority = 1;
      CSS.highlights.set('pv-cur', cur1);
      findCount.textContent = `${at + 1} / ${hits.length >= this.FIND_MAX ? this.FIND_MAX + '+' : hits.length}`;
      const b = r.getBoundingClientRect(), v = content.getBoundingClientRect(), left = v.left + 70; // 왼쪽 줄 번호에 가리지 않게
      if (b.top < v.top || b.bottom > v.bottom - 16) content.scrollTop += b.top - v.top - v.height / 3;
      if (b.left < left || b.right > v.right - 16) content.scrollLeft += b.left - left - v.width / 3;
    };
    const openFind = () => {
      if (!textNode()) return toast('이 파일에서는 글자를 찾을 수 없습니다.', 'info', 1500);
      findBar.classList.remove('hidden');
      findInput.focus();
      findInput.select();
      if (at < 0) search();
    };
    const closeFind = () => { findBar.classList.add('hidden'); unpaint(); hits = []; at = -1; content.focus(); };

    const toEnc = (e) => {
      const x = String(e || 'auto').toLowerCase();
      if (x === 'utf8' || x === 'utf-8') return 'utf-8';
      if (x === 'euc-kr' || x === 'cp949' || x === 'ms949' || x === 'euckr') return 'euc-kr';
      return 'auto';
    };

    const detect = (b) => {
      if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return 'utf-8';
      if (b[0] === 0xff && b[1] === 0xfe) return 'utf-16le';
      if (b[0] === 0xfe && b[1] === 0xff) return 'utf-16be';
      // 잘린 끝부분의 반쪽 글자는 빼고 검사
      const test = state && state.truncated ? b.subarray(0, Math.max(0, b.length - 4)) : b;
      try { new TextDecoder('utf-8', { fatal: true }).decode(test); return 'utf-8'; } catch (_) { return 'euc-kr'; }
    };
    const isBinary = (b) => {
      if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return false;
      const n = Math.min(b.length, 8000);
      for (let i = 0; i < n; i++) if (b[i] === 0) return true;
      return false;
    };

    const render = () => {
      content.innerHTML = '';
      content.classList.toggle('wrap', wrap);
      wrapBtn.classList.toggle('on', wrap);
      const b = state.bytes;
      const ext = this.ext(cur.name);
      const mime = this.IMG[ext];
      encBox.style.display = 'none';
      wrapBtn.style.display = 'none';
      if (mime) {
        if (state.truncated) { content.append(el('div.pv-msg', `이미지가 너무 큽니다 (${fmtSize(state.size)}). 미리보기는 20MB 까지입니다.`)); return; }
        let bin = '';
        for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
        const img = el('img.pv-img', { src: `data:${mime};base64,${btoa(bin)}`, alt: cur.name });
        img.addEventListener('load', () => { infoEl.textContent = `${fmtSize(state.size)}  ·  ${img.naturalWidth} × ${img.naturalHeight}`; });
        content.append(el('div.pv-imgwrap', img));
        return;
      }
      if (!b.length) { content.append(el('div.pv-msg', '빈 파일입니다.')); return; }
      if (isBinary(b)) {
        const lines = [];
        const n = Math.min(b.length, 4096);
        for (let i = 0; i < n; i += 16) {
          const row = b.subarray(i, Math.min(i + 16, n));
          const hex = [...row].map((x) => x.toString(16).padStart(2, '0')).join(' ');
          const asc = [...row].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '.')).join('');
          lines.push(i.toString(16).padStart(8, '0') + '  ' + hex.padEnd(48) + '  ' + asc);
        }
        content.append(el('div.pv-msg', '바이너리 파일입니다. 앞부분 4KB 를 16진수로 보여줍니다.'), el('pre.pv-hex', lines.join('\n')));
        return;
      }
      encBox.style.display = '';
      wrapBtn.style.display = '';
      const enc = encSel === 'auto' ? detect(b) : encSel;
      let text;
      try { text = new TextDecoder(enc).decode(b); } catch (_) { text = new TextDecoder('utf-8').decode(b); }
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const lines = text.split(/\r\n|\n|\r/);
      if (state.truncated && lines.length > 1) lines.pop(); // 잘린 마지막 줄
      const gutter = el('pre.pv-gutter', lines.map((_, i) => i + 1).join('\n'));
      const body = el('pre.pv-text', lines.join('\n'));
      const box = el('div.pv-textbox', gutter, body);
      content.append(box);
      infoEl.textContent = `${fmtSize(state.size == null ? b.length : state.size)}  ·  ${lines.length.toLocaleString()}줄${state.truncated ? ` (앞부분 ${fmtSize(b.length)})` : ''}  ·  ${enc === 'euc-kr' ? 'EUC-KR/CP949' : enc.toUpperCase()}${encSel === 'auto' ? ' (자동)' : ''}`;
      if (opts.line && opts.line <= lines.length) {
        const lh = parseFloat(getComputedStyle(body).lineHeight) || 18;
        box.append(el('div.pv-hl', { style: { top: (opts.line - 1) * lh + 'px', height: lh + 'px' } }));
        content.scrollTop = Math.max(0, (opts.line - 1) * lh - content.clientHeight / 3);
      }
    };

    const load = async (max) => {
      titleEl.textContent = cur.name;
      titleEl.title = cur.path;
      infoEl.textContent = '불러오는 중…';
      content.innerHTML = '';
      moreBtn.classList.add('hidden');
      const isImg = !!this.IMG[this.ext(cur.name)];
      try {
        const r = await cur.read(max || (isImg ? this.IMG_MAX : this.TEXT_MAX));
        const bin = atob(r.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        state = { bytes, size: r.size, truncated: r.truncated };
        if (!isImg && r.truncated && bytes.length < this.TEXT_MORE) moreBtn.classList.remove('hidden');
        if (encSel === 'auto' || !max) {
          encSel = toEnc(cur.encoding);
          encBox.value = encSel;
        }
        if (!isImg && (!r.size || r.size > 0)) infoEl.textContent = fmtSize(r.size == null ? bytes.length : r.size);
        render();
        search(); // 찾는 중에 파일을 넘기면 그 파일에서 이어서
      } catch (e) {
        content.append(el('div.pv-msg.err', '미리보기 실패: ' + e.message));
        infoEl.textContent = '';
      }
      actBox.innerHTML = '';
      if (opts.actions) for (const a of opts.actions(cur)) actBox.append(el('button.btn.small', { onclick: () => { closeFn && closeFn(); a.run(); } }, a.label));
      prevBtn.style.display = nextBtn.style.display = opts.nav ? '' : 'none';
    };

    encBox.addEventListener('change', () => { encSel = encBox.value; render(); search(); content.focus(); });
    wrapBtn.addEventListener('click', () => { wrap = !wrap; localStorage.setItem('previewWrap', wrap ? '1' : '0'); render(); search(); });
    moreBtn.addEventListener('click', () => load(this.TEXT_MORE));
    const go = (d) => {
      if (!opts.nav) return;
      const n = opts.nav(cur, d);
      if (!n) return toast(d > 0 ? '마지막 파일입니다.' : '첫 파일입니다.', 'info', 900);
      cur = n; opts.line = n._line || null; encSel = 'auto';
      load();
    };
    prevBtn.addEventListener('click', () => go(-1));
    nextBtn.addEventListener('click', () => go(1));

    const onKey = (e) => {
      const only = (fn) => { e.preventDefault(); e.stopImmediatePropagation(); fn(); }; // 창의 Enter·Esc(닫기)보다 먼저
      if (Keys.combo(e) === 'Ctrl+F') return only(openFind);
      if (findOpen() && e.key === 'Escape' && !e.isComposing) return only(closeFind);
      if (e.target === findInput && e.key === 'Enter' && !e.isComposing) return only(() => step(e.shiftKey ? -1 : 1));
      if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      else if (e.key === ' ' || e.key === 'F3') { e.preventDefault(); e.stopPropagation(); closeFn && closeFn(null); }
    };
    document.addEventListener('keydown', onKey, true);
    load();
    await modal({
      title: '👁 미리보기',
      width: Math.min(1100, window.innerWidth - 80),
      body: el('div.pv',
        el('div.pv-head', prevBtn, nextBtn, titleEl, infoEl, el('span.spacer'), moreBtn, findBtn, encBox, wrapBtn),
        findBar,
        content,
        el('div.pv-foot', actBox, el('span.spacer'), el('span.muted.small', '← → 이전/다음 파일 · Ctrl+F 찾기 · Space/Esc 닫기'))),
      first: content, // ← → · Space 가 바로 듣게 (인코딩 칸에 초점이 가면 인코딩이 바뀐다)
      buttons: [{ label: '닫기', value: null, primary: true }],
      onOpen: (_box, close) => { closeFn = close; },
    });
    document.removeEventListener('keydown', onKey, true);
    unpaint();
  },
};
