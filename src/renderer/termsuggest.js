'use strict';
/* 터미널 명령 자동 제안 (fish 셸 방식)
 *   이 서버에서 전에 친 명령 중 지금 친 글자로 시작하는 가장 최근 것을 커서 뒤에 흐린 글씨로 보여 준다.
 *   → / End        : 전부 채우기
 *   Ctrl+→         : 한 단어(또는 경로 한 단계)만 채우기
 *   Tab 은 셸의 원래 자동완성 그대로 (서버의 파일 이름 완성)
 *   Ctrl+↓         : 후보가 여럿이면 목록에서 고르기 (↑↓ 고르기, Enter/→/Tab 채우기, Esc 닫기). 채우기만 하고 실행하지 않는다
 *                    그냥 ↑↓ 는 셸이 이전 명령을 부르는 키라 건드리지 않는다. 맥은 Ctrl+↓ 를 시스템이 쓰므로 Option+↓ 도 받는다
 *   몇 번 써 볼 때까지는 흐린 글씨 끝에 "→ 채우기 · Ctrl+↓ 2개 더" 를 보여 주고, Tab 을 누르면 → 로 채운다고 알려 준다
 * 화면에서 읽은 줄로 판단하므로 비밀번호처럼 화면에 안 보이는 입력은 기록되지 않는다.
 */
const TermHistory = {
  MAX: 500,
  mem: new Map(),
  key(p) { return 'termHist:' + (p.username || '') + '@' + p.host + ':' + (p.port || 22); },
  get(p) {
    const k = this.key(p);
    if (!this.mem.has(k)) {
      let a = [];
      try { a = JSON.parse(localStorage.getItem(k) || '[]'); } catch (_) {}
      this.mem.set(k, Array.isArray(a) ? a : []);
    }
    return this.mem.get(k);
  },
  add(p, cmd) {
    cmd = cmd.replace(/\s+$/, '');
    // 공백으로 시작하는 명령은 기록하지 않음 (bash HISTCONTROL=ignorespace 와 같은 약속)
    if (cmd.length < 2 || /^\s/.test(cmd) || cmd.length > 2000) return;
    const a = this.get(p);
    const i = a.indexOf(cmd);
    if (i >= 0) a.splice(i, 1);
    a.push(cmd);
    if (a.length > this.MAX) a.splice(0, a.length - this.MAX);
    localStorage.setItem(this.key(p), JSON.stringify(a));
  },
  clear(p) { this.mem.set(this.key(p), []); localStorage.removeItem(this.key(p)); },
};

function cellWidth(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
    || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6)
    || (c >= 0x1f300 && c <= 0x1faff) ? 2 : 1;
}

/** 단축키 안내: 몇 번 써 보면 아는 것으로 보고 그만둔다 (채우기 5번, 목록 3번. 목록을 안 쓰는 사람에게는 20번 채울 때까지만) */
const SuggestTip = {
  LIST_KEY: /Mac/.test(navigator.platform) ? '⌥↓' : 'Ctrl+↓',
  n(k) { return Number(localStorage.getItem(k)) || 0; },
  count(k) { if (this.n(k) < 20) localStorage.setItem(k, String(this.n(k) + 1)); },
  get fill() { return this.n('termSugUsed') < 5; },
  get list() { return this.n('termSugList') < 3 && this.n('termSugUsed') < 20; },
};

class TermSuggest {
  constructor(tab) {
    this.tab = tab;
    this.term = tab.term;
    this.anchor = null;   // { marker, x } — 이 명령 입력이 시작된 화면 위치
    this.noRecord = false; // Ctrl+R 검색처럼 화면 줄이 명령이 아닐 때
    this.deco = null;
    this.ghost = '';
    this.all = [];        // 지금 친 글자로 시작하는 명령 전부 (최근 것부터)
    this.idx = 0;         // 그중 보여 주는 것
    this.list = null;     // 열린 후보 목록
    this.tabbed = false;  // 이 줄에서 흐린 글씨가 있는데 Tab 을 눌렀음
    this.term.onWriteParsed(() => this.schedule());
    this.term.onCursorMove(() => this.schedule());
    this.term.onResize(() => this.reset());
    this.term.onScroll(() => { if (this.list && this.buf.viewportY !== this.buf.baseY) this.closeList(); });
    if (this.term.textarea) this.term.textarea.addEventListener('blur', () => this.closeList());
  }

  // 내 PC 셸은 자기 기록 제안(PSReadLine 등)이 있어 겹치지 않게 끈다
  get enabled() { return !this.tab.isLocal && Settings.get('termSuggest') !== false; }
  get buf() { return this.term.buffer.active; }

  /** 셸로 보내는 사용자 입력마다 (보내기 전에) 호출 */
  onInput(d) {
    if (this.buf.type !== 'normal') { this.reset(); return; }
    if (!this.anchor) {
      // 제어키만 누른 경우(Ctrl+C 등)는 기준점을 잡지 않는다
      if (/^[\x00-\x1a\x1c-\x1f]$/.test(d) && d !== '\t') return;
      const marker = this.term.registerMarker(0);
      if (marker) this.anchor = { marker, x: this.buf.cursorX };
    }
    if (d.includes('\x12')) this.noRecord = true; // Ctrl+R (기록 검색)
    if (/[\r\n]/.test(d)) {
      if (!this.noRecord && !d.startsWith('\x1b[200~')) { // 여러 줄 붙여넣기는 기록 안 함
        const s = this.read(true);
        if (s && this.enabled) TermHistory.add(this.tab.profile, s);
      }
      this.reset();
    } else if (/[\x03\x04\x0c]/.test(d)) this.reset(); // Ctrl+C / Ctrl+D / Ctrl+L
  }

  reset() {
    if (this.anchor) this.anchor.marker.dispose();
    this.anchor = null;
    this.noRecord = false;
    this.tabbed = false;
    this.clear();
  }

  /** 기준점부터 커서까지 화면에 보이는 입력. 판단할 수 없으면 null */
  read(anyCursor) {
    const b = this.buf;
    const a = this.anchor;
    if (b.type !== 'normal' || !a || a.marker.isDisposed || a.marker.line < 0) return null;
    const y0 = a.marker.line, y1 = b.baseY + b.cursorY;
    if (y1 < y0 || y1 - y0 > 30) return null;
    let s = '';
    for (let y = y0; y <= y1; y++) {
      const line = b.getLine(y);
      if (!line || (y > y0 && !line.isWrapped)) return null;
      s += line.translateToString(false, y === y0 ? a.x : 0, y === y1 ? b.cursorX : this.term.cols);
    }
    if (!anyCursor) {
      // 커서 뒤에 글자가 있으면(줄 중간 편집) 제안하지 않음
      const cur = b.getLine(y1);
      if (cur.translateToString(true, b.cursorX).trim()) return null;
      const next = b.getLine(y1 + 1);
      if (next && next.isWrapped && next.translateToString(true).trim()) return null;
      return s;
    }
    // Enter 때: 커서가 중간에 있어도 줄 전체를 기록
    let rest = b.getLine(y1).translateToString(true, b.cursorX);
    for (let y = y1 + 1; ; y++) { const l = b.getLine(y); if (!l || !l.isWrapped) break; rest += l.translateToString(true); }
    return s + rest;
  }

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.refresh(); });
  }

  refresh() {
    if (!this.enabled || this.noRecord || this.tab.state !== 'open') return this.clear();
    const s = this.read();
    if (s == null || !s.trim()) return this.clear();
    if (s !== this.typed) { // 글자를 더 치면 다시 가장 최근 것부터
      this.typed = s; this.idx = 0;
      this.all = TermHistory.get(this.tab.profile).filter((x) => x.length > s.length && x.startsWith(s)).reverse();
      if (this.list) this.drawList();
    }
    if (!this.all.length) return this.clear();
    const sug = this.all[this.idx].slice(s.length);
    const b = this.buf;
    const pos = (b.baseY + b.cursorY) + ':' + b.cursorX;
    if (this.deco && !this.deco.isDisposed && sug === this.ghost && pos === this.pos) return;
    this.render(sug, pos);
  }

  render(sug, pos) {
    this.clearGhost();
    const b = this.buf;
    const avail = this.term.cols - b.cursorX;
    if (avail <= 0) return;
    // 이 줄에 들어가는 만큼만 보여 준다 (채울 때는 전부)
    const chars = [];
    let w = 0;
    for (const ch of sug) {
      const cw = cellWidth(ch);
      if (w + cw > avail || ch === '\n') break;
      chars.push([ch, cw]); w += cw;
    }
    if (!w) return;
    const marker = this.term.registerMarker(0);
    if (!marker) return;
    const deco = this.term.registerDecoration({ marker, x: b.cursorX, width: w, layer: 'top' });
    if (!deco) { marker.dispose(); return; }
    deco.onDispose(() => marker.dispose());
    deco.onRender((el) => {
      if (el._sugText === sug) return;
      el._sugText = sug;
      const cell = (parseFloat(el.style.width) || el.clientWidth) / w || 0;
      el.classList.add('term-suggest');
      el.style.color = (this.term.options.theme || {}).foreground || '';
      el.style.lineHeight = el.style.height;
      el.style.fontFamily = this.term.options.fontFamily;
      el.style.fontSize = this.term.options.fontSize + 'px';
      el.replaceChildren(...chars.map(([ch, cw]) => {
        const sp = document.createElement('span');
        sp.textContent = ch;
        if (cell) sp.style.width = cell * cw + 'px';
        return sp;
      }));
      if (!this.list) this.showTip(el, (avail - w) * cell);
    });
    this.deco = deco;
    this.ghost = sug;
    this.pos = pos;
  }

  /** 어떤 키로 채우는지. 흐린 글씨 뒤에 자리가 없으면 명령을 가리지 않게 윗줄(맨 윗줄이면 아랫줄) 끝에 */
  showTip(el, room) {
    const more = this.all.length - 1;
    const text = this.tabbed ? 'Tab 말고 → 를 누르면 채워집니다'
      : [SuggestTip.fill && '→ 채우기', more && SuggestTip.list && `${SuggestTip.LIST_KEY} ${more}개 더`].filter(Boolean).join(' · ');
    if (!text) return;
    const tip = document.createElement('div');
    tip.className = 'ts-tip' + (this.tabbed ? ' strong' : '');
    tip.textContent = text;
    el.append(tip);
    if (tip.offsetWidth + 8 > room) tip.classList.add(this.buf.cursorY > 0 ? 'above' : 'below');
  }

  clearGhost() {
    if (this.deco) { this.deco.dispose(); this.deco = null; }
    this.ghost = '';
    this.pos = '';
  }

  clear() {
    this.closeList();
    this.clearGhost();
    this.all = []; this.idx = 0; this.typed = null;
  }

  /** 흐린 글씨를 그 자리에 다시 그린다 (안내나 고른 후보가 바뀜) */
  redraw() { this.clearGhost(); this.schedule(); }

  /* ---------- 후보 목록 ---------- */
  openList() {
    this.tabbed = false;
    this.list = document.createElement('div');
    this.list.className = 'ts-list';
    this.list.addEventListener('mousedown', (e) => e.preventDefault()); // 터미널이 초점을 잃지 않게
    document.body.append(this.list);
    this.outside = (e) => { if (!this.list.contains(e.target)) this.closeList(); };
    document.addEventListener('mousedown', this.outside, true);
    SuggestTip.count('termSugList');
    this.drawList();
    this.redraw();
  }

  closeList() {
    if (!this.list) return;
    this.list.remove(); this.list = null;
    document.removeEventListener('mousedown', this.outside, true);
    if (this.idx) this.idx = 0;
    this.redraw();
  }

  drawList() {
    if (!this.all.length) return this.closeList();
    const rows = el('div.ts-rows', ...this.all.map((c, i) => el('div.ts-row' + (i === this.idx ? '.on' : ''), { title: c, onclick: () => { this.idx = i; this.fill(c.slice(this.typed.length)); } },
      el('span.ts-typed', this.typed), c.slice(this.typed.length))));
    this.list.replaceChildren(rows, el('div.ts-foot', el('kbd', '↑↓'), ' 고르기 ', el('kbd', 'Enter'), ' 채우기 (실행은 안 함) ', el('kbd', 'Esc'), ' 닫기'));
    this.placeList();
    this.scrollList();
  }

  scrollList() { const r = this.list.querySelector('.ts-row.on'); if (r) r.scrollIntoView({ block: 'nearest' }); }

  /** 치고 있는 줄 바로 아래(자리가 없으면 위). 명령의 첫 글자에 맞춘다 */
  placeList() {
    const s = this.tab.el.querySelector('.xterm-screen').getBoundingClientRect(), b = this.buf, h = s.height / this.term.rows;
    const top = s.top + b.cursorY * h, box = this.list.style;
    const x = this.anchor && b.getLine(b.baseY + b.cursorY).isWrapped ? 0 : this.anchor ? this.anchor.x : b.cursorX;
    const w = this.list.offsetWidth, tall = this.list.offsetHeight;
    box.left = Math.max(4, Math.min(s.left + x * (s.width / this.term.cols) - 13, innerWidth - w - 4)) + 'px';
    box.top = (top + h + tall + 6 <= innerHeight ? top + h + 3 : Math.max(4, top - tall - 3)) + 'px';
  }

  move(d) {
    const n = this.all.length;
    this.idx = (this.idx + d + n) % n;
    this.list.querySelectorAll('.ts-row').forEach((r, i) => r.classList.toggle('on', i === this.idx));
    this.scrollList();
    this.redraw();
  }

  /** 목록이 열려 있을 때의 키. 다른 글자는 그대로 셸로 보내고 목록을 좁힌다 */
  onListKey(e) {
    if (e.isComposing || ['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return false;
    const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (d) { this.move(d); return true; }
    if (e.key === 'Escape') { this.closeList(); return true; }
    if (['Enter', 'ArrowRight', 'End', 'Tab'].includes(e.key) && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const s = this.read();
      if (s === this.typed) { this.fill(this.all[this.idx].slice(s.length)); return true; }
      this.closeList(); return e.key === 'Enter'; // 화면이 그새 바뀜: 고른 것과 다른 명령이 실행되지 않게
    }
    if (e.key === 'ArrowLeft' || e.key === 'Home' || e.ctrlKey || e.altKey || e.metaKey) this.closeList();
    return false;
  }

  fill(text) {
    this.tabbed = false;
    this.clear();
    SuggestTip.count('termSugUsed');
    this.term.input(text, true);
  }

  /** 키 처리. 제안을 채웠으면 true (셸로 그 키를 보내지 않음) */
  onKey(e) {
    if (this.list) return this.onListKey(e);
    if (this.ghost && this.all.length > 1 && e.key === 'ArrowDown' && e.ctrlKey !== e.altKey && !e.shiftKey && !e.metaKey) { this.openList(); return true; }
    if (!this.deco || !this.ghost || e.shiftKey || e.altKey || e.metaKey) return false;
    if (e.key === 'Tab' && !e.ctrlKey && SuggestTip.fill && !this.tabbed) { this.tabbed = true; this.redraw(); return false; } // Tab 은 셸로도 간다
    let take = '';
    if (!e.ctrlKey && (e.key === 'ArrowRight' || e.key === 'End')) take = this.ghost;
    else if (e.ctrlKey && e.key === 'ArrowRight') {
      // 한 단어: 앞쪽 공백/구분자 포함해서 다음 공백 또는 / 까지
      const m = /^[\s/]*[^\s/]*\/?/.exec(this.ghost);
      take = m && m[0] ? m[0] : this.ghost;
    }
    if (!take) return false;
    // 지금 화면과 여전히 맞는지 다시 확인
    const s = this.read();
    if (s == null) { this.clear(); return false; }
    this.fill(take);
    return true;
  }
}
