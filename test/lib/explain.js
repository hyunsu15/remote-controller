'use strict';
/**
 * 테스트가 실패하면 예상값과 실제값을 함께 적는다. run.js 가 테스트보다 먼저 읽힌다 (node -r, electron -r).
 *   ✘ 배포한 뒤 바뀐 파일은 알려 줌
 *      예상: /내용이 다름/.test(by['2.txt'].changed)
 *      실제: by['2.txt'].changed = null
 * 테스트를 읽을 때 assert(…)·check(이름, 조건)·until(() => 조건) 의 조건을 찾아, 쓰인 값을 적어 두는 함수로 감싼다.
 * 그래서 테스트에는 따로 적을 것이 없다. 줄 번호는 그대로이고, 읽지 못하는 문법이면 감싸지 않는다.
 * 화면에서 계산하는 조건(js·until 의 글자)도 lib/gui.js 가 page() 로 똑같이 감싼다.
 */
const Module = require('module'), assert = require('assert'), path = require('path'), util = require('util');
const acorn = require('acorn');

const TESTS = path.join(__dirname, '..'), REPO = path.join(TESTS, '..');
const COMPARE = new Set(['==', '===', '!=', '!==', '<', '<=', '>', '>=', 'in', 'instanceof']);
const YESNO = /^(test|includes|startsWith|endsWith|some|every|has|matches|contains|existsSync|isArray)$/;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}… (모두 ${s.length}자)` : s);
const oneLine = (s) => s.replace(/\s*\n\s*/g, ' ').trim();

/* ---- 값과 다른 곳 ---- */
function show(v, n = 600) {
  if (v instanceof Error) return cut(oneLine(`${v.name}: ${v.message}`), n);
  if (typeof v === 'function') return v.name ? `(함수 ${v.name})` : cut(oneLine(String(v)), 120);
  return cut(oneLine(util.inspect(v, { depth: 5, breakLength: Infinity, compact: true, maxStringLength: n, maxArrayLength: 40 })), n);
}

/** 긴 값에서 서로 다른 곳만 (다섯 군데까지) */
function diff(want, got, at = '', out = []) {
  if (out.length >= 5 || util.isDeepStrictEqual(want, got)) return out;
  const box = (x) => x && typeof x === 'object' && !Buffer.isBuffer(x) && (Array.isArray(x) || Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
  if (box(want) && box(got) && Array.isArray(want) === Array.isArray(got)) {
    for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) {
      const p = Array.isArray(want) ? `${at}[${k}]` : at ? `${at}.${k}` : k;
      if (out.length >= 5) break;
      if (!(k in got)) out.push(`${p} 없음 (예상 ${show(want[k], 150)})`);
      else if (!(k in want)) out.push(`${p} 더 있음 (실제 ${show(got[k], 150)})`);
      else diff(want[k], got[k], p, out);
    }
  } else if (typeof want === 'string' && typeof got === 'string' && Math.max(want.length, got.length) > 60) {
    let i = 0; while (i < want.length && want[i] === got[i]) i++;
    const near = (s) => show(s.slice(Math.max(0, i - 15), i + 60));
    out.push(`${at ? at + ' ' : ''}${i + 1}번째 글자부터: 예상 …${near(want)}, 실제 …${near(got)}`);
  } else if (at) out.push(`${at}: 예상 ${show(want, 150)}, 실제 ${show(got, 150)}`);
  return out;
}

/* ---- 조건 감싸기 ---- */
const parse = (code) => acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true });

function walk(node, fn) {
  if (!node || typeof node.type !== 'string') return;
  fn(node);
  for (const k of Object.keys(node)) { const v = node[k]; if (Array.isArray(v)) v.forEach((x) => walk(x, fn)); else if (v && typeof v === 'object') walk(v, fn); }
}

/** 고칠 곳을 모았다가 한 번에 바꾼다 */
class Edits {
  constructor(code) { this.code = code; this.at = []; }
  wrap(node, open, close = ')') { const size = node.end - node.start; this.at.push({ pos: node.start, kind: 1, size: -size, text: open }, { pos: node.end, kind: 0, size, text: close }); }
  replace(node, text) { this.at.push({ pos: node.start, end: node.end, kind: 2, size: 0, text }); }
  done() {
    // 같은 자리면 닫는 것 먼저(안쪽부터), 여는 것은 바깥쪽부터
    const list = this.at.map((e, i) => ({ ...e, i })).sort((a, b) => a.pos - b.pos || a.kind - b.kind || a.size - b.size || a.i - b.i);
    let out = '', pos = 0;
    for (const e of list) { out += this.code.slice(pos, e.pos) + e.text; pos = e.end || e.pos; }
    return out + this.code.slice(pos);
  }
}

/** 조건 하나를 감싼다. call(n): n 번째 값을 적는 함수의 앞부분. 반환: 값마다 { src, up(바깥 값), part(몇 번째 조건), whole } */
function plan(cond, code, edits, call) {
  const caps = [], src = (n) => oneLine(code.slice(n.start, n.end));
  const add = (node, up, part, whole) => { caps.push({ src: src(node), up, part, whole }); edits.wrap(node, call(caps.length - 1)); return caps.length - 1; };
  const parts = [];
  (function split(n) { if (n.type === 'LogicalExpression' && n.operator === '&&') { split(n.left); split(n.right); } else parts.push(n); })(cond);

  /** ?. 로 이어진 것은 가운데를 감싸면 뜻이 달라진다: 맨 앞의 것과 괄호 안만 */
  const chain = (n, up, part) => {
    if (n.type === 'MemberExpression') { chain(n.object, up, part); if (n.computed) visit(n.property, up, part); }
    else if (n.type === 'CallExpression') { if (n.callee.type !== 'Identifier') chain(n.callee, up, part); n.arguments.forEach((a) => visit(a, up, part)); }
    else visit(n, up, part);
  };
  const inside = (n, up, part) => {
    switch (n.type) {
      case 'MemberExpression': if (n.object.type !== 'Super') visit(n.object, up, part); if (n.computed) visit(n.property, up, part); break;
      case 'CallExpression': case 'NewExpression':
        if (n.callee.type === 'MemberExpression') inside(n.callee, up, part);
        n.arguments.forEach((a) => visit(a, up, part)); break;
      case 'ChainExpression': chain(n.expression, up, part); break;
      case 'AwaitExpression': inside(n.argument, up, part); break; // 약속 자체는 적어도 볼 것이 없다
      case 'UnaryExpression': if (n.operator !== 'delete' && !(n.operator === 'typeof' && n.argument.type === 'Identifier')) visit(n.argument, up, part); break;
      case 'BinaryExpression': case 'LogicalExpression': if (n.left.type !== 'PrivateIdentifier') visit(n.left, up, part); visit(n.right, up, part); break;
      case 'ConditionalExpression': visit(n.test, up, part); visit(n.consequent, up, part); visit(n.alternate, up, part); break;
      case 'AssignmentExpression': visit(n.right, up, part); break;
      case 'ArrayExpression': n.elements.forEach((x) => x && visit(x, up, part)); break;
      case 'ObjectExpression': n.properties.forEach((p) => { if (p.type === 'SpreadElement') visit(p.argument, up, part); else if (p.kind === 'init' && !p.shorthand && !p.method) visit(p.value, up, part); }); break;
      case 'TemplateLiteral': case 'SequenceExpression': n.expressions.forEach((x) => visit(x, up, part)); break;
      case 'SpreadElement': visit(n.argument, up, part); break;
      default:
    }
  };
  const PLAIN = new Set(['ArrayExpression', 'ObjectExpression', 'SpreadElement', 'LogicalExpression', 'SequenceExpression']); // 그 안의 값만 적는다
  const visit = (n, up, part) => {
    const wrap = n.type === 'Identifier' ? !/^(undefined|NaN|Infinity)$/.test(n.name)
      : n.type === 'BinaryExpression' ? !COMPARE.has(n.operator)
      : n.type === 'UnaryExpression' ? n.operator === 'typeof'
      : ['MemberExpression', 'CallExpression', 'NewExpression', 'ChainExpression', 'AwaitExpression', 'ConditionalExpression', 'AssignmentExpression', 'UpdateExpression', 'TaggedTemplateExpression', 'TemplateLiteral'].includes(n.type) && !(n.type === 'TemplateLiteral' && !n.expressions.length);
    if (!wrap) { if (PLAIN.has(n.type) || n.type === 'BinaryExpression' || n.type === 'UnaryExpression') inside(n, up, part); return; }
    inside(n, add(n, up, part), part);
  };
  parts.forEach((n, i) => inside(n, add(n, null, i, true), i));
  return caps;
}

/** 적어 둔 값에서 틀린 조건과 그 값. vals: Map(번호 → 값), text: 값 → 글자(적지 않을 값이면 null) */
function explain(caps, vals, text) {
  let root = -1;
  caps.forEach((c, i) => { if (c.whole && vals.has(i) && !vals.get(i)) root = i; });
  if (root < 0) return null;
  const lines = new Map(), open = new Set([root]);
  // 바깥 값으로 충분하면 안쪽은 적지 않는다. 참·거짓이나 빈 값이면 왜 그런지 안쪽도 적는다
  caps.forEach((c, i) => {
    if (!vals.has(i) || !open.has(c.up)) return;
    const v = vals.get(i), s = text(v, c);
    if (s === null) return;
    if (v === null || v === undefined || v === '' || typeof v === 'boolean' || s === '[]') open.add(i);
    lines.set(c.src, s);
  });
  const own = vals.get(root), values = [...lines].map(([k, v]) => `${k} = ${v}`);
  if (!values.length || typeof own !== 'boolean') values.unshift(text(own, caps[root]) ?? show(own));
  return { want: cut(caps[root].src, 500), got: cut(values.join(', '), 1500) };
}

const BUILTIN = new Set([...Module.builtinModules, 'JSON', 'Object', 'Array', 'Math', 'Buffer', 'Number', 'String', 'Date', 'Promise']);
const nodeText = (v, c) => (typeof v === 'function' || (BUILTIN.has(c.src) && typeof v === 'object') ? null : show(v, 400));

/* ---- 테스트를 돌리는 동안 ---- */
const sites = [];
let last = null;          // 마지막 check 의 조건이 틀렸으면 그 자리
let page = null;          // 화면에서 계산한 조건 가운데 마지막으로 틀린 것
const waits = new Map();  // 기다리다 끝내 참이 되지 않은 조건

const siteText = (s) => explain(s.caps, s.vals, nodeText);
function describe(site) {
  const r = (site && siteText(site)) || { want: '참', got: '거짓' };
  const more = [...waits.values()].map((w) => (typeof w === 'function' ? w() : w)).filter(Boolean).map((w) => `기다린 것: ${w.want}  →  ${w.got}`);
  if (page) more.push(`화면: ${page.want}  →  ${page.got}`);
  return { ...r, more: [...new Set(more)] };
}
const lines = ({ want, got, more = [] }) => [`예상: ${want}`, `실제: ${got}`, ...more];

/** 실패를 알리는 오류. 스택에서 이 파일과 Node 안쪽은 뺀다 */
function failure(head, d, from) {
  const e = new assert.AssertionError({ message: [head, ...lines(d)].join('\n'), stackStartFn: from });
  return tidy(e);
}
function tidy(e) {
  const frames = e.stack.split('\n').filter((l) => /^\s+at /.test(l) && !l.includes(__filename) && !/\(?node:/.test(l));
  e.stack = `AssertionError: ${e.message}\n${frames.join('\n')}`;
  return e;
}

const rt = {
  /** 조건을 계산하기 직전 */
  s(id) { sites[id].vals = new Map(); if (!sites[id].wait) page = null; },
  c(id, n, v) { sites[id].vals.set(n, v); return v; },
  /** check(이름, 조건) 의 조건 */
  v(id, _, v) { last = v ? null : sites[id]; return v; },
  /** until(() => 조건) 의 조건 */
  w(id, _, v) { if (v) waits.delete(id); else waits.set(id, () => siteText(sites[id])); return v; },
  ok(id, _, v, msg) {
    if (v) { waits.clear(); return; }
    if (msg instanceof Error) throw msg;
    const d = describe(sites[id]); waits.clear();
    throw failure(msg === undefined ? '조건이 맞지 않음' : String(msg), d, rt.ok);
  },
  /** assert.equal 등: 하던 대로 부르고, 틀리면 말을 바꾼다 */
  a(name, src) {
    const call = (...a) => {
      const bad = (e) => (e instanceof assert.AssertionError && !a.includes(e) && !/\n실제: /.test(e.message) ? reword(e, name, src, a, call) : e);
      let r;
      try { r = assert[name](...a); } catch (e) { throw bad(e); }
      return r && typeof r.then === 'function' ? r.catch((e) => { throw bad(e); }) : r;
    };
    return call;
  },
};

function reword(e, name, src, a, from) {
  const throwing = /^(throws|rejects)$/.test(name), told = a.slice(name === 'ok' ? 1 : 2).find((x) => typeof x === 'string');
  let d;
  if (/^doesNot(Throw|Reject)$/.test(name)) d = { want: '오류 없이 끝남', got: show(e.actual) };
  else if (throwing) d = { want: `오류가 남${a[1] === undefined || typeof a[1] === 'string' ? '' : ' ' + show(a[1])}`, got: /^Missing expected/.test(e.message) ? '오류 없이 끝남' : show(e.actual instanceof Error ? e.actual : e.message) };
  else if (/^not/.test(name)) d = { want: `${show(a[1])} 이(가) 아님`, got: show(a[0]) };
  else if (/match/i.test(name)) d = { want: `${show(a[1])} 에 ${name === 'match' ? '맞음' : '맞지 않음'}`, got: show(a[0], 1200) };
  else if (/equal$/i.test(name)) { d = { want: show(a[1]), got: show(a[0]) }; const x = diff(a[1], a[0]); if (x.length) d.more = ['다른 곳: ' + x.join(' / ')]; }
  else return e;
  return failure(`${told ? told + ' — ' : ''}${cut(src, 200)}`, d, from);
}

/** check 가 실패했을 때 적을 줄들. info: 테스트가 함께 넘긴 값 */
function failed(label, info) {
  const d = last ? describe(last) : null, note = info === undefined ? '' : typeof info === 'string' ? cut(oneLine(info), 1200) : show(info, 1200);
  last = null; waits.clear();
  const out = !d ? lines({ want: '참', got: note || '거짓' }) : lines(d);
  if (d && note && !d.got.includes(note)) out.push('참고: ' + note);
  return [`FAIL ${label}`, ...out.map((l) => '     ' + l)].join('\n');
}
const passed = () => { last = null; waits.clear(); };

/** 기대한 값과 실제 값을 이미 아는 때 */
const differs = (label, want, got) => [`FAIL ${label}`, ...lines({ want: show(want), got: show(got), more: diff(want, got).slice(0, 1).map((x) => '다른 곳: ' + x) }).map((l) => '     ' + l)].join('\n');

/* ---- 화면에서 계산하는 조건 ---- */
const pages = new Map();
const yesNo = (n) => (n.type === 'BinaryExpression' && COMPARE.has(n.operator)) || (n.type === 'UnaryExpression' && n.operator === '!')
  || (n.type === 'LogicalExpression' && (yesNo(n.left) || yesNo(n.right)))
  || (n.type === 'ChainExpression' ? yesNo(n.expression) : n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && YESNO.test(n.callee.property.name));

/** 마지막 식이 참·거짓을 내는 코드면 값을 적어 두게 바꾼다. 아니면 null. any: 어떤 식이든 */
function pageCode(code, any) {
  const key = (any ? '1' : '0') + code;
  if (pages.has(key)) return pages.get(key);
  let r = null;
  try {
    const end = parse(code).body.at(-1);
    let e = end && end.type === 'ExpressionStatement' && end.expression;
    if (any) while (e && e.type === 'UnaryExpression' && e.operator === '!' && e.argument.type === 'UnaryExpression' && e.argument.operator === '!') e = e.argument.argument;
    if (e && (any || yesNo(e))) {
      const edits = new Edits(code);
      edits.wrap(end.expression, '(window.__caps = [], window.__cap = (i, v) => (window.__caps.push([i, v]), v), ');
      const caps = plan(e, code, edits, (n) => `__cap(${n}, `);
      r = { code: edits.done(), caps };
    }
  } catch (_) { /* 읽지 못하는 문법이면 그대로 */ }
  if (pages.size > 500) pages.clear();
  pages.set(key, r);
  return r;
}
/** 화면에 적어 둔 값을 [번호, 거짓인가, 참·거짓인가, 글자] 로 가져온다 */
const PAGE_READ = `(() => { const el = (v) => { const t = (v.textContent || '').replace(/\\s+/g, ' ').trim(); return '<' + v.tagName.toLowerCase() + (v.id ? '#' + v.id : '') + (typeof v.className === 'string' && v.className ? '.' + v.className.trim().replace(/\\s+/g, '.') : '') + '>' + (t ? ' "' + t.slice(0, 150) + '"' : ''); };
  const text = (v) => { try { if (v === undefined) return 'undefined'; if (typeof v === 'function' || v === window || v === document) return null; if (v instanceof Element) return el(v);
    if (v instanceof NodeList || v instanceof HTMLCollection) return v.length + '개 [' + [...v].slice(0, 5).map(el).join(', ') + ']'; if (v instanceof Map || v instanceof Set) return v.constructor.name + '(' + v.size + ')';
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype) return '(' + (v.constructor?.name || '객체') + ')';
    const s = JSON.stringify(v) ?? String(v); return s.length > 400 ? s.slice(0, 400) + '… (모두 ' + s.length + '자)' : s; } catch (_) { return '(글자로 바꿀 수 없음)'; } };
  return (window.__caps || []).map(([i, v]) => [i, !v, v == null || v === '' || typeof v === 'boolean', text(v)]); })()`;
function pageText(caps, rows) {
  const PAGE = new Set(['document', 'window', 'JSON', 'Object', 'Array', 'Math']), by = new Map(rows.map((r) => [r[0], r]));
  // 화면의 값은 글자로만 왔다: 거짓인지와 더 볼지만 되살린다
  const vals = new Map(rows.map(([i, no, empty, t]) => [i, no ? (t === 'false' ? false : empty ? null : 0) : empty ? true : { t }]));
  return explain(caps, vals, (v, c) => { const r = by.get(caps.indexOf(c)); return !r || PAGE.has(c.src) ? null : r[3]; });
}
/** js(글자) 가 거짓을 냈을 때 */
const sawPage = (caps, rows) => { page = pageText(caps, rows); };
/** until(글자) 가 시간 안에 참이 되지 않았을 때. now: 마지막에 다시 보니 참인지 */
const sawWait = (code, sec, now, caps, rows) => {
  const r = caps && !now ? pageText(caps, rows) : null;
  waits.set(code, { want: r ? r.want : cut(oneLine(code), 500), got: now ? `${sec}초 안에 되지 않고 그 뒤에 참이 됨` : `${r ? r.got : '거짓'} (${sec}초 기다림)` });
};

/* ---- 테스트 파일을 읽을 때 ---- */
function transform(code, file) {
  const edits = new Edits(code), where = path.relative(REPO, file).replace(/\\/g, '/');
  const site = (cond, extra) => { const id = sites.push({ where, vals: new Map(), ...extra }) - 1; sites[id].caps = plan(cond, code, edits, (n) => `__rm.c(${id}, ${n}, `); return id; };
  walk(parse(code), (n) => {
    if (n.type !== 'CallExpression' || !n.arguments.length || n.arguments[0].type === 'SpreadElement') return;
    const f = n.callee, own = f.type === 'Identifier' ? f.name : f.type === 'MemberExpression' && !f.computed ? f.property.name : '';
    const isAssert = f.type === 'Identifier' ? own === 'assert' : f.type === 'MemberExpression' && f.object.type === 'Identifier' && f.object.name === 'assert';
    // 감싸는 글자는 조건을 감싸는 것보다 바깥에 와야 하므로 먼저 넣는다
    const outer = (cond, fn, extra) => { const at = edits.at.length, id = site(cond, extra); const inner = edits.at.splice(at); edits.wrap(cond, `__rm.${fn}(${id}, __rm.s(${id}), `); const [open, close] = edits.at.splice(at); edits.at.push(open, ...inner, close); };
    if (isAssert && (own === 'assert' || own === 'ok')) {
      const cond = n.arguments[0], id = site(cond);
      edits.replace(f, '__rm.ok'); edits.at.push({ pos: cond.start, kind: 1, size: -Infinity, text: `${id}, __rm.s(${id}), ` });
    } else if (isAssert && typeof assert[own] === 'function' && own !== 'fail') edits.replace(f, `__rm.a('${own}', ${JSON.stringify(oneLine(code.slice(n.arguments[0].start, n.arguments[0].end)))})`);
    else if (own === 'check' && n.arguments.length >= 2 && n.arguments[1].type !== 'SpreadElement') outer(n.arguments[1], 'v');
    else if (/^(until|wait|waitFor)$/.test(own) && n.arguments[0].type === 'ArrowFunctionExpression' && n.arguments[0].expression) outer(n.arguments[0].body, 'w', { wait: true });
  });
  return edits.done();
}

function install() {
  globalThis.__rm = rt;
  const compile = Module.prototype._compile;
  Module.prototype._compile = function (code, file, ...rest) {
    if (file.startsWith(TESTS + path.sep) && file !== __filename && !file.includes('node_modules') && !file.startsWith(path.join(TESTS, 'out') + path.sep)) {
      try { code = transform(code, file); } catch (e) { console.log(`(예상값·실제값을 적지 못함: ${path.basename(file)} ${e.message})`); }
    }
    return compile.call(this, code, file, ...rest);
  };
}
if (!globalThis.__rm && process.execArgv.concat(process.argv).some((a) => /explain\.js$/.test(a) && path.resolve(a) === __filename)) install();

module.exports = { show, diff, transform, pageCode, pageText, PAGE_READ, sawPage, sawWait, failed, passed, differs, rt };
