'use strict';
/**
 * 서버 비밀번호 변경 화면.
 *  - 서버가 비밀번호를 바꾸라고 하면, 비밀번호 목록에 있는 다른 것으로 알아서 바꾼다 (설정 autoPw, main/pwrotate.js). 목록에 쓸 것이 없으면 아래처럼 묻는다
 *  - 로그인하자마자 서버가 "비밀번호가 만료되었습니다" → 변경 창 → 터미널에 떠 있는 passwd 에 자동 응답
 *  - 로그인(인증) 도중 서버가 새 비밀번호를 물음 → 같은 창으로 물어 답함
 *  - 프로파일·터미널 메뉴의 "🔑 비밀번호 변경…" → 따로 접속해서 passwd 실행
 *  - 사용자가 직접 passwd 로 바꾼 것이 보이면 → 새 비밀번호를 목록에 넣을지 물어봄
 * 새 비밀번호는 서버에 보내기 전에 먼저 저장해 두고(도중에 끊겨도 잃지 않게), 성공하면 비밀번호 목록 맨 앞으로 옮긴다.
 */
const PW_SETTINGS = ['autoPw'];

const PwChange = {
  defaultLabel() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')} 변경`;
  },

  /** 읽기 쉬운 문자로 비밀번호 생성 (헷갈리는 0 O 1 l I 제외, 종류마다 최소 하나) */
  generate(len = 14, special = true) {
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789'];
    if (special) sets.push('!@#$%^*-_=+?');
    const all = sets.join('');
    const rnd = (n) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
    const out = sets.map((s) => s[rnd(s.length)]);
    while (out.length < len) out.push(all[rnd(all.length)]);
    for (let i = out.length - 1; i > 0; i--) { const j = rnd(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    return out.join('');
  },

  strength(pw) {
    if (!pw) return { text: '', cls: '' };
    const kinds = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
    if (pw.length >= 12 && kinds >= 3) return { text: '강함', cls: 'ok' };
    if (pw.length >= 8 && kinds >= 2) return { text: '보통', cls: 'warn' };
    return { text: '약함 — 서버가 거절할 수 있습니다', cls: 'err' };
  },

  /**
   * 변경 창. opts: { reason: 'expired'|'login'|'warn'|'manual', text, peers, warnDays, noCurrent, others: 목록에서 고를 수 있는 것 [{ id, label }] }
   * return { next | entryId(목록에서 고름), current?, label, save, peers:[id], generated } | null
   */
  async dialog(p, opts = {}) {
    const name = p.name || p.host;
    const multi = p.pwMode === 'multi';
    const cur = el('input.input', { type: 'password', placeholder: '비워 두면 지금 접속에 쓴 비밀번호를 넣습니다' });
    const nw = el('input.input', { type: 'password', placeholder: '새 비밀번호', autocomplete: 'new-password' });
    const nw2 = el('input.input', { type: 'password', placeholder: '새 비밀번호 확인', autocomplete: 'new-password' });
    const meter = el('span.small.pw-meter');
    const lenSel = el('select.input', { style: { width: 'auto' }, title: '생성할 길이' }, [12, 14, 16, 20].map((n) => el('option', { value: n }, n + '자')));
    lenSel.value = localStorage.getItem('pwGenLen') || '14';
    const special = el('input', { type: 'checkbox', checked: localStorage.getItem('pwGenSpecial') !== 'no' });
    let generated = null;
    const nwField = pwField(nw);
    const nw2Field = pwField(nw2);
    const draw = () => {
      const s = this.strength(nw.value);
      meter.textContent = s.text ? `강도: ${s.text}` : '';
      meter.className = 'small pw-meter ' + s.cls;
    };
    nw.addEventListener('input', () => { generated = null; draw(); });
    const gen = () => {
      localStorage.setItem('pwGenLen', lenSel.value);
      localStorage.setItem('pwGenSpecial', special.checked ? 'yes' : 'no');
      generated = this.generate(parseInt(lenSel.value, 10), special.checked);
      nw.value = nw2.value = generated;
      nwField.setShown(true); nw2Field.setShown(true);
      draw();
    };
    const save = el('input', { type: 'checkbox', checked: true });
    const label = el('input.input', { value: this.defaultLabel(), placeholder: '목록에 보일 이름' });
    // 같은 계정인지는 사용자만 안다 → 기본은 모두 꺼 둠
    const peerBoxes = (opts.peers || []).map((x) => ({ x, cb: el('input', { type: 'checkbox' }) }));
    const head = {
      expired: el('div.warn', '⚠ 서버가 비밀번호를 지금 바꾸라고 합니다. 새 비밀번호를 정하면 터미널에 떠 있는 질문(현재·새 비밀번호·확인)에 자동으로 답합니다.'),
      login: el('div.warn', '⚠ 로그인하는 중에 서버가 새 비밀번호를 요구합니다. 새 비밀번호를 정하면 그대로 답하고 접속합니다.'),
      warn: el('div.warn', `🔑 비밀번호가 ${opts.warnDays != null ? opts.warnDays + '일 후' : '곧'} 만료됩니다. 지금 바꿔 두면 만료로 접속이 막히지 않습니다.`),
      manual: null,
    }[opts.reason || 'manual'];
    // 비밀번호 목록에서 고르기: 다음 차례 것이 먼저 골라져 있다
    const others = opts.others || [];
    const from = el('select.input', others.map((e) => el('option', { value: e.id }, `목록의 "${e.label}"`)), el('option', { value: '' }, '새로 정하기 (직접 입력 또는 생성)'));
    const typed = []; // 새로 정할 때만 보이는 줄
    const pick = () => { for (const r of typed) r.classList.toggle('hidden', !!from.value); };
    from.onchange = () => { pick(); if (!from.value) nw.focus(); };
    const row = (lab, input, hint) => el('div.form-row', el('label.form-label', lab), el('div.form-input', input, hint ? el('div.hint', hint) : null));
    const body = el('div.form',
      head,
      opts.text ? el('pre.pw-server-text', opts.text) : null,
      el('div.muted.small', { style: { margin: '6px 0' } }, `${p.username ? p.username + '@' : ''}${p.host}  ·  서버에서 passwd 로 바꿉니다 (로그인한 계정의 비밀번호)`),
      opts.noCurrent ? null : row('현재 비밀번호', pwField(cur), '보통은 비워 두세요. 키로 접속하는 서버라면 직접 입력해야 합니다.'),
      others.length ? row('바꿀 비밀번호', from, '이 서버의 비밀번호 목록에 있는 것입니다. 서버에 따라 최근에 쓴 비밀번호는 받아들이지 않을 수 있습니다.') : null,
      typed[0] = row('새 비밀번호', el('div', nwField, el('div.inline', { style: { marginTop: '4px' } },
        el('button.btn.small', { type: 'button', onclick: gen, title: '헷갈리는 글자(0 O 1 l I)를 뺀 무작위 비밀번호' }, '🎲 생성'), lenSel,
        el('label.check', special, ' 특수문자'), el('span.spacer'), meter))),
      typed[1] = row('새 비밀번호 확인', nw2Field),
      typed[2] = p.temp
        ? el('div.hint', '바로 연결은 비밀번호를 저장하지 않습니다. 이 탭이 다시 연결할 때만 새 비밀번호를 씁니다.')
        : row('저장', el('div',
          el('label.check', save, multi ? ' 비밀번호 목록 맨 앞에 넣고 다음 접속부터 먼저 사용 (예전 비밀번호는 목록에 남김)' : ' 저장된 비밀번호를 새 것으로 바꿈'),
          multi ? label : null),
        '새 비밀번호는 서버에 보내기 전에 먼저 저장해 둡니다. 도중에 연결이 끊겨도 잃어버리지 않고, 다음 접속 때 먼저 시도해 확인합니다.'),
      peerBoxes.length ? row('같은 비밀번호', el('div.pw-peers',
        el('div.small.muted', '지금 비밀번호를 쓰는 다른 서버입니다. 같은 계정(LDAP 등)이라 함께 바뀌는 경우에만 고르세요. 그 서버의 비밀번호를 바꾸지는 않고, 새 비밀번호를 그 목록 맨 앞에 넣습니다. 예전 비밀번호도 목록에 남겨 두므로(단일 비밀번호였으면 목록 방식으로 바뀜) 틀려도 접속할 수 있습니다.'),
        peerBoxes.map(({ x, cb }) => el('label.check', cb, ` ${x.name}`, el('span.muted.small', `  ${x.username ? x.username + '@' : ''}${x.host}${x.sameUser ? '  · 같은 사용자 이름' : ''}`))))) : null);
    if (others.length) pick(); else from.value = '';
    const v = await modal({
      title: `🔑 비밀번호 변경 — ${name}`,
      width: 620,
      body,
      buttons: [{ label: '취소', value: null }, {
        label: '변경', primary: true,
        validate: () => {
          if (from.value) return true;
          if (!nw.value) return fieldError(nw, '새 비밀번호를 입력하거나 🎲 생성을 누르세요.');
          if (nw.value !== nw2.value) return fieldError(nw2, '새 비밀번호와 다릅니다.');
          if (cur.value && cur.value === nw.value) return fieldError(nw, '현재 비밀번호와 같습니다. 다른 것으로 정하세요.');
          return true;
        },
        value: () => (from.value ? { entryId: from.value, label: others.find((e) => e.id === from.value).label, save: true, current: cur.value || undefined, peers: peerBoxes.filter((b) => b.cb.checked).map((b) => b.x.id) } : {
          next: nw.value,
          current: cur.value || undefined,
          label: label.value.trim() || this.defaultLabel(),
          save: p.temp ? true : save.checked,
          peers: peerBoxes.filter((b) => b.cb.checked).map((b) => b.x.id),
          generated: generated && generated === nw.value,
        }),
      }],
      onOpen: () => setTimeout(() => (from.value ? from : nw).focus(), 0),
    });
    return v || null;
  },

  /** 터미널에서: 만료로 떠 있는 passwd 는 그 셸에서, 그 밖에는 따로 접속해서 */
  async open(tab, { reason = 'manual', text = '' } = {}) {
    const p = Profiles.byId(tab.profile.id) || tab.profile;
    if (reason !== 'expired') return this.forProfile(p, { termId: tab.termId, reason, warnDays: tab.pwWarnDays });
    if (tab.state !== 'open' || !tab.termId) return toast('터미널이 연결되어 있지 않습니다.', 'error');
    const others = await this.others(p, tab.termId);
    if (Settings.get('autoPw') && others.length) return this.auto(tab, p);
    if (this.busy) return;
    const peers = p.temp ? [] : await api.call('pw:peers', p.id, tab.termId).catch(() => []);
    const ans = await this.dialog(p, { reason, text, peers, others });
    if (!ans) {
      toast('터미널에 직접 입력해서 바꿀 수도 있습니다. 바꾸고 나면 새 비밀번호를 목록에 넣을지 물어봅니다.', 'info', 6000);
      tab.term.focus();
      return;
    }
    tab.term.focus();
    await this.runAndReport(p, ans, () => api.call('term:changePw', tab.termId, ans).then((r) => { if (r.result === 'ok') tab.releaseHold(ans.next); return r; }), () => this.forProfile(p, { reason: 'manual' }));
  },

  others(p, termId) { return p.temp ? [] : api.call('pw:others', p.id, termId || null).catch(() => []); },

  /** 만료로 떠 있는 passwd 에 비밀번호 목록의 다른 것으로 답한다. 서버가 다 거절하면 사람이 정하게 */
  async auto(tab, p) {
    const name = p.name || p.host;
    while (this.busy) await new Promise((r) => setTimeout(r, 200)); // 여러 서버가 함께 만료되면 하나씩
    if (!tab.termId) return;
    this.busy = true;
    toast(`🔑 ${name}: 비밀번호가 만료되어 목록에 있는 다른 비밀번호로 바꾸는 중…`, 'info', 4000);
    let r;
    try { r = await api.call('term:autoPw', tab.termId); } catch (e) { r = { result: 'fail', message: e.message, tried: [] }; }
    this.busy = false;
    await Profiles.reload();
    if (r.result === 'already') return this.goOn(tab);
    if (r.result === 'ok') { this.clearWarn([p.id]); this.goOn(tab); return this.autoDone(name, r); }
    if (r.result === 'unknown') return toast(`⚠ ${name}: ${r.message}`, 'info', 9000);
    const go = await modal({
      title: '✘ 목록에 있는 비밀번호로 바꾸지 못했습니다',
      width: 520,
      body: el('div',
        el('div', `${name} 의 비밀번호가 만료되었습니다. 예전 비밀번호는 그대로입니다.`),
        r.tried.length ? this.triedList(r.tried) : el('pre.pw-server-text', r.message || '서버가 받아들이지 않았습니다.'),
        el('div.hint', '새 비밀번호를 정해서 바꿀 수 있습니다.')),
      buttons: [{ label: '닫기', value: false }, { label: '새 비밀번호 정하기', primary: true, value: true }],
    });
    if (go) this.forProfile(p, { reason: 'manual' });
  },

  /** 바꾼 뒤: 서버가 대개 셸을 닫으므로 새 비밀번호로 다시 접속한다. 닫지 않는 서버면 그대로 이어서 */
  async goOn(tab) {
    for (let i = 0; i < 20 && tab.state === 'open'; i++) await new Promise((r) => setTimeout(r, 100));
    if (tab.state === 'open') return tab.releaseHold();
    tab.pwHold = false;
    if (tab.el.isConnected && tab.state === 'closed') tab.askReconnect();
  },

  triedList(tried) {
    return el('div', el('div.muted.small', { style: { marginTop: '8px' } }, '서버가 받아들이지 않은 것'),
      el('pre.pw-server-text', tried.map((t) => `${t.label}${t.why ? ` — ${t.why.replace(/\n/g, ' ')}` : ''}`).join('\n')));
  },

  /** 저절로 바꾼 것은 누르지 않은 일이니 창으로 분명히 알린다 */
  autoDone(name, { label, tried = [] }) {
    return modal({
      title: '✔ 비밀번호가 만료되어 바꿨습니다',
      width: 500,
      body: el('div',
        el('div', `${name} — 비밀번호 목록의 "${label}" 로 바꿨습니다. 이제부터 이것으로 접속합니다.`),
        tried.length ? this.triedList(tried) : null,
        el('div.hint', '같은 계정을 쓰는 다른 사람이나 예약 작업이 있으면 알려 주세요. ⚙ 설정 → 보안에서 끌 수 있습니다.')),
      buttons: [{ label: '확인', value: true, primary: true }],
    });
  },

  /** 프로파일 메뉴 등: 따로 접속해서 passwd 실행 */
  async forProfile(p, { termId = null, reason = 'manual', warnDays } = {}) {
    if (!Profiles.isSSH(p)) return toast('SSH 서버가 아니면 명령을 실행할 수 없어 비밀번호를 바꿀 수 없습니다.', 'error');
    if (this.busy) return toast('다른 비밀번호 변경이 진행 중입니다.', 'info');
    const peers = p.temp ? [] : await api.call('pw:peers', p.id, termId).catch(() => []);
    const ans = await this.dialog(p, { reason, peers, warnDays, others: await this.others(p, termId) });
    if (!ans) return;
    await this.runAndReport(p, ans, () => api.call('pw:change', p.id, ans), () => this.forProfile(p, { reason: 'manual' }));
  },

  /** 비밀번호를 바꾼 서버의 열린 터미널에서 "N일 후 만료" 표시 지우기 */
  clearWarn(ids) { for (const t of TermRegistry.values()) if (ids.includes(t.profile.id)) t.setPwWarn(null); },

  async runAndReport(p, ans, run, retry) {
    const name = p.name || p.host;
    this.busy = true;
    toast(`🔑 ${name}: 비밀번호를 바꾸는 중…`, 'info', 2500);
    let r;
    try { r = await run(); }
    catch (e) { this.busy = false; await Profiles.reload(); return alertBox('비밀번호 변경 실패', e.message); }
    this.busy = false;
    await Profiles.reload();
    if (r.result === 'ok') {
      this.clearWarn([p.id, ...(ans.peers || [])]);
      return this.success(p, ans, r.peers || 0);
    }
    if (r.result === 'fail') {
      const again = await modal({
        title: '✘ 비밀번호를 바꾸지 못했습니다',
        width: 520,
        body: el('div',
          el('pre.pw-server-text', r.message || '서버가 새 비밀번호를 받아들이지 않았습니다.'),
          el('div.hint', '예전 비밀번호는 그대로이고, 저장해 두었던 새 비밀번호는 지웠습니다. 서버 규칙(길이, 문자 종류, 최근에 쓴 비밀번호 금지 등)을 확인하고 다시 시도하세요.')),
        buttons: [{ label: '닫기', value: false }, { label: '다시 시도', primary: true, value: true }],
      });
      if (again && retry) retry();
      return;
    }
    toast(`⚠ ${name}: ${r.message || '변경되었는지 확인하지 못했습니다.'}\n새 비밀번호는 저장해 두었고, 다음 접속 때 먼저 시도합니다.`, 'info', 9000);
  },

  async success(p, ans, peers) {
    const name = p.name || p.host;
    const where = p.temp ? '이 탭이 다시 연결할 때 새 비밀번호를 씁니다 (바로 연결은 저장하지 않음).'
      : !ans.save ? '새 비밀번호는 저장하지 않았습니다.'
        : ans.entryId ? `비밀번호 목록의 "${ans.label}" 로 바꿨습니다. 다음 접속부터 먼저 씁니다.`
        : p.pwMode === 'multi' ? `새 비밀번호를 비밀번호 목록 맨 앞("${ans.label}")에 넣었습니다. 다음 접속부터 먼저 씁니다.`
          : '저장된 비밀번호를 새 것으로 바꿨습니다.';
    await modal({
      title: '✔ 비밀번호를 바꿨습니다',
      width: 500,
      body: el('div',
        el('div', `${name} — ${where}`),
        peers ? el('div', { style: { marginTop: '6px' } }, `같은 비밀번호를 쓰던 다른 서버 ${peers}개의 목록에도 넣었습니다.`) : null,
        ans.generated ? el('div.inline', { style: { marginTop: '10px' } },
          el('span.muted.small', '생성한 비밀번호를 다른 곳에도 써야 하면'),
          el('button.btn.small', { onclick: async () => { await api.call('clip:write', ans.next); toast('복사됨 (붙여넣은 뒤 클립보드를 비우세요)', 'info', 2000); } }, '📋 새 비밀번호 복사')) : null),
      buttons: [{ label: '확인', value: true, primary: true }],
    });
  },

  /** 로그인 도중 서버가 새 비밀번호를 물음 (메인 프로세스가 기다리는 중) */
  async ask(id, info) {
    if (info.auto && Settings.get('autoPw')) return api.call('pwchange:answer', id, { auto: true });
    const p = Profiles.byId(info.profileId) || { id: info.profileId, name: info.name, host: info.host, username: info.username, temp: true };
    const peers = p.temp ? [] : await api.call('pw:peers', p.id, null).catch(() => []);
    const ans = await this.dialog(p, { reason: 'login', text: info.text, peers, noCurrent: true, others: info.others });
    this.lastLogin = ans;
    await api.call('pwchange:answer', id, ans);
  },

  /** 사용자가 터미널에서 직접 passwd 로 바꿈 → 새 비밀번호를 넣어 둘지 */
  async afterManual(tab) {
    const p = Profiles.byId(tab.profile.id) || tab.profile;
    if (this.busy) return;
    if (p.temp) return toast('비밀번호가 바뀐 것 같습니다. 바로 연결은 저장하지 않으니 다음에는 새 비밀번호로 접속하세요.', 'info', 6000);
    const pw = el('input.input', { type: 'password', placeholder: '방금 정한 새 비밀번호' });
    const lab = el('input.input', { value: this.defaultLabel() });
    const v = await modal({
      title: '🔑 비밀번호를 바꾸셨나요?',
      width: 520,
      body: el('div',
        el('div.hint', `${p.name || p.host} 터미널에 비밀번호 변경 성공 메시지가 보였습니다. 새 비밀번호를 넣어 두면 다음 접속 때 먼저 씁니다.${p.pwMode === 'multi' ? ' (예전 비밀번호는 목록에 남깁니다)' : ''}`),
        el('div.field-label', '새 비밀번호'), pwField(pw),
        p.pwMode === 'multi' ? el('div', el('div.field-label', '목록에 보일 이름'), lab) : null),
      buttons: [{ label: '넣지 않음', value: null }, {
        label: '저장', primary: true, value: () => ({ password: pw.value, label: lab.value.trim() }),
        validate: () => !!pw.value || fieldError(pw, '새 비밀번호를 입력하세요.'),
      }],
    });
    if (!v) return;
    try { await api.call('profiles:addPwFront', p.id, v); await Profiles.reload(); toast('저장했습니다. 다음 접속부터 새 비밀번호를 먼저 씁니다.', 'ok', 3000); }
    catch (e) { toast(e.message, 'error'); }
  },
};

api.on('pwchange:ask', (id, info) => PwChange.ask(id, info));
api.on('pw:changed', ({ profileId, peers, during, auto }) => {
  Profiles.toSave.delete(profileId); // 로그인하면서 바뀐 새 비밀번호를 방금 입력한 예전 것으로 덮지 않게
  const p = Profiles.byId(profileId);
  const name = p ? p.name || p.host : '';
  PwChange.clearWarn([profileId]);
  if (auto) PwChange.autoDone(name, auto);
  else if (during === 'confirm') toast(`🔑 ${name}: 새 비밀번호로 접속되어 비밀번호 변경을 확정했습니다.`, 'ok', 4000);
  else toast(`🔑 ${name}: 로그인하면서 비밀번호를 바꿨습니다.${peers ? ` 같은 비밀번호를 쓰던 서버 ${peers}개의 목록에도 넣었습니다.` : ''}`, 'ok', 5000);
  Profiles.reload();
});
