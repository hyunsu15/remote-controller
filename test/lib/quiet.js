'use strict';
/**
 * 화면 테스트를 조용하게: 앱 코드는 그대로 두고, 앱이 받는 electron 만 바꿔 준다.
 * - 창은 화면 밖에 두고 앞으로 나오지 않는다. 작업 표시줄에도 없고 쓰던 창의 초점도 빼앗지 않는다 (보려면 RM_SHOW=1)
 * - 클립보드는 이 프로그램 안에만 있는 것을 쓴다. PC 에서 복사해 둔 것이 바뀌지 않고, 동시에 돌려도 섞이지 않는다
 * - 윈도우 알림은 띄우지 않고 notices 에 모은다
 * - 앱을 읽다 난 오류는 오류 창 대신 출력으로 남기고 바로 끝낸다 (누가 닫을 때까지 멈춰 있지 않게)
 */
const Module = require('module');
const electron = require('electron');

const SHOW = !!process.env.RM_SHOW, WIN = process.platform === 'win32';
const FAR = -20000;
const notices = [];

/** 창틀이 있으면 화면 밖에서 안쪽 크기가 들쭉날쭉하다. 창틀 없이 만들고 창틀만큼 뺀다 (안쪽 크기는 보통 창과 같다) */
const EDGE = WIN ? [16, 39] : [0, 0];
class QuietWindow extends electron.BrowserWindow {
  constructor(o = {}) {
    super({
      ...o, width: o.width - EDGE[0], height: o.height - EDGE[1], minWidth: o.minWidth - EDGE[0], minHeight: o.minHeight - EDGE[1],
      frame: false, thickFrame: false, show: false, x: FAR, y: FAR, focusable: false, skipTaskbar: true, webPreferences: { ...o.webPreferences, backgroundThrottling: false },
    });
    super.showInactive();
  }
  setSize(w, h) { super.setSize(w - EDGE[0], h - EDGE[1]); }
  show() {}
  focus() {}
  restore() {}
  flashFrame() {}
  isFocused() { return true; }
}

let clip = '';
Object.assign(electron.clipboard, { readText: () => clip, writeText: (t) => { clip = String(t); }, clear: () => { clip = ''; } });
electron.dialog.showErrorBox = (title, text) => { console.log(`ERROR ${title}\n${text}`); process.exit(2); };

class QuietNotification extends require('events') {
  constructor(o) { super(); this.o = o; }
  static isSupported() { return true; }
  show() { notices.push(this.o); }
  close() {}
}

// electron 의 속성은 다시 정할 수 없어서, 겉을 싸서 몇 개만 바꾼다
const swap = SHOW ? {} : { BrowserWindow: QuietWindow, Notification: QuietNotification };
const quiet = new Proxy({}, { get: (_t, k) => (k in swap ? swap[k] : electron[k]), has: (_t, k) => k in electron, ownKeys: () => Reflect.ownKeys(electron), getOwnPropertyDescriptor: (_t, k) => ({ configurable: true, enumerable: true, value: quiet[k] }) });
const load = Module._load;
Module._load = function (id, ...rest) { return id === 'electron' ? quiet : load.call(this, id, ...rest); };

module.exports = { electron: quiet, notices, SHOW };
