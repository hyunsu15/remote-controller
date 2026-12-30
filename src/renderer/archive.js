'use strict';
/**
 * 압축하기 · 압축 풀기 (서버, 내 PC). 우클릭 메뉴에서 시작하고, 하는 동안 목록 위에 한 줄로 보인다.
 * 있던 파일은 덮어쓰지 않는다: 같은 이름이 있으면 "이름 (1)" 로 만든다 (main/archivename.js 와 같은 규칙)
 */
const Archive = {
  RE: /(\.tar\.(?:gz|bz2|xz|zst)|\.(?:zip|jar|war|ear|tar|tgz|tbz2?|txz|tzst|7z|gz|bz2|xz|zst))$/i,
  seq: 0,
  jobs: new Map(),
  opening: new Set(), // 더블클릭해서 풀고 있는 것
  made: new Map(),    // 푼 압축 파일 → 만든 것의 경로 (압축 파일과 이름이 달라도 이미 푼 줄 알게)
  key(pane, e) { return (pane.isRemote ? pane.tab.fsId : 'pc') + '|' + e.path; },

  /** 이 패널에서 풀 수 있는 압축 파일인지 */
  can(pane, e) { return !e.isDir && this.RE.test(e.name) && (pane.isRemote || !/\.(bz2|xz)$/i.test(e.name) || /\.tar\.(bz2|xz)$/i.test(e.name)); },
  /** 더블클릭하면 바로 풀 것인지. jar·war 는 풀려고 여는 파일이 아니고, 이 파일이나 확장자를 열 프로그램을 따로 정해 두었으면 그것을 따른다 */
  byOpen(pane, e) { return !!this.works(pane) && this.can(pane, e) && !/\.(jar|war|ear)$/i.test(e.name) && !['file', 'ext'].includes(OpenWith.resolve(pane, e).source); },
  works(pane) { return pane.cwd && pane.cwd !== '::drives' && (!pane.isRemote || pane.tab.isSSH); },

  /** 우클릭 메뉴 */
  menu(pane, s) {
    if (!s.length || !this.works(pane)) return [];
    const zips = s.filter((e) => this.can(pane, e));
    return [
      zips.length === s.length && { label: s.length > 1 ? `📦 압축 풀기 (${s.length}개)` : '📦 압축 풀기', key: s.length === 1 && this.byOpen(pane, s[0]) ? 'Enter' : '', action: () => this.unpack(pane, s) },
      { label: '🗜 압축하기…', action: () => this.pack(pane, s) },
    ];
  },
  menuMore(pane, s) { return s.length === 1 && this.works(pane) && this.can(pane, s[0]) ? [{ label: '📦 지금 폴더에 바로 풀기 (새 폴더 없이)', action: () => this.unpack(pane, s, true) }] : []; },

  free(name, ext, have) { let n = name + ext, i = 0; while (have.has(n.toLowerCase())) n = `${name} (${++i})${ext}`; return i ? `${name} (${i})` : name; },

  async pack(pane, s) {
    if (pane.isRemote && !pane.tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    const dir = pane.cwd, have = new Set(pane.entries.map((e) => e.name.toLowerCase())), KEY = 'arcFmt_' + (pane.isRemote ? 'server' : 'pc');
    const one = s.length === 1 ? s[0] : null, dot = one && !one.isDir ? one.name.lastIndexOf('.') : -1;
    const base = (one ? (dot > 0 ? one.name.slice(0, dot) : one.name) : pane.dirName().replace(/[\\/:]/g, '')) || '압축';
    let fmt = localStorage.getItem(KEY) || (pane.isRemote ? '.tar.gz' : '.zip'), typed = false;
    const input = el('input.input', { spellcheck: false, 'aria-label': '만들 파일 이름', oninput: () => { typed = true; } }), tail = el('b.arc-ext');
    const pw = el('input.input', { type: 'password', placeholder: '걸지 않으려면 비워 두세요', autocomplete: 'off' });
    const pwRow = pane.isRemote ? null : el('div.arc-pw', el('div.field-label', '암호 (선택)'), pwField(pw), el('div.hint', '탐색기에서는 열리지 않습니다. 이 앱이나 반디집·7-Zip 으로 여세요. 암호를 잊으면 되찾을 수 없습니다.'));
    const seg = el('div.seg.arc-fmt', [['.zip', '윈도우에서 바로 열림'], ['.tar.gz', '리눅스 서버에서 주로 씀']].map(([x, tip]) => el('button', { type: 'button', title: tip, dataset: { x }, onclick: () => { fmt = x; draw(); } }, x.slice(1))));
    const hint = el('div.hint');
    const draw = () => {
      [...seg.children].forEach((b) => b.classList.toggle('on', b.dataset.x === fmt));
      tail.textContent = fmt;
      if (!typed) input.value = this.free(base, fmt, have);
      if (pwRow) pwRow.classList.toggle('hidden', fmt !== '.zip');
    };
    hint.textContent = `지금 폴더에 만듭니다. 원본은 그대로 둡니다.`;
    draw();
    if (pane.isRemote) api.call('arc:canZip', pane.tab.fsId).then((ok) => {
      if (ok) return;
      const b = seg.children[0]; b.disabled = true; b.title = '이 서버에는 zip 프로그램이 없습니다'; if (fmt === '.zip') { fmt = '.tar.gz'; draw(); }
      hint.textContent += ' 이 서버에는 zip 프로그램이 없어 tar.gz 로만 만들 수 있습니다.';
    }, () => { /* 까닭은 압축을 시작할 때 알린다 */ });
    const check = () => {
      let n = input.value.trim();
      if (n.toLowerCase().endsWith(fmt)) n = n.slice(0, -fmt.length);
      if (!n) return fieldError(input, '이름을 입력하세요.');
      const bad = (pane.posix ? /[\\/]/ : /[\\/:*?"<>|]/).exec(n);
      if (bad) return fieldError(input, `이름에 ${bad[0]} 를 쓸 수 없습니다.`);
      if (have.has((n + fmt).toLowerCase())) return fieldError(input, '같은 이름이 이미 있습니다.');
      input.value = n;
      return true;
    };
    const ok = await modal({
      title: `압축하기 — ${one ? one.name : `${s.length}개`}`,
      body: el('div', el('div.field-label', '형식'), seg, el('div.field-label', '이름'), el('div.form-input', el('div.inline', input, tail)), pwRow, hint),
      buttons: [{ label: '취소', value: false }, { label: '압축하기', value: true, primary: true, validate: check }],
      onOpen: () => setTimeout(() => { input.focus(); input.select(); }, 10),
    });
    if (!ok) return;
    localStorage.setItem(KEY, fmt);
    const name = input.value + fmt, r = await this.run(pane, dir, `${name} 만드는 중`, { op: 'pack', items: s.map((x) => x.path), dest: dir, name, password: (fmt === '.zip' && pw.value) || undefined });
    if (r) this.done(pane, dir, r, `${r.paths[0].split(pane.sep).pop()} 만듦${r.size ? ` (${fmtSize(r.size)})` : ''}`, '넣지');
  },

  /** 더블클릭 · Enter. 푸는 동안 또 눌러도 두 번 풀지 않는다 */
  async open(pane, e) {
    const k = this.key(pane, e);
    if (this.opening.has(k)) return;
    this.opening.add(k);
    try {
      const old = this.already(pane, e, k), what = old && (old.isDir ? '폴더' : '파일');
      if (old) {
        const v = await modal({
          title: `${old.name} ${what}${old.isDir ? '가' : '이'} 이미 있습니다`, server: pane.isRemote ? pane.tab.profile : undefined,
          body: el('div', el('div', `이미 푼 압축 파일 같습니다: ${e.name}`), el('div.hint', '하나 더 풀어도 있던 것은 그대로 두고 다른 이름으로 만듭니다.')),
          buttons: [{ label: '취소', value: null }, { label: '하나 더 풀기', value: 'more' }, { label: `그 ${what} ${old.isDir ? '열기' : '보기'}`, value: 'show', primary: true }],
        });
        if (v === 'show') { if (old.isDir) return await pane.go(old.path); return pane.selectByPath(old.path); }
        if (v !== 'more') return;
      }
      await this.unpack(pane, [e]);
    } finally { this.opening.delete(k); }
  },
  /** 이 압축을 푼 것으로 보이는 것: 앞서 여기서 풀어 만든 것, 없으면 확장자를 뗀 이름과 같은 것 */
  already(pane, e, k) {
    const made = this.made.get(k) || [], base = e.name.replace(this.RE, '').toLowerCase(), one = /\.(gz|zst|bz2|xz)$/i.test(e.name) && !/\.tar\.\w+$/i.test(e.name);
    return made.map((p) => pane.entries.find((x) => x.path === p)).find(Boolean) || pane.entries.find((x) => x.path !== e.path && (one ? !x.isDir : x.isDir) && x.name.toLowerCase() === base);
  },

  /** here: 새 폴더 없이 지금 폴더에 바로 */
  async unpack(pane, list, here) {
    if (pane.isRemote && !pane.tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    const dir = pane.cwd;
    let password;
    for (const e of list) {
      for (let first = true; ; first = false) {
        const r = await this.run(pane, dir, `${e.name} 푸는 중`, { op: 'unpack', file: e.path, dest: dir, here: !!here, password });
        if (!r) return;
        if (r.needPassword) { password = await this.askPassword(e.name, r.wrong && !(first && list.indexOf(e))); if (password) continue; return; }
        // 되돌리거나 지워도 그전에 푼 것을 잊지 않게 쌓아 둔다 (마지막에 푼 것이 앞)
        if (!here) this.made.set(this.key(pane, e), [...new Set([...r.paths, ...(this.made.get(this.key(pane, e)) || [])])].slice(0, 20));
        const names = r.paths.map((p) => p.split(pane.sep).pop()), rec = { n: ++undoSeq, dir, paths: r.paths, mark: r.mark };
        pane.unpacked = [...(pane.unpacked || []), rec].slice(-20); // Ctrl+Z
        this.done(pane, dir, r, `${names.length === 1 ? names[0] : `${names.length}개`} 풀었음`, '풀지', rec, e);
        break;
      }
    }
  },

  async askPassword(name, wrong) {
    const pw = el('input.input', { type: 'password', autocomplete: 'off' });
    const ok = await modal({
      title: '암호가 걸린 압축 파일', first: pw,
      body: el('div', el('div.field-label', name + ' 의 암호'), pwField(pw)),
      buttons: [{ label: '취소', value: false }, { label: '풀기', value: true, primary: true, validate: () => !!pw.value || fieldError(pw, '암호를 입력하세요.') }],
      onOpen: () => { if (wrong) fieldError(pw, '암호가 맞지 않습니다.'); },
    });
    return ok ? pw.value : null;
  },

  /** 한 가지 일을 하고, 하는 동안 패널에 한 줄로 보인다. 실패·취소면 알리고 null */
  async run(pane, dir, label, spec) {
    const token = 'a' + ++this.seq, bar = el('i'), num = el('span.muted.clip-note');
    let stopping = false;
    const stop = el('button.btn.small', { type: 'button', onclick: () => { stopping = true; stop.disabled = true; num.textContent = '멈추는 중…'; api.call('arc:cancel', token); } }, '취소');
    const row = el('div.clip-bar.arc-bar', { title: dir }, el('span.clip-what', '📦 ' + label), num, el('span.spacer'), stop, el('div.arc-prog', bar));
    pane.el.insertBefore(row, pane.tableEl);
    this.jobs.set(token, (p) => {
      if (stopping) return;
      const pct = p.total ? Math.min(100, Math.floor(p.done / p.total * 100)) : null;
      num.textContent = pct == null ? (p.done ? fmtSize(p.done) : '') : `${pct}%`;
      bar.style.width = (pct || 0) + '%';
      row.classList.toggle('busy', pct == null);
    });
    row.classList.add('busy');
    try {
      const r = await api.call('arc:run', token, { ...spec, side: pane.isRemote ? pane.tab.fsId : 'pc' });
      if (r.failed) this.failed(pane, spec, r);
      else if (!r.cancelled) return r;
      else toast('멈췄습니다. 만들던 것은 지웠습니다.', 'info', 2500);
    } catch (e) { this.failed(pane, spec, { failed: e.message }); } finally { this.jobs.delete(token); row.remove(); }
    return null;
  },

  /** r.viaPc: 서버에서는 못 해도 내려받으면 풀 수 있을 만한 것 */
  failed(pane, spec, r) {
    if (spec.op === 'pack') return toast(`압축하지 못했습니다: ${r.failed}`, 'error', 9000);
    const name = spec.file.split(pane.sep).pop(), msg = `${name} 을(를) 풀지 못했습니다.\n${r.failed}`;
    if (r.viaPc) toastActs(msg, [this.byPc(pane, { name, path: spec.file })], 'error', 15000); else toast(msg, 'error', 9000);
  },

  /** 알림의 버튼: 내려받아 서버 화면의 내 PC 쪽에서 푼다 */
  byPc(pane, e) { return ['◀ 내려받아 내 PC 에서 풀기', () => this.viaPc(pane, e)]; },
  async viaPc(pane, e) {
    const tab = pane.tab, local = tab.local;
    if (!tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    const it = pane.entries.find((x) => x.path === e.path) || (await api.call('fs:list', tab.fsId, posixDir(e.path)).catch(() => [])).find((x) => x.path === e.path);
    if (!it) return toast(`서버에 ${e.name} 이(가) 없습니다.`, 'error');
    const dest = await Settings.downloadTarget(local.cwd);
    if (!dest) return;
    const ids = await tab.transfer('down', [it], dest);
    if (!ids) return;
    let j;
    do { await new Promise((r) => setTimeout(r, 200)); j = Transfers.jobs.get(ids[0]); } while (j && ['queued', 'running'].includes(j.status));
    if (!j || j.status !== 'done') return; // 까닭은 전송이 알린다
    const path = j.out || local.join(dest, j.savedAs || it.name);
    if (!local.samePath(local.cwd, dest) && !(await local.go(dest))) return;
    await this.unpack(local, [{ name: path.split(local.sep).pop(), path, isDir: false }]);
  },

  /** rec: 푼 것이면 그 기록. [폴더 열기] 와 [되돌리기] 를 붙인다 */
  async done(pane, dir, r, text, verb, rec, file) {
    const same = () => pane.samePath(pane.cwd, dir), warn = [];
    if (r.lost) warn.push(`${r.lost}개는 ${verb} 못했습니다${r.skipped && r.skipped.length ? ': ' + r.skipped.slice(0, 3).join(', ') : ''}`);
    if (r.garbled) warn.push('이 서버의 unzip 이 한글을 몰라 한글 이름이 깨졌습니다. 내려받아 내 PC 에서 풀면 제대로 됩니다.');
    if (r.changed) warn.push('압축하는 동안 바뀐 파일이 있습니다 (쓰이고 있는 로그 등). 그때까지의 내용이 들어 있습니다.');
    if (same()) {
      await pane.refresh();
      const now = new Set(r.paths);
      if (same()) { pane.sel = new Set(pane.entries.filter((e) => now.has(e.path)).map((e) => e.path)); pane.paintSel(); }
    }
    const msg = `${warn.length ? '⚠' : '✔'} ${text}${same() ? '' : `\n→ ${dir}`}${warn.length ? '\n' + warn.join('\n') : ''}`;
    const one = same() && rec && r.paths.length === 1 && pane.entries.find((e) => e.path === r.paths[0]), acts = [];
    if (!same()) acts.push(['그 폴더 열기', () => pane.go(dir), !!rec]); else if (one && one.isDir) acts.push(['폴더 열기', () => pane.go(one.path), true]);
    if (r.garbled && file) acts.push(this.byPc(pane, file));
    if (rec) acts.push(['↶ 되돌리기', () => this.undo(pane, rec)]);
    if (acts.length) toastActs(msg, acts, warn.length ? 'error' : 'ok'); else toast(msg, warn.length ? 'error' : 'ok', warn.length ? 9000 : 3000);
  },

  /**
   * 풀어서 새로 만든 것만 치운다. 압축 파일과 있던 것은 그대로. 내 PC 는 휴지통으로, 휴지통이 없는 곳은 바로 지운다
   * 푼 뒤에 고치거나 넣은 것이 있으면 묻는다. ask: 늘 묻는다 (Ctrl+Z: 무엇을 되돌리는지 보이지 않으므로)
   */
  async undo(pane, rec, ask) {
    if (pane.isRemote && !pane.tab.fsId) return toast('서버에 연결되어 있지 않아 되돌리지 못했습니다.', 'error');
    const { dir } = rec, forget = () => { rec.gone = true; pane.unpacked = (pane.unpacked || []).filter((x) => x !== rec); };
    let paths = rec.paths, net = false;
    if (!rec.gone) {
      try {
        const now = new Set((await (pane.isRemote ? api.call('fs:list', pane.tab.fsId, dir) : api.call('local:list', dir))).map((e) => e.path));
        paths = paths.filter((p) => now.has(p));
      } catch (e) { return toast('되돌리지 못했습니다: ' + e.message, 'error', 8000); }
    }
    if (rec.gone || !paths.length) { forget(); return toast('푼 것이 이미 없습니다. 지웠거나 이름을 바꾼 것 같습니다.', 'info', 3500); }
    net = !pane.isRemote && await api.call('local:isNetwork', dir).catch(() => false);
    const mark = await api.call('arc:mark', pane.isRemote ? pane.tab.fsId : 'pc', rec.paths).catch(() => null), same = !!mark && mark === rec.mark;
    if (ask || !same) {
      const what = paths.length === 1 ? paths[0].split(pane.sep).pop() : `${paths[0].split(pane.sep).pop()} 외 ${paths.length - 1}개`;
      const ok = await confirmBox('압축 풀기 되돌리기', [
        `압축을 풀어 만든 ${what} 을(를) ${pane.isRemote ? '서버에서 지웁니다' : net ? '지웁니다' : '휴지통으로 옮깁니다'}. 압축 파일은 그대로 둡니다.`,
        same ? '' : `\n${hot(mark && rec.mark ? '푼 뒤에 고치거나 넣은 것이 있습니다' : '푼 뒤에 바뀐 것이 있는지 확인하지 못했습니다')}. ${pane.isRemote || net ? '함께 지워지고 되살릴 수 없습니다.' : '함께 휴지통으로 갑니다.'}`,
      ].join('\n').trim(), { ok: '되돌리기', danger: !same, server: pane.isRemote ? pane.tab.profile : undefined });
      if (!ok) return;
    }
    forget();
    const inside = paths.some((p) => pane.samePath(pane.cwd, p) || pane.cwd.startsWith(p + pane.sep));
    try {
      if (inside) await pane.go(dir); // 지울 폴더 안을 보고 있으면 먼저 나온다
      pane.setBusy('되돌리는 중…');
      if (pane.isRemote) {
        const now = (await api.call('fs:list', pane.tab.fsId, dir)).filter((e) => paths.includes(e.path));
        await api.call('fs:remove', pane.tab.fsId, now.map((e) => ({ path: e.path, isDir: e.isDir, isLink: e.isLink, mode: e.mode })), { noBackup: true });
      } else await api.call(net ? 'local:rmPermanent' : 'local:trash', paths);
      toast(`↶ 되돌렸습니다${pane.isRemote || net ? '' : ' (휴지통으로 옮김)'}: ${paths.length === 1 ? paths[0].split(pane.sep).pop() : `${paths.length}개`}`, 'ok');
    } catch (e) { toast('되돌리지 못했습니다: ' + e.message, 'error', 8000); } finally { pane.setBusy(null); }
    if (pane.samePath(pane.cwd, dir)) await pane.refresh();
  },
};
if (typeof api !== 'undefined') api.on('arc:progress', (t, p) => { const f = Archive.jobs.get(t); if (f) f(p); });
