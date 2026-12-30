'use strict';
/* 폴더 비교 / 동기화 창. 비교는 main/sync.js, 실제 복사·삭제는 전송 대기열이 한다 */

/** 화면과 무관한 계산 (test/sync-test.js 에서도 씀) */
const SyncPlan = {
  /** 수정 시각은 같은데 크기만 다름: 어느 쪽이 맞는지 알 수 없어 사람이 고른다 (시각을 모르는 파일은 고른 방향대로) */
  unsure(row) { return row.kind === 'diff' && !row.newer && !row.content && !!(row.l.mtime && row.r.mtime); },

  /** 방향(up|both|down)과 삭제 여부에 따른 기본 동작. 받는 쪽이 더 새것이거나 알 수 없으면 덮어쓰지 않는다 */
  action(row, dir, del) {
    if (row.kind === 'skip') return 'skip';
    if (dir === 'both') {
      if (row.kind === 'diff') return row.newer === 'l' ? 'up' : row.newer === 'r' ? 'down' : 'skip';
      return row.kind === 'l' ? 'up' : 'down';
    }
    const from = dir === 'up' ? 'l' : 'r';
    if (row.kind === 'diff') return (row.newer && row.newer !== from) || this.unsure(row) ? 'skip' : dir;
    return row.kind === from ? dir : del ? 'del' : 'skip';
  },

  /** 이 줄에서 고를 수 있는 동작 */
  choices(row, dir, del) {
    if (row.kind === 'skip') return ['skip'];
    if (row.kind === 'diff') return ['up', 'down', 'skip'];
    const canDel = del && ((dir === 'up' && row.kind === 'r') || (dir === 'down' && row.kind === 'l'));
    return [row.kind === 'l' ? 'up' : 'down', ...(canDel ? ['del'] : []), 'skip'];
  },

  /** 고른 대로 전송 작업 만들기 → { up: {plan, dirs, dels}, down: {…} } (dels 는 받는 쪽에서 지울 것) */
  build(res, acts) {
    const out = { up: { plan: [], dirs: [], dels: [] }, down: { plan: [], dirs: [], dels: [] } };
    res.rows.forEach((r, i) => {
      const a = acts[i];
      if (a === 'up') {
        if (r.isDir) out.up.dirs.push(r.rpath);
        else out.up.plan.push({ src: r.lpath, dst: r.rpath, size: r.l.size, mtime: r.l.mtime, expect: r.r && { size: r.r.size, mtime: r.r.mtime } });
      } else if (a === 'down') {
        if (r.isDir) out.down.dirs.push(r.lpath);
        else out.down.plan.push({ src: r.rpath, dst: r.lpath, size: r.r.size, mtime: r.r.mtime, expect: r.l && { size: r.l.size, mtime: r.l.mtime } });
      } else if (a === 'del' && !r.isDir) {
        const s = r.r || r.l;
        (r.r ? out.up : out.down).dels.push({ path: s.path, isDir: false, size: s.size, mtime: s.mtime });
      }
    });
    // 올리기 전에 서버에 만들 폴더 (위에서부터)
    const upRels = new Set();
    res.rows.forEach((r, i) => { if (acts[i] === 'up') { const p = r.rel.split('/'); for (let n = 1; n <= p.length; n++) upRels.add(p.slice(0, n).join('/')); } });
    out.up.dirs = [...new Set(res.ldirs.filter((d) => upRels.has(d.rel)).map((d) => d.rpath))].sort((a, b) => a.length - b.length);
    // 폴더마다 안의 것을 모두 지우기로 했는지 (폴더마다 목록 전체를 훑지 않고 한 번에)
    const inside = new Map();
    res.rows.forEach((r, i) => {
      if (!acts[i]) return;
      for (let p = r.rel, n; p; n = p.lastIndexOf('/'), p = n < 0 ? '' : p.slice(0, n)) inside.set(p, acts[i] === 'del' && inside.get(p) !== false);
    });
    // 안의 것을 모두 지우기로 한 폴더는 폴더도 (깊은 것부터, 비어 있을 때만 실제로 지움)
    for (const [dirs, key, p] of [[res.rdirs, 'up', 'rpath'], [res.ldirs, 'down', 'lpath']]) {
      const gone = dirs.filter((d) => inside.get(d.rel) === true);
      out[key].dels.push(...gone.sort((a, b) => b.rel.length - a.rel.length).map((d) => ({ path: d[p], isDir: true })));
    }
    return out;
  },
};

const Sync = {
  SHOW: 1000, // 한 번에 그리는 줄 수
  LABEL: { up: '⬆ 업로드', down: '⬇ 다운로드', del: '🗑 삭제', skip: '— 건너뜀' },

  async open(tab) {
    if (!tab.fsId || tab.state !== 'open') return toast('서버에 연결된 뒤에 쓸 수 있습니다.', 'error');
    const ldir = tab.local.cwd, rdir = tab.remote.cwd;
    if (!ldir || ldir === '::drives' || /^\\\\[^\\]+\\?$/.test(ldir)) return toast('내 PC 쪽에서 비교할 폴더를 먼저 여세요.', 'error', 4000);
    const isFtp = !tab.isSSH, only = isCloud(tab.profile) ? `${Profiles.protoLabel(tab.profile)} 는 수정 시간이 올린 시각이라` : 'FTP 는 수정 시간이 정확하지 않아';
    const conv = tab.convertOpt();
    let dir = tab.activePane === tab.remote ? 'down' : 'up';
    let res = null, acts = [], mine = new Map(), token = null, ready = false, done = false;

    const seg = el('div.seg', [['up', '내 PC → 서버', '서버 폴더를 내 PC 와 같게'], ['both', '양쪽 최신으로', '서로 없는 것을 채우고, 다른 파일은 더 새것으로'], ['down', '서버 → 내 PC', '내 PC 폴더를 서버와 같게']]
      .map(([v, l, t]) => el('button', { type: 'button', title: t, dataset: { v }, onclick: () => { if (dir === v) return; dir = v; keepSkips(); reset(); } }, l)));
    const del = el('input', { type: 'checkbox', onchange: () => reset() });
    const delWrap = el('label.check', del, el('span'));
    const by = el('select.enc-select', { onchange: () => compare() }, el('option', { value: 'time' }, '크기 + 수정 시간'), el('option', { value: 'size' }, '크기만'), isFtp ? null : el('option', { value: 'hash' }, '체크섬 (내용 확인)'));
    by.title = '크기 + 수정 시간: 빠름. 평소에 쓰세요\n체크섬: 크기가 같은 파일의 내용이 정말 같은지 확인합니다. 큰 파일이 많으면 오래 걸립니다';
    if (isFtp) { by.value = 'size'; by.disabled = true; by.title = `${only} 크기만 비교합니다`; }
    const onEnter = (fn) => (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); fn(); } };
    const ex = el('input.input.sync-ex', { value: localStorage.getItem('syncExclude') ?? State.info.syncExclude, title: '비교하지 않을 이름. 쉼표로 구분, * 사용 가능 (예: *.log, tmp)', onkeydown: onEnter(() => compare()) });
    const filter = el('input.filter-input', { placeholder: '이름으로 거르기', oninput: () => draw() });
    const bulk = el('button.btn.small', { type: 'button', title: '지금 보이는 항목을 한 번에 바꿉니다', onclick: () => bulkMenu() }, '보이는 항목 모두 ▾');
    const sum = el('div.sync-sum');
    const note = el('div.hint.sync-note');
    const list = el('div.sync-list');

    const visible = () => { const q = filter.value.trim().toLowerCase(); return res ? res.rows.map((_, i) => i).filter((i) => !q || res.rows[i].rel.toLowerCase().includes(q)) : []; };
    // 직접 고른 줄(이름 → 동작)은 옵션을 바꿔도 지킨다. 방향이나 비교가 바뀌면 "건너뜀"만: 나머지는 뜻이 달라진다
    const keepSkips = () => { mine = new Map([...mine].filter(([, a]) => a === 'skip')); };
    const put = (i, a) => { acts[i] = a; if (a === SyncPlan.action(res.rows[i], dir, del.checked)) mine.delete(res.rows[i].rel); else mine.set(res.rows[i].rel, a); };
    const reset = () => {
      for (const b of seg.children) b.classList.toggle('on', b.dataset.v === dir);
      if (dir === 'both') del.checked = false;
      del.disabled = dir === 'both';
      delWrap.lastChild.textContent = ` ${dir === 'down' ? '내 PC' : '서버'}에만 있는 파일은 삭제`;
      delWrap.title = dir === 'both' ? '한쪽 방향으로 맞출 때만 쓸 수 있습니다' : dir === 'down' ? '휴지통으로 보냅니다' : '서버에서 영구 삭제합니다';
      if (res) acts = res.rows.map((r) => { const a = mine.get(r.rel); return a && SyncPlan.choices(r, dir, del.checked).includes(a) ? a : SyncPlan.action(r, dir, del.checked); });
      draw();
    };
    const bulkMenu = () => {
      const r = bulk.getBoundingClientRect();
      const set = (a) => { for (const i of visible()) if (SyncPlan.choices(res.rows[i], dir, del.checked).includes(a)) put(i, a); draw(); };
      showMenu(r.left, r.bottom + 2, [
        { label: '추천대로 되돌리기', action: () => { for (const i of visible()) put(i, SyncPlan.action(res.rows[i], dir, del.checked)); draw(); } },
        '-',
        ...['up', 'down', ...(del.checked ? ['del'] : []), 'skip'].map((a) => ({ label: this.LABEL[a], action: () => set(a) })),
      ]);
    };
    const info = (s, newer) => (s ? el('span', { class: newer ? 'sync-new' : '' }, `${fmtSize(s.size)} · ${fmtDate(s.mtime)}`) : el('span.muted', '없음'));
    const why = (r) => r.why || (r.kind !== 'diff' ? (r.isDir ? '빈 폴더' : '') : r.newer ? `${r.content ? '내용이 다름 · ' : ''}${r.newer === 'l' ? '내 PC' : '서버'} 쪽이 더 새것` : r.content ? '내용만 다름' : SyncPlan.unsure(r) || dir === 'both' ? '크기만 다름 — 직접 고르세요' : '크기가 다름 · 수정 시간은 모름');

    const draw = () => {
      list.innerHTML = '';
      const n = { up: 0, down: 0, del: 0, skip: 0, overUp: 0, overDown: 0, pick: 0 }, bytes = { up: 0, down: 0 };
      if (res) res.rows.forEach((r, i) => { n[acts[i]]++; if (r.kind === 'diff' && acts[i] === 'up') n.overUp++; if (r.kind === 'diff' && acts[i] === 'down') n.overDown++; if (acts[i] === 'skip' && (SyncPlan.unsure(r) || (dir === 'both' && r.kind === 'diff'))) n.pick++; if (acts[i] === 'up' && r.l) bytes.up += r.l.size; if (acts[i] === 'down' && r.r) bytes.down += r.r.size; });
      const total = n.up + n.down + n.del;
      const go = seg.closest('.modal') && seg.closest('.modal').querySelector('.modal-btns').lastChild;
      if (go) { go.disabled = !ready || !total; go.textContent = total ? `동기화 시작 (${total}개)` : '동기화 시작'; }
      bulk.disabled = !ready || !res.rows.length;
      if (!ready) return;
      sum.textContent = !res.rows.length ? `✔ 두 폴더가 같습니다 (같은 파일 ${res.same}개)`
        : [n.up && `⬆ 업로드 ${n.up}개 (${fmtSize(bytes.up)}${n.overUp ? `, 서버 파일 덮어쓰기 ${n.overUp}개` : ''})`, n.down && `⬇ 다운로드 ${n.down}개 (${fmtSize(bytes.down)}${n.overDown ? `, 내 PC 파일 덮어쓰기 ${n.overDown}개` : ''})`, n.del && `🗑 삭제 ${n.del}개`, n.skip && `건너뜀 ${n.skip}개${n.pick ? ` (직접 고를 것 ${n.pick}개)` : ''}`, `같은 파일 ${res.same}개`].filter(Boolean).join('   ·   ');
      const vis = visible();
      for (const i of vis.slice(0, this.SHOW)) {
        const r = res.rows[i];
        const ch = SyncPlan.choices(r, dir, del.checked);
        const s = el('select.enc-select', { disabled: ch.length < 2, onchange: () => { put(i, s.value); draw(); } }, ch.map((a) => el('option', { value: a }, this.LABEL[a])));
        s.value = acts[i];
        list.append(el('div.sync-row.' + acts[i], s, el('span.sync-name', { title: `${r.lpath}\n${r.rpath}` }, (r.isDir ? '📁 ' : '') + r.rel), info(r.l, r.newer === 'l'), info(r.r, r.newer === 'r'), el('span.muted.sync-why', { title: why(r) },
          r.kind === 'diff' && !r.isDir ? el('button.btn.small.sync-cmp', { type: 'button', title: '내 PC 파일과 서버 파일의 내용을 나란히 봅니다', onclick: () => Compare.files(r.lpath, r.rpath, { fsId: tab.fsId }) }, '⇆ 비교') : null, why(r))));
      }
      if (vis.length > this.SHOW) list.append(el('div.hint', `… 외 ${vis.length - this.SHOW}개 (이름으로 거르면 볼 수 있습니다. 보이지 않는 항목도 정해진 대로 처리됩니다)`));
      const hand = res.rows.filter((r, i) => mine.get(r.rel) === acts[i]).length;
      const notes = [
        hand && `✋ 직접 고른 ${hand}개는 옵션을 바꿔도 그대로 둡니다. (보이는 항목 모두 → 추천대로 되돌리기)`,
        res.errors.length && `⚠ 읽지 못해 비교에서 뺀 폴더 ${res.errors.length}개: ${res.errors.slice(0, 3).join(' / ')}`,
        res.truncated && '⚠ 파일이 너무 많아 일부 폴더는 비교하지 못했습니다. 하위 폴더를 열고 나눠서 하세요.',
        isFtp && `${only} 크기만 비교합니다. 크기가 같고 내용만 바뀐 파일은 찾지 못합니다.`,
        res.by === 'time' && '크기와 수정 시간이 모두 같으면 같은 파일로 봅니다. 내용까지 확인하려면 비교 기준을 "체크섬"으로 바꾸세요.',
        res.by === 'hash' && '크기가 같은 파일은 체크섬으로 내용을 확인했습니다. 수정 시간만 다른 파일은 같은 파일로 봅니다.',
        !isFtp && by.value === 'size' && '크기가 같고 내용만 바뀐 파일은 찾지 못합니다.',
        res.convert && (isFtp ? '내용 인코딩 변환이 켜져 있어, 변환된 텍스트 파일은 크기가 달라 계속 다르다고 나올 수 있습니다.' : '내용 인코딩 변환이 켜져 있어, 텍스트 파일은 수정 시간으로만 비교합니다.'),
        res.excluded && `제외한 항목 ${res.excluded}개는 건드리지 않습니다.`,
      ].filter(Boolean);
      note.replaceChildren(...notes.map((t) => el('div', t)));
    };

    const compare = async () => {
      if (token) api.call('sync:cancel', token);
      const my = token = 's' + Date.now() + Math.random().toString(36).slice(2, 7);
      ready = false; res = null; note.innerHTML = '';
      localStorage.setItem('syncExclude', ex.value);
      sum.textContent = '비교하는 중…';
      draw();
      try {
        const r = await api.call('sync:compare', tab.fsId, my, ldir, rdir, { by: by.value, exclude: ex.value, convert: conv });
        if (my !== token || done) return;
        res = r; ready = true; token = null;
        keepSkips();
        reset();
      } catch (e) {
        if (my !== token || done) return;
        token = null;
        sum.textContent = '비교하지 못했습니다: ' + (e.message === 'cancelled' ? '연결이 끊어졌습니다.' : e.message);
      }
    };
    this.onProgress = (t, p) => { if (t === token) sum.textContent = p.total ? `내용 확인하는 중… ${Math.floor((p.hash / p.total) * 100)}% (파일 ${p.total / 2}개)` : `비교하는 중… 폴더 ${p.dirs}개, 항목 ${p.files}개`; };

    /** 지우는 것이 있으면 한 번 더 확인 */
    const confirmDel = async () => {
      if (!ready) return false;
      const dels = res.rows.filter((_, i) => acts[i] === 'del');
      if (!dels.length) return true;
      const onServer = dir === 'up';
      const perm = onServer || await api.call('local:isNetwork', ldir);
      const all = !res.same && !acts.some((a) => a !== 'del');
      return confirmBox('동기화 — 삭제 확인', `${onServer ? '서버' : '내 PC'}에만 있는 ${dels.length}개를 ${perm ? `영구 삭제합니다. ${onServer ? await Backups.syncNote(dels.map((r) => (r.r ? r.r.size : 0))) : hot('되돌릴 수 없습니다') + '.'}` : '휴지통으로 보냅니다.'}\n${onServer ? rdir : ldir}\n\n` +
        (all ? `⚠ ${hot('이 폴더의 파일을 모두 지우게 됩니다')}. 폴더를 맞게 골랐는지 확인하세요.\n\n` : '') +
        dels.slice(0, 10).map((r) => '· ' + r.rel).join('\n') + (dels.length > 10 ? `\n… 외 ${dels.length - 10}개` : ''), { ok: '삭제하고 동기화', danger: true, server: onServer ? tab.profile : undefined });
    };

    const go = await modal({
      title: '🔃 폴더 비교 / 동기화', width: 1040, sticky: true, server: tab.profile,
      body: el('div.sync',
        el('div.sync-paths', el('div', el('b', '내 PC'), el('span.mono', ldir)), el('div', el('b', '서버'), el('span.mono', rdir))),
        el('div.sync-opts', seg, delWrap),
        el('div.sync-opts', el('span.muted', '비교 기준'), by, el('span.muted', '제외'), ex, el('button.btn.small', { type: 'button', onclick: () => compare() }, '⟳ 다시 비교')),
        el('div.sync-opts', sum, el('span.spacer'), bulk, filter),
        el('div.sync-row.sync-head', el('span', '할 일'), el('span', '이름'), el('span', '내 PC'), el('span', '서버'), el('span', '설명')),
        list, note),
      buttons: [{ label: '닫기', value: false }, { label: '동기화 시작', value: true, validate: confirmDel }],
      onOpen: (box) => { box.querySelector('.modal-btns').lastChild.classList.add('primary'); reset(); compare(); }, // Enter 로는 시작하지 않게 primary 로 넘기지 않음
    });
    done = true;
    if (token) { api.call('sync:cancel', token); token = null; }
    if (!go) return;

    const jobs = SyncPlan.build(res, acts);
    try {
      for (const d of ['up', 'down']) {
        const { plan, dirs, dels } = jobs[d];
        if (!plan.length && !dirs.length && !dels.length) continue;
        const what = [plan.length && `${d === 'up' ? '업로드' : '다운로드'} ${plan.length}개`, dels.length && `삭제 ${dels.length}개`].filter(Boolean).join(', ') || `폴더 ${dirs.length}개 만들기`;
        await api.call('xfer:enqueue', {
          sessId: tab.fsId, label: tab.label || (tab.profile.name || tab.profile.host), tabUid: tab.uid, direction: d, convert: conv,
          destDir: d === 'up' ? rdir : ldir,
          items: [{ name: `폴더 동기화 — ${what}`, path: d === 'up' ? ldir : rdir, isDir: false, size: plan.reduce((a, x) => a + x.size, 0), plan, dirs, dels }],
        });
      }
    } catch (e) { toast('동기화를 시작하지 못했습니다: ' + e.message, 'error'); }
  },
};

if (typeof module !== 'undefined') module.exports = { SyncPlan };
else api.on('sync:progress', (t, p) => { if (Sync.onProgress) Sync.onProgress(t, p); });
