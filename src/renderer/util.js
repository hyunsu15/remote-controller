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

function encodingSelect(value, onchange) {
  const s = el('select.enc-select', { title: '문자 인코딩', onchange: () => onchange(s.value) },
    State.encodings.map((e) => el('option', { value: e.id }, e.label)));
  s.value = value || 'utf8';
  return s;
}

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
