'use strict';
/* 터미널이 CPU 를 덜 쓰게 */

const TermLight = {
  idle: 10000, // 입력이 없으면 이만큼 뒤에 커서 깜빡임을 멈춘다 (켜진 채로 보인다)

  /** term.open() 한 뒤에 부른다 */
  attach(term) {
    this.skipHidden(term);
    this.restCursor(term);
  },

  /**
   * xterm 은 가려진 동안 그리기를 멈추지만, 출력으로 줄이 밀릴 때 선택 영역만은 계속 다시 그린다.
   * 가려진 동안은 글자 폭도 잴 수 없어 매번 다시 재느라 코어 하나를 다 쓴다. 값만 적어 두고 다시 보일 때 그리게 한다.
   * xterm 안쪽 것이라 이름이 바뀌면 아무것도 하지 않는다 (test/gui-light.js 가 알려 준다)
   */
  skipHidden(term) {
    const rs = term._core && term._core._renderService;
    if (!rs || typeof rs.handleSelectionChanged !== 'function' || typeof rs._isPaused !== 'boolean' || !rs._selectionState) return false;
    const draw = rs.handleSelectionChanged;
    rs.handleSelectionChanged = function (start, end, columnSelectMode) {
      if (!this._isPaused) return draw.call(this, start, end, columnSelectMode);
      Object.assign(this._selectionState, { start, end, columnSelectMode });
      this._needsSelectionRefresh = this._needsFullRefresh = true;
    };
    return true;
  },

  /** 깜빡임은 화면을 계속 다시 그리게 한다. 쓰지 않을 때는 멈추고, 키를 누르거나 클릭하면 다시 (설정 cursorBlink) */
  restCursor(term) {
    let timer = null;
    const wake = () => {
      clearTimeout(timer);
      const mode = Settings.get('cursorBlink'), on = mode !== 'off';
      if (term.options.cursorBlink !== on) term.options.cursorBlink = on;
      if (mode === 'rest') timer = setTimeout(() => { term.options.cursorBlink = false; }, this.idle);
    };
    term.onKey(wake);
    term.onData(wake); // 붙여넣기, 한글 입력
    term.textarea.addEventListener('focus', wake);
    term.element.addEventListener('mousedown', wake);
    term.loadAddon({ activate() {}, dispose() { clearTimeout(timer); } });
    term.wakeCursor = wake; // 설정을 바꾸면 바로 적용되게
    wake();
  },
};
