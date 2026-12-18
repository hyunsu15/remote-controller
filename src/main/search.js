'use strict';
/**
 * 파일 내용 검색 (원격: SSH 로 grep 실행 / 로컬: 직접 읽어서 검색)
 * 결과: { results: [{ path, line, text }], truncated, files, method }
 */
const fs = require('fs');
const path = require('path');
const iconv = require('iconv-lite');

const SKIP_DIRS = ['.git', '.svn', '.hg', 'node_modules', '.idea', '.gradle'];

function globToRe(g) {
  const s = g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + s + '$', 'i');
}
function parseInclude(include) { return String(include || '').split(/[,;\s]+/).filter(Boolean); }

/** 사용자가 입력한 검색어 → JS 정규식 (로컬 검색, 결과 강조용) */
function makeRe(pattern, { regex, ignoreCase } = {}) {
  const src = regex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(src, ignoreCase ? 'i' : '');
}

/** grep 명령 만들기. rawDir / rawPat 는 서버 인코딩 바이트를 latin1 로 담은 문자열 */
function grepCommand(rawDir, rawPat, rawIncludes, { ignoreCase, regex, max, compat }) {
  const q = (raw) => "'" + raw.replace(/'/g, "'\\''") + "'";
  const flags = compat ? '-rnHs' : '-rnIHZs';
  const ex = compat ? '' : SKIP_DIRS.map((d) => `--exclude-dir=${d}`).join(' ');
  const inc = rawIncludes.map((g) => `--include=${q(g)}`).join(' ');
  // rawPat 이 배열이면 여러 바이트 표현(UTF-8·EUC-KR)을 함께 찾는다
  const pats = (Array.isArray(rawPat) ? rawPat : [rawPat]).map((p) => `-e ${q(p)}`).join(' ');
  return `grep ${flags}${ignoreCase ? 'i' : ''} ${regex ? '-E' : '-F'} ${ex} ${inc} ${pats} -- ${q(rawDir)} | head -n ${max + 1}`;
}

/** grep 출력 파싱 (-Z 이면 파일명 뒤 NUL, 아니면 path:line:text) */
function parseGrep(latin1, max) {
  const out = [];
  for (const line of latin1.split('\n')) {
    if (!line) continue;
    let file, rest;
    const z = line.indexOf('\0');
    if (z >= 0) { file = line.slice(0, z); rest = line.slice(z + 1); }
    else {
      const m = /^(.*?):(\d+):/.exec(line);
      if (!m) continue;
      file = m[1]; rest = line.slice(m[1].length + 1);
    }
    const m2 = /^(\d+):([\s\S]*)$/.exec(rest);
    if (!m2) continue;
    out.push({ rawPath: file, line: parseInt(m2[1], 10), rawText: m2[2].replace(/\r$/, '') });
    if (out.length > max) break;
  }
  return out;
}

/** 로컬 폴더 검색 */
async function localGrep(dir, opts = {}) {
  const max = opts.maxResults || 1000;
  const maxMs = opts.maxMs || 30000;
  const t0 = Date.now();
  const re = makeRe(opts.pattern, opts);
  const inc = parseInclude(opts.include).map(globToRe);
  const results = [];
  let files = 0, truncated = false;
  const stack = [dir];
  while (stack.length) {
    if (results.length > max || Date.now() - t0 > maxMs || files > 50000) { truncated = true; break; }
    const d = stack.pop();
    let ents;
    try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.includes(e.name) && e.name !== '$RECYCLE.BIN') stack.push(p); continue; }
      if (!e.isFile()) continue;
      if (inc.length && !inc.some((r) => r.test(e.name))) continue;
      let buf;
      try {
        const st = await fs.promises.stat(p);
        if (st.size > 10 * 1024 * 1024) continue;
        buf = await fs.promises.readFile(p);
      } catch (_) { continue; }
      files++;
      if (buf.subarray(0, 8000).includes(0)) continue; // 바이너리
      let text = buf.toString('utf8');
      if (text.includes('�')) text = iconv.decode(buf, 'cp949');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      if (!re.test(text)) continue;
      const lines = text.split(/\r\n|\n|\r/);
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          results.push({ path: p, line: i + 1, text: lines[i].slice(0, 400) });
          if (results.length > max) break;
        }
      }
    }
  }
  if (results.length > max) { truncated = true; results.length = max; }
  return { results, truncated, files, method: 'local' };
}

module.exports = { grepCommand, parseGrep, localGrep, parseInclude, makeRe, globToRe };
