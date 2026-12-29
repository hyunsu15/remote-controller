'use strict';
/* 전송을 작업 표시줄과 알림으로 (main/taskbar.js) — 가짜 시계와 가짜 창으로 */
const assert = require('assert');
const { Taskbar, LONG } = require('../src/main/taskbar');
let n = 0, bad = 0;
const test = (name, fn) => { try { fn(); n++; console.log('PASS ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n' + e.stack); } };
function make(focused = false) {
  const x = { t: 1000, focused, log: [] };
  x.b = new Taskbar({ bar: (v, m) => x.log.push(v < 0 ? '지움' : m === 'error' ? '빨강' : +v.toFixed(2)), focused: () => x.focused, flash: () => x.log.push('깜빡'), notify: (a, b) => x.log.push(`알림:${a}|${b}`) }, () => x.t);
  x.up = (id, status, doneBytes = 0, o = {}) => { x.t += o.ms || 0; x.b.update({ id, name: id + '.txt', status, doneBytes, totalBytes: 100, direction: 'down', ...o }); };
  return x;
}
test('여러 개의 진행률을 합치고, 자주 와도 띄엄띄엄 그린다', () => {
  const x = make(); x.up('a', 'queued'); x.up('b', 'queued'); x.up('a', 'running', 50, { ms: 300 }); x.up('a', 'running', 60, { ms: 10 }); x.up('a', 'done', 100, { ms: 300 });
  assert.deepStrictEqual(x.log, [0, 0.25, 0.5]);
});
test('금방 끝난 것은 깜빡이기만, 오래 걸린 것은 알림까지', () => {
  const x = make(); x.up('a', 'running'); x.up('a', 'done', 100, { ms: 500 }); assert.deepStrictEqual(x.log, [0, '지움', '깜빡']);
  x.log.length = 0; x.up('b', 'running'); x.up('c', 'running'); x.up('b', 'done', 100, { ms: LONG }); x.up('c', 'done', 100); assert.deepStrictEqual(x.log.slice(-3), ['지움', '깜빡', '알림:다운로드 완료|b.txt 외 1개']);
});
test('실패하면 빨갛게 두었다가 창을 보면 지운다', () => {
  const x = make(); x.up('a', 'running'); x.up('b', 'running'); x.up('a', 'error', 10, { ms: LONG, error: '권한이 없습니다' }); x.up('b', 'done', 100);
  assert.deepStrictEqual(x.log.slice(-3), ['빨강', '깜빡', '알림:2개 중 1개 다운로드 실패|a.txt: 권한이 없습니다']); x.b.seen(); assert.strictEqual(x.log.pop(), '지움'); x.b.seen(); assert.notStrictEqual(x.log.pop(), '지움');
});
test('보고 있거나 직접 취소하면 알리지 않고, 끄면 아무것도 하지 않는다', () => {
  let x = make(true); x.up('a', 'running'); x.up('a', 'error', 0, { ms: LONG }); assert.deepStrictEqual(x.log, [0, '지움']);
  x = make(); x.up('a', 'running'); x.up('a', 'cancelled', 0, { ms: LONG }); assert.deepStrictEqual(x.log, [0, '지움']);
  x = make(); x.up('a', 'running'); x.b.setOn(false); x.up('a', 'running', 50, { ms: 900 }); x.up('a', 'done', 100, { ms: LONG }); assert.deepStrictEqual(x.log, [0, '지움']);
  x.b.setOn(true); x.log.length = 0; x.up('z', 'done', 100); assert.deepStrictEqual(x.log, []); // 시작을 못 본 것
});
console.log(`\n통과 ${n}, 실패 ${bad}`); process.exit(bad ? 1 : 0);
