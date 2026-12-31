'use strict';
/**
 * 원격 로그 실시간 보기 (tail -F).
 * 따로 SSH 접속을 하나 열어 `tail -n N -F 파일` 을 실행하고 출력을 화면으로 보낸다.
 * exec 를 막아 둔 서버(SFTP 전용 계정 등)는 SFTP 로 파일 크기를 1초마다 보고 늘어난 만큼 읽는다.
 * 경로는 서버의 원래 바이트(raw, latin1 문자열)로 받는다 — 한글 이름이 EUC-KR 인 서버도 그대로 열리게.
 */
const enc = require('./encoding');
const { connectSSH } = require('./ssh');

const q = (raw) => "'" + String(raw).replace(/'/g, "'\\''") + "'";

class TailSession {
  /** opts: { lines: 처음에 보여 줄 줄 수, encoding: 'auto' | 인코딩 } */
  constructor(id, profile, rawPath, opts, send) {
    this.id = id;
    this.profile = profile;
    this.raw = rawPath;
    this.lines = Math.max(0, Math.min(100000, parseInt(opts.lines, 10) || 0));
    this.want = enc.isAuto(opts.encoding) ? profile.encoding : opts.encoding;
    this.encoding = enc.isAuto(this.want) ? null : enc.norm(this.want); // null: 줄마다 내용을 보고 정함
    this.send = send;
    this.stopped = false;
    this.mode = 'tail';
  }

  async start(ctx) {
    this.conn = await connectSSH(this.profile, ctx);
    this.conn.on('close', () => this.end('연결이 끊겼습니다.'));
    this.conn.on('error', () => {});
    try {
      await this.startExec();
    } catch (e) {
      // exec 를 못 쓰는 서버 → SFTP 로 지켜보기
      this.mode = 'poll';
      await this.startPoll();
    }
  }

  startExec() {
    const n = this.lines;
    const cmd = `tail -n ${n} -F ${q(this.raw)} 2>&1 || tail -n ${n} -f ${q(this.raw)} 2>&1`;
    return new Promise((resolve, reject) => {
      this.conn.exec(Buffer.from(cmd, 'latin1'), (err, stream) => {
        if (err) return reject(err);
        this.stream = stream;
        let got = false;
        stream.on('data', (d) => { got = true; this.push(d); });
        stream.stderr.on('data', (d) => { got = true; this.push(d); });
        stream.on('close', (code) => {
          if (this.stopped) return;
          // tail 이 없는 서버(127) 등: 아무것도 못 받았으면 SFTP 로 바꿔 계속
          if (!got && code === 127) {
            this.mode = 'poll';
            this.startPoll().catch((e) => this.end(e.message));
            return;
          }
          this.end(code ? `tail 이 끝났습니다 (종료 코드 ${code}).` : 'tail 이 끝났습니다.');
        });
        resolve();
      });
    });
  }

  sftp() {
    return new Promise((res, rej) => this.conn.sftp((e, s) => (e ? rej(e) : res(s))));
  }

  async startPoll() {
    const sftp = await this.sftp();
    this.sftpCh = sftp;
    const stat = () => new Promise((res, rej) => sftp.stat(this.raw, (e, st) => (e ? rej(e) : res(st))));
    const readRange = (start, len) => new Promise((res, rej) => {
      sftp.open(this.raw, 'r', (e, h) => {
        if (e) return rej(e);
        const buf = Buffer.alloc(len);
        let got = 0;
        const next = () => {
          if (got >= len) return sftp.close(h, () => res(buf));
          sftp.read(h, buf, got, Math.min(32768, len - got), start + got, (e2, n) => {
            if (e2) return sftp.close(h, () => rej(e2));
            if (!n) return sftp.close(h, () => res(buf.subarray(0, got)));
            got += n;
            next();
          });
        };
        next();
      });
    });
    const st = await stat();
    let pos = st.size;
    this.info('이 서버는 명령 실행(tail)을 쓸 수 없어 1초마다 파일 크기를 확인합니다.');
    if (this.lines && st.size) {
      // 끝에서 대략 줄 수만큼 읽고 마지막 N 줄만
      const len = Math.min(st.size, Math.max(65536, this.lines * 300));
      const buf = await readRange(st.size - len, len);
      let parts = buf.toString('latin1').split('\n');
      if (parts[parts.length - 1] === '') parts.pop();
      if (len < st.size) parts.shift(); // 잘린 첫 줄
      parts = parts.slice(-this.lines);
      this.push(Buffer.from(parts.join('\n') + (parts.length ? '\n' : ''), 'latin1'));
    }
    const tick = async () => {
      if (this.stopped) return;
      try {
        const s = await stat();
        if (s.size < pos) { this.info('파일이 줄어들었습니다 (로그 교체/비움). 처음부터 다시 읽습니다.'); pos = 0; }
        while (s.size > pos && !this.stopped) {
          const len = Math.min(s.size - pos, 1024 * 1024);
          const b = await readRange(pos, len);
          if (!b.length) break;
          pos += b.length;
          this.push(b);
        }
      } catch (e) {
        if (!this.stopped) this.info('파일을 읽을 수 없습니다: ' + e.message);
      }
      if (!this.stopped) this.timer = setTimeout(tick, 1000);
    };
    this.timer = setTimeout(tick, 1000);
  }

  /** 받은 바이트 → 글자. 인코딩이 '자동'이면 줄마다 판단한다 (한 로그에 UTF-8 과 EUC-KR 이 섞일 수 있다) */
  push(buf) {
    if (this.stopped) return;
    if (this.encoding) {
      if (!this.dec) this.dec = enc.streamDecoder(this.encoding);
      const s = this.dec.write(buf);
      if (s) this.emit(s);
      return;
    }
    if (!this.dec) this.dec = new enc.LineDecoder();
    this.put(this.dec.write(buf));
    // 줄바꿈이 오지 않은 한글 줄: 잠깐 기다렸다가 온 데까지 보인다
    clearTimeout(this.restTimer);
    if (this.dec.buf.length > 65536) this.put(this.dec.rest());
    else if (this.dec.buf.length) this.restTimer = setTimeout(() => this.put(this.dec.rest()), 500);
  }
  put(s) {
    if (this.dec.seen && this.dec.seen !== this.told) { this.told = this.dec.seen; this.send('tail:encoding', this.id, this.told); }
    if (s) this.emit(s);
  }
  /** 기다리던 것까지 모두 */
  drain() { clearTimeout(this.restTimer); if (this.dec && this.dec.rest) this.put(this.dec.rest(true)); this.flush(); }

  /** 빠르게 쌓이는 로그는 잠깐(80ms) 모아 한 번에 보낸다. 쉬다가 처음 온 줄은 바로 */
  emit(s) {
    this.held = (this.held || '') + s;
    const wait = 80 - (Date.now() - (this.sentAt || 0));
    if (wait <= 0 || this.held.length > 256 * 1024) this.flush();
    else if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), wait);
  }
  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.held) return;
    const s = this.held;
    this.held = '';
    this.sentAt = Date.now();
    this.send('tail:data', this.id, s);
  }
  info(msg) { this.drain(); this.send('tail:info', this.id, msg); }

  end(msg) {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.drain();
    this.send('tail:end', this.id, msg || '');
    this.close();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.flushTimer);
    clearTimeout(this.restTimer);
    this.close();
  }

  close() {
    try { if (this.stream) this.stream.close(); } catch (_) {}
    try { if (this.conn) this.conn.end(); } catch (_) {}
  }
}

module.exports = { TailSession };
