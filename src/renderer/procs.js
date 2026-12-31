'use strict';
/**
 * 서버에서 실행 중인 스크립트.
 *  - 창: 스크립트, 실행한 계정과 시작한 곳, 시작한 지, CPU. 출력 보기 · 폴더로 · 열기 · 끝나면 알리기 · 멈추기
 *  - 서버 파일 패널 아래 "▶ 실행 중 N", 실행 중인 파일 옆의 점 (보고 있는 탭만 1분마다 확인)
 *  - 실행 중인 스크립트에 저장하거나 덮어쓰려 하면 알림
 * 다른 계정이 실행한 것을 다루는 일(sudo)은 설정에서 켰을 때만 한다 (기본은 꺼짐).
 */
const PROC_SETTINGS = ['procCount', 'procMark', 'procSudo'];

const Procs = {
  EVERY: 5000,       // 창을 열어 둔 동안
  POLL: 60 * 1000,   // 상태 줄
  WATCH: 10 * 1000,  // 끝나면 알리기
  watches: new Map(), // 서버 번호:프로세스:시작 → { tab, row }
  isOpen: false,

  /** 탭 → 파일 쪽과 터미널 쪽 */
  sides(tab) {
    if (!tab || tab.kind === 'local') return {};
    if (tab.kind === 'edit') return { files: Editors.filesOf(tab.profile.id) };
    const d = tab.dock || tab.link;
    return d ? { files: d.files, term: d.term } : tab.kind === 'files' ? { files: tab } : tab.kind === 'term' ? { term: curTerm(tab) } : {};
  },
  /** 명령을 보낼 연결. 파일이 열려 있으면 그쪽, 아니면 터미널 */
  idOf(tab) { const { files, term } = this.sides(tab); return (files && files.isSSH && files.fsId) || (term && !term.isLocal && term.state === 'open' && term.termId) || null; },
  can(tab) { return !!this.idOf(tab); },

  /* ---------- 상태 줄의 개수, 파일 목록의 점 ---------- */
  start() {
    setInterval(() => this.poll(), this.POLL);
    setInterval(() => this.checkWatches(), this.WATCH);
    Settings.onChange(() => { for (const f of FilesTabs.values()) this.paint(f); if (this.wanted()) this.poll(true); });
  },
  wanted() { return Settings.get('procCount') || Settings.get('procMark'); },

  /** 보고 있는 탭의 서버만 확인한다. fresh: 아직 한 번도 확인하지 않은 것만 */
  async poll(fresh) {
    const f = this.sides(App.active).files;
    if (document.hidden || !this.wanted() || !f || !f.isSSH || !f.fsId || f.procsBusy || f.procsOff === f.fsId || (fresh && f.procsId === f.fsId)) return;
    const id = f.fsId;
    f.procsBusy = true;
    try { const rows = await api.call('procs:list', id, true); if (f.fsId === id) this.take(f, rows); }
    catch (e) { if (/명령 실행/.test(e.message)) f.procsOff = id; } // 명령을 막아 둔 서버: 이 접속에서는 다시 묻지 않는다
    finally { f.procsBusy = false; }
  },
  take(f, rows) { f.procs = rows; f.procsId = f.fsId; this.paint(f); },
  drop(f) { f.procs = null; this.paint(f); },

  paint(f) {
    const b = f.remote && f.remote.runBtn;
    if (!b) return;
    const mine = (f.procs || []).filter((x) => x.own), twice = mine.some((x) => x.copies > 1);
    b.classList.toggle('hidden', !Settings.get('procCount') || !mine.length);
    b.classList.toggle('warn', twice);
    b.textContent = `▶ 실행 중 ${mine.length}${twice ? ' · 겹침' : ''}`;
    b.title = `내 계정으로 실행 중인 스크립트 (1분마다 확인)\n${mine.slice(0, 12).map((x) => `${x.name}  ${fmtDuration(x.secs)}`).join('\n')}${twice ? '\n같은 스크립트가 두 개 이상 돌고 있습니다' : ''}`;
    const run = this.running(f);
    for (const r of f.remote.listEl.children) {
      const name = r.dataset.path && r.querySelector('.fname'), dot = r.querySelector('.run-dot'), on = !!name && run.has(r.dataset.path);
      if (on && !dot) name.after(this.dot()); else if (!on && dot) dot.remove();
    }
  },
  running(f) { return Settings.get('procMark') && f.procs ? f.procs.reduce((s, x) => s.add(x.path), new Set()) : new Set(); },
  dot() { return el('span.run-dot', { title: '지금 서버에서 실행 중인 스크립트입니다' }, '●'); },
  /** 파일 목록의 한 줄을 그릴 때 */
  dotFor(pane, e) { const f = pane.tab; return pane.isRemote && !e.isDir && f.procs && Settings.get('procMark') && f.procs.some((x) => x.path === e.path) ? this.dot() : null; },

  /* ---------- 실행 중인 파일을 고칠 때 ---------- */
  RISK: '셸은 스크립트를 조금씩 읽으며 실행하므로, 지금 내용을 바꾸면 돌고 있는 작업이 엉뚱한 명령을 실행하거나 중간에 멈출 수 있습니다.',
  /** 편집기 저장 직전. 저장해도 되면 true */
  async okToSave(ed, text) {
    if (!Settings.get('procMark') || !(/\.(sh|ksh|bash|csh|zsh)$/i.test(ed.name) || /^#!.*sh\b/.test(text))) return true;
    const id = this.idOf(ed);
    if (!id) return true;
    // 서버가 느려도 저장을 오래 막지 않는다
    const rows = await Promise.race([api.call('procs:list', id, true).catch(() => []), new Promise((r) => setTimeout(r, 4000, []))]);
    const now = rows.filter((x) => x.path === ed.path);
    if (!now.length) return true;
    return confirmBox('실행 중인 스크립트입니다', `${ed.name} 을(를) 지금 ${now.map((x) => x.user).filter((u, i, a) => a.indexOf(u) === i).join(', ')} 계정이 실행하고 있습니다 (시작한 지 ${fmtDuration(Math.max(...now.map((x) => x.secs)))}).\n\n${this.RISK}\n끝난 뒤에 저장하는 것이 안전합니다.`, { ok: '그래도 저장', careful: true });
  },
  /** 올려서 덮어쓸 때 묻는 창에 더하는 말 (마지막으로 확인한 것으로) */
  overNote(sessId, path) { const f = FilesRegistry.get(sessId); return f && this.running(f).has(path) ? `⚠ 지금 서버에서 실행 중인 스크립트입니다. ${this.RISK}` : ''; },

  /* ---------- 끝나면 알리기 ---------- */
  keyOf(tab, r) { return `${tab.profile.id}:${r.pid}:${r.start || r.line}`; },
  toggleWatch(tab, r) {
    const k = this.keyOf(tab, r);
    if (this.watches.delete(k)) return toast('알리지 않습니다.', 'info', 1500);
    this.watches.set(k, { tab, row: r, at: Date.now() });
    toast(`🔔 ${r.name} 이(가) 끝나면 알려 드립니다. 이 서버 탭은 열어 두세요.`, 'info', 3500);
  },
  async checkWatches() {
    const by = new Map();
    for (const [k, w] of this.watches) {
      if (!App.tabs.includes(w.tab)) { this.watches.delete(k); toast(`서버 탭을 닫아 ${w.row.name} 을(를) 더 지켜보지 않습니다.`, 'info', 4000); continue; }
      const id = this.idOf(w.tab);
      if (id) by.set(id, [...(by.get(id) || []), [k, w]]); // 끊겨 있으면 다시 연결될 때까지 기다린다
    }
    for (const [id, list] of by) {
      let live;
      try { live = new Set(await api.call('procs:alive', id, list.map(([, w]) => ({ pid: w.row.pid, start: w.row.start })))); } catch (_) { continue; }
      for (const [k, w] of list) if (!live.has(w.row.pid) && this.watches.delete(k)) this.tellDone(w);
    }
  },
  tellDone({ tab, row, at }) {
    const head = `${row.name} 이(가) 끝났습니다`, sub = `${tab.profile.name || tab.profile.host} · ${fmtDuration(row.secs + (Date.now() - at) / 1000)} 동안 실행`;
    toast(`🔔 ${head}\n${sub}`, 'info', 10000);
    api.call('app:notify', head, sub);
  },

  /* ---------- 창 ---------- */
  BY: { cron: ['예약 실행 (cron)', '서버의 cron 이 정해진 시각에 시작했습니다'], at: ['예약 실행 (at)', 'at 으로 예약해 둔 작업입니다'], ssh: ['터미널에서 직접', 'SSH 로 접속한 사람이 시작했습니다'], gone: ['시작한 곳 모름', '시작한 창이 이미 닫혔거나, 서버가 켜질 때 시작된 서비스입니다'] },
  byOf(r) {
    if (r.by.kind === 'script') return [`${r.by.name} 이(가) 실행`, '다른 스크립트가 불러서 실행한 것입니다'];
    if (r.by.kind === 'screen') return [`${r.by.name} 안에서`, '접속을 끊어도 계속 도는 터미널에서 시작했습니다'];
    if (r.by.kind === 'other') return [`${r.by.name} 이(가) 실행`, '다른 프로그램이 실행한 것입니다'];
    return this.BY[r.by.kind];
  },

  async open(tab = App.active) {
    if (this.isOpen || !tab) return;
    const { files } = this.sides(tab), dock = tab.dock || tab.link;
    // 이 서버의 화면이 있는 탭 (편집기에서 열어도 그쪽)
    const host = App.tabs.find((t) => (files && (t === files || (t.dock && t.dock.files === files))) || (dock && t.dock === dock)) || tab;
    if (!this.can(tab)) return toast('SSH 서버에 연결된 탭에서 볼 수 있습니다.', 'error');
    this.isOpen = true;
    let rows = null, all = localStorage.getItem('procsAll') === '1', timer = null, busy = false, gone = false, held = false, closeFn = null, problem = '';
    const input = el('input.input', { placeholder: '이름이나 인수로 찾기', spellcheck: false, oninput: () => draw() });
    const seg = el('div.seg', [[false, '내 계정'], [true, '모든 계정']].map(([v, label]) => el('button', { type: 'button', dataset: { all: v ? '1' : '' }, onclick: () => { all = v; localStorage.setItem('procsAll', v ? '1' : ''); draw(); } }, label)));
    const list = el('div.procs-list'), foot = el('div.hint.procs-foot');
    const leave = (fn) => { closeFn(null); fn(); };
    const act = (label, title, fn, o = {}) => el('button.btn.small' + (o.danger ? '.danger-text' : '') + (o.on ? '.on' : ''), { type: 'button', title, disabled: !!o.off, dataset: { act: o.k || label }, onclick: (e) => fn(e.currentTarget) }, label);

    const rowOf = (r) => {
      const [by, byTip] = this.byOf(r), sudo = Settings.get('procSudo'), closed = !r.own && !sudo, kids = r.kids.length;
      const names = [...new Set(r.kids)].slice(0, 4).join(', ');
      return el('div.procs-row' + (r.copies > 1 ? '.twice' : ''), { dataset: { pid: r.pid } },
        el('div.procs-main',
          el('div.procs-name', el('b', r.name), r.args ? el('span.mono.muted.procs-args', { title: r.args }, r.args) : null,
            r.copies > 1 ? el('span.procs-tag', { title: r.sameArgs ? '같은 스크립트가 같은 인수로 겹쳐 돌고 있습니다. 의도한 것이 아니면 하나를 멈추세요' : '같은 스크립트가 서로 다른 인수로 돌고 있습니다' }, r.sameArgs ? `${r.copies}개 겹쳐 실행` : `${r.copies}개 실행`) : null),
          el('div.procs-sub', el('span.mono', { title: `${r.path || r.line}\n프로세스 번호 ${r.pid}` }, r.path || '(폴더를 알 수 없음)'))),
        el('div.procs-who', el('div', r.user), el('div.muted.small', { title: byTip }, by)),
        el('div.procs-time', el('div', fmtDuration(r.secs)), el('div.muted.small', { title: '딸린 프로그램까지 더한 CPU 사용량 (시작한 뒤 평균)' }, `CPU ${r.cpu}%`)),
        el('div.procs-under', el('div.procs-kids.muted.small', { title: r.kids.join('\n') }, kids ? `딸린 것 ${kids}개: ${names}` : ''),
          el('div.procs-acts',
          (r.own ? r.logs.length : sudo) ? act('📺 출력', r.own ? `출력을 쓰고 있는 파일을 실시간으로 봅니다\n${r.logs.map((l) => l.path).join('\n')}` : '출력을 쓰고 있는 파일을 sudo 로 찾습니다', (b) => showLogs(r, b), { k: 'log' }) : null,
          files && files.fsId && r.path ? act('📂 폴더로', '파일 화면에서 이 스크립트가 있는 폴더를 엽니다', () => leave(() => Everywhere.openFile(files.remote, { p: r.path }, true)), { k: 'dir' }) : null,
          files && files.fsId && r.path ? act('✎ 열기', '편집기로 봅니다', () => leave(() => Everywhere.openFile(files.remote, { p: r.path })), { k: 'edit' }) : null,
          act(this.watches.has(this.keyOf(host, r)) ? '🔔 알림 켜짐' : '🔔 끝나면 알리기', '끝났을 때 알려 줍니다 (성공했는지는 알 수 없습니다)', () => { this.toggleWatch(host, r); draw(); }, { k: 'bell', on: this.watches.has(this.keyOf(host, r)) }),
          act('■ 멈추기', closed ? '다른 계정이 실행한 것입니다. ⚙ 설정 → 연결 · 터미널에서 sudo 사용을 켜면 멈출 수 있습니다' : '이 스크립트와 딸린 프로그램을 멈춥니다', () => stop(r), { k: 'stop', danger: true, off: closed }))));
    };
    const draw = () => {
      const f = list.contains(document.activeElement) ? document.activeElement : null, at = f && [f.closest('.procs-row')?.dataset.pid, f.dataset.act], top = list.scrollTop;
      const text = input.value.trim().toLowerCase(), mine = (rows || []).filter((r) => r.own);
      const shown = (rows || []).filter((r) => (all || r.own) && (!text || `${r.path} ${r.name} ${r.args}`.toLowerCase().includes(text)));
      for (const b of seg.children) { const v = !!b.dataset.all; b.classList.toggle('on', v === all); b.textContent = `${v ? '모든 계정' : '내 계정'}${rows ? ' ' + (v ? rows : mine).length : ''}`; }
      list.replaceChildren(...shown.map(rowOf));
      if (!shown.length) list.append(el('div.muted.lp-none', !rows ? (problem || '⏳ 읽는 중…') : text ? '일치하는 것이 없습니다.' : all ? '서버에서 실행 중인 셸 스크립트가 없습니다.' : `내 계정으로 실행 중인 스크립트가 없습니다.${rows.length ? ` 다른 계정 것은 ${rows.length}개 있습니다.` : ''}`));
      foot.textContent = rows && problem ? `⚠ ${problem}` : '5초마다 새로 읽습니다. 셸(sh·bash·ksh 등)이 실행 중인 스크립트만 나오고, 서버의 보안 설정에 따라 다른 계정 것은 안 보일 수 있습니다.';
      list.scrollTop = top;
      if (at && at[0]) { const b = list.querySelector(`.procs-row[data-pid="${at[0]}"] [data-act="${at[1]}"]`); if (b) b.focus({ preventScroll: true }); }
    };
    const load = async () => {
      if (busy || gone) return;
      const id = this.idOf(tab);
      busy = true;
      try {
        if (!id) throw new Error('서버 연결이 끊겼습니다. 다시 연결되면 이어서 보여 줍니다.');
        const got = await api.call('procs:list', id);
        rows = got; problem = '';
        if (files && files.fsId === id) this.take(files, got);
      } catch (e) { problem = e.message; } finally { busy = false; }
      if (!gone && !held) draw(); // 누르고 있는 단추가 바뀌지 않게
    };
    /** 비밀번호가 필요하면 물어보고 다시. 취소하면 null */
    const withSudo = async (ch, r, opts, given) => {
      const id = this.idOf(tab);
      if (!id) throw new Error('서버 연결이 끊겼습니다.');
      const res = await api.call(ch, id, { pid: r.pid, start: r.start, line: r.line }, { ...opts, sudo: Settings.get('procSudo'), password: given });
      if (res.state !== 'password') return res;
      const pw = await promptText('sudo 비밀번호', `${host.profile.username || ''}@${host.profile.host} 의 sudo 비밀번호${res.wrong ? ' — 방금 것은 맞지 않습니다' : ''}`, '', { password: true, hint: '대개 로그인 비밀번호와 같습니다. 이번 접속 동안만 기억하고 저장하지 않습니다.' });
      return pw ? withSudo(ch, r, opts, pw) : null;
    };
    const showLogs = async (r, btn) => {
      try {
        let logs = r.logs;
        if (!r.own) { const res = await withSudo('procs:logs', r, {}); if (!res) return; if (res.state === 'gone') return toast('이미 끝난 스크립트입니다.', 'info'); logs = res.logs; }
        if (!logs.length) return toast('출력을 파일에 쓰고 있지 않습니다.', 'info', 3000);
        const go = (l) => leave(() => App.openTail({ profile: host.profile, path: l.path, raw: l.raw, name: l.path.split('/').pop() }));
        if (logs.length === 1) return go(logs[0]);
        const b = btn.getBoundingClientRect();
        showMenu(b.left, b.bottom + 2, logs.map((l) => ({ label: l.path, action: () => go(l) })));
      } catch (e) { toast(e.message, 'error', 6000); }
    };
    const stop = async (r) => {
      const with_ = r.kids.length ? `\n함께 멈추는 것: ${r.kids.slice(0, 12).join(', ')}${r.kids.length > 12 ? ` 외 ${r.kids.length - 12}개` : ''}` : '';
      if (!await confirmBox(`멈추기 — ${r.name}`, `${r.path || r.name}${r.args ? ' ' + r.args : ''}\n${r.own ? '' : `실행한 계정: ${r.user} (sudo 로 멈춥니다)\n`}시작한 지 ${fmtDuration(r.secs)} · ${this.byOf(r)[0]}${with_}\n\n하던 일이 중간에 끊기고 ${hot('이어서 할 수 없습니다')}.`, { ok: '멈추기', danger: true })) return;
      try {
        let res = await withSudo('procs:stop', r, {});
        if (res && res.state === 'left' && !res.foreign && await confirmBox('아직 멈추지 않았습니다', `멈추라는 신호를 보냈지만 아직 돌고 있습니다: ${res.left.join(', ')}\n\n마무리 작업을 하는 중일 수 있습니다. 강제로 멈추면 ${hot('마무리 없이 바로 끊깁니다')}.`, { ok: '강제로 멈추기', danger: true })) res = await withSudo('procs:stop', r, { force: true });
        if (!res) return;
        if (res.state === 'done') { this.watches.delete(this.keyOf(host, r)); toast(`${r.name} 을(를) 멈췄습니다.`, 'ok', 2500); }
        else if (res.state === 'gone') toast('이미 끝난 스크립트입니다.', 'info', 2500);
        else toast(`아직 돌고 있습니다: ${res.left.join(', ')}${res.foreign ? '\n다른 계정으로 실행된 것이라 멈추지 못했습니다.' : ''}`, 'error', 6000);
      } catch (e) { toast(e.message, 'error', 7000); }
      load();
    };
    list.addEventListener('mousedown', () => { held = true; });
    const up = () => { if (held) setTimeout(() => { held = false; }, 0); };
    document.addEventListener('mouseup', up, true);
    draw();
    load();
    timer = setInterval(() => { if (!document.hidden) load(); }, this.EVERY);
    try {
      await modal({
        title: `🏃 서버에서 실행 중인 스크립트 — ${host.profile.name || host.profile.host}`, width: Math.min(980, window.innerWidth - 40),
        body: el('div', el('div.procs-top', seg, input, el('button.btn.small', { type: 'button', onclick: load }, '⟳ 새로 읽기')), list, foot),
        buttons: [{ label: '닫기', value: null }], onOpen: (_b, close) => { closeFn = close; },
      });
    } finally { gone = true; this.isOpen = false; clearInterval(timer); document.removeEventListener('mouseup', up, true); }
  },
};
