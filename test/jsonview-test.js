'use strict';
/** 터미널·로그의 JSON 찾기와 정리 (renderer/jsonview.js) */
const assert = require('assert'), { JsonView: J } = require('../src/renderer/jsonview');
const list = (s, any) => J.find(s, any).map((x) => x.text), one = (s, w) => assert.deepStrictEqual(list(s), [w], s), none = (...l) => { for (const s of l) assert.deepStrictEqual(list(s), [], s); };
const fmt = (s) => J.format(s).text, A = '{"id":42,"status":"PAID"}';
// 찾기: 앞뒤 글자를 빼고, 비슷한 것은 거른다
one(A, A); one(`2026-12-31 10:00:00 [main] INFO body=${A} done`, A); one(`curl -d '${A}' localhost`, A); one('[{"a":1}]', '[{"a":1}]'); one(`{ ${A.slice(1)}`, `{ ${A.slice(1)}`);
assert.deepStrictEqual(list(`req=${A} res={"ok":true,"n":[1,2]}`), [A, '{"ok":true,"n":[1,2]}']);
none('[INFO] start', '[2026-12-31 10:00:00] x', '[1, 2, 3]', '{}', '[]', 'function a() { return 1; }', "{'a': 1, 'b': 2}", 'if [ "$a" = 1 ]; then', '[ "$x" ]', '{"a":1}', '${VAR} {name}', 'awk \'{print $1}\'', '["a"]');
assert.deepStrictEqual(list('고른 것 {"a":1}', true), ['{"a":1}']);
// 끊긴 것과 틀린 것
let b = J.find('x {"id":42,"items":[{"sku":"A-1","qty":2},{"sku":"B')[0]; assert(b.broken); let f = J.format(b.text); assert.strictEqual(f.text, '{\n  "id": 42,\n  "items": [\n    { "sku": "A-1", "qty": 2 },\n    {'); assert(/끝까지/.test(f.note));
b = J.find('{"id":42,"name":"가나다라마바사아자차카타파하", oops: 1}')[0]; f = J.format(b.text); assert(/형식이 맞지 않아/.test(f.note) && f.text.endsWith('oops: 1}') && f.text.includes('"id": 42,'), f.text);
// 정리: 값을 바꾸지 않는다
assert.strictEqual(fmt('{"id":42,"items":[{"sku":"A-1","qty":2}],"e":{},"n":[]}'), '{\n  "id": 42,\n  "items": [\n    { "sku": "A-1", "qty": 2 }\n  ],\n  "e": {},\n  "n": []\n}');
assert(fmt('{"no":12345678901234567890,"p":1.10,"p":2e+05}').includes('12345678901234567890') && /"p": 1\.10,\n  "p": 2e\+05/.test(fmt('{"no":1,"p":1.10,"p":2e+05}')));
assert.strictEqual(fmt('{"a":"\\uc548\\ub155 \\u0007 \\\\uc548 \\n","b":1}'), '{\n  "a": "안녕 \\u0007 \\\\uc548 \\n",\n  "b": 1\n}');
assert(fmt(JSON.stringify({ a: { long: 'x'.repeat(80), b: 1 } })).includes('"a": {\n    "long"'));
for (const v of [{ a: [1, [2, { b: null }]], '한글 "키"': 'a\\"b/', n: -0.5e-7, t: [true, false] }, [{ a: 1 }, { b: ['x', 'y'] }]]) { const s = JSON.stringify(v); assert.deepStrictEqual(JSON.parse(fmt(s)), v); assert.strictEqual(fmt(fmt(s)), fmt(s)); }
// 고른 글자: 줄이 끊겨 들어와도
assert.deepStrictEqual(J.pick('{"id":42,"sta\ntus":"PAID"}').map((x) => x.text), [A]); assert.strictEqual(J.pick(`${A}\n${A}`).length, 2);
// 크고 이상한 것도 금방
let t0 = Date.now(); J.find('['.repeat(50000)); J.find('{"a":'.repeat(20000)); J.find('{"a":"' + 'x'.repeat(2e6)); fmt(JSON.stringify(Array.from({ length: 20000 }, (_, i) => ({ id: i, name: '이름' + i, tags: ['a', 'b'] })))); assert(Date.now() - t0 < 4000, `느림: ${Date.now() - t0}ms`);
// 화면에서 꺾인 줄: 한글은 두 칸. 넘어갔다는 표시가 없어도 끝까지 찼으면 잇는다
const cells = (s, cols) => { const rows = [[]]; for (const c of s) { const w = /[가-힣]/.test(c) ? 2 : 1; if (rows[rows.length - 1].length + w > cols) { while (rows[rows.length - 1].length < cols) rows[rows.length - 1].push(['', 1]); rows.push([]); } rows[rows.length - 1].push([c, w]); if (w === 2) rows[rows.length - 1].push(['', 0]); } while (rows[rows.length - 1].length < cols) rows[rows.length - 1].push(['', 1]); return rows; };
const buf = (rows, wrapped) => ({ getLine: (y) => rows[y] && { length: rows[y].length, isWrapped: wrapped && y > 0, getCell: (x) => ({ getChars: () => rows[y][x][0], getWidth: () => rows[y][x][1] }), translateToString: (trim, a = 0, z = rows[y].length) => { const t = rows[y].slice(a, z).map(([c, w]) => c || (w ? ' ' : '')).join(''); return trim ? t.trimEnd() : t; } } });
const K = '{"이름":"홍길동 고객님","주소":"서울시 종로구","n":12}';
for (const cols of [11, 12, 17, 200]) { const r = cells('$ ' + K + ' 끝', cols), B = buf(r, true); for (const y of [0, r.length - 2].filter((v) => v >= 0)) assert.strictEqual((J.inBuffer(B, 5, y) || {}).text, K, `${cols}칸 ${y}줄`); assert.strictEqual(J.inBuffer(B, 0, 0), null); }
assert.strictEqual(J.inBuffer(buf(cells('{"abc":"defgh","ij":[1,2,3],"kl":"mnopqrs"}', 11), false), 3, 1).text, '{"abc":"defgh","ij":[1,2,3],"kl":"mnopqrs"}');
console.log('PASS JSON 찾기와 정리');
