'use strict';
/* 전송 대기열 패널 */

const LIVE = ['queued', 'running'];

const NOBAK_TIP = '이전 내용을 보관하지 못한 파일을 보관하지 않고 덮어쓰거나 지웁니다. 그 파일은 되돌릴 수 없습니다';
const RETRY_TIP = '끝낸 파일은 건너뛰고, 보내다 만 파일은 이어서 보냅니다. 나머지는 처음에 고른 대로 하고, 고르지 않았으면 다시 묻습니다. 서버 연결이 끊겼으면 먼저 다시 연결합니다';

/** 새 이름으로 저장했으면 "todo.txt → todo (1).txt" */
const jobName = (j) => (j.savedAs ? `${j.name} → ${j.savedAs}` : j.name);

const Transfers = {
  jobs: new Map(),
  live: new Map(), // jobs 가운데 대기·진행 중인 것
  bad: new Map(), // 실패한 것
  done: 0, // 완료한 수
  last: null, // 가장 나중에 끝난 것
  rows: new Map(),
  dirty: new Set(), // 소식이 왔지만 아직 줄을 고치지 않은 것. 접혀 있는 동안은 쌓아 두고 펼칠 때 그린다
  speed: new Map(), // id → {t, bytes, bps}
  batches: new Map(), // 한 번에 보낸 묶음: 탭·방향·받는 폴더 → Map(id → job). 다 끝나면 토스트 하나로 알린다

  seen: new Set(), // ✕ 로 닫은 실패: 목록에는 남지만 한 줄에는 더 알리지 않는다

  init() {
    $('#xferPolicy').value = this.policy;
    api.call('xfer:policy', this.policy);
    $('#xferPolicy').addEventListener('change', (e) => this.setPolicy(e.target.value));
    $('#btnXferClear').addEventListener('click', async () => {
      await api.call('xfer:clear');
      for (const [id, j] of this.jobs) if (!LIVE.includes(j.status)) this.drop(id);
      this.summary();
    });
    // 줄의 빈 곳 어디를 눌러도 펼치고 접는다
    $('#xferPanel .xfer-head').addEventListener('click', (e) => { if (!e.target.closest('button, select, label')) this.toggle(); });
    $('#btnXferToggle').addEventListener('click', () => this.toggle());
    $('#xferPolicyNow').addEventListener('click', () => { this.byUser(true); $('#xferPolicy').focus(); });
    $('#btnXferCancel').addEventListener('click', () => { const a = this.activeJobs; if (a.length === 1) api.call('xfer:cancel', a[0].id); });
    $('#btnXferRetry').addEventListener('click', () => this.retry(this.failed));
    $('#btnXferRetry').after(el('button.btn.small.hidden#btnXferNoBak', { type: 'button', title: NOBAK_TIP, onclick: () => this.retry(this.failed.filter((j) => j.bakFailed), { noBackup: true }) }, '보관하지 않고 다시 시도'));
    $('#btnXferDismiss').addEventListener('click', () => { for (const j of this.failed) this.seen.add(j.id); this.summary(); });
    // 한 줄 아니면 펼친 목록, 둘 중 하나. 사용자가 누를 때만 바뀐다 (전송이나 오류 때문에 화면이 밀리지 않게)
    this.setHeight();
    this.collapse(localStorage.getItem('xferPinned') !== 'yes');
    const bar = $('#splitter-xfer');
    let before = null; // 끌기 전 높이
    bar.addEventListener('mousedown', () => { before = localStorage.getItem('xferHeight'); });
    makeSplitter(bar, {
      cursor: 'row-resize',
      onMove: (_dx, dy, ev) => {
        if (this.collapsed && Math.abs(dy) < 4) return; // 더블클릭하다 조금 움직인 것
        const h = $('#main').getBoundingClientRect().bottom - ev.clientY;
        // 제목과 한 줄만 남는 어중간한 높이는 없다: 작게 끌면 한 줄로 접는다
        if (h < this.MIN_H * 0.6) {
          if (this.collapsed) return;
          if (before) localStorage.setItem('xferHeight', before); else localStorage.removeItem('xferHeight'); // 다시 펼치면 끌기 전 높이로
          this.setHeight();
          return this.byUser(false);
        }
        this.big = false;
        localStorage.setItem('xferHeight', String(Math.round(Math.max(this.MIN_H, h))));
        this.setHeight();
        if (this.collapsed) this.byUser(true);
      },
    });
    bar.addEventListener('dblclick', () => {
      if (this.collapsed) return this.byUser(true);
      this.big = !this.big;
      this.setHeight();
      window.dispatchEvent(new Event('resize'));
    });
    api.on('xfer:update', (j) => this.update(j));
    api.on('xfer:ask', (q) => this.ask(q));
    this.summary();
  },
  /** 같은 이름이 있으면: 전송 줄과 환경 설정에서 바꾼다 */
  get policy() { return localStorage.getItem('xferPolicy') || 'ask'; },
  setPolicy(v) {
    localStorage.setItem('xferPolicy', v);
    $('#xferPolicy').value = v;
    api.call('xfer:policy', v);
    this.summary();
  },
  MIN_H: 170, // 펼친 목록의 최소 높이 (제목 + 세 항목쯤)

  get collapsed() { return $('#xferPanel').classList.contains('collapsed'); },
  get activeJobs() { return [...this.live.values()]; },
  /** 아직 다시 시도하지도 닫지도 않은 실패 (먼저 실패한 것부터) */
  get failed() { return [...this.bad.values()].filter((j) => !this.seen.has(j.id)); },
  toggle() { this.byUser(this.collapsed); },

  /** 사용자가 직접 펼치거나 접음: 다음에 켤 때도 그대로 */
  byUser(open) {
    localStorage.setItem('xferPinned', open ? 'yes' : 'no');
    this.collapse(!open);
  },

  /** 직접 정한 높이가 없으면 창 높이에 맞춘다 (작은 창에서 파일 목록이 안 보이게 되지 않게) */
  setHeight() {
    const h = parseInt(localStorage.getItem('xferHeight') || '0', 10);
    $('#xferPanel').style.height = this.big ? '60%' : h ? Math.max(this.MIN_H, h) + 'px' : `clamp(${this.MIN_H}px, 23%, 260px)`;
  },

  collapse(c) {
    const b = $('#btnXferToggle');
    $('#xferPanel').classList.toggle('collapsed', c);
    b.textContent = c ? '목록 ▴' : '접기 ▾';
    b.title = c ? '전송 목록 펼치기' : '전송 목록을 한 줄로 접기';
    b.setAttribute('aria-expanded', String(!c));
    $('#splitter-xfer').title = c ? '끌거나 더블클릭하면 전송 목록을 펼칩니다' : '끌어서 높이 조절 · 더블클릭하면 크게/원래 크기로';
    this.draw();
    window.dispatchEvent(new Event('resize'));
  },

  /** 목록에서 뺀다 */
  drop(id) {
    this.rows.get(id)?.remove();
    this.keep(id, null);
    for (const m of [this.rows, this.speed, this.seen, this.dirty]) m.delete(id);
  },

  /** 목록의 한 항목을 바꾸면서 수도 함께 고친다 (수천 개일 때 매번 다시 세지 않게). j 가 null 이면 뺀다 */
  keep(id, j) {
    const was = this.jobs.get(id);
    if (was && was.status === 'done') this.done--;
    if (j) this.jobs.set(id, j); else this.jobs.delete(id);
    if (j && j.status === 'done') this.done++;
    if (j && LIVE.includes(j.status)) this.live.set(id, j); else this.live.delete(id);
    if (j && j.status === 'error') this.bad.set(id, j); else this.bad.delete(id);
    if (j && j.endedAt && (!this.last || this.last.id === id || j.endedAt >= this.last.endedAt)) this.last = j;
    else if (this.last && this.last.id === id) this.last = [...this.jobs.values()].reduce((a, x) => (x.endedAt && (!a || x.endedAt >= a.endedAt) ? x : a), null);
  },

  /** 소식 하나. 화면은 0.1초에 한 번만 모아서 고친다 (작은 파일 수천 개면 소식이 1초에 수백 번 온다) */
  update(j) {
    const was = this.jobs.get(j.id);
    if (j.status === 'error' && !isLocalJob(j) && !(was && was.status === 'error')) {
      Notices.add(`${{ up: '업로드', down: '다운로드', relay: '서버 간 전송', scopy: '서버 안에서 복사' }[j.direction] || '전송'} 실패: ${j.name}\n${j.error}`, { where: j.label || '', same: j.direction + j.error });
    }
    this.keep(j.id, j);
    // 속도 계산 (이동 평균)
    const now = Date.now();
    const sp = this.speed.get(j.id);
    if (j.status === 'running') {
      if (!sp) this.speed.set(j.id, { t: now, bytes: j.doneBytes, bps: 0 });
      else if (now - sp.t >= 500) {
        const inst = ((j.doneBytes - sp.bytes) * 1000) / (now - sp.t);
        sp.bps = sp.bps ? sp.bps * 0.6 + inst * 0.4 : inst;
        sp.t = now; sp.bytes = j.doneBytes;
      }
    } else this.speed.delete(j.id);
    if (!isLocalJob(j)) this.tellDone(j);
    else if (j.status === 'error') toastOnce(j.id, `${j.direction === 'move' ? '이동' : '복사'} 실패: ${j.name} — ${j.error}`);
    this.dirty.add(j.id);
    const wait = 100 - (now - (this.drawnAt || 0));
    if (wait <= 0) this.draw();
    else if (!this.timer) this.timer = setTimeout(() => this.draw(), wait);
  },

  draw() {
    clearTimeout(this.timer);
    this.timer = null;
    this.drawnAt = Date.now();
    if (!this.collapsed) {
      for (const id of this.dirty) if (this.jobs.has(id)) this.drawRow(this.jobs.get(id));
      this.dirty.clear();
    }
    this.summary();
  },

  drawRow(j) {
    let row = this.rows.get(j.id);
    if (!row) {
      // 버튼은 상태가 바뀔 때만 새로 그린다 (진행률을 고칠 때마다 바뀌면 누르는 순간 사라져 안 눌린다)
      row = el('div.xrow', {
        ondblclick: (e) => { if (!e.target.closest('button')) this.show(this.jobs.get(j.id)); },
        oncontextmenu: (e) => { e.preventDefault(); this.rowMenu(e, this.jobs.get(j.id)); },
      }, el('div.xmain'), el('div.xact'));
      this.rows.set(j.id, row);
      $('#xferList').prepend(row);
    }
    const pct = j.totalBytes ? Math.min(100, (j.doneBytes / j.totalBytes) * 100) : (j.status === 'done' ? 100 : 0);
    const local = isLocalJob(j);
    const statusText = j.undone ? '되돌림' : {
      queued: '대기', running: j.backing ? '보관 중' : j.direction === 'move' ? '이동 중' : local || j.direction === 'scopy' ? '복사 중' : '전송 중', done: '완료', error: '실패', cancelled: '취소됨', skipped: '건너뜀',
    }[j.status];
    const DIR = { up: ['⬆', '업로드'], down: ['⬇', '다운로드'], relay: ['⇄', '서버 간 전송 (내 PC 를 거치지 않음)'], scopy: ['⧉', '서버 안에서 복사'], copy: ['⧉', '내 PC 복사'], move: ['➜', '내 PC 이동'] }[j.direction] || ['?', ''];
    const s = this.speed.get(j.id);
    const bps = s ? s.bps : 0;
    const eta = j.status === 'running' && bps > 0 && j.totalBytes ? fmtDuration((j.totalBytes - j.doneBytes) / bps) : '';
    const elapsed = j.endedAt && j.startedAt ? (j.endedAt - j.startedAt) / 1000 : 0;
    const avg = elapsed > 0 ? j.doneBytes / elapsed : 0;
    row.className = 'xrow ' + j.status + (j.undone ? ' undone' : '');
    row.firstChild.replaceChildren(
      el('span.xdir' + (local ? '.local' : ''), { title: DIR[1] }, DIR[0]),
      el('div.xname', { title: `${j.src}\n→ ${j.destDir}` },
        el('div', (j.isDir ? '📁 ' : '') + jobName(j), el('span.muted', `  ${j.label}`)),
        el('div.xsub.muted', j.status === 'error' ? el('span.err', { title: j.error }, j.error) :
          j.status === 'running' && j.current ? j.current : `→ ${j.destDir}`)),
      el('div.xprog', el('div.bar', el('div.fill', { style: { width: pct.toFixed(1) + '%' } })),
        el('div.xnums.muted', { onmouseenter: (e) => { e.currentTarget.title = e.currentTarget.textContent; } }, (j.direction === 'scopy' && !j.totalBytes ? fmtSize(j.doneBytes) : `${fmtSize(j.doneBytes)} / ${fmtSize(j.totalBytes)}`) +
          ((j.files > 1 || j.isDir) && !(j.direction === 'scopy' && !j.viaPc) ? `  ·  파일 ${j.filesDone}/${j.files}` : '') +
          (j.already ? `  ·  전에 보냄 ${j.already}` : '') +
          (this.cut(j) ? `  ·  ${this.cut(j)}` : '') +
          (this.left(j) ? `  ·  건너뜀 ${this.left(j)}` : '') +
          (j.renamed && !j.savedAs ? `  ·  새 이름으로 ${j.renamed}` : '') +
          (j.deleted ? `  ·  삭제 ${j.deleted}` : '') +
          (j.changed ? `  ·  비교 뒤 바뀌어 그대로 둠 ${j.changed}` : '') +
          (j.converted ? `  ·  변환 ${j.converted}` : '') +
          (j.resumed ? `  ·  이어받기 ${j.resumed}` : '') +
          (j.viaPc ? '  ·  이 PC 를 거침' : '') +
          (j.linksSkipped ? `  ·  링크 폴더 ${j.linksSkipped}개 뺌` : '') +
          (j.convert ? `  (${j.convert.remote.toUpperCase()}⇄${j.convert.local.toUpperCase()})` : ''))),
      el('div.xspeed.muted', j.status === 'running' ? `${fmtSize(bps)}/s ${eta ? '· ' + eta : ''}` : (j.status === 'done' && avg ? `평균 ${fmtSize(avg)}/s` : '')),
      el('div.xstatus', statusText));
    const act = LIVE.includes(j.status) ? 'cancel' : ['error', 'cancelled'].includes(j.status) ? (j.bakFailed ? 'retry nobak' : 'retry') : '';
    if (row.dataset.act !== act) {
      row.dataset.act = act;
      row.lastChild.replaceChildren(...(act === 'cancel' ? [el('button.icon-btn.tiny', { type: 'button', title: '취소', onclick: () => api.call('xfer:cancel', j.id) }, '✕')]
        : act ? [el('button.btn.small', { type: 'button', title: RETRY_TIP, onclick: () => this.retry([this.jobs.get(j.id)]) }, '다시 시도'),
          act === 'retry nobak' && el('button.btn.small', { type: 'button', title: NOBAK_TIP, onclick: () => this.retry([this.jobs.get(j.id)], { noBackup: true }) }, '보관하지 않고')].filter(Boolean) : []));
    }
  },

  /** 내 PC 에 받은 것: 탐색기에서 그 자리를 보여 준다. 서버로 보낸 것: 그 폴더를 연다 */
  async show(j) {
    if (!j || j.status !== 'done') return;
    if (j.out) return this.reveal(j);
    const tab = !isLocalJob(j) && FilesTabs.get(j.tabUid), pane = tab && tab.remote;
    if (isLocalJob(j)) return this.reveal({ out: j.destDir });
    if (!pane) return toast('이 전송을 시작한 파일 탭이 닫혀 있습니다.', 'info');
    const top = App.tabs.find((t) => t === tab || (t.dock && t.dock.panel === tab));
    if (top) App.activate(top);
    await pane.go(j.destDir);
    pane.selectByPath(pane.join(j.destDir, j.savedAs || j.name));
  },
  async reveal(j) {
    if (!(await api.call('local:exists', j.out))) return toast('그 자리에 없습니다. 옮겼거나 지웠을 수 있습니다: ' + j.out, 'error', 5000);
    return api.call('local:reveal', j.out);
  },
  async openFile(j) { try { await api.call('local:open', j.out); } catch (e) { toast('열기 실패: ' + e.message, 'error', 6000); } },

  rowMenu(e, j) {
    if (!j) return;
    const done = j.status === 'done', again = ['error', 'cancelled'].includes(j.status);
    showMenu(e.clientX, e.clientY, tidyMenu([
      done && j.out && !j.isDir && { label: '파일 열기', action: () => this.openFile(j) },
      done && { label: j.out || isLocalJob(j) ? `폴더 열기 (${PC.files})` : '서버의 그 폴더로 가기', action: () => this.show(j) },
      LIVE.includes(j.status) && { label: '취소', action: () => api.call('xfer:cancel', j.id) },
      again && { label: '다시 시도', action: () => this.retry([j]) },
      again && (j.left || []).length && { label: '남은 앞부분 지우기', action: () => this.dropPart([j]) },
      '-',
      j.error && { label: '오류 내용 복사', action: () => api.call('clip:write', `${j.name}: ${j.error}`) },
      { label: '받는 쪽 경로 복사', action: () => api.call('clip:write', j.out || j.destDir) },
    ]));
  },

  /** 같은 이름이 있어 건너뛴 파일 수 (다시 시도할 때 이미 보내 둔 것과, 비교한 뒤 바뀐 것은 빼고) */
  left(j) { return Math.max(0, (j.skipped || 0) - (j.already || 0) - (/^폴더 동기화/.test(j.name) ? j.changed || 0 : 0)); },

  /** 취소하고 남은 앞부분: "앞부분 29.8 MB 만 남음" */
  cut(j) {
    const a = j.left || [], n = a.reduce((s, x) => s + (x.size || 0), 0);
    return a.length ? `앞부분${n ? ` ${fmtSize(n)}` : ''}만 남음${a.length > 1 ? ` (파일 ${a.length}개)` : ''}` : '';
  },
  async dropPart(jobs) {
    const bad = [];
    for (const j of jobs) {
      const tab = FilesTabs.get(j.tabUid);
      try { await api.call('xfer:dropPart', j.id, (tab && tab.fsId && tab.fsId !== j.sessId && j.direction !== 'down' && tab.fsId) || null); } catch (e) { bad.push(e.message); }
      if (tab) for (const p of [tab.local, tab.remote]) if (p && p.cwd === j.destDir) p.refresh();
    }
    if (bad.length) toast('남은 앞부분을 지우지 못했습니다.\n' + bad[0], 'error', 7000); else toast('남은 앞부분을 지웠습니다.', 'ok', 2500);
  },

  /** 서버와 주고받은 묶음이 모두 끝나면 한 번만 알린다. 직접 취소한 것은 덜 보낸 파일이 남았을 때만 알린다 */
  tellDone(j) {
    const key = [j.tabUid, j.direction, j.destDir].join('|');
    const live = LIVE.includes(j.status);
    let b = this.batches.get(key);
    if (!b) { if (!live) return; this.batches.set(key, b = { jobs: new Map(), live: new Set() }); }
    b.jobs.set(j.id, j);
    if (live) b.live.add(j.id); else b.live.delete(j.id);
    if (b.live.size) return;
    this.batches.delete(key);
    const all = [...b.jobs.values()];
    const by = (s) => all.filter((x) => x.status === s);
    const done = by('done'), err = by('error'), skip = by('skipped');
    const what = { up: '업로드', down: '다운로드', scopy: '복사' }[j.direction] || '전송';
    const one = all.length === 1, half = [...err, ...by('cancelled')].filter((x) => x.broken);
    // 있던 서버 파일이 중간까지만 바뀐 것: 되돌릴 길을 바로 준다
    if (half.length) {
      const h = half[0], tab = FilesTabs.get(h.tabUid), name = h.broken.split('/').pop(), more = half.length > 1 ? ` 외 ${half.length - 1}개` : '';
      return toastActs(`✘ ${h.status === 'cancelled' ? '올리다가 멈춰' : '올리다가 실패해'} 서버의 ${name}${more} 이(가) 중간까지만 바뀌었습니다.\n${h.status === 'cancelled' ? '이전 버전에서 되돌리거나 다시 시도하세요.' : h.error.split('\n')[0]}`,
        [['다시 시도', () => this.retry(half)], tab && ['이전 버전…', () => Backups.versions(tab, h.broken)]].filter(Boolean), 'error', 15000, true);
    }
    // 취소했어도 덜 보낸 파일이 진짜 이름으로 남아 있다: 다 된 파일로 알지 않게
    const cut = by('cancelled').filter((x) => (x.left || []).length);
    if (cut.length && !err.length && (j.direction === 'down' || FilesTabs.get(j.tabUid))) {
      const files = cut.flatMap((x) => x.left), at = j.direction === 'down' ? '내 PC' : j.direction === 'relay' ? '받는 서버' : '서버', n = files.reduce((s, x) => s + (x.size || 0), 0);
      return toastActs(`⚠ 취소했습니다. ${at}에 ${files[0].path.split(/[\\/]/).pop()}${files.length > 1 ? ` 외 ${files.length - 1}개` : ''} 의 앞부분${n ? `(${fmtSize(n)})` : ''}만 남아 있습니다.${done.length ? `\n${done.length}개는 끝까지 보냈습니다.` : ''}`,
        [['남은 것 지우기', () => this.dropPart(cut)], ['이어서 보내기', () => this.retry(cut)]], 'info', 15000);
    }
    if (err.length) {
      return toast((one ? `✘ ${err[0].name} ${what} 실패` : `✘ ${all.length}개 중 ${err.length}개 ${what} 실패`) + `\n${one ? '' : err[0].name + ': '}${err[0].error}`, 'error', 7000, true);
    }
    if (done.length) {
      const name = done.length > 1 ? `${done.length}개 ${what}` : /^폴더 동기화/.test(done[0].name) ? this.syncName(done[0]) : `${jobName(done[0])} ${what}`;
      const renamed = done.reduce((n, x) => n + (x.renamed || 0), 0), told = done.length === 1 && done[0].savedAs, binned = done.reduce((n, x) => n + (x.binned || 0), 0);
      const inner = done.reduce((n, x) => n + this.left(x), 0), moved = done.reduce((n, x) => n + (x.changed || 0), 0); // 폴더 안에서 건너뛴 것, 비교한 뒤 바뀐 것
      const kept = [skip.length && `${skip.length}개 건너뜀`, inner && `${skip.length ? '폴더 안의 ' : ''}파일 ${inner}개 건너뜀 (같은 이름이 있음)`, moved && `${moved}개는 비교한 뒤 바뀌어 그대로 둠`].filter(Boolean);
      const type = moved ? 'info' : 'ok', slow = inner || moved ? 9000 : 0;
      const text = `${moved ? '⚠' : '✔'} ${name} 완료${kept.length ? ` · ${kept.join(' · ')}` : ''}${renamed && !told ? ` · ${renamed}개는 새 이름으로` : ''}\n→ ${j.destDir}${binned ? `\n${done.length === 1 && !done[0].isDir ? '있던 파일은' : `있던 파일 ${binned}개는`} 휴지통에 있습니다.` : ''}`;
      if (done[0].out) {
        const B = (label, fn) => el('button.btn.small', { type: 'button', onclick: () => { t.remove(); fn(); } }, label);
        const t = toast([text, el('div.toast-btns', B('폴더 열기', () => this.reveal(done[0])), done.length === 1 && !done[0].isDir && done[0].out !== done[0].destDir ? B('파일 열기', () => this.openFile(done[0])) : null)], type, slow || 7000);
        return t;
      }
      const pane = j.direction === 'scopy' && (FilesTabs.get(j.tabUid) || {}).remote;
      if (!pane || pane.cwd === j.destDir) return toast(text, type, slow || (renamed ? 5000 : 2500));
      const t = toast([text, el('div.toast-btns', el('button.btn.small', { type: 'button', onclick: () => { t.remove(); pane.go(j.destDir); } }, '그 폴더 열기'))], type, slow || 7000);
      return t;
    }
    const not = { up: '올리지', down: '받지', scopy: '복사하지' }[j.direction] || '보내지';
    if (skip.length === 1 && skip[0].changed) return toast(`⚠ ${skip[0].changed}개는 비교한 뒤 바뀌어 ${not} 않았습니다. 다시 비교해 보세요.`, 'info', 9000);
    if (skip.length) toast(`${skip.length > 1 ? `${skip.length}개는` : `${jobName(skip[0])} ${skip[0].isDir ? '폴더는' : '파일은'}`} ${not} 않았습니다. 같은 이름이 이미 있습니다.`, 'info', 6000);
  },

  /** 동기화한 것: 하려던 수가 아니라 실제로 한 수 */
  syncName(j) {
    const did = [j.filesDone && `${j.direction === 'up' ? '업로드' : '다운로드'} ${j.filesDone}개`, j.deleted && `삭제 ${j.deleted}개`].filter(Boolean).join(', ');
    return did ? `폴더 동기화 — ${did}` : j.changed ? '폴더 동기화' : j.name;
  },

  /** 이 파일 화면들을 닫으면 멈추는 전송 (그 서버로 보내거나, 그 서버에서 읽는 것) */
  of(files) { return this.activeJobs.filter((j) => !isLocalJob(j) && files.some((f) => f && (j.tabUid === f.uid || (f.fsId && j.srcSessId === f.fsId)))); },
  stopNote(files) {
    const a = this.of(files.filter(Boolean));
    return a.length ? `⚠ 아직 끝나지 않은 전송 ${a.length}개가 ${hot('중간에 멈춥니다')}: ${a.slice(0, 3).map((j) => j.name).join(', ')}${a.length > 3 ? ' …' : ''}${a.some((j) => j.direction !== 'down') ? '\n서버에 앞부분만 올라간 파일이 남을 수 있습니다.' : ''}` : '';
  },
  /** 닫기 전에: 진행 중인 전송이 있으면 묻는다 */
  async okToStop(files, title = '탭 닫기') { const note = this.stopNote(files); return !note || confirmBox(title, note + '\n\n그래도 닫을까요?', { ok: '멈추고 닫기', cancel: '계속 전송', danger: true }); },

  /** 실패·취소한 것들을 다시 (opts.noBackup: 이전 내용을 보관하지 못한 파일은 보관하지 않고). 서버 연결이 끊겼으면 연결부터 한다. 못 한 것은 그대로 남기고 이유를 한 번만 알린다 */
  async retry(jobs, opts) {
    if (this.retrying || !jobs.length) return;
    this.retrying = true;
    this.summary();
    const bad = [], byTab = new Map();
    for (const j of jobs) {
      const key = isLocalJob(j) ? '' : j.tabUid;
      if (!byTab.has(key)) byTab.set(key, []);
      byTab.get(key).push(j);
    }
    try {
      await Promise.all([...byTab].map(async ([uid, list]) => {
        let fsId = null;
        try { if (uid !== '') fsId = await this.connected(uid); } catch (e) { bad.push(...list.map(() => e.message)); return; }
        for (const j of list) {
          try { await api.call('xfer:retry', j.id, fsId, opts); this.drop(j.id); } catch (e) { bad.push(e.message); }
        }
      }));
    } finally { this.retrying = false; this.summary(); }
    if (bad.length) toast((jobs.length > 1 ? `${jobs.length}개 중 ${bad.length}개를 다시 시도하지 못했습니다.\n` : '다시 시도하지 못했습니다.\n') + bad[0], 'error', 7000);
  },

  /** 전송을 시작한 탭의 연결. 끊겨 있으면 다시 연결하고 기다린다 (비밀번호를 물을 수 있으니 시간 제한은 두지 않는다) */
  async connected(uid) {
    const find = () => {
      const tab = FilesTabs.get(uid);
      if (!tab) throw new Error('이 전송을 시작한 파일 탭이 닫혀 있습니다. 탭을 다시 열고 전송하세요(같은 이름이 있으면 "이어받기"를 고르면 됩니다).');
      return tab;
    };
    let tab = find();
    if (tab.fsId) return tab.fsId;
    if (tab.state === 'closed') { if (tab.link) tab.link.reconnect(tab); else tab.reconnect(); }
    do { await new Promise((r) => setTimeout(r, 200)); tab = find(); } while (!tab.fsId && tab.state !== 'closed');
    if (!tab.fsId) throw new Error('서버에 다시 연결하지 못했습니다. 연결한 뒤 다시 시도하세요.');
    return tab.fsId;
  },

  summary() {
    const total = this.jobs.size, a = this.activeJobs, failed = this.failed;
    const run = a.filter((j) => j.status === 'running').length, q = a.length - run, err = this.bad.size, done = this.done;
    const box = $('#xferSummary'), line = this.collapsed;
    const alarm = failed.length > 0 && !a.length; // 보내는 중에는 진행률이 먼저. 실패 개수만 곁들인다
    const show = (sel, on) => $(sel).classList.toggle('hidden', !on);
    $('#xferPanel').classList.toggle('failed', alarm);
    show('#btnXferClear', !line && total > a.length);
    show('#btnXferCancel', line && a.length === 1);
    show('#btnXferDismiss', line && alarm);
    const re = $('#btnXferRetry'), off = failed.some((j) => { const t = !isLocalJob(j) && FilesTabs.get(j.tabUid); return t && !t.fsId; });
    show('#btnXferRetry', alarm && (line || failed.length > 1));
    show('#btnXferNoBak', alarm && !this.retrying && failed.some((j) => j.bakFailed));
    re.disabled = !!this.retrying;
    re.title = RETRY_TIP;
    re.textContent = this.retrying ? (off ? '연결 중…' : '다시 시도 중…') : '⟳ ' + (off ? '연결 후 ' : '') + (failed.length > 1 ? '모두 ' : '') + '다시 시도';
    const pol = $('#xferPolicy'), now = $('#xferPolicyNow');
    show('#xferPolicyNow', line && !alarm && pol.value !== 'ask');
    now.textContent = '같은 이름: ' + pol.selectedOptions[0].textContent.replace(/ \(.*/, '');
    box.title = '';
    if (line && a.length) return box.replaceChildren(...this.oneLine(a, failed.length));
    if (line && alarm) {
      const j = failed[failed.length - 1];
      box.title = failed.map((x) => `${x.name}: ${x.error}`).slice(0, 10).join('\n');
      return box.replaceChildren(el('b.err', failed.length > 1 ? `✘ ${failed.length}개 실패` : '✘ 실패'), el('span.xn-why', `${j.name}: ${j.error}`));
    }
    const last = line && this.last;
    const mark = last && { done: '✔', error: '✘', cancelled: '취소됨:', skipped: '건너뜀:' }[last.status];
    // 0 인 것은 빼고, 방금 끝난 하나뿐이면 그 이름만
    const count = mark && total === 1 ? '' : [err && `실패 ${err}개`, run && `진행 ${run}`, q && `대기 ${q}`, done && `${done}개 완료`].filter(Boolean).join(' · ');
    box.textContent = total ? [mark && `${mark} ${jobName(last)}`, count].filter(Boolean).join('  ·  ') : '업로드·다운로드·복사가 여기에 표시됩니다';
  },

  /** 접혀 있을 때: 지금 전송하는 것 하나의 진행률 */
  oneLine(a, failed) {
    const j = a.find((x) => x.status === 'running') || a[0];
    const pct = j.totalBytes ? Math.min(100, (j.doneBytes / j.totalBytes) * 100) : 0;
    const bps = (this.speed.get(j.id) || {}).bps || 0;
    const left = bps && j.totalBytes ? fmtDuration((j.totalBytes - j.doneBytes) / bps) : '';
    return [
      el('span.xn-name', j.name),
      el('span.bar', el('span.fill', { style: { width: pct.toFixed(1) + '%' } })),
      el('span.xn-num', `${j.backing ? '이전 내용 보관 중  ·  ' : ''}${Math.floor(pct)}%${bps ? `  ·  ${fmtSize(bps)}/s` : ''}${left ? `  ·  ${left}` : ''}${a.length > 1 ? `  ·  외 ${a.length - 1}개` : ''}`),
      ...(failed ? [el('span.err.xn-num', `실패 ${failed}개`)] : []),
    ];
  },

  async ask(q) { await api.call('xfer:answer', q.askId, (await this.conflictBox(q)) || { action: 'cancel' }); },

  /** 같은 이름이 있을 때 묻는 창. q.folder: 폴더가 겹쳐 덮어쓸 수 없음. 반환 { action, applyAll } | null(취소) */
  async conflictBox(q) {
    // 어느 쪽 파일인지 이름으로 (보낼 파일/기존 파일은 올릴 때와 받을 때가 헷갈린다)
    const [mine, theirs, verb, resume, where, skip] = {
      up: ['내 PC 파일', '서버 파일', '올립니다', '이어서 올리기', '서버', '올리지 않기'],
      down: ['서버 파일', '내 PC 파일', '받습니다', '이어받기', '내 PC', '받지 않기'],
      relay: ['보내는 서버 파일', '받는 서버 파일', '보냅니다', '이어서 보내기', '받는 서버', '보내지 않기'],
    }[q.direction] || (q.direction === 'move' ? ['옮길 파일', '이미 있는 파일', '', '', '그 폴더', '옮기지 않기'] : ['복사할 파일', '이미 있는 파일', '', '', '그 폴더', '복사하지 않기']);
    const applyAll = el('input', { type: 'checkbox' });
    const line = (label, x) => el('div.cmp-row', el('b', label), el('span', fmtSize(x.size)), el('span.muted', fmtDate(x.mtime)));
    const dt = (q.src.mtime || 0) - (q.existing.mtime || 0);
    const newer = q.src.mtime && q.existing.mtime ? (Math.abs(dt) < 2000 ? '수정 시각 같음' : `${dt > 0 ? mine : theirs}이 더 최신`) : '';
    const over = await Backups.overNote(['up', 'relay'].includes(q.direction) || q.onServer, q.existing.size, q.dst);
    const job = this.jobs.get(q.jobId), running = q.direction === 'up' && job ? Procs.overNote(job.sessId, q.dst) : '';
    const at = FilesRegistry.get(job && job.sessId) || (job && FilesTabs.get(job.tabUid));
    const both = { up: [q.from, q.dst], down: [q.dst, q.from] }[q.direction]; // [내 PC, 서버]
    const cmp = !q.from || q.folder ? null : both ? job && job.sessId && (() => Compare.files(...both, { fsId: job.sessId })) : ['copy', 'move'].includes(q.direction) ? () => Compare.files(q.from, q.dst) : null;
    return modal({
      server: q.server || (at && at.profile),
      title: `${where}에 같은 이름의 ${q.folder ? '폴더가' : '파일이'} 있습니다. 어떻게 할까요?`,
      width: q.many && !q.folder ? 700 : q.canResume ? 660 : 560,
      sticky: true, // 바깥을 잘못 눌러 전송이 취소되지 않게. Esc 는 작업 취소
      body: el('div',
        el('div.mono.small.break', q.dst),
        q.folder ? el('div.hint', '폴더는 덮어쓰거나 합치지 않습니다.') : el('div.cmp', line(mine, q.src), line(theirs, q.existing)),
        newer && !q.folder ? el('div.muted', newer) : null,
        cmp ? Compare.button(cmp) : null,
        q.folder ? null : el('div.hint.after', rich(over.text)),
        running ? el('div.hint.warn-text', running) : null,
        q.canResume ? el('div.hint', `전송이 중간에 끊긴 파일로 보입니다. "${resume}"를 누르면 이미 있는 ${fmtSize(q.existing.size)} 뒤부터 ${verb}.`) : null,
        // 파일 하나만 보낼 때는 "나머지"가 없다
        q.many ? [el('label.check', applyAll, q.waiting ? ` 함께 고른 나머지(${q.waiting}개)에도 같은 선택 적용` : ' 이 폴더의 나머지 파일에도 같은 선택 적용'),
          q.folder ? null :
          el('div.hint', `바뀐 파일만 덮어쓰기: 크기가 다르거나 ${mine}이 더 최신인 것만 덮어쓰고 나머지는 건너뜁니다. 남은 파일에도 묻지 않고 적용합니다.`)] : null),
      buttons: [
        // 정말 하나면 [올리지 않기] 와 같은 뜻이므로 넣지 않는다 (Esc 는 그대로). several: 물을 것은 마지막이지만 함께 고른 것이 더 있다
        (q.many || q.several) && { label: '전체 취소', value: () => ({ action: 'cancel' }) },
        { label: ['둘 다 두기', el('span.btn-name', { title: q.newName }, ` — ${q.newName}`)], value: () => ({ action: 'rename', applyAll: applyAll.checked }) },
        q.many && !q.folder && { label: '바뀐 파일만 덮어쓰기', lose: !over.kept, value: () => ({ action: 'newer', applyAll: true }) },
        q.canResume && { label: '⏩ ' + resume, value: () => ({ action: 'resume', applyAll: applyAll.checked }) },
        !q.folder && { label: theirs + ' 바꾸기', title: '지금 있는 것을 덮어씁니다', lose: !over.kept, value: () => ({ action: 'overwrite', applyAll: applyAll.checked }) },
        // Enter 를 그냥 눌러도 파일이 사라지지 않게 기본은 이쪽. 권하는 것으로 보이지 않게 색은 넣지 않는다
        { label: skip, focus: true, value: () => ({ action: 'skip', applyAll: applyAll.checked }) },
      ].filter(Boolean),
    });
  },
};

const isLocalJob = (j) => j.direction === 'copy' || j.direction === 'move';

const _toasted = new Set();
function toastOnce(key, text) {
  if (_toasted.has(key)) return;
  _toasted.add(key);
  toast(text, 'error', 6000);
}
