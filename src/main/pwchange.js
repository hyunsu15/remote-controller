'use strict';
/**
 * 서버 비밀번호 변경 (passwd 대화 자동 응답).
 *  - 로그인 직후 서버가 "비밀번호가 만료되었습니다. 지금 바꾸세요" 하며 셸에서 passwd 를 띄우는 경우
 *  - keyboard-interactive 인증 중에 새 비밀번호를 묻는 경우
 *  - 사용자가 직접 "비밀번호 변경"을 고른 경우 (보이지 않는 셸 채널에서 passwd 실행)
 * 현재 비밀번호 / 새 비밀번호 / 다시 입력 프롬프트에 답하고, 성공·실패 메시지로 결과를 판단한다.
 */
const enc = require('./encoding');

const P = {
  // 로그인할 때 서버가 비밀번호 변경을 요구
  expired: /(password (has )?expired|your password will expire today|must change your password|required to change your password|password change required|비밀번호.{0,12}만료되었|암호.{0,12}만료되었|(비밀번호|암호)를?\s*(지금\s*)?(변경|바꿔|바꾸)(해야|셔야|야))/i,
  // 며칠 뒤 만료 예고
  warn: /(?:password (?:will )?expires? in|password will expire within)\s*(\d+)\s*day|(?:비밀번호|암호)[^\n]{0,30}?(\d+)\s*일\s*(?:후|뒤|이내|남)[^\n]{0,15}만료|만료(?:일)?까지\s*(\d+)\s*일/i,
  // 프롬프트 (줄 끝)
  current: /((\(current\)|current|old|existing)\s*(unix\s*|ldap\s*|kerberos\s*|login\s*)?password|현재\s*(비밀번호|암호)|기존\s*(비밀번호|암호)|이전\s*(비밀번호|암호))[^\n:：]*[:：]\s*$/i,
  retype: /((retype|re-enter|reenter|confirm|repeat|verify)[^\n:：]*password|password[^\n:：]*(again|확인)|new password \(again\)|(비밀번호|암호)\s*(다시|재입력|확인)|다시\s*입력)[^\n:：]*[:：]\s*$/i,
  newpw: /(new\s*(unix\s*|ldap\s*|kerberos\s*)?password|새\s*(비밀번호|암호)|신규\s*(비밀번호|암호))[^\n:：]*[:：]\s*$/i,
  plain: /(password|passcode|비밀번호|암호)[^\n:：]{0,40}[:：]\s*$/i,
  success: /(all authentication tokens updated successfully|password (was )?(updated|changed) successfully|passwd: password updated|password changed\.?\s*$|passwd: 모든 인증 토큰|(비밀번호|암호)가?\s*(성공적으로\s*)?(변경|갱신|바뀌)(되었|었|됐))/im,
  fail: /(BAD PASSWORD|authentication token manipulation error|password unchanged|passwords? do(es)? not match|don't match|do not match|is too (short|simple|similar)|too similar|dictionary|palindrome|already used|been used|reuse|have exhausted|maximum number of retries|Authentication failure|permission denied|일치하지 않|너무 (짧|단순|비슷)|사전에|이미 사용|변경하지 못|실패)/i,
  // 사용자가 직접 passwd 로 바꾼 뒤 성공 (우리가 모르는 새 비밀번호)
  manualOk: /(all authentication tokens updated successfully|password updated successfully|passwd: password updated|(비밀번호|암호)가 (성공적으로 )?(변경|갱신)되었습니다)/i,
};

const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -\/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b./g;
const strip = (s) => String(s || '').replace(ANSI, '').replace(/\x07/g, '');
const lastLine = (s) => strip(s).split(/\r\n|\r|\n/).pop();

/** 프롬프트 한 줄의 종류: current | new | retype | password | null */
function classifyPrompt(line) {
  const l = String(line || '').replace(/\s+$/, ' ');
  if (P.retype.test(l)) return 'retype';
  if (P.current.test(l)) return 'current';
  if (P.newpw.test(l)) return 'new';
  if (P.plain.test(l)) return 'password';
  return null;
}

/** keyboard-interactive 의 프롬프트 묶음이 비밀번호 변경인지 */
function isChangeRound(name, instructions, prompts) {
  const kinds = (prompts || []).map((p) => classifyPrompt(p.prompt));
  if (kinds.some((k) => k === 'new' || k === 'retype')) return true;
  return P.expired.test([name, instructions, ...(prompts || []).map((p) => p.prompt)].filter(Boolean).join('\n'));
}

/** 만료 예고 문구에서 남은 날 */
function warnDays(text) {
  const m = P.warn.exec(strip(text));
  if (!m) return null;
  const n = parseInt(m[1] || m[2] || m[3], 10);
  return isNaN(n) ? null : n;
}

/**
 * passwd 대화 자동 응답기. TerminalSession 의 automation 자리에 들어가거나(feed),
 * 따로 연 셸 채널에서 쓴다.
 * opts: { current, next, more?(거절된 까닭) → 이어서 써 볼 새 비밀번호 | null, write(str), onStatus?(msg), kick?(): 처음에 실행할 명령 (passwd), timeoutMs }
 * run() → { result: 'ok'|'fail'|'unknown', message, stage: 'current'(새 비밀번호를 묻기 전) | 'new' }
 */
class PwChanger {
  constructor(opts) {
    this.o = opts;
    this.buf = '';     // 마지막으로 답한 뒤의 출력 (프롬프트 찾기)
    this.after = '';   // 처음 답한 뒤의 출력 전부 (성공/실패 판단)
    this.tail = '';    // runAutomation 이 넣어 주는, 시작 전에 이미 떠 있던 출력
    this.n = { current: 0, new: 0, retype: 0 };
    this.answered = 0;
    this.done = false;
  }

  run() {
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.timer = setTimeout(() => this.finish('unknown', '서버 응답이 없습니다 (시간 초과). 변경되었는지 확인이 필요합니다.', true), this.o.timeoutMs || 45000);
      // 이미 떠 있는 프롬프트(예: 로그인하자마자 "Current password:")부터 처리
      if (this.tail) { this.buf = this.tail; this.tail = ''; this.step(); }
      if (this.o.kick) {
        this.kickTimer = setTimeout(() => {
          if (!this.done && !this.answered && !classifyPrompt(lastLine(this.buf))) this.o.kick();
        }, this.o.kickDelay || 700);
      }
    });
  }

  feed(s) {
    if (this.done || !s) return;
    this.buf = (this.buf + s).slice(-4000);
    if (this.answered) this.after = (this.after + s).slice(-8000);
    this.step();
  }

  say(s) { try { this.o.write(s + '\r'); } catch (_) {} }

  step() {
    if (this.done) return;
    const after = strip(this.after);
    if (this.answered && P.success.test(after)) return this.finish('ok', '');
    const line = lastLine(this.buf);
    const kind = classifyPrompt(line);
    if (kind) {
      clearTimeout(this.failTimer);
      this.failTimer = null;
    }
    if (kind === 'current' || (kind === 'password' && !this.answered)) {
      if (this.n.current >= 1) return this.abort('현재 비밀번호가 맞지 않습니다.');
      this.n.current++;
      this.answer(this.o.current, '현재 비밀번호 입력');
    } else if (kind === 'retype' || (kind === 'password' && this.n.new > 0)) {
      if (this.n.retype >= this.n.new) return this.abort(this.reason() || '새 비밀번호를 다시 입력하라는 요청이 반복됩니다.');
      this.n.retype++;
      this.answer(this.o.next, '새 비밀번호 확인 입력');
    } else if (kind === 'new') {
      // 새 비밀번호를 또 물음 = 앞에서 낸 것이 거절됨 (너무 짧음, 예전 것과 같음 등)
      if (this.n.new >= 1) {
        const why = this.reason() || '서버가 새 비밀번호를 받아들이지 않았습니다.';
        const next = this.o.more && this.o.more(why); // 다른 것이 있으면 그것으로
        if (!next) return this.abort(why);
        this.o.next = next; this.n.new = this.n.retype = 0; this.after = '';
      }
      this.n.new++;
      this.answer(this.o.next, '새 비밀번호 입력');
    } else if (this.answered && P.fail.test(after) && !this.failTimer) {
      // 실패 문구 뒤에 다른 프롬프트가 오면(예: root 의 BAD PASSWORD 경고 후 Retype) 계속, 아니면 실패
      this.failTimer = setTimeout(() => { this.failTimer = null; if (!this.done) this.finish('fail', this.reason() || '변경하지 못했습니다.'); }, 1500);
    }
  }

  answer(value, what) {
    this.answered++;
    this.buf = '';
    if (this.o.onStatus) { try { this.o.onStatus(what); } catch (_) {} }
    this.say(value);
  }

  /** 서버가 보여 준 실패 이유 (프롬프트·빈 줄 제외, 마지막 몇 줄) */
  reason() {
    const lines = strip(this.after).split(/\r\n|\r|\n/).map((x) => x.trim()).filter((x) => x && !classifyPrompt(x) && !/^changing password/i.test(x));
    const bad = lines.filter((x) => P.fail.test(x));
    return (bad.length ? bad : lines).slice(-3).join('\n');
  }

  /** passwd 를 Ctrl+C 로 멈추고 실패 */
  abort(msg) {
    try { this.o.write('\x03'); } catch (_) {}
    this.finish('fail', msg);
  }

  finish(result, message, interrupt) {
    if (this.done) return;
    if (interrupt) { try { this.o.write('\x03'); } catch (_) {} }
    this.done = true;
    clearTimeout(this.timer); clearTimeout(this.failTimer); clearTimeout(this.kickTimer);
    this.resolve({ result, message: message || '', stage: this.n.new ? 'new' : 'current' });
  }

  /** 연결이 끊김 (강제 변경 뒤 서버가 끊는 경우가 많다) */
  stop() {
    if (this.done) return;
    const after = strip(this.after);
    if (this.answered && P.success.test(after)) return this.finish('ok', '');
    if (this.answered && P.fail.test(after)) return this.finish('fail', this.reason());
    this.finish(this.answered ? 'unknown' : 'fail', this.answered
      ? '변경 도중 연결이 끊겼습니다. 다시 연결할 때 새 비밀번호를 먼저 시도해 확인합니다.'
      : '변경을 시작하기 전에 연결이 끊겼습니다.');
  }
}

/**
 * 이미 연결된 SSH(conn)에서 보이지 않는 셸을 하나 더 열어 passwd 실행.
 * 메시지가 영어로 나오도록 LC_ALL=C 로 실행한다.
 */
function changeOnConn(conn, { current, next, more, encoding, onStatus, timeoutMs }) {
  const e = enc.isAuto(encoding) ? 'utf8' : enc.norm(encoding);
  return new Promise((resolve, reject) => {
    conn.shell({ term: 'vt100', cols: 200, rows: 40 }, (err, stream) => {
      if (err) return reject(err);
      const dec = enc.streamDecoder(e);
      const ch = new PwChanger({
        current, next, more, onStatus, timeoutMs,
        write: (s) => stream.write(enc.encode(s, e)),
        kick: () => stream.write('env LC_ALL=C LANG=C passwd\r'),
      });
      const onData = (d) => ch.feed(dec.write(d));
      stream.on('data', onData);
      stream.stderr.on('data', onData);
      stream.on('close', () => ch.stop());
      ch.run().then((r) => {
        try { stream.write('exit\r'); } catch (_) {}
        setTimeout(() => { try { stream.close(); } catch (_) {} }, 300);
        resolve(r);
      });
    });
  });
}

module.exports = { P, PwChanger, classifyPrompt, isChangeRound, warnDays, changeOnConn, strip };
