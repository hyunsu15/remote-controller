'use strict';
/** 🕒 최근 바뀐 파일: 서버 폴더 아래에서 어느 기간 안에 바뀐 파일을 새것부터 ("배포에서 무엇이 바뀌었지"). SSH 만 */
const Recent = {
  SINCE: [['60', '1시간'], ['d0', '오늘'], ['d1', '어제부터'], ['10080', '7일']],

  async open(pane, dir) {
    const tab = pane.tab;
    if (!tab.isSSH) return toast('이 서버에서는 명령을 실행할 수 없어 찾을 수 없습니다. SSH(SFTP) 로 접속하세요.', 'error', 5000);
    if (!tab.fsId) return toast('서버에 연결되어 있지 않습니다.', 'error');
    let since = localStorage.getItem('recentSince'), files = [], active = 0, turn = 0, close = null;
    if (!this.SINCE.some(([v]) => v === since)) since = 'd0';
    const seg = el('div.seg', this.SINCE.map(([v, l]) => el('button', { type: 'button', dataset: { v }, onclick: () => { since = v; localStorage.setItem('recentSince', v); load(); } }, l)));
    const logs = el('input', { type: 'checkbox', onchange: () => load() });
    const status = el('div.qo-status'), list = el('div.qo-list', { tabIndex: 0 });
    const mark = () => { [...list.children].forEach((c, i) => c.classList.toggle('active', i === active)); const c = list.children[active]; if (c) c.scrollIntoView({ block: 'nearest' }); };
    const go = async (f) => {
      close(null);
      await pane.go(f.dir);
      pane.selectByPath(f.path);
      pane.listEl.focus();
    };
    const load = async () => {
      const my = ++turn;
      for (const b of seg.children) b.classList.toggle('on', b.dataset.v === since);
      files = []; active = 0;
      list.replaceChildren();
      status.textContent = '⏳ 서버에서 찾는 중… (큰 폴더는 최대 25초)';
      let r;
      try { r = await api.call('fs:recent', tab.fsId, dir, { since, logs: logs.checked }); }
      catch (e) { if (my === turn) status.textContent = '찾지 못했습니다: ' + e.message; return; }
      if (my !== turn) return; // 그사이 기간을 바꿨다
      files = r.files;
      const base = dir === '/' ? '/' : dir + '/';
      list.replaceChildren(...files.map((f, i) => el('div.qo-item.rc-item', { title: f.path, onmousemove: () => { if (active !== i) { active = i; mark(); } }, onclick: () => go(f) },
        el('span.rc-at', fmtDate(f.mtime)), el('span.rc-size', fmtSize(f.size)), el('span.rc-own', f.owner), el('span.qo-name', f.name), el('span.qo-path', f.dir === dir ? '이 폴더' : f.dir.slice(base.length) + '/'))));
      if (!files.length) list.append(el('div.muted', { style: { padding: '10px' } }, '이 기간에 바뀐 파일이 없습니다.'));
      status.textContent = [`${r.total.toLocaleString()}개`, r.total > files.length && `새것부터 ${files.length}개만 표시`, r.cut && '⚠ 폴더가 커서 다 찾지 못했습니다. 더 아래 폴더에서 찾으세요', r.denied && `⚠ 권한이 없어 읽지 못한 폴더 ${r.denied}개는 빠졌습니다`].filter(Boolean).join(' · ');
      mark(); list.focus();
    };
    list.addEventListener('keydown', (ev) => {
      const d = { ArrowDown: 1, ArrowUp: -1, PageDown: 12, PageUp: -12 }[ev.key];
      if (d) { ev.preventDefault(); active = Math.max(0, Math.min(files.length - 1, active + d)); mark(); }
      else if (ev.key === 'Enter' && files[active]) { ev.preventDefault(); ev.stopPropagation(); go(files[active]); }
    });
    await modal({
      title: `🕒 최근 바뀐 파일 — ${tab.profile.name || tab.profile.host}, 하위 폴더까지`, width: 860,
      body: el('div', el('div.rc-bar', seg, el('label.check', logs, ' 로그 파일도 (*.log)'), el('span.muted.small', '찾는 곳: ' + dir)), status, list,
        el('div.hint', '누르면 그 파일로 이동합니다. 수정 시각으로 찾으므로, 압축을 풀거나 복사하면서 예전 시각을 그대로 가져온 파일은 나오지 않습니다.')),
      buttons: [{ label: '닫기', value: null }],
      onOpen: (_b, c) => { close = c; load(); },
    });
    turn++; // 닫은 뒤에 온 답은 버린다
  },
};
