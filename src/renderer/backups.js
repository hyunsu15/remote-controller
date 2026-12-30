'use strict';
/* 서버 파일의 이전 버전: 목록·비교·되돌리기, 삭제한 파일 찾기, 지우기 전 안내, 설정 칸. 보관은 main/backups.js 가 한다 */

/** 언제 보관한 것인지 (무엇을 하기 직전의 내용인지) */
const BACKUP_REASON = { edit: '고치기 전', upload: '업로드로 덮어쓰기 전', sync: '폴더 동기화 전', copy: '복사해 덮어쓰기 전', move: '옮겨 와서 덮어쓰기 전', delete: '삭제 전', restore: '되돌리기 전', deploy: '배포 전' };

const Backups = {
  SHOW: 500, // 한 번에 그리는 줄 수

  reason(x) { return BACKUP_REASON[x.reason] || x.reason; },
  expiry(x) { const d = Math.max(0, Math.ceil((x.expiresAt - Date.now()) / 86400000)); return d <= 1 ? '하루 안에 지움' : `${d}일 뒤 지움`; },
  name(p) { return p.split('/').pop(); },
  ready(tab) { if (tab.fsId && tab.state === 'open') return true; toast('서버에 연결된 뒤에 쓸 수 있습니다.', 'error'); return false; },

  /** 되돌린 뒤 서버 목록 새로고침 */
  async refresh(tab, path) {
    await tab.remote.refresh();
    if (path) tab.remote.selectByPath(path);
  },

  /* ---------------- 한 파일의 이전 버전 ---------------- */
  async versions(tab, path) {
    if (!this.ready(tab)) return;
    const now = el('div.muted'), list = el('div.bak-list');
    const draw = async () => {
      let r;
      try { r = await api.call('backup:list', tab.fsId, path); } catch (e) { list.replaceChildren(el('div.hint', '목록을 읽지 못했습니다: ' + e.message)); return; }
      now.textContent = r.now ? `지금 서버 파일: ${fmtSize(r.now.size)}${r.now.mtime ? ' · ' + fmtDate(r.now.mtime) : ''}` : r.now === null ? '지금은 서버에 없는 파일입니다.' : '지금 서버 파일은 확인하지 못했습니다.';
      list.replaceChildren(...r.items.map((x) => el('div.bak-row', { dataset: { id: x.id } },
        el('span', { title: '이 내용을 보관한 시각' }, fmtDate(x.at)), el('span', this.reason(x)), el('span', fmtSize(x.size)), el('span.muted', { title: fmtDate(x.expiresAt) }, this.expiry(x)),
        el('span.bak-act',
          el('button.btn.small', { type: 'button', title: '지금 서버 파일과 나란히 봅니다', onclick: async () => { if (await this.compare(tab, x) === 'restore' && await this.restore(tab, x)) draw(); } }, '비교'),
          el('button.btn.small', { type: 'button', onclick: async () => { if (await this.restore(tab, x)) draw(); } }, '되돌리기'),
          el('button.btn.small', { type: 'button', title: '서버는 그대로 두고 내 PC 에 다른 이름으로 저장합니다', onclick: () => this.saveAs(x) }, '내 PC 에 저장…')))));
      if (!r.items.length) list.append(el('div.hint', '보관한 이전 버전이 없습니다. 이 프로그램으로 파일을 고치거나, 덮어쓰거나, 지울 때 그 직전 내용을 보관합니다.'));
    };
    list.append(el('div.hint', '읽는 중…'));
    await modal({
      title: '이전 버전 — ' + this.name(path), width: 820,
      body: el('div.bak', el('div.mono.small.break', path), now, list, el('div.hint', '되돌리면 지금 서버에 있는 내용도 이전 버전으로 남으므로 다시 돌아올 수 있습니다.')),
      buttons: [{ label: '닫기', value: null, primary: true }],
      onOpen: () => { draw(); },
    });
  },

  /** 지금 서버 파일(늘 새로 읽음)과 비교. 반환: 'restore' 면 이 버전으로 되돌리기를 눌렀음 */
  async compare(tab, x) {
    const wait = toast('비교할 내용을 읽는 중…', 'info', 60000);
    let r;
    try { r = await api.call('backup:compare', tab.fsId, x.id); } catch (e) { toast('비교하지 못했습니다: ' + e.message, 'error', 6000); return null; } finally { wait.remove(); }
    const buttons = [{ label: '닫기', value: null, primary: true }, r.same !== true && { label: '이 버전으로 되돌리기', value: 'restore' }].filter(Boolean);
    const enc = (s) => (s && s.enc ? ` · ${s.enc}` : ''), title = '비교 — ' + this.name(x.path);
    const left = `이전 버전 · ${fmtDate(x.at)} · ${fmtSize(r.old.size)}${enc(r.old)}`;
    if (r.old.text != null && (r.kind === 'text' || r.kind === 'gone')) {
      const right = r.now ? `지금 서버 파일 · ${r.now.mtime ? fmtDate(r.now.mtime) + ' · ' : ''}${fmtSize(r.now.size)}${enc(r.now)}` : '지금은 서버에 없음';
      const text = r.now ? r.now.text : '', bare = (s) => s.replace(/^\ufeff/, '');
      const note = r.now && r.same === false ? DiffView.hidden(bare(r.old.text), bare(text), r.old.enc, r.now.enc) : '';
      return DiffView.show({ title, left: { label: left, text: bare(r.old.text) }, right: { label: right, text: bare(text) }, buttons, note });
    }
    const why = r.kind === 'big' ? '파일이 커서' : r.kind === 'gone' && r.old.enc == null ? '파일이 커서' : '글자 파일이 아니라서';
    const verdict = !r.now ? '지금은 서버에 없는 파일입니다.' : r.same === true ? '내용이 완전히 같습니다.' : r.same === false ? '내용이 다릅니다.' : '크기는 같습니다. 내용까지 같은지는 확인하지 않았습니다.';
    const line = (label, s, t) => el('div.cmp-row', el('b', label), el('span', s ? fmtSize(s.size) : '없음'), el('span.muted', t ? fmtDate(t) : ''));
    return modal({
      title, width: 520, buttons,
      body: el('div', el('div', `${why} 나란히 보여 줄 수 없습니다.`), el('div.cmp', line('이전 버전', r.old, x.mtime || x.at), line('지금 서버 파일', r.now, r.now && r.now.mtime)), el('b.bak-verdict', verdict)),
    });
  },

  /** 확인하고 되돌린다. 반환: 되돌렸는지 */
  async restore(tab, x) {
    if (!(await confirmBox('이전 버전으로 되돌리기', `${x.path}\n\n${fmtDate(x.at)} 에 보관한 내용(${fmtSize(x.size)}, ${this.reason(x)})으로 되돌립니다.\n지금 서버에 있는 내용도 먼저 보관합니다.`, { ok: '되돌리기' }))) return false;
    if (!this.ready(tab)) return false;
    tab.remote.setBusy('되돌리는 중…');
    try {
      const r = await api.call('backup:restore', tab.fsId, x.id);
      toast(`↶ ${r.created ? '다시 만들었습니다' : '되돌렸습니다'}: ${r.path}`, 'ok', 4000);
    } catch (e) { toast(e.message, 'error', 9000); return false; } finally { tab.remote.setBusy(null); await this.refresh(tab, x.path); }
    return true;
  },

  async saveAs(x) {
    try { const to = await api.call('backup:saveAs', x.id); if (to) toast('저장했습니다: ' + to, 'ok', 4000); } catch (e) { toast('저장하지 못했습니다: ' + e.message, 'error', 6000); }
  },

  /* ---------------- 삭제한 파일 · 이전 버전 (폴더) ---------------- */
  async folder(tab, dir) {
    if (!this.ready(tab)) return;
    let rows = [], busy = false, stop = false, closed = false, seq = 0;
    const scope = el('select.enc-select', { onchange: () => load() }, el('option', { value: dir }, '이 폴더와 하위 폴더'), dir === '/' ? null : el('option', { value: '/' }, '서버 전체'));
    const only = el('input', { type: 'checkbox', checked: true, onchange: () => draw() });
    const filter = el('input.filter-input', { placeholder: '이름으로 거르기', oninput: () => draw() });
    const all = el('button.btn.small', { type: 'button', onclick: () => (busy ? (stop = true) : restoreAll()) });
    const sum = el('div.sync-sum'), list = el('div.bak-list.bak-files', { tabIndex: 0 });
    const rel = (p) => (scope.value !== '/' ? p.slice(scope.value.length + 1) : dir === '/' ? p.slice(1) : p);
    const visible = () => { const q = filter.value.trim().toLowerCase(); return rows.filter((g) => (!only.checked || g.there !== true) && (!q || rel(g.path).toLowerCase().includes(q))); };
    const goneOf = (v) => v.filter((g) => g.there === false);
    const one = async (g) => { if (await this.restore(tab, g.last)) load(); };
    const draw = () => {
      const v = visible(), n = goneOf(v).length;
      if (!busy) {
        all.textContent = `삭제한 파일 모두 되돌리기 (${n}개)`;
        all.disabled = !n;
        all.title = '지금 보이는 삭제한 파일을 마지막으로 보관한 내용으로 다시 만듭니다';
        sum.textContent = `${only.checked ? '삭제한 파일' : '보관한 파일'} ${v.length}개`;
      }
      list.replaceChildren(...v.slice(0, this.SHOW).map((g) => el('div.bak-row', { dataset: { path: g.path } },
        el('span.bak-name', { title: g.path }, rel(g.path)),
        el('span' + (g.there === false ? '.bak-gone' : '.muted'), g.there === false ? '삭제됨' : g.there ? '서버에 있음' : '확인 못 함'),
        el('span', { title: this.reason(g.last) }, `${fmtDate(g.last.at)} · ${this.reason(g.last)}`), el('span', fmtSize(g.last.size)), el('span.muted', this.expiry(g.last)),
        el('span.bak-act', g.there !== true && el('button.btn.small', { type: 'button', disabled: busy, onclick: () => one(g) }, '되돌리기'),
          el('button.btn.small', { type: 'button', disabled: busy, onclick: async () => { await this.versions(tab, g.path); if (!closed) load(); } }, `버전 ${g.count}개…`)))));
      if (!v.length) list.append(el('div.hint', only.checked ? '보관한 파일 중에 지운 것이 없습니다. 이 프로그램으로 지우거나 옮기며 덮어쓴 파일만 30일 동안 보관합니다.' : '보관한 파일이 없습니다.'));
      if (v.length > this.SHOW) list.append(el('div.hint', `… 외 ${v.length - this.SHOW}개 (이름으로 거르면 볼 수 있습니다)`));
    };
    const load = async () => {
      const my = ++seq;
      sum.textContent = '서버와 견주는 중…';
      try { const r = await api.call('backup:under', tab.fsId, scope.value); if (my !== seq || closed) return; rows = r; draw(); }
      catch (e) { if (my === seq) sum.textContent = '목록을 읽지 못했습니다: ' + e.message; }
    };
    const restoreAll = async () => {
      const todo = goneOf(visible());
      if (!(await confirmBox('삭제한 파일 되돌리기', `삭제한 파일 ${todo.length}개를 마지막으로 보관한 내용으로 다시 만듭니다.\n\n${todo.slice(0, 10).map((g) => '· ' + rel(g.path)).join('\n')}${todo.length > 10 ? `\n… 외 ${todo.length - 10}개` : ''}`, { ok: '되돌리기' }))) return;
      busy = true; stop = false;
      all.textContent = '멈추기';
      const bad = [];
      let n = 0;
      draw();
      for (const g of todo) {
        if (stop || closed || !tab.fsId) break;
        sum.textContent = `되돌리는 중… ${n + 1} / ${todo.length}`;
        try { await api.call('backup:restore', tab.fsId, g.last.id); n++; } catch (e) { bad.push(`${rel(g.path)}: ${e.message}`); }
      }
      busy = false;
      toast(`↶ ${n}개를 되돌렸습니다.${bad.length ? `\n${bad.length}개는 하지 못했습니다 — ${bad[0]}` : ''}`, bad.length ? 'error' : 'ok', bad.length ? 8000 : 4000);
      await this.refresh(tab);
      if (!closed) load();
    };
    await modal({
      title: '삭제한 파일 · 이전 버전', width: 980,
      body: el('div.bak',
        el('div.mono.small.break', dir),
        el('div.sync-opts', scope, el('label.check', only, ' 삭제한 파일만'), sum, all, filter),
        list,
        el('div.hint', '이 프로그램으로 고치거나 덮어쓰거나 삭제한 파일의 직전 내용입니다. 터미널이나 다른 프로그램에서 바꾼 것은 없습니다.')),
      first: list, buttons: [{ label: '닫기', value: null }], // 거르는 칸의 Enter 로 닫히지 않게 primary 로 하지 않음
      onOpen: () => { load(); },
    });
    closed = true;
  },

  /* ---------------- 지우기 ---------------- */
  /** 지우기 전 확인 창에 넣을 말과, 지울 때 함께 넘길 것 */
  async planDelete(tab, items) {
    const p = await api.call('backup:planDelete', tab.fsId, items.map((x) => ({ path: x.path, isDir: x.isDir, isLink: x.isLink, size: x.size })));
    if (!p.enabled) return { text: `${hot('되돌릴 수 없습니다')}. (이전 버전 보관이 꺼져 있습니다)`, opts: {} };
    const files = items.filter((x) => !x.isDir && !x.isLink && x.size <= p.maxSize).length, inDirs = p.over ? 0 : p.dirFiles;
    const lost = [
      p.over === 'many' && `폴더 안의 파일은 너무 많아 보관하지 않습니다 (한도 ${p.maxFiles.toLocaleString()}개, ${fmtSize(p.maxBytes)}).`,
      p.over === 'read' && '폴더를 다 읽지 못해 안의 파일은 보관하지 않습니다.',
      p.links && `바로 가기(링크) ${p.links}개는 보관하지 않습니다.`,
      p.big && `${fmtSize(p.maxSize)}가 넘는 파일 ${p.big}개는 보관하지 않습니다.`,
    ].filter(Boolean);
    const kept = files + inDirs, empty = !kept && !lost.length; // 안에 파일이 없는 폴더뿐
    const text = [
      kept ? `지우기 전 내용을 이 PC 에 ${p.keepDays}일 동안 보관합니다${inDirs ? ` (폴더 안의 파일 ${inDirs}개, ${fmtSize(p.dirBytes)} 포함)` : ''}.\n지운 뒤에도 ⋯ 파일 더보기 → "삭제한 파일 · 이전 버전…" 에서 되돌릴 수 있습니다.` : '',
      lost.length ? `⚠ ${lost.join('\n⚠ ')}\n   이것은 ${hot('되돌릴 수 없습니다')}.` : empty ? '안에 파일이 없습니다. (빈 폴더는 따로 보관하지 않습니다)' : '',
    ].filter(Boolean).join('\n\n');
    return { text, kept, safe: !lost.length, opts: { keepDirs: !p.over } };
  },

  /** 서버에서 지우기. 보관하지 못해 지우지 않은 것이 있으면 그대로 둘지 묻는다 */
  async remove(tab, items, opts) {
    const send = (list, o) => api.call('fs:remove', tab.fsId, list.map((x) => ({ path: x.path, isDir: x.isDir, isLink: x.isLink, mode: x.mode })), o);
    const { unkept } = await send(items, opts);
    if (unkept.length && await this.goOn(`${unkept.length}개는 지우기 전 내용을 보관하지 못해 지우지 않았습니다.\n\n${unkept.slice(0, 8).map((x) => `· ${this.name(x.path)}: ${x.error}`).join('\n')}${unkept.length > 8 ? `\n… 외 ${unkept.length - 8}개` : ''}\n\n보관하지 않고 지우면 되돌릴 수 없습니다.`, '그대로 두기', '보관하지 않고 지우기')) {
      await send(unkept, { noBackup: true });
    }
  },

  /** 방금 지운 것(since 뒤에 보관한 것)을 다시 만든다. dir: 지운 폴더 자리, items: 지운 항목 */
  async undoDelete(tab, dir, items, since) {
    if (!this.ready(tab)) return;
    tab.remote.setBusy('되돌리는 중…');
    let n = 0; const bad = [];
    try {
      const rows = (await api.call('backup:under', tab.fsId, dir)).filter((g) => g.there !== true && g.last.at >= since - 5000 && // 화면과 본체의 시계는 조금 다를 수 있다
        items.some((x) => g.path === x.path || g.path.startsWith(x.path + '/')));
      for (const g of rows) { try { await api.call('backup:restore', tab.fsId, g.last.id); n++; } catch (e) { bad.push(`${this.name(g.path)}: ${e.message}`); } }
      if (bad.length || !n) toast(n || bad.length ? `${n}개를 되돌렸고, ${bad.length}개는 하지 못했습니다 — ${bad[0]}` : '되돌릴 것이 없습니다. 이미 되돌렸거나 서버에 같은 이름이 있습니다.', 'error', 8000);
      else toast(`↶ 되돌렸습니다: ${items.length > 1 ? n + '개' : items[0].name + (n > 1 ? ` (파일 ${n}개)` : '')}`, 'ok');
    } catch (e) { toast('되돌리지 못했습니다: ' + e.message, 'error', 8000); }
    tab.remote.setBusy(null);
    await this.refresh(tab, tab.remote.cwd === dir ? items[0].path : null);
  },

  /** 보관하지 못했을 때: 기본은 멈추기 */
  goOn(text, no, yes, server) {
    return modal({
      title: '이전 내용을 보관하지 못했습니다', server, width: 520, sticky: true, body: el('div.pre', rich(text)),
      buttons: [{ label: no, value: false, focus: true }, { label: yes, value: true, danger: true }],
    }).then((v) => !!v);
  },

  /** 서버에서 이름 바꾸기·옮기기 */
  async rename(tab, from, to, over) {
    const r = await api.call('fs:rename', tab.fsId, from, to, over);
    if (r.big) toast(`파일이 커서 덮어쓰기 전 내용은 보관하지 않았습니다: ${to}`, 'info', 5000);
    if (!r.unkept) return;
    if (!(await this.goOn(`${to}\n\n덮어쓸 파일의 지금 내용을 보관하지 못했습니다: ${r.unkept}\n보관하지 않고 덮어쓰면 ${hot('되돌릴 수 없습니다')}.`, '옮기지 않기', '보관하지 않고 덮어쓰기', tab.profile))) throw new Error('옮기지 않았습니다 (덮어쓸 파일을 보관하지 못함)');
    await api.call('fs:rename', tab.fsId, from, to, over, true);
  },

  /** 덮어쓰기 전 안내. 서버 파일은 보관하고 있으면, 내 PC 파일은 휴지통이 있는 곳이면 되찾을 수 있다. path: 덮어쓸 내 PC 파일. 반환 { kept, text } */
  async overNote(onServer, size, path) {
    if (!onServer && await api.call('local:hasBin', path).catch(() => false)) return { kept: true, text: '덮어써도 내 PC 에 있던 파일은 휴지통에 남습니다.' };
    const s = onServer ? await api.call('backup:settings').catch(() => ({})) : null, where = onServer ? '서버' : '내 PC';
    if (s && s.enabled && !(size > s.maxSize)) return { kept: true, text: `덮어써도 ${where}에 있던 내용은 이 PC 에 ${s.keepDays}일 동안 보관합니다.` };
    const why = !s ? ' (공유 폴더나 USB 처럼 휴지통이 없는 곳입니다)' : s.enabled ? ` (${fmtSize(s.maxSize)}가 넘는 파일은 보관하지 않습니다)` : ' (이전 버전 보관이 꺼져 있습니다)';
    return { kept: false, text: `덮어쓰면 ${where}에 있던 내용은 ${hot('되돌릴 수 없습니다')}.${why}` };
  },

  /** 폴더 동기화에서 서버 파일을 지우기 전 안내 */
  async syncNote(sizes) {
    const s = await api.call('backup:settings').catch(() => ({}));
    if (!s.enabled) return hot('되돌릴 수 없습니다') + '.';
    const big = sizes.filter((n) => n > s.maxSize).length;
    return `지우기 전 내용은 이 PC 에 ${s.keepDays}일 동안 보관합니다.${big ? `\n⚠ ${fmtSize(s.maxSize)}가 넘는 파일 ${big}개는 보관하지 않아 ${hot('되돌릴 수 없습니다')}.` : ''}`;
  },

  /* ---------------- 설정 ---------------- */
  /** 환경 설정 "파일" 칸. 켜고 끄기는 [저장] 을 눌러야 바뀌고, 모두 지우기는 바로 한다 */
  settingsSection(row) {
    const on = el('input', { type: 'checkbox', disabled: true });
    const use = el('span.muted.bak-use', '…');
    const clear = el('button.btn.small.danger-text', { type: 'button', disabled: true, onclick: async () => {
      if (!(await confirmBox('보관한 파일 모두 지우기', `${use.textContent}\n\n모든 서버의 보관한 이전 버전을 이 PC 에서 지웁니다. 서버의 파일은 그대로입니다.\n지우고 나면 이전 버전으로도, 배포하기 전으로도 ${hot('되돌릴 수 없습니다')}.`, { ok: '모두 지우기', danger: true }))) return;
      try { const n = await api.call('backup:clear'); toast(`보관한 파일 ${n}개를 지웠습니다.`, 'ok'); } catch (e) { toast('지우지 못했습니다: ' + e.message, 'error', 6000); }
      show(await api.call('backup:settings'));
    } }, '모두 지우기…');
    let was = null;
    const show = (s) => {
      use.textContent = s.count ? `지금 ${s.count.toLocaleString()}개, ${fmtSize(s.bytes)}` : '지금 보관한 것 없음';
      clear.disabled = !s.count;
      if (was === null) { was = s.enabled; on.checked = was; on.disabled = false; }
    };
    api.call('backup:settings').then(show).catch((e) => { use.textContent = e.message; });
    return {
      node: row('이전 버전 보관', el('div', el('label.check', on, ' 서버 파일을 고치거나 덮어쓰거나 지우기 전에 원래 내용을 보관'), el('div.inline', use, clear)),
        '이 PC 에 암호화해서 30일 동안 두었다가 자동으로 지웁니다.', '되돌리려면 서버 파일 우클릭 → 이전 버전…, 삭제한 파일은 ⋯ 파일 더보기 → 삭제한 파일 · 이전 버전…. 100MB 가 넘는 파일은 보관하지 않습니다. 끄면 새로 보관하지 않고, 이미 보관한 것은 30일이 될 때까지 남습니다. 배포 스크립트는 되돌리기에 꼭 필요해서 이 설정을 꺼도 항상 보관합니다.'),
      changed: () => was !== null && on.checked !== was,
      save: async () => { if (was !== null && on.checked !== was) await api.call('backup:setSettings', { enabled: on.checked }); },
    };
  },
};

/** 고친 파일을 올리기 전에 서버 내용을 보관하지 못함 (main/editor.js) */
api.on('backup:ask', async (id, info) => {
  const yes = await Backups.goOn(`${info.path}\n\n서버의 지금 내용을 보관하지 못했습니다: ${info.backup}\n그래도 올리면 고치기 전으로 ${hot('되돌릴 수 없습니다')}. 올리지 않아도 고친 내용은 편집기에 그대로 있습니다.`, '올리지 않기', '보관하지 않고 올리기', (FilesRegistry.get(info.fsId) || {}).profile);
  if (!yes) toast(`${info.name} 을(를) 올리지 않았습니다.`, 'info', 4000);
  await api.call('edit:answer', id, yes);
});

/** 지우기 전에 보관하는 동안의 진행 */
api.on('backup:progress', (fsId, p) => {
  const t = FilesRegistry.get(fsId);
  if (t) t.remote.setBusy(p ? `지우기 전에 보관하는 중… ${p.of > 1 ? `${p.n} / ${p.of}  ` : ''}${Backups.name(p.path)}` : '삭제 중…');
});

/** 커서 보관하지 않은 파일: 한 번에 보낸 묶음마다 한 번만 알린다 */
const _bigTold = new Set();
api.on('xfer:update', (j) => {
  if (!j.bigNote || _bigTold.has(j.id)) return;
  _bigTold.add(j.id);
  toast(`100MB 가 넘는 파일은 덮어쓰기 전 내용을 보관하지 않습니다: ${Backups.name(j.bigNote)}`, 'info', 6000);
});
