'use strict';
/** 내 PC 폴더가 바뀌었는지 보기 (main/localwatch.js): 시계를 직접 돌려 언제 읽고 언제 알리는지 확인 */
const assert = require('assert');
const { LocalWatch } = require('../src/main/localwatch');
let n = 0, bad = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };

/** 가짜 폴더: files 를 고치고 touch() 하면 폴더 시각이 바뀐다 */
function make(o = {}) {
  const w = { clock: 1e6, at: 1, files: { a: 1 }, reads: 0, told: [] };
  w.watch = new LocalWatch({
    now: () => w.clock, tick: 1e9, tell: (d, l) => w.told.push([d, l.map((e) => e.name + e.size).join()]),
    mtime: async () => { if (w.gone) throw new Error('ENOENT'); return w.at; },
    list: async () => { w.reads++; w.clock += o.cost || 0; return Object.entries(w.files).map(([name, size]) => ({ name, size, mtime: 0, isDir: false })); },
  });
  w.sec = async (k = 1) => { for (let i = 0; i < k; i++) { w.clock += 1000; await w.watch.look(); } };
  w.end = () => w.watch.stop();
  return w;
}

(async () => {
  await t('처음 한 번 보내고, 바뀌지 않으면 목록을 자주 읽지 않는다', async () => {
    const w = make(); w.watch.set(['C:\\x']); await w.sec(); assert.deepEqual(w.told, [['C:\\x', 'a1']]);
    await w.sec(20); assert.equal(w.told.length, 1); assert(w.reads <= 6, `20초 동안 목록을 ${w.reads}번 읽음`); w.end();
  });
  await t('파일이 생기면 다음 1초에, 커지는 동안은 매번', async () => {
    const w = make(); w.watch.set(['x']); await w.sec();
    w.files.b = 1; w.at++; await w.sec(); assert.equal(w.told.at(-1)[1], 'a1,b1');
    w.files.b = 2; await w.sec(); assert.equal(w.told.at(-1)[1], 'a1,b2'); w.files.b = 3; await w.sec(); assert.equal(w.told.at(-1)[1], 'a1,b3'); w.end();
  });
  await t('시각이 그대로인 채 커진 파일도 몇 초 안에', async () => {
    const w = make(); w.watch.set(['x']); await w.sec(8); w.files.a = 9; await w.sec(6); assert.equal(w.told.at(-1)[1], 'a9'); w.end();
  });
  await t('읽는 데 오래 걸리는 폴더는 뜸하게', async () => {
    const w = make({ cost: 1000 }); w.watch.set(['x']);
    for (let i = 0; i < 60; i++) { w.at++; await w.sec(); }
    assert(w.reads <= 5, `계속 바뀌어도 1분에 ${w.reads}번만 읽어야 함`); w.end();
  });
  await t('한 번 느렸다고 오래 쉬지 않는다', async () => {
    const o = { cost: 5 }, w = make(o); w.watch.set(['x']); await w.sec(3);
    o.cost = 3000; w.at++; w.files.b = 1; await w.sec(); o.cost = 5; assert.equal(w.told.at(-1)[1], 'a1,b1');
    w.at++; w.files.c = 1; await w.sec(2); assert.equal(w.told.at(-1)[1], 'a1,b1,c1'); w.end();
  });
  await t('다시 보이게 된 폴더는 달라진 것이 없어도 한 번, 떠난 폴더는 알리지 않는다', async () => {
    const w = make(); w.watch.set(['x']); await w.sec(); w.watch.set(['x'], ['x']); await w.sec(); assert.equal(w.told.length, 2);
    w.at++; w.files.c = 1; const busy = (w.clock += 1000, w.watch.look()); w.watch.set([]); await busy; assert.equal(w.told.length, 2); assert.equal(w.watch.timer, null);
  });
  await t('지워진 폴더는 조용히 두고, 다시 생기면 이어서', async () => {
    const w = make(); w.watch.set(['x']); await w.sec(); w.gone = true; await w.sec(3); assert.equal(w.told.length, 1);
    w.gone = false; w.files = { z: 5 }; await w.sec(6); assert.equal(w.told.at(-1)[1], 'z5'); w.end();
  });
  console.log(`\n통과 ${n}, 실패 ${bad}`); process.exit(bad ? 1 : 0);
})();
