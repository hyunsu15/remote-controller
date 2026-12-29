'use strict';
/* 파일 이름 고르기 (renderer/match.js) */
const assert = require('assert');
const { nameFilter, isPlainFilter, hangulKeys, typedIndex } = require('../src/renderer/match');
let n = 0, bad = 0;
const test = (name, fn) => { try { fn(); n++; console.log('PASS ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n' + e.stack); } };
const NAMES = ['app.log', 'app.log.gz', 'App-error.LOG', 'a+b(1).txt', '보고서 최종.xlsx', '보고서.txt'];
const pick = (q) => NAMES.filter(nameFilter(q));
test('찾기: 그냥 글자, 여러 낱말, 빼기, *와 ?', () => {
  assert.strictEqual(nameFilter('  '), null); assert.strictEqual(nameFilter('!'), null);
  assert.deepStrictEqual(pick('APP'), ['app.log', 'app.log.gz', 'App-error.LOG']);
  assert.deepStrictEqual(pick('*.log'), ['app.log', 'App-error.LOG']);
  assert.deepStrictEqual(pick('app !gz'), ['app.log', 'App-error.LOG']);
  assert.deepStrictEqual(pick('app !*.gz !error'), ['app.log']);
  assert.deepStrictEqual(pick('최종 보고서'), ['보고서 최종.xlsx']); assert.deepStrictEqual(pick('보고서 최종'), ['보고서 최종.xlsx']);
  assert.deepStrictEqual(pick('a+b(1)'), ['a+b(1).txt']); assert.deepStrictEqual(pick('a+?(1).*'), ['a+b(1).txt']); assert.deepStrictEqual(pick('*[x'), []);
  assert(isPlainFilter('app log') && !isPlainFilter('*.log') && !isPlainFilter('a !b'));
});
test('글자를 쳐서 가기: 이어 친 글자, 같은 글자 거듭, 한글은 두벌식 키로', () => {
  const L = ['aaa', 'abc', 'b1', 'b2', '값.txt', '보고서'];
  assert.strictEqual(typedIndex(L, 'a', -1), 0); assert.strictEqual(typedIndex(L, 'ab', 0), 1); assert.strictEqual(typedIndex(L, 'b', 2), 3); assert.strictEqual(typedIndex(L, 'bb', 3), 2); // 끝에서 처음으로
  assert.strictEqual(typedIndex(L, 'aa', 0), 0); assert.strictEqual(typedIndex(L, 'x', 0), -1); assert.strictEqual(typedIndex([], 'a', -1), -1);
  assert.strictEqual(hangulKeys('보고서 값'), 'qhrhtj rkqt'); assert.strictEqual(hangulKeys('ab-힣'), 'ab-glg');
  assert.strictEqual(typedIndex(L, 'q', -1), 5); assert.strictEqual(typedIndex(L, 'qhr', 5), 5); assert.strictEqual(typedIndex(L, 'rkq', 0), 4);
});
console.log(`\n통과 ${n}, 실패 ${bad}`); process.exit(bad ? 1 : 0);
