'use strict';
/**
 * SSH 연결 생성(호스트 키 검증 포함), 터미널 세션, 일괄 명령 실행.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('ssh2');
const enc = require('./encoding');

/* ---------------- known hosts ---------------- */
class KnownHosts {
  constructor(file) {
    this.file = file;
    try { this.map = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { this.map = {}; }
  }
  get(hostPort) { return this.map[hostPort]; }
  set(hostPort, fp) {
    this.map[hostPort] = fp;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.map, null, 2), 'utf8');
  }
  remove(hostPort) {
    delete this.map[hostPort];
    fs.writeFileSync(this.file, JSON.stringify(this.map, null, 2), 'utf8');
  }
}

/**
 * SSH 연결.
 * 비밀번호 후보(profile.candidates)를 차례로 시도한다. 서버가 시도 횟수 초과(MaxAuthTries)로
 * 연결을 끊으면 남은 후보로 다시 접속한다. 성공한 후보는 conn.authCandidate 에 기록되고 ctx.onAuth 로 알린다.
 * @param profile  비밀값 포함 프로파일 (getFull 결과)
 * @param ctx      { knownHosts, askHostKey(info) => Promise<boolean>, onAuth?(profile, candidate) }
 */
async function connectSSH(profile, ctx) {
  let cands = profile.candidates;
  if (!Array.isArray(cands)) cands = profile.password ? [{ key: 'profile', password: profile.password }] : [];
  let privateKey = null;
  if (profile.keyPath) {
    try { privateKey = fs.readFileSync(profile.keyPath); }
    catch (e) { throw new Error('개인키 파일을 읽을 수 없습니다: ' + profile.keyPath); }
  }
  let start = 0;
  for (let round = 0; round <= cands.length; round++) {
    const r = await connectOnce(profile, ctx, cands, start, privateKey && round === 0 ? privateKey : null);
    if (r.conn) {
      r.conn.authCandidate = r.candidate || null;
      if (r.candidate && ctx.onAuth) { try { ctx.onAuth(profile, r.candidate); } catch (_) {} }
      return r.conn;
    }
    // 인증 실패이면서 아직 시도하지 않은 후보가 남았으면 재접속해서 계속
    if (r.authPhase && r.next > start && r.next < cands.length) { start = r.next; continue; }
    if (r.authPhase && cands.length > 1) {
      throw new Error(`인증 실패: 비밀번호 후보 ${cands.length}개를 모두 시도했지만 맞는 것이 없습니다.`);
    }
    throw r.error;
  }
  throw new Error('인증 실패');
}

function connectOnce(profile, ctx, cands, startIdx, privateKey) {
  return new Promise((resolve) => {
    const conn = new Client();
    const hostPort = `${profile.host}:${profile.port || 22}`;
    let settled = false;
    let idx = startIdx;       // 다음에 시도할 후보
    let current = null;       // 마지막으로 보낸 후보
    let lastType = null;
    let keyPending = !!privateKey;
    let authPhase = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      if (!r.conn) { try { conn.end(); } catch (_) {} }
      resolve({ ...r, next: idx, authPhase });
    };

    const cfg = {
      host: profile.host,
      port: profile.port || 22,
      username: profile.username,
      readyTimeout: 20000,
      keepaliveInterval: 30000,
      keepaliveCountMax: 4,
      hostVerifier: (key, verify) => {
        const fp = 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
        const known = ctx.knownHosts.get(hostPort);
        if (known === fp) return verify(true);
        ctx.askHostKey({ hostPort, fingerprint: fp, previous: known || null })
          .then((ok) => {
            if (ok) ctx.knownHosts.set(hostPort, fp);
            verify(!!ok);
          })
          .catch(() => verify(false));
      },
      authHandler: (methodsLeft, _partial, cb) => {
        authPhase = true;
        const user = profile.username || '';
        // 일부 서버는 남은 방식 목록을 비워서 보낸다 → 알 수 없음으로 보고 모두 허용
        const known = Array.isArray(methodsLeft) && methodsLeft.length > 0;
        const allows = (m) => !known || methodsLeft.includes(m);
        if (keyPending) {
          keyPending = false;
          if (allows('publickey')) {
            lastType = 'publickey';
            return cb({ type: 'publickey', username: user, key: privateKey, passphrase: profile.passphrase || undefined });
          }
        }
        // 방금 보낸 password 방식 자체를 서버가 지원하지 않으면 같은 후보를 keyboard-interactive 로 다시 시도
        if (lastType === 'password' && current && known && !methodsLeft.includes('password') &&
            methodsLeft.includes('keyboard-interactive')) {
          lastType = 'keyboard-interactive';
          const pw = current.password;
          return cb({ type: 'keyboard-interactive', username: user, prompt: (n, i, l, prompts, finish) => finish(prompts.map(() => pw)) });
        }
        if (idx >= cands.length) return cb(false);
        current = cands[idx++];
        const pw = current.password;
        if (allows('password')) { lastType = 'password'; return cb({ type: 'password', username: user, password: pw }); }
        if (allows('keyboard-interactive')) {
          lastType = 'keyboard-interactive';
          return cb({ type: 'keyboard-interactive', username: user, prompt: (n, i, l, prompts, finish) => finish(prompts.map(() => pw)) });
        }
        return cb(false);
      },
    };

    conn.on('ready', () => done({ conn, candidate: current }));
    conn.on('error', (err) => done({ error: humanizeSshError(err) }));
    conn.on('close', () => done({ error: new Error('연결이 닫혔습니다.') }));
    try { conn.connect(cfg); } catch (e) { done({ error: e }); }
  });
}

function humanizeSshError(err) {
  const m = String(err && err.message || err);
  if (err && err.level === 'client-authentication') return new Error('인증 실패: 사용자명/비밀번호/키를 확인하세요.');
  if (/Too many authentication|MaxAuthTries/i.test(m)) return new Error('인증 실패: 시도 횟수 초과로 서버가 연결을 끊었습니다.');
  if (/ECONNREFUSED/.test(m)) return new Error('연결 거부됨 (호스트/포트 확인): ' + m);
  if (/ETIMEDOUT|Timed out/i.test(m)) return new Error('연결 시간 초과: ' + m);
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return new Error('호스트를 찾을 수 없습니다: ' + m);
  if (/host key|Host denied/i.test(m)) return new Error('호스트 키 검증을 거부하여 접속을 중단했습니다.');
  return err instanceof Error ? err : new Error(m);
}

/* ---------------- 터미널 세션 ---------------- */
/** 셸에 넘길 경로. ~ 는 따옴표 밖에 두어야 홈으로 풀린다 */
function shellPath(p) {
  const q = (x) => "'" + x.replace(/'/g, "'\\''") + "'";
  if (p === '~') return '~';
  if (p.startsWith('~/')) return '~/' + q(p.slice(2));
  return q(p);
}

class TerminalSession {
  constructor(id, profile, send) {
    this.id = id;
    this.profile = profile;
    this.send = send; // (channel, ...args) => void  (렌더러로 이벤트 전송)
    this.encAuto = enc.isAuto(profile.encoding); // 자동 감지: 깨진 한글 출력이 보이면 CP949 로 전환
    this.encLocked = false;
    this.encoding = this.encAuto ? 'utf8' : enc.norm(profile.encoding);
    this.decoder = enc.streamDecoder(this.encoding);
    this.conn = null;
    this.stream = null;
    this.closed = false;
  }

  /** cwd: 재연결 때 돌아갈 폴더 (끊기기 전 위치) */
  async open(ctx, cols, rows, cwd) {
    this.conn = await connectSSH(this.profile, ctx);
    // 스크립트의 {password} 로 쓸 실제 로그인 비밀번호
    this.password = this.conn.authCandidate ? this.conn.authCandidate.password : (this.profile.password || '');
    this.conn.on('close', () => this.onClosed('연결이 종료되었습니다.', 'lost'));
    this.conn.on('error', (e) => this.send('term:data', this.id, `\r\n\x1b[31m[오류] ${e.message}\x1b[0m\r\n`));
    await new Promise((resolve, reject) => {
      this.conn.shell({ term: 'xterm-256color', cols: cols || 120, rows: rows || 32 }, (err, stream) => {
        if (err) return reject(err);
        this.stream = stream;
        stream.on('data', (d) => this.onData(d));
        stream.stderr.on('data', (d) => this.onData(d));
        // exit 상태 코드가 오면 사용자가 exit/logout 한 것 (신호로 죽은 것은 끊김으로 본다)
        stream.on('exit', (code, signal) => { this.exitInfo = { code, signal }; });
        stream.on('close', () => {
          const byUser = this.exitInfo && this.exitInfo.code != null && !this.exitInfo.signal;
          this.onClosed(byUser ? '셸이 종료되었습니다 (exit).' : '셸이 종료되었습니다.', byUser ? 'exit' : 'lost');
        });
        resolve();
      });
    });
    // 앞에 공백: HISTCONTROL=ignorespace 인 셸에서는 기록에 남지 않는다
    if (cwd && cwd !== '~') this.write(' cd ' + shellPath(cwd) + '\r');
    if (this.profile.startupCmd) {
      const cmds = String(this.profile.startupCmd).split(/\r?\n/).filter((s) => s.trim());
      setTimeout(() => { for (const c of cmds) this.write(c + '\r'); }, 400);
    }
  }

  onData(buf) {
    if (this.encAuto && !this.encLocked) {
      const d = enc.detectKorean(buf, true);
      if (d) {
        this.encLocked = true;
        if (d !== this.encoding) {
          this.encoding = d;
          this.decoder = enc.streamDecoder(d);
          this.send('term:autoEncoding', this.id, d);
        }
      }
    }
    const s = this.decoder.write(buf);
    if (s) {
      this.send('term:data', this.id, s);
      // 스크립트를 나중에 시작해도 이미 떠 있는 프롬프트를 알아볼 수 있게 최근 출력 보관
      this.recent = ((this.recent || '') + s).slice(-2000);
      this.lastDataAt = Date.now();
      if (this.automation) this.automation.feed(s);
    }
  }

  /** 자동화 스크립트 실행 (Automation 인스턴스) */
  async runAutomation(auto) {
    if (this.automation) throw new Error('이미 스크립트가 실행 중입니다.');
    auto.tail = this.recent || '';
    auto.lastData = this.lastDataAt || 0;
    this.automation = auto;
    try { await auto.run(); } finally { this.automation = null; }
  }

  stopAutomation() { if (this.automation) this.automation.stop(); }

  write(str) {
    if (this.stream && !this.closed) this.stream.write(enc.encode(str, this.encoding));
  }

  resize(cols, rows) {
    if (this.stream && !this.closed && cols > 0 && rows > 0) {
      try { this.stream.setWindow(rows, cols, 0, 0); } catch (_) {}
    }
  }

  setEncoding(e) {
    this.encAuto = enc.isAuto(e);
    this.encLocked = false;
    this.encoding = this.encAuto ? 'utf8' : enc.norm(e);
    this.decoder = enc.streamDecoder(this.encoding);
  }
  encInfo() { return { encoding: this.encAuto ? 'auto' : this.encoding, detected: this.encoding }; }

  /** reason: 'exit'(사용자가 셸 종료) | 'lost'(연결 끊김) */
  onClosed(msg, reason = 'lost') {
    if (this.closed) return;
    this.closed = true;
    if (this.automation) this.automation.stop();
    this.send('term:exit', this.id, msg, reason);
    try { this.conn.end(); } catch (_) {}
  }

  close() {
    this.closed = true;
    try { this.stream && this.stream.close(); } catch (_) {}
    try { this.conn && this.conn.end(); } catch (_) {}
  }
}

/* ---------------- 일괄 명령 실행 ---------------- */
async function execOnce(profile, ctx, command, timeoutMs = 120000) {
  const started = Date.now();
  const conn = await connectSSH(profile, ctx);
  let encoding = enc.isAuto(profile.encoding) ? 'utf8' : enc.norm(profile.encoding);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { conn.end(); } catch (_) {}
        reject(new Error(`시간 초과 (${Math.round(timeoutMs / 1000)}초)`));
      }, timeoutMs);
      // ssh2 는 Buffer 명령을 그대로 전송하므로 서버 인코딩으로 변환해서 넘긴다
      conn.exec(enc.encode(command, encoding), (err, stream) => {
        if (err) { clearTimeout(timer); return reject(err); }
        const out = [], errs = [];
        stream.on('data', (d) => out.push(d));
        stream.stderr.on('data', (d) => errs.push(d));
        stream.on('close', (code, signal) => {
          clearTimeout(timer);
          if (enc.isAuto(profile.encoding)) encoding = enc.detectKorean(Buffer.concat([...out, ...errs])) || 'utf8';
          resolve({
            code: code == null ? null : code,
            signal: signal || null,
            stdout: enc.decode(Buffer.concat(out), encoding),
            stderr: enc.decode(Buffer.concat(errs), encoding),
            ms: Date.now() - started,
          });
        });
      });
    });
  } finally {
    try { conn.end(); } catch (_) {}
  }
}

module.exports = { KnownHosts, connectSSH, TerminalSession, execOnce };
