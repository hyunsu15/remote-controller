'use strict';
/**
 * 원격 파일 시스템 어댑터 (SFTP / FTP / FTPS)
 * - 외부(렌더러/전송엔진)에는 항상 유니코드 "표시 경로"만 노출한다.
 * - 내부에서는 서버 인코딩(UTF-8/EUC-KR/CP949)의 바이트를 latin1 문자열로 들고 다닌다.
 * - 목록 조회 시 표시경로 → 원본바이트경로 캐시를 만들어, 인코딩이 섞여 있거나
 *   깨진 파일명도 목록에서 선택한 경우에는 정확히 조작할 수 있게 한다.
 * - 탐색용 채널과 전송용 채널을 분리하여 전송 중에도 탐색 가능, 전송 취소 시 전송 채널만 끊는다.
 */
const fs = require('fs');
const posix = require('path').posix;
const { Writable, Readable } = require('stream');
const ftp = require('basic-ftp');
const enc = require('./encoding');
const { connectSSH, hold, letGo } = require('./ssh');
const { Lanes } = require('./lanes');
const flow = require('./sftpflow');
const search = require('./search');
const { nameTaken } = require('./localfs');

function permString(mode) {
  if (mode == null) return '';
  const t = (mode & 0o170000) === 0o040000 ? 'd' : (mode & 0o170000) === 0o120000 ? 'l' : '-';
  const r = (b, c) => (mode & b ? c : '-');
  return t + r(0o400, 'r') + r(0o200, 'w') + r(0o100, 'x') + r(0o040, 'r') + r(0o020, 'w') + r(0o010, 'x') +
    r(0o004, 'r') + r(0o002, 'w') + r(0o001, 'x');
}

class BaseFS {
  constructor(profile) {
    this.profile = profile;
    this.encAuto = enc.isAuto(profile.encoding); // 자동 감지: UTF-8 로 시작해 깨진 이름이 보이면 CP949 로 전환
    this.encLocked = false;
    this.encoding = this.encAuto ? 'utf8' : enc.norm(profile.encoding);
    this.rawCache = new Map(); // 표시경로 → raw 경로
    this.dirEnc = new Map(); // raw 폴더 → 그 안 이름들의 주 인코딩 (자동 감지: 새 이름을 만들 때 씀)
    this.aborters = new Set();
  }
  /** 전송 취소 시 라이브러리 콜백이 오지 않아도 즉시 끝나도록 감싼다 */
  cancellable(promise) {
    let abort;
    const ap = new Promise((_, reject) => { abort = (why) => reject(why || new Error('cancelled')); });
    this.aborters.add(abort);
    return Promise.race([promise, ap]).finally(() => this.aborters.delete(abort));
  }
  /** why: 취소가 아니라 연결이 끊긴 것 등 */
  abortAll(why) {
    for (const a of [...this.aborters]) a(why);
    this.aborters.clear();
  }
  setEncoding(e) {
    this.encAuto = enc.isAuto(e);
    this.encLocked = false;
    this.encoding = this.encAuto ? 'utf8' : enc.norm(e);
    this.rawCache.clear();
    this.dirEnc.clear();
  }
  /** 화면에 보여줄 인코딩 상태 */
  encInfo() { return { encoding: this.encAuto ? 'auto' : this.encoding, detected: this.encoding }; }
  /**
   * 자동 감지: 목록의 raw 이름들로 이 폴더의 주 인코딩을 기억하고, 처음 판단되면 서버 기본값으로 삼는다.
   * 이름은 fromRaw 가 하나하나 따로 읽으므로 UTF-8·EUC-KR 이 섞여 있어도 모두 제대로 보인다.
   * 서버 기본값이 바뀌었으면 true
   */
  autoDetect(rawNames, rawDir) {
    if (!this.encAuto || !rawNames.length) return false;
    let u = 0, k = 0;
    for (const n of rawNames) { const e = enc.segEnc(n); if (e === 'utf8') u++; else if (e === 'cp949') k++; }
    if (rawDir != null && (u || k)) this.dirEnc.set(rawDir, k > u ? 'cp949' : 'utf8');
    if (this.encLocked || !(u || k)) return false;
    const d = k > u ? 'cp949' : 'utf8';
    this.encLocked = true;
    if (d === this.encoding) return false;
    this.encoding = d;
    if (this.onAutoEncoding) { try { this.onAutoEncoding(d); } catch (_) {} }
    return true;
  }
  /** 이 raw 폴더 안에 새 이름을 만들 때 쓸 인코딩 */
  encFor(rawDir) {
    if (!this.encAuto) return this.encoding;
    if (this.dirEnc.has(rawDir)) return this.dirEnc.get(rawDir);
    // 폴더 안 이름을 모르면, 그 폴더 경로에 있는 마지막 한글 이름의 인코딩을 따른다
    const segs = String(rawDir).split('/');
    for (let i = segs.length - 1; i >= 0; i--) { const e = enc.segEnc(segs[i]); if (e) return e; }
    return this.encoding;
  }
  toRaw(p) {
    p = normRemote(p);
    if (this.rawCache.has(p)) return this.rawCache.get(p);
    // 캐시에 있는 가장 가까운 상위 폴더 raw + 나머지 이름을 그 폴더 인코딩으로
    const rest = [];
    let cur = p;
    while (cur !== '/' && !this.rawCache.has(cur)) { rest.unshift(posix.basename(cur)); cur = posix.dirname(cur); }
    let raw = this.rawCache.has(cur) ? this.rawCache.get(cur) : '/';
    for (const name of rest) {
      const e = this.encFor(raw);
      raw = (raw.endsWith('/') ? raw : raw + '/') + enc.strToRaw(name, e);
    }
    return raw;
  }
  fromRaw(raw) { return this.encAuto ? enc.rawToStrAuto(raw, this.encoding) : enc.rawToStr(raw, this.encoding); }
  /** 목록 항목용: 이 이름의 인코딩 (자동 감지에서 한글 이름일 때만) */
  nameEnc(rawName) { return this.encAuto ? enc.segEnc(rawName) : null; }
  /**
   * 직접 친 경로처럼 캐시에 없는 한글 경로: 상위 폴더를 차례로 읽어 실제 바이트 이름을 찾아 둔다.
   * (인코딩이 섞인 서버에서 폴더마다 인코딩이 달라도 찾아 들어갈 수 있게)
   */
  async ensureRaw(p, lister) {
    p = normRemote(p);
    if (!this.encAuto || this.rawCache.has(p) || !/[^\x00-\x7f]/.test(p)) return;
    const segs = p.split('/').filter(Boolean);
    let cur = '/';
    for (const s of segs) {
      const next = posix.join(cur, s);
      if (!this.rawCache.has(next) && /[^\x00-\x7f]/.test(s)) {
        try { await lister(cur); } catch (_) { return; }
        if (!this.rawCache.has(next)) return; // 없는 이름 → 원래 오류가 나게
      }
      cur = next;
    }
  }

  /**
   * 빠른 찾기용 하위 항목 전체 목록 (BFS). [{p: 표시경로, d: 폴더여부}]
   * 제한: maxEntries 개, maxMs 밀리초
   */
  async bfsIndex(dir, { maxEntries = 30000, maxMs = 20000, onProgress } = {}) {
    const t0 = Date.now();
    const out = [];
    const queue = [normRemote(dir)];
    let truncated = false;
    while (queue.length) {
      if (out.length >= maxEntries || Date.now() - t0 > maxMs) { truncated = true; break; }
      const d = queue.shift();
      let kids;
      try { kids = await this.list(d); } catch (_) { continue; }
      for (const k of kids) {
        if (k.isDir && SKIP_DIRS.has(k.name)) continue;
        out.push({ p: k.path, d: !!k.isDir });
        if (k.isDir && !k.isLink) queue.push(k.path);
      }
      onProgress && onProgress(out.length);
    }
    return { entries: out, truncated, method: 'list' };
  }

  index(dir, opts) { return this.bfsIndex(dir, opts); }

  /** 하나뿐인지만 알면 될 때의 목록. 둘이 넘으면 다 읽지 않아도 된다 */
  few(dir) { return this.list(dir); }

  /**
   * IDE 방식 "폴더 압축 표시": 하위 항목이 폴더 하나뿐인 폴더를 따라 내려가 마지막 폴더를 알려준다.
   * return { [dirPath]: { path: 가장깊은폴더, label: 'a/b/c' } }
   */
  async compact(dirs, { maxDepth = 25, concurrency = 6 } = {}) {
    const result = {};
    const work = dirs.slice(0, 300);
    const worker = async () => {
      while (work.length) {
        const d = work.shift();
        let cur = d;
        const names = [posix.basename(d)];
        for (let i = 0; i < maxDepth; i++) {
          let kids;
          try { kids = await this.few(cur); } catch (_) { break; }
          if (kids.length !== 1 || !kids[0].isDir || kids[0].isLink) break;
          cur = kids[0].path;
          names.push(kids[0].name);
        }
        if (cur !== d) result[d] = { path: cur, label: names.join('/') };
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return result;
  }
  /**
   * 이름 바꾸기·옮기기. 같은 이름이 있을 때 덮어쓸지 거부할지는 서버마다 달라서 먼저 확인한다.
   * over: 사용자가 덮어쓰기를 골랐을 때. 옛 파일은 옆으로 치워 두고, 실패하면 되돌린다
   */
  async safeRename(from, to, over, { find, move, unlink }) {
    from = normRemote(from); to = normRemote(to);
    if (from === to) return;
    const ex = await find(to, from.toLowerCase() === to.toLowerCase());
    if (!ex) { this.keepRawName(from, to); return move(from, to); }
    if (!over || ex.isDir) throw nameTaken(ex.isDir);
    const old = `${to}.rm-old-${Date.now().toString(36)}`;
    await move(to, old);
    try { await move(from, to); } catch (e) { await move(old, to).catch(() => {}); throw e; }
    try { await unlink(old); } catch (e) { throw new Error(`옮겼지만 옛 파일을 지우지 못해 ${old} 로 남아 있습니다: ${e.message}`); }
  }

  /** 이름은 두고 폴더만 바꿀 때: 깨졌거나 인코딩이 다른 이름도 서버에 있던 바이트 그대로 쓰게 한다 */
  keepRawName(from, to) {
    from = normRemote(from); to = normRemote(to);
    if (posix.basename(from) !== posix.basename(to) || this.rawCache.has(to)) return;
    const raw = this.toRaw(from), dir = this.toRaw(posix.dirname(to));
    this.remember(to, (dir.endsWith('/') ? dir : dir + '/') + raw.slice(raw.lastIndexOf('/') + 1));
  }

  /** 서버가 직접 복사할 수 있는지 (SSH 로 명령을 실행할 수 있을 때만). 아니면 내 PC 를 거쳐야 한다 */
  async canCopy() { return false; }

  /** 복사하다 만 임시 항목 지우기. 없으면 그만 */
  async discard(p) {
    const e = (await this.list(posix.dirname(p))).find((x) => x.path === p);
    if (e) await this.remove(p, e.isDir && !e.isLink);
  }

  remember(display, raw) {
    if (this.rawCache.size > 50000) this.rawCache.clear();
    this.rawCache.set(normRemote(display), raw);
  }
}

const SKIP_DIRS = new Set(['.git', '.svn', '.hg', 'node_modules', '.idea', '.gradle']);

function normRemote(p) {
  if (!p) return '/';
  let s = posix.normalize(String(p).replace(/\\/g, '/'));
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

/* ======================= SFTP ======================= */
const waiting = new WeakMap(); // 채널마다 답을 기다리는 요청들
/** ssh2 는 닫힌(닫히는 중인) 채널로 보낸 요청에 답을 주지 않는다. 화면이 끝없이 기다리지 않게 끊기면 바로 오류로 끝낸다 */
function sftpCall(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    if (sftp.gone || sftp.outgoing.state !== 'open') return reject(lost());
    const live = waiting.get(sftp), end = (fn, v) => { live.delete(reject); fn(v); };
    live.add(reject);
    sftp[method](...args, (err, res) => (err ? end(reject, sftp.gone ? lost() : sftpErr(err)) : end(resolve, res)));
  });
}
const lost = () => new Error('서버 연결이 끊겼습니다.');
/** 채널을 쓰기 시작할 때 한 번. conn 이 끊기거나 채널이 닫히면 기다리던 요청을 모두 끝낸다 */
function watchChannel(sftp, conn) {
  const live = new Set(); waiting.set(sftp, live);
  const gone = () => { sftp.gone = true; for (const no of live) no(lost()); live.clear(); };
  sftp.quit = () => { gone(); conn.removeListener('close', gone); }; // 취소하고 버린 채널이 연결에 계속 붙어 있지 않게
  sftp.on('close', sftp.quit); conn.on('close', gone);
}
function sftpErr(err) {
  if (/^No response from server/.test(err.message)) return lost();
  const map = { 2: '파일이나 폴더가 없습니다', 3: '권한이 없습니다', 4: '작업 실패' };
  const msg = map[err.code] ? `${map[err.code]} (${err.message})` : err.message;
  const e = new Error(msg);
  e.code = err.code;
  return e;
}

/*
 * 서버 안에서 복사 ($1 원본, $2 임시 이름, $3 SFTP 로 방금 만든 빈 폴더).
 *  - $3 이 보이지 않으면 셸과 SFTP 가 보는 폴더가 다른 서버(chroot 등)이므로 손대지 않는다.
 *  - 표준 입력이 닫히면(취소, 연결 끊김, 앱 종료) cp 를 멈추고 만들던 것을 지운다.
 * 로그인 셸이 무엇이든 통하도록 한 줄로 쓴다.
 */
const RM_TREE = 'rm -rf "$t" 2>/dev/null; if [ -d "$t" ] && [ ! -h "$t" ]; then chmod -R u+rwx "$t" 2>/dev/null; rm -rf "$t"; fi';
const COPY_SH = 'rmdir "$3" 2>/dev/null || { echo RMNOPE; exit 0; }; t=$2; LC_ALL=C; export LC_ALL; exec 3<&0; '
  + 'cp -pRP "$1" "$2" </dev/null 3<&- & p=$!; (read x <&3; kill $p) >/dev/null 2>&1 & w=$!; '
  + 'wait $p; c=$?; kill $w 2>/dev/null; if [ $c -gt 128 ]; then ' + RM_TREE + '; fi; echo "RMEND $c"';

/**
 * 최근 바뀐 파일. $1 폴더, n 분(또는 d0: 오늘 0시부터, d1: 어제 0시부터 — 서버 시각), skip: 뺄 이름. 표준 입력이 닫히면 멈춘다.
 * 앞에 cd 하므로 링크인 폴더도 되고, 이름은 ./ 부터 나온다. 다른 디스크(-xdev)와 숨은 저장소 폴더는 보지 않는다.
 * -printf 가 없는 find(AIX 등)는 이름만 적는다.
 */
const RECENT_SH = (n, skip) => 'cd "$1" || { echo RMNODIR; exit 0; }; LC_ALL=C; export LC_ALL; exec 3<&0; '
  + (/^d/.test(n) ? `h=$(date +%H); m=$(date +%M); n=$(( \${h#0} * 60 + \${m#0} + 1 + ${+n.slice(1) * 1440} )); ` : `n=${+n}; `)
  + 'if find . -prune -printf x >/dev/null 2>&1; then f="-printf %T@\\t%s\\t%u\\t%p\\n"; else f=-print; fi; set -f; '
  + `find . -xdev \\( -name .git -o -name .svn -o -name .hg -o -name node_modules \\) -prune -o -type f -mmin -$n ${skip} $f </dev/null 3<&- & p=$!; `
  + '(read x <&3; kill $p) >/dev/null 2>&1 & w=$!; wait $p; kill $w 2>/dev/null; echo RMDONE';

/** LC_ALL=C 의 cp 는 한글 이름을 'a '$'\355\225\234''.txt' 처럼 조각내 적는다 → 'a 한.txt' (바이트로) */
function unquoteC(s) {
  return s.replace(/(?:'[^']*')*\$'(?:\\.|[^'\\])*'(?:\$'(?:\\.|[^'\\])*'|'[^']*')*/g, (run) => "'" + run.replace(/\$'((?:\\.|[^'\\])*)'|'([^']*)'/g,
    (_, x, plain) => (x == null ? plain : x.replace(/\\([0-7]{3})/g, (__, o) => String.fromCharCode(parseInt(o, 8))))) + "'");
}

const MANY = 16, SAFE = 8; // 작은 파일을 함께 보내는 수. 여러 개를 함께 여는 것을 거절하는 서버에서는 SAFE 로 줄인다
const SMALL = 1024 * 1024; // 이보다 작으면 파일에 조각조각 쓰지 않고 메모리로 받는다

class SftpFS extends BaseFS {
  /** ctx.shared: 이미 열린 같은 서버의 SSH 연결 (터미널). 있으면 다시 로그인하지 않고 같이 쓴다 */
  constructor(profile, ctx) {
    super(profile);
    this.ctx = ctx;
    this.kind = 'sftp';
    this.canChmod = true;
    this.parallel = MANY; // 작은 파일을 한 번에 몇 개까지 (transfer.js). FTP 는 연결 하나로 하나씩만 보낼 수 있다
    this.sending = 0;
    this.again = Promise.resolve();
  }

  async open() {
    await this._join();
    if (!this.conn) {
      this.conn = await connectSSH(this.profile, this.ctx);
      this.sftp = await this._newChannel();
    }
    this.conn.on('close', this.onGone = () => { this.closed = true; this.onClose && this.onClose(); });
    let home = '/';
    try { const raw = await sftpCall(this.sftp, 'realpath', '.'); home = this.fromRaw(raw); this.remember(home, raw); } catch (_) { this.remember(home, '/'); }
    this.home = home;
    return home;
  }

  /** 열려 있는 터미널의 연결에 붙는다. 서버가 거절하면(연결 하나에 하나만 허용 등) 따로 연결하게 둔다 */
  async _join() {
    const c = this.ctx && this.ctx.shared;
    if (!c) return;
    hold(c);
    this.conn = c;
    try {
      this.sftp = await new Promise((resolve, reject) => {
        const no = () => reject(lost()), timer = setTimeout(no, 10000);
        c.once('close', no);
        this._newChannel().then(resolve, reject).finally(() => { clearTimeout(timer); c.removeListener('close', no); });
      });
      this.shared = true;
    } catch (_) { this.conn = null; letGo(c); }
  }

  /**
   * 많이 보내기 전에: 터미널과 같이 쓰는 연결이면 보내는 연결을 따로 연다 (보내는 동안 터미널 글자가 늦게 나오지 않게).
   * 따로 연결하지 못하면 같이 쓰던 것으로 보낸다
   */
  async heavy() {
    if (!this.shared || this.xconn || this.noOwn || this.closed || this.aborters.size) return;
    if (!this.owning) {
      this.owning = (async () => {
        const good = this.conn.authCandidate, { knownHosts, askHostKey } = this.ctx;
        try {
          const c = await connectSSH(good ? { ...this.profile, candidates: [good] } : this.profile, { knownHosts, askHostKey });
          if (this.closed || this.aborters.size) return c.end();
          this.xconn = c;
          c.on('error', () => {});
          c.on('close', () => { if (this.xconn === c) this.xconn = null; });
          const old = this.xsftp;
          this.xsftp = null;
          if (old) { try { old.end(); } catch (_) {} old.quit(); }
        } catch (_) { this.noOwn = true; }
      })().finally(() => { this.owning = null; });
    }
    await this.owning;
  }

  /** 파일 하나를 보내거나 받는다. 함께 여는 수가 많다고 서버가 거절하면 수를 줄이고 하나씩 다시 한다 */
  async _one(fn) {
    this.sending++;
    try { return await fn(); } catch (e) {
      if (e.code !== 4 || this.closed || (this.parallel <= SAFE && !(this.cut > Date.now() - 5000))) throw e;
      this.parallel = SAFE;
      this.cut = Date.now();
    } finally { this.sending--; }
    const run = this.again.then(async () => {
      for (let i = 0; i < 600 && this.sending >= SAFE && !this.closed; i++) await new Promise((r) => setTimeout(r, 50));
      return fn();
    });
    this.again = run.catch(() => {});
    return this.cancellable(run);
  }

  /** 작은 파일을 통째로 (이전 버전 보관) */
  async readSmall(p, size) {
    if (size > SMALL) return null;
    const s = await this.cancellable(this._xchan());
    return this._one(() => this.cancellable(flow.readWhole(sftpCall, s, this.toRaw(p), size)));
  }

  _newChannel(conn = this.conn) {
    return new Promise((resolve, reject) => conn.sftp((e, s) => {
      if (e) return reject(e);
      watchChannel(s, conn);
      s.on('error', () => {}); // 채널 오류로 프로세스가 죽지 않도록
      resolve(s);
    }));
  }

  async _xchan() {
    if (this.xsftp) return this.xsftp;
    // 여러 전송이 함께 불러도 채널은 하나만 연다. 보내고 받을 때는 cancellable 로 감싸 부른다 (여는 동안의 취소를 놓치지 않게)
    if (!this.xopen) {
      this.xopen = this._newChannel(this.xconn || this.conn).then((s) => {
        this.xsftp = s;
        s.on('close', () => {
          if (this.xsftp !== s) return; // 취소하면서 우리가 닫은 것
          this.xsftp = null;
          this.abortAll(lost()); // 쓰는 도중에 끊긴 파일은 ssh2 가 답을 주지 않는다: 기다리지 않게
        });
        return s;
      }).finally(() => { this.xopen = null; });
    }
    return this.xopen;
  }

  /** 폴더 안 이름들. 여러 묶음을 함께 요청하는 것을 받아 주지 않는 서버에서는 하나씩 */
  async _names(sftp, rawDir, few) {
    if (!this.oneByOne) {
      try { return await flow.readNames(sftpCall, sftp, rawDir, few); } catch (e) { if (sftp.gone || e.code === 2 || e.code === 3) throw e; }
      const items = await sftpCall(sftp, 'readdir', rawDir); // 이것도 안 되면 폴더의 문제
      this.oneByOne = true;
      return items;
    }
    return sftpCall(sftp, 'readdir', rawDir);
  }

  async _list(sftp, dir, few) {
    dir = normRemote(dir);
    await this.ensureRaw(dir, (d) => this._list(sftp, d));
    const rawDir = this.toRaw(dir);
    const items = await this._names(sftp, rawDir, few);
    this.autoDetect(items.map((it) => it.filename).filter((n) => n !== '.' && n !== '..'), rawDir);
    const out = [];
    const links = [];
    for (const it of items) {
      if (it.filename === '.' || it.filename === '..') continue;
      const name = this.fromRaw(it.filename);
      const p = posix.join(dir, name);
      const rawP = (rawDir.endsWith('/') ? rawDir : rawDir + '/') + it.filename;
      this.remember(p, rawP);
      const a = it.attrs;
      const parts = String(it.longname ? this.fromRaw(it.longname) : '').split(/\s+/);
      const e = {
        name, path: p,
        isDir: a.isDirectory(), isLink: a.isSymbolicLink(),
        size: a.size, mtime: a.mtime * 1000,
        perm: permString(a.mode), mode: a.mode & 0o7777,
        owner: parts.length > 3 ? parts[2] : String(a.uid),
        group: parts.length > 3 ? parts[3] : String(a.gid),
        badName: name.includes('�'),
        nameEnc: this.nameEnc(it.filename),
      };
      if (e.isLink) links.push({ e, rawP });
      out.push(e);
    }
    // 심볼릭 링크 대상이 폴더인지 확인
    await Promise.all(links.map(async ({ e, rawP }) => {
      try {
        const st = await sftpCall(sftp, 'stat', rawP);
        e.isDir = st.isDirectory();
        if (!e.isDir) e.size = st.size;
      } catch (_) { /* 깨진 링크 */ }
    }));
    return out;
  }

  list(dir) { return this._list(this.sftp, dir); }
  few(dir) { return this._list(this.sftp, dir, true); }
  async xlist(dir) { return this._list(await this._xchan(), dir); }

  /** SSH 로 find 를 실행해 빠르게 전체 목록 수집. 실패하면 SFTP 목록 조회(BFS)로 대체 */
  async index(dir, opts = {}) {
    dir = normRemote(dir);
    const rawDir = this.toRaw(dir);
    const max = opts.maxEntries || 50000;
    const q = (raw) => "'" + raw.replace(/'/g, "'\\''") + "'";
    const prune = "\\( -name .git -o -name .svn -o -name .hg -o -name node_modules -o -name .idea -o -name .gradle \\) -prune";
    const cmd = `find ${q(rawDir)} -mindepth 1 ${prune} -o -type d -print 2>/dev/null | head -n ${max} | sed 's|$|/|'; ` +
      `find ${q(rawDir)} -mindepth 1 ${prune} -o ! -type d -print 2>/dev/null | head -n ${max}`;
    try {
      const buf = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), opts.maxMs || 25000);
        this.conn.exec(Buffer.from(cmd, 'latin1'), (err, stream) => {
          if (err) { clearTimeout(timer); return reject(err); }
          const chunks = [];
          let size = 0;
          stream.on('data', (d) => { size += d.length; if (size < 64 * 1024 * 1024) chunks.push(d); });
          stream.stderr.on('data', () => {});
          stream.on('close', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
        });
      });
      const prefix = rawDir.endsWith('/') ? rawDir : rawDir + '/';
      const out = [];
      for (const line of buf.toString('latin1').split('\n')) {
        if (!line.startsWith(prefix)) continue; // find 가 아닌 출력(배너 등) 무시
        const isDir = line.endsWith('/') && line.length > prefix.length;
        const raw = isDir ? line.slice(0, -1) : line;
        if (raw.length <= prefix.length - 1) continue;
        const disp = this.fromRaw(raw);
        this.remember(disp, raw);
        out.push({ p: disp, d: isDir });
        if (out.length >= max * 2) break;
      }
      if (out.length) return { entries: out, truncated: out.length >= max, method: 'find' };
    } catch (_) { /* SFTP 전용 계정 등 → BFS */ }
    return this.bfsIndex(dir, opts);
  }

  /**
   * dir 아래에서 최근 바뀐 파일을 새것부터. since: 분 | 'd0'(오늘) | 'd1'(어제부터), logs: 로그 파일도
   * 반환 { files: [{ path, name, dir, size, mtime, owner }], total, cut(시간이 다 되어 멈춤), denied(못 읽은 폴더 수) }
   */
  async recent(dir, { since = 'd0', logs = false, max = 500, ms = 25000 } = {}) {
    dir = normRemote(dir);
    if (!/^(\d{1,6}|d\d{1,2})$/.test(String(since))) throw new Error('기간이 올바르지 않습니다.');
    let cut = false, timer;
    const r = await this._sh(RECENT_SH(String(since), logs ? '' : "! -name '*.log' ! -name '*.log.*'"), [this.toRaw(dir)],
      { timeout: ms + 15000, hold: (stop) => { timer = setTimeout(() => { cut = true; stop(); }, ms); } }).finally(() => clearTimeout(timer));
    if (/^RMNODIR$/m.test(r.out)) throw new Error('폴더를 열 수 없습니다: ' + dir);
    if (!/^RMDONE$/m.test(r.out)) throw new Error('이 서버에서는 명령을 실행할 수 없어 찾을 수 없습니다.');
    const denied = (r.err.match(/Permission denied/g) || []).length, wrong = r.err.split('\n').find((x) => /mmin|bad option|unknown|unrecognized|invalid|not found/i.test(x));
    const base = this.toRaw(dir).replace(/\/$/, ''), all = [], bare = [];
    for (const line of r.out.split('\n')) {
      const m = /^(\d+)(?:\.\d*)?\t(\d+)\t([^\t]*)\t\.\/(.+)$/.exec(line);
      if (m) all.push({ raw: `${base}/${m[4]}`, mtime: m[1] * 1000, size: +m[2], owner: m[3] });
      else if (line.startsWith('./')) bare.push(`${base}/${line.slice(2)}`);
    }
    if (!all.length && !bare.length && wrong) throw new Error('이 서버의 find 명령은 이 기능을 쓸 수 없습니다: ' + this.fromRaw(wrong.trim()));
    const few = bare.slice(0, 2000), lanes = new Lanes(SAFE);
    await Promise.all(few.map((raw) => lanes.run(async () => { try { const a = await sftpCall(this.sftp, 'lstat', raw); all.push({ raw, mtime: a.mtime * 1000, size: a.size, owner: '' }); } catch (e) { if (this.closed) throw e; } })));
    all.sort((a, b) => b.mtime - a.mtime);
    const files = all.slice(0, max).map(({ raw, ...x }) => { const p = this.fromRaw(raw); this.remember(p, raw); return { path: p, name: posix.basename(p), dir: posix.dirname(p), ...x }; });
    return { files, total: Math.max(all.length, bare.length), cut: cut || bare.length > few.length, denied };
  }

  /** 명령을 실행해 출력(latin1 원본 바이트)을 돌려준다. isCancelled 가 참이 되면 멈춘다 */
  _execRaw(cmd, isCancelled = () => false) {
    return new Promise((resolve, reject) => {
      let stream = null, done = false;
      const end = (fn, v) => { if (done) return; done = true; clearInterval(timer); fn(v); };
      const timer = setInterval(() => {
        if (!this.closed && !isCancelled()) return;
        try { if (stream) stream.close(); } catch (_) {}
        end(reject, new Error('cancelled'));
      }, 200);
      try {
        this.conn.exec(Buffer.from(cmd, 'latin1'), (err, s) => {
          if (err) return end(reject, err);
          stream = s;
          if (done) { try { s.close(); } catch (_) {} return; }
          const chunks = [];
          s.on('data', (d) => chunks.push(d));
          s.stderr.on('data', () => {});
          s.on('error', (e) => end(reject, e));
          s.on('close', () => end(resolve, Buffer.concat(chunks).toString('latin1')));
        });
      } catch (e) { end(reject, e); }
    });
  }

  /**
   * sh 스크립트를 실행한다. args(서버 바이트 그대로)는 $1, $2 …. return { out, err } (latin1)
   * hold(stop): 표준 입력을 열어 두고, 닫는 함수를 넘겨준다. 없으면 input(있으면)을 넣고 바로 닫는다.
   */
  _sh(script, args = [], { hold, timeout, input } = {}) {
    const q = (x) => "'" + x.replace(/'/g, "'\\''") + "'";
    const cmd = `sh -c ${q(script)} rm ${args.map(q).join(' ')}`.trimEnd();
    return new Promise((resolve, reject) => {
      const conn = this.conn;
      const lost = () => end(reject, new Error('연결이 끊어졌습니다.'));
      let done = false, timer = null, stream = null;
      const end = (fn, v) => { if (done) return; done = true; clearTimeout(timer); conn.removeListener('close', lost); fn(v); };
      conn.on('close', lost);
      if (timeout) timer = setTimeout(() => { try { if (stream) stream.close(); } catch (_) {} end(reject, new Error('서버가 명령에 답하지 않습니다.')); }, timeout);
      try {
        conn.exec(Buffer.from(cmd, 'latin1'), (err, s) => {
          if (err) return end(reject, err);
          stream = s;
          const out = [], bad = [];
          let badLen = 0;
          s.on('data', (d) => out.push(d));
          s.stderr.on('data', (d) => { if ((badLen += d.length) < 256 * 1024) bad.push(d); });
          s.on('error', () => {});
          s.on('close', () => end(resolve, { out: Buffer.concat(out).toString('latin1'), err: Buffer.concat(bad).toString('latin1') }));
          if (hold) hold(() => { try { s.end(); } catch (_) {} }); else s.end(input);
        });
      } catch (e) { end(reject, e); }
    });
  }

  async canCopy() {
    if (this.shellCopy === undefined) {
      try { this.shellCopy = /^RMSH$/m.test((await this._sh('command -v cp >/dev/null && echo RMSH', [], { timeout: 8000 })).out); }
      catch (e) { if (this.closed) throw e; this.shellCopy = false; }
    }
    return this.shellCopy;
  }

  /**
   * 서버가 직접 from 을 to(없는 이름)로 복사. 할 수 없는 서버면 false.
   * on: { stop(fn) 멈추는 함수를 넘겨줌, total(bytes), bytes(n) }
   */
  async copyOnServer(from, to, isDir, on) {
    const probe = to + '.d', a = this.toRaw(from), b = this.toRaw(to), d = this.toRaw(probe);
    await sftpCall(this.sftp, 'mkdir', d);
    let busy = true;
    const du = async (raw) => { const m = /^(\d+)\s+\S/m.exec((await this._sh('du -sk "$1" 2>/dev/null', [raw])).out); return m ? m[1] * 1024 : 0; };
    const watch = async () => {
      for (let wait = 400; busy;) {
        await new Promise((r) => setTimeout(r, wait));
        if (!busy) return;
        const t = Date.now();
        const n = isDir ? await du(b) : (await sftpCall(this.sftp, 'lstat', b)).size;
        if (busy) on.bytes(n);
        wait = Math.max(700, (Date.now() - t) * 5); // 파일이 많은 폴더는 세는 일이 복사를 방해하지 않게 드물게
      }
    };
    let r;
    try {
      const run = this._sh(COPY_SH, [a, b, d], { hold: on.stop });
      if (isDir) du(a).then((n) => busy && n && on.total(n)).catch(() => {});
      watch().catch(() => {});
      r = await run;
    } finally {
      busy = false;
      if (!this.closed) await sftpCall(this.sftp, 'rmdir', d).catch(() => {}); // 보통은 스크립트가 이미 지웠다
    }
    if (/^RMNOPE$/m.test(r.out)) return false;
    const m = /^RMEND (\d+)$/m.exec(r.out);
    if (!m) throw new Error('서버에서 복사 명령이 끝까지 실행되지 않았습니다.');
    if (m[1] === '0') return true;
    const lines = this.fromRaw(unquoteC(r.err)).split(/\r?\n/).filter((x) => x.trim());
    // 내용은 모두 복사했고 소유자·시각만 못 맞춘 것 (공유 폴더 등) 은 실패가 아니다
    if (lines.length && lines.every((x) => /preserv/i.test(x))) return true;
    const why = /No space left/i.test(r.err) ? '서버의 디스크 공간이 부족합니다' : /quota/i.test(r.err) ? '서버에서 쓸 수 있는 용량을 넘었습니다'
      : /Permission denied/i.test(r.err) ? '권한이 없어 복사하지 못한 것이 있습니다' : '서버에서 복사하지 못했습니다';
    throw new Error(`${why}${lines.length ? ` — ${lines[0]}${lines.length > 1 ? ` 외 ${lines.length - 1}건` : ''}` : ''}`);
  }

  async discard(p) {
    const raw = this.toRaw(p);
    if (this.shellCopy) await this._sh('t=$1; ' + RM_TREE, [raw], { timeout: 60000 }).catch(() => {});
    try { await sftpCall(this.sftp, 'lstat', raw); } catch (e) { if (e.code === 2) return; throw e; }
    await super.discard(p);
  }

  /** 이 서버에서 쓸 수 있는 SHA-256 명령. 빈 파일의 값이 맞게 나오는지로 확인한다 (없으면 null) */
  async _hashTool(isCancelled) {
    if (this.hashTool !== undefined) return this.hashTool;
    for (const t of ['sha256sum', 'shasum -a 256', 'openssl dgst -sha256 -r']) {
      let out = '';
      try { out = await this._execRaw(`${t} /dev/null`, isCancelled); } catch (e) { if (e.message === 'cancelled') throw e; }
      if (/^e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\b/m.test(out)) return (this.hashTool = t);
    }
    return (this.hashTool = null);
  }

  /**
   * 서버에서 체크섬(SHA-256)을 구한다. 파일을 받지 않는다. files: [{path, size}] → Map(표시경로 → 16진수)
   * 읽지 못한 파일은 결과에 없다 (부르는 쪽이 "확인 못 함" 으로 다뤄야 함).
   */
  async hashFiles(files, { isCancelled = () => false, onProgress } = {}) {
    const tool = await this._hashTool(isCancelled);
    if (!tool) throw new Error('이 서버에서는 체크섬을 구할 수 없습니다 (명령을 실행할 수 없는 계정이거나 sha256sum 이 없음). 비교 기준을 "크기 + 수정 시간"으로 바꾸세요.');
    const out = new Map();
    let batch = [], len = 0, bytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      const byRaw = new Map(batch.map((b) => [b.raw, b.path]));
      const text = await this._execRaw(`${tool} ${batch.map((b) => "'" + b.raw.replace(/'/g, "'\\''") + "'").join(' ')}`, isCancelled);
      for (const line of text.split('\n')) {
        const m = /^(\\?)([0-9a-f]{64}) [ *](.+?)\r?$/i.exec(line);
        if (!m) continue;
        const raw = m[1] ? m[3].replace(/\\([\\nr])/g, (_, c) => ({ n: '\n', r: '\r' }[c] || '\\')) : m[3]; // \ 가 든 이름은 앞에 \ 를 붙여 알려 준다
        const p = byRaw.get(raw);
        if (p) out.set(p, m[2].toLowerCase());
      }
      if (onProgress) onProgress(batch.length);
      batch = []; len = 0; bytes = 0;
    };
    for (const f of files) {
      const raw = this.toRaw(f.path);
      if (/[\r\n]/.test(raw)) continue;
      // 명령 한 줄이 너무 길어지지 않게, 큰 파일은 나눠서 진행 상황이 보이게
      if (batch.length && (len + raw.length > 30000 || batch.length >= 200 || bytes + f.size > 256 * 1024 * 1024)) await flush();
      batch.push({ raw, path: f.path }); len += raw.length + 3; bytes += f.size;
    }
    await flush();
    return out;
  }

  /** SSH 로 grep 을 실행해 파일 내용 검색 */
  async grep(dir, opts = {}) {
    if (!opts.pattern) throw new Error('검색어를 입력하세요.');
    const max = Math.min(opts.maxResults || 1000, 5000);
    const rawDir = this.toRaw(normRemote(dir));
    // 자동 감지 + 한글 검색어: 서버에 두 인코딩이 섞여 있을 수 있으니 UTF-8·EUC-KR 바이트로 모두 찾는다
    const both = (str) => (this.encAuto && /[^\x00-\x7f]/.test(str)
      ? [...new Set([enc.strToRaw(str, this.encoding), enc.strToRaw(str, 'utf8'), enc.strToRaw(str, 'cp949')])]
      : [enc.strToRaw(str, this.encoding)]);
    const rawPat = both(opts.pattern);
    const rawInc = search.parseInclude(opts.include).flatMap((g) => both(g));
    const run = (compat) => new Promise((resolve, reject) => {
      const cmd = search.grepCommand(rawDir, rawPat, rawInc, { ...opts, max, compat });
      const timer = setTimeout(() => { try { stream && stream.close(); } catch (_) {} reject(new Error(`시간 초과 (${Math.round((opts.maxMs || 60000) / 1000)}초). 폴더를 좁히거나 파일 패턴을 지정하세요.`)); }, opts.maxMs || 60000);
      let stream = null;
      this.conn.exec(Buffer.from(cmd, 'latin1'), (err, s) => {
        if (err) { clearTimeout(timer); return reject(err); }
        stream = s;
        const chunks = []; let size = 0; let errText = '';
        s.on('data', (d) => { size += d.length; if (size < 32 * 1024 * 1024) chunks.push(d); });
        s.stderr.on('data', (d) => { if (errText.length < 4000) errText += d.toString('latin1'); });
        s.on('close', () => { clearTimeout(timer); resolve({ out: Buffer.concat(chunks).toString('latin1'), err: this.fromRaw(errText) }); });
      });
    });
    let r = await run(false);
    if (!r.out && /invalid|unrecognized|illegal|unknown|usage/i.test(r.err)) r = await run(true); // 오래된/busybox grep
    if (!r.out && /not found|없습니다/i.test(r.err)) throw new Error('서버에서 grep 을 실행할 수 없습니다: ' + r.err.trim());
    const rows = search.parseGrep(r.out, max);
    const results = rows.slice(0, max).map((x) => {
      const p = this.fromRaw(x.rawPath);
      this.remember(p, x.rawPath);
      return { path: p, line: x.line, text: this.fromRaw(x.rawText).slice(0, 400) };
    });
    return { results, truncated: rows.length > max, files: new Set(results.map((x) => x.path)).size, method: 'grep' };
  }

  mkdir(p) { return sftpCall(this.sftp, 'mkdir', this.toRaw(p)).then(() => this.remember(p, this.toRaw(p))); }
  /** 빈 파일 만들기 (이미 있으면 오류) */
  async createFile(p) {
    const raw = this.toRaw(p);
    let exists = false;
    try { await sftpCall(this.sftp, 'lstat', raw); exists = true; } catch (_) {}
    if (exists) throw new Error('같은 이름의 파일이나 폴더가 이미 있습니다.');
    const h = await sftpCall(this.sftp, 'open', raw, 'wx');
    try { await sftpCall(this.sftp, 'close', h); } catch (_) {}
    this.remember(p, raw);
  }
  /** 새로 만들었으면 true, 이미 있던 폴더면 false */
  async xmkdir(p) {
    const s = await this._xchan();
    const raw = this.toRaw(p);
    try { await sftpCall(s, 'mkdir', raw); } catch (e) {
      // 이미 존재하면 무시
      try { const st = await sftpCall(s, 'stat', raw); if (st.isDirectory()) return false; } catch (_) {}
      throw e;
    }
    this.remember(p, raw);
    return true;
  }

  rename(from, to, over) {
    return this.safeRename(from, to, over, {
      find: async (p, sameFold) => {
        // 대소문자를 가리지 않는 서버에서는 자기 자신이 나오므로 목록의 이름으로 확인
        if (!sameFold) {
          try { return { isDir: (await sftpCall(this.sftp, 'lstat', this.toRaw(p))).isDirectory() }; }
          catch (e) { if (e.code === 2) return null; }
        }
        return (await this._list(this.sftp, posix.dirname(p))).find((x) => x.path === p);
      },
      move: (a, b) => sftpCall(this.sftp, 'rename', this.toRaw(a), this.toRaw(b)),
      unlink: (p) => sftpCall(this.sftp, 'unlink', this.toRaw(p)),
    });
  }

  /**
   * 있는 파일 dst 를 통째로 바꿀 때 먼저 올려 둘 빈 파일 tmp 를 만든다. 이름을 바꿔 끼워도 소유자와 권한이 그대로일 때만 true.
   * 링크이거나, 남의 파일이거나, 폴더에 새 파일을 만들 수 없으면 false (그때는 그 파일에 바로 써야 한다)
   */
  async swapFile(dst, tmp) {
    const s = this.sftp, raw = this.toRaw(tmp);
    let made = false;
    try {
      const was = await sftpCall(s, 'lstat', this.toRaw(dst));
      if (!was.isFile()) return false;
      await sftpCall(s, 'close', await sftpCall(s, 'open', raw, 'wx'));
      made = true;
      let now = await sftpCall(s, 'lstat', raw);
      if (now.uid === was.uid && now.gid !== was.gid) {
        await sftpCall(s, 'chown', raw, was.uid, was.gid);
        now = await sftpCall(s, 'lstat', raw);
      }
      if (now.uid === was.uid && now.gid === was.gid) {
        await sftpCall(s, 'chmod', raw, was.mode & 0o7777);
        this.remember(tmp, raw);
        return true;
      }
    } catch (e) { if (this.closed) throw e; }
    if (made) await sftpCall(s, 'unlink', raw);
    return false;
  }
  /** 다 올린 tmp 를 dst 자리에. 서버가 할 수 있으면 한 번에 바꿔 끼운다 (잠깐이라도 파일이 없는 때가 없게) */
  async swapIn(tmp, dst) {
    try { return await sftpCall(this.sftp, 'ext_openssh_rename', this.toRaw(tmp), this.toRaw(dst)); } catch (e) { if (this.closed) throw e; }
    await this.rename(tmp, dst, true);
  }

  async chmod(p, mode) {
    await sftpCall(this.sftp, 'chmod', this.toRaw(p), mode);
  }

  async remove(p, isDir, onItem) {
    // 여러 개를 함께 지우되, 폴더는 안의 것이 모두 지워진 다음에. 하나가 안 지워지면 새로 지우지 않고 멈춘다
    const lanes = new Lanes(Math.min(SAFE, this.parallel));
    const drop = (how, x) => lanes.run(async () => { await sftpCall(this.sftp, how, this.toRaw(x)); onItem && onItem(x); });
    const dir = async (d) => {
      const kids = await lanes.run(() => this._list(this.sftp, d));
      await lanes.all(kids.map((k) => (k.isDir && !k.isLink ? dir(k.path) : drop('unlink', k.path))));
      await drop('rmdir', d);
    };
    await (isDir ? dir(p) : drop('unlink', p));
  }

  /** 미리보기용: 앞부분 max 바이트만 읽기 */
  async statFile(p) {
    try { const a = await sftpCall(await this._xchan(), 'stat', this.toRaw(p)); return { size: a.size, mtime: a.mtime * 1000 }; }
    catch (e) { if (e.code === 2) return null; throw e; }
  }

  /** 이 계정으로 고칠 수 없는 파일인지. 열어 보지 않고 서버에 묻기만 한다 (쓰기로 열면 그 파일을 지켜보는 프로그램이 바뀐 줄 안다) */
  async cannotWrite(p) {
    return /^RMLOCKED$/m.test((await this._sh('[ -f "$1" ] && [ ! -w "$1" ] && echo RMLOCKED; :', [this.toRaw(p)], { timeout: 8000 })).out);
  }

  async readHead(p, max) {
    const raw = this.toRaw(p);
    const st = await sftpCall(this.sftp, 'stat', raw);
    const want = Math.min(st.size, max);
    return { buf: want > 0 ? await flow.readBytes(sftpCall, this.sftp, raw, 0, want) : Buffer.alloc(0), size: st.size };
  }

  /** start 부터 len 바이트만 읽기 (이어받기 전에 앞부분이 같은 파일인지 볼 때) */
  async readRange(p, start, len) {
    const s = await this.cancellable(this._xchan());
    return this.cancellable(flow.readBytes(sftpCall, s, this.toRaw(p), start, len));
  }

  /** offset > 0 이면 이어받기 (로컬 파일의 offset 위치부터 이어 씀) */
  async download(remote, local, onProgress, mtime, offset = 0, size) {
    const s = await this.cancellable(this._xchan());
    if (offset > 0) {
      await this.cancellable(new Promise((resolve, reject) => {
        const rs = flow.readStream(sftpCall, s, this.toRaw(remote), { start: offset, size });
        const ws = fs.createWriteStream(local, { flags: 'r+', start: offset });
        let n = offset;
        rs.on('data', (d) => { n += d.length; onProgress && onProgress(n); });
        rs.on('error', (e) => { ws.destroy(); reject(e); });
        ws.on('error', (e) => { rs.destroy(); reject(e); });
        ws.on('finish', resolve);
        rs.pipe(ws);
      }));
      if (mtime) { try { fs.utimesSync(local, new Date(), new Date(mtime)); } catch (_) {} }
      return;
    }
    if (size != null && size <= SMALL) {
      const buf = await this._one(() => this.cancellable(flow.readWhole(sftpCall, s, this.toRaw(remote), size)));
      await fs.promises.writeFile(local, buf);
      if (onProgress) onProgress(buf.length);
    } else await this.cancellable(new Promise((resolve, reject) => {
      s.fastGet(this.toRaw(remote), local, {
        concurrency: flow.AHEAD, chunkSize: flow.CHUNK,
        step: (total) => onProgress && onProgress(total),
      }, (err) => (err ? reject(sftpErr(err)) : resolve()));
    }));
    if (mtime) { try { fs.utimesSync(local, new Date(), new Date(mtime)); } catch (_) {} }
  }

  /** offset > 0 이면 이어 올리기 (원격 파일의 offset 위치부터 이어 씀) */
  async upload(local, remote, onProgress, mtime, offset = 0) {
    const s = await this.cancellable(this._xchan());
    const raw = this.toRaw(remote);
    if (offset > 0) {
      await this.cancellable(new Promise((resolve, reject) => {
        const rs = fs.createReadStream(local, { start: offset });
        const ws = new flow.WriteAhead(sftpCall, s, raw, { flags: 'r+', start: offset });
        let n = offset;
        rs.on('data', (d) => { n += d.length; onProgress && onProgress(n); });
        rs.on('error', (e) => { ws.destroy(); reject(e); });
        ws.on('error', (e) => { rs.destroy(); reject(e); });
        ws.on('finish', resolve);
        rs.pipe(ws);
      }));
    } else await this._one(() => this.cancellable(new Promise((resolve, reject) => {
      s.fastPut(local, raw, {
        concurrency: flow.AHEAD, chunkSize: flow.CHUNK,
        step: (total) => onProgress && onProgress(total),
      }, (err) => (err ? reject(sftpErr(err)) : resolve()));
    })));
    this.remember(remote, raw);
    if (mtime) {
      try { await sftpCall(s, 'utimes', raw, Math.floor(Date.now() / 1000), Math.floor(mtime / 1000)); } catch (_) {}
    }
  }

  /* ---- 서버 간 전송(relay): 한 서버에서 읽는 스트림을 다른 서버에 바로 쓴다 ---- */
  /** offset 부터 읽는 스트림. size: 목록에서 본 파일 크기 */
  async readStream(remote, offset = 0, size) { return flow.readStream(sftpCall, await this._xchan(), this.toRaw(remote), { start: offset, size }); }

  /** readable 을 원격 파일에 씀. offset > 0 이면 그 위치부터 이어 씀 */
  async writeFrom(readable, remote, mtime, offset = 0) {
    const s = await this.cancellable(this._xchan());
    const raw = this.toRaw(remote);
    await this.cancellable(new Promise((resolve, reject) => {
      const ws = new flow.WriteAhead(sftpCall, s, raw, offset > 0 ? { flags: 'r+', start: offset } : {});
      readable.on('error', (e) => { ws.destroy(); reject(e); });
      ws.on('error', (e) => { readable.destroy(); reject(e); });
      ws.on('finish', resolve);
      readable.pipe(ws);
    }));
    this.remember(remote, raw);
    if (mtime) {
      try { await sftpCall(s, 'utimes', raw, Math.floor(Date.now() / 1000), Math.floor(mtime / 1000)); } catch (_) {}
    }
  }

  abortTransfers() {
    this.abortAll();
    if (this.xsftp) { const s = this.xsftp; this.xsftp = null; try { s.end(); } catch (_) {} s.quit(); }
  }

  close() {
    this.abortTransfers();
    const { conn, xconn } = this;
    this.xconn = null;
    if (xconn) { try { xconn.end(); } catch (_) {} }
    if (!conn || this.let) return;
    this.let = true;
    if (this.shared) { // 터미널이 아직 쓰는 연결: 우리 통로만 닫는다
      this.closed = true;
      conn.removeListener('close', this.onGone);
      try { this.sftp.end(); } catch (_) {}
      this.sftp.quit();
    }
    letGo(conn);
  }
}

/* ======================= FTP / FTPS ======================= */
class FtpFS extends BaseFS {
  constructor(profile, ctx) {
    super(profile);
    this.ctx = ctx || {};
    this.kind = profile.protocol === 'ftps' ? 'ftps' : 'ftp';
    this.canChmod = true; // SITE CHMOD (서버가 지원하는 경우)
    this.oneWay = true; // 한 연결로 읽으면서 동시에 쓸 수 없다
    this.lock = Promise.resolve();
    this.xlock = Promise.resolve();
  }

  /** 전송 채널 직렬화 */
  xrun(fn) {
    const next = this.xlock.then(() => {
      let off = false; // 로그인하는 동안 취소했으면, 로그인이 끝나도 하려던 일을 하지 않는다
      return this.cancellable((async () => { const c = await this._xchan(); if (off) throw new Error('cancelled'); return fn(c); })()).catch((e) => { off = true; throw e; });
    });
    this.xlock = next.catch(() => {});
    return next;
  }

  /** 로그인. 비밀번호 후보를 차례로 시도하고, 성공한 비밀번호는 전송 채널 로그인에 재사용 */
  async _login() {
    const p = this.profile;
    const list = this.goodPw != null ? [{ key: null, password: this.goodPw }]
      : (Array.isArray(p.candidates) && p.candidates.length ? p.candidates : [{ key: null, password: p.password || '' }]);
    let c = null, lastErr = null;
    // 자동 감지: 사용자명/비밀번호에 한글이 있으면 UTF-8 로 안 되면 CP949 바이트로도 시도
    const tries = [];
    for (const cand of list) {
      tries.push({ cand, e: this.loginEnc || this.encoding });
      if (!this.loginEnc && this.encAuto && !this.encLocked && /[^\x00-\x7f]/.test((p.username || '') + (cand.password || ''))) tries.push({ cand, e: 'cp949' });
    }
    for (const { cand, e: le } of tries) {
      c = new ftp.Client(30000);
      c.ftp.encoding = 'latin1'; // 바이트 그대로 받고 직접 디코딩
      try {
        await c.access({
          host: p.host,
          port: p.port || 21,
          user: enc.strToRaw(p.username || 'anonymous', le),
          password: enc.strToRaw(cand.password || '', le),
          secure: this.kind === 'ftps',
          secureOptions: this.kind === 'ftps' ? { rejectUnauthorized: !p.ftpsInsecure } : undefined,
        });
      } catch (e) {
        c.close();
        c = null;
        lastErr = humanizeFtpError(e);
        if (e && (e.code === 530 || /530/.test(e.message))) continue; // 비밀번호 틀림 → 다음 후보
        throw lastErr;
      }
      this.loginEnc = le;
      if (le !== this.encoding && this.encAuto && !this.encLocked) {
        this.encLocked = true;
        this.encoding = le;
        this.rawCache.clear();
        if (this.onAutoEncoding) { try { this.onAutoEncoding(le); } catch (_) {} }
      }
      if (this.goodPw == null) {
        this.goodPw = cand.password || '';
        this.authCandidate = cand;
        if (cand.key && this.ctx.onAuth) { try { this.ctx.onAuth(p, cand); } catch (_) {} }
      }
      break;
    }
    if (!c) {
      if (list.length > 1) throw new Error(`로그인 실패: 비밀번호 후보 ${list.length}개를 모두 시도했지만 맞는 것이 없습니다.`);
      throw lastErr || new Error('로그인 실패');
    }
    if (this.encoding !== 'utf8') {
      // basic-ftp 가 로그인 후 OPTS UTF8 ON 을 보내므로, 한글 레거시 서버에서는 다시 끈다
      try { await c.send('OPTS UTF8 OFF'); } catch (_) {}
    }
    return c;
  }

  /** 탐색 채널 직렬화 (basic-ftp 는 한 번에 하나의 작업만 가능) */
  run(fn) {
    const next = this.lock.then(() => fn(this.client));
    this.lock = next.catch(() => {});
    return next;
  }

  async open() {
    this.client = await this._login();
    this.client.ftp.socket.on('close', () => { this.closed = true; this.onClose && this.onClose(); });
    const rawHome = await this.client.pwd();
    const home = this.fromRaw(rawHome);
    this.remember(home, rawHome);
    this.home = home;
    return home;
  }

  async _xchan() {
    if (this.xclient && !this.xclient.closed) return this.xclient;
    // 취소한 뒤 바로 다음 것을 보내면 아직 로그인하는 중일 수 있다: 하나를 같이 기다린다
    if (!this.xlogin) this.xlogin = this._login().then((c) => { if (this.gone) c.close(); return (this.xclient = c); }).finally(() => { this.xlogin = null; });
    return this.xlogin;
  }

  async _list(c, dir) {
    dir = normRemote(dir);
    await this.ensureRaw(dir, (d) => this._list(c, d));
    const rawDir = this.toRaw(dir);
    let items;
    try { items = await c.list(rawDir); } catch (e) { throw humanizeFtpError(e); }
    this.autoDetect(items.map((it) => (it.name.includes('/') ? it.name.split('/').pop() : it.name)).filter((n) => n !== '.' && n !== '..'), rawDir);
    const out = [];
    for (const it of items) {
      if (it.name === '.' || it.name === '..') continue;
      // 일부 서버는 전체 경로를 이름으로 돌려준다
      const rawName = it.name.includes('/') ? it.name.split('/').pop() : it.name;
      const name = this.fromRaw(rawName);
      const p = posix.join(dir, name);
      this.remember(p, (rawDir.endsWith('/') ? rawDir : rawDir + '/') + rawName);
      let perm = '';
      if (it.permissions) {
        const f = (n) => (n & 4 ? 'r' : '-') + (n & 2 ? 'w' : '-') + (n & 1 ? 'x' : '-');
        perm = (it.isDirectory ? 'd' : it.isSymbolicLink ? 'l' : '-') +
          f(it.permissions.user) + f(it.permissions.group) + f(it.permissions.world);
      }
      out.push({
        name, path: p,
        isDir: it.isDirectory, isLink: it.isSymbolicLink,
        size: it.size, mtime: it.modifiedAt ? it.modifiedAt.getTime() : (parseLooseDate(it.rawModifiedAt) || 0),
        perm, mode: it.permissions ? (it.permissions.user << 6) | (it.permissions.group << 3) | it.permissions.world : null,
        owner: it.user ? this.fromRaw(it.user) : '', group: it.group ? this.fromRaw(it.group) : '',
        badName: name.includes('�'),
        nameEnc: this.nameEnc(rawName),
      });
    }
    return out;
  }

  list(dir) { return this.run((c) => this._list(c, dir)); }
  xlist(dir) { return this.xrun((c) => this._list(c, dir)); }

  async grep() { throw new Error('FTP 는 서버에서 명령을 실행할 수 없어 내용 검색을 지원하지 않습니다. SSH(SFTP) 로 접속하세요.'); }

  mkdir(p) {
    return this.run(async (c) => {
      try { await c.send('MKD ' + this.toRaw(p)); } catch (e) { throw humanizeFtpError(e); }
    });
  }
  /** 빈 파일 만들기 (이미 있으면 오류) */
  createFile(p) {
    return this.run(async (c) => {
      const raw = this.toRaw(p);
      let exists = false;
      try { await c.size(raw); exists = true; } catch (_) {}
      if (exists) throw new Error('같은 이름의 파일이 이미 있습니다.');
      try { await c.uploadFrom(Readable.from([]), raw); } catch (e) { throw humanizeFtpError(e); }
    });
  }
  xmkdir(p) {
    return this.xrun(async (c) => {
      try { await c.send('MKD ' + this.toRaw(p)); } catch (e) {
        // 이미 존재하는 경우 (550) 확인
        try { await c.cd(this.toRaw(p)); return; } catch (_) {}
        throw humanizeFtpError(e);
      }
    });
  }

  rename(from, to, over) {
    return this.run((c) => this.safeRename(from, to, over, {
      find: async (p, sameFold) => {
        let hit;
        try { hit = (await this._list(c, posix.dirname(p))).find((x) => x.path === p); } catch (_) {}
        if (hit || sameFold) return hit;
        try { await c.size(this.toRaw(p)); return { isDir: false }; } catch (_) { return null; } // 목록에 안 나오는 숨김 파일
      },
      move: async (a, b) => { try { await c.rename(this.toRaw(a), this.toRaw(b)); } catch (e) { throw humanizeFtpError(e); } },
      unlink: async (p) => { try { await c.remove(this.toRaw(p)); } catch (e) { throw humanizeFtpError(e); } },
    }));
  }

  chmod(p, mode) {
    return this.run(async (c) => {
      try { await c.send(`SITE CHMOD ${mode.toString(8)} ${this.toRaw(p)}`); } catch (e) { throw humanizeFtpError(e); }
    });
  }

  remove(p, isDir, onItem) {
    return this.run(async (c) => {
      try {
        if (isDir) await c.removeDir(this.toRaw(p));
        else await c.remove(this.toRaw(p));
        onItem && onItem(p);
      } catch (e) { throw humanizeFtpError(e); }
    });
  }

  /** 파일 크기·수정 시간. 없으면 null */
  statFile(p) {
    return this.xrun(async (c) => {
      const raw = this.toRaw(p);
      try {
        const size = await c.size(raw);
        let mtime = 0;
        try { mtime = (await c.lastMod(raw)).getTime(); } catch (_) {}
        return { size, mtime };
      } catch (_) {
        // SIZE 를 모르는 서버이거나 파일이 없음 → 목록에서 찾는다
        const dir = posix.dirname(normRemote(p));
        // 폴더째 없어졌으면 목록도 오류가 난다. 권한 문제와 구분하려고 상위 폴더에서 이름을 찾아본다
        const gone = async (d) => {
          if (d === '/') return false;
          const up = posix.dirname(d);
          try { return !(await this._list(c, up)).some((x) => x.path === d); } catch (_) { return gone(up); }
        };
        let kids;
        try { kids = await this._list(c, dir); } catch (err) { if (!c.closed && await gone(dir)) return null; throw err; }
        const e = kids.find((x) => x.path === normRemote(p));
        return e ? { size: e.size, mtime: 0 } : null;
      }
    });
  }

  /** start 부터 max 바이트만 받는다. 넘치면 전송 채널을 끊고 다음에 다시 로그인 */
  async _readPart(c, raw, start, max) {
    const chunks = [];
    let got = 0, cut = false;
    const w = new Writable({
      write(chunk, _e, cb) {
        chunks.push(chunk); got += chunk.length;
        if (got >= max) { cut = true; cb(new Error('preview-cut')); } else cb();
      },
    });
    try { await c.downloadTo(w, raw, start); } catch (e) {
      if (!cut) throw humanizeFtpError(e);
      try { c.close(); } catch (_) {}
      this.xclient = null;
    }
    return { buf: Buffer.concat(chunks).subarray(0, max), cut };
  }

  /** 미리보기용: 앞부분 max 바이트만 */
  readHead(p, max) {
    return this.xrun(async (c) => {
      const raw = this.toRaw(p);
      let size = null;
      try { size = await c.size(raw); } catch (_) {}
      const { buf, cut } = await this._readPart(c, raw, 0, max);
      return { buf, size: size != null ? size : (cut ? null : buf.length) };
    });
  }

  /** start 부터 len 바이트만 읽기 (이어받기 전에 앞부분이 같은 파일인지 볼 때) */
  readRange(p, start, len) {
    return this.xrun(async (c) => (await this._readPart(c, this.toRaw(p), start, len)).buf);
  }

  async download(remote, local, onProgress, mtime, offset = 0) {
    await this.xrun(async (c) => {
      c.trackProgress((info) => onProgress && onProgress(offset + info.bytes));
      try { await c.downloadTo(local, this.toRaw(remote), offset > 0 ? offset : 0); } catch (e) { throw humanizeFtpError(e); }
      finally { c.trackProgress(); }
    });
    if (mtime) { try { fs.utimesSync(local, new Date(), new Date(mtime)); } catch (_) {} }
  }

  upload(local, remote, onProgress, _mtime, offset = 0) {
    return this.xrun(async (c) => {
      c.trackProgress((info) => onProgress && onProgress(offset + info.bytes));
      try {
        if (offset > 0) await c.appendFrom(local, this.toRaw(remote), { localStart: offset }); // APPE: 원격 파일 끝에 이어 붙임
        else await c.uploadFrom(local, this.toRaw(remote));
      } catch (e) { throw humanizeFtpError(e); }
      finally { c.trackProgress(); }
    });
  }

  /* ---- 서버 간 전송(relay) ---- */
  async readStream(remote, offset = 0) {
    const { PassThrough } = require('stream');
    const pass = new PassThrough({ highWaterMark: 1024 * 1024 });
    // basic-ftp 는 받기가 끝나면 대상 스트림을 스스로 닫는다
    this.xrun((c) => c.downloadTo(pass, this.toRaw(remote), offset > 0 ? offset : 0))
      .catch((e) => pass.destroy(e && e.message === 'cancelled' ? e : humanizeFtpError(e)));
    return pass;
  }

  writeFrom(readable, remote, _mtime, offset = 0) {
    return this.xrun(async (c) => {
      let srcErr = null;
      readable.on('error', (e) => { srcErr = e; });
      try {
        if (offset > 0) await c.appendFrom(readable, this.toRaw(remote));
        else await c.uploadFrom(readable, this.toRaw(remote));
      } catch (e) { throw srcErr || humanizeFtpError(e); }
      if (srcErr) throw srcErr;
    });
  }

  abortTransfers() {
    this.abortAll();
    if (this.xclient) { try { this.xclient.close(); } catch (_) {} this.xclient = null; }
  }

  close() {
    this.gone = true;
    this.abortTransfers();
    try { this.client && this.client.close(); } catch (_) {}
  }
}

function parseLooseDate(s) {
  if (!s) return 0;
  const t = Date.parse(s);
  return isNaN(t) ? 0 : t;
}

function humanizeFtpError(e) {
  const m = String(e && e.message || e);
  if (/530/.test(m)) return new Error('로그인 실패: 서버가 로그인을 거부했습니다. (' + m + ')');
  if (/550/.test(m)) return new Error('요청 거부(파일 없음/권한 없음/이미 존재): ' + m);
  if (/ECONNREFUSED/.test(m)) return new Error('연결 거부됨 (주소/포트 확인): ' + m);
  if (/ETIMEDOUT|Timeout/i.test(m)) return new Error('시간 초과: ' + m);
  if (/certificate|self.signed|CERT_/i.test(m)) return new Error('TLS 인증서 검증 실패. 서버 편집 → 고급 설정의 "서버 인증서 검증 안 함" 옵션을 확인하세요. (' + m + ')');
  return e instanceof Error ? e : new Error(m);
}

function createRemoteFS(profile, ctx) {
  if (profile.protocol === 'ftp' || profile.protocol === 'ftps') return new FtpFS(profile, ctx);
  if (profile.protocol === 's3') return new (require('./s3fs').S3FS)(profile, ctx);
  if (profile.protocol === 'webdav') return new (require('./webdavfs').WebDavFS)(profile, ctx);
  return new SftpFS(profile, ctx);
}

module.exports = { RM_TREE, unquoteC, createRemoteFS, normRemote, permString, BaseFS, SKIP_DIRS };
