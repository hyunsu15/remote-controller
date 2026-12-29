'use strict';
/**
 * SFTP 파일을 앞에서부터 차례로 읽고 쓰는 스트림. 조각 하나의 답을 기다렸다가 다음 것을 요청하지 않고
 * 여러 조각을 함께 요청해, 멀리 있는 서버에서도 처음부터 받을 때(fastGet)만큼 빠르다. 내보내는 순서는 늘 앞에서부터.
 * call(sftp, 메서드, ...인수): 채널이 끊기면 기다리던 요청이 오류로 끝나는 호출 (remotefs.js 의 sftpCall)
 */
const { Readable, Writable } = require('stream');

const CHUNK = 32 * 1024;
const AHEAD = 64; // 함께 요청하는 조각 수 (OpenSSH 의 sftp 와 같다). 쓰다가 끊기면 끝의 이만큼(2MB)에는 빠진 곳이 있을 수 있어, 이어받기 전에 견준다 (transfer.js TAIL)
const EOF = 1;

/** start 부터 end(그 앞)까지. size: 알고 있는 파일 크기 (끝을 넘겨 요청하지 않으려고. 틀려도 된다) */
async function* readAhead(call, sftp, raw, { start = 0, end = Infinity, size } = {}) {
  const h = await call(sftp, 'open', raw, 'r');
  const q = [];
  let at = start, win = size == null && end === Infinity ? 2 : AHEAD;
  const until = size == null ? end : Math.min(end, Math.max(size, start) + 1); // 한 바이트 더: 그사이 커졌는지
  /** 한 조각을 꽉 채운다. 짧게 오면 나머지를 다시 요청하고, 덜 찼으면 거기가 파일 끝 */
  const piece = async (pos, len) => {
    const buf = Buffer.allocUnsafe(len);
    let n = 0;
    while (n < len) {
      let got;
      try { got = await call(sftp, 'read', h, buf, n, len - n, pos + n); } catch (e) { if (e.code === EOF) break; throw e; }
      if (!got) break;
      n += got;
    }
    return buf.subarray(0, n);
  };
  try {
    for (;;) {
      // 아는 크기까지는 함께, 그 뒤(파일이 커지는 중)는 하나씩
      while (q.length < win && at < end && (at < until || !q.length)) {
        const len = Math.min(CHUNK, end - at, at < size ? size - at : CHUNK), p = piece(at, len); // 아는 끝에서 끊어, 끝인지 묻는 것도 함께 보낸다
        p.catch(() => {});
        q.push([p, len]); at += len;
      }
      if (!q.length) return;
      const [p, len] = q.shift(), buf = await p;
      if (buf.length) yield buf;
      if (buf.length < len) return;
      win = Math.min(AHEAD, win * 2);
    }
  } finally {
    Promise.allSettled(q.map((x) => x[0])).then(() => call(sftp, 'close', h)).catch(() => {}); // 닫혔다는 답은 기다리지 않는다
  }
}

const readStream = (call, sftp, raw, opts) => Readable.from(readAhead(call, sftp, raw, opts), { objectMode: false, highWaterMark: CHUNK });

async function readBytes(call, sftp, raw, start, len) {
  const out = [];
  for await (const b of readAhead(call, sftp, raw, { start, end: start + len })) out.push(b);
  return Buffer.concat(out);
}

/** 파일을 통째로. size 는 목록에서 본 크기: 그사이 커졌거나 줄었어도 지금 있는 만큼 읽는다 */
async function readWhole(call, sftp, raw, size) {
  const out = [];
  for await (const b of readAhead(call, sftp, raw, { size })) out.push(b);
  return Buffer.concat(out);
}

/** 앞에서부터 이어 쓴다. finish 는 서버가 모두 받고 파일을 닫은 뒤에 온다 */
class WriteAhead extends Writable {
  constructor(call, sftp, raw, { flags = 'w', start = 0 } = {}) {
    super({ highWaterMark: CHUNK });
    Object.assign(this, { call, sftp, raw, openFlags: flags, at: start, sent: new Set(), bad: null, h: null });
  }
  _construct(cb) { this.call(this.sftp, 'open', this.raw, this.openFlags).then((h) => { this.h = h; cb(); }, cb); }
  _write(b, _enc, cb) { this.push(b).then(() => cb(), cb); }
  async push(b) {
    for (let i = 0; i < b.length; i += CHUNK) {
      while (this.sent.size >= AHEAD) await this.sent.values().next().value; // 가장 오래된 것부터: 빠진 곳이 끝에서 멀리 남지 않게
      if (this.bad) throw this.bad;
      const len = Math.min(CHUNK, b.length - i);
      const p = this.call(this.sftp, 'write', this.h, b, i, len, this.at).catch((e) => { this.bad = this.bad || e; }).then(() => { this.sent.delete(p); });
      this.at += len;
      this.sent.add(p);
    }
  }
  _final(cb) {
    (async () => {
      await Promise.all(this.sent);
      if (this.bad) throw this.bad;
      const h = this.h; this.h = null;
      await this.call(this.sftp, 'close', h);
    })().then(() => cb(), cb);
  }
  _destroy(err, cb) {
    const h = this.h; this.h = null;
    if (h) Promise.all(this.sent).then(() => this.call(this.sftp, 'close', h)).catch(() => {});
    cb(err);
  }
}

/**
 * 폴더 안 이름 모두. 서버는 100개쯤씩 나눠 주므로 다음 묶음들을 미리 요청한다.
 * few: 두 개가 넘는지만 알면 될 때, 넘으면 거기서 그만 읽는다
 */
async function readNames(call, sftp, raw, few) {
  const h = await call(sftp, 'opendir', raw);
  const out = [], q = [];
  const ask = () => q.push(call(sftp, 'readdir', h).then((list) => ({ list }), (err) => ({ err })));
  const add = (x) => { if (x.list) for (const e of x.list) if (e.filename !== '.' && e.filename !== '..') out.push(e); };
  try {
    for (let win = 2; ; win = Math.min(16, win * 2)) {
      while (q.length < win) ask();
      const x = await q.shift();
      if (x.err) {
        if (x.err.code !== EOF) throw x.err;
        for (const y of await Promise.all(q.splice(0))) add(y); // 답이 뒤바뀌어 끝이 먼저 온 서버라도 빠뜨리지 않게
        return out;
      }
      add(x);
      if (few && out.length > 1) return out;
    }
  } finally {
    Promise.all(q).then(() => call(sftp, 'close', h)).catch(() => {});
  }
}

module.exports = { readAhead, readStream, readBytes, readWhole, readNames, WriteAhead, CHUNK, AHEAD };
