'use strict';
/**
 * 내장 편집기가 언어를 아는 만큼: Pro*C 색칠, 자동 완성 낱말, 코드 틀, 함수 목록, 만든 곳(선언) 찾기, 실행·검사 명령, 오류 줄 읽기.
 * 코드의 뜻을 분석하지 않고 글자 모양으로만 본다. 화면(DOM)은 건드리지 않는다.
 */

/* ---------------- Pro*C (.pc): C 안의 EXEC SQL … ; ---------------- */
CodeMirror.defineMode('proc', (config) => {
  const C = CodeMirror.getMode(config, 'text/x-csrc'), Q = CodeMirror.getMode(config, 'text/x-plsql');
  const sqlToken = (stream, st) => {
    if (st.q.tokenize === st.base) { // 주석·문자열 안이 아닐 때만
      if (stream.match(/^:\s*[A-Za-z_]\w*/)) return 'variable-2'; // 호스트 변수
      if (stream.match(/^END-EXEC\b/i)) { st.block = false; return 'keyword'; }
      if (stream.peek() === ';' && !st.block) { stream.next(); st.q = null; return null; }
    }
    const style = Q.token(stream, st.q), w = stream.current().trim().toUpperCase();
    // EXEC SQL EXECUTE BEGIN … END; END-EXEC; 안에는 ; 가 여러 번 나온다
    if (style !== 'comment' && w) {
      if (st.last === 'EXECUTE' && (w === 'BEGIN' || w === 'DECLARE')) st.block = true;
      st.last = w;
    }
    return style;
  };
  return {
    startState: () => ({ c: CodeMirror.startState(C), q: null, base: null, block: false, last: '' }),
    copyState: (s) => ({ ...s, c: CodeMirror.copyState(C, s.c), q: s.q && CodeMirror.copyState(Q, s.q) }),
    token(stream, s) {
      if (s.q) return sqlToken(stream, s);
      if (!s.c.tokenize && !/\w/.test(stream.string.charAt(stream.pos - 1)) && stream.match(/^EXEC\s+(SQL|ORACLE|TOOLS)\b/i)) {
        s.q = CodeMirror.startState(Q); s.base = s.q.tokenize; s.block = false; s.last = '';
        return 'keyword';
      }
      return C.token(stream, s.c);
    },
    blankLine(s) { if (s.q ? Q.blankLine : C.blankLine) (s.q ? Q : C).blankLine(s.q || s.c); },
    innerMode: (s) => (s.q ? { state: s.q, mode: Q } : { state: s.c, mode: C }),
    fold: ['brace'],
  };
});
CodeMirror.defineMIME('text/x-proc', 'proc');

/** 이름을 이루는 글자. 한글 이름과 $ 도 */
const NAME_CH = /[\w$\u00c0-\u024f\u3131-\u318e\uac00-\ud7a3]/;
const NAME_RE = new RegExp(NAME_CH.source + '+', 'g');
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 낱말 전체가 맞는 정규식 (한글 이름도 되도록 \b 를 쓰지 않는다) */
const wholeWord = (w, flags = 'g') => new RegExp(`(?<!${NAME_CH.source})${reEsc(w)}(?!${NAME_CH.source})`, flags);

const EditLang = {
  /* ---------- 언어 묶음 ---------- */
  C: new Set(['C', 'C++', 'Pro*C']),
  JVM: new Set(['Java', 'C#', 'Kotlin', 'Scala', 'Groovy']),
  JS: new Set(['JavaScript', 'TypeScript']),
  /** 코드(값만 적는 설정 파일이 아닌 것): 자동 완성에서 Enter 로도 고르고, 이름 바꾸기에서 문자열·주석은 빼고 시작한다 */
  isCode(label) { return this.C.has(label) || this.JVM.has(label) || this.JS.has(label) || ['Python', '셸', 'SQL', 'CSS', 'SCSS', 'LESS'].includes(label); },
  /** 서로 이름을 나눠 쓰는 파일들 (다른 파일에서 만든 곳 찾기) */
  family(label, name) {
    if (this.C.has(label)) return '*.c, *.h, *.pc, *.cc, *.cpp, *.cxx, *.hpp, *.hh';
    if (this.JVM.has(label)) return '*.java, *.kt, *.kts, *.groovy, *.scala, *.cs, *.xml';
    if (this.JS.has(label)) return '*.js, *.jsx, *.ts, *.tsx, *.mjs, *.cjs, *.vue';
    const m = /\.[^./]+$/.exec(name);
    return m ? '*' + m[0] : '';
  },

  /* ---------- 자동 완성 낱말 ---------- */
  WORDS: {
    C: 'int char long short unsigned signed void float double size_t ssize_t FILE NULL printf fprintf sprintf snprintf scanf sscanf strcpy strncpy strcat strncat strcmp strncmp strlen strstr strchr strrchr strtok memset memcpy memcmp malloc calloc realloc free fopen fclose fgets fputs fread fwrite atoi atol atof exit define include ifdef ifndef endif pragma stdin stdout stderr perror getenv errno strerror',
    'Pro*C': 'EXEC SQL VARCHAR SQLCA sqlca sqlcode sqlerrm sqlerrmc sqlerrd WHENEVER SQLERROR NOTFOUND CONTINUE GOTO DECLARE SECTION BEGIN END CURSOR OPEN FETCH CLOSE COMMIT ROLLBACK WORK RELEASE INDICATOR ORACLE INCLUDE',
    Java: 'String Integer Long Double Boolean Object List ArrayList Map HashMap Set HashSet Collection Collections Arrays Optional Stream Collectors StringBuilder System Exception RuntimeException IOException Override Autowired Service Controller Repository Component RestController RequestMapping GetMapping PostMapping Transactional Logger',
    JavaScript: 'async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield console document window Promise Object Array String Number Boolean JSON Math Date Map Set require module exports length forEach filter reduce addEventListener querySelector querySelectorAll getElementById setTimeout setInterval',
    TypeScript: 'interface type enum implements private protected public readonly abstract declare namespace keyof string number boolean any unknown never',
    nginx: 'server location listen server_name root index proxy_pass proxy_set_header proxy_read_timeout proxy_connect_timeout upstream include return rewrite try_files ssl_certificate ssl_certificate_key access_log error_log client_max_body_size worker_processes worker_connections keepalive_timeout gzip add_header',
    Dockerfile: 'FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL',
    셸: 'then done esac elif local readonly export declare getopts printf basename dirname',
  },
  _words: new Map(),
  /** 이 언어의 키워드들 */
  words(cm, label) {
    if (this._words.has(label)) return this._words.get(label);
    const own = (l) => (this.WORDS[l] || '').split(' ').filter(Boolean), out = new Set(own(label));
    if (label === 'TypeScript') own('JavaScript').forEach((w) => out.add(w));
    if (label === 'Pro*C') for (const w of [...own('C'), ...Object.keys(CodeMirror.resolveMode('text/x-csrc').keywords)]) out.add(w);
    if (label === 'SQL') { const p = CodeMirror.resolveMode('text/x-plsql'); for (const s of [CodeMirror.resolveMode('text/x-sql').keywords, p.keywords, p.builtin]) for (const w of Object.keys(s)) out.add(w); }
    for (const w of cm.getHelper({ line: 0, ch: 0 }, 'hintWords') || []) if (typeof w === 'string') out.add(w);
    const list = [...out].filter((w) => w.length > 1);
    this._words.set(label, list);
    return list;
  },
  /** SQL 은 대소문자를 가리지 않는다: 친 글자의 모양을 따라간다 */
  anyCase(label) { return label === 'SQL'; },

  /* ---------- 코드 틀 (자동 완성 목록에 함께 나온다). | 는 커서가 놓일 자리 ---------- */
  SNIPPETS: {
    Java: { psvm: 'public static void main(String[] args) {\n\t|\n}', sout: 'System.out.println(|);', serr: 'System.err.println(|);', fori: 'for (int i = 0; i < |; i++) {\n\t\n}', iter: 'for (| : ) {\n\t\n}', ifn: 'if (| == null) {\n\t\n}', inn: 'if (| != null) {\n\t\n}', trycatch: 'try {\n\t|\n} catch (Exception e) {\n\t\n}' },
    C: { main: 'int main(int argc, char *argv[])\n{\n\t|\n\treturn 0;\n}', fori: 'for (i = 0; i < |; i++) {\n\t\n}', ifn: 'if (| == NULL) {\n\t\n}', inc: '#include <|.h>', pf: 'printf("|\\n");' },
    'Pro*C': { sqlsel: 'EXEC SQL SELECT |\n\tINTO :\n\tFROM \n\tWHERE ;', sqldec: 'EXEC SQL BEGIN DECLARE SECTION;\n\t|\nEXEC SQL END DECLARE SECTION;', sqlcur: 'EXEC SQL DECLARE | CURSOR FOR\n\tSELECT ;', sqlerr: 'if (sqlca.sqlcode != 0) {\n\t|\n}' },
    Python: { main: "if __name__ == '__main__':\n\t|", def: 'def |():\n\t', fori: 'for i in range(|):\n\t', trycatch: 'try:\n\t|\nexcept Exception as e:\n\t', withopen: "with open('|', encoding='utf-8') as f:\n\t" },
    JavaScript: { log: 'console.log(|);', fori: 'for (let i = 0; i < |; i++) {\n\t\n}', fn: 'function |() {\n\t\n}', trycatch: 'try {\n\t|\n} catch (e) {\n\t\n}' },
    셸: { ife: 'if [ | ]; then\n\t\nfi', ifz: 'if [ -z "$|" ]; then\n\t\nfi', iff: 'if [ -f "|" ]; then\n\t\nfi', fori: 'for i in |; do\n\t\ndone', whiler: 'while read -r line; do\n\t|\ndone', case: 'case "$|" in\n\t*) ;;\nesac' },
    SQL: { sel: 'SELECT |\n  FROM \n WHERE ', ins: 'INSERT INTO | ()\nVALUES ();', upd: 'UPDATE |\n   SET \n WHERE ;' },
  },
  snippets(label) {
    if (label === 'Pro*C' || label === 'C++') return { ...this.SNIPPETS.C, ...(this.SNIPPETS[label] || {}) };
    return this.SNIPPETS[label === 'TypeScript' ? 'JavaScript' : label] || {};
  },

  /* ---------- 함수 목록 (파일 구조) ---------- */
  NOT_FN: /^(if|else|for|while|switch|return|sizeof|do|case|goto|new|throw|catch|try|synchronized|assert|delete|EXEC|using|lock|await|yield|when|with|elif|function)$/,
  /** 한 줄에서 만든 것 [종류, 이름] 또는 null */
  item(line, label) {
    let m;
    if (this.C.has(label)) {
      if ((m = /^\s*#\s*define\s+(\w+)/.exec(line))) return ['매크로', m[1]];
      if ((m = /^\s*(?:typedef\s+)?(struct|union|enum|class|namespace)\s+(\w+)[^;()=]*$/.exec(line))) return [m[1], m[2]];
      if ((m = /^\s*EXEC\s+SQL\s+DECLARE\s+(\w+)\s+(?:SCROLL\s+)?CURSOR/i.exec(line))) return ['커서', m[1]];
      // 함수: 맨 앞 칸에서 시작하고 ; 로 끝나지 않는 줄 (반환형을 윗줄에 적는 모양도)
      if ((m = /^(?:[A-Za-z_][\w\s*&:<>,[\]]*?[\s*&])??([A-Za-z_~][\w:~]*)\s*\(([^;]*)$/.exec(line)) && !this.NOT_FN.test(m[1]) && !this.NOT_FN.test(line.split(/\W/)[0])) return ['함수', m[1]];
      return null;
    }
    if (this.JVM.has(label)) {
      if ((m = /^\s*(?:@\w+\s+)*(?:(?:public|protected|private|static|final|abstract|sealed|data|open|internal|partial|case)\s+)*(class|interface|enum|record|@interface|object|trait|struct)\s+(\w+)/.exec(line))) return [m[1], m[2]];
      if ((m = /^\s*(?:[a-z]+\s+)*(?:fun|def)\s+(?:<[^>]+>\s*)?(?:\w+\.)?(\w+)\s*[(:=]/.exec(line))) return ['메서드', m[1]];
      if ((m = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|override|virtual|async|internal)\s+)*(?:<[^>]+>\s*)?[A-Za-z_][\w.]*(?:<[^=;]*>)?(?:\[\])*\s+(\w+)\s*\([^;=]*$/.exec(line)) && !this.NOT_FN.test(m[1]) && !this.NOT_FN.test(line.trim().split(/\W/)[0])) return ['메서드', m[1]];
      if ((m = /^\s*(?:public|protected|private)\s+(\w+)\s*\([^;=]*$/.exec(line))) return ['생성자', m[1]];
      return null;
    }
    if (this.JS.has(label)) {
      if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)/.exec(line))) return ['함수', m[1]];
      if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(class|interface|enum|type)\s+([\w$]+)/.exec(line))) return [m[1], m[2]];
      if ((m = /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)/.exec(line))) return ['함수', m[1]];
      if ((m = /^\s+(?:(?:static|async|get|set|public|private|protected)\s+)*\*?([\w$#]+)\s*\([^;]*\)\s*(?::[^{]+)?\{\s*(?:.*\})?,?\s*$/.exec(line)) && !this.NOT_FN.test(m[1])) return ['메서드', m[1]];
      if ((m = /^\s+([\w$]+)\s*:\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>)/.exec(line))) return ['메서드', m[1]];
      return null;
    }
    if (label === 'Python') return (m = /^\s*(?:async\s+)?(def|class)\s+([^\s(:]+)/.exec(line)) ? [m[1] === 'def' ? '함수' : 'class', m[2]] : null;
    if (label === '셸') return (m = /^\s*(?:function\s+)?([\w.:가-힣-]+)\s*\(\)/.exec(line) || /^\s*function\s+([\w.:가-힣-]+)/.exec(line)) ? ['함수', m[1]] : null;
    if (label === 'SQL') return (m = /^\s*(?:create|alter)\s+(?:or\s+replace\s+)?(?:\w+\s+)*?(table|view|procedure|function|package\s+body|package|trigger|sequence|index|type)\s+(?:if\s+not\s+exists\s+)?([\w$#."]+)/i.exec(line) || /^\s*(procedure|function|cursor)\s+(\w+)/i.exec(line)) ? [m[1].toLowerCase().replace(/\s+/g, ' '), m[2].replace(/"/g, '')] : null;
    if (label === 'Markdown') return (m = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line)) ? ['제목 ' + m[1].length, m[2], m[1].length - 1] : null;
    if (label === '설정') return (m = /^\s*\[+([^\]]+)\]+\s*$/.exec(line)) ? ['구역', m[1]] : null;
    if (label === 'YAML') return (m = /^( {0,2})([\w가-힣][\w가-힣./-]*)\s*:/.exec(line)) ? ['항목', m[2], m[1].length ? 1 : 0] : null;
    if (label === 'nginx') return (m = /^\s*(server|location|upstream|http|events)\b\s*([^{]*)/.exec(line)) ? [m[1], (m[2] || m[1]).trim() || m[1]] : null;
    if (label === 'Dockerfile') return (m = /^\s*FROM\s+(.+)$/i.exec(line)) ? ['FROM', m[1]] : null;
    if (['CSS', 'SCSS', 'LESS'].includes(label)) return (m = /^\s*([^{}@/;][^{};]*)\{/.exec(line)) ? ['규칙', m[1].trim()] : null;
    return null;
  },
  /** 파일의 함수·클래스 등 [{ kind, name, line, depth }]. skip(line, ch): 주석·문자열 안이면 참 */
  outline(lines, label, skip = () => false) {
    const out = [], tabs = (s) => s.replace(/\t/g, '    ').search(/\S/);
    const steps = [];
    for (let i = 0; i < lines.length && out.length < 5000; i++) {
      const l = lines[i];
      if (l.length > 1000) continue;
      const it = this.item(l, label);
      if (!it || skip(i, l.indexOf(it[1]) + 1)) continue;
      const ind = Math.max(0, tabs(l));
      while (steps.length && steps[steps.length - 1] >= ind) steps.pop();
      out.push({ kind: it[0], name: it[1], line: i, depth: it[2] ?? steps.length });
      steps.push(ind);
    }
    return out;
  },

  /* ---------- 만든 곳 (선언) ---------- */
  /** 이 줄에서 word 를 만드는지 (함수·클래스·변수·매크로) */
  declares(line, word, label) {
    if (line.length > 2000 || !line.includes(word)) return false;
    const w = reEsc(word), T = (re) => re.test(line);
    const it = this.item(line, label);
    if (it && (it[1] === word || it[1].split(/::|\./).pop() === word)) return true;
    if (this.C.has(label) || this.JVM.has(label)) {
      if (T(new RegExp(`^\\s*#\\s*define\\s+${w}\\b`))) return true;
      if (T(new RegExp(`^\\s*(?:typedef\\b.*[\\s*}]|\\}\\s*)${w}\\s*;`))) return true;
      // 형 이름 [, 다른 이름]* 이름 [= ; , [ ) :]
      const m = new RegExp(`^\\s*(?:for\\s*\\(\\s*|try\\s*\\(\\s*)?((?:[A-Za-z_][\\w.]*(?:<[^;=]*>)?(?:\\[\\])*[\\s*&]+)+)(?:[*&\\s]*\\w+(?:\\[[^\\]]*\\])*(?:\\s*=[^,;]*)?\\s*,\\s*)*[*&\\s]*${w}\\s*(?:[=;,)\\[:]|$)`).exec(line);
      if (m && !m[1].trim().split(/[\s*&]+/).some((x) => /^(return|goto|else|new|throw|case|delete|import|package|using|include|instanceof|extends|implements|EXEC|INTO|FROM|SELECT)$/.test(x))) return true;
      // 매개변수: 함수를 만드는 줄의 괄호 안
      return !!it && T(new RegExp(`[(,]\\s*(?:(?:const|final|struct|unsigned|register|@\\w+)\\s+)*[A-Za-z_][\\w.]*(?:<[^()]*>)?(?:\\[\\])*[\\s*&]+${w}\\s*(?:\\[[^\\]]*\\])*\\s*[,)]`));
    }
    if (this.JS.has(label)) return T(new RegExp(`(?:const|let|var)\\s+(?:[^=;]*[\\s,{[])?${w}(?![\\w$])(?!\\s*[.(])`)) && !T(new RegExp(`=.*${w}`)) || T(new RegExp(`(?:const|let|var)\\s+${w}(?![\\w$])`)) || T(new RegExp(`^\\s*import\\s+.*(?<![\\w$])${w}(?![\\w$]).*from`));
    if (label === 'Python') return T(new RegExp(`^\\s*(?:\\w+\\s*,\\s*)*${w}\\s*(?:,\\s*\\w+\\s*)*(?::[^=]+)?=(?!=)`)) || T(new RegExp(`^\\s*for\\s+[^:]*\\b${w}\\b.*\\bin\\b`)) || T(new RegExp(`\\bas\\s+${w}\\b`)) || T(new RegExp(`^\\s*def\\s.*[(,]\\s*\\*{0,2}${w}\\s*[,:)=]`));
    if (label === '셸') return T(new RegExp(`(?:^|[\\s;])(?:export\\s+|local\\s+|declare\\s+(?:-\\w+\\s+)*|readonly\\s+|typeset\\s+)?${w}\\+?=`)) || T(new RegExp(`\\bfor\\s+${w}\\s+in\\b`)) || T(new RegExp(`\\bread\\s+(?:-\\w+\\s+)*(?:\\w+\\s+)*${w}\\b`));
    if (label === 'SQL') return T(new RegExp(`^\\s*${w}\\s+(?:constant\\s+)?(?:number|varchar2?|char|date|integer|int|timestamp|clob|[\\w.]+%(?:row)?type)\\b`, 'i'));
    return T(new RegExp(`^\\s*(?:-\\s*)?["']?${w}["']?\\s*[=:]`));
  },

  /* ---------- 실행·검사 ---------- */
  sq(s) { return /^[\w./+-]+$/.test(s) && !s.startsWith('-') ? s : "'" + s.replace(/'/g, "'\\''") + "'"; },
  /** 권할 명령 [[이름, 명령, 설명]]. 맨 앞은 실행하지 않고 검사만 하는 것 */
  commands(label, name) {
    const f = this.sq(name), base = this.sq(name.replace(/\.[^.]+$/, ''));
    const L = {
      셸: [['문법 검사', `bash -n ${f}`], ['실행', `bash ${f}`]],
      Python: [['문법 검사', `python3 -c "import ast,sys; ast.parse(open(sys.argv[1],'rb').read(), sys.argv[1])" ${f}`], ['실행', `python3 ${f}`]],
      C: [['문법 검사', `gcc -fsyntax-only -Wall ${f}`], ['make', 'make']],
      'C++': [['문법 검사', `g++ -fsyntax-only -Wall ${f}`], ['make', 'make']],
      'Pro*C': [['Pro*C 변환', `proc iname=${f} oname=/tmp/${base}.$$.c; rm -f /tmp/${base}.$$.c`], ['make', 'make']],
      Java: [['컴파일 검사', `d=$(mktemp -d) && javac -encoding UTF-8 -d "$d" ${f}; r=$?; rm -rf "$d"; exit $r`], ['mvn', 'mvn -q compile'], ['gradle', 'gradle classes']],
      JavaScript: [['문법 검사', `node --check ${f}`], ['실행', `node ${f}`]],
      JSON: [['검사', `python3 -m json.tool ${f} > /dev/null && echo OK`]],
      XML: [['검사', `xmllint --noout ${f} && echo OK`]],
      nginx: [['설정 검사', 'nginx -t']],
    }[label] || [];
    if (/^makefile$|\.mk$/i.test(name)) return [['미리 보기', 'make -n'], ['make', 'make']];
    if (/\.php$/i.test(name)) return [['문법 검사', `php -l ${f}`]];
    if (/\.pl$/i.test(name)) return [['문법 검사', `perl -c ${f}`]];
    return L;
  },

  /** 괄호와 따옴표의 짝이 맞는지 */
  balanced(s) {
    const st = [], P = { ')': '(', ']': '[', '}': '{' };
    let q = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') { i++; continue; }
      if (q) { if (c === q) q = ''; } else if (/["'`]/.test(c)) q = c; else if (/[([{]/.test(c)) st.push(c); else if (P[c] && st.pop() !== P[c]) return false;
    }
    return !q && !st.length;
  },

  norm(p) {
    const out = [];
    for (const x of p.split('/')) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); }
    return '/' + out.join('/');
  },
  /**
   * 출력 한 줄에서 파일과 줄 번호. ctx: { dir(지금 폴더), file(고치는 파일의 전체 경로) } — make 가 폴더를 옮기면 dir 을 고친다
   * 반환 { path, line, col, bad(오류인지, 경고·참고면 false) } 또는 null
   */
  place(text, ctx) {
    let m = /Entering directory [`'"]([^'"`]+)['"`]/.exec(text) || /디렉터리 [`'"]([^'"`]+)['"`]\s*들어/.exec(text);
    if (m) { (ctx.stack = ctx.stack || []).push(ctx.dir); ctx.dir = m[1]; return null; }
    if (/Leaving directory /.test(text) && ctx.stack && ctx.stack.length) { ctx.dir = ctx.stack.pop(); return null; }
    const at = (file, line, col) => {
      if (!(+line > 0)) return null;
      const name = ctx.file.split('/').pop();
      let p = !file ? ctx.file : file.startsWith('/') ? this.norm(file) : this.norm(ctx.dir + '/' + file);
      if (file && !file.includes('/') && file === name) p = ctx.file;
      return { path: p, line: +line, col: +col || 0, bad: !/\b(warning|note)\b|경고|참고/i.test(text) };
    };
    if ((m = /File "([^"]+)", line (\d+)/.exec(text))) return /^</.test(m[1]) ? null : at(m[1], m[2]);        // python
    if ((m = /line (\d+), column (\d+), file (\S+?):?\s*$/i.exec(text))) return at(m[3], m[1], m[2]);            // proc
    if ((m = /(?:at|in) (\S+) (?:on )?line (\d+)/.exec(text))) return at(m[1], m[2]);                             // php, perl
    if ((m = /\(([\w$]+\.(?:java|kt|groovy|scala)):(\d+)\)/.exec(text))) return at(m[1], m[2]);                   // 자바 예외
    if ((m = /^\s*(?:\[\w+\]\s*)?(?:at .*\()?((?:[A-Za-z]:)?[^\s:()'"[\]]+):\s*(?:line |줄 |행 )?(\d+)(?:[:,.](\d+))?(?=[:)\s]|$)/.exec(text)) && /[./]|^[Mm]akefile$/.test(m[1])) return at(m[1], m[2], m[3]); // gcc, javac, bash, node, xmllint
    if ((m = /\s(?:in|at) (\/[^\s:]+):(\d+)/.exec(text))) return at(m[1], m[2]);                                  // nginx
    if ((m = /^\S*(?:\/|^)?([^\s:]+): \[?\w*\]?.*?:\[(\d+),(\d+)\]/.exec(text))) return at(m[1], m[2], m[3]);      // maven
    if ((m = /\bline (\d+)(?:,? col(?:umn)? (\d+))?/i.exec(text)) && /error|expect|invalid|delimiter|오류/i.test(text)) return at('', m[1], m[2]);
    return null;
  },

  /* ---------- 정렬 (뜻이 바뀌지 않는 JSON·XML 만) ---------- */
  /** 글자를 그대로 두고 들여쓰기만 다시 한다 (큰 수, 같은 이름의 키, 순서를 지킨다) */
  formatJson(text, tab) {
    JSON.parse(text);
    const toks = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) || [];
    let out = '', depth = 0;
    const nl = () => '\n' + tab.repeat(depth);
    toks.forEach((t, i) => {
      if (t === '{' || t === '[') { out += t; if (!/^[}\]]$/.test(toks[i + 1])) { depth++; out += nl(); } }
      else if (t === '}' || t === ']') { if (!/^[{[]$/.test(toks[i - 1])) { depth--; out += nl(); } out += t; }
      else if (t === ',') out += t + nl();
      else if (t === ':') out += ': ';
      else out += t;
    });
    return out + (/\n$/.test(text) ? '\n' : '');
  },
  formatXml(text, tab) {
    const err = new DOMParser().parseFromString(text.replace(/^\ufeff/, ''), 'application/xml').querySelector('parsererror');
    if (err) throw new Error('XML 이 올바르지 않습니다. ' + ((/line (\d+)/.exec(err.textContent) || [])[1] ? `${/line (\d+)/.exec(err.textContent)[1]}번째 줄을 확인하세요.` : ''));
    const toks = text.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!(?:[^[>]|\[[\s\S]*?\])*>|<(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+/g) || [];
    const tag = (t) => /^<[^!?/]/.test(t) && !/\/>$/.test(t), end = (t) => /^<\//.test(t), isText = (t) => t[0] !== '<' || t.startsWith('<![CDATA[');
    // 글자가 섞인 요소는 안쪽을 통째로 그대로 둔다 (빈칸도 내용이다)
    const close = [], keep = [], st = [];
    toks.forEach((t, i) => { if (tag(t)) st.push(i); else if (end(t)) { close[st.pop()] = i; } else if (isText(t) && (t.trim() || t[0] === '<') && st.length) keep[st[st.length - 1]] = true; else if (/^<!--|^<\?/.test(t)) { /* 그대로 */ } });
    st.length = 0;
    toks.forEach((t, i) => { if (tag(t) && /xml:space\s*=\s*["']preserve/.test(t)) keep[i] = true; });
    const out = [];
    let depth = 0;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (isText(t) && !t.trim()) { if ((t.match(/\n/g) || []).length > 1 && out.length) out.push(''); continue; } // 비워 둔 줄은 하나로 남긴다
      if (tag(t)) {
        const e = close[i];
        if (keep[i] || e === i + 1 || (e === i + 2 && !toks[i + 1].trim() && isText(toks[i + 1]))) { out.push(tab.repeat(depth) + toks.slice(i, e + 1).join('')); i = e; continue; }
        out.push(tab.repeat(depth) + t); depth++;
      } else if (end(t)) { while (out[out.length - 1] === '') out.pop(); depth--; out.push(tab.repeat(depth) + t); }
      else out.push(tab.repeat(depth) + t.trim());
    }
    return out.join('\n') + (/\n$/.test(text) ? '\n' : '');
  },
};
