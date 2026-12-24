'use strict';
/* 경로 입력칸 자동완성: 입력 중인 이름 뒤에 흐린 글씨로 나머지를 보여 주고 Tab / → 로 채운다 (fish 셸 방식)
 *   Tab, →(끝에서)  : 흐린 글씨 채우기
 *   ↓ / ↑          : 다른 후보로 바꾸기
 *   Ctrl+Backspace : 경로 한 단계 지우기 (/var/log/nginx → /var/log/)
 *   Esc            : 흐린 글씨 숨기기 (한 번 더 누르면 원래 경로로)
 */
class PathComplete {
  constructor(pane, input) {
    this.pane = pane;
    this.input = input;
    this.cache = new Map(); // 폴더 → { t, p: Promise<entries> }
    this.cands = [];
    this.idx = -1;
    this.base = null; // { dir, part } 후보를 만든 기준
    this.seq = 0;
    this.ghostText = el('span.pc-ghost-text');
    this.ghost = el('div.pc-ghost', el('span.pc-typed'), this.ghostText);
    this.box = el('div.path-box', input, this.ghost);
    input.addEventListener('input', (e) => { if (!e.isComposing) this.update(); else this.hide(); });
    input.addEventListener('compositionend', () => this.update());
    input.addEventListener('keydown', (e) => this.onKey(e), true);
    input.addEventListener('scroll', () => this.paint());
    input.addEventListener('blur', () => this.hide());
    input.addEventListener('click', () => this.paint());
  }

  get posix() { return this.pane.posix; }
  /** ~ 가 가리키는 폴더 */
  get home() { return ((this.pane.isRemote ? this.pane.tab.remoteHome : State.info.home) || '/').replace(/\/$/, ''); }
  isSep(c) { return c === '/' || (!this.posix && c === '\\'); }
  get sep() { return this.pane.sep; }

  /** 입력값을 폴더 부분과 입력 중인 이름으로 나눈다 */
  split(v) {
    let i = v.length - 1;
    while (i >= 0 && !this.isSep(v[i])) i--;
    if (i < 0) {
      if (!this.posix && /^[a-z]:?$/i.test(v)) return { dir: '', listDir: '::drives', part: v }; // 드라이브
      return null;
    }
    const dir = v.slice(0, i + 1);
    return { dir, listDir: this.normDir(dir), part: v.slice(i + 1) };
  }

  /** 목록을 읽을 폴더 경로 (끝 구분자 정리, 상대 경로·~ 풀기) */
  normDir(dir) {
    let d = dir;
    if (this.posix) {
      if (d.startsWith('~/')) d = this.home + d.slice(1);
      if (!d.startsWith('/')) d = this.pane.join(this.pane.cwd, d);
      d = d.replace(/\/+/g, '/');
      return d.length > 1 ? d.replace(/\/$/, '') : '/';
    }
    d = d.replace(/\//g, '\\');
    if (/^\\\\?$/.test(d)) return null; // "\\" 만 친 상태
    if (!/^[a-z]:\\|^\\\\/i.test(d)) {
      if (!this.pane.cwd || this.pane.cwd === '::drives') return null;
      d = this.pane.join(this.pane.cwd, d);
    }
    return /^[a-z]:\\$/i.test(d) ? d : d.replace(/\\+$/, '');
  }

  list(dir) {
    const c = this.cache.get(dir);
    if (c && Date.now() - c.t < 15000) return c.p;
    const p = this.pane.fetchList(dir).catch(() => []);
    this.cache.set(dir, { t: Date.now(), p });
    if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
    return p;
  }

  async update() {
    const seq = ++this.seq;
    this.cands = []; this.idx = -1; this.base = null;
    this.paint();
    const v = this.input.value;
    if (this.input.selectionStart !== v.length) return;
    const sp = this.split(v);
    if (!sp || !sp.listDir) return;
    if (this.remote && !this.pane.tab.fsId) return;
    const entries = await this.list(sp.listDir);
    if (seq !== this.seq) return;
    const q = sp.part;
    const lq = q.toLowerCase();
    const showHidden = this.pane.showHidden || q.startsWith('.');
    const coll = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
    this.cands = entries
      .filter((e) => e.name !== '.' && e.name !== '..' && (showHidden || !e.name.startsWith('.')) && e.name.toLowerCase().startsWith(lq) && e.name.length >= q.length)
      .sort((a, b) => (b.name.startsWith(q) - a.name.startsWith(q)) || (b.isDir - a.isDir) || coll.compare(a.name, b.name));
    this.base = sp;
    // 이름을 하나도 안 쳤으면 흐린 글씨는 띄우지 않고, ↓/Tab 을 누를 때 보여 준다
    this.idx = q && this.cands.length ? 0 : -1;
    this.paint();
  }

  /** 지금 고른 후보로 완성한 전체 값 */
  completed() {
    const c = this.cands[this.idx];
    if (!c || !this.base) return null;
    const name = this.base.listDir === '::drives' ? c.name : c.name + (c.isDir ? this.sep : '');
    return this.base.dir + name;
  }

  paint() {
    const full = this.completed();
    const v = this.input.value;
    const show = full != null && document.activeElement === this.input && full.length > v.length
      && full.toLowerCase().startsWith(v.toLowerCase()) && this.input.selectionStart === v.length;
    this.ghost.classList.toggle('hidden', !show);
    if (!show) return;
    this.ghost.firstChild.textContent = v;
    this.ghostText.textContent = full.slice(v.length);
    const n = this.cands.length;
    this.ghost.title = n > 1 ? `${this.idx + 1}/${n}` : '';
    this.ghost.style.transform = `translateX(${-this.input.scrollLeft}px)`;
  }

  hide() { this.seq++; this.cands = []; this.idx = -1; this.paint(); }

  get visible() { return !this.ghost.classList.contains('hidden'); }

  accept() {
    const full = this.completed();
    if (full == null) return false;
    this.input.value = full;
    this.input.setSelectionRange(full.length, full.length);
    this.input.scrollLeft = this.input.scrollWidth;
    this.update();
    return true;
  }

  /** 커서 앞에서 경로 한 단계 지우기 */
  deleteSegment() {
    const v = this.input.value;
    const a = this.input.selectionStart, b = this.input.selectionEnd;
    if (a !== b) return false; // 선택 영역이 있으면 기본 동작(선택 지우기)
    let s = v.slice(0, a);
    const rootLen = this.remote ? (s.startsWith('/') ? 1 : 0) : (/^[a-z]:\\/i.exec(s) ? 3 : 0);
    if (s.length <= rootLen) { if (!this.remote && s.length) s = ''; else return true; }
    else {
      let i = s.length - 1;
      while (i >= rootLen && this.isSep(s[i])) i--;
      while (i >= rootLen && !this.isSep(s[i])) i--;
      s = s.slice(0, Math.max(i + 1, rootLen));
    }
    this.input.value = s + v.slice(b);
    this.input.setSelectionRange(s.length, s.length);
    this.update();
    return true;
  }

  onKey(e) {
    if (e.isComposing) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === 'Backspace' && (e.ctrlKey || e.altKey)) { if (this.deleteSegment()) stop(); return; }
    if (e.key === 'Tab' && plain && !e.shiftKey) {
      if (this.visible) { stop(); this.accept(); return; }
      if (this.cands.length) { stop(); this.idx = 0; this.paint(); }
      return;
    }
    if ((e.key === 'ArrowRight' || e.key === 'End') && plain && !e.shiftKey && this.visible) { stop(); this.accept(); return; }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && plain && this.cands.length) {
      stop();
      const n = this.cands.length;
      this.idx = this.idx < 0 ? (e.key === 'ArrowDown' ? 0 : n - 1) : (this.idx + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      this.paint();
      return;
    }
    if (e.key === 'Escape' && this.visible) { stop(); this.hide(); return; }
    if (e.key === 'Enter') this.hide();
  }

  /** Enter 로 이동할 때: 상대 경로·~ 풀고, 파일이면 그 폴더로 가서 파일 선택 */
  async resolve(v) {
    v = v.trim();
    if (!v) return null;
    if (!this.pane.isRemote && (v === '내 PC' || v === '::drives')) return { dir: '::drives' };
    let p;
    if (this.posix) {
      p = v === '~' ? this.home || '/' : v.startsWith('~/') ? this.home + v.slice(1) : v;
      if (!p.startsWith('/')) p = this.pane.join(this.pane.cwd || '/', p);
      p = p.replace(/\/+/g, '/');
      if (p.length > 1) p = p.replace(/\/$/, '');
    } else {
      p = v.replace(/^smb:/i, '').replace(/\//g, '\\');
      if (/^[a-z]:$/i.test(p)) p += '\\';
      if (!/^[a-z]:\\|^\\\\/i.test(p) && this.pane.cwd && this.pane.cwd !== '::drives') p = this.pane.join(this.pane.cwd, p);
      if (!/^[a-z]:\\$/i.test(p)) p = p.replace(/\\+$/, '');
    }
    // 파일 경로면 부모 폴더로
    const i = Math.max(p.lastIndexOf('/'), this.posix ? -1 : p.lastIndexOf('\\'));
    if (i >= 0 && i < p.length - 1) {
      const parent = this.posix ? (p.slice(0, i) || '/') : (/^[a-z]:$/i.test(p.slice(0, i)) ? p.slice(0, i + 1) : p.slice(0, i));
      const name = p.slice(i + 1);
      const c = this.cache.get(parent);
      if (c) {
        const ents = await c.p;
        const f = ents.find((x) => x.name === name);
        if (f && !f.isDir) return { dir: parent, select: f.path };
      }
    }
    return { dir: p };
  }
}

/* 경로 브레드크럼: 평소에는 "/ › var › log" 조각으로 보여 주고, 빈 곳을 누르면 입력칸으로 바뀐다 (Windows 탐색기 방식)
 *   조각 클릭      : 그 폴더로 이동
 *   › 클릭         : 그 폴더의 하위 폴더 메뉴
 *   « 클릭         : 길어서 접힌 앞쪽 폴더 메뉴
 *   조각에 끌어 놓기 : 그 폴더로 전송/이동
 */
class PathCrumbs {
  constructor(pane, complete) {
    this.pane = pane;
    this.complete = complete;
    this.input = complete.input;
    this.el = el('div.crumbs', { title: '빈 곳을 누르면 경로를 직접 입력 (Ctrl+L)' });
    complete.box.append(this.el);
    this.el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('.crumb, .crumb-sep, .crumb-more')) return;
      e.preventDefault();
      this.edit();
    });
    this.input.addEventListener('focus', () => this.el.classList.add('hidden'));
    this.input.addEventListener('blur', () => { this.input.value = pane.displayPath(); this.el.classList.remove('hidden'); });
    new ResizeObserver(() => this.fit()).observe(this.el);
  }

  edit() {
    this.input.focus();
    this.input.select();
  }

  /** 지금 폴더를 조각으로 */
  parts(cwd) {
    if (!cwd) return [];
    if (this.pane.posix && cwd !== '::drives') {
      const out = [{ label: '/', path: '/' }];
      let acc = '';
      for (const s of cwd.split('/').filter(Boolean)) { acc += '/' + s; out.push({ label: s, path: acc }); }
      return out;
    }
    const out = [{ label: '내 PC', path: '::drives' }];
    if (cwd === '::drives') return out;
    let m = /^([a-z]:)\\?/i.exec(cwd);
    let root, rest;
    if (m) { root = { label: m[1].toUpperCase(), path: m[1].toUpperCase() + '\\' }; rest = cwd.slice(m[0].length); }
    else if ((m = /^\\\\([^\\]+)(?:\\([^\\]+))?/.exec(cwd))) {
      // 공유 폴더: 내 PC › 🌐 서버 › 공유 › …
      out.push({ label: '🌐 ' + m[1], path: '\\\\' + m[1] });
      if (!m[2]) return out;
      root = { label: m[2], path: m[0] };
      rest = cwd.slice(m[0].length);
    }
    else return [{ label: cwd, path: cwd }];
    out.push(root);
    let acc = root.path.replace(/\\$/, '');
    for (const s of rest.split('\\').filter(Boolean)) { acc += '\\' + s; out.push({ label: s, path: acc }); }
    return out;
  }

  render() {
    const ps = this.parts(this.pane.cwd);
    this.ps = ps;
    this.el.replaceChildren();
    this.more = el('span.crumb-more.hidden', { title: '앞쪽 폴더', onclick: (e) => this.moreMenu(e) }, '«');
    this.el.append(this.more);
    ps.forEach((p, i) => {
      const last = i === ps.length - 1;
      const c = el('span.crumb' + (last ? '.cur' : ''), {
        title: `${p.path === '::drives' ? '내 PC' : p.path}\n클릭: ${last ? '경로 직접 입력' : '이 폴더로 이동'} · 우클릭: 하위 폴더 목록`,
        onclick: () => { if (!last) this.pane.go(p.path); else this.edit(); },
        oncontextmenu: (e) => { e.preventDefault(); e.stopPropagation(); this.subMenu(e, p, ps[i + 1], last); },
      }, p.label);
      if (p.path !== '::drives') this.pane.setupDrop(c, { path: p.path, name: p.label });
      const sep = el('span.crumb-sep', { title: `${p.label} 안의 폴더 목록`, onclick: (e) => this.subMenu(e, p, ps[i + 1], last) }, '›');
      this.el.append(el('span.crumb-seg', c, sep));
    });
    this.fit();
  }

  /** 길면 앞쪽부터 접어서 « 로 */
  fit() {
    if (!this.ps || this.el.classList.contains('hidden')) return;
    const segs = [...this.el.querySelectorAll('.crumb-seg')];
    segs.forEach((s) => s.classList.remove('hidden'));
    this.more.classList.add('hidden');
    this.hiddenN = 0;
    while (this.el.scrollWidth > this.el.clientWidth + 1 && this.hiddenN < segs.length - 1) {
      segs[this.hiddenN++].classList.add('hidden');
      this.more.classList.remove('hidden');
    }
  }

  moreMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    showMenu(r.left, r.bottom + 2, this.ps.slice(0, this.hiddenN).reverse().map((p) => ({ label: (p.path === '::drives' ? '💻 ' : '📁 ') + p.label, action: () => this.pane.go(p.path) })));
  }

  /** p 안의 하위 폴더 메뉴. 맨 위 "p 열기" 덕분에 이름 대신 › 를 눌렀어도 한 번 더 누르면 된다 */
  async subMenu(e, p, next, isCur) {
    const sepEl = e.currentTarget;
    const r = sepEl.getBoundingClientRect();
    const at = e.type === 'contextmenu' ? [e.clientX, e.clientY] : [r.left, r.bottom + 2];
    sepEl.classList.add('open');
    let ents;
    try { ents = await this.complete.list(p.path); } catch (_) { ents = []; }
    sepEl.classList.remove('open');
    const coll = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
    const dirs = ents.filter((x) => x.isDir && (this.pane.showHidden || !x.name.startsWith('.'))).sort((a, b) => coll.compare(a.name, b.name));
    const MAX = 300;
    const head = isCur ? [] : [{ label: `📂 ${p.label} 열기`, action: () => this.pane.go(p.path) }, '-'];
    showMenu(at[0], at[1], [...head, ...(dirs.length
      ? [...dirs.slice(0, MAX).map((d) => ({ label: (next && d.path === next.path ? '▸ ' : '📁 ') + d.name, action: () => this.pane.go(d.path) })),
        dirs.length > MAX ? { label: `… ${dirs.length - MAX}개 더 (경로 칸에 직접 입력)`, disabled: true, action: () => {} } : null]
      : [{ label: '(하위 폴더 없음)', disabled: true, action: () => {} }])]);
  }
}
