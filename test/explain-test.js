'use strict';
/** 테스트가 실패하면 예상값과 실제값이 나오는지: 일부러 틀리게 해 본다 (lib/explain.js) */
const assert = require('assert'), path = require('path'), vm = require('vm');
const X = require('./lib/explain'), { failures } = require('./run');
globalThis.__rm = globalThis.__rm || X.rt;
let n = 0, bad = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };

const AsyncFunction = (async () => {}).constructor, FILE = path.join(__dirname, 'x-test.js');
/** code 를 테스트처럼 감싸 돌리고, 난 오류의 말(없으면 '') */
const msg = async (code, vars = {}) => { try { await run(code, vars); return ''; } catch (e) { return e.message; } };
const run = (code, vars) => { const names = Object.keys(vars); return new AsyncFunction('assert', ...names, X.transform(`(async () => { ${code} })()`, FILE).replace(/^/, 'return '))(assert, ...names.map((k) => vars[k])); };
const same = async (code, vars, lines) => { const got = (await msg(code, vars)).split('\n'); assert.deepEqual(got, lines); };

(async () => {
  await t('assert(조건): 틀린 조건과 그 안의 값', async () => {
    const by = { '2.txt': { changed: null } };
    await same("assert(/다름/.test(by['2.txt'].changed))", { by }, ['조건이 맞지 않음', "예상: /다름/.test(by['2.txt'].changed)", "실제: by['2.txt'].changed = null, by['2.txt'] = { changed: null }"]);
    await same("assert(a > 1 && list.length === 3, '세 개')", { a: 2, list: [1, 2] }, ['세 개', '예상: list.length === 3', '실제: list.length = 2']);
    await same("assert.ok(!(await get('x')))", { get: async (k) => k + '!' }, ['조건이 맞지 않음', "예상: !(await get('x'))", "실제: await get('x') = 'x!'"]);
    await same('assert(name)', { name: '' }, ['조건이 맞지 않음', '예상: name', "실제: ''"]);
  });
  await t('assert.equal 등: 설명을 적어도 값이 나오고, 긴 값은 다른 곳을 짚음', async () => {
    await same("assert.equal(get(), 'B', '되돌림')", { get: () => 'A' }, ['되돌림 — get()', "예상: 'B'", "실제: 'A'"]);
    await same('assert.deepStrictEqual(a, [{ x: 1, y: 2 }])', { a: [{ x: 1, y: 3 }] }, ['a', '예상: [ { x: 1, y: 2 } ]', '실제: [ { x: 1, y: 3 } ]', '다른 곳: [0].y: 예상 2, 실제 3']);
    await same("assert.match(s, /b/)", { s: 'aaa' }, ['s', '예상: /b/ 에 맞음', "실제: 'aaa'"]);
    await same('assert.notEqual(1, 1)', {}, ['1', '예상: 1 이(가) 아님', '실제: 1']);
    assert.match(await msg("assert.equal('가'.repeat(80) + 'x', '가'.repeat(80) + 'y')"), /다른 곳: 81번째 글자부터/);
  });
  await t('오류가 나야 하는데 나지 않았거나 다른 오류', async () => {
    await same('assert.throws(() => 1)', {}, ['() => 1', '예상: 오류가 남', '실제: 오류 없이 끝남']);
    await same('await assert.rejects(f(), /없음/)', { f: async () => { throw new Error('꽉 참'); } }, ['f()', '예상: 오류가 남 /없음/', '실제: Error: 꽉 참']);
  });
  await t('맞으면 전과 똑같이: ?. 와 값의 순서, this, 돌려주는 값', async () => {
    const o = { v: 3, get() { return this.v; } };
    assert.equal(await msg("assert(!none?.a.b[c()] && o.get() === 3 && typeof 없음 === 'undefined'); assert.equal(await assert.rejects(Promise.reject(new Error('x'))), undefined);", { none: null, o, c: () => { throw new Error('부르면 안 됨'); } }), '');
  });

  /** check 가 적는 줄들 */
  const lines = async (code, vars) => { let out; await run(code, { ...vars, check: (l, ok, info) => { out = ok ? (X.passed(), 'PASS') : X.failed(l, info); } }); return out.split('\n').map((l) => l.trim()); };
  await t('check(이름, 조건, 참고)', async () => {
    assert.deepEqual(await lines("check('횟수', sent > 1 && sent < 100, more)", { sent: 102, more: { ms: 5 } }), ['FAIL 횟수', '예상: sent < 100', '실제: sent = 102', '참고: { ms: 5 }']);
    assert.deepEqual(await lines("check('횟수', sent < 100, sent)", { sent: 102 }), ['FAIL 횟수', '예상: sent < 100', '실제: sent = 102']);
  });
  await t('until(() => 조건): 기다린 조건의 마지막 값. 지난 것은 남지 않음', async () => {
    const until = async (f) => { for (let i = 0; i < 3; i++) if (await f()) return true; return false; }, count = () => 2;
    assert.deepEqual(await lines("check('셋', await until(() => count() === 3))", { until, count }), ['FAIL 셋', '예상: await until(() => count() === 3)', '실제: false', '기다린 것: count() === 3  →  count() = 2']);
    assert.deepEqual(await lines("check('다음', count() === 1)", { count }), ['FAIL 다음', '예상: count() === 1', '실제: count() = 2']);
  });

  /** 화면 흉내: 조건을 화면에서처럼 계산하고 값을 가져온다 */
  class Element { constructor(tag, text) { this.tagName = tag; this.textContent = text; this.id = 'a'; this.className = 'b c'; } }
  class Nodes extends Array {}
  const page = (code, any) => {
    const box = { Element, NodeList: Nodes, HTMLCollection: class {}, document: { querySelector: (s) => (s === 'p' ? new Element('P', ' 두   개 ') : null) }, rows: [1] }; box.window = box; vm.createContext(box);
    const p = X.pageCode(code, any); return { p, value: vm.runInContext(p.code, box), read: () => X.pageText(p.caps, vm.runInContext(X.PAGE_READ, box)) };
  };
  await t('화면에서 계산한 조건: 화면의 값이 나옴', () => {
    const a = page("const q = document.querySelector('p'); rows.length === 1 && q.textContent.includes('없음')");
    assert.equal(a.value, false); assert.deepEqual(a.read(), { want: "q.textContent.includes('없음')", got: 'q.textContent = " 두   개 "' });
    const b = page("!!(document.querySelector('x')?.textContent)", true);
    assert.equal(b.value, false); assert.deepEqual(b.read(), { want: "document.querySelector('x')?.textContent", got: "undefined" });
    assert.equal(X.pageCode('App.save(); true'), null); assert.equal(X.pageCode('문법 오류 ('), null);
  });
  await t('요약에도 예상값과 실제값이 다 나옴', () => {
    assert.deepEqual(failures(`  ✘ 가\n     AssertionError: 나\n     예상: ${'x'.repeat(300)}\n     실제: 2\n         at a\n         at b\n         at c\n  ✔ 다`), ['✘ 가', '    AssertionError: 나', '    예상: ' + 'x'.repeat(300), '    실제: 2', '    at a', '    at b']);
  });
  console.log(`\n통과 ${n}, 실패 ${bad}`); process.exit(bad ? 1 : 0);
})();
