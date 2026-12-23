'use strict';
/* 전송 대기열 패널 */

const Transfers = {
  jobs: new Map(),
  rows: new Map(),
  speed: new Map(), // id → {t, bytes, bps}
  batches: new Map(), // 한 번에 보낸 묶음: 탭·방향·받는 폴더 → Map(id → job). 다 끝나면 토스트 하나로 알린다

  init() {
    const pol = localStorage.getItem('xferPolicy') || 'ask';
    $('#xferPolicy').value = pol;
    api.call('xfer:policy', pol);
    $('#xferPolicy').addEventListener('change', (e) => {
      localStorage.setItem('xferPolicy', e.target.value);
      api.call('xfer:policy', e.target.value);
    });
    $('#btnXferClear').addEventListener('click', async () => {
      await api.call('xfer:clear');
      for (const [id, j] of this.jobs) if (!['queued', 'running'].includes(j.status)) { this.jobs.delete(id); this.rows.get(id)?.remove(); this.rows.delete(id); }
      this.summary();
    });
    $('#btnXferToggle').addEventListener('click', () => this.toggle());
    $('#xferSummary').addEventListener('click', () => this.toggle());
    $('#btnXferCancel').addEventListener('click', () => { const a = this.activeJobs; if (a.length === 1) api.call('xfer:cancel', a[0].id); });
    const h = parseInt(localStorage.getItem('xferHeight') || '170', 10);
    $('#xferPanel').style.height = h + 'px';
    // 평소에도 전송 중에도 접어 두고 진행률은 한 줄로 보인다 (파일 목록이 밀리지 않게). 오류가 나면 펼친다.
    // 할 일이 없을 때 직접 펼치면 계속 펼쳐 둔다
    this.pinned = localStorage.getItem('xferPinned') === 'yes';
    this.collapse(!this.pinned);
    makeSplitter($('#splitter-xfer'), {
      cursor: 'row-resize',
      onMove: (_dx, _dy, ev) => {
        const main = $('#main').getBoundingClientRect();
        const nh = Math.max(60, Math.min(main.height - 200, main.bottom - ev.clientY));
        $('#xferPanel').style.height = nh + 'px';
        localStorage.setItem('xferHeight', String(nh));
        if (this.collapsed) this.byUser(true);
      },
    });
    api.on('xfer:update', (j) => this.update(j));
    api.on('xfer:ask', (q) => this.ask(q));
    this.summary();
  },

  get collapsed() { return $('#xferPanel').classList.contains('collapsed'); },
  get activeJobs() { return [...this.jobs.values()].filter((j) => ['queued', 'running'].includes(j.status)); },
  get active() { return this.activeJobs.length > 0; },
  toggle() { this.byUser(this.collapsed); },

  /** 사용자가 직접 펼치거나 접음 */
  byUser(open) {
    clearTimeout(this.foldTimer);
    if (!open || !this.active) { this.pinned = open; localStorage.setItem('xferPinned', open ? 'yes' : 'no'); }
    this.collapse(!open);
  },

  collapse(c) {
    $('#xferPanel').classList.toggle('collapsed', c);
    $('#btnXferToggle').textContent = c ? '▴' : '▾';
    $('#btnXferToggle').title = c ? '전송 목록 펼치기' : '전송 목록 접기';
    this.summary();
    window.dispatchEvent(new Event('resize'));
  },

  /** 오류가 났을 때: 이유와 다시 시도 버튼이 보이게 */
  expand() { clearTimeout(this.foldTimer); if (this.collapsed) this.collapse(false); },

  /** 모두 끝나면 잠시 뒤 접는다. 오류가 있거나 마우스를 올려 보는 중이면 그대로 둔다 */
  foldLater() {
    clearTimeout(this.foldTimer);
    if (this.pinned || this.collapsed) return;
    this.foldTimer = setTimeout(() => {
      if (this.pinned || this.active || [...this.jobs.values()].some((j) => j.status === 'error')) return;
      if ($('#xferPanel').matches(':hover')) return this.foldLater();
      this.collapse(true);
    }, this.FOLD_MS);
  },
  FOLD_MS: 5000,

  update(j) {
    const was = this.active, before = this.jobs.get(j.id);
    this.jobs.set(j.id, j);
    if (!was && this.active) clearTimeout(this.foldTimer);
    else if (was && !this.active) this.foldLater();
    if (j.status === 'error' && (!before || before.status !== 'error')) this.expand();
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
    }
    let row = this.rows.get(j.id);
    if (!row) {
      row = el('div.xrow');
      this.rows.set(j.id, row);
      $('#xferList').prepend(row);
    }
    const pct = j.totalBytes ? Math.min(100, (j.doneBytes / j.totalBytes) * 100) : (j.status === 'done' ? 100 : 0);
    const local = j.direction === 'copy' || j.direction === 'move';
    const statusText = j.undone ? '되돌림' : {
      queued: '대기', running: local ? (j.direction === 'move' ? '이동 중' : '복사 중') : '전송 중', done: '완료', error: '오류', cancelled: '취소됨', skipped: '건너뜀',
    }[j.status];
    const DIR = { up: ['⬆', '업로드'], down: ['⬇', '다운로드'], relay: ['⇄', '서버 간 전송 (내 PC 를 거치지 않음)'], copy: ['⧉', '내 PC 복사'], move: ['➜', '내 PC 이동'] }[j.direction] || ['?', ''];
    const s = this.speed.get(j.id);
    const bps = s ? s.bps : 0;
    const eta = j.status === 'running' && bps > 0 && j.totalBytes ? fmtDuration((j.totalBytes - j.doneBytes) / bps) : '';
    const elapsed = j.endedAt && j.startedAt ? (j.endedAt - j.startedAt) / 1000 : 0;
    const avg = elapsed > 0 ? j.doneBytes / elapsed : 0;
    row.className = 'xrow ' + j.status + (j.undone ? ' undone' : '');
    row.innerHTML = '';
    row.append(
      el('span.xdir' + (local ? '.local' : ''), { title: DIR[1] }, DIR[0]),
      el('div.xname', { title: `${j.src}\n→ ${j.destDir}` },
        el('div', (j.isDir ? '📁 ' : '') + j.name, el('span.muted', `  ${j.label}`)),
        el('div.xsub.muted', j.status === 'error' ? el('span.err', j.error) :
          j.status === 'running' && j.current ? j.current : `→ ${j.destDir}`)),
      el('div.xprog', el('div.bar', el('div.fill', { style: { width: pct.toFixed(1) + '%' } })),
        el('div.xnums.muted', `${fmtSize(j.doneBytes)} / ${fmtSize(j.totalBytes)}` +
          (j.files > 1 || j.isDir ? `  ·  파일 ${j.filesDone}/${j.files}` : '') +
          (j.skipped ? `  ·  건너뜀 ${j.skipped}` : '') +
          (j.deleted ? `  ·  삭제 ${j.deleted}` : '') +
          (j.changed ? `  ·  비교 뒤 바뀌어 그대로 둠 ${j.changed}` : '') +
          (j.converted ? `  ·  변환 ${j.converted}` : '') +
          (j.resumed ? `  ·  이어받기 ${j.resumed}` : '') +
          (j.convert ? `  (${j.convert.remote.toUpperCase()}⇄${j.convert.local.toUpperCase()})` : ''))),
      el('div.xspeed.muted', j.status === 'running' ? `${fmtSize(bps)}/s ${eta ? '· ' + eta : ''}` : (j.status === 'done' && avg ? `평균 ${fmtSize(avg)}/s` : '')),
      el('div.xstatus', statusText),
      ['queued', 'running'].includes(j.status)
        ? el('button.icon-btn.tiny', { title: '취소', onclick: () => api.call('xfer:cancel', j.id) }, '✕')
        : ['error', 'cancelled'].includes(j.status)
          ? el('button.icon-btn.tiny', { title: '다시 시도 — 받다 만 파일은 이어서 받고, 다 받은 파일은 건너뜁니다', onclick: () => this.retry(j) }, '⟳')
          : el('span.xbtn-ph'));
    if (j.status !== 'running') this.speed.delete(j.id);
    if (!local) this.tellDone(j);
    else if (j.status === 'error') toastOnce(j.id, `${j.direction === 'move' ? '이동' : '복사'} 실패: ${j.name} — ${j.error}`);
    this.summary();
  },

  /** 서버와 주고받은 묶음이 모두 끝나면 한 번만 알린다. 직접 취소한 것은 알리지 않는다 */
  tellDone(j) {
    const key = [j.tabUid, j.direction, j.destDir].join('|');
    const live = ['queued', 'running'].includes(j.status);
    let b = this.batches.get(key);
    if (!b) { if (!live) return; this.batches.set(key, b = new Map()); }
    b.set(j.id, j);
    const all = [...b.values()];
    if (all.some((x) => ['queued', 'running'].includes(x.status))) return;
    this.batches.delete(key);
    const by = (s) => all.filter((x) => x.status === s);
    const done = by('done'), err = by('error'), skip = by('skipped');
    const what = { up: '업로드', down: '다운로드' }[j.direction] || '전송';
    const one = all.length === 1;
    if (err.length) {
      return toast((one ? `✘ ${err[0].name} ${what} 실패` : `✘ ${all.length}개 중 ${err.length}개 ${what} 실패`) + `\n${one ? '' : err[0].name + ': '}${err[0].error}`, 'error', 7000);
    }
    if (done.length) {
      const name = done.length > 1 ? `${done.length}개 ${what}` : /^폴더 동기화/.test(done[0].name) ? done[0].name : `${done[0].name} ${what}`;
      return toast(`✔ ${name} 완료${skip.length ? ` · ${skip.length}개 건너뜀` : ''}\n→ ${j.destDir}`, 'ok', 2500);
    }
    if (skip.length) toast(`${skip.length > 1 ? `${skip.length}개` : skip[0].name} 건너뜀 (같은 이름이 있음)`, 'info', 2500);
  },

  async retry(j) {
    if (j.direction === 'copy' || j.direction === 'move') {
      try { await api.call('xfer:retry', j.id, null); this.rows.get(j.id)?.remove(); this.rows.delete(j.id); this.jobs.delete(j.id); this.summary(); } catch (e) { toast('다시 시도 실패: ' + e.message, 'error'); }
      return;
    }
    const tab = FilesTabs.get(j.tabUid);
    if (!tab) return toast('이 전송을 시작한 파일 탭이 닫혀 있어 다시 시도할 수 없습니다. 탭을 다시 열고 전송하세요(같은 이름이 있으면 "이어받기"를 고르면 됩니다).', 'error', 6000);
    if (!tab.fsId) return toast('파일 탭이 연결되어 있지 않습니다. ⟳ 다시 연결한 뒤 다시 시도하세요.', 'error');
    try {
      await api.call('xfer:retry', j.id, tab.fsId);
      this.rows.get(j.id)?.remove(); this.rows.delete(j.id); this.jobs.delete(j.id);
      this.summary();
    } catch (e) { toast('다시 시도 실패: ' + e.message, 'error'); }
  },

  summary() {
    const all = [...this.jobs.values()];
    const run = all.filter((j) => j.status === 'running').length;
    const q = all.filter((j) => j.status === 'queued').length;
    const err = all.filter((j) => j.status === 'error').length;
    $('#btnXferClear').classList.toggle('hidden', all.length === run + q);
    const a = this.activeJobs, box = $('#xferSummary');
    $('#btnXferCancel').classList.toggle('hidden', !this.collapsed || a.length !== 1);
    if (this.collapsed && a.length) return box.replaceChildren(...this.oneLine(a));
    const last = this.collapsed && all.filter((j) => j.endedAt).sort((x, y) => y.endedAt - x.endedAt)[0];
    const mark = last && { done: '✔', error: '✘', cancelled: '취소됨:', skipped: '건너뜀:' }[last.status];
    const done = all.filter((j) => j.status === 'done').length;
    // 0 인 것은 빼고, 방금 끝난 하나뿐이면 그 이름만
    const count = mark && all.length === 1 ? '' : [run && `진행 ${run}`, q && `대기 ${q}`, done && `${done}개 완료`, err && `오류 ${err}개`].filter(Boolean).join(' · ');
    box.textContent = all.length ? [mark && `${mark} ${last.name}`, count].filter(Boolean).join('  ·  ') : '업로드·다운로드·복사가 여기에 표시됩니다';
  },

  /** 접혀 있을 때: 지금 전송하는 것 하나의 진행률 */
  oneLine(a) {
    const j = a.find((x) => x.status === 'running') || a[0];
    const pct = j.totalBytes ? Math.min(100, (j.doneBytes / j.totalBytes) * 100) : 0;
    const bps = (this.speed.get(j.id) || {}).bps || 0;
    const left = bps && j.totalBytes ? fmtDuration((j.totalBytes - j.doneBytes) / bps) : '';
    return [
      el('span.xn-name', j.name),
      el('span.bar', el('span.fill', { style: { width: pct.toFixed(1) + '%' } })),
      el('span.xn-num', `${Math.floor(pct)}%${bps ? `  ·  ${fmtSize(bps)}/s` : ''}${left ? `  ·  ${left}` : ''}${a.length > 1 ? `  ·  외 ${a.length - 1}개` : ''}`),
    ];
  },

  async ask(q) {
    // 어느 쪽 파일인지 이름으로 (보낼 파일/기존 파일은 올릴 때와 받을 때가 헷갈린다)
    const [mine, theirs, verb, resume] = {
      up: ['내 PC 파일', '서버 파일', '올립니다', '이어서 올리기'],
      down: ['서버 파일', '내 PC 파일', '받습니다', '이어받기'],
      relay: ['보내는 서버 파일', '받는 서버 파일', '보냅니다', '이어서 보내기'],
    }[q.direction] || [q.direction === 'move' ? '옮길 파일' : '복사할 파일', '이미 있는 파일'];
    const applyAll = el('input', { type: 'checkbox' });
    const line = (label, x) => el('div.cmp-row', el('b', label), el('span', fmtSize(x.size)), el('span.muted', fmtDate(x.mtime)));
    const dt = (q.src.mtime || 0) - (q.existing.mtime || 0);
    const newer = q.src.mtime && q.existing.mtime ? (Math.abs(dt) < 2000 ? '수정 시각 같음' : `${dt > 0 ? mine : theirs}이 더 최신`) : '';
    const r = await modal({
      title: '같은 이름의 파일이 있습니다',
      width: q.canResume ? 660 : 560,
      sticky: true, // 바깥을 잘못 눌러 전송이 취소되지 않게. Esc 는 작업 취소
      body: el('div',
        el('div.mono.small.break', q.dst),
        el('div.cmp', line(mine, q.src), line(theirs, q.existing)),
        newer ? el('div.muted', newer) : null,
        q.canResume ? el('div.hint', `전송이 중간에 끊긴 파일로 보입니다. "${resume}"를 누르면 이미 있는 ${fmtSize(q.existing.size)} 뒤부터 ${verb}.`) : null,
        // 파일 하나만 보낼 때는 "나머지"가 없다
        q.many ? [el('label.check', applyAll, q.waiting ? ` 함께 고른 나머지(${q.waiting}개)에도 같은 선택 적용` : ' 이 폴더의 나머지 파일에도 같은 선택 적용'),
          el('div.hint', `바뀐 파일만 덮어쓰기: 크기가 다르거나 ${mine}이 더 최신인 것만 덮어쓰고 나머지는 건너뜁니다. 남은 파일에도 묻지 않고 적용합니다.`)] : null),
      buttons: [
        { label: '작업 취소', value: () => ({ action: 'cancel', applyAll: applyAll.checked }) },
        { label: '새 이름으로', value: () => ({ action: 'rename', applyAll: applyAll.checked }) },
        q.many && { label: '바뀐 파일만 덮어쓰기', value: () => ({ action: 'newer', applyAll: true }) },
        q.canResume && { label: '⏩ ' + resume, value: () => ({ action: 'resume', applyAll: applyAll.checked }) },
        { label: '덮어쓰기', value: () => ({ action: 'overwrite', applyAll: applyAll.checked }) },
        // Enter 를 그냥 눌러도 파일이 사라지지 않게 기본은 건너뛰기
        { label: '건너뛰기', primary: true, focus: true, value: () => ({ action: 'skip', applyAll: applyAll.checked }) },
      ].filter(Boolean),
    });
    await api.call('xfer:answer', q.askId, r || { action: 'cancel' });
  },
};

const _toasted = new Set();
function toastOnce(key, text) {
  if (_toasted.has(key)) return;
  _toasted.add(key);
  toast(text, 'error', 6000);
}
