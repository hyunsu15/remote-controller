'use strict';
/**
 * 여러 일을 몇 개씩 함께 한다. 하나가 실패하면 새로 시작하지 않고, 하던 것이 끝나면 처음 난 오류를 낸다.
 * 나중에 맡긴 것부터 한다: 폴더를 다 펼쳐 놓지 않고 하나씩 끝내 가며 내려가게.
 */
class Lanes {
  constructor(max, bytes = Infinity) { Object.assign(this, { max: max || 1, bytes, on: 0, size: 0, wait: [], err: null }); }

  /** size: 큰 파일을 여러 개 함께 붙잡지 않게 합친 크기도 제한할 때 */
  run(fn, size = 0) {
    return new Promise((resolve, reject) => { this.wait.push({ fn, size, resolve, reject }); this.next(); });
  }

  next() {
    while (this.wait.length) {
      if (this.err) { for (const x of this.wait.splice(0)) x.reject(this.err); return; }
      const x = this.wait[this.wait.length - 1];
      if (this.on && (this.on >= this.max || this.size + x.size > this.bytes)) return;
      this.wait.pop();
      this.on++; this.size += x.size;
      (async () => x.fn())().then(x.resolve, (e) => { this.err = this.err || e; x.reject(e); })
        .finally(() => { this.on--; this.size -= x.size; this.next(); });
    }
  }

  /** 맡긴 것이 모두 끝날 때까지. 실패가 있으면 처음 것을 던진다 */
  async all(list) {
    const r = await Promise.allSettled(list);
    if (this.err) throw this.err;
    const bad = r.find((x) => x.status === 'rejected');
    if (bad) throw bad.reason;
    return r.map((x) => x.value);
  }
}

module.exports = { Lanes };
