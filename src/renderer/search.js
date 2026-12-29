'use strict';
/**
 * 파일 내용 검색 (Ctrl+Shift+F)
 * 원격(SSH): 서버에서 grep 실행 / 로컬: 직접 읽어서 검색
 * 결과 클릭 → 해당 줄 미리보기, 더블클릭 → 서버 글자 파일은 편집기에서 그 줄로, 그 밖에는 그 폴더로 이동해 파일 선택
 */
const ContentSearch = {
  /** text: 처음부터 넣고 바로 찾을 말 */
  async open(pane, dir, text) {
    const tab = pane.tab;
    if (pane.isRemote && !tab.isSSH) return toast('이 서버에서는 명령을 실행할 수 없어 내용으로 찾을 수 없습니다. SSH(SFTP) 로 접속하세요.', 'error', 5000);
    if (pane.isRemote && !tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    if (!pane.isRemote && (!pane.cwd || pane.cwd === '::drives')) return toast('검색할 내 PC 폴더를 먼저 여세요.', 'error');
    const key = pane.isRemote ? 'remote' : 'local';
    tab.lastSearch = tab.lastSearch || {};
    const last = tab.lastSearch[key] || {};
    const saved = JSON.parse(localStorage.getItem('searchOpts') || '{}');

    const q = el('input.input', { value: text || last.pattern || '', placeholder: '파일 안에 적힌 글자 (예: 오류)' });
    let ignoreCase = last.ignoreCase != null ? last.ignoreCase : saved.ignoreCase !== false;
    let regex = text ? false : last.regex != null ? last.regex : !!saved.regex;
    const caseBox = el('input', { type: 'checkbox', checked: !ignoreCase, onchange: () => { ignoreCase = !caseBox.checked; } });
    const reBox = el('input', { type: 'checkbox', checked: regex, onchange: () => { regex = reBox.checked; } });
    const inc = el('input.input', { value: last.include != null ? last.include : (saved.include || ''), placeholder: '예: *.txt, *.log — 비우면 모든 파일' });
    const dirIn = el('input.input.mono', { value: dir || last.dir || pane.cwd });
    const goBtn = el('button.btn.primary', { type: 'button' }, '🔎 찾기');
    const status = el('span.muted.small');
    const list = el('div.sr-list');

    let results = (!text && last.results) || [];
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
      if (!results.length) { list.append(el('div.muted.sr-empty', !last.ran ? '찾을 내용을 넣고 Enter 를 누르세요. 아래 하위 폴더에 있는 파일까지 모두 찾습니다.'
        : `"${last.pattern}" 이(가) 들어 있는 파일이 없습니다.` + (last.include ? `\n파일 종류를 ${last.include} 로 좁혀 두었습니다. 비우고 다시 찾아 보세요.` : last.ignoreCase === false ? '\n"대소문자 구분"을 끄고 다시 찾아 보세요.' : ''))); return; }
      let curFile = null;
      results.forEach((r, i) => {
        if (r.path !== curFile) {
          curFile = r.path;
          const n = results.filter((x) => x.path === r.path).length;
          list.append(el('div.sr-file', { title: r.path, ondblclick: () => reveal(r) }, '📄 ', el('b', rel(r.path).split(/[\\/]/).pop()), el('span.muted.small', '  ' + rel(r.path)), el('span.sr-count', n)));
        }
        const row = el('div.sr-row' + (i === selIdx ? '.sel' : ''), { title: `클릭: 미리보기 · 더블클릭: ${edits(r) ? '편집기에서 이 줄 열기' : '폴더로 이동'}`, onclick: () => { selIdx = i; draw(); peek(r); }, ondblclick: () => (edits(r) ? edit(r) : reveal(r)) },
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
    /** 내장 편집기로 여는 서버 파일인지 */
    const edits = (r) => { const o = pane.isRemote && OpenWith.resolve(pane, { path: r.path, name: r.path.split('/').pop() }).opener; return !!o && o.kind === 'builtin'; };
    const edit = (r) => { closeFn && closeFn(null); Editors.openAt(tab.profile.id, r.path, { line: r.line - 1 }); };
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
          pane.isRemote && { label: '✎ 편집', run: async () => { if (edits(cur._r || r)) return edit(cur._r || r); await reveal(cur._r || r); const e = pane.entries.find((x) => x.path === (cur._r || r).path); if (e) tab.editRemote(e); } },
        ].filter(Boolean),
      });
    };

    const runSearch = async () => {
      const pattern = q.value;
      if (!pattern) { q.focus(); return; }
      if (regex) { try { new RegExp(pattern); } catch (e) { if (!pane.isRemote) return toast('정규식이 잘못되었습니다: ' + e.message, 'error'); } }
      const opts = { pattern, ignoreCase, regex, include: inc.value.trim().replace(/(^|[,;\s])(\.\w+)(?=$|[,;\s])/g, '$1*$2'), maxResults: 2000 };
      localStorage.setItem('searchOpts', JSON.stringify({ ignoreCase, regex, include: opts.include }));
      goBtn.disabled = true;
      status.textContent = '찾는 중…';
      list.innerHTML = '';
      list.append(el('div.muted.sr-empty', pane.isRemote ? '서버에서 찾는 중… (폴더가 크면 오래 걸릴 수 있습니다)' : '파일을 읽는 중…'));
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
        toast('찾지 못했습니다: ' + e.message, 'error', 6000);
      }
      goBtn.disabled = false;
      draw();
    };
    goBtn.addEventListener('click', runSearch);
    for (const i of [q, inc, dirIn]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); runSearch(); } });

    if (last.ran && !text) status.textContent = `지난번에 찾은 결과 ${results.length.toLocaleString()}건`;
    draw();
    await modal({
      title: `🔎 내용으로 찾기 — ${pane.isRemote ? (tab.profile.name || tab.profile.host) : '내 PC'}, 하위 폴더까지`,
      width: Math.min(1000, window.innerWidth - 80),
      body: el('div.sr',
        el('div.sr-form',
          el('div.inline', el('span.form-label', '찾을 내용'), q, goBtn),
          el('div.inline', el('span.form-label', '찾을 폴더'), dirIn),
          el('div.inline', el('span.form-label', '파일 종류'), inc,
            el('label.check', { title: '켜면 Error 와 error 를 다른 글자로 봅니다' }, caseBox, ' 대소문자 구분'),
            el('label.check', { title: '글자 대신 규칙으로 찾습니다. 예: 오류|경고 (둘 중 하나). 보통은 끄고 쓰세요' + (pane.isRemote ? '\n서버의 grep -E 문법' : '') }, reBox, ' 정규식'))),
        el('div.inline', status),
        list),
      buttons: [{ label: '닫기', value: null }],
      onOpen: (_b, close) => { closeFn = close; setTimeout(() => { q.focus(); q.select(); }, 0); },
    });
  },
};
