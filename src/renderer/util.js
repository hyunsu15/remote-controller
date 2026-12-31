'use strict';
/* 공통 유틸: DOM 헬퍼, 모달, 토스트, 컨텍스트 메뉴, 포맷 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 이 앱이 도는 PC. 맥·리눅스에는 드라이브와 \\서버\공유 주소가 없고 경로가 / 로 이어진다 */
const PC = (() => {
  const ua = navigator.userAgent, win = /Windows/.test(ua), mac = /Mac OS/.test(ua);
  return {
    win, mac, os: win ? 'Windows' : mac ? 'macOS' : 'Linux', sep: win ? '\\' : '/',
    files: win ? '탐색기' : mac ? 'Finder' : '파일 관리자',
    /** 같은 폴더인지 견줄 때 쓰는 꼴: 끝의 구분자를 떼고, 대소문자를 가리지 않는 PC 면 소문자로 */
    key(p) { const s = String(p || '').replace(win ? /[\\/]+$/ : /(?!^)\/+$/, ''); return win || mac ? s.toLowerCase() : s; },
  };
})();

/** el('div.cls#id', {attrs/on*}, ...children) */
function el(spec, props, ...kids) {
  const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(spec) || [];
  const node = document.createElement(m[1] || 'div');
  (m[2] || '').replace(/([.#])([\w-]+)/g, (_, t, v) => {
    if (t === '.') node.classList.add(v); else node.id = v;
  });
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'spellcheck') { node.spellcheck = !!v; continue; } // false 도 뜻이 있는 속성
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

/** 목록의 날짜 칸. 칸이 좁으면 올해 것은 연도를, 지난해 것은 시각을 숨긴다 (style.css .d-opt) */
function mtimeCell(ms) {
  const s = fmtDate(ms);
  if (!s) return el('div.fc.c-mtime');
  const now = s.startsWith(new Date().getFullYear() + '-');
  return el('div.fc.c-mtime', { title: s }, now ? [el('span.d-opt', s.slice(0, 5)), s.slice(5)] : [s.slice(0, 10), el('span.d-opt', s.slice(10))]);
}

function fmtDuration(sec) {
  if (!isFinite(sec) || sec < 0) return '';
  sec = Math.round(sec);
  if (sec < 60) return sec + '초';
  if (sec < 3600) return Math.floor(sec / 60) + '분 ' + (sec % 60) + '초';
  return Math.floor(sec / 3600) + '시간 ' + Math.floor((sec % 3600) / 60) + '분';
}

/** 접속 오류를 [우리말, 영어 원문] 으로 나눈다: "연결 거부됨 (…): connect ECONNREFUSED …". 원문이 없으면 두 번째는 '' */
function splitErr(line) {
  const m = /^(.*[가-힣].*?): ([\x20-\x7e]*(?:\bE[A-Z_]{4,}\b|timed? ?out|getaddrinfo)[\x20-\x7e]*)$/i.exec(line);
  return m ? [m[1], m[2]] : [line, ''];
}

/* ---------------- 도움말·설정 검색 ---------------- */
/** 평소에 쓰는 말 → 화면에 적힌 말. 앞부분만 맞아도 된다 (키우 → 키우기, 키우는 …) */
const PLAIN_WORDS = {
  폰트: ['글꼴', '글자'], 글씨: ['글자', '글꼴'], 글자크: ['글자 크기'],
  크게: ['크기'], 작게: ['크기'], 키우: ['크기'], 줄이: ['크기'], 확대: ['크기'], 축소: ['크기'], 배율: ['크기'], 사이즈: ['크기'], 줌: ['크기'],
  다크: ['어두운'], 어둡: ['어두운'], 검은: ['어두운'], 검정: ['어두운'], 야간: ['어두운'], dark: ['어두운'],
  라이트: ['밝은'], 밝게: ['밝은'], 하얀: ['밝은'], 흰: ['밝은'], light: ['밝은'], 모드: ['테마'], 배경: ['테마'], 색: ['테마'],
  패스워드: ['비밀번호'], 비번: ['비밀번호'], 암호: ['비밀번호'], 변경: ['바꾸'], 로그인: ['비밀번호', '연결'], 접속: ['연결'], 재접속: ['다시 연결'], 재연결: ['다시 연결'],
  올리: ['업로드'], 보내: ['업로드'], 내려받: ['다운로드'], 받기: ['다운로드'], 지우: ['삭제'], 지운: ['삭제'], 제거: ['삭제'], 복구: ['되돌리'], 복원: ['되돌리'], 휴지통: ['삭제', '되돌리'], 로그아웃: ['연결 끊기'], 종료: ['연결 끊기'],
  수정: ['편집', '고치'], 검색: ['찾기'], 붙이: ['붙여넣'], 복붙: ['붙여넣'], 깨져: ['깨질'], 깨짐: ['깨질'], 실행취소: ['되돌리기'], 실수: ['되돌리'], 살리: ['되돌리'], 살려: ['되돌리'], 복사하: ['복사'],
  안됨: ['안 될', '실패'], 안돼: ['안 될', '실패'], 안되: ['안 될', '실패'], 안됩: ['안 될', '실패'], 끊겨: ['끊길', '끊기', '끊겨'], 끊어: ['끊길', '끊기'], 끊김: ['끊길', '끊기'], 핫키: ['단축키'],
};
/** 찾는 말을 낱말로. "복사하는 법" 의 "법" 처럼 뜻이 없는 말은 다른 말이 있으면 뺀다 */
function searchWords(text) {
  const all = text.toLowerCase().split(/\s+/).filter(Boolean), some = all.filter((w) => !/^(방법|법|하는|어떻게|왜|좀|하기|안|못)$/.test(w));
  return some.length ? some : all;
}
/** 소문자로 바꾼 text 에 친 말 w 가 (비슷한 말까지 쳐서) 있는지. "글자를" 처럼 조사가 붙어도 찾는다 */
function hasWord(text, w) {
  const bare = w.length > 2 ? w.replace(/(에서|[을를이가은는도로에])$/, '') : w;
  if (text.includes(w) || text.includes(bare)) return true;
  return Object.entries(PLAIN_WORDS).some(([k, to]) => w.startsWith(k) && to.some((x) => text.includes(x)));
}

/* ---------------- 토스트 ---------------- */
/** 늘 전송 줄(과 보이는 배포 진행 상황) 위에: "같은 이름이 있으면" 이나 오류 줄의 ⟳, 되돌리기 버튼을 가리지 않게 */
function placeToasts() {
  const box = $('#toasts'), h = box.offsetHeight || 50, left = window.innerWidth - 16 - (box.offsetWidth || 460), H = window.innerHeight;
  let at = [$('#xferPanel'), ...$$('.dep-panel')].reduce((n, x) => n + x.offsetHeight, 0) + 10;
  // 떠 있는 창: 그 아래에 자리가 있으면 거기, 없으면 창의 버튼을 가리지 않게 맨 위로
  const top = $$('#modalRoot .modal').pop(), m = top && top.getBoundingClientRect();
  document.body.classList.toggle('toast-up', !!m && m.right > left && H - m.bottom < h + 16);
  if (m) at = 10;
  // 화면 아래쪽에 붙은 버튼 줄 (스크립트의 실행·저장·삭제)
  else for (const r of $$('.tabview.active .sc-actions').map((x) => x.getBoundingClientRect())) if (r.height && r.bottom > H - at - h && r.top < H - at) at = H - r.top + 8;
  document.body.style.setProperty('--toast-bottom', at + 'px');
}

/**
 * 오류는 읽을 시간이 있게 적어도 8초 보이고, 마우스를 올려 두면 그대로 있다. 복사하거나 바로 닫을 수 있고 지난 알림(notices.js)에 남는다.
 * noted: 지난 알림에 이미 적은 오류 (전송 실패는 파일마다 적는다)
 * 오류의 ⧉ ✕ 는 글자가 아니라 CSS 로 그린다 (알림의 글에 섞이지 않게)
 */
function toast(text, type = 'info', ms, noted) {
  const err = type === 'error', t = el('div.toast.' + type, { role: err ? 'alert' : 'status' }, text);
  ms = err ? Math.max(ms || 0, 8000) : ms || 3500;
  let timer;
  const leave = (after) => { clearTimeout(timer); timer = setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, after); };
  if (err) {
    const c = t.cloneNode(true);
    $$('.toast-btns', c).forEach((x) => x.remove());
    const said = c.textContent;
    if (!noted) Notices.add(said);
    // 같은 오류가 겹겹이 쌓이지 않게
    const old = $$('#toasts > .toast.error');
    old.filter((x) => x.said === said).forEach((x) => x.remove());
    if (old.length > 4) old[0].remove();
    t.said = said;
    t.append(el('span.toast-tools',
      el('button.t-copy', { type: 'button', title: '오류 내용 복사', 'aria-label': '오류 내용 복사', onclick: () => api.call('clip:write', said).then(() => toast('복사했습니다.', 'ok', 1200)) }),
      el('button.t-close', { type: 'button', title: '닫기 (지난 알림 🔔 에 남습니다)', 'aria-label': '닫기', onclick: () => t.remove() })));
    t.addEventListener('mouseenter', () => { clearTimeout(timer); t.classList.remove('out'); });
    t.addEventListener('mouseleave', () => leave(3000));
  }
  $('#toasts').append(t);
  placeToasts();
  leave(ms);
  t.leave = leave;
  return t;
}

/** 버튼이 하나 붙은 알림: 방금 한 일을 되돌릴 때 */
function toastAct(text, label, fn, type = 'ok', ms = 10000) {
  return toastActs(text, [[label, fn]], type, ms);
}
/** 버튼이 여럿인 알림. acts: [[이름, 할 일, keep]]. keep: 눌러도 나머지 버튼은 남겨 둔다 */
function toastActs(text, acts, type = 'ok', ms = 10000, noted) {
  const t = toast([text, el('div.toast-btns', acts.map(([label, fn, keep]) => el('button.btn.small', { type: 'button', onclick: (e) => { if (keep) { e.currentTarget.remove(); t.leave(ms); } else t.remove(); fn(); } }, label)))], type, ms, noted);
  return t;
}

/** 어느 서버인지: 서버 색 띠와 이름, 주소 */
function serverTag(p) {
  const who = Profiles.who(p), i = who.indexOf(' · ');
  return el('div.srv-tag', { title: '이 서버에서 하는 일입니다' }, el('span.dot', { style: { background: p.color || '#5b8def' } }),
    el('b', i < 0 ? who : who.slice(0, i)), i < 0 ? null : el('span.muted', who.slice(i + 3)));
}

/* ---------------- 모달 ---------------- */
/**
 * modal({title, body: Node, buttons:[{label, value, primary, danger}], width, onOpen})
 * → Promise<value>  (Esc/배경 클릭 → null)
 * 버튼에 validate: () => bool|Promise<bool> 가 있으면 false 일 때 닫지 않음
 * first: 처음 초점을 둘 입력칸 (없으면 맨 앞 칸)
 * sticky: 바깥을 눌러도 닫지 않음 (Esc 는 닫힘)
 * server: 서버 정보. 제목 아래에 어느 서버의 일인지 보여 준다 (서버를 바꾸는 창은 모두)
 * dirty: () => bool. true 면 Esc·바깥 클릭으로 닫기 전에 입력한 내용을 버릴지 묻는다
 * 버튼에 lose: true 가 있으면 빨간 글씨 (여러 선택지 가운데 내용을 잃는 것)
 * 버튼에 focus: true 가 있으면 처음 초점을 그 버튼에. 입력칸도 기본 버튼도 없으면(삭제 확인 등) 첫 버튼(취소)에
 */
function modal({ title, body, buttons = [{ label: '확인', value: true, primary: true }], width = 440, onOpen, dismissable = true, sticky = false, dirty, server, first: firstEl }) {
  return new Promise((resolve) => {
    const root = $('#modalRoot');
    const prevFocus = document.activeElement;
    const close = (v) => {
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
      if (prevFocus && prevFocus.focus) try { prevFocus.focus(); } catch (_) {}
      resolve(v);
    };
    /** Esc · 바깥 클릭 */
    const dismiss = async () => {
      if (dirty && dirty() && !(await confirmBox('입력한 내용 버리기', '아직 저장하지 않은 내용이 있습니다. 버리고 닫을까요?', { ok: '버리고 닫기', cancel: '계속 입력', danger: true }))) return;
      close(null);
    };
    const btnRow = el('div.modal-btns');
    for (const b of buttons) {
      btnRow.append(el('button.btn' + (b.primary ? '.primary' : '') + (b.danger ? '.danger' : '') + (b.lose ? '.danger-text' : ''), {
        title: b.title || '',
        type: 'button',
        onclick: async () => {
          if (b.validate && !(await b.validate())) return;
          close(typeof b.value === 'function' ? b.value() : b.value);
        },
      }, b.label));
    }
    const box = el('div.modal', { style: { width: width + 'px' } },
      el('div.modal-title', title || ''),
      server ? serverTag(server) : null,
      el('div.modal-body', body || ''),
      btnRow);
    const back = el('div.modal-back', {
      onmousedown: (e) => { if (e.target === back && dismissable && !sticky) { e.preventDefault(); dismiss(); } },
    }, box);
    const onKey = (e) => {
      if (root.lastElementChild !== back) return; // 위에 다른 창이 떠 있으면 그 창이 처리
      // 창 뒤(파일 목록·터미널)에 남은 초점으로 키가 들어가지 않게
      const t = e.target;
      if (e.key !== 'Escape' && t instanceof Element && t !== document.body && !back.contains(t) && !t.closest('#ctxMenu')) {
        e.preventDefault(); e.stopPropagation();
        const to = home();
        if (to) to.focus();
        return;
      }
      if (t.modalKey && t.modalKey(e)) return; // 창의 Enter(기본 버튼)·Esc(닫기) 대신 그 칸이 처리
      if (e.key === 'Escape' && dismissable) { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      if (e.key === 'Enter' && !e.isComposing && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'SELECT' && e.target.tagName !== 'BUTTON') {
        const prim = buttons.findIndex((b) => b.primary);
        if (prim >= 0) { e.preventDefault(); btnRow.children[prim].click(); }
      }
    };
    // 창이 떠 있는 동안 뒤에서 열리던 터미널이 초점을 가져가면 되돌린다 (비밀번호가 다른 곳에 입력되지 않게)
    let last = null;
    const onFocus = (e) => {
      if (root.lastElementChild !== back) return;
      if (back.contains(e.target)) { last = e.target; return; }
      if (e.target.closest && e.target.closest('#ctxMenu')) return;
      const to = last && last.isConnected ? last : home();
      if (to) to.focus();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    root.append(back);
    const first = firstEl || box.querySelector('input,textarea,select');
    const focusBtn = btnRow.children[buttons.findIndex((b) => b.focus)];
    /** 처음 초점 자리 */
    const home = () => focusBtn || first || btnRow.querySelector('.primary') || btnRow.firstElementChild;
    setTimeout(() => { const to = home(); if (!to) return; to.focus(); if (to === first && first.select) first.select(); }, 0);
    onOpen && onOpen(box, close);
  });
}

/** 파일 경로 복사 (여러 개면 한 줄에 하나씩) */
async function copyPaths(...paths) {
  await api.call('clip:write', paths.join('\n'));
  toast(paths.length > 1 ? `경로 ${paths.length}개를 복사했습니다.` : '경로를 복사했습니다.', 'info', 1200);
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

/** 창의 글에서 잃는 것을 말하는 부분만 눈에 띄게: `… ${hot('되돌릴 수 없습니다')}.` → rich() 가 그린다 */
const hot = (s) => `\x01${s}\x02`;
const rich = (text) => (typeof text !== 'string' ? text : text.split(/\x01([^\x02]*)\x02/).map((s, i) => (i % 2 ? el('b.hot', s) : s)));

/** danger: Enter 를 눌러도 실행되지 않고(초점은 취소), 버튼을 직접 골라야 한다. careful: 빨갛지는 않지만 초점은 취소 */
function confirmBox(title, text, { ok = '확인', cancel = '취소', danger = false, careful = false, server } = {}) {
  return modal({
    title, server,
    body: el('div.pre', rich(text)),
    buttons: [{ label: cancel, value: false, focus: careful }, { label: ok, value: true, primary: !danger, danger }],
  }).then((v) => !!v);
}

function alertBox(title, text) {
  return modal({ title, body: el('div.pre', text), buttons: [{ label: '확인', value: true, primary: true }] });
}

/**
 * 잘못 입력한 칸 바로 아래에 이유를 보이고 그 칸으로 옮긴다. 고쳐 쓰기 시작하면 사라진다.
 * 반환 false (validate 에서 그대로 return)
 */
function fieldError(input, msg) {
  const box = input.closest('.form-input') || input.closest('.pw-field') || input;
  const host = box.classList.contains('form-input') ? box : box.parentNode;
  $$('.field-err', host).forEach((x) => x.remove());
  const note = el('div.field-err', { role: 'alert' }, msg);
  // 같은 줄(호스트·포트 등)의 바로 아래, 설명글보다 위
  const line = host === box ? [...box.children].find((c) => c.contains(input)) || input : box;
  line.after(note);
  input.classList.add('invalid');
  input.setAttribute('aria-invalid', 'true');
  const clear = () => { note.remove(); input.classList.remove('invalid'); input.removeAttribute('aria-invalid'); };
  input.addEventListener('input', clear, { once: true });
  input.focus();
  note.scrollIntoView({ block: 'nearest' });
  return false;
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

/** 항목에 sub: [항목…] 을 주면 마우스를 올리거나 누를 때 옆으로 펼쳐지는 하위 메뉴가 된다 (한 단계) */
/** 방금 쓴 것이 키보드인지. 키보드로 연 메뉴는 첫 항목을 골라 둔 채로 연다 */
let byKeyboard = false, menuKeyed = false; // menuKeyed: 메뉴 키(또는 Shift+F10)로 여는 우클릭 메뉴
window.addEventListener('keydown', (e) => { byKeyboard = true; menuKeyed = e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'); }, true);
window.addEventListener('pointerdown', () => { byKeyboard = menuKeyed = false; }, true);

/** 키로 고른 줄. 초점은 옮기지 않는다 (편집기·터미널이 초점을 잃지 않아야 붙여넣기 등이 제자리에 된다) */
function menuPick(row) {
  $$('#ctxMenu .cur').forEach((r) => r.classList.remove('cur'));
  if (!row) return;
  row.classList.add('cur');
  row.scrollIntoView({ block: 'nearest' });
}
function menuKey(e) {
  const m = $('#ctxMenu'), cur = $('.cur', m), sub = $('.ctx-sub', m), inSub = !!cur && !!sub && sub.contains(cur);
  const rows = (box) => [...box.children].filter((r) => r.matches('.ctx-item:not(.disabled):not(.header)'));
  const list = rows(inSub ? sub : m), i = list.indexOf(cur), n = list.length;
  switch (e.key) {
    case 'ArrowDown': menuPick(list[(i + 1) % n]); break;
    case 'ArrowUp': menuPick(list[i < 0 ? n - 1 : (i - 1 + n) % n]); break;
    case 'Home': menuPick(list[0]); break;
    case 'End': menuPick(list[n - 1]); break;
    case 'ArrowRight': if (cur && !inSub && cur.openSub) { cur.openSub(); menuPick(rows($('.ctx-sub', m))[0]); } break;
    case 'ArrowLeft': if (inSub) { const from = $('.ctx-item.open', m); m.closeSub(); menuPick(from); } break;
    case 'Enter': case ' ':
      if (e.repeat || !cur) break; // 메뉴를 연 Enter 를 누르고 있는 것으로 실행되지 않게
      if (cur.openSub) { cur.openSub(); menuPick(rows($('.ctx-sub', m))[0]); } else cur.click();
      break;
    case 'Tab': hideMenu(); break;
    default: return false;
  }
  return true;
}

function showMenu(x, y, items) {
  const m = $('#ctxMenu');
  m.innerHTML = '';
  m.setAttribute('role', 'menu');
  let timer = null;
  const closeSub = m.closeSub = () => { clearTimeout(timer); $$('.ctx-sub', m).forEach((s) => s.remove()); $$('.ctx-item.open', m).forEach((r) => r.classList.remove('open')); };
  const openSub = (row, sub) => {
    if (row.classList.contains('open')) return;
    closeSub();
    row.classList.add('open');
    const box = el('div.ctx.ctx-sub', { role: 'menu' });
    fill(box, sub, false);
    m.append(box);
    const r = row.getBoundingClientRect(), b = box.getBoundingClientRect(), mr = m.getBoundingClientRect();
    const left = mr.right - 2 + b.width <= window.innerWidth - 4 ? mr.right - 2 : Math.max(4, mr.left - b.width + 2);
    box.style.left = left + 'px';
    box.style.top = Math.max(4, Math.min(r.top - 5, window.innerHeight - b.height - 4)) + 'px';
  };
  const fill = (box, list, top) => {
    for (const it of list) {
      if (!it) continue;
      if (it === '-') { box.append(el('div.ctx-sep')); continue; }
      if (it.header) { box.append(el('div.ctx-item.header', it.label)); continue; }
      const row = el('div.ctx-item' + (it.disabled ? '.disabled' : '') + (it.danger ? '.danger' : '') + (it.sub ? '.has-sub' : ''), {
        role: 'menuitem', 'aria-disabled': it.disabled ? 'true' : null, 'aria-haspopup': it.sub ? 'menu' : null,
        onclick: () => { if (it.disabled) return; if (it.sub) return openSub(row, it.sub); hideMenu(); it.action(); },
      }, el('span', it.label), it.sub ? el('span.ctx-key', '▸') : it.key ? el('span.ctx-key', it.key) : null);
      if (it.sub && !it.disabled) row.openSub = () => openSub(row, it.sub);
      row.addEventListener('mouseenter', () => menuPick(null));
      if (top) row.addEventListener('mouseenter', () => { clearTimeout(timer); timer = setTimeout(() => (it.sub && !it.disabled ? openSub(row, it.sub) : closeSub()), 120); });
      box.append(row);
    }
    if (!top) box.addEventListener('mouseenter', () => clearTimeout(timer));
  };
  fill(m, items, true);
  m.classList.remove('hidden');
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, window.innerWidth - r.width - 4) + 'px';
  m.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
  if (byKeyboard) menuPick($('.ctx-item:not(.disabled):not(.header)', m));
}
function hideMenu() { $('#ctxMenu').classList.add('hidden'); }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctxMenu')) hideMenu(); });
window.addEventListener('blur', hideMenu);
document.addEventListener('keydown', (e) => {
  if ($('#ctxMenu').classList.contains('hidden') || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === 'Escape') hideMenu(); else if (!menuKey(e)) return;
  e.preventDefault(); e.stopImmediatePropagation(); // 메뉴만 움직이고 뒤의 창·터미널에는 넘기지 않음
}, true);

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
    onchange: () => { onchange(s.value); s.sync(); },
  }, autoOpt, State.encodings.map((e) => el('option', { value: e.id }, e.label)));
  s.value = value || 'auto';
  let found = null;
  s.sync = () => { if (s.wrap) s.wrap.classList.toggle('hidden', !s.always && s.value === 'auto' && (!found || found === 'utf8')); };
  s.setDetected = (d) => { found = d; autoOpt.textContent = d === 'mixed' ? '자동 (UTF-8 · EUC-KR 섞임)' : d ? `자동 (${encLabel(d).replace(' (MS949)', '')})` : '자동 감지'; s.sync(); };
  /** ⋯ 더보기 에 넣는 항목 */
  s.menuItem = () => ({
    label: `한글 인코딩: ${s.selectedOptions[0].textContent}`,
    sub: [...s.options].map((o) => ({ label: (o.selected ? '● ' : '○ ') + o.textContent, action: () => { s.value = o.value; onchange(o.value); s.sync(); } })),
  });
  return s;
}

/** 이름을 붙인 인코딩 선택칸. 평소에는 숨기고(⋯ 더보기에서 고름), 직접 골랐거나 자동으로 EUC-KR 로 바뀌었을 때만 보인다 */
function labeledEnc(sel) { sel.wrap = el('label.enc-wrap', { title: sel.title }, '한글 인코딩', sel); sel.sync(); return sel.wrap; }

/** 툴바 끝의 [⋯ 파일 더보기] · [⋯ 터미널 더보기]. items(): showMenu 항목 */
function moreBtn(what, items) {
  return el('button.btn.small.more-btn', { type: 'button', title: `${what}에서 할 수 있는 다른 일`, onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, tidyMenu(items(e.currentTarget))); } }, `⋯ ${what} 더보기`);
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
 * quiet: 끊겼을 때만 보임 (평소에는 ⋯ 더보기에서)
 */
function reconnectBtn(onClick, compact, quiet) {
  const b = el('button.btn.small.reconnect', { type: 'button', onclick: onClick });
  b.setState = (st) => {
    const closed = st === 'closed';
    b.classList.toggle('attention', closed);
    b.classList.toggle('hidden', !!quiet && !closed);
    b.textContent = compact && !closed ? '⟳' : '⟳ 다시 연결';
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
    this.cancelBtn = el('button.btn.small.hidden', { type: 'button', title: '이번 자동 연결을 멈춥니다', onclick: () => this.stop(true) }, '자동 연결 취소');
  }
  /** 보고 있지 않아도 바로 다시 연결할지: 로그에서 글자를 지켜보는 탭, 이 서버의 파일을 편집기에서 고치는 중 */
  get visible() { return !!this.tab.keepAwake || this.editing || !!this.tab.el && this.tab.el.isConnected && this.tab.el.offsetParent !== null; }
  get editing() { const a = App.active; return !!a && a.kind === 'edit' && this.tab instanceof FilesTab && a.profile.id === this.tab.profile.id; }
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

/** 화면에 보일 때: "인증 실패" → 쉬운 말 (판단은 원래 문구로 한다) */
const plainAuth = (msg) => String(msg || '').replace(/(?:인증|로그인) 실패(?=:|$|\n)/g, '로그인하지 못했습니다');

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
