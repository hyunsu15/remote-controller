'use strict';
/** 터미널의 파일:줄 찾기 (renderer/termlinks.js find, row) */
const assert = require('assert'), { TermLinks } = require('../src/renderer/termlinks');
const got = (s) => TermLinks.find(s).map((x) => [x.file, x.line, x.col].concat(x.pkg == null ? [] : x.pkg)), yes = (s, ...w) => assert.deepStrictEqual(got(s), w, s), no = (...l) => { for (const s of l) assert.deepStrictEqual(got(s), [], s); };
yes('src/main.c:12:5: error: expected', ['src/main.c', 12, 5]);
yes('/app/src/Order.java:42: error: cannot find symbol', ['/app/src/Order.java', 42, 0]);
yes('\tat com.foo.bar.Order.run(Order.java:42)', ['Order.java', 42, 0, 'com/foo/bar']);
yes('\tat com.foo.Order$1.run(Order.java:7) ~[app.jar:1.0]', ['Order.java', 7, 0, 'com/foo']);
yes('  File "/srv/my app/a.py", line 3, in <module>', ['/srv/my app/a.py', 3, 0]);
yes('./run.sh: line 12: foo: command not found', ['./run.sh', 12, 0]); yes('배포.sh: 줄 4: 문법 오류', ['배포.sh', 4, 0]);
yes('[ERROR] /app/src/A.java:[42,10] error: x', ['/app/src/A.java', 42, 10]);
yes('nginx: [emerg] unknown directive in /etc/nginx/nginx.conf:12', ['/etc/nginx/nginx.conf', 12, 0]);
yes('PHP Fatal error: x in /var/www/a.php on line 9', ['/var/www/a.php', 9, 0]); yes('died at ./x.pl line 3.', ['./x.pl', 3, 0]);
yes('src/a.ts(12,5): error TS2304', ['src/a.ts', 12, 5]); yes('Syntax error at line 5, column 3, file ord.pc:', ['ord.pc', 5, 3]);
yes('make: *** [Makefile:12: all] Error 2', ['Makefile', 12, 0]); yes('    at run (/app/lib/a.js:10:3)', ['/app/lib/a.js', 10, 3]);
yes('a.c:1: x, b.h:2', ['a.c', 1, 0], ['b.h', 2, 0]);
no('http://example.com:8080/a', 'https://cdn.x.com/lib/a.js:12:3', 'db.example.com:5432', '10.0.0.1:22', '12:30:45', '30/Dec/2026:10:00:00', '-rw-r--r-- 1 a a 10 12월 30 10:30 a.c', 'user@host:22', 'localhost:3000', 'tcp 0 0 0.0.0.0:80', '2026-12-30 10:00:01 INFO', 'a.c:0: x', 'library/nginx:1');
// 한글은 두 칸, 꺾인 줄은 이어서
const cells = (s, cols) => { const rows = [[]]; for (const c of s) { const w = /[가-힣]/.test(c) ? 2 : 1; if (rows[rows.length - 1].length + w > cols) { while (rows[rows.length - 1].length < cols) rows[rows.length - 1].push(['', 1]); rows.push([]); } const r = rows[rows.length - 1]; r.push([c, w]); if (w === 2) r.push(['', 0]); } while (rows[rows.length - 1].length < cols) rows[rows.length - 1].push(['', 1]); return rows; };
const buf = (rows) => ({ getLine: (y) => rows[y] && { length: rows[y].length, isWrapped: y > 0, getCell: (x) => ({ getChars: () => rows[y][x][0], getWidth: () => rows[y][x][1] }) } });
{ const { text, at } = TermLinks.row(buf(cells('오류 /앱/주문.java:42 끝', 9)), 1), [x] = TermLinks.find(text); assert.equal(x.file, '/앱/주문.java'); assert.deepStrictEqual(at[x.from].slice(0, 2), [6, 1]); assert.equal(text.trim(), '오류 /앱/주문.java:42 끝'); }
console.log('✔ 파일:줄 21가지, 아닌 것 13가지, 한글·꺾인 줄');
