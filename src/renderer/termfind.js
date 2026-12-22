'use strict';
/* 터미널 출력에서 찾기 (지나간 출력 포함). 터미널 오른쪽 위에 뜨는 작은 찾기 칸.
 *   로그는 최근 것이 아래에 있으므로 맨 아래(최근)부터 위로 찾는다: Enter 위로, Shift+Enter 아래로.
 */
const FIND_LIMIT = 1000; // 표시(색칠)하고 세는 개수의 한도

class TermFind {
  constructor(tab) {
    this.tab = tab;
    this.term = tab.term;
    this.addon = new SearchAddon.SearchAddon({ highlightLimit: FIND_LIMIT });
    this.term.loadAddon(this.addon);
    this.addon.onDidChangeResults((r) => this.showCount(r));
    this.bar = null;
  }

  get isOpen() { return !!this.bar; }

  /** 터미널 색. 찾는 동안에는 지금 찾은 곳(선택 상태)이 눈에 띄게 주황으로 */
  theme() {
    const t = Settings.termTheme();
    return this.bar ? { ...t, selectionInactiveBackground: Settings.isLight() ? '#ff9d3c' : '#b8651b' } : t;
  }

  build() {
    const toggle = (text, title) => {
      const b = el('button.btn.small', { type: 'button', title, onclick: () => { b.classList.toggle('on'); this.search(); this.input.focus(); } }, text);
      return b;
    };
    this.input = el('input.input', { placeholder: '출력에서 찾기', spellcheck: false, title: 'Enter: 위로(이전 출력) · Shift+Enter: 아래로 · Esc: 닫기' });
    this.count = el('span.find-count');
    this.caseBtn = toggle('Aa', '대소문자 구분');
    this.reBtn = toggle('.*', '정규식 (예: error|fail)');
    this.input.addEventListener('input', () => this.search());
    this.bar = el('div.term-find', this.input, this.count, this.caseBtn, this.reBtn,
      el('button.btn.small', { type: 'button', title: '위로 (Enter)', onclick: () => this.step(true) }, '▲'),
      el('button.btn.small', { type: 'button', title: '아래로 (Shift+Enter)', onclick: () => this.step(false) }, '▼'),
      el('button.btn.small', { type: 'button', title: '닫기 (Esc)', onclick: () => this.close() }, '✕'));
    this.bar.addEventListener('keydown', (e) => this.onKey(e));
    this.bar.addEventListener('contextmenu', (e) => e.stopPropagation()); // 터미널 우클릭 메뉴가 뜨지 않게
    this.tab.box.append(this.bar);
    this.term.options.theme = this.theme();
  }

  /** 열기. 한 줄 안에서 글자를 선택해 두었으면 그 글자로 바로 찾는다 */
  open() {
    const sel = this.term.getSelection();
    if (!this.bar) this.build();
    if (sel && !/[\r\n]/.test(sel) && sel.trim() && sel !== this.input.value) { this.input.value = sel.trim(); this.search(); }
    this.input.focus();
    this.input.select();
  }

  close() {
    if (!this.bar) return;
    this.bar.remove();
    this.bar = null;
    this.term.options.theme = this.theme();
    this.addon.clearDecorations();
    this.term.clearSelection(); // 선택이 남아 있으면 Ctrl+C 가 명령 중단 대신 복사가 된다
    this.term.focus();
  }

  onKey(e) {
    if (e.isComposing) return; // 한글 조합 중
    const run = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };
    if (e.key === 'Escape') run(() => this.close());
    else if (e.key === 'Enter' && e.target === this.input) run(() => this.step(!e.shiftKey));
    else if (Keys.match(e, 'term.find')) run(() => this.input.select());
  }

  /** 검색어나 조건이 바뀜: 맨 아래(최근)부터 다시 */
  search() {
    this.addon.clearDecorations();
    this.term.clearSelection();
    this.setCount('');
    if (this.input.value) this.step(true);
  }

  step(up) {
    const q = this.input.value;
    if (!q) return;
    const light = Settings.isLight();
    const opts = {
      caseSensitive: this.caseBtn.classList.contains('on'),
      regex: this.reBtn.classList.contains('on'),
      decorations: {
        matchBackground: light ? '#ffe58a' : '#5c4a12', matchOverviewRuler: '#e5b84f',
        activeMatchBackground: light ? '#ff9d3c' : '#b8651b', activeMatchColorOverviewRuler: '#ff9d3c',
      },
    };
    if (opts.regex) { try { new RegExp(q); } catch (_) { this.addon.clearDecorations(); return this.setCount('정규식 오류', true); } }
    const found = up ? this.addon.findPrevious(q, opts) : this.addon.findNext(q, opts);
    if (!found) this.setCount('없음', true);
  }

  showCount({ resultIndex, resultCount }) {
    if (!this.bar || !this.input.value) return;
    if (!resultCount) return this.setCount('없음', true);
    const total = resultCount >= FIND_LIMIT ? `${FIND_LIMIT}+` : resultCount;
    this.setCount(resultIndex >= 0 ? `${resultIndex + 1} / ${total}` : `${total}개`);
  }

  setCount(text, none) {
    this.count.textContent = text;
    this.count.classList.toggle('none', !!none);
  }
}
