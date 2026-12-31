'use strict';
/* …로 잘린 글자에 마우스를 대면 전체를 바로 보여 준다 (파일·서버·탭 이름, 경로 등 화면 어디서나).
 * 브라우저 풍선말(title)은 마우스가 멈춰야 뜨고, 목록이 새로 그려지면 처음부터 다시 기다려서 뜨다 말다 한다.
 * 잘린 글자가 있던 그 자리에 펼쳐서 다음 줄을 가리지 않는다. title 에 더 적힌 것(권한 등)은 조금 더 머물면 아래에 붙인다.
 */
const CutTip = {
  WAIT: 80,   // 스쳐 지나갈 때 번쩍이지 않을 만큼만
  MORE: 600,
  box: null, at: null, text: '', owner: null, held: null, timer: null, muted: '', x: 0, y: 0, shownAt: 0,

  init() {
    this.box = el('div.cut-tip.hidden');
    document.body.append(this.box);
    document.addEventListener('mouseover', (e) => { this.x = e.clientX; this.y = e.clientY; this.over(e.target, e.buttons); }, true);
    document.addEventListener('mousemove', (e) => { this.x = e.clientX; this.y = e.clientY; }, { capture: true, passive: true });
    document.documentElement.addEventListener('mouseleave', () => this.leave());
    // 누르거나 치기 시작하면 치우고, 다른 글자로 옮겨 갈 때까지 다시 띄우지 않는다
    for (const ev of ['mousedown', 'keydown', 'dragstart']) document.addEventListener(ev, () => { this.muted = this.text; this.hide(); }, true);
    document.addEventListener('scroll', () => this.hide(), true); // 멈추면 mouseover 가 다시 온다
    window.addEventListener('blur', () => this.leave());
    window.addEventListener('resize', () => this.hide());
  },

  /** 글자가 잘려 … 가 붙었는지 */
  isCut(n) {
    if (!n.firstChild || !n.clientWidth) return false;
    const s = getComputedStyle(n);
    if (s.textOverflow !== 'ellipsis' || s.overflowX === 'visible' || s.display.includes('flex')) return false;
    if (n.scrollWidth > n.clientWidth) return true;
    const r = document.createRange(); // 1px 이 안 되게 넘친 것은 scrollWidth 로 알 수 없다
    r.selectNodeContents(n);
    return r.getBoundingClientRect().width > n.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth) + 0.1;
  },

  /** 마우스가 있는 곳에서 잘린 글자 찾기. 아이콘이나 빈 자리에 대도 그 칸의 이름이 하나면 그것 */
  find(t) {
    for (let n = t, i = 0; n && n !== document.body && i < 5; n = n.parentElement, i++) {
      if (n.matches('.xterm, .CodeMirror, input, textarea, select')) return null;
      if (this.isCut(n)) return n;
      const cut = [...n.children].slice(0, 12).filter((c) => this.isCut(c));
      if (cut.length === 1) return cut[0];
      if (n.hasAttribute('title')) return null;
    }
    return null;
  },

  over(t, buttons) {
    if (!(t instanceof Element) || buttons) return;
    let n = this.find(t);
    const split = !!n && n.matches('.tt-head'); // 탭 이름은 앞·뒤로 나눠 그린다 (App.numberTabs)
    if (split) n = n.parentElement;
    const text = n ? (split ? n.textContent : n.innerText).trim() : '';
    if (!text) return this.leave();
    if (n === this.at && text === this.text) return;
    if (text !== this.muted) this.muted = '';
    const again = text === this.text && !this.box.classList.contains('hidden'); // 목록이 새로 그려져 같은 글자 위에 그대로
    const soon = again || Date.now() - this.shownAt < 300 || !this.box.classList.contains('hidden');
    this.giveBack();
    clearTimeout(this.timer);
    this.at = n; this.text = text;
    if (this.muted) return this.hide();
    this.owner = t.closest('[title]');
    if (soon) this.show(); else this.timer = setTimeout(() => this.show(), this.WAIT);
  },

  show() {
    const n = this.at;
    if (!n || !n.isConnected) return this.leave();
    // 느린 풍선말이 겹쳐 나오지 않게 title 을 잠시 맡아 둔다 (마우스가 닿을 때 적는 것도 있어 지금 읽는다)
    if (this.owner && this.owner.title) { this.held = this.owner.title; this.owner.title = ''; }
    const s = getComputedStyle(n), r = n.getBoundingClientRect(), b = this.box;
    b.replaceChildren(el('div.cut-text', this.text));
    Object.assign(b.style, { fontFamily: s.fontFamily, fontSize: s.fontSize, fontWeight: s.fontWeight, left: '0', top: '0', minHeight: Math.min(r.height, 40) + 'px' });
    b.classList.remove('hidden');
    const left = r.left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth) - 6;
    this.place(left, r);
    clearInterval(this.watch);
    this.watch = setInterval(() => { if (!this.at || !this.at.isConnected || !this.at.offsetParent) this.look(); }, 150);
    const more = (this.held || '').split('\n').filter((l) => l.trim() && l.trim() !== this.text).join('\n');
    clearTimeout(this.timer);
    if (more) this.timer = setTimeout(() => { b.append(el('div.cut-more', more)); this.place(left, r); }, this.MORE);
  },
  /** 화면 밖으로 나가면 안쪽으로 당긴다 */
  place(left, r) {
    const b = this.box, w = b.offsetWidth, h = b.offsetHeight, one = b.firstChild.offsetHeight;
    b.style.left = Math.max(4, Math.min(left, innerWidth - w - 4)) + 'px';
    b.style.top = Math.max(2, Math.min(r.top + (r.height - Math.max(one, Math.min(r.height, 40) - 2)) / 2 - 1, innerHeight - h - 2)) + 'px';
  },

  /** 보던 줄이 없어짐: 지금 마우스 아래를 다시 본다 */
  look() { const t = document.elementFromPoint(this.x, this.y); if (t) this.over(t, 0); else this.leave(); },
  /** 맡아 둔 title 을 돌려준다. 그사이 새로 적었으면 그대로 둔다 */
  giveBack() { if (this.held && this.owner && this.owner.title === '') this.owner.title = this.held; this.held = null; this.owner = null; },
  hide() {
    clearTimeout(this.timer); clearInterval(this.watch);
    if (!this.box.classList.contains('hidden')) this.shownAt = Date.now();
    this.box.classList.add('hidden');
    this.giveBack();
    if (!this.muted) { this.at = null; this.text = ''; }
  },
  leave() { this.muted = ''; this.hide(); this.at = null; this.text = ''; },
};
CutTip.init();
