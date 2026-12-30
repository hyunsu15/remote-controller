'use strict';
/**
 * 터미널에 나온 "파일:줄" (컴파일 오류, 스택 추적)을 Ctrl+클릭(맥은 ⌘)하면 편집기에서 그 줄을 연다. 서버 터미널만.
 *  - Ctrl 을 누르지 않으면 밑줄도, 반응도 없다. 파일이 있는지는 눌렀을 때만 서버에 묻는다
 *  - 폴더 없이 이름만 나오거나(자바 예외) 지금 폴더에 없으면 하위 폴더에서 이름으로 찾는다
 */
const TermLinks = {
  /** 폴더 없이 이름만 있을 때 파일로 볼 확장자 (db.example.com:5432 같은 주소와 구분) */
  EXT: /\.(?:java|kts?|groovy|scala|cs|jsp|c|h|pc|cc|cpp|cxx|hpp|hh|js|jsx|ts|tsx|mjs|cjs|vue|py|rb|go|rs|php|pl|pm|lua|swift|sh|bash|ksh|sql|pls|pkb|pks|xml|json|ya?ml|toml|ini|conf|cfg|cnf|properties|env|html?|css|scss|less|md|txt|gradle|mk)$/i,
  /** [정규식, 파일·줄·칸 이 몇 번째 묶음인지]. 앞의 것이 먼저이고, 겹치면 뺀다 */
  RULES: [
    [/File "([^"<>]+)", line (\d+)/g, 1, 2],                                                       // python
    [/line (\d+), column (\d+), file ([^\s:]+)/gi, 3, 1, 2],                                       // proc
    [/\b(?:in|at) ([^\s:"'()]+) (?:on )?line (\d+)/g, 1, 2],                                       // php, perl
    [/([^\s:"'`()[\]{}<>|,;=]+): (?:line |줄 |행 )(\d+)/g, 1, 2],                                  // bash
    [/([^\s:"'`()[\]{}<>|,;=]+)\((\d+)(?:,(\d+))?\)/g, 1, 2, 3],                                   // tsc, proc
    [/([^\s:"'`()[\]{}<>|,;=]+):\[?(\d+)(?:[:,.](\d+))?/g, 1, 2, 3],                               // gcc, javac, node, nginx, 자바 예외, maven
  ],

  isFile(p, before) {
    const name = p.split('/').pop();
    if (/:\/*$/.test(before) || p.startsWith('//') || !/[\p{L}_]/u.test(name)) return false; // http://…, 날짜
    if (p.startsWith('/')) return /^\/[^/]/.test(p);
    return /^~?[\p{L}\p{N}_.@$+/-]+$/u.test(p) && (p.includes('/') ? /\.\w{1,10}$/.test(name) || /^\.{1,2}\//.test(p) : this.EXT.test(name) || /^[Mm]akefile$/.test(name));
  },

  /** 한 줄에서 [{ from, to, file, line, col }] (from~to: 글자 자리) */
  find(text) {
    const out = [];
    for (const [re, f, l, c] of this.RULES) {
      for (const m of text.matchAll(re)) {
        const file = m[f], from = m.index, to = from + m[0].length;
        if (!(+m[l] > 0) || out.some((x) => from < x.to && to > x.from) || !this.isFile(file, text.slice(0, m.index))) continue;
        // 자바 예외의 앞쪽(at com.foo.Order.run)에서 폴더를 짐작한다
        const pkg = !file.includes('/') && /([\w$]+(?:\.[\w$]+)+)\($/.exec(text.slice(0, from));
        out.push({ from, to, file, line: +m[l], col: +(c && m[c]) || 0, ...(pkg ? { pkg: pkg[1].split('.').slice(0, -2).join('/') } : {}) });
      }
    }
    return out.sort((a, b) => a.from - b.from);
  },

  /** 화면에서 꺾인 줄을 이어 { text, at: 글자마다 [칸, 줄] (1부터) }. 한글은 두 칸이다 */
  row(buf, y) {
    let top = y, bottom = y;
    while (top > 0 && y - top < 10 && buf.getLine(top) && buf.getLine(top).isWrapped) top--;
    while (bottom - y < 10 && buf.getLine(bottom + 1) && buf.getLine(bottom + 1).isWrapped) bottom++;
    let text = '';
    const at = [];
    for (let r = top; r <= bottom; r++) {
      const line = buf.getLine(r);
      if (!line) break;
      for (let x = 0; x < line.length; x++) {
        const c = line.getCell(x), s = c.getChars();
        if (!c.getWidth()) continue; // 넓은 글자의 뒤 칸
        if (!s && x === line.length - 1 && r < bottom) continue; // 넓은 글자가 다음 줄로 넘어가 빈 칸
        for (let k = 0; k < (s || ' ').length; k++) at.push([x + 1, r + 1, c.getWidth()]);
        text += s || ' ';
      }
    }
    return { text, at };
  },

  attach(tab) {
    if (tab.isLocal) return;
    const term = tab.term, held = (e) => (PC.mac ? e.metaKey : e.ctrlKey);
    term.registerLinkProvider({
      provideLinks: (y, done) => {
        if (!Settings.get('termLinks')) return done(undefined);
        const { text, at } = this.row(term.buffer.active, y - 1);
        done(this.find(text).map((x) => {
          const a = at[x.from], b = at[x.to - 1];
          let off = null;
          const link = {
            range: { start: { x: a[0], y: a[1] }, end: { x: b[0] + b[2] - 1, y: b[1] } },
            text: text.slice(x.from, x.to),
            decorations: { pointerCursor: false, underline: false },
            activate: (e) => { if (held(e)) this.open(tab, x); },
            hover: (e) => {
              const show = (on) => { link.decorations.pointerCursor = on; link.decorations.underline = on; };
              const key = (k) => show(held(k));
              setTimeout(() => { if (off) show(held(e)); }, 0); // xterm 은 hover 를 부른 다음에 decorations 를 새로 만든다
              const on = ['keydown', 'keyup', 'mousemove']; // 다른 창에서 Ctrl 을 누른 채 들어오면 keydown 이 없다
              for (const k of on) document.addEventListener(k, key, true);
              tab.box.title = `${PC.mac ? '⌘' : 'Ctrl'}+클릭: 편집기에서 ${x.line}번째 줄 열기`;
              off = () => { for (const k of on) document.removeEventListener(k, key, true); show(false); tab.box.removeAttribute('title'); };
            },
            leave: () => { if (off) off(); off = null; },
            dispose: () => { if (off) off(); off = null; },
          };
          return link;
        }));
      },
    });
  },

  async open(tab, x) {
    const id = tab.profile.id, at = { line: x.line - 1, ch: Math.max(0, x.col - 1) };
    if (x.file.startsWith('/')) return Editors.openAt(id, EditLang.norm(x.file), at);
    const files = await Editors.connect(id);
    if (!files) return;
    const name = x.file.split('/').pop(), cwd = tab.cwd || files.remote.cwd;
    if (!x.file.startsWith('~') && cwd) {
      const p = EditLang.norm(cwd + '/' + x.file);
      if (await api.call('editor:stat', files.fsId, p).catch(() => null)) return Editors.openAt(id, p, at);
    }
    // 지금 폴더에 없다: 터미널의 폴더와 파일 화면의 폴더 아래에서 이름으로
    toast(`${name} 을(를) 찾는 중…`, 'info', 1500);
    const tail = EditLang.norm(x.pkg ? `${x.pkg}/${name}` : x.file.replace(/^~/, '')), bases = [...new Set([cwd, files.remote.cwd].filter(Boolean))];
    let hits = [];
    for (const b of bases) {
      try { hits = (await QuickOpen.entriesOf(files.remote, b)).entries.filter((e) => !e.d && e.p.endsWith('/' + name)); } catch (_) { /* 못 읽는 폴더 */ }
      if (hits.length) break;
    }
    const same = hits.filter((e) => e.p.endsWith(tail));
    if (same.length) hits = same;
    if (!hits.length) return toast(`${bases.join(', ')} 아래에 ${name} 이(가) 없습니다.\n파일 화면에서 소스가 있는 폴더를 연 뒤 다시 눌러 보세요.`, 'error', 7000);
    if (hits.length === 1) return Editors.openAt(id, hits[0].p, at);
    return ListPick.open({ title: `${name} — ${hits.length}곳에 있습니다`, placeholder: '폴더 이름으로 거르기', rows: hits.slice(0, 200).map((e) => ({ icon: '📄', name, sub: e.p, run: () => Editors.openAt(id, e.p, at) })) });
  },
};

if (typeof module !== 'undefined') module.exports = { TermLinks };
