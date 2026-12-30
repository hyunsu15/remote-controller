'use strict';
/* 두 내용을 나란히 놓고 다른 줄을 보여 주는 창 (편집기의 저장 전 확인, 백업 비교, 내 PC 파일 비교가 함께 쓴다) */

const DiffView = {
  /** 줄바꿈 방식(CRLF/LF)만 다르면 같은 내용으로 본다 */
  same(a, b) { return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n'); },

  /** 바이트는 다른데 글자는 같을 때, 무엇이 다른지. 글자가 다르면 '' */
  hidden(a, b, encA, encB) {
    if (!this.same(a, b)) return '';
    return encA !== encB ? `글자는 같고 파일 인코딩만 다릅니다 (${encA || '영문'} → ${encB || '영문'}).` : '글자는 같고 줄바꿈 방식(CRLF/LF)이나 파일 앞 표시(BOM)만 다릅니다.';
  },

  /**
   * left, right: { label, text }. server: 어느 서버의 파일인지 (modal 과 같음). buttons 는 modal() 과 같은 형식.
   * 반환: 누른 버튼의 value (닫으면 null)
   */
  show({ title, server, left, right, sticky, buttons = [{ label: '닫기', value: null, primary: true }], note = '' }) {
    const host = el('div.diff-host');
    const same = this.same(left.text, right.text);
    let view = null;
    const move = (d) => view && view.editor().execCommand(d > 0 ? 'goNextDiff' : 'goPrevDiff');
    return modal({
      title, server, sticky, width: Math.min(1200, window.innerWidth - 60), buttons,
      body: el('div.diff-view',
        el('div.diff-head',
          el('span.diff-label', { title: left.label }, left.label),
          el('span.diff-nav', same ? el('span.muted', '내용이 같습니다') : [
            el('button.btn.small', { type: 'button', onclick: () => move(-1) }, '▲ 이전'),
            el('button.btn.small', { type: 'button', onclick: () => move(1) }, '▼ 다음')]),
          el('span.diff-label', { title: right.label }, right.label)),
        host,
        note ? el('div.hint', note) : null),
      onOpen: () => {
        view = CodeMirror.MergeView(host, {
          value: right.text, origLeft: left.text, lineNumbers: true, readOnly: true, revertButtons: false,
          theme: Settings.isLight() ? 'default' : 'rm-dark', highlightDifferences: true, collapseIdentical: same ? false : 4,
        });
        if (!same) move(1);
      },
    });
  },
};
