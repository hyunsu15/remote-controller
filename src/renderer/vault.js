'use strict';
/* 비밀번호 모음 관리 + 주소 한 줄 해석 */

const Vault = {
  items: [],

  async reload() {
    this.items = await api.call('vault:list');
    return this.items;
  },

  async open() {
    await this.reload();
    const list = el('div.vault-list');
    const label = el('input.input', { placeholder: '이름 (예: 2026년 4분기 운영)' });
    const pw = el('input.input', { type: 'password', placeholder: '비밀번호' });
    const draw = () => {
      list.innerHTML = '';
      if (!this.items.length) list.append(el('div.muted', '아직 없습니다. 아래에서 추가하세요.'));
      this.items.forEach((it, i) => {
        const pwSpan = el('span.vpw', '●●●●●●');
        let shown = false;
        list.append(el('div.vault-row',
          el('div.vname', el('b', it.label),
            el('div.muted.small', `사용 프로파일 ${it.usedBy}개` + (it.lastOk ? ` · 최근 성공 ${it.lastOk}개` : ''))),
          pwSpan,
          el('button.icon-btn.tiny', { title: '보기', onclick: async () => {
            shown = !shown;
            pwSpan.textContent = shown ? await api.call('vault:reveal', it.id) : '●●●●●●';
          } }, '👁'),
          el('button.icon-btn.tiny', { title: '위로 (먼저 시도)', disabled: i === 0, onclick: () => this.move(i, -1).then(draw) }, '▲'),
          el('button.icon-btn.tiny', { title: '아래로', disabled: i === this.items.length - 1, onclick: () => this.move(i, 1).then(draw) }, '▼'),
          el('button.btn.small', { onclick: () => this.edit(it).then(draw) }, '수정'),
          el('button.btn.small.danger', { onclick: async () => {
            if (!(await confirmBox('삭제', `"${it.label}" 을(를) 모음에서 삭제할까요?`, { ok: '삭제', danger: true }))) return;
            await api.call('vault:delete', it.id); await this.reload(); draw();
          } }, '삭제')));
      });
    };
    draw();
    const add = async () => {
      if (!pw.value) { toast('비밀번호를 입력하세요.', 'error'); pw.focus(); return; }
      await api.call('vault:save', { label: label.value.trim() || `비밀번호 ${this.items.length + 1}`, password: pw.value });
      label.value = ''; pw.value = '';
      await this.reload(); draw();
      label.focus();
    };
    pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(); } });
    await modal({
      title: '🔑 비밀번호 모음',
      width: 680,
      body: el('div',
        el('div.hint', '자주 바뀌는 비밀번호를 여기에 모아 두세요. 프로파일 편집에서 비밀번호 방식을 "모음에서 자동 시도"로 고르면 위에서부터 차례로 시도하고, 성공한 비밀번호는 기억해 다음에 가장 먼저 씁니다. 비밀번호가 바뀌면 여기에 새 항목만 추가하면 됩니다.'),
        list,
        el('div.form-sep', '새 비밀번호 추가'),
        el('div.inline', label, pw, el('button.btn.primary', { type: 'button', onclick: add }, '추가'))),
      buttons: [{ label: '닫기', value: true }],
    });
    Profiles.render();
  },

  async move(i, d) {
    const ids = this.items.map((x) => x.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + d, 0, x);
    await api.call('vault:reorder', ids);
    await this.reload();
  },

  async edit(it) {
    const label = el('input.input', { value: it.label });
    const pw = el('input.input', { type: 'password', placeholder: '비워두면 그대로' });
    const r = await modal({
      title: '비밀번호 수정',
      body: el('div', el('div.field-label', '이름'), label, el('div.field-label', '새 비밀번호'), pw),
      buttons: [{ label: '취소', value: null }, { label: '저장', primary: true, value: () => ({ label: label.value.trim(), password: pw.value || undefined }) }],
    });
    if (!r) return;
    await api.call('vault:save', { id: it.id, ...r });
    await this.reload();
  },

  async add(password, label) {
    await api.call('vault:save', { label: label || `비밀번호 ${this.items.length + 1}`, password });
    await this.reload();
  },
};

/**
 * "user@host:port" 한 줄 해석
 * 지원: ssh://user@host:22, sftp://…, ftp://…, ftps://…, user@host, host:port, [::1]:22, user:pass@host
 */
function parseAddress(str) {
  let s = String(str || '').trim();
  if (!s) return null;
  const out = {};
  const m = /^([a-z]+):\/\//i.exec(s);
  if (m) {
    const pr = m[1].toLowerCase();
    out.protocol = pr === 'sftp' || pr === 'ssh' ? 'ssh' : pr === 'ftps' ? 'ftps' : pr === 'ftp' ? 'ftp' : undefined;
    s = s.slice(m[0].length);
  }
  s = s.replace(/\/.*$/, (p) => { out.path = p; return ''; });
  const at = s.lastIndexOf('@');
  if (at >= 0) {
    const cred = s.slice(0, at);
    s = s.slice(at + 1);
    const dec = (x) => { try { return decodeURIComponent(x); } catch (_) { return x; } };
    const ci = cred.indexOf(':');
    if (ci >= 0) { out.username = dec(cred.slice(0, ci)); out.password = dec(cred.slice(ci + 1)); }
    else out.username = dec(cred);
  }
  // 포트: [ipv6]:port, host:port, 또는 "host port"
  let hm = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
  if (hm) { out.host = hm[1]; if (hm[2]) out.port = +hm[2]; }
  else if ((hm = /^([^:\s]+)(?:[:\s]+(\d+))?$/.exec(s))) { out.host = hm[1]; if (hm[2]) out.port = +hm[2]; }
  else if (/^[0-9a-f:]+$/i.test(s) && s.includes('::')) out.host = s; // 괄호 없는 IPv6
  else return null;
  if (!out.host) return null;
  if (out.port && (out.port < 1 || out.port > 65535)) return null;
  return out;
}
