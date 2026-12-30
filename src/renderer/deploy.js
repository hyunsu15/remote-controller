'use strict';
/* 배포 도우미 화면: 배포 단계 추가, 서버별 진행 상황, 배포 기록, 이전 버전으로 되돌리기 (스크립트 탭 안에서 쓴다) */

const DEPLOY_HELP = `

배포 단계 (편집 칸 아래 "＋ 배포 단계 추가"로 넣으면 편합니다)
@local 내PC명령             내 PC 에서 실행 (빌드 등). 종료 코드가 0 이 아니면 실패. @local cd 폴더 는 다음 @local 에도 이어집니다
                         맨 앞에 적은 것은 서버에 접속하기 전에 한 번만 하고, 실패하면 서버는 건드리지 않습니다
                         30분까지 기다립니다 (앞에 @timeout 을 적으면 그만큼). 명령이 비밀번호 등을 물으면
                         앞줄에 @expect 물음 => {ask:이름} 을 적습니다. 이 값은 실행할 때 묻고 저장하지 않으며, 서버에는 보내지 않습니다
@upload 내PC경로 => 서버경로   파일이나 폴더 올리기. 덮어쓸 파일은 먼저 백업하고, 백업하지 못하면 올리지 않습니다
                         파일: 서버경로가 / 로 끝나면 그 폴더 안에. 폴더: 안의 내용이 서버 폴더 안에 들어갑니다
@backup 서버파일            명령으로 고칠 파일을 미리 백업 (되돌리기에 포함)
@check 명령                종료 코드가 0 이 아니면 실패. 터미널과 따로 접속 계정의 홈 폴더에서 실행 (cd·su 는 이어지지 않음)
@log 서버파일 => 성공 패턴 !! 실패 패턴
                         올린 뒤 새로 쌓이는 줄에 성공 패턴이 나올 때까지 대기 (@timeout 까지). !! 뒤는 없어도 됩니다
경로에 빈칸이 있어도 그대로 쓰고, => 가 들어 있으면 큰따옴표로 감쌉니다. {user} {host} {port} 를 쓸 수 있습니다.`;

const Deploy = {
  runs: new Map(),   // 실행 번호 → 메인이 알려 준 진행 상황
  waiters: new Set(),
  tabs: new Map(),   // 실행 번호 + 서버 → 터미널 탭
  stopping: new Set(),
  BY: { window: '스크립트 창', terminal: '터미널', schedule: '예약', manual: '백그라운드' },
  ST: { waiting: ['·', '대기 중'], running: ['▶', '진행 중'], ok: ['✔', '완료'], error: ['✘', '실패'], stopped: ['■', '중지됨'], skipped: ['―', '시작 안 함'] },
  NOTE: '명령으로 바꾼 것(DB 변경, 재시작 등)은 되돌리지 않습니다. 되돌린 뒤 필요한 명령(재시작 등)은 직접 실행하세요.',

  has: (content) => /^\s*@(local|upload|backup|check|log)(\s|$)/im.test(content || ''),

  /* ---------- 편집 칸에 배포 단계 넣기 ---------- */
  async addStep(ta) {
    const type = el('select.input', [['local', '내 PC 에서 명령 실행 (빌드 등)'], ['upload', '파일·폴더 올리기 (있던 파일은 먼저 백업)'], ['log', '로그에 성공 메시지가 나올 때까지 기다리기'], ['check', '확인 명령 (실패하면 배포를 멈춤)'], ['backup', '서버 파일 백업만 (명령으로 고치기 전에)']].map(([v, l]) => el('option', { value: v }, l)));
    const local = el('input.input', { placeholder: PC.win ? '예) C:\\배포\\myapp.war' : '예) /home/me/deploy/myapp.war', spellcheck: false });
    const remote = el('input.input', { spellcheck: false }), cmd = el('input.input.mono', { placeholder: '예) systemctl is-active myapp', spellcheck: false });
    type.value = 'upload';
    const dir = el('input.input', { placeholder: PC.win ? '예) C:\\work\\myapp' : '예) /home/me/work/myapp', spellcheck: false });
    const ok = el('input.input', { placeholder: '예) Started', spellcheck: false }), fail = el('input.input', { placeholder: '(선택) 예) ERROR|Exception', spellcheck: false });
    const pick = (label, channel, to = local) => el('button.btn.small', { type: 'button', onclick: async () => { const r = await api.call(channel); if (r) { to.value = r; draw(); } } }, label);
    const row = (label, input, hint) => el('div.form-row', el('label.form-label', label), el('div.form-input', input, hint));
    const rh = el('div.hint'), view = el('div.dep-line.mono');
    const ch = el('div.hint');
    const rows = {
      dir: row('폴더', el('div.inline', dir, pick('폴더…', 'dialog:openDir', dir)), el('div.hint', '이 폴더에서 실행합니다. 앞에서 이미 정했으면 비워 두세요.')),
      local: row('내 PC', el('div.inline', local, pick('파일…', 'dialog:openFile'), pick('폴더…', 'dialog:openDir'))),
      remote: row('서버 경로', remote, rh),
      cmd: row('명령', cmd, ch),
      ok: row('성공 패턴', ok, el('div.hint', '새로 쌓이는 줄에서 찾습니다 (정규식, 앞에 (?i) 를 붙이면 대소문자 무시).')),
      fail: row('실패 패턴', fail),
    };
    const USE = { local: ['dir', 'cmd'], upload: ['local', 'remote'], backup: ['remote'], check: ['cmd'], log: ['remote', 'ok', 'fail'] };
    const HOLD = { upload: '예) /opt/myapp/myapp.war', backup: '예) /opt/myapp/conf/app.properties', log: '예) /opt/myapp/logs/myapp.log' };
    const q = (s) => (/=>/.test(s) ? `"${s}"` : s);
    const line = () => {
      const [l, r] = [local.value.trim(), remote.value.trim()];
      return { local: `${dir.value.trim() ? `@local cd ${dir.value.trim()}\n` : ''}@local ${cmd.value.trim()}`, upload: `@upload ${q(l)} => ${r}`, backup: `@backup ${r}`, check: `@check ${cmd.value.trim()}`, log: `@log ${q(r)} => ${ok.value.trim()}${fail.value.trim() ? ' !! ' + fail.value.trim() : ''}` }[type.value];
    };
    const draw = () => {
      for (const [k, r] of Object.entries(rows)) r.classList.toggle('hidden', !USE[type.value].includes(k));
      remote.placeholder = HOLD[type.value] || '';
      rh.textContent = type.value === 'upload' ? '파일은 / 로 끝내면 그 폴더 안에 같은 이름으로 올립니다. 폴더를 고르면 그 안의 내용이 이 폴더 안에 들어갑니다.' : '';
      cmd.placeholder = type.value === 'local' ? (PC.win ? '예) .\\gradlew.bat clean build' : '예) ./gradlew clean build') : '예) systemctl is-active myapp';
      ch.textContent = (type.value === 'local' ? '스크립트 맨 앞에 두면 서버에 접속하기 전에 한 번만 실행합니다.' : '터미널과 따로 접속 계정의 홈 폴더에서 실행합니다.') + ' 종료 코드가 0 이 아니면 거기서 멈춥니다.';
      view.textContent = line();
    };
    const body = el('div', row('할 일', type), ...Object.values(rows), el('div.field-label', '넣을 줄'), view,
      el('div.hint', '서버에서 칠 명령(재시작 등)은 편집 칸에 그냥 한 줄로 적으면 됩니다.'));
    body.addEventListener('input', () => { $$('.field-err', body).forEach((x) => x.remove()); draw(); });
    draw();
    const v = await modal({
      title: '배포 단계 추가', width: 620, body, sticky: true, first: type,
      buttons: [{ label: '취소', value: null }, { label: '넣기', primary: true, value: line,
        validate: async () => {
          try { await api.call('deploy:check', { content: line() }, []); return true; } catch (e) {
            const at = USE[type.value].map((k) => ({ dir, local, remote, cmd, ok, fail })[k]);
            fieldError(at.find((i) => i !== fail && i !== dir && !i.value.trim()) || (type.value === 'local' ? (/폴더가 없/.test(e.message) ? dir : cmd) : /내 PC/.test(e.message) ? local : at[at.length > 1 && type.value === 'upload' ? 1 : 0]), e.message.split('\n')[0].replace(/^\d번째 줄: /, ''));
            return false;
          }
        } }],
    });
    if (!v) return;
    // 커서가 있는 줄 다음에 (빈 줄이면 그 자리에)
    const s = ta.value, at = ta.selectionStart;
    const from = s.lastIndexOf('\n', at - 1) + 1, nl = s.indexOf('\n', at), end = nl < 0 ? s.length : nl;
    ta.focus();
    if (s.slice(from, end).trim()) { ta.setSelectionRange(end, end); document.execCommand('insertText', false, '\n' + v); } else { ta.setSelectionRange(from, end); document.execCommand('insertText', false, v); }
  },

  /* ---------- 실행 ---------- */
  /** {ask:이름} 의 입력 칸들. value(): { 이름: 값 } */
  askFields(names) {
    const inputs = names.map((n) => [n, el('input.input', { type: 'password', autocomplete: 'off' })]);
    return {
      first: inputs.length ? inputs[0][1] : null,
      body: inputs.length ? [...inputs.map(([n, i]) => el('div.form-row', el('label.form-label', n), el('div.form-input', i))), el('div.hint', '이번 실행에만 쓰고 저장하지 않습니다.')] : null,
      value: () => Object.fromEntries(inputs.map(([n, i]) => [n, i.value])),
      validate: () => { const e = inputs.find(([, i]) => !i.value); if (e) fieldError(e[1], '입력하세요.'); return !e; },
    };
  },

  /** 실행할 때 물어볼 것이 있으면 묻는다. 취소하면 null */
  async askAnswers(names, title) {
    if (!names.length) return {};
    const f = this.askFields(names);
    return modal({ title, width: 460, body: el('div', f.body), sticky: true, first: f.first, buttons: [{ label: '취소', value: null }, { label: '▶ 실행', primary: true, value: f.value, validate: f.validate }] });
  },

  /** 고른 서버에서 실행. 서버마다 터미널 탭을 열고, 진행 상황은 스크립트 창에 보인다 */
  async start(view, sc, targets, chk) {
    const word = chk.deploy ? '배포' : '실행';
    const prep = chk.locals.some((x) => x.once); // 접속하기 전에 내 PC 에서 할 일
    const ask = this.askFields(chk.asks);
    const answers = await modal({
      title: chk.deploy ? '🚀 배포' : '스크립트 실행', width: 600,
      body: el('div',
        el('div', targets.length > 1 ? (chk.oneByOne ? `서버 ${targets.length}곳에 이 순서로 한 곳씩 ${word}합니다. 실패하면 남은 서버는 시작하지 않습니다.` : `서버 ${targets.length}곳에서 한꺼번에 ${word}합니다. 한 곳이 실패해도 나머지는 계속됩니다.`) : `"${sc.name}" 을(를) 실행합니다.`),
        targets.length > 1 && chk.oneByOne && chk.blind ? el('div.hint.warn-text', BLIND_NOTE) : null,
        el('ol.dep-servers', targets.map((p) => el('li', el('b', p.name || p.host), el('span.muted.small', ' ' + Profiles.addrOf(p))))),
        chk.locals.length ? [el('div.field-label', '내 PC 에서 실행할 명령'), el('div.dep-ups', chk.locals.map((x) => el('div', el('span.mono', x.cmd), x.once ? null : el('span.muted.small', '  서버마다')))),
          prep ? el('div.hint', '접속하기 전에 한 번만 실행하고, 실패하면 서버는 건드리지 않습니다.') : null] : null,
        ask.body ? [el('div.field-label', '실행할 때 넣을 값'), ask.body] : null,
        chk.uploads.length ? [el('div.field-label', '올릴 것'), el('div.dep-ups', chk.uploads.map((u) => el('div', el('span.mono', u.local), ' → ', el('span.mono', u.remote), el('span.muted.small', u.late ? '  내 PC 명령이 끝난 뒤 확인' : `  ${u.dir ? `파일 ${u.files}개, ` : ''}${fmtSize(u.bytes)}`))))] : null,
        chk.deploy ? el('div.hint', '덮어쓰는 파일은 먼저 백업하므로 이전 버전으로 되돌릴 수 있습니다 (30일). ' + this.NOTE) : null),
      first: ask.first || undefined,
      buttons: [{ label: '취소', value: null }, { label: chk.deploy ? '배포 시작' : '실행', primary: true, focus: !ask.first, value: ask.value, validate: ask.validate }],
    });
    if (!answers) return;
    sc = { ...sc, answers };
    let run;
    try { run = await api.call('deploy:begin', sc, targets.map((p) => p.id)); } catch (e) { return toast(`${word}를 시작하지 못했습니다: ` + e.message, 'error', 6000); }
    this.runs.set(run.id, run);
    this.show(view, run.id, prep);
    const one = async (p) => {
      const tab = App.openTerminal(p);
      tab.scriptName = sc.name;
      App.numberTabs();
      if (App.tabs.includes(view)) App.activate(view); // 진행 상황이 보이게 스크립트 창에 머문다
      this.tabs.set(run.id + p.id, tab);
      this.paint(run.id);
      const why = await this.whenOpen(tab, run.id);
      if (why) return api.call('deploy:fail', run.id, p.id, why);
      try { await api.call('term:runScript', tab.termId, sc, run.id); } catch (e) { return api.call('deploy:fail', run.id, p.id, e.message); }
      await this.ended(run.id, p.id);
    };
    try {
      // 빌드가 실패하면 까닭은 진행 상황에 보인다
      if (prep) { try { await api.call('deploy:prepare', run.id, sc, targets.map((p) => p.id)); } catch (_) { return; } }
      if (this.stopping.has(run.id)) return;
      if (!chk.oneByOne) await Promise.all(targets.map(one));
      else {
        for (const p of targets) {
          if (this.stopping.has(run.id)) break;
          await one(p);
          if (this.server(run.id, p.id).status !== 'ok') break;
        }
      }
    } finally {
      await api.call('deploy:finish', run.id);
      this.stopping.delete(run.id);
      for (const p of targets) this.tabs.delete(run.id + p.id);
    }
  },

  server(runId, pid) { return this.runs.get(runId).servers.find((s) => s.pid === pid) || {}; },

  /** 터미널이 연결되면 null, 아니면 까닭 (비밀번호를 묻는 동안은 기다린다) */
  async whenOpen(tab, runId) {
    for (;;) {
      if (tab.state === 'open' && tab.termId) return null;
      if (this.stopping.has(runId)) return '연결하는 중에 멈췄습니다.';
      if (!App.tabs.includes(tab)) return '터미널 탭을 닫았습니다.';
      if (tab.state === 'closed') return '연결하지 못했습니다. 터미널 탭에서 까닭을 확인하세요.';
      await new Promise((r) => setTimeout(r, 200));
    }
  },

  ended(runId, pid) {
    return new Promise((resolve) => {
      const look = () => { if (!['waiting', 'running'].includes(this.server(runId, pid).status)) { this.waiters.delete(look); resolve(); } };
      this.waiters.add(look);
      look();
    });
  },

  stop(runId) {
    this.stopping.add(runId);
    api.call('deploy:stopLocal', runId);
    for (const s of this.runs.get(runId).servers) {
      const tab = this.tabs.get(runId + s.pid);
      if (s.status === 'running' && tab && tab.termId) api.call('term:stopScript', tab.termId);
    }
    this.paint(runId);
  },

  /* ---------- 진행 상황 (스크립트 창 아래쪽) ---------- */
  panel() { return el('div.dep-panel.hidden'); },

  show(view, runId, prep) {
    const run = this.runs.get(runId), box = view.deployEl;
    const word = run.deploy ? '배포' : '실행';
    box.innerHTML = '';
    box.classList.remove('hidden');
    const p = this.live = { runId, word, view, head: el('b'), rows: new Map() };
    p.stop = el('button.btn.small.danger', { type: 'button', onclick: () => this.stop(runId) }, '■ 멈추기');
    p.undo = el('button.btn.small', { type: 'button', onclick: () => this.undo(runId) }, '↩ 이전 버전으로 되돌리기…');
    p.close = el('button.btn.small', { type: 'button', onclick: () => { box.classList.add('hidden'); this.live = null; } }, '닫기');
    box.append(el('div.dep-head', p.head, el('span.spacer'), p.stop, p.undo, p.close));
    if (prep) {
      // 내 PC 에서 하는 일: 하는 동안과 실패했을 때 출력을 펼쳐 둔다
      const r = p.local = { st: el('span.dep-st'), msg: el('span.dep-msg'), step: el('span.muted.small'), out: el('pre.dep-out.mono') };
      r.fold = el('button.btn.small', { type: 'button', onclick: () => { r.open = !r.isOpen; this.paint(runId); } }, '');
      r.el = el('div.dep-row', r.st, el('span.dep-name', '내 PC'), r.step, r.msg, r.fold);
      box.append(r.el, r.out);
    }
    for (const s of run.servers) {
      const r = { st: el('span.dep-st'), msg: el('span.dep-msg'), step: el('span.muted.small') };
      r.term = el('button.btn.small', { type: 'button', onclick: () => { const t = r.tab; if (App.tabs.includes(t)) App.activate(t); else toast('터미널 탭을 닫았습니다.', 'info'); } }, '터미널 보기');
      r.undo = el('button.btn.small', { type: 'button', onclick: () => this.undo(runId, [s.pid]) }, '↩ 되돌리기…');
      r.el = el('div.dep-row', { dataset: { id: s.pid } }, r.st, el('span.dep-name', s.name), r.step, r.msg, r.term, r.undo);
      p.rows.set(s.pid, r);
      box.append(r.el);
    }
    this.paint(runId);
    placeToasts();
  },

  /** 버튼을 누르는 중에 사라지지 않게 다시 만들지 않고 글자만 바꾼다 */
  paint(runId) {
    const p = this.live, run = this.runs.get(runId);
    if (!p || p.runId !== runId || !run) return;
    const on = run.status === 'running';
    const [n, all] = [run.servers.filter((s) => s.status === 'ok').length, run.servers.length];
    p.head.textContent = on ? `▶ ${p.word} 중: ${run.name} (${n}/${all})` : `${this.ST[run.status][0]} ${p.word} ${this.ST[run.status][1]}: ${run.name}${all > 1 ? ` (${n}/${all}곳 완료)` : ''}`;
    p.head.className = on ? '' : run.status;
    p.stop.classList.toggle('hidden', !on);
    p.stop.disabled = this.stopping.has(runId);
    p.close.classList.toggle('hidden', on);
    p.undo.classList.toggle('hidden', on || run.servers.filter((s) => s.canUndo).length < (all > 1 ? 2 : 1));
    p.undo.textContent = all > 1 ? '↩ 모두 이전 버전으로 되돌리기…' : '↩ 이전 버전으로 되돌리기…';
    if (p.local) {
      const r = p.local, L = run.local || { status: on ? 'waiting' : 'skipped', message: '', out: '' };
      r.el.className = 'dep-row ' + L.status;
      r.st.textContent = this.ST[L.status].join(' ');
      r.step.textContent = L.status === 'running' ? `${L.step}/${L.total}` : '';
      r.msg.textContent = r.msg.title = L.message;
      const open = r.isOpen = r.open == null ? L.status !== 'ok' : r.open;
      r.fold.textContent = open ? '출력 접기' : '출력 보기';
      r.fold.classList.toggle('hidden', !L.out);
      r.out.classList.toggle('hidden', !open || !L.out);
      if (r.out.textContent !== L.out) {
        const end = r.out.scrollHeight - r.out.scrollTop - r.out.clientHeight < 30; // 위로 올려 보는 중이면 그대로 둔다
        r.out.textContent = L.out;
        if (end) r.out.scrollTop = r.out.scrollHeight;
      }
    }
    for (const s of run.servers) {
      const r = p.rows.get(s.pid), [icon, label] = this.ST[s.status];
      r.el.className = 'dep-row ' + s.status;
      r.st.textContent = `${icon} ${label}`;
      r.step.textContent = s.status === 'running' && s.total ? `${s.step}/${s.total}` : '';
      r.msg.textContent = r.msg.title = this.serverText(s);
      r.tab = r.tab || this.tabs.get(runId + s.pid);
      r.term.classList.toggle('hidden', !r.tab);
      r.undo.classList.toggle('hidden', on || !s.canUndo || all < 2);
    }
  },

  /** 이 터미널의 결과가 지금 보이는 진행 상황에 나오는지 (그러면 알림을 또 띄우지 않는다) */
  watching(tab) {
    const p = this.live;
    return !!p && App.active === p.view && [...p.rows.values()].some((r) => r.tab === tab) && this.runs.get(p.runId).status === 'running';
  },

  serverText(s) {
    const parts = [];
    if (s.status === 'running' || s.status === 'error' || s.status === 'stopped') parts.push(s.message);
    if (!['waiting', 'running'].includes(s.status) && s.sent) parts.push(`파일 ${s.sent}개 올림${s.created ? ` (새 파일 ${s.created}개)` : ''}`);
    if (s.rollback) parts.push(`${s.rollback.error ? '✘ 되돌리기 실패: ' + s.rollback.error.split('\n')[0] : `↩ 되돌림 ${fmtDate(s.rollback.at)}`}${s.rollback.left ? ` (남은 파일 ${s.rollback.left}개)` : ''}`);
    return parts.filter(Boolean).join(' · ');
  },

  /* ---------- 배포 기록 ---------- */
  /** 기록 한 건. 펼치면 서버마다의 결과 */
  runRow(run, named) {
    const cnt = {};
    for (const s of run.servers) cnt[s.status] = (cnt[s.status] || 0) + 1;
    const sum = Object.entries(cnt).map(([k, v]) => `${this.ST[k][1]} ${v}`).join(' · ');
    const can = run.servers.filter((s) => s.canUndo).length;
    return el('details.dep-run', { open: false },
      el('summary', el('span.dep-st.' + run.status, this.ST[run.status][0]), el('span', fmtDate(run.startedAt)), named ? el('b.dep-title', run.name) : null,
        el('span.muted.small', this.BY[run.trigger] || ''), el('span.dep-msg', run.servers.length > 1 ? `서버 ${run.servers.length}곳: ${sum}` : [run.servers[0].name, this.serverText(run.servers[0]) || sum].join(' · ')),
        can ? el('button.btn.small', { type: 'button', onclick: (e) => { e.preventDefault(); this.undo(run.id); } }, run.servers.length > 1 ? '↩ 모두 되돌리기…' : '↩ 되돌리기…') : null),
      run.local ? el('div.dep-row.' + run.local.status, el('span.dep-st', this.ST[run.local.status].join(' ')), el('span.dep-name', '내 PC'), el('span.dep-msg', { title: run.local.out }, run.local.message)) : null,
      run.servers.map((s) => el('div.dep-row.' + s.status, el('span.dep-st', this.ST[s.status].join(' ')), el('span.dep-name', { title: s.addr }, s.name), el('span.dep-msg', { title: this.serverText(s) }, this.serverText(s)),
        s.canUndo && run.servers.length > 1 ? el('button.btn.small', { type: 'button', onclick: () => this.undo(run.id, [s.pid]) }, '↩ 되돌리기…') : null)));
  },

  async fill(box, scriptId, named) {
    const seq = box.seq = (box.seq || 0) + 1;
    const list = await api.call('deploy:list', scriptId || null);
    if (seq !== box.seq) return -1; // 더 나중에 시작한 갱신이 있음
    const open = new Set($$('details[open]', box).map((d) => d.dataset.id));
    box.innerHTML = '';
    for (const r of list) { const d = this.runRow(r, named); d.dataset.id = r.id; d.open = open.has(r.id); box.append(d); }
    if (!list.length) box.append(el('div.muted.small', '배포 기록이 없습니다.'));
    return list.length;
  },

  /** 편집 화면의 접힌 칸. 이 스크립트로 배포한 적이 있을 때만 after 다음에 넣는다. id(): 지금 스크립트 (새로 만든 것은 저장한 뒤에 생김) */
  history(id, after) {
    const box = el('div.dep-hist');
    const fold = el('details.adv', el('summary', '🚀 배포 기록 · 되돌리기', el('span.muted.small', '  이 스크립트로 배포한 것')), box);
    this.refreshHist = async () => { if (id() && await this.fill(box, id()) > 0 && after.isConnected && !fold.isConnected) after.after(fold); };
    this.refreshHist();
  },

  /** 모든 배포 기록 (터미널에서 바로 실행한 것, 지운 스크립트로 한 것까지) */
  async openHistory() {
    const box = el('div.dep-hist.all');
    await this.fill(box, null, true);
    this.refreshAll = () => this.fill(box, null, true);
    await modal({ title: '🚀 배포 기록 · 되돌리기', width: Math.min(900, window.innerWidth - 80), body: el('div', box, el('div.hint', '백업은 30일 동안 보관합니다. ' + this.NOTE)), buttons: [{ label: '닫기', value: null, primary: true, focus: true }] });
    this.refreshAll = null;
  },

  /* ---------- 이전 버전으로 되돌리기 ---------- */
  async undo(runId, pids) {
    const wait = toast('서버의 지금 파일을 확인하는 중…', 'info', 60000);
    const overrides = {};
    let plan;
    try {
      for (;;) {
        plan = await api.call('deploy:plan', runId, pids || null, overrides);
        // 비밀번호를 저장하지 않은 서버: 물어보고 다시
        const bad = plan.servers.find((s) => s.auth && overrides[s.pid] !== null && Profiles.byId(s.pid));
        if (!bad) break;
        const p = Profiles.byId(bad.pid);
        overrides[bad.pid] = await Profiles.askAfterAuthFail(p, bad.error, overrides[bad.pid] || {});
      }
    } catch (e) { return toast('되돌릴 준비를 하지 못했습니다: ' + e.message, 'error', 6000); } finally { wait.remove(); }
    for (const [pid, ov] of Object.entries(overrides)) if (ov) Profiles.keepPassword(Profiles.byId(pid), ov);
    if (!plan.servers.length) return toast('되돌릴 파일이 없습니다.', 'info');

    const picks = new Map();
    const LABEL = { restore: '이전 내용으로', delete: '지움 (새로 올린 파일)', none: '그대로', missing: '되돌릴 수 없음' };
    const fileRow = (s, f) => {
      const can = f.act === 'restore' || f.act === 'delete';
      const cb = el('input', { type: 'checkbox', disabled: !can, checked: can && !f.changed });
      if (can) picks.set(cb, [s.pid, f.path]);
      const warn = f.changed ? '⚠ ' + f.changed : f.unknown ? '⚠ ' + f.unknown : f.why || '';
      return el('label.dep-file.' + f.act + (f.changed || f.unknown ? '.changed' : ''), cb, el('span.dep-act', LABEL[f.act]),
        el('span.dep-path', el('span.mono', f.path), f.act === 'restore' ? el('span.muted.small', `  ${fmtSize(f.size)}${f.mtime ? ', ' + fmtDate(f.mtime) : ''}`) : null, warn ? el('div.small', warn) : null));
    };
    const changed = plan.servers.reduce((n, s) => n + s.files.filter((f) => f.changed).length, 0);
    const body = el('div',
      el('div', `${fmtDate(plan.startedAt)} "${plan.name}" 배포 전으로 되돌립니다. 지금 서버에 있는 내용도 먼저 백업합니다.`),
      changed ? el('div.warn', `⚠ 배포한 뒤 서버에서 바뀐 파일이 ${changed}개 있습니다. 되돌리면 그 내용이 없어지므로 직접 골라야 되돌립니다.`) : null,
      plan.servers.map((s) => el('div.dep-srv', el('div.field-label', s.name, el('span.muted.small', '  ' + s.addr)),
        s.error ? el('div.err.pre', s.error) : s.files.map((f) => fileRow(s, f)),
        s.dirs.length ? el('div.hint', `새로 만든 폴더는 지우지 않습니다: ${s.dirs.join(', ')}`) : null)),
      el('div.dep-warn', this.NOTE));
    const chosen = () => [...picks].filter(([cb]) => cb.checked);
    const can = picks.size > 0;
    const go = await modal({
      title: '↩ 이전 버전으로 되돌리기', width: Math.min(820, window.innerWidth - 80), body, sticky: true,
      buttons: can ? [{ label: '취소', value: false, focus: true }, { label: '고른 파일 되돌리기', danger: true, value: true,
        validate: () => { if (!chosen().length) { toast('되돌릴 파일을 고르세요.', 'error'); return false; } return true; } }] : [{ label: '닫기', value: false, primary: true, focus: true }],
    });
    if (!go) return;
    const pick = {};
    for (const [, [pid, p]] of chosen()) (pick[pid] = pick[pid] || []).push(p);
    const busy = toast('되돌리는 중…', 'info', 10 * 60000);
    try {
      const res = await api.call('deploy:rollback', plan.id, pick);
      const bad = res.filter((r) => r.error);
      const text = res.map((r) => `${r.name}: ${r.restored || r.deleted || !r.error ? `이전 내용으로 ${r.restored}개, 지움 ${r.deleted}개${r.left ? `, 남은 파일 ${r.left}개` : ''}` : ''}${r.error ? `${r.restored || r.deleted ? '\n' : ''}✘ ${r.error}` : ''}`).join('\n');
      if (bad.length) await modal({ title: '되돌리지 못한 서버가 있습니다', width: 620, body: el('div', el('div.pre', text), el('div.dep-warn', this.NOTE)), buttons: [{ label: '확인', value: null, primary: true, focus: true }] });
      else toast(`↩ 이전 버전으로 되돌렸습니다.\n${text}\n재시작 같은 명령은 직접 실행하세요.`, 'ok', 8000);
    } catch (e) { toast('되돌리기 실패: ' + e.message, 'error', 8000); } finally { busy.remove(); }
  },

  /** 실패했는데 이미 올린 파일이 있으면 어느 화면에 있든 되돌리기를 권한다 (스스로 되돌리지는 않음) */
  offer(run) {
    if (!run.deploy || run.status === 'ok' || !run.servers.some((s) => s.canUndo)) return;
    if (this.live && this.live.runId === run.id && App.active === this.live.view) return; // 진행 상황에 버튼이 보임
    const t = toast([`✘ ${run.name}: 배포가 끝나지 않았는데 이미 올린 파일이 있습니다.`,
      el('div.toast-btns', el('button.btn.small.primary', { type: 'button', onclick: () => { t.remove(); this.undo(run.id); } }, '↩ 이전 버전으로 되돌리기…'),
        el('button.btn.small', { type: 'button', onclick: () => t.remove() }, '그대로 두기'))], 'error', 20000);
  },
};

api.on('deploy:update', (run) => {
  if (Deploy.runs.has(run.id)) { Deploy.runs.set(run.id, run); for (const w of [...Deploy.waiters]) w(); Deploy.paint(run.id); }
  if (run.status === 'running') return;
  if (Deploy.refreshHist) Deploy.refreshHist();
  if (Deploy.refreshAll) Deploy.refreshAll();
});
api.on('deploy:done', (run) => Deploy.offer(run));
