'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r || !r.ok) throw new Error(r ? r.error : '알 수 없는 오류');
  return r.data;
}

const listeners = {};
function on(channel, fn) {
  const wrapped = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('api', {
  call,
  on,
  termWrite: (id, data) => ipcRenderer.send('term:write', id, data),
  termResize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
  localInput: (id, text) => ipcRenderer.send('local:input', id, text),
  /** 탐색기에서 끌어다 놓은 File 객체의 실제 경로 */
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } },
});
