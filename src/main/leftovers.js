'use strict';
/**
 * 서버에 만드는 임시 파일·폴더(내 PC 에 받던 것도)를 적어 두었다가, 연결이 끊기거나 앱이 꺼져 지우지 못한 것을 그 서버에 다시 연결될 때 지운다.
 * 우리가 만든 이름(.rm-arc- 압축, .rm-up- 올리기, .rm-copy- 복사, .rm-down- 내 PC 에 받기)이 아니면 적지도 지우지도 않는다
 */
const fs = require('fs');
const { serverKey } = require('./editor');
const OURS = /(^|[\\/])\.?rm-(arc|up|copy|down)-[a-z0-9]+$/, DAYS = 60;
/** 내 PC: 앱을 켤 때 지난번에 남은 것을 지운다 */
const PC = { profile: { protocol: 'pc', host: 'pc', port: 0, username: '' }, toRaw: (p) => p, remember() {}, discard: (p) => fs.promises.rm(p, { force: true }) };

class Leftovers {
  constructor(file) {
    this.file = file; this.items = [];
    this.live = new Set(); // 지금 쓰고 있는 것: 다른 탭이 연결되어도 지우지 않는다
    try { this.items = JSON.parse(fs.readFileSync(file, 'utf8')).filter((x) => x && OURS.test(x.path) && Date.now() - x.at < DAYS * 864e5); } catch (_) { /* 처음이거나 깨짐: 남은 것을 모를 뿐이다 */ }
  }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.items)); } catch (_) { /* 다음에 또 적는다 */ } }
  /** 만들기 전에 */
  begin(f, p) {
    if (!OURS.test(p) || !f.profile) return;
    const server = serverKey(f.profile);
    this.live.add(server + '|' + p);
    if (this.items.some((x) => x.server === server && x.path === p)) return;
    this.items.push({ server, path: p, raw: f.toRaw(p), at: Date.now() }); this.save();
  }
  /** 다 썼을 때. gone: 서버에 남지 않은 것이 확실함 */
  end(f, p, gone) {
    if (!f.profile) return;
    const server = serverKey(f.profile), n = this.items.length;
    this.live.delete(server + '|' + p);
    if (!gone) return;
    this.items = this.items.filter((x) => x.server !== server || x.path !== p);
    if (this.items.length !== n) this.save();
  }
  /** 다시 연결된 서버에 남은 것을 지운다. inUse(경로): 이어서 쓰려고 두는 것. 반환: 지운 경로들 */
  async clean(f, inUse = () => false) {
    const server = serverKey(f.profile), out = [];
    for (const x of this.items.filter((y) => y.server === server && !this.live.has(server + '|' + y.path) && !inUse(y.path))) {
      f.remember(x.path, x.raw);
      try { await f.discard(x.path); } catch (_) { if (f.closed) return out; continue; } // 다음에 연결할 때 다시
      this.end(f, x.path, true); out.push(x.path);
    }
    return out;
  }
}
module.exports = { Leftovers, PC };
