'use strict';
/**
 * 서버 안에서 압축하기·압축 풀기. 파일을 내려받지 않고 서버에 있는 tar · gzip · zip · unzip 등으로 한다 (SSH 만).
 *  - SFTP 로 만든 숨긴 임시 폴더 안에서 다 만든 다음 제자리로 옮긴다. 실패하거나 취소하면 지운다.
 *    그 폴더가 명령을 실행하는 셸에서 보이지 않으면 (파일 전송만 되는 계정) 손대지 않는다.
 *  - 표준 입력이 닫히면(취소, 연결 끊김, 앱 종료) 서버의 명령도 멈추고 만들던 것을 지운다.
 *  - 있던 파일은 덮어쓰지 않는다. 같은 이름이 있으면 "이름 (1)" 로 만든다.
 */
const { posix } = require('path');
const { kindOf, baseOf, freeName } = require('./archivename');
const { RM_TREE, unquoteC } = require('./remotefs');
const { zipList } = require('./localarchive');

const NEED = { gz: 'gzip', bz2: 'bzip2', xz: 'xz', zst: 'zstd' };
/** 내려받으면 내 PC 에서 풀 수 있을 만한 오류 (화면이 그 버튼을 붙인다) */
const viaPc = (e) => Object.assign(typeof e === 'string' ? new Error(e) : e, { viaPc: true });

/** 파이썬으로 풀기: 한글 이름을 모르는 unzip 만 있는 서버에서. 폴더 밖을 가리키는 이름은 파이썬이 안으로 고친다 */
// 작은따옴표를 쓰지 않는다 (sh 의 작은따옴표 안에 들어간다)
const PY = [
  'import zipfile,os,time',
  'z=zipfile.ZipFile("../s.zip")',
  'for i in z.infolist():',
  ' n=i.filename',
  ' if not i.flag_bits & 2048:',
  '  b=n.encode("cp437")',
  '  try: n=b.decode("utf-8")',
  '  except UnicodeDecodeError: n=b.decode("cp949","replace")',
  ' i.filename=n',
  ' p=z.extract(i,".")',
  ' m=i.external_attr >> 16 & 511',
  ' if os.path.isfile(p):',
  '  if m: os.chmod(p,m | 384)',
  '  os.utime(p,(time.time(),time.mktime(i.date_time+(0,0,-1))))',
].join('\n');

const PROBE = 'for x in tar gzip bzip2 xz zstd unzip zip 7z 7zz 7za 7zr; do command -v $x >/dev/null 2>&1 && echo "T $x"; done; '
  + 'python3 -c "import zipfile" >/dev/null 2>&1 && echo "T python3"; '
  + 'unzip -h 2>&1 | grep -q CHARSET && echo "T unzipO"; '
  + 'tar --version 2>&1 | grep -qi -e gnu -e bsdtar -e busybox && echo "T tarsafe"; echo RMOK';

/** 서버에 있는 프로그램들 (연결마다 한 번만 알아본다) */
async function tools(fs, what = '압축할') {
  if (fs.arcTools) return fs.arcTools;
  let out = '';
  try { out = (await fs._sh(PROBE, [], { timeout: 15000 })).out; } catch (e) { if (fs.closed) throw e; }
  if (!/^RMOK$/m.test(out)) throw Object.assign(new Error(`이 계정으로는 서버에서 명령을 실행할 수 없어 서버 안에서 ${what} 수 없습니다.`), { viaPc: what === '풀' });
  return (fs.arcTools = new Set([...out.matchAll(/^T (\S+)$/mg)].map((m) => m[1])));
}

/** 이름은 서버의 글자로, 안내 글은 영어로 */
const localeFor = (fs) => {
  const kr = /kr|949/.test(fs.encoding);
  const want = kr ? '-e "euc-\\{0,1\\}kr$"' : '-e "utf-\\{0,1\\}8$"', best = kr ? '-e "^ko_KR"' : '-e "^C\\." -e "^en_US" -e "^ko_KR"';
  return `L=$(locale -a 2>/dev/null | grep -i ${want}); B=$(echo "$L" | grep -i ${best} | head -n 1); [ -n "$B" ] || B=$(echo "$L" | head -n 1); `
    + 'unset LC_ALL; LANG=C; LC_MESSAGES=C; LC_CTYPE=${B:-C}; export LANG LC_MESSAGES LC_CTYPE; ';
};
const HEAD = '[ -d "$t" ] || { echo RMNOPE; exit 0; }; exec 3<&0 4>&1; ';
const TAIL = ' p=$!; (read x <&3; kill $p) >/dev/null 2>&1 & w=$!; wait $p; c=$?; kill $w 2>/dev/null; if [ $c -gt 128 ]; then cd /; ' + RM_TREE + '; fi; echo "RMEND $c"';

/** 명령 하나를 끝까지. return { code: 마지막 명령, pre: 앞 명령, err } */
async function exec(fs, body, args, job, what = '압축할') {
  const r = await fs._sh(localeFor(fs) + body + TAIL, args, { hold: job.hold });
  if (job.stopped()) throw new Error('cancelled');
  if (/^RMNOPE$/m.test(r.out)) throw Object.assign(new Error(`이 계정은 명령을 실행하는 곳과 파일이 보이는 곳이 달라 서버 안에서 ${what} 수 없습니다.`), { viaPc: what === '풀' });
  if (/^RMNOREAD$/m.test(r.out)) throw new Error('권한이 없어 압축 파일을 읽을 수 없습니다.');
  if (/^RMBAD$/m.test(r.out)) throw new Error('폴더 밖에 쓰려는 이름이 들어 있어 풀지 않았습니다.');
  const m = /^RMEND (\d+)$/m.exec(r.out), p = /^RMPRE (\d+)$/m.exec(r.out);
  if (!m) throw new Error('서버에서 명령이 끝까지 실행되지 않았습니다.');
  return { code: +m[1], pre: p ? +p[1] : 0, err: r.err };
}

/** 서버가 내놓은 오류를 알아듣게. file: 풀던 압축 파일의 이름 (없으면 압축하던 것) */
function why(fs, err, file) {
  let lines = fs.fromRaw(unquoteC(err)).split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/^(Archive:|tar: Exiting|gzip: stdout: Broken pipe)/.test(x));
  if (/^Traceback/.test(lines[0])) lines.splice(0, lines.length - 1); // 파이썬은 마지막 줄이 까닭이다
  if (file) lines = lines.map((x) => x.replace(/^\[?\.\.\/s\.(zip|7z)\]?[:,]?\s*/, '').replace(/\.\.\/s\.(zip|7z)/g, file)).filter(Boolean); // 우리가 붙인 이름
  const say = (head, raw = true) => new Error(head + (raw && lines.length ? `\n서버의 답: ${lines[0].slice(0, 200)}` : ''));
  if (/No space left|disk full/i.test(err)) return say('서버의 디스크 공간이 부족합니다.', false);
  if (/quota/i.test(err)) return say('서버에서 쓸 수 있는 용량을 넘었습니다.', false);
  if (/password|encrypt/i.test(err)) return say('암호가 걸려 있어 서버에서는 풀 수 없습니다.', false);
  if (/Permission denied|Cannot open: Permission|not permitted/i.test(err)) return say(`권한이 없어 ${file ? '쓰지' : '읽지'} 못한 것이 있습니다.`);
  if (!file) return say('서버에서 압축하지 못했습니다.');
  if (/unexpected (end|eof)|End-of-central-directory|truncated|premature end/i.test(err)) return say('압축 파일이 중간에 끊겨 있습니다. 끝까지 받지 못한 파일일 수 있습니다.', false);
  return say('압축 파일이 깨졌거나 형식이 맞지 않습니다.');
}

/** 임시 폴더를 만들고, 쓰고, 지운다 */
async function withTemp(fs, dir, fn) {
  await fs.canCopy(); // discard 가 셸로 지울 수 있는지 알아 둔다
  const t = posix.join(dir, `.rm-arc-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
  const L = fs.leftovers;
  if (L) L.begin(fs, t); // 끊겨서 못 지우면 다시 연결할 때 지운다
  let gone = false;
  try { await fs.mkdir(t); return await fn(t); } finally {
    if (!fs.closed) await fs.discard(t).then(() => { gone = true; }, () => {});
    if (L) L.end(fs, t, gone);
  }
}

/** 만들어진 크기를 가끔 알린다. 파일이 많으면 세는 일이 방해되지 않게 드물게 */
function watch(fs, dir, job, total = 0) {
  let on = true;
  (async () => {
    for (let wait = 700; on;) {
      await new Promise((r) => setTimeout(r, wait));
      if (!on || fs.closed) return;
      const s = Date.now(), m = /^(\d+)\s/m.exec((await fs._sh('du -sk "$1" 2>/dev/null', [fs.toRaw(dir)], { timeout: 60000 })).out);
      if (on && m) job.tell({ done: total ? Math.min(total, m[1] * 1024) : m[1] * 1024, total });
      wait = Math.max(1000, (Date.now() - s) * 5);
    }
  })().catch(() => {});
  return () => { on = false; };
}

/** 겹치지 않는 이름으로 옮긴다 */
async function moveIn(fs, from, dir, name, isDir) {
  for (let i = 0; ; i++) {
    const have = new Set((await fs.list(dir)).map((x) => x.name)), to = posix.join(dir, have.has(name) ? freeName(name, isDir, (n) => have.has(n)) : name);
    // 윈도우 서버에서는 방금 만든 것을 백신이 잠시 잡고 있을 수 있다
    try { await fs.rename(from, to); return to; } catch (e) { if (fs.closed || i > 4 || e.code === 3) throw e; }
    await new Promise((r) => setTimeout(r, 400));
  }
}

const UNPACK = {
  // 앞에서 풀어 tar 에 넘긴다: 옛 tar 는 -z -j -J 를 모르고, 이름에 : 가 있으면 다른 서버로 안다
  tar: (z, T) => { const cat = z ? `${NEED[z]} -dc` : 'cat';
    return (T.has('tarsafe') ? '' : `if ${cat} <"$a" | tar tf - 2>/dev/null | grep -q -e "^/" -e "^\\.\\./" -e "/\\.\\./"; then echo RMBAD; exit 0; fi; `)
      + `{ ${cat} <"$a"; echo "RMPRE $?" >&4; } | tar xf - >/dev/null 4>&- 3<&- &`; },
  one: (z) => `n=\${a##*/}; ${NEED[z]} -dc <"$a" >"\${n%.*}" 3<&- 4>&- &`,
  // 이름에 [ ] * 가 있으면 unzip 이 다른 파일을 찾으므로 짧은 이름으로 가리킨다
  zip: (z, T, py) => (py ? `python3 -c 'exec(${JSON.stringify(PY)})'` : `unzip -q -o ${T.has('unzipO') ? '-O cp949 ' : ''}../s.zip`) + ' </dev/null >/dev/null 3<&- 4>&- &',
  '7z': (z, T) => `${['7z', '7zz', '7za', '7zr'].find((x) => T.has(x))} x -y -bd ../s.7z </dev/null >&2 3<&- 4>&- &`,
};

/** 서버의 zip 을 풀기 전에 목록만 읽어 본다. 읽을 수 없으면 null (푸는 프로그램이 까닭을 알려 준다) */
async function peek(fs, file) {
  const e = (await fs.list(posix.dirname(file))).find((x) => x.path === file);
  if (!e) throw new Error('파일이 없습니다. 새로고침해 보세요.');
  try { return await zipList(e.size, (at, len) => (len ? fs.readRange(file, at, len) : Buffer.alloc(0))); } catch (err) { if (fs.closed) throw err; return null; }
}

/** o: { file, dest, here } → { paths, lost, garbled } */
async function extract(fs, o, job) {
  const name = posix.basename(o.file), k = kindOf(name);
  if (!k) throw new Error('압축 파일이 아닙니다.');
  const T = await tools(fs, '풀'), miss = (x) => { throw viaPc(`서버에 ${x} 프로그램이 없어 서버에서는 풀 수 없습니다.`); };
  if (k.z && !T.has(NEED[k.z])) miss(NEED[k.z]);
  if (k.type === 'tar' && !T.has('tar')) miss('tar');
  if (k.type === 'zip' && !T.has('unzip') && !T.has('python3')) miss('unzip');
  if (k.type === '7z' && !['7z', '7zz', '7za', '7zr'].some((x) => T.has(x))) miss('7z');
  const list = k.type === 'zip' ? await peek(fs, o.file) : null;
  if (list && list.some((e) => e.locked)) throw viaPc('암호가 걸린 zip 은 서버에서 풀 수 없습니다.');
  const total = list ? list.reduce((a, e) => a + e.size, 0) : 0, odd = list && list.find((e) => /[^\x00-\x7f]/.test(e.name) && !e.name.includes('..'));
  const py = k.type === 'zip' && T.has('python3') && (!T.has('unzip') || (!!odd && !T.has('unzipO')));
  return withTemp(fs, o.dest, async (temp) => {
    const x = posix.join(temp, 'x'), off = watch(fs, x, job, total);
    const near = k.type === 'zip' || k.type === '7z' ? `s=../s.${k.type}; ln -s "$a" $s 2>/dev/null || ln "$a" $s 2>/dev/null || cp "$a" $s; ` : '';
    let r;
    try { r = await exec(fs, `a=$1; t=$2; ${HEAD}[ -r "$a" ] || { echo RMNOREAD; exit 0; }; mkdir "$t/x" && cd "$t/x" || exit 1; ${near}${UNPACK[k.type](k.z, T, py)}`, [fs.toRaw(o.file), fs.toRaw(temp)], job, '풀'); } finally { off(); }
    // unzip 의 1 은 풀기는 했다는 경고. 앞 명령의 141 은 tar 가 끝 표시까지만 읽고 닫은 것
    const warned = k.type === 'zip' && !py && r.code === 1;
    if ((r.code && !warned) || (r.pre && r.pre <= 128)) throw viaPc(why(fs, r.err, name));
    const tops = await fs.list(x);
    if (warned && !tops.length) throw viaPc(why(fs, r.err, name));
    // 한글 이름을 모르는 unzip 은 말없이 이름을 깨뜨린다 → 하나를 찾아보고 알린다
    const garbled = !!odd && !py && !(await fs.statFile(posix.join(x, odd.name)).then((s) => !!s, () => false));
    const paths = [], all = () => moveIn(fs, x, o.dest, baseOf(name), true);
    if (o.here || tops.length === 1) {
      for (const e of tops) {
        const isDir = e.isDir && !e.isLink;
        try { paths.push(await moveIn(fs, e.path, o.dest, e.name, isDir)); } catch (err) {
          if (fs.closed) throw err;
          // 쓰기 금지로 묶인 폴더는 따로 옮길 수 없다. 푼 것을 버리지 않고 남은 것을 새 폴더째 둔다
          paths.push(await all()); break;
        }
      }
    } else paths.push(await all());
    return { paths, lost: 0, garbled };
  });
}

/** o: { items: [경로], dest, name } → { paths, size } */
async function compress(fs, o, job) {
  const k = kindOf(o.name), T = await tools(fs), dir = posix.dirname(o.items[0]);
  if (!k || !(k.type === 'zip' || (k.type === 'tar' && (!k.z || k.z === 'gz')))) throw new Error('만들 수 없는 형식입니다.');
  if (k.type === 'zip' && !T.has('zip') && !T.has('python3')) throw new Error('서버에 zip 프로그램이 없습니다. 형식을 tar.gz 로 고르세요.');
  if (k.type === 'tar' && !(T.has('tar') && (!k.z || T.has('gzip')))) throw new Error('서버에 tar 나 gzip 프로그램이 없습니다.');
  const args = o.items.map((p) => fs.toRaw(p));
  if (args.reduce((a, x) => a + x.length + 8, 0) > 90000) throw new Error('한 번에 고른 것이 너무 많습니다. 폴더에 모아 폴더째 압축해 주세요.');
  return withTemp(fs, o.dest, async (temp) => {
    const out = k.type === 'zip' ? 'o.zip' : 'o', off = watch(fs, temp, job);
    // 경로로 받아 이름만 남긴다. - 로 시작하는 이름은 옵션으로 알지 않게
    const pre = `d=$1; t=$2; ${HEAD}cd "$d" || exit 1; shift 2; n=$#; while [ $n -gt 0 ]; do x=\${1##*/}; shift; case $x in -*) x=./$x;; esac; set -- "$@" "$x"; n=$((n-1)); done; `;
    const body = k.type === 'zip' ? (T.has('zip') ? 'zip -q -r -y "$t/o.zip" "$@"' : 'python3 -m zipfile -c "$t/o.zip" "$@"') + ' </dev/null >/dev/null 3<&- 4>&- &'
      : k.z ? '{ tar cf - "$@" </dev/null; echo "RMPRE $?" >&4; } | gzip >"$t/o" 3<&- 4>&- &' : 'tar cf - "$@" </dev/null >"$t/o" 3<&- 4>&- &';
    let r;
    try { r = await exec(fs, pre + body, [fs.toRaw(dir), fs.toRaw(temp), ...args], job); } finally { off(); }
    const c = k.z ? r.pre : r.code, changed = k.type === 'tar' && c === 1 && /changed as we read it|removed before we read/i.test(r.err); // 쓰이고 있는 로그 등: 읽은 데까지 들어 있다
    if ((k.z && r.code) || (c && !changed)) throw why(fs, r.err);
    const size = ((await fs.list(temp)).find((x) => x.name === out) || {}).size;
    return { paths: [await moveIn(fs, posix.join(temp, out), o.dest, o.name, false)], size, changed, lost: 0 };
  });
}

module.exports = { tools, extract, compress };
