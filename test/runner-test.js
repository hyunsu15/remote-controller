'use strict';
/** 테스트 실행기 자체 점검: 관련 테스트 고르기, 실패 줄 뽑기, 화면 비교 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const { annotate, parseArgs, failures, countPass, discover, pool } = require('./run');
const { select, stale, SRC } = require('./lib/select');
const { compare, crop } = require('./lib/shots');
const ROOT = path.join(__dirname, '..'), tests = discover();
let pass = 0, fail = 0;
const t = (n, fn) => { try { fn(); pass++; console.log('  ✔ ' + n); } catch (e) { fail++; console.log('  ✘ ' + n + '\n' + e.stack); } };
const pick = (...f) => select(ROOT, tests, f);

t('표에 적힌 파일과 화면 테스트가 모두 있음', () => {
  for (const [f, names] of Object.entries(SRC)) {
    assert(fs.existsSync(path.join(ROOT, 'src', f)), f);
    for (const n of names) assert(tests.some((x) => x.name === 'gui-' + n), `${f} → gui-${n}`);
  }
});
t('Node 테스트는 건너건너 쓰는 파일로 고름', () => { const s = pick('src/main/encoding.js'); assert(s.has('integration') && s.has('edit-test')); assert(!pick('src/main/external.js').has('edit-test')); });
t('화면 파일은 표대로만', () => { const s = pick('src/renderer/termfind.js'); assert.deepEqual([...s], ['gui-term']); });
t('표에 없는 화면 파일은 화면 테스트 모두', () => { const n = tests.filter((x) => x.gui).length; assert.equal([...pick('src/renderer/style.css')].filter((x) => x.startsWith('gui-')).length, n); assert.equal([...pick('src/renderer/새파일.js')].length, n); });
t('패키지가 바뀌면 모두, 설명서만 바뀌면 없음', () => { assert.equal(pick('package.json').size, tests.length); assert.equal(pick('README.md').size, 0); });
t('고친 테스트는 자신을 고름', () => assert(pick('test/sync-test.js').has('sync-test')));
t('실패 줄과 설명만 뽑음', () => {
  const out = failures('PASS a\nFAIL b  → 1\n  ✔ c\n  ✘ d \n      Error: x\n      at y\n\n결과: 1');
  assert.deepEqual(out, ['FAIL b  → 1', '✘ d', '    Error: x', '    at y']); assert.equal(countPass('PASS a\n  ✔ c\nFAIL b'), 2);
});
t('동시에 돌아도 되게 테스트마다 포트가 다름', () => {
  const by = {};
  for (const x of tests) {
    const code = fs.readFileSync(x.file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    for (const p of new Set(code.match(/(?<![\d.\-:\/])2[2-6]\d\d(?![\d.\-])/g))) if (!/^222[2-7]$/.test(p)) (by[p] = by[p] || []).push(x.name); // 2222~2227 은 S.port() 로 테스트마다 옮겨 쓴다
  }
  assert.deepEqual(Object.entries(by).filter(([, n]) => n.length > 1), []); assert(Object.keys(by).length > 20);
});
t('지난번에 통과한 뒤로 바뀐 것만', () => {
  const was = { 'src/renderer/sync.js': 'a', 'src/main/xml.js': 'a' }, passed = Object.fromEntries(tests.filter((x) => x.name !== 'gui-term').map((x) => [x.name, was]));
  assert.deepEqual([...stale(ROOT, tests, passed, was)], ['gui-term']); // 통과한 적이 없는 것
  const s = stale(ROOT, tests, passed, { ...was, 'src/renderer/sync.js': 'b' }); assert(s.has('gui-sync') && !s.has('gui-cloud') && !s.has('edit-test'));
  assert.equal(stale(ROOT, tests, passed, { ...was, 'package.json': 'x' }).size, tests.length);
});
t('인수', () => { assert.deepEqual(parseArgs(['--changed', 'main', '--shard', '2/3', 'edit']), { names: ['edit'], changed: true, base: 'main', shard: [2, 3] }); assert.throws(() => parseArgs(['--shard', '4/3'])); assert.throws(() => parseArgs(['--모름'])); });
t('화면 비교: 같음 / 미세한 차이 / 달라진 곳', () => {
  const img = () => ({ width: 100, height: 100, data: Buffer.alloc(40000, 100) });
  const a = img(), b = img(), c = img();
  b.data[0] = 120; for (let y = 50; y < 60; y++) for (let x = 20; x < 30; x++) c.data[(y * 100 + x) * 4] = 255;
  assert.equal(compare(a, img()).changed, false); assert.equal(compare(a, b).changed, false);
  const r = compare(a, c); assert.equal(r.changed, true); assert.deepEqual(r.box, [20, 50, 29, 59]);
  assert.deepEqual(crop(r.box, 100, 100, 24), { x: 0, y: 26, width: 54, height: 58 });
  assert.equal(compare(a, { ...img(), width: 50, height: 200 }).changed, true);
});
(async () => {
  const run = async (n, most, free) => {
    let now = 0, peak = 0; const order = [];
    await pool(Array.from({ length: n }, (_, i) => async () => { order.push(i); peak = Math.max(peak, ++now); await new Promise((r) => setTimeout(r, 60)); now--; }), most, { free: () => free, gap: 1 });
    return { peak, order };
  };
  const GB = 2 ** 30, a = await run(6, 3, 4 * GB), b = await run(3, 3, 0.1 * GB);
  t('동시에 정한 개수까지, 차례대로 모두', () => { assert.equal(a.peak, 3); assert.deepEqual(a.order, [0, 1, 2, 3, 4, 5]); });
  t('메모리가 모자라면 하나씩', () => { assert.equal(b.peak, 1); assert.deepEqual(b.order, [0, 1, 2]); });
  let msg = ''; await pool([async () => { throw new Error('서버'); }, async () => {}], 2, { free: () => GB, gap: 1 }).catch((e) => { msg = e.message; });
  t('시작하지 못한 것이 있으면 알림', () => assert.equal(msg, '서버'));
  t('GitHub 에 까닭을 한 줄로', () => assert.equal(annotate('gui-a: b', '50%\n둘째 줄'), '::error title=gui-a  b::50%25%0A둘째 줄'));
  t('동시에 몇 개', () => { assert.equal(parseArgs(['--jobs', '2']).jobs, 2); assert.throws(() => parseArgs(['--jobs', 'x']), /jobs/); });
  console.log(`\n${pass}개 통과, ${fail}개 실패`); process.exit(fail ? 1 : 0);
})();
