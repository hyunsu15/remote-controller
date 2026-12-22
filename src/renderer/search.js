'use strict';
/**
 * 파일 내용 검색 (Ctrl+Shift+F)
 * 원격(SSH): 서버에서 grep 실행 / 로컬: 직접 읽어서 검색
 * 결과 클릭 → 해당 줄 미리보기, 더블클릭 → 그 폴더로 이동해 파일 선택
 */
const ContentSearch = {
  async open(pane, dir) {
    const tab = pane.tab;
    if (pane.isRemote && !tab.isSSH) return toast('FTP 는 서버에서 명령을 실행할 수 없어 내용 검색을 지원하지 않습니다. SSH(SFTP) 프로파일로 접속하세요.', 'error', 5000);
    if (pane.isRemote && !tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    if (!pane.isRemote && (!pane.cwd || pane.cwd === '::drives')) return toast('검색할 내 PC 폴더를 먼저 여세요.', 'error');
    const key = pane.isRemote ? 'remote' : 'local';
    tab.lastSearch = tab.lastSearch || {};
    const last = tab.lastSearch[key] || {};
    const saved = JSON.parse(localStorage.getItem('searchOpts') || '{}');

    const q = el('input.input', { value: last.pattern || '', placeholder: '찾을 내용' });
    const caseBtn = el('button.btn.small.toggle', { type: 'button', title: '대소문자 구분' }, 'Aa');
    const reBtn = el('button.btn.small.toggle', { type: 'button', title: '정규식 (서버는 grep -E 문법)' }, '.*');
    let ignoreCase = last.ignoreCase != null ? last.ignoreCase : saved.ignoreCase !== false;
    let regex = last.regex != null ? last.regex : !!saved.regex;
    const syncT = () => { caseBtn.classList.toggle('on', !ignoreCase); reBtn.classList.toggle('on', regex); };
    caseBtn.addEventListener('click', () => { ignoreCase = !ignoreCase; syncT(); });
    reBtn.addEventListener('click', () => { regex = !regex; syncT(); });
    syncT();
    const inc = el('input.input', { value: last.include != null ? last.include : (saved.include || ''), placeholder: '파일 패턴 (예: *.java, *.xml) — 비우면 전체' });
    const dirIn = el('input.input.mono', { value: dir || last.dir || pane.cwd });
    const goBtn = el('button.btn.primary', { type: 'button' }, '🔎 검색');
    const status = el('span.muted.small');
    const list = el('div.sr-list');

    let results = last.results || [];
    let selIdx = -1;
    let closeFn = null;

    const hl = (text) => {
      let re = null;
      try { re = new RegExp(regex ? q.value : q.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ignoreCase ? 'gi' : 'g'); } catch (_) {}
      if (!re || !q.value) return [document.createTextNode(text)];
      const out = [];
      let i = 0, m, guard = 0;
      while ((m = re.exec(text)) && guard++ < 50) {
        if (!m[0].length) { re.lastIndex++; continue; }
        out.push(document.createTextNode(text.slice(i, m.index)), el('mark', m[0]));
        i = m.index + m[0].length;
      }
      out.push(document.createTextNode(text.slice(i)));
      return out;
    };
    const rel = (p) => {
      const base = (last.dir || dirIn.value).replace(/[\\/]+$/, '');
      return p.startsWith(base) ? p.slice(base.length).replace(/^[\\/]/, '') || p : p;
    };
    const draw = () => {
      list.innerHTML = '';
      if (!results.length) { list.append(el('div.muted.sr-empty', last.ran ? '찾은 결과가 없습니다.' : '검색어를 입력하고 Enter')); return; }
      let curFile = null;
      results.forEach((r, i) => {
        if (r.path !== curFile) {
          curFile = r.path;
          const n = results.filter((x) => x.path === r.path).length;
          list.append(el('div.sr-file', { title: r.path, ondblclick: () => reveal(r) }, '📄 ', el('b', rel(r.path).split(/[\\/]/).pop()), el('span.muted.small', '  ' + rel(r.path)), el('span.sr-count', n)));
        }
        const row = el('div.sr-row' + (i === selIdx ? '.sel' : ''), { title: '클릭: 미리보기 · 더블클릭: 폴더로 이동', onclick: () => { selIdx = i; draw(); peek(r); }, ondblclick: () => reveal(r) },
          el('span.sr-ln', r.line), el('span.sr-text', ...hl(r.text.trim())));
        list.append(row);
      });
    };

    const isWin = !pane.isRemote;
    const dirOf = (p) => (isWin ? p.replace(/[\\][^\\]*$/, '') || p : p.replace(/\/[^/]*$/, '') || '/');
    const reveal = async (r) => {
      closeFn && closeFn(null);
      await pane.go(dirOf(r.path));
      pane.selectByPath(r.path);
      pane.listEl.focus();
    };
    const peek = (r) => {
      const name = r.path.split(/[\\/]/).pop();
      Preview.show({
        name: `${name} : ${r.line}`, path: r.path, _r: r,
        read: (max) => (pane.isRemote ? api.call('fs:readHead', tab.fsId, r.path, max) : api.call('local:readHead', r.path, max)),
        encoding: pane.isRemote ? (tab.convOn ? tab.conv.remote : tab.encoding) : 'auto',
      }, {
        line: r.line,
        nav: (cur, d) => {
          // 다음/이전 결과로
          const i = results.findIndex((x) => x === cur._r) + d;
          const n = results[i];
          if (!n) return null;
          selIdx = i; draw();
          const nm = n.path.split(/[\\/]/).pop();
          return { name: `${nm} : ${n.line}`, path: n.path, _r: n, _line: n.line,
            read: (max) => (pane.isRemote ? api.call('fs:readHead', tab.fsId, n.path, max) : api.call('local:readHead', n.path, max)),
            encoding: pane.isRemote ? (tab.convOn ? tab.conv.remote : tab.encoding) : 'auto' };
        },
        actions: (cur) => [
          { label: '📂 폴더로 이동', run: () => reveal(cur._r || r) },
          pane.isRemote && { label: '✎ 편집', run: async () => { await reveal(cur._r || r); const e = pane.entries.find((x) => x.path === (cur._r || r).path); if (e) tab.editRemote(e); } },
        ].filter(Boolean),
      });
    };

    const runSearch = async () => {
      const pattern = q.value;
      if (!pattern) { q.focus(); return; }
      if (regex) { try { new RegExp(pattern); } catch (e) { if (!pane.isRemote) return toast('정규식 오류: ' + e.message, 'error'); } }
      const opts = { pattern, ignoreCase, regex, include: inc.value.trim(), maxResults: 2000 };
      localStorage.setItem('searchOpts', JSON.stringify({ ignoreCase, regex, include: opts.include }));
      goBtn.disabled = true;
      status.textContent = '검색 중…';
      list.innerHTML = '';
      list.append(el('div.muted.sr-empty', pane.isRemote ? '서버에서 grep 실행 중… (폴더가 크면 오래 걸릴 수 있습니다)' : '파일을 읽는 중…'));
      const t0 = Date.now();
      try {
        const d = dirIn.value.trim() || pane.cwd;
        const r = pane.isRemote ? await api.call('fs:grep', tab.fsId, d, opts) : await api.call('local:grep', d, opts);
        results = r.results;
        selIdx = -1;
        Object.assign(last, { ...opts, dir: d, results, ran: true });
        tab.lastSearch[key] = last;
        const files = new Set(results.map((x) => x.path)).size;
        status.textContent = `${files}개 파일에서 ${results.length.toLocaleString()}건${r.truncated ? ' (너무 많아 일부만 표시)' : ''} · ${((Date.now() - t0) / 1000).toFixed(1)}초`;
      } catch (e) {
        results = [];
        status.textContent = '';
        toast('검색 실패: ' + e.message, 'error', 6000);
      }
      goBtn.disabled = false;
      draw();
    };
    goBtn.addEventListener('click', runSearch);
    for (const i of [q, inc, dirIn]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); runSearch(); } });

    if (last.ran) status.textContent = `이전 검색 결과 ${results.length.toLocaleString()}건`;
    draw();
    await modal({
      title: `🔎 내용 검색 — ${pane.isRemote ? (tab.profile.name || tab.profile.host) + ' (서버에서 grep)' : '내 PC'}`,
      width: Math.min(1000, window.innerWidth - 80),
      body: el('div.sr',
        el('div.sr-form',
          el('div.inline', q, caseBtn, reBtn, goBtn),
          el('div.inline', inc),
          el('div.inline', el('span.muted.small', { style: { whiteSpace: 'nowrap' } }, '폴더'), dirIn)),
        el('div.inline', status),
        list),
      buttons: [{ label: '닫기', value: null }],
      onOpen: (_b, close) => { closeFn = close; setTimeout(() => { q.focus(); q.select(); }, 0); },
    });
  },
};
