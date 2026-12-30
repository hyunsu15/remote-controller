'use strict';
/**
 * 서버가 "비밀번호가 만료되었습니다. 지금 바꾸세요" 하면 그 서버의 비밀번호 목록에 있는 다른 비밀번호로 바꾼다.
 *  - 순서: 목록에서 지금 비밀번호 바로 다음 것부터 한 바퀴 (가장 오래전에 쓴 것부터 쓰는 셈이라, 최근 것을 막는 서버에서도 잘 된다)
 *  - 서버가 받아들이지 않으면 (최근에 쓴 것, 규칙에 안 맞는 것) 그다음 것으로. 다 안 되면 사람에게 맡긴다
 *  - 새 비밀번호는 보내기 전에 먼저 저장해 둔다 (profiles.js beginPwChange): 도중에 끊겨도 다음 접속 때 먼저 써 본다
 */
const pwc = require('./pwchange');

class PwRotate {
  /** connect(프로파일) → 연결 (따로 접속해서 이어 시도할 때) */
  constructor({ store, connect }) {
    Object.assign(this, { store, connect });
    this.refused = new Map(); // 프로파일 id → 서버가 거절한 목록 항목 id 들 (바꾸는 데 성공하면 잊는다)
    this.busy = new Map();    // 프로파일 id → 터미널에서 바꾸는 중 (끝나면 풀리는 Promise)
    this.changed = new Map(); // 프로파일 id → 바꾼 때
    this.times = new Map();   // 프로파일 id → 바꾼 횟수
    this.login = new Map();   // 프로파일 id → 로그인하면서 바꾸는 중 { entry, tried, over, end }
  }

  /** 다음에 쓸 차례대로. 거절당한 것은 뺀다 */
  rest(id, current) {
    const no = this.refused.get(id);
    return this.store.otherPws(id, current).filter((e) => !no || !no.has(e.id));
  }
  refuse(id, e) { if (!this.refused.has(id)) this.refused.set(id, new Set()); this.refused.get(id).add(e.id); }

  /* ---------- 로그인한 뒤 셸이 passwd 를 띄운 경우 ---------- */
  /** → { result: 'ok'|'fail'|'unknown'|'none'|'already', label, tried: [{ label, why }], message } */
  async inShell(t, onStatus) {
    const id = t.profile.id;
    // 같은 서버의 탭 두 개가 함께 만료를 만남: 앞의 것이 바꾸면 뒤의 것은 할 일이 없다
    const times = this.times.get(id);
    while (this.busy.has(id)) await this.busy.get(id);
    // 기다리는 사이에 바뀌었는지는 횟수로 본다 (시각은 PC 시계가 맞춰지면 거꾸로 갈 수 있다)
    if (this.times.get(id) !== times || (this.changed.get(id) || 0) > (t.openedAt || 0)) return { result: 'already', tried: [] };
    let free;
    this.busy.set(id, new Promise((r) => { free = r; }));
    try { return await this._inShell(t, id, onStatus); } finally { this.busy.delete(id); free(); }
  }

  async _inShell(t, id, onStatus) {
    const current = t.password, tried = [];
    if (!current || !this.rest(id, current).length) return { result: 'none', tried };
    // 다시 접속할 때는 지금 비밀번호 하나로만: 다른 후보를 써 보다 계정이 잠기지 않게
    const again = { ...this.store.getFull(id), password: '', candidates: [{ key: 'override', password: current }] };
    let cur = null;
    const start = () => { cur = this.rest(id, current)[0] || null; if (cur) this.store.beginPwChange(id, cur.password, cur.label); return cur && cur.password; };
    const drop = (why) => { tried.push({ label: cur.label, why }); this.refuse(id, cur); this.store.finishPwChange(id, false); cur = null; };
    const more = (why) => { drop(why); return start(); };
    let r;
    try {
      r = await t.changePassword({ current, next: start(), more, onStatus });
      while (r.result === 'fail' && r.stage === 'new') {
        if (cur) drop(r.message);
        const next = start();
        if (!next) break;
        const conn = await this.connect(again);
        try { r = await pwc.changeOnConn(conn, { current, next, more, onStatus, encoding: again.encoding }); } finally { try { conn.end(); } catch (_) {} }
      }
    } catch (e) { r = { result: 'fail', message: e.message }; }
    if (r.result === 'ok') {
      const label = cur.label;
      t.password = cur.password;
      this.store.finishPwChange(id, true);
      this.done(id);
      return { result: 'ok', label, tried };
    }
    if (r.result === 'fail' && cur) this.store.finishPwChange(id, false);
    return { result: r.result, message: r.message, label: cur ? cur.label : '', tried };
  }
  done(id) { this.refused.delete(id); this.changed.set(id, Date.now()); this.times.set(id, (this.times.get(id) || 0) + 1); }

  /* ---------- 로그인하는 도중에 새 비밀번호를 묻는 경우 ---------- */
  /** ask(다음에 쓸 것 { label } | null) → 사람의 답, 또는 { auto: true } (목록에 있는 것으로 하라) */
  async atLogin({ profile, current, again }, ask) {
    const id = profile.id;
    let mine = this.login.get(id);
    if (mine && !again) { // 다른 접속이 바꾸는 중: 끝나기를 기다리고, 이 접속은 새 비밀번호로 다시 하게 한다
      await Promise.race([mine.over, new Promise((r) => setTimeout(r, 20000).unref())]);
      return { error: '다른 창에서 이 서버의 비밀번호를 바꾸고 있습니다. 다시 연결하세요.' };
    }
    const tried = mine ? mine.tried : [];
    if (mine) { tried.push({ label: mine.entry.label, why: '' }); this.refuse(id, mine.entry); this.store.finishPwChange(id, false); this.loginOver(id); }
    const e = this.rest(id, current)[0];
    const ans = await ask(e ? { label: e.label } : null);
    if (!ans || !ans.auto) return ans;
    if (!e) return null;
    mine = { entry: e, tried };
    mine.over = new Promise((r) => { mine.end = r; });
    this.login.set(id, mine);
    this.store.beginPwChange(id, e.password, e.label);
    return { next: e.password, label: e.label, save: true, auto: true, tried };
  }
  loginOver(id) { const m = this.login.get(id); if (m) { this.login.delete(id); m.end(); } return m; }
  /** 바꾸지 못하고 끊김. 새 비밀번호는 남겨 두어 다음 접속 때 먼저 써 보고, 또 물으면 그다음 것으로 */
  loginFailed(id) { const m = this.loginOver(id); if (m) this.refuse(id, m.entry); }
  loginChanged(id) { this.loginOver(id); this.done(id); }
}

module.exports = { PwRotate };
