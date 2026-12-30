'use strict';
/* 지난 알림: 화면에 잠깐 뜬 오류를 일주일 동안 이 PC 에 적어 두고 다시 보여 준다 */

const Notices = {
  KEEP: 7 * 24 * 3600 * 1000,
  MAX: 500,          // 이보다 많으면 오래된 것부터 뺀다
  MERGE: 10 * 60000, // 같은 오류가 이 안에 또 나면 한 줄에 횟수만 올린다
  list: null, timer: null,

  /** 적어 둔 것 (오래된 것부터): [{ at, first, n, text, where }] */
  all() {
    if (!this.list) { try { this.list = JSON.parse(localStorage.getItem('notices') || '[]'); } catch (_) { this.list = []; } if (!Array.isArray(this.list)) this.list = []; }
    const from = Date.now() - this.KEEP;
    if (this.list.length && this.list[0].at < from) this.list = this.list.filter((x) => x.at >= from);
    return this.list;
  },

  /** 입력이 빠졌다는 안내("명령을 입력하세요.")는 오류가 아니므로 적지 않는다 */
  minor: (t) => t.length < 60 && !/[\n:]/.test(t) && /(넣으세요|여세요|고르세요|선택하세요|입력하세요|누르세요|주세요)\.?( \(.*\))?$/.test(t),

  /** where: 어느 서버의 일인지. 모르면 보고 있던 탭의 서버. same: 이것이 같으면 같은 오류로 센다 (파일 수천 개가 같은 까닭으로 실패할 때) */
  add(text, { where, same = text } = {}) {
    text = String(text).trim().slice(0, 3000);
    if (!text || this.minor(text)) return;
    const p = App.active && App.active.profile;
    if (where === undefined) where = p ? Profiles.who(p) : '';
    const list = this.all(), now = Date.now(), key = [where, same].join('\n').slice(0, 300);
    const i = list.findIndex((x) => x.key === key && now - x.at < this.MERGE);
    const old = i < 0 ? null : list.splice(i, 1)[0];
    list.push({ at: now, n: old ? old.n + 1 : 1, text: old ? old.text : text, where, key });
    if (list.length > this.MAX) list.splice(0, list.length - this.MAX);
    localStorage.setItem('noticesNew', '1');
    this.soon();
    this.mark();
  },

  /** 한꺼번에 수천 개가 와도 한 번만 쓴다 */
  soon() { if (!this.timer) this.timer = setTimeout(() => this.save(), 300); },
  save() {
    clearTimeout(this.timer); this.timer = null;
    try { localStorage.setItem('notices', JSON.stringify(this.all())); } catch (_) {}
  },

  /** 오른쪽 위 🔔: 적힌 것이 있을 때만. 아직 보지 않은 것이 있으면 점 */
  mark() {
    const b = $('#btnNotices'), fresh = localStorage.getItem('noticesNew') === '1', n = this.all().length;
    b.classList.toggle('hidden', !n);
    b.classList.toggle('fresh', fresh && n > 0);
    b.title = `지난 알림 — 일주일 동안 난 오류 ${n}건${fresh ? ' (새 것 있음)' : ''}`;
  },

  line: (x) => `[${fmtDate(x.at)}]${x.where ? ` ${x.where}` : ''}${x.n > 1 ? ` (${x.n}번)` : ''}\n${x.text}`,

  async open() {
    localStorage.removeItem('noticesNew');
    this.mark();
    const find = el('input.input', { placeholder: '알림에서 찾기', spellcheck: false, oninput: () => draw() });
    const box = el('div.ntc-list', { tabIndex: 0 });
    const copy = (t, what) => api.call('clip:write', t).then(() => toast(what, 'ok', 1200));
    const shown = () => { const w = find.value.trim().toLowerCase(); return this.all().filter((x) => !w || `${x.text}\n${x.where}`.toLowerCase().includes(w)).reverse(); };
    const draw = () => {
      let day = '';
      const list = shown();
      box.replaceChildren(...list.flatMap((x) => {
        const [d, t] = fmtDate(x.at).split(' '), head = d === day ? [] : [el('div.ntc-day', d)];
        day = d;
        return [...head, el('div.ntc', el('span.ntc-at', t),
          el('div.ntc-main', x.where || x.n > 1 ? el('div.ntc-where', x.where, x.n > 1 ? el('span.ntc-n', `${x.n}번`) : null) : null, el('div.ntc-text', x.text)),
          el('button.icon-btn.tiny', { type: 'button', title: '이 알림 복사', onclick: () => copy(this.line(x), '복사했습니다.') }, '⧉'))];
      }));
      if (!list.length) box.append(el('div.hint', this.all().length ? '찾는 말이 있는 알림이 없습니다.' : '일주일 동안 난 오류가 없습니다.'));
    };
    draw();
    const v = await modal({
      title: '🔔 지난 알림', width: 720, first: find,
      body: el('div.ntc-view', find, box, el('div.hint', '오류를 일주일 동안 이 PC 에만 적어 둡니다. 같은 오류가 잇달아 나면 한 줄로 묶습니다.')),
      buttons: [
        { label: '모두 지우기', value: 'clear', lose: true },
        { label: '보이는 것 모두 복사', value: 'copy', validate: async () => { const l = shown(); if (l.length) await copy(l.map(this.line).join('\n\n'), `알림 ${l.length}건을 복사했습니다.`); return false; } },
        { label: '닫기', value: null, primary: true },
      ],
    });
    if (v !== 'clear') return;
    this.list = [];
    this.save();
    this.mark();
  },
};
window.addEventListener('pagehide', () => { if (Notices.timer) Notices.save(); });
