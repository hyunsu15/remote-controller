'use strict';
/**
 * 배포 도우미: 서버 자동화 스크립트의 @local @upload @backup @check @log 를 실행하고, 이전 버전으로 되돌린다.
 *  - DeployRuns   : 실행마다 userData/deploys/<id>.json 하나. 서버별 진행 상황과 건드린 파일, 백업 번호를 적어 둔다
 *  - DeployTarget : 서버 한 곳에서의 실행. scripts.js 의 Automation 이 단계마다 부른다
 * 원칙: 백업과 기록을 남기지 못하면 쓰지 않는다. 되돌리기는 사용자가 누를 때만 하고, 폴더는 지우지 않는다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const posix = path.posix;
const enc = require('./encoding');
const { createRemoteFS, normRemote } = require('./remotefs');
const { serverKey } = require('./editor');
const { parseSteps, makeResolver, asksOf, Responder, toRegex, stripAnsi } = require('./scripts');
const { isDeploy, logMark, scanLocal, prepCount, localCwd, localLimit, localRules, firstBuild, checkDirs, SHELL_STEPS } = require('./deploysteps');
const { runLocal, cdTarget } = require('./localstep');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_RUNS = 500;
const POLL_MS = 700; // @log 가 파일 크기를 확인하는 간격
const LOCAL_OUT = 8000; // 내 PC 명령의 출력은 끝부분만 남긴다
const FINAL = { done: 'ok', error: 'error', stopped: 'stopped' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sameStat = (a, b) => (!a || !b ? !a && !b : a.size === b.size && a.mtime === b.mtime);

/** 여러 서버를 한 곳씩 차례로 실행할지. 정하지 않았으면 배포 단계가 있을 때만 */
const oneByOne = (script, steps) => (script.oneByOne == null ? isDeploy(steps) : !!script.oneByOne);

/** 화면·기록에 남길 글에서 이 서버의 비밀번호와 실행할 때 입력한 값을 가린다 */
function redactor(profile, password, answers) {
  const all = [...Object.values(answers || {}), password, profile.password, profile.passphrase, profile.pendingPw, ...(profile.candidates || []).map((c) => c.password)];
  const list = [...new Set(all.filter((x) => x && x.length >= 3))].sort((a, b) => b.length - a.length);
  return (s) => list.reduce((t, x) => t.split(x).join('****'), String(s == null ? '' : s));
}

/** @local 이 묻는 것에 답하는 함수. 답할 것이 없으면 null (그러면 화면 없이 실행한다) */
function answerer(steps, i, answers) {
  const rules = localRules(steps, i);
  if (!rules.length) return null;
  const r = new Responder(rules, false, makeResolver({ answers }));
  return (tail) => r.check(tail);
}

/** 내 PC 명령이 실패한 까닭. 비밀번호를 묻다가 끝난 것 같으면 어떻게 하는지도 */
const localFailed = (cmd, code, last, answered) => new Error(`내 PC 명령이 실패했습니다 (종료 코드 ${code}): ${cmd}${last ? ' — ' + last.slice(0, 200) : ''}`
  + (!answered && /(password|비밀번호|암호)[^:]*:\s*$/i.test(last || '') ? '\n비밀번호를 묻는 명령이면 앞줄에 @expect (?i)password => {ask:비밀번호} 를 적으세요.' : ''));

/** 내 PC 파일의 크기와 SHA-256 */
async function hashLocal(file) {
  const h = crypto.createHash('sha256');
  let size = 0;
  for await (const d of fs.createReadStream(file)) { h.update(d); size += d.length; }
  return { size, sha256: h.digest('hex') };
}

/** 서버 체크섬. 못 구하는 서버면 빈 Map (크기와 수정 시간으로만 견준다) */
async function hashRemote(f, files) {
  if (!files.length) return new Map();
  try { return await f.hashFiles(files); } catch (_) { return new Map(); }
}

/** 이름의 원래 바이트를 알게 상위 폴더를 읽는다 (UTF-8·EUC-KR 이 섞인 서버). 못 읽어도 계속 */
async function learnNames(f, paths) {
  for (const d of new Set(paths.map((p) => posix.dirname(p)))) { try { await f.xlist(d); } catch (_) {} }
}

/* ================= 서버 한 곳에서의 실행 ================= */
class DeployTarget {
  constructor(runs, run, srv, { script, profile, session, resolve, ctx }) {
    Object.assign(this, { runs, run, srv, script, profile, session, resolve, ctx });
    this.redact = redactor(profile, session.password, script && script.answers);
    this.marks = new Map(); // 로그 파일 → 읽기 시작할 곳
    this.last = new Map();  // 서버 경로 → 우리가 마지막으로 본 크기·수정 시간
    this.recs = new Map();
    this.step = -1;
    this.halt = new Promise((_, reject) => { this.stopNow = () => reject(new Error(this.lost ? '서버와 연결이 끊겼습니다.' : 'stopped')); });
    this.halt.catch(() => {});
  }

  /** Automation 이 알리는 상태를 이 배포의 기록에도 남긴다 */
  report(fn) {
    return (state, info = {}) => {
      info = { ...info, message: this.redact(info.message) };
      const s = this.srv;
      if (state === 'running') Object.assign(s, { status: 'running', step: info.step, total: info.total, message: info.message });
      if (FINAL[state]) {
        if (state === 'stopped' && this.session.closed) info.message = '터미널 연결이 끊겨 멈췄습니다.';
        Object.assign(s, { status: FINAL[state], message: info.message, endedAt: Date.now() });
        this.runs.touch(this.run);
        if (this.run.single) this.runs.finish(this.run.id);
      } else this.runs.emit(this.run);
      fn(state, info);
    };
  }

  progress(message) {
    if (Date.now() - (this.lastShow || 0) < 200) return;
    this.lastShow = Date.now();
    this.auto.report('running', { step: this.step + 1, total: this.auto.steps.length, message });
  }

  /** 터미널 화면에 한 줄 알림. 떠 있던 프롬프트는 그 아래에 다시 그린다 (셸에는 아무것도 보내지 않음) */
  note(text, color = 36) {
    const prompt = String(this.session.recent || '').split('\n').pop();
    this.session.send('term:data', this.session.id, `\r\x1b[K\x1b[${color}m[배포] ${this.redact(text).replace(/\r?\n/g, '\r\n')}\x1b[0m\r\n${prompt}`);
  }

  guard() { if (this.lost) throw new Error('서버와 연결이 끊겼습니다.'); if (this.auto.stopped) throw new Error('stopped'); }

  /** 중지하거나 연결이 끊기면 응답을 기다리지 않고 바로 멈춘다 */
  async io(p) {
    p.catch(() => {});
    this.guard();
    const r = await Promise.race([p, this.halt]);
    this.guard();
    return r;
  }

  abort() {
    this.stopNow();
    if (this.run.single) this.runs.stopLocal(this.run.id);
    if (this.local) this.local.stop();
    try { if (this.fs) this.fs.abortTransfers(); } catch (_) {}
    try { if (this.stream) this.stream.close(); } catch (_) {}
  }

  /* ---------------- Automation 이 부르는 것 ---------------- */
  async begin(auto) {
    this.auto = auto;
    this.srv.startedAt = Date.now();
    this.runs.touch(this.run);
    // 터미널에서 바로 실행했을 때는 여기서 빌드한다. 스크립트 창과 예약은 접속하기 전에 이미 끝냈다
    if (prepCount(auto.steps)) await this.io(this.runs.prepare(this.run, this.script, [this.profile], (l, cmd) => { this.echo(l, cmd); if (cmd) this.progress('내 PC 에서 실행 중: ' + l); }));
    if (!auto.steps.some((s) => ['upload', 'backup', 'log'].includes(s.t))) return;
    // 터미널이 방금 접속에 성공한 비밀번호 그대로 (다시 묻지 않는다)
    const p = { ...this.profile, protocol: 'ssh' };
    if (this.session.conn && this.session.conn.authCandidate) { p.password = this.session.password; p.candidates = [{ key: null, password: this.session.password }]; }
    this.fs = createRemoteFS(p, { ...this.ctx, askPwChange: null });
    try { await this.io(this.fs.open()); } catch (e) { throw e.message === 'stopped' ? e : new Error('파일을 올릴 연결(SFTP)을 열지 못했습니다: ' + e.message); }
    this.fs.onClose = () => { if (!this.over) { this.lost = true; this.stopNow(); this.fs.abortAll(); } };
    this.runs.creds.set(this.srv.key, this.session.password);
    // 명령을 실행하기 전의 단계들은 미리 다 확인한다 (첫 파일을 올린 뒤에야 둘째 경로가 틀린 걸 알지 않게)
    for (const s of auto.steps) {
      if (SHELL_STEPS.includes(s.t) || (s.t === 'local' && auto.steps.indexOf(s) >= prepCount(auto.steps))) break;
      if (s.t === 'upload') await this.planUpload(s);
      if (s.t === 'backup') await this.needFile(s);
    }
  }

  /** 단계를 시작하기 직전: 뒤에 나올 @log 가 어디부터 볼지 기억한다 (명령이 끝나기 전에 찍힌 줄도 놓치지 않게) */
  async before(i) {
    this.step = i;
    const steps = this.auto.steps;
    const files = new Set(steps.filter((s, j) => s.t === 'log' && logMark(steps, j) === i).map((s) => this.path(s.remote)));
    for (const p of files) {
      await this.io(learnNames(this.fs, [p]));
      const m = { pos: 0, sig: Buffer.alloc(0) };
      const st = await this.io(this.fs.statFile(p)).catch((e) => { throw this.wrap(e, `로그 파일을 볼 수 없습니다: ${p}`); });
      if (st && st.size) {
        m.pos = st.size;
        m.sig = await this.io(this.fs.readRange(p, Math.max(0, st.size - 64), Math.min(64, st.size))).catch((e) => { throw this.wrap(e, `로그 파일을 읽을 수 없습니다: ${p}`); });
      }
      this.marks.set(p, m);
    }
  }

  async exec(s) {
    if (s.t === 'local') return this.localCmd(s);
    if (s.t === 'upload') return this.upload(s);
    if (s.t === 'backup') return this.backup(s);
    if (s.t === 'check') return this.check(s);
    if (s.t === 'log') return this.log(s);
  }

  /** 내 PC 명령의 출력을 터미널에 */
  echo(line, cmd) { this.session.send('term:data', this.session.id, `\r\x1b[K${cmd ? `\x1b[36m[내 PC] ${this.redact(line)}\x1b[0m` : this.redact(line)}\r\n`); }

  /** 뒤쪽에 있거나 {host} 를 쓰는 @local: 서버마다 그 순서에 */
  async localCmd(s) {
    const steps = this.auto.steps, i = steps.indexOf(s), cmd = this.resolve(s.arg);
    if (i < prepCount(steps) || cdTarget(cmd)) return; // 접속하기 전에 했거나, 폴더만 옮기는 줄
    this.echo(cmd, true);
    let last = '';
    const answer = answerer(steps, i, this.script.answers);
    this.local = runLocal(cmd, { answer, cwd: localCwd(steps, i, this.resolve), timeoutMs: localLimit(steps, i), onLine: (l) => { l = stripAnsi(l); if (l.trim()) last = l.trim(); this.echo(l); } });
    const code = await this.io(this.local.done).finally(() => { this.local = null; });
    this.note(`내 PC 명령 ${code === 0 ? '성공' : `실패 (종료 코드 ${code})`}: ${cmd}`, code === 0 ? 36 : 31);
    if (code !== 0) throw localFailed(cmd, code, last, answer);
  }

  /** 끝난 뒤 정리. 실패해도 오류를 내지 않는다 */
  async end() {
    const rest = [...this.recs.values()].filter((r) => r.state === 'writing' || (r.backup && !r.sent));
    if (this.fs && !this.lost && rest.length) {
      // 명령이 바꿨을 수 있는 파일과 올리다 멈춘 파일: 배포가 끝났을 때의 모습을 적어 두고, 그 뒤에 또 바뀌었는지 견준다
      const look = async () => {
        const after = [];
        for (const r of rest) after.push([r, await this.fs.statFile(r.path)]);
        const sums = await hashRemote(this.fs, after.filter(([, st]) => st).map(([r, st]) => ({ path: r.path, size: st.size })));
        for (const [r, st] of after) r.after = st ? { ...st, sha256: sums.get(r.path) } : { gone: true };
      };
      await Promise.race([look().catch(() => {}), sleep(10000)]);
    }
    this.over = true;
    try { if (this.fs) this.fs.close(); } catch (_) {}
    this.runs.active.delete(this.srv.key);
    try { this.runs.persist(this.run); } catch (_) {}
  }

  wrap(e, what) { return e.message === 'stopped' || this.lost ? e : new Error(`${what} (${e.message})`); }

  /* ---------------- 경로 ---------------- */
  path(p) {
    p = this.resolve(p);
    if (p === '~' || p.startsWith('~/')) p = this.fs.home + '/' + p.slice(2);
    return normRemote(p);
  }

  /** 서버 폴더 안의 이름 → 항목. 폴더가 없으면 null, 목록을 볼 권한이 없으면 undefined */
  async kids(dir) {
    try { return new Map((await this.io(this.fs.xlist(dir))).map((e) => [e.name, e])); } catch (e) {
      if (e.code === 2) return null;
      if (e.code === 3) return undefined;
      throw this.wrap(e, `서버 폴더를 읽을 수 없습니다: ${dir}`);
    }
  }

  async needFile(s) {
    const p = this.path(s.remote);
    const k = await this.kids(posix.dirname(p));
    const e = k && k.get(posix.basename(p));
    if (e && e.isDir) throw new Error(`${s.line}번째 줄: 폴더는 백업할 수 없습니다: ${p}`);
    if (!e && (k !== undefined || !(await this.io(this.fs.statFile(p))))) throw new Error(`${s.line}번째 줄: 백업할 파일이 서버에 없습니다: ${p}`);
    return p;
  }

  /** 무엇을 어디에 올릴지. 잘못이 있으면 아무것도 쓰기 전에 알린다 */
  async planUpload(s) {
    const at = `${s.line}번째 줄: `;
    const src = await scanLocal(this.resolve(s.local), s.line);
    const raw = this.resolve(s.remote);
    let to = this.path(s.remote);
    if (!src.dir && /(\/|^~)$/.test(raw)) to = posix.join(to, src.files[0].rel); // 끝이 / 면 그 폴더 안에
    const parent = posix.dirname(to);
    const up = await this.kids(parent);
    if (up === null) throw new Error(`${at}서버에 폴더가 없습니다: ${parent}`);
    const ex = up && up.get(posix.basename(to));
    const out = { src, to, files: [], mkdirs: [] };
    if (!src.dir) {
      if (ex && ex.isDir) throw new Error(`${at}서버의 ${to} 은(는) 폴더입니다. 그 폴더 안에 올리려면 끝에 / 를 붙이세요.`);
      out.files.push({ ...src.files[0], remote: to, exists: !!ex });
    } else {
      if (ex && !ex.isDir) throw new Error(`${at}서버의 ${to} 은(는) 파일이라 폴더를 올릴 수 없습니다.`);
      const seen = new Map(); // 폴더(상대 경로) → 서버에 지금 있는 것
      for (const rel of ['', ...src.dirs]) {
        const dir = rel ? posix.join(to, rel) : to;
        const pk = rel ? seen.get(posix.dirname(rel) === '.' ? '' : posix.dirname(rel)) : up;
        const e = pk && pk.get(posix.basename(dir));
        if (e && !e.isDir) throw new Error(`${at}서버의 ${dir} 은(는) 파일이라 같은 이름의 폴더를 올릴 수 없습니다.`);
        const k = pk && !e && dir !== '/' ? null : pk === null ? null : await this.kids(dir);
        if (k === null) out.mkdirs.push(dir);
        seen.set(rel, k);
      }
      for (const f of src.files) {
        const d = posix.dirname(f.rel), k = seen.get(d === '.' ? '' : d);
        const e = k && k.get(posix.basename(f.rel));
        const remote = posix.join(to, f.rel);
        if (e && e.isDir) throw new Error(`${at}서버의 ${remote} 은(는) 폴더라 같은 이름의 파일을 올릴 수 없습니다.`);
        out.files.push({ ...f, remote, exists: !!e });
      }
    }
    for (const p of [...out.mkdirs, ...out.files.map((f) => f.remote)]) {
      const name = posix.basename(p);
      if (!/[^\x00-\x7f]/.test(name)) continue;
      const e = this.fs.encFor(this.fs.toRaw(posix.dirname(p)));
      if (enc.rawToStr(enc.strToRaw(name, e), e) !== name) throw new Error(`${at}이 서버의 한글 인코딩(${e.toUpperCase()})으로 쓸 수 없는 이름입니다: ${p}`);
    }
    return out;
  }

  /* ---------------- 백업 ---------------- */
  /** 쓰기 전에 지금 서버에 있는 내용을 보관한다. 이미 보관했고 그대로면 다시 받지 않는다. 못 하면 오류 → 배포를 멈춘다 */
  async save(remote, listed) {
    const cur = await this.io(this.fs.statFile(remote));
    let r = this.recs.get(remote);
    if (r && sameStat(cur, this.last.get(remote))) return r;
    let b = null;
    if (cur) {
      try { b = await this.io(this.runs.backups.capture(this.fs, remote, { reason: 'deploy', runId: this.run.id, force: true })); } catch (e) {
        throw this.wrap(e, `백업하지 못해 멈췄습니다. 이 파일은 건드리지 않았습니다: ${remote}`);
      }
      if (!b || !b.id) throw new Error(`백업하지 못해 멈췄습니다. 이 파일은 건드리지 않았습니다: ${remote}`);
    } else if (listed) throw new Error(`서버 목록에는 있는데 열 수 없는 파일이라 백업하지 못했습니다: ${remote}`);
    const old = b ? { created: false, backupId: b.id, size: b.size, mtime: b.mtime } : { created: true };
    if (!r) {
      r = { path: remote, ...old, state: 'saved' };
      Object.defineProperty(r, 'step', { value: this.step, writable: true, enumerable: false });
      this.recs.set(remote, r);
      this.srv.files.push(r);
    } else if (r.step === this.step && r.state === 'saved') Object.assign(r, old); // 보관한 뒤 쓰기 전에 바뀜 → 바뀐 것이 배포 전 내용
    this.last.set(remote, cur);
    return r;
  }

  async backup(s) {
    const p = await this.needFile(s);
    const r = await this.save(p, true);
    r.backup = true;
    this.runs.persist(this.run);
    this.note(`백업했습니다: ${p}`);
  }

  /* ---------------- 올리기 ---------------- */
  async upload(s) {
    const plan = await this.planUpload(s);
    const n = plan.files.length;
    // 덮어쓸 것을 모두 보관한 다음에 쓰기 시작한다
    let i = 0, old = 0;
    for (const f of plan.files) {
      this.progress(`백업 ${++i}/${n} ${posix.basename(f.remote)}`);
      if (!(await this.save(f.remote, f.exists)).created) old++;
    }
    this.runs.persist(this.run);
    for (const d of plan.mkdirs) {
      await this.io(this.fs.xmkdir(d)).catch((e) => { throw this.wrap(e, `서버 폴더를 만들지 못했습니다: ${d}`); });
      this.srv.dirs.push(d);
    }
    let done = 0;
    i = 0;
    for (const f of plan.files) {
      i++;
      const label = (k) => `올리는 중 ${n > 1 ? `${i}/${n} ` : ''}${posix.basename(f.remote)} ${plan.src.bytes ? Math.min(100, Math.floor(((done + k) / plan.src.bytes) * 100)) : 100}%`;
      this.progress(label(0));
      const r = await this.save(f.remote); // 폴더가 크면 보관한 지 오래됐을 수 있다. 그대로면 확인만 한다
      const sum = await this.io(hashLocal(f.local));
      r.state = 'writing';
      delete r.sent;
      this.runs.persist(this.run); // 쓰기 전에 기록부터: 도중에 꺼져도 무엇을 건드렸는지 남게
      await this.io(this.fs.upload(f.local, f.remote, (k) => this.progress(label(k)))).catch((e) => { throw this.wrap(e, `올리지 못했습니다: ${f.remote}`); });
      const st = await this.io(this.fs.statFile(f.remote));
      if (!st || st.size !== sum.size) throw new Error(`올린 파일의 크기가 내 PC 와 다릅니다: ${f.remote}`);
      r.sent = { size: st.size, mtime: st.mtime, sha256: sum.sha256 };
      r.state = 'done';
      this.last.set(f.remote, st);
      done += f.size;
    }
    this.runs.persist(this.run);
    this.note(`올렸습니다: ${plan.src.local} → ${plan.to}${n > 1 ? ` (파일 ${n}개)` : ''}${old ? ` · 이전 파일 ${old}개 백업` : ' · 새 파일'}`);
  }

  /* ---------------- @check : 셸과 따로 실행해 종료 코드를 본다 ---------------- */
  async check(s) {
    // 자동 감지면 터미널이나 파일 목록에서 알아낸 인코딩으로
    const S = this.session, F = this.fs;
    const e = S.encAuto && !S.encLocked && F ? F.encoding : S.encoding;
    const cmd = this.resolve(s.arg);
    const shown = this.redact(s.arg.replace(/\{password\}/g, '****'));
    const out = [];
    let size = 0, timer;
    const code = await this.io(new Promise((resolve, reject) => {
      S.conn.exec(enc.encode(cmd, e), (err, st) => {
        if (err) return reject(new Error('이 서버는 명령을 따로 실행할 수 없어 @check 를 쓸 수 없습니다: ' + err.message));
        this.stream = st;
        timer = setTimeout(() => {
          try { st.signal('KILL'); } catch (_) {}
          try { st.close(); } catch (_) {}
          reject(new Error(`확인 명령이 ${Math.round(this.auto.timeoutMs / 1000)}초 안에 끝나지 않았습니다: ${shown}`));
        }, this.auto.timeoutMs);
        const take = (d) => { out.push(d); size += d.length; while (size > 65536 && out.length > 1) size -= out.shift().length; };
        st.on('data', take);
        st.stderr.on('data', take);
        st.on('error', reject);
        st.on('close', (c, sig) => resolve(c == null ? `신호 ${sig || '알 수 없음'}` : c));
        st.end(); // 입력을 기다리는 명령이 멈춰 있지 않게
      });
    })).finally(() => { clearTimeout(timer); this.stream = null; });
    const buf = Buffer.concat(out);
    const text = this.redact(stripAnsi(enc.decode(buf, enc.isAuto(this.profile.encoding) ? enc.detectKorean(buf) || e : e))).trim();
    const lines = text ? text.split(/\r?\n/).slice(-8).join('\n') : '';
    this.note(`확인: ${shown} → ${code === 0 ? '성공' : `실패 (종료 코드 ${code})`}${lines ? '\n' + lines : ''}`, code === 0 ? 36 : 31);
    if (code !== 0) throw new Error(`확인 명령이 실패했습니다 (종료 코드 ${code}): ${shown}${lines ? ' — ' + lines.split('\n').pop().slice(0, 200) : ''}`);
  }

  /* ---------------- @log : 새로 쌓인 줄에서 패턴 찾기 ---------------- */
  async log(s) {
    const p = this.path(s.remote);
    const m = this.marks.get(p);
    const ok = toRegex(s.ok), bad = s.fail ? toRegex(s.fail) : null;
    const t0 = Date.now();
    let rest = Buffer.alloc(0); // 아직 줄바꿈이 안 온 마지막 줄
    let seen = '', missing = false;
    const test = (buf) => {
      const line = this.redact(stripAnsi(enc.decode(buf, this.logEnc(buf))).replace(/\r/g, ''));
      if (line.trim()) seen = line.trim().slice(0, 200);
      if (bad && bad.test(line)) throw new Error(`로그에 실패 패턴이 나왔습니다: ${seen}`);
      return ok.test(line);
    };
    for (;;) {
      let st, grew = false;
      try { st = await this.io(this.fs.statFile(p)); } catch (e) { throw this.wrap(e, `로그 파일을 볼 수 없습니다: ${p}`); }
      missing = !st;
      if (st && st.size < m.pos) { m.pos = 0; m.sig = rest = Buffer.alloc(0); } // 비웠거나 새 파일로 바뀜 → 처음부터
      while (st && st.size > m.pos) {
        const back = m.sig.length;
        const got = await this.io(this.fs.readRange(p, m.pos - back, Math.min(st.size - m.pos, 1024 * 1024) + back));
        if (!got.subarray(0, back).equals(m.sig)) { m.pos = 0; m.sig = rest = Buffer.alloc(0); continue; } // 이름은 같지만 다른 파일 (로그 교체)
        const fresh = got.subarray(back);
        if (!fresh.length) break;
        grew = true;
        const before = m.pos - rest.length; // buf 의 첫 바이트가 파일에서 있는 곳
        const buf = Buffer.concat([rest, fresh]);
        m.pos += fresh.length;
        m.sig = got.subarray(Math.max(0, got.length - 64));
        let from = 0;
        for (let nl; (nl = buf.indexOf(10, from)) >= 0; from = nl + 1) {
          if (!test(buf.subarray(from, nl))) continue;
          // 다음 @log 는 찾은 줄 바로 뒤부터
          m.pos = before + nl + 1;
          m.sig = Buffer.from(buf.subarray(Math.max(0, nl + 1 - 64), nl + 1));
          return this.note(`로그에서 찾았습니다: ${seen}`);
        }
        rest = Buffer.from(buf.subarray(from));
      }
      // 줄바꿈 없이 멈춰 있는 마지막 줄도 본다
      if (!grew && rest.length && test(rest)) return this.note(`로그에서 찾았습니다: ${seen}`);
      if (Date.now() - t0 > this.auto.timeoutMs) {
        throw new Error(`${Math.round(this.auto.timeoutMs / 1000)}초 동안 새 로그에서 "${s.ok}" 을(를) 기다렸지만 나오지 않았습니다. `
          + (missing ? `로그 파일이 없습니다: ${p}` : seen ? `마지막 줄: ${seen}` : '새로 쌓인 줄이 없습니다.'));
      }
      this.progress(`로그 기다리는 중 ${Math.round((Date.now() - t0) / 1000)}초${seen ? ' · ' + seen.slice(0, 60) : ''}`);
      await this.io(sleep(this.runs.pollMs || POLL_MS));
    }
  }

  logEnc(buf) { return enc.isAuto(this.profile.encoding) ? enc.detectKorean(buf) || 'utf8' : enc.norm(this.profile.encoding); }
}

/* ================= 실행 기록과 되돌리기 ================= */
class DeployRuns {
  /** opts: { dir, backups, store, sshCtx(), send(channel, ...), pollMs(테스트에서 @log 를 더 자주 볼 때) } */
  constructor(opts) {
    Object.assign(this, opts);
    this.runs = new Map();
    this.active = new Set(); // 배포하거나 되돌리는 중인 서버
    this.creds = new Map();  // 이번에 켠 동안 접속에 성공한 비밀번호 (저장하지 않는 서버도 되돌릴 수 있게, 메모리에만)
    this.plans = new Map();
    this.preps = new Map();  // 실행 번호 → 접속하기 전에 하는 내 PC 명령
    this.load();
  }

  file(id) { return path.join(this.dir, id + '.json'); }

  load() {
    let names = [];
    try { names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json')); } catch (_) { return; }
    for (const n of names) {
      let r;
      try { r = JSON.parse(fs.readFileSync(path.join(this.dir, n), 'utf8')); } catch (_) { continue; }
      if (!r || !r.id || !Array.isArray(r.servers) || r.id + '.json' !== n) continue;
      if (r.status === 'running') {
        // 배포하는 중에 앱이 꺼졌다
        r.status = 'stopped';
        r.endedAt = r.endedAt || r.startedAt;
        if (r.local && r.local.status === 'running') Object.assign(r.local, { status: 'stopped', message: '실행하는 중에 프로그램이 꺼졌습니다.' });
        for (const s of r.servers) {
          if (s.status === 'waiting') Object.assign(s, { status: 'skipped', message: '시작하지 않음' });
          if (s.status === 'running') Object.assign(s, { status: 'stopped', message: '배포하는 중에 프로그램이 꺼졌습니다.' });
        }
        try { this.write(r); } catch (_) {}
      }
      this.runs.set(r.id, r);
    }
  }

  write(run) {
    fs.mkdirSync(this.dir, { recursive: true });
    const f = this.file(run.id);
    fs.writeFileSync(f + '.tmp', JSON.stringify(run), 'utf8');
    fs.renameSync(f + '.tmp', f);
  }

  /** 배포 단계가 없는 실행(한 서버씩 차례로)은 진행 상황만 보여 주고 파일로 남기지 않는다 */
  persist(run) { if (run.deploy) this.write(run); }
  emit(run) { if (this.send) this.send('deploy:update', this.view(run)); }
  touch(run) { try { this.persist(run); } catch (_) {} this.emit(run); }

  get(id) {
    const r = this.runs.get(id);
    if (!r) throw new Error('배포 기록이 없습니다.');
    return r;
  }

  prune() {
    const old = Date.now() - 90 * DAY;
    const list = [...this.runs.values()].filter((r) => r.status !== 'running').sort((a, b) => b.startedAt - a.startedAt);
    list.forEach((r, i) => {
      if (i < KEEP_RUNS && r.startedAt >= old && r.deploy) return;
      this.runs.delete(r.id);
      try { fs.unlinkSync(this.file(r.id)); } catch (_) {}
    });
  }

  /* ---------------- 실행 ---------------- */
  /**
   * 접속하지 않고 알 수 있는 것을 모두 확인: 문법(줄 번호), 내 PC 파일. 잘못이 있으면 오류.
   * 빌드(@local)가 만들 파일은 아직 없어도 된다. built: 접속하기 전의 빌드가 끝난 뒤
   */
  async check(script, profiles = [], { built } = {}) {
    const steps = parseSteps(script.content), prep = prepCount(steps);
    if (!built) checkDirs(steps);
    const made = built ? prep + firstBuild(steps.slice(prep)) : firstBuild(steps); // 이 단계 뒤의 파일은 새로 만들어질 수 있다
    const uploads = new Map();
    for (const p of profiles.length ? profiles : [null]) {
      const resolve = p ? makeResolver({ profile: p }) : (s) => s;
      for (const s of steps.filter((x) => x.t === 'upload')) {
        const local = resolve(s.local), remote = resolve(s.remote), key = local + '\n' + remote;
        if (uploads.has(key) || (!p && /\{(user|host|port)\}/.test(local))) continue;
        if (steps.indexOf(s) > made) { uploads.set(key, { line: s.line, local, remote, late: true }); continue; }
        const f = await scanLocal(local, s.line);
        uploads.set(key, { line: s.line, local: f.local, remote, dir: f.dir, files: f.files.length, bytes: f.bytes });
      }
    }
    const locals = steps.map((s, i) => ({ cmd: s.arg, once: i < prep, local: s.t === 'local' })).filter((x) => x.local && !cdTarget(x.cmd)).map(({ cmd, once }) => ({ cmd, once }));
    return { deploy: isDeploy(steps), oneByOne: oneByOne(script, steps), uploads: [...uploads.values()], locals, asks: asksOf(script),
      blind: !script.failStop && steps.some((s) => s.t === 'cmd') }; // 명령이 실패해도 모르고 지나간다
  }

  /** 서버 여러 곳의 실행을 시작한다고 적어 둔다. 서버마다 target() 으로 실행하고, 다 끝나면 finish() */
  begin({ script, profiles, trigger, single }) {
    this.prune();
    const id = 'd' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
    const run = {
      id, scriptId: script.id || null, name: script.name || '바로 실행', trigger, deploy: isDeploy(parseSteps(script.content)),
      startedAt: Date.now(), status: 'running',
      servers: profiles.map((p) => ({
        pid: p.id, name: p.name || p.host, addr: `${p.username ? p.username + '@' : ''}${p.host}:${p.port || 22}`, key: p.host ? serverKey(p) : '',
        status: 'waiting', message: '', files: [], dirs: [],
      })),
    };
    if (single) Object.defineProperty(run, 'single', { value: true }); // 터미널에서 바로 실행: 그 서버가 끝나면 끝
    this.persist(run); // 기록을 남길 수 없으면 시작하지 않는다
    this.runs.set(id, run);
    this.emit(run);
    return run;
  }

  /**
   * 맨 앞의 @local 들을 서버에 접속하기 전에 한 번만 실행한다. 여러 번 불러도 한 번만. 실패하면 오류 → 서버는 시작하지 않는다.
   * onLine(글, 명령인지): 출력을 볼 곳이 따로 있을 때 (터미널)
   */
  prepare(run, script, profiles, onLine = () => {}) {
    const steps = parseSteps(script.content), n = prepCount(steps);
    if (!n) return Promise.resolve();
    if (this.preps.has(run.id)) return this.preps.get(run.id).done;
    const job = { stopped: false, now: null };
    const todo = steps.slice(0, n).filter((s) => s.t === 'local' && !cdTarget(s.arg));
    const L = run.local = { status: 'running', step: 0, total: todo.length, message: '', out: '', startedAt: Date.now() };
    const hide = redactor({}, '', script.answers);
    let shown = 0, timer = null;
    const show = () => { clearTimeout(timer); timer = null; shown = Date.now(); this.emit(run); };
    const add = (l, cmd) => {
      l = hide(stripAnsi(l));
      L.out = (L.out + (cmd ? '> ' : '') + l + '\n').slice(-LOCAL_OUT);
      onLine(l, cmd);
      if (!cmd && l.trim()) L.last = l.trim().slice(0, 200);
      if (!timer) timer = setTimeout(show, Math.max(0, 200 - (Date.now() - shown)));
    };
    job.done = (async () => {
      try {
        for (const s of todo) {
          if (job.stopped) throw new Error('stopped');
          const i = steps.indexOf(s);
          L.step++; L.message = s.arg; L.last = '';
          add(s.arg, true);
          const answer = answerer(steps, i, script.answers);
          job.now = runLocal(s.arg, { answer, cwd: localCwd(steps, i), timeoutMs: localLimit(steps, i), onLine: add });
          const code = await job.now.done;
          if (code !== 0) throw localFailed(s.arg, code, L.last, answer);
        }
        await this.check(script, profiles, { built: true }); // 올릴 파일이 정말 만들어졌는지
        Object.assign(L, { status: 'ok', message: '' });
      } catch (e) {
        Object.assign(L, e.message === 'stopped' ? { status: 'stopped', message: '중지됨' } : { status: 'error', message: e.message });
        throw e;
      } finally {
        L.endedAt = Date.now(); delete L.last;
        clearTimeout(timer);
        this.touch(run);
      }
    })();
    job.done.catch(() => {});
    this.preps.set(run.id, job);
    return job.done;
  }

  stopLocal(runId) {
    const job = this.preps.get(runId);
    if (!job) return;
    job.stopped = true;
    if (job.now) job.now.stop();
  }

  /** 접속한 세션에서 이 스크립트를 실행할 준비. 배포와 상관없는 실행이면 null */
  target({ script, runId, profile, session, resolve, ctx, trigger }) {
    if (!runId && !isDeploy(parseSteps(script.content))) return null;
    const key = serverKey(profile);
    if (this.active.has(key)) throw new Error('이 서버에서 다른 배포나 되돌리기가 진행 중입니다. 끝난 뒤에 다시 실행하세요.');
    const run = runId ? this.get(runId) : this.begin({ script, profiles: [profile], trigger, single: true });
    const srv = run.servers.find((s) => s.pid === profile.id && s.status === 'waiting');
    if (!srv) throw new Error('이 서버는 이번 실행의 대상이 아니거나 이미 실행했습니다.');
    Object.assign(srv, { key, addr: `${profile.username ? profile.username + '@' : ''}${profile.host}:${profile.port || 22}` }); // 접속할 때 입력한 사용자 이름까지
    this.active.add(key);
    return new DeployTarget(this, run, srv, { script, profile, session, resolve, ctx });
  }

  /** 접속하지 못한 서버, 제한 시간이 지난 서버를 실패로 */
  fail(runId, pid, message) {
    const run = this.get(runId), s = run.servers.find((x) => x.pid === pid);
    if (!s) return;
    Object.assign(s, { status: 'error', message: String(message || '').split('\n')[0], endedAt: Date.now() });
    this.touch(run);
  }

  /** 더 실행하지 않는다: 남은 서버는 "시작 안 함" */
  finish(runId) {
    const run = this.get(runId);
    if (run.status !== 'running') return this.view(run);
    for (const s of run.servers) if (s.status === 'waiting') Object.assign(s, { status: 'skipped', message: '시작하지 않음' });
    run.endedAt = Date.now();
    this.preps.delete(runId);
    run.status = run.local && run.local.status === 'error' ? 'error' : run.servers.every((s) => s.status === 'ok') ? 'ok' : run.servers.some((s) => s.status === 'error') ? 'error' : 'stopped';
    this.touch(run);
    if (this.send) this.send('deploy:done', this.view(run));
    return this.view(run);
  }

  /* ---------------- 보기 ---------------- */
  /** 되돌릴 대상: 우리가 쓴 파일과 @backup 한 파일 가운데 아직 되돌리지 않은 것 */
  pending(srv) { return srv.files.filter((f) => !f.undone && (f.state !== 'saved' || f.backup)); }

  view(run) {
    return {
      ...run,
      servers: run.servers.map(({ files, key, ...s }) => ({
        ...s, sent: files.filter((f) => f.state !== 'saved').length, created: files.filter((f) => f.created && f.state !== 'saved').length,
        canUndo: ['ok', 'error', 'stopped'].includes(s.status) && this.pending({ files }).length > 0,
      })),
    };
  }

  /** 최근 것부터. scriptId 를 주면 그 스크립트만 */
  list(scriptId, limit = 100) {
    return [...this.runs.values()].filter((r) => r.deploy && (!scriptId || r.scriptId === scriptId))
      .sort((a, b) => b.startedAt - a.startedAt).slice(0, limit).map((r) => this.view(r));
  }

  /* ---------------- 이전 버전으로 되돌리기 ---------------- */
  async open(srv, override) {
    let p;
    try { p = this.store.getFull(srv.pid); } catch (_) { throw new Error('서버 목록에서 삭제된 서버라 되돌릴 수 없습니다.'); }
    if (override && override.username) p.username = override.username;
    if (!p.username) p.username = srv.key.split('|')[3]; // 접속할 때 입력한 사용자 이름
    if (serverKey(p) !== srv.key) throw new Error(`배포한 뒤 서버 정보(주소·포트·사용자)가 바뀌어 되돌리지 않았습니다. 배포한 곳: ${srv.addr}`);
    const good = (override && override.password) || this.creds.get(srv.key);
    if (good) p.candidates = [{ key: null, password: good }, ...(p.candidates || []).filter((c) => c.password !== good)];
    const f = createRemoteFS({ ...p, protocol: 'ssh' }, this.sshCtx());
    await f.open();
    if (override && override.password) this.creds.set(srv.key, override.password);
    return f;
  }

  /** 보관한 내용을 실제로 열어 보고 체크섬을 돌려준다 (기간이 지났거나 손상된 것을 서버에 손대기 전에 알게) */
  async testBackup(id) {
    const tmp = path.join(os.tmpdir(), `rm-dep-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    try { await this.backups.extract(id, tmp); return (await hashLocal(tmp)).sha256; } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
  }

  /** 배포가 끝난 뒤 서버에서 바뀌었는지: { changed: 까닭 | null, unknown } */
  compare(rec, cur, sum) {
    const ref = rec.sent || rec.after;
    if (!ref) return { changed: null, unknown: '배포가 도중에 끊겨, 그 뒤에 바뀌었는지 알 수 없습니다' };
    if (ref.gone) return { changed: '배포한 뒤에 새로 생긴 파일입니다' };
    if (cur.size !== ref.size) return { changed: '배포한 뒤 바뀌었습니다 (크기가 다름)' };
    if (ref.sha256 && sum) return { changed: ref.sha256 === sum ? null : '배포한 뒤 바뀌었습니다 (내용이 다름)' };
    return { changed: cur.mtime !== ref.mtime ? '배포한 뒤 바뀌었을 수 있습니다 (수정 시간이 다름)' : null };
  }

  /** 무엇이 어떻게 될지. 서버를 바꾸지 않는다. overrides: { pid: { username, password } } */
  async plan(runId, pids, overrides = {}) {
    const run = this.get(runId);
    const plan = { id: crypto.randomUUID(), runId, name: run.name, startedAt: run.startedAt, servers: [] };
    await Promise.all(run.servers.filter((s) => !pids || pids.includes(s.pid)).map(async (srv) => {
      const recs = this.pending(srv);
      if (!recs.length) return;
      const out = { pid: srv.pid, name: srv.name, addr: srv.addr, files: [], dirs: srv.dirs, order: run.servers.indexOf(srv) };
      plan.servers.push(out);
      if (srv.status === 'running' || this.active.has(srv.key)) { out.error = '아직 실행 중입니다. 끝난 뒤에 되돌리세요.'; return; }
      let f;
      try {
        f = await this.open(srv, overrides[srv.pid]);
        await learnNames(f, recs.map((r) => r.path));
        const cur = new Map();
        for (const r of recs) cur.set(r, await f.statFile(r.path));
        const sums = await hashRemote(f, recs.filter((r) => cur.get(r)).map((r) => ({ path: r.path, size: cur.get(r).size })));
        for (const r of recs) out.files.push(await this.planFile(run, srv, r, cur.get(r), sums.get(r.path)));
      } catch (e) { out.error = e.message; out.auth = /인증 실패|로그인 실패/.test(e.message); out.files = []; } finally { if (f) f.close(); }
    }));
    plan.servers.sort((a, b) => a.order - b.order);
    this.plans.set(plan.id, plan);
    if (this.plans.size > 20) this.plans.delete(this.plans.keys().next().value);
    return plan;
  }

  async planFile(run, srv, r, cur, sum) {
    const o = { path: r.path, act: r.created ? 'delete' : 'restore', cur, backupId: r.backupId, size: r.size, mtime: r.mtime };
    if (r.created && !cur) return { ...o, act: 'none', why: '이미 없음' };
    if (!r.created) {
      let old;
      try { old = await this.testBackup(r.backupId); } catch (e) { return { ...o, act: 'missing', why: '백업이 없어 되돌릴 수 없습니다: ' + e.message }; }
      const ours = r.sent && cur && (sum ? sum === r.sent.sha256 : sameStat(cur, r.sent)); // 같은 초에 만든 같은 크기의 파일은 수정 시간으로 못 가린다
      if (sameStat(cur, r) && !ours && (!sum || sum === old)) return { ...o, act: 'none', why: '이미 이전 내용입니다' };
      if (!cur) return { ...o, changed: '배포한 뒤 서버에서 지워졌습니다. 되돌리면 다시 만듭니다' };
    }
    Object.assign(o, this.compare(r, cur, sum));
    const later = [...this.runs.values()].find((x) => x.startedAt > run.startedAt && x !== run && x.servers.some((s) => s.key === srv.key && s.files.some((y) => y.path === r.path && y.state === 'done' && !y.undone)));
    if (later) o.changed = `이 배포 뒤에 다른 배포(${later.name})가 이 파일을 또 올렸습니다`;
    return o;
  }

  /**
   * 되돌리기. picks: { pid: [경로] } — 확인 창에서 고른 것만. 서버마다 { pid, name, restored, deleted, error }
   * 서버마다 먼저 모두 확인하고(백업이 열리는지, 확인 창에서 본 뒤로 또 바뀌지 않았는지) 하나라도 어긋나면 그 서버는 손대지 않는다.
   */
  async rollback(planId, picks) {
    const plan = this.plans.get(planId);
    if (!plan) throw new Error('확인한 지 오래되어 다시 확인해야 합니다. 되돌리기를 다시 누르세요.');
    this.plans.delete(planId);
    const run = this.get(plan.runId);
    const out = [];
    for (const ps of plan.servers) {
      const want = new Set((picks && picks[ps.pid]) || []);
      const items = ps.files.filter((x) => want.has(x.path) && (x.act === 'restore' || x.act === 'delete'));
      if (!items.length) continue;
      const srv = run.servers.find((s) => s.pid === ps.pid);
      const res = { pid: ps.pid, name: ps.name, restored: 0, deleted: 0, left: 0, error: null };
      out.push(res);
      if (this.active.has(srv.key)) { res.error = '이 서버에서 다른 배포나 되돌리기가 진행 중입니다.'; continue; }
      this.active.add(srv.key);
      let f;
      try {
        f = await this.open(srv);
        await learnNames(f, items.map((x) => x.path));
        for (const x of items) {
          if (!sameStat(await f.statFile(x.path), x.cur)) throw new Error(`확인하는 사이에 서버에서 또 바뀌어 아무것도 되돌리지 않았습니다: ${x.path}`);
          if (x.act === 'restore') await this.testBackup(x.backupId).catch((e) => { throw new Error(`백업이 없어 아무것도 되돌리지 않았습니다: ${x.path} (${e.message})`); });
        }
        for (const x of items) {
          if (x.act === 'restore') { await this.backups.restore(f, x.backupId, { reason: 'restore' }); res.restored++; } else {
            // 지우는 것도 한 부 보관해 둔다
            const b = await this.backups.capture(f, x.path, { reason: 'restore', force: true });
            if (!b || (!b.id && b.existed !== false)) throw new Error(`백업하지 못해 지우지 않았습니다: ${x.path}`);
            if (b.id) await f.remove(x.path, false); // 파일만. 폴더는 지우지 않는다
            res.deleted++;
          }
          srv.files.find((r) => r.path === x.path).undone = Date.now();
          this.touch(run);
        }
      } catch (e) { res.error = e.message; } finally {
        if (f) f.close();
        this.active.delete(srv.key);
      }
      res.left = this.pending(srv).length;
      srv.rollback = { at: Date.now(), restored: res.restored, deleted: res.deleted, left: res.left, error: res.error };
      this.touch(run);
    }
    return out;
  }
}

module.exports = { DeployRuns, DeployTarget, oneByOne, redactor };
