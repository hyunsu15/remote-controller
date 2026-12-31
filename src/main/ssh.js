'use strict';
/**
 * SSH 연결 생성(호스트 키 검증 포함), 터미널 세션, 일괄 명령 실행.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { Client } = require('ssh2');
const enc = require('./encoding');
const { inspectKey } = require('./keyfile');
const pwc = require('./pwchange');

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
 * 한 SSH 연결을 터미널과 파일이 같이 쓴다. 쓰는 쪽마다 hold 하고, 다 쓴 쪽이 letGo 한다: 마지막 하나가 놓을 때 끊는다.
 * (연결한 쪽은 이미 하나로 친다)
 */
function hold(conn) { conn.rmUsers = (conn.rmUsers || 1) + 1; return conn; }
function letGo(conn) { conn.rmUsers = (conn.rmUsers || 1) - 1; if (conn.rmUsers <= 0) { try { conn.end(); } catch (_) {} } }

/**
 * SSH 연결.
 * 비밀번호 후보(profile.candidates)를 차례로 시도한다. 서버가 시도 횟수 초과(MaxAuthTries)로
 * 연결을 끊으면 남은 후보로 다시 접속한다. 성공한 후보는 conn.authCandidate 에 기록되고 ctx.onAuth 로 알린다.
 * @param profile  비밀값 포함 프로파일 (getFull 결과)
 * @param ctx      { knownHosts, askHostKey(info) => Promise<boolean>, onAuth?(profile, candidate),
 *                   askPwChange?({profile, text, current, again: 앞의 답이 거절됨}) => Promise<{next, current?}|{error}|null>  (서버가 로그인 중에 비밀번호 변경을 요구할 때),
 *                   onPwChanged?(profile, answer), onPwChangeFailed?(profile, answer) }
 */
async function connectSSH(profile, ctx) {
  if (profile.protocol && profile.protocol !== 'ssh') throw new Error('SSH 서버가 아니라 명령을 실행할 수 없습니다.');
  let cands = profile.candidates;
  if (!Array.isArray(cands)) cands = profile.password ? [{ key: 'profile', password: profile.password }] : [];
  let privateKey = null, keyNote = '';
  if (profile.keyPath) {
    const k = inspectKey(profile.keyPath, profile.passphrase);
    if (k.state === 'ok') privateKey = k.data;
    else if (!cands.length) throw new Error('로그인 실패: ' + k.message);
    else keyNote = '\n→ 키 파일도 쓰지 못했습니다: ' + k.message.replace('\n→', ''); // 비밀번호로라도 해 본다
  }
  let start = 0;
  for (let round = 0; round <= cands.length; round++) {
    const r = await connectOnce(profile, ctx, cands, start, privateKey && round === 0 ? privateKey : null);
    if (r.conn) {
      if (r.changed) {
        // 로그인하면서 비밀번호를 바꿈 → 이 연결의 비밀번호는 새 것
        r.candidate = { key: 'changed', password: r.changed.next, label: '새 비밀번호' };
        if (ctx.onPwChanged) { try { ctx.onPwChanged(profile, r.changed); } catch (_) {} }
      }
      r.conn.authCandidate = r.candidate || null;
      if (r.candidate && ctx.onAuth) { try { ctx.onAuth(profile, r.candidate); } catch (_) {} }
      return r.conn;
    }
    // 인증 실패이면서 아직 시도하지 않은 후보가 남았으면 재접속해서 계속
    if (r.authPhase && r.next > start && r.next < cands.length) { start = r.next; continue; }
    if (r.authPhase && cands.length > 1) {
      throw new Error(`인증 실패: 비밀번호 후보 ${cands.length}개를 모두 시도했지만 맞는 것이 없습니다.${keyNote}`);
    }
    if (r.authPhase && r.error && keyNote) throw new Error(r.error.message + keyNote);
    if (r.authPhase && r.error && privateKey && !cands.length && /로그인을 거부/.test(r.error.message)) throw new Error('인증 실패: 서버가 이 키를 받아 주지 않았습니다.\n→ 사용자 이름이 맞는지 보세요 (클라우드 서버는 ubuntu, ec2-user, opc 처럼 정해진 이름인 경우가 많습니다). 맞다면 이 키의 공개키가 서버에 등록되어 있는지 서버 담당자에게 물어보세요.');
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
    let changeAns = null;     // 로그인 중 비밀번호 변경 답 (새 비밀번호)
    let gaveNew = false;      // 그 답을 '새 비밀번호' 질문에 이미 냈는지
    const done = (r) => {
      if (settled) return;
      settled = true;
      if (!r.conn) { try { conn.end(); } catch (_) {} }
      if (!r.conn && changeAns && ctx.onPwChangeFailed) { try { ctx.onPwChangeFailed(profile, changeAns); } catch (_) {} }
      resolve({ ...r, next: idx, authPhase });
    };

    /**
     * keyboard-interactive 응답. 보통은 모든 프롬프트에 비밀번호를 넣지만,
     * 서버가 만료된 비밀번호를 바꾸라고 하면(새 비밀번호/다시 입력) 사용자에게 새 비밀번호를 묻는다.
     */
    const kbd = (pw) => (name, instructions, _lang, prompts, finish) => {
      if (!prompts || !prompts.length) return finish([]);
      if (!pwc.isChangeRound(name, instructions, prompts)) return finish(prompts.map(() => pw));
      const answer = (ans) => finish(prompts.map((p) => {
        const k = pwc.classifyPrompt(p.prompt);
        if (k === 'new' || k === 'retype') return ans.next;
        if (k === 'current' && ans.current) return ans.current;
        return pw;
      }));
      const asksNew = prompts.some((p) => pwc.classifyPrompt(p.prompt) === 'new');
      if (changeAns && !(asksNew && gaveNew)) { gaveNew = gaveNew || asksNew; return answer(changeAns); } // 새 비밀번호와 확인을 따로 묻는 서버
      const again = !!changeAns; // 새 비밀번호를 또 물음 = 앞에서 낸 것이 거절됨
      if (!ctx.askPwChange) return finish(prompts.map(() => '')); // 예약 실행 등: 물어볼 사람이 없음 → 실패
      clearTimeout(conn._readyTimeout); // 사람이 입력하는 동안 접속 시간 초과(20초)로 끊기지 않게
      const text = [name, instructions, ...prompts.map((p) => p.prompt)].filter(Boolean).join('\n');
      ctx.askPwChange({ profile, text, kind: 'kbd', current: pw, again }).then((ans) => {
        if (!ans || !ans.next) { done({ error: new Error((ans && ans.error) || '인증 실패: 서버가 비밀번호 변경을 요구했지만 취소했습니다.') }); return finish(prompts.map(() => '')); }
        changeAns = ans;
        gaveNew = asksNew;
        answer(ans);
      }, () => finish(prompts.map(() => '')));
    };

    // password 방식에서 서버가 SSH_MSG_USERAUTH_PASSWD_CHANGEREQ 로 변경을 요구하는 경우
    conn.on('change password', (prompt, change) => {
      if (!ctx.askPwChange || !current) { done({ error: new Error('인증 실패: 서버가 비밀번호 변경을 요구합니다. (' + (prompt || '') + ')') }); return; }
      clearTimeout(conn._readyTimeout);
      ctx.askPwChange({ profile, text: prompt || 'Password change requested', kind: 'passwd-req', current: current.password, again: !!changeAns }).then((ans) => {
        if (!ans || !ans.next) { done({ error: new Error((ans && ans.error) || '인증 실패: 서버가 비밀번호 변경을 요구했지만 취소했습니다.') }); return; }
        changeAns = ans;
        conn.config.username = profile.username || '';
        conn.config.password = ans.current || current.password; // ssh2 가 이 값을 예전 비밀번호로 보낸다
        change(ans.next);
      }, () => done({ error: new Error('인증 실패') }));
    });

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
          return cb({ type: 'keyboard-interactive', username: user, prompt: kbd(current.password) });
        }
        if (idx >= cands.length) return cb(false);
        current = cands[idx++];
        const pw = current.password;
        if (allows('password')) { lastType = 'password'; return cb({ type: 'password', username: user, password: pw }); }
        if (allows('keyboard-interactive')) {
          lastType = 'keyboard-interactive';
          return cb({ type: 'keyboard-interactive', username: user, prompt: kbd(pw) });
        }
        return cb(false);
      },
    };

    conn.on('ready', () => done({ conn, candidate: current, changed: changeAns }));
    conn.on('error', (err) => done({ error: humanizeSshError(err) }));
    conn.on('close', () => done({ error: new Error('연결이 닫혔습니다.') }));
    try { conn.connect(cfg); } catch (e) { done({ error: e }); }
  });
}

/** 서버 주소·포트에 닿는지만 본다 (로그인하지 않음). 닿지 않으면 접속할 때와 같은 문구의 오류 */
function probe(host, port, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port: +port });
    const fail = (e) => { s.destroy(); reject(humanizeSshError(e)); };
    s.setTimeout(timeoutMs, () => fail(new Error(`ETIMEDOUT ${host}:${port}`)));
    // 주소가 여러 개(IPv4·IPv6)인 이름은 메시지가 비고 code 만 온다
    s.once('error', (e) => fail(e.message ? e : new Error(`${e.code || '연결 실패'} ${host}:${port}`)));
    s.once('connect', () => { s.destroy(); resolve(true); });
  });
}

function humanizeSshError(err) {
  const m = String(err && err.message || err);
  if (err && err.level === 'client-authentication') return new Error('인증 실패: 서버가 로그인을 거부했습니다.');
  if (/Too many authentication|MaxAuthTries/i.test(m)) return new Error('인증 실패: 시도 횟수 초과로 서버가 연결을 끊었습니다.');
  if (/ECONNREFUSED/.test(m)) return new Error('연결 거부됨 (주소/포트 확인): ' + m);
  if (/ETIMEDOUT|Timed out/i.test(m)) return new Error('연결 시간 초과: ' + m);
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return new Error('서버 주소를 찾을 수 없습니다: ' + m);
  if (/EHOSTUNREACH|ENETUNREACH/.test(m)) return new Error('서버에 닿지 않습니다: ' + m);
  if (/ECONNRESET/.test(m)) return new Error('접속 중에 끊겼습니다: ' + m);
  if (/host key|Host denied/i.test(m)) return new Error('서버의 호스트 키를 확인하지 못해 접속하지 않았습니다.');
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
    this.pwText = '';
  }

  /** cwd: 재연결 때 돌아갈 폴더 (끊기기 전 위치) */
  async open(ctx, cols, rows, cwd) {
    this.conn = await connectSSH(this.profile, ctx);
    // 스크립트의 {password} 로 쓸 실제 로그인 비밀번호
    this.password = this.conn.authCandidate ? this.conn.authCandidate.password : (this.profile.password || '');
    this.conn.on('error', (e) => this.send('term:data', this.id, `\r\n\x1b[31m[오류] ${e.message}\x1b[0m\r\n`));
    await this.shell(cols, rows, cwd);
  }

  /** 다른 터미널(mate)의 연결로 셸만 하나 더. 서버가 한 연결에 셸을 하나만 허용하면 false */
  async openOn(mate, cols, rows, cwd) {
    this.password = mate.password;
    this.conn = hold(mate.conn);
    this.conn.setMaxListeners(0);
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('응답 없음')), 8000); });
    try { await Promise.race([this.shell(cols, rows, cwd), late]); return true; } catch (_) {
      this.closed = true;
      try { this.stream && this.stream.close(); } catch (_2) {}
      this.release();
      return false;
    } finally { clearTimeout(timer); }
  }

  async shell(cols, rows, cwd) {
    this.gone = () => this.onClosed('연결이 종료되었습니다.', 'lost');
    this.conn.on('close', this.gone);
    await new Promise((resolve, reject) => {
      this.conn.shell({ term: 'xterm-256color', cols: cols || 120, rows: rows || 32 }, (err, stream) => {
        if (err) {
          // 로그인은 됐지만 셸이 없는 계정: 연결을 남기지 않는다
          this.closed = true;
          this.release();
          return reject(new Error('이 계정으로는 셸을 열 수 없습니다: ' + err.message));
        }
        this.stream = stream;
        if (this.closed) { stream.close(); return reject(new Error('닫힘')); } // 너무 늦게 열림
        this.openedAt = Date.now(); // 첫 출력보다 먼저 (로그인 직후의 만료 안내를 놓치지 않게)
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
      else this.watchPw(s);
    }
  }

  /**
   * 비밀번호 관련 출력 감시:
   *  - 로그인 직후 "비밀번호가 만료되었습니다" → 화면에 변경 창을 띄우게 알림 (한 번만)
   *  - "N일 후 만료" 예고 → 툴바에 표시
   *  - 사용자가 직접 passwd 로 바꾼 뒤 성공 메시지 → 새 비밀번호를 목록에 넣을지 물어봄
   */
  watchPw(s) {
    this.pwText = (this.pwText + s).slice(-3000);
    const early = Date.now() - (this.openedAt || 0) < 30000;
    const plain = pwc.strip(this.pwText);
    if (early && !this.pwExpiredSent && pwc.P.expired.test(plain)) {
      this.pwExpiredSent = true;
      this.send('term:pwExpired', this.id, { text: plain.split(/\r\n|\r|\n/).filter((x) => x.trim()).slice(-6).join('\n') });
    }
    if (early && !this.pwWarnSent && !this.pwExpiredSent) {
      const d = pwc.warnDays(plain);
      if (d != null) { this.pwWarnSent = true; this.send('term:pwWarn', this.id, d); }
    }
    if (pwc.P.manualOk.test(plain)) {
      this.pwText = '';
      this.send('term:pwChanged', this.id);
    }
  }

  /** 이 셸에 떠 있는 passwd 대화(로그인 직후 강제 변경)에 자동 응답 */
  async changePassword({ current, next, more, onStatus }) {
    const ch = new pwc.PwChanger({ current, next, more, onStatus, write: (x) => this.write(x) });
    this.pwText = '';
    await this.runAutomation(ch);
    return ch.result;
  }

  /** 자동화 스크립트 실행 (Automation 인스턴스) */
  async runAutomation(auto) {
    if (this.automation) throw new Error('이미 스크립트가 실행 중입니다.');
    auto.tail = this.recent || '';
    auto.lastData = this.lastDataAt || 0;
    this.automation = auto;
    try { auto.result = await auto.run(); } finally { this.automation = null; }
    return auto.result;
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
    this.release();
  }

  /** 연결을 놓는다 (한 번만). 파일 화면이 같이 쓰고 있으면 연결은 남는다 */
  release() {
    if (this.released || !this.conn) return;
    this.released = true;
    if (this.gone) this.conn.removeListener('close', this.gone);
    letGo(this.conn);
  }

  close() {
    this.closed = true;
    if (this.automation) this.automation.stop(); // 탭을 닫았는데 배포가 혼자 이어지지 않게
    try { this.stream && this.stream.close(); } catch (_) {}
    this.release();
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

module.exports = { KnownHosts, probe, connectSSH, hold, letGo, TerminalSession, execOnce };
