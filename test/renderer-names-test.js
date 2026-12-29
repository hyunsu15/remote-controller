'use strict';
/** 화면 스크립트는 모두 같은 전역을 쓴다: 두 파일이 같은 이름을 선언하면 나중 파일이 통째로 읽히지 않는다. 이름 겹침과 없는 파일을 찾는다 (띄우는 것 없음) */
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'src', 'renderer');
const exists = (src) => { for (let d = dir, i = 0; i < 8; i++, d = path.dirname(d)) if (fs.existsSync(path.join(d, src.replace(/^(\.\.\/)+/, '')))) return true; return fs.existsSync(path.join(dir, src)); };
const list = [...fs.readFileSync(path.join(dir, 'index.html'), 'utf8').matchAll(/<(?:script src|link rel="stylesheet" href)="([^"]+)"/g)].map((m) => m[1]);
const bad = list.filter((s) => !exists(s)).map((s) => '없는 파일: ' + s), seen = new Map();
for (const f of list.filter((s) => /^[\w-]+\.js$/.test(s))) {
  for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^(?:const|let|var|class|function|async function) +([\w$]+)/gm)) {
    if (seen.has(m[1])) bad.push(`이름이 겹침: ${m[1]} (${seen.get(m[1])}, ${f})`); else seen.set(m[1], f);
  }
}
const max = (f, n) => (new RegExp(`const ${n} = ([^;]+);`).exec(fs.readFileSync(path.join(dir, f), 'utf8')) || [])[1];
if (!max('editor.js', 'EDITOR_MAX') || max('editor.js', 'EDITOR_MAX') !== max('../main/texteditor.js', 'MAX')) bad.push(`내장 편집기 크기 한도가 화면과 메인에서 다름\n     예상: ${max('../main/texteditor.js', 'MAX')} (src/main/texteditor.js 의 MAX)\n     실제: ${max('editor.js', 'EDITOR_MAX')} (src/renderer/editor.js 의 EDITOR_MAX)`);
for (const b of bad) console.log('  ✘ ' + b);
console.log(`스크립트 ${list.length}개, 전역 이름 ${seen.size}개\n통과 ${bad.length ? 0 : 1}, 실패 ${bad.length}`);
process.exit(bad.length ? 1 : 0);
