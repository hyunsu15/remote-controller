'use strict';
/**
 * 화면에 보이는 내 PC 폴더가 바뀌면 새 목록을 보낸다.
 * fs.watch 를 쓰지 않는다: 폴더를 붙잡고 있어 탐색기에서 상위 폴더의 이름을 바꿀 수 없고, USB 를 뺄 수도 없게 된다.
 * 대신 폴더의 수정 시각만 1초마다 본다 (한 번에 0.02ms). 파일이 생기거나 없어지거나 이름이 바뀌면 이 시각이 달라진다.
 * 안에서 커지기만 하는 파일은 시각으로 알 수 없어, 바뀌고 있는 동안에는 매번, 아니면 가끔 목록까지 읽어 견준다.
 */
const TICK = 1000;
const FULL = 5000;        // 시각이 그대로여도 목록을 읽어 보는 간격
const SLOWEST = 30000;    // 읽는 데 오래 걸리는 폴더(파일이 아주 많거나 네트워크)는 여기까지 뜸하게

const signature = (list) => list.map((e) => `${e.name}|${e.isDir ? 'd' : e.size}|${e.mtime}`).join('\n');

class LocalWatch {
  /** list(폴더) → 항목들, mtime(폴더) → 수정 시각, tell(폴더, 항목들) */
  constructor({ list, mtime, tell, now = Date.now, tick = TICK }) {
    Object.assign(this, { list, mtime, tell, now, tick });
    this.dirs = new Map();
    this.timer = null;
  }

  /** 지켜볼 폴더를 통째로 바꾼다. again: 화면이 이제 막 보여 주기 시작한 것 → 달라진 것이 없어도 한 번 보낸다 */
  set(dirs, again = []) {
    for (const d of [...this.dirs.keys()]) if (!dirs.includes(d)) this.dirs.delete(d);
    for (const d of dirs) if (!this.dirs.has(d)) this.dirs.set(d, { sig: null, at: null, full: 0, next: 0, hot: 0, send: true });
    for (const d of again) if (this.dirs.has(d)) Object.assign(this.dirs.get(d), { send: true, next: 0 });
    if (this.dirs.size && !this.timer) this.timer = setInterval(() => this.look(), this.tick);
    if (!this.dirs.size) this.stop();
  }
  stop() { clearInterval(this.timer); this.timer = null; this.dirs.clear(); }

  look() { return Promise.all([...this.dirs].map(([dir, w]) => this.one(dir, w))); }

  async one(dir, w) {
    const t = this.now();
    if (w.busy || t < w.next) return;
    w.busy = true;
    try {
      const at = await this.mtime(dir);
      if (!w.send && at === w.at && !w.hot && t - w.full < Math.max(FULL, (w.took || 0) * 100)) return;
      const list = await this.list(dir), sig = signature(list), changed = sig !== w.sig;
      const end = this.now(), last = end - t;
      // 컴퓨터가 바빠 한 번 느렸던 것으로 오래 쉬지 않는다: 두 번 이어서 느려야 느린 폴더 (압축을 푸는 동안이 바로 바쁠 때다)
      const took = w.last === undefined ? Math.min(last, 100) : Math.min(last, w.last);
      Object.assign(w, { at, full: end, last, took, next: end + Math.min(SLOWEST, took * 20), hot: changed && w.sig !== null ? 3 : Math.max(0, w.hot - 1) });
      if (this.dirs.get(dir) !== w || !(changed || w.send)) return; // 읽는 사이에 다른 폴더로 갔다
      w.sig = sig; w.send = false;
      this.tell(dir, list);
    } catch (_) { w.next = this.now() + FULL; w.at = null; } // 지워졌거나 연결이 끊긴 폴더: 뜸하게 다시 본다
    finally { w.busy = false; }
  }
}

module.exports = { LocalWatch };
