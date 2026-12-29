'use strict';
/**
 * 즐겨찾기 폴더
 * - 원격 즐겨찾기는 프로파일에 저장 (프로파일 내보내기에 함께 들어감), 로컬 즐겨찾기는 이 PC 에만
 * - 항목: { path, label, local }  — local: 같이 열 로컬 폴더 (원격 즐겨찾기만)
 * - 예전 형식(경로 문자열)도 그대로 읽음
 */
const Bookmarks = {
  norm(list) {
    return (Array.isArray(list) ? list : []).map((x) => (typeof x === 'string' ? { path: x } : x)).filter((x) => x && x.path);
  },

  clean(list) {
    return this.norm(list).map((b) => {
      const o = { path: b.path.trim() };
      if (b.label && b.label.trim()) o.label = b.label.trim();
      if (b.local && b.local.trim()) o.local = b.local.trim();
      return o;
    }).filter((b) => b.path);
  },

  label(b) { return (b.label ? `${b.label}  —  ${b.path}` : b.path) + (b.local ? `   ⇄ ${b.local}` : ''); },

  /** 목록 편집기 (이름 / 경로 / 같이 열 로컬 폴더). opts.remote: 원격 즐겨찾기 여부, opts.localCur(): 현재 로컬 폴더 */
  editor(list, opts = {}) {
    const items = this.norm(list).map((b) => ({ ...b }));
    const box = el('div.bm-list');
    const draw = () => {
      box.innerHTML = '';
      if (!items.length) box.append(el('div.muted.small', { style: { padding: '4px 2px' } }, '즐겨찾기한 폴더가 없습니다. 파일 관리자의 ★ 버튼으로 추가하거나 아래 "+ 추가"를 누르세요.'));
      items.forEach((b, i) => {
        const lab = el('input.input.bm-label', { value: b.label || '', placeholder: '이름 (선택)' });
        const pth = el('input.input.mono.bm-path', { value: b.path || '', placeholder: opts.remote ? '/서버/폴더' : PC.win ? 'D:\\폴더' : '/home/me/폴더' });
        lab.addEventListener('input', () => { b.label = lab.value; });
        pth.addEventListener('input', () => { b.path = pth.value; });
        const line1 = el('div.inline', lab, pth,
          el('button.icon-btn.tiny', { type: 'button', title: '위로', disabled: i === 0, onclick: () => { items.splice(i - 1, 0, items.splice(i, 1)[0]); draw(); } }, '▲'),
          el('button.icon-btn.tiny', { type: 'button', title: '아래로', disabled: i === items.length - 1, onclick: () => { items.splice(i + 1, 0, items.splice(i, 1)[0]); draw(); } }, '▼'),
          el('button.icon-btn.tiny.del', { type: 'button', title: '삭제', onclick: () => { items.splice(i, 1); draw(); } }, '✕'));
        let line2 = null;
        if (opts.remote) {
          const loc = el('input.input.bm-local', { value: b.local || '', placeholder: '같이 열 내 PC 폴더 (선택) — 고르면 왼쪽 내 PC 패널도 그 폴더로 이동' });
          loc.addEventListener('input', () => { b.local = loc.value; });
          line2 = el('div.inline.bm-line2', el('span.muted.small', '⇄ 내 PC'), loc,
            opts.localCur && opts.localCur() ? el('button.btn.small', { type: 'button', title: opts.localCur(), onclick: () => { loc.value = b.local = opts.localCur(); } }, '지금 내 PC 폴더') : null,
            el('button.btn.small', { type: 'button', onclick: async () => { const r = await api.call('dialog:openDir'); if (r) loc.value = b.local = r; } }, '찾아보기'));
        }
        box.append(el('div.bm-item', line1, line2));
      });
      box.append(el('button.btn.small', { type: 'button', style: { marginTop: '4px' }, onclick: () => { items.push({ path: opts.defaultPath || '', label: '' }); draw(); const ins = box.querySelectorAll('.bm-path'); ins[ins.length - 1]?.focus(); } }, '+ 추가'));
    };
    draw();
    return { el: box, get: () => this.clean(items) };
  },

  /** 현재 폴더를 즐겨찾기에 추가 (이름, 로컬 폴더 함께) */
  async add(pane) {
    const cwd = pane.cwd;
    if (!cwd || cwd === '::drives') return;
    const label = el('input.input', { placeholder: '이름 (선택) — 예) 운영 로그' });
    const localCur = pane.isRemote ? pane.tab.local.cwd : '';
    const withLocal = el('input', { type: 'checkbox' });
    const r = await modal({
      title: '★ 즐겨찾기에 추가',
      width: 520,
      body: el('div',
        el('div.mono.small.break', { style: { marginBottom: '8px' } }, cwd),
        label,
        pane.isRemote && localCur && localCur !== '::drives' ? el('label.check', { style: { marginTop: '8px' } }, withLocal, ` 내 PC 폴더도 같이 저장 (${localCur})`) : null,
        pane.isRemote ? el('div.hint', pane.tab.profile.temp ? '바로 연결한 서버는 목록에 저장해야 즐겨찾기가 남습니다.' : '이 서버 정보와 함께 이 PC 에 저장되고, 서버 목록을 내보내면 같이 옮겨집니다.') : el('div.hint', '내 PC 즐겨찾기는 이 PC 에만 저장됩니다.')),
      buttons: [{ label: '취소', value: null }, { label: '추가', primary: true, value: () => ({ label: label.value.trim(), local: withLocal.checked ? localCur : '' }) }],
    });
    if (!r) return;
    const list = pane.bookmarks().filter((b) => b.path !== cwd);
    await pane.setBookmarks([...list, { path: cwd, label: r.label, local: r.local }]);
    toast('즐겨찾기에 추가했습니다.', 'ok', 1200);
  },

  async manage(pane) {
    const ed = this.editor(pane.bookmarks(), { remote: pane.isRemote, localCur: () => (pane.isRemote && pane.tab.local.cwd !== '::drives' ? pane.tab.local.cwd : ''), defaultPath: pane.cwd });
    const ok = await modal({
      title: `★ ${pane.isRemote ? '서버' : '내 PC'} 즐겨찾기 관리`,
      width: 680,
      body: el('div', ed.el),
      buttons: [{ label: '취소', value: false }, { label: '저장', primary: true, value: true }],
    });
    if (ok) await pane.setBookmarks(ed.get());
  },

  /** 즐겨찾기로 이동 (로컬 폴더가 짝지어져 있으면 로컬 패널도) */
  go(pane, b) {
    pane.go(b.path);
    if (pane.isRemote && b.local) pane.tab.local.go(b.local);
  },
};
