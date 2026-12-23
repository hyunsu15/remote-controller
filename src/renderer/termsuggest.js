'use strict';
/* 터미널 명령 자동 제안 (fish 셸 방식)
 *   이 서버에서 전에 친 명령 중 지금 친 글자로 시작하는 가장 최근 것을 커서 뒤에 흐린 글씨로 보여 준다.
 *   → / End        : 전부 채우기
 *   Ctrl+→         : 한 단어(또는 경로 한 단계)만 채우기
 *   Tab 은 셸의 원래 자동완성 그대로 (서버의 파일 이름 완성)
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

class TermSuggest {
  constructor(tab) {
    this.tab = tab;
    this.term = tab.term;
    this.anchor = null;   // { marker, x } — 이 명령 입력이 시작된 화면 위치
    this.noRecord = false; // Ctrl+R 검색처럼 화면 줄이 명령이 아닐 때
    this.deco = null;
    this.ghost = '';
    this.term.onWriteParsed(() => this.schedule());
    this.term.onCursorMove(() => this.schedule());
    this.term.onResize(() => this.reset());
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
    const h = TermHistory.get(this.tab.profile);
    let sug = '';
    for (let i = h.length - 1; i >= 0; i--) if (h[i].length > s.length && h[i].startsWith(s)) { sug = h[i].slice(s.length); break; }
    if (!sug) return this.clear();
    const b = this.buf;
    const pos = (b.baseY + b.cursorY) + ':' + b.cursorX;
    if (this.deco && !this.deco.isDisposed && sug === this.ghost && pos === this.pos) return;
    this.render(sug, pos);
  }

  render(sug, pos) {
    this.clear();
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
    });
    this.deco = deco;
    this.ghost = sug;
    this.pos = pos;
  }

  clear() {
    if (this.deco) { this.deco.dispose(); this.deco = null; }
    this.ghost = '';
    this.pos = '';
  }

  /** 키 처리. 제안을 채웠으면 true (셸로 그 키를 보내지 않음) */
  onKey(e) {
    if (!this.deco || !this.ghost || e.shiftKey || e.altKey || e.metaKey) return false;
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
    this.clear();
    this.term.input(take, true);
    return true;
  }
}
