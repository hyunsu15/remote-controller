'use strict';
/* 공통 유틸: DOM 헬퍼, 모달, 토스트, 컨텍스트 메뉴, 포맷 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** el('div.cls#id', {attrs/on*}, ...children) */
function el(spec, props, ...kids) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(spec) || [];
  const node = document.createElement(m[1] || 'div');
  (m[2] || '').replace(/([.#])([\w-]+)/g, (_, t, v) => {
    if (t === '.') node.classList.add(v); else node.id = v;
  });
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function fmtSize(n) {
  if (n == null || isNaN(n)) return '';
  if (n < 1024) return Math.round(n) + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0) + ' ' + u[i];
}

function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtDuration(sec) {
  if (!isFinite(sec) || sec < 0) return '';
  sec = Math.round(sec);
  if (sec < 60) return sec + '초';
  if (sec < 3600) return Math.floor(sec / 60) + '분 ' + (sec % 60) + '초';
  return Math.floor(sec / 3600) + '시간 ' + Math.floor((sec % 3600) / 60) + '분';
}

/* ---------------- 토스트 ---------------- */
function toast(text, type = 'info', ms = 3500) {
  const t = el('div.toast.' + type, text);
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

/* ---------------- 모달 ---------------- */
/**
 * modal({title, body: Node, buttons:[{label, value, primary, danger}], width, onOpen})
 * → Promise<value>  (Esc/배경 클릭 → null)
 * 버튼에 validate: () => bool|Promise<bool> 가 있으면 false 일 때 닫지 않음
 */
function modal({ title, body, buttons = [{ label: '확인', value: true, primary: true }], width = 440, onOpen, dismissable = true }) {
  return new Promise((resolve) => {
    const root = $('#modalRoot');
    const prevFocus = document.activeElement;
    const close = (v) => {
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      if (prevFocus && prevFocus.focus) try { prevFocus.focus(); } catch (_) {}
      resolve(v);
    };
    const btnRow = el('div.modal-btns');
    for (const b of buttons) {
      btnRow.append(el('button.btn' + (b.primary ? '.primary' : '') + (b.danger ? '.danger' : ''), {
        type: 'button',
        onclick: async () => {
          if (b.validate && !(await b.validate())) return;
          close(typeof b.value === 'function' ? b.value() : b.value);
        },
      }, b.label));
    }
    const box = el('div.modal', { style: { width: width + 'px' } },
      el('div.modal-title', title || ''),
      el('div.modal-body', body || ''),
      btnRow);
    const back = el('div.modal-back', {
      onmousedown: (e) => { if (e.target === back && dismissable) close(null); },
    }, box);
    const onKey = (e) => {
      if (root.lastElementChild !== back) return; // 위에 다른 창이 떠 있으면 그 창이 처리
      if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(null); }
      if (e.key === 'Enter' && !e.isComposing && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'SELECT' && e.target.tagName !== 'BUTTON') {
        const prim = buttons.findIndex((b) => b.primary);
        if (prim >= 0) { e.preventDefault(); btnRow.children[prim].click(); }
      }
    };
    document.addEventListener('keydown', onKey, true);
    root.append(back);
    const first = box.querySelector('input,textarea,select');
    setTimeout(() => { if (first) { first.focus(); if (first.select) first.select(); } else btnRow.lastChild && btnRow.querySelector('.primary')?.focus(); }, 0);
    onOpen && onOpen(box, close);
  });
}

async function promptText(title, label, value = '', opts = {}) {
  const input = el('input.input', { type: opts.password ? 'password' : 'text', value });
  const v = await modal({
    title,
    body: el('div', label ? el('div.field-label', label) : null, input, opts.hint ? el('div.hint', opts.hint) : null),
    buttons: [{ label: '취소', value: null }, { label: opts.ok || '확인', value: () => input.value, primary: true }],
  });
  return v;
}

function confirmBox(title, text, { ok = '확인', danger = false } = {}) {
  return modal({
    title,
    body: el('div.pre', text),
    buttons: [{ label: '취소', value: false }, { label: ok, value: true, primary: !danger, danger }],
  }).then((v) => !!v);
}

function alertBox(title, text) {
  return modal({ title, body: el('div.pre', text), buttons: [{ label: '확인', value: true, primary: true }] });
}

/* ---------------- 컨텍스트 메뉴 ---------------- */
/**
 * 비밀번호 입력칸 + 👁 보기/숨기기 버튼 (토글)
 * opts.reveal: 칸이 비어 있을 때 저장된 값을 가져오는 async 함수 (저장된 비밀번호 보기)
 * 반환된 요소의 .setShown(bool) 로 바깥에서 보이기/숨기기 가능
 */
function pwField(input, opts = {}) {
  const eye = el('button.icon-btn.tiny', { type: 'button', title: opts.reveal ? '저장된 비밀번호 보기 / 숨기기' : '비밀번호 보기 / 숨기기', tabIndex: -1 }, '👁');
  const wrap = el('div.inline.pw-field', input, eye, opts.extra || null);
  wrap.setShown = async (show) => {
    if (show && !input.value && opts.reveal) {
      try { const v = await opts.reveal(); if (v) { input.value = v; input.dispatchEvent(new Event('input')); } } catch (e) { toast(e.message, 'error'); }
    }
    input.type = show ? 'text' : 'password';
    eye.textContent = show ? '🙈' : '👁';
  };
  wrap.isShown = () => input.type === 'text';
  eye.addEventListener('click', async () => {
    await wrap.setShown(input.type === 'password');
    if (opts.onToggle) opts.onToggle(wrap.isShown());
    input.focus();
  });
  return wrap;
}

function showMenu(x, y, items) {
  const m = $('#ctxMenu');
  m.innerHTML = '';
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { m.append(el('div.ctx-sep')); continue; }
    if (it.header) { m.append(el('div.ctx-item.header', it.label)); continue; }
    m.append(el('div.ctx-item' + (it.disabled ? '.disabled' : '') + (it.danger ? '.danger' : ''), {
      onclick: () => { if (it.disabled) return; hideMenu(); it.action(); },
    }, el('span', it.label), it.key ? el('span.ctx-key', it.key) : null));
  }
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, window.innerWidth - r.width - 4) + 'px';
  m.style.top = Math.min(y, window.innerHeight - r.height - 4) + 'px';
}
function hideMenu() { $('#ctxMenu').classList.add('hidden'); }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctxMenu')) hideMenu(); });
window.addEventListener('blur', hideMenu);

/* 공용 상태 */
const State = {
  info: null,
  profiles: [],
  encodings: [],
};

const encLabel = (id) => (id === 'auto' ? '자동 감지' : (State.encodings.find((x) => x.id === id) || { label: String(id).toUpperCase() }).label);

/** 인코딩 선택칸 (맨 위 "자동 감지"). s.setDetected(enc) 로 자동이 고른 값을 표시 */
function encodingSelect(value, onchange) {
  const autoOpt = el('option', { value: 'auto' }, '자동 감지');
  const s = el('select.enc-select', {
    title: '문자 인코딩 — "자동 감지"는 한글이 깨져 보이면 EUC-KR(CP949)로 알아서 바꿉니다. 직접 고르면 그 값으로 고정됩니다.',
    onchange: () => onchange(s.value),
  }, autoOpt, State.encodings.map((e) => el('option', { value: e.id }, e.label)));
  s.value = value || 'auto';
  s.setDetected = (d) => { autoOpt.textContent = d ? `자동 (${encLabel(d).replace(' (MS949)', '')})` : '자동 감지'; };
  return s;
}

/** 이름을 붙인 인코딩 선택칸 */
function labeledEnc(sel) { return el('label.enc-wrap', { title: sel.title }, '한글 인코딩', sel); }

/** 툴바 끝의 [⋯ 더보기]. items(): showMenu 항목 */
function moreBtn(items) {
  return el('button.btn.small.more-btn', { type: 'button', title: '더보기', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, tidyMenu(items(e.currentTarget))); } }, '⋯ 더보기');
}
/** 빈 항목과 겹치는 구분선 정리 */
function tidyMenu(items) {
  const a = items.filter(Boolean).filter((x, i, l) => !(x === '-' && (i === 0 || l[i - 1] === '-')));
  while (a[a.length - 1] === '-') a.pop();
  return a;
}

/**
 * 재연결 버튼 (터미널·파일 툴바의 상태 표시 바로 옆). 끊기면 눈에 띄게 바뀐다.
 * btn.setState('open'|'connecting'|'closed')
 */
function reconnectBtn(onClick, compact) {
  const b = el('button.btn.small.reconnect', { type: 'button', onclick: onClick });
  b.setState = (st) => {
    const closed = st === 'closed';
    b.classList.toggle('attention', closed);
    b.textContent = closed ? '⟳ 다시 연결' : (compact ? '⟳' : '⟳ 재연결');
    b.title = `${closed ? '다시 연결' : '연결을 끊고 다시 연결'} (${Keys.label('app.reconnect')})`;
  };
  b.setState('connecting');
  return b;
}

/**
 * 끊기면 자동 재연결. 보이는 탭은 3초→10초→30초→60초 간격으로 다시 시도하고,
 * 안 보이는 탭은 그 탭을 열 때 연결한다 (탭 여러 개가 한꺼번에 붙지 않게).
 * tab: { el, reconnect(auto) }, onTick({left} | {hidden} | {cancelled})
 */
const RETRY_DELAYS = [3, 10, 30, 60];
class AutoReconnect {
  constructor(tab, onTick) {
    this.tab = tab;
    this.onTick = onTick;
    this.n = 0;
    this.timer = null;
    this.tick = null;
    this.pending = false;
    this.cancelBtn = el('button.btn.small.hidden', { type: 'button', title: '이번 자동 재연결을 멈춥니다', onclick: () => this.stop(true) }, '자동 연결 취소');
  }
  get visible() { return !!this.tab.el && this.tab.el.isConnected && this.tab.el.offsetParent !== null; }
  clear() { clearTimeout(this.timer); clearInterval(this.tick); this.timer = this.tick = null; }
  /** byUser: 사용자가 취소 */
  stop(byUser) {
    const was = this.pending;
    this.clear();
    this.pending = false;
    this.cancelBtn.classList.add('hidden');
    if (byUser && was) this.onTick({ cancelled: true });
  }
  /** 연결 성공 */
  reset() { this.stop(); this.n = 0; }
  /** 끊김/재연결 실패 뒤. 반환: 기다릴 초 | -1(탭을 열 때) | 0(재시도 안 함) */
  start() {
    this.clear();
    if (!Settings.get('autoReconnect') || this.n >= RETRY_DELAYS.length) { this.stop(); return 0; }
    this.pending = true;
    this.cancelBtn.classList.remove('hidden');
    if (!this.visible) { this.onTick({ hidden: true }); return -1; }
    const wait = RETRY_DELAYS[this.n++];
    let left = wait;
    this.onTick({ left });
    this.tick = setInterval(() => { if (--left > 0) this.onTick({ left }); }, 1000);
    this.timer = setTimeout(() => this.fire(), wait * 1000);
    return wait;
  }
  fire() { this.stop(); this.tab.reconnect(true); }
  /** 탭이 보이게 됐을 때: 기다리던 재연결을 바로 */
  onShow() { if (this.pending && !this.timer) this.fire(); }
}
const isAuthError = (msg) => /인증 실패|로그인 실패|인증에 실패|비밀번호가 틀/.test(msg || '');

/** 수평/수직 분할 바 드래그 */
function makeSplitter(handle, { onMove, cursor }) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY };
    document.body.style.cursor = typeof cursor === 'function' ? cursor() : cursor;
    document.body.classList.add('dragging');
    const move = (ev) => onMove(ev.clientX - start.x, ev.clientY - start.y, ev);
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      document.body.classList.remove('dragging');
      window.dispatchEvent(new Event('resize'));
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    handle._start = true;
  });
}

/**
 * 위/아래로 붙은 두 영역의 자리 바꾸기: handle(툴바)을 끌어 container 의 위쪽/아래쪽 절반에 놓으면 onDrop('top'|'bottom').
 * 버튼·입력칸을 누른 것은 무시. canDrag() 가 false 면 끌기 안 함.
 */
function makeDockDrag(handle, container, onDrop, canDrag) {
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button, select, input, textarea, a')) return;
    if (canDrag && !canDrag()) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    let ghost = null, zone = null;
    const move = (ev) => {
      if (!ghost) {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 6) return;
        ghost = el('div.dock-ghost');
        container.append(ghost);
        document.body.classList.add('dragging');
        document.body.style.cursor = 'grabbing';
      }
      const r = container.getBoundingClientRect();
      zone = ev.clientY < r.top + r.height / 2 ? 'top' : 'bottom';
      ghost.className = 'dock-ghost ' + zone;
      ghost.textContent = zone === 'top' ? '여기에 놓으면 위로' : '여기에 놓으면 아래로';
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      if (!ghost) return;
      ghost.remove();
      document.body.classList.remove('dragging');
      document.body.style.cursor = '';
      onDrop(zone);
      window.dispatchEvent(new Event('resize'));
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}
