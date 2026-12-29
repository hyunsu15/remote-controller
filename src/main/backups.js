'use strict';
/**
 * 서버 파일 되돌리기: 앱이 서버 파일을 덮어쓰거나 지우기 직전에 이전 내용을 내 PC 에 보관한다.
 * - 보관 기간(기본 30일)이 지나면 지운다. 끄면 새로 보관하지 않고, 이미 보관한 것은 기간까지 남긴다.
 * - 설정 파일에는 비밀번호가 들어 있기 쉬워 내용은 AES-256-GCM 으로 암호화한다. 열쇠는 seal(DPAPI 등)로 잠가 둔다.
 * - 배포처럼 되돌리기가 꼭 있어야 하는 곳은 force 로 부른다 (꺼져 있거나 큰 파일이어도 보관).
 * - 목록은 index.json(전체) + index.log(그 뒤에 더한 것, 한 줄에 하나). 폴더 동기화로 수천 개를 덮어써도 매번 전체를 다시 쓰지 않게.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { serverKey } = require('./editor');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30;
const MAX_SIZE = 100 * 1024 * 1024;
const SMALL = 1024 * 1024;
const posix = path.posix;

/** 서버에 폴더를 만든다. 상위 폴더가 없으면 그것부터 */
async function mkdirs(f, dir) {
  try { await f.xmkdir(dir); } catch (e) {
    const up = posix.dirname(dir);
    if (up === dir || f.closed) throw e;
    await mkdirs(f, up);
    await f.xmkdir(dir);
  }
}

class BackupStore {
  /** opts: { dir, seal(str) → str, unseal(str) → str, now?() } */
  constructor(opts) {
    this.dir = opts.dir;
    this.seal = opts.seal;
    this.unseal = opts.unseal;
    this.now = opts.now || Date.now;
    this.indexFile = path.join(this.dir, 'index.json');
    this.logFile = path.join(this.dir, 'index.log');
    this.busy = new Set(); // 지금 쓰고 있는 임시 파일 (정리할 때 건드리지 않게)
    this.data = { version: 1, gen: 0, enabled: true, keepDays: KEEP_DAYS, maxSize: MAX_SIZE, key: '', items: [] };
    this.load();
  }

  load() {
    try {
      const d = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      this.data = { ...this.data, ...d, items: Array.isArray(d.items) ? d.items : [] };
    } catch (e) {
      if (e.code === 'ENOENT') return;
      try { fs.copyFileSync(this.indexFile, this.indexFile + '.broken-' + Date.now()); } catch (_) {}
      return;
    }
    let text = '';
    try { text = fs.readFileSync(this.logFile, 'utf8'); } catch (_) { return; }
    const have = new Set(this.data.items.map((x) => x.id)), more = [];
    for (const line of text.split('\n')) {
      let x;
      try { x = JSON.parse(line); } catch (_) { continue; } // 쓰다가 꺼진 줄
      // gen 이 다르면 index.json 을 새로 쓴 뒤 지우지 못하고 남은 기록: 지운 항목이 되살아나지 않게 무시한다
      if (x.gen === this.data.gen && !have.has(x.item.id)) { have.add(x.item.id); more.push(x.item); }
    }
    this.data.items = more.reverse().concat(this.data.items);
    try { this.persist(); } catch (_) {}
  }

  /** 목록 전체를 새로 쓰고, 덧붙인 기록은 비운다 */
  persist() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.indexFile + '.tmp', gen = (this.data.gen || 0) + 1;
    fs.writeFileSync(tmp, JSON.stringify({ ...this.data, gen }), 'utf8');
    fs.renameSync(tmp, this.indexFile);
    this.data.gen = gen;
    try { fs.unlinkSync(this.logFile); } catch (_) {}
  }

  /** 항목 하나 더하기: 한 줄만 덧붙인다 */
  add(item) {
    fs.appendFileSync(this.logFile, JSON.stringify({ gen: this.data.gen, item }) + '\n', 'utf8');
    this.data.items.unshift(item);
  }

  /* ---------------- 설정 ---------------- */
  settings() {
    const { enabled, keepDays, maxSize, items } = this.data;
    return { enabled, keepDays, maxSize, count: items.length, bytes: items.reduce((n, x) => n + x.size, 0), dir: this.dir };
  }

  setSettings(s) {
    if (s.enabled !== undefined) this.data.enabled = !!s.enabled;
    this.persist();
    return this.settings();
  }

  /* ---------------- 암호화 ---------------- */
  key() {
    if (!this._key) {
      if (this.data.key) {
        const k = Buffer.from(this.unseal(this.data.key) || '', 'base64');
        // 열쇠를 못 풀면 새로 만들지 않는다: 새 열쇠로 바꾸면 예전 백업을 영영 못 연다
        if (k.length !== 32) throw new Error('백업을 여는 열쇠를 읽지 못했습니다. 백업을 만든 사용자 계정에서만 열 수 있습니다.');
        this._key = k;
      } else {
        const k = crypto.randomBytes(32);
        this.data.key = this.seal(k.toString('base64'));
        this._key = k;
        this.persist();
      }
    }
    return this._key;
  }

  blob(id) { return path.join(this.dir, id + '.bin'); }
  /** 암호화하지 않은 내용이 잠시 놓이는 곳. 모든 프로그램이 쓰는 임시 폴더 대신 이 폴더 안에 */
  tmp() {
    fs.mkdirSync(this.dir, { recursive: true });
    const p = path.join(this.dir, `tmp-${crypto.randomBytes(8).toString('hex')}`);
    this.busy.add(p);
    return p;
  }

  drop(p) {
    try { fs.unlinkSync(p); } catch (_) {}
    this.busy.delete(p);
  }

  /* ---------------- 보관 ---------------- */
  /**
   * 덮어쓰거나 지우기 직전에 부른다. f: RemoteFS,
   * info: { reason: 'edit'|'upload'|'sync'|'copy'|'move'|'delete'|'restore'|'deploy', runId?, force?, mode?(권한), onProgress?(받은 바이트, 크기), cancelled?() }
   * 반환: 보관한 항목 | { existed: false } 서버에 파일이 없음 | { skipped: 'off' | 'size', size? }
   * 보관하지 못하면 오류를 던진다. 계속할지는 부른 쪽이 정한다.
   */
  async capture(f, remotePath, info = {}) {
    if (!info.force && !this.data.enabled) return { skipped: 'off' };
    const check = () => { if (info.cancelled && info.cancelled()) throw new Error('cancelled'); };
    const st = await f.statFile(remotePath);
    check();
    if (!st) return { existed: false };
    if (!info.force && st.size > this.data.maxSize) return { skipped: 'size', size: st.size };
    const id = crypto.randomUUID();
    const tmp = this.tmp();
    const blob = this.blob(id);
    this.busy.add(blob);
    let ok = false;
    try {
      const key = this.key();
      // 작은 파일은 내 PC 에 풀어 놓지 않고 메모리에서 바로 암호화한다 (파일이 수천 개일 때 빠르다)
      const small = f.readSmall ? await f.readSmall(remotePath, st.size) : null;
      if (!small) await f.download(remotePath, tmp, info.onProgress ? (n) => info.onProgress(n, st.size) : null, 0);
      check();
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const size = small ? small.length : fs.statSync(tmp).size;
      if (small) await fs.promises.writeFile(blob, Buffer.concat([c.update(small), c.final()]));
      else if (size <= SMALL) await fs.promises.writeFile(blob, Buffer.concat([c.update(await fs.promises.readFile(tmp)), c.final()]));
      else await pipeline(fs.createReadStream(tmp), c, fs.createWriteStream(blob));
      check();
      const item = {
        id, server: serverKey(f.profile), serverName: f.profile.name || f.profile.host, path: remotePath,
        size, mtime: st.mtime || 0, at: this.now(), reason: info.reason || 'upload',
        iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'),
      };
      if (info.runId) item.runId = info.runId;
      if (info.mode) item.mode = info.mode;
      // 한글 이름은 서버의 바이트 그대로도 적어 둔다: 삭제한 파일을 되돌릴 때 이름 인코딩이 달라지지 않게
      if (f.toRaw && /[^\x00-\x7f]/.test(remotePath)) item.raw = f.toRaw(remotePath);
      this.add(item);
      ok = true;
      return this.view(item);
    } finally {
      this.drop(tmp);
      if (ok) this.busy.delete(blob); else this.drop(blob);
      // 받다가 멈추면 뒤늦게 파일이 만들어지는 일이 있어 한 번 더 지운다
      if (!ok) setTimeout(() => this.drop(tmp), 1000).unref();
    }
  }

  view(x) {
    const { iv, tag, raw, mode, ...v } = x;
    return { ...v, existed: true, expiresAt: x.at + this.data.keepDays * DAY };
  }

  /** 최근 것부터. q: { server?, path?, runId? } */
  list(q = {}) {
    return this.data.items
      .filter((x) => (!q.server || x.server === q.server) && (!q.path || x.path === q.path) && (!q.runId || x.runId === q.runId))
      .map((x) => this.view(x));
  }

  find(id) {
    const x = this.data.items.find((i) => i.id === id);
    if (!x) throw new Error('보관한 파일이 없습니다. 보관 기간이 지났을 수 있습니다.');
    return x;
  }

  /** 보관한 내용을 내 PC 파일로 푼다 (비교·따로 저장) */
  async extract(id, local) {
    const x = this.find(id);
    const d = crypto.createDecipheriv('aes-256-gcm', this.key(), Buffer.from(x.iv, 'base64'));
    d.setAuthTag(Buffer.from(x.tag, 'base64'));
    try { await pipeline(fs.createReadStream(this.blob(id)), d, fs.createWriteStream(local)); }
    catch (e) {
      try { fs.unlinkSync(local); } catch (_) {}
      throw new Error('보관한 파일이 손상되어 열 수 없습니다: ' + e.message);
    }
    return this.view(x);
  }

  async read(id) {
    const tmp = this.tmp();
    try { await this.extract(id, tmp); return fs.readFileSync(tmp); }
    finally { this.drop(tmp); }
  }

  /** 보관할 때의 이름 바이트를 알려 준다 (지금 목록에서 읽은 것이 있으면 그것이 맞다) */
  rememberRaw(f, x) {
    if (!x.raw || !f.remember) return;
    const a = x.path.split('/'), b = x.raw.split('/');
    if (a.length !== b.length) return;
    for (let i = 2; i <= a.length; i++) {
      const p = a.slice(0, i).join('/');
      if (!f.rawCache || !f.rawCache.has(p)) f.remember(p, b.slice(0, i).join('/'));
    }
  }

  /** 서버에 되돌린다. 지금 서버에 있는 내용도 먼저 보관한다 (되돌리기의 되돌리기) */
  async restore(f, id, info = {}) {
    const x = this.find(id);
    if (serverKey(f.profile) !== x.server) throw new Error('이 백업은 다른 서버의 파일입니다: ' + x.serverName);
    const tmp = this.tmp();
    try {
      await this.extract(id, tmp);
      this.rememberRaw(f, x);
      const before = await this.capture(f, x.path, { reason: 'restore', force: true, ...info });
      const gone = before.existed === false;
      if (gone) await mkdirs(f, posix.dirname(x.path)); // 폴더째 삭제한 파일
      try { await f.upload(tmp, x.path, null, x.mtime || undefined); }
      catch (e) { throw new Error(`되돌리지 못했습니다: ${e.message}${before.id ? ' (되돌리기 직전의 내용은 이전 버전 목록에 보관되어 있습니다)' : ''}`); }
      if (gone && x.mode && f.canChmod) { try { await f.chmod(x.path, x.mode); } catch (_) {} } // 실행 권한 등
      return { path: x.path, before };
    } finally { this.drop(tmp); }
  }

  /* ---------------- 정리 ---------------- */
  removeItems(pred) {
    const gone = [], keep = [];
    for (const x of this.data.items) (pred(x) ? gone : keep).push(x);
    if (!gone.length) return 0;
    this.data.items = keep;
    this.persist(); // 목록을 먼저 고친다: 중간에 꺼져도 목록에 있는데 내용이 없는 일은 없게
    for (const x of gone) { try { fs.unlinkSync(this.blob(x.id)); } catch (_) {} }
    return gone.length;
  }

  /** 갑자기 꺼져서 남은 파일 정리. 목록이 깨진 적이 있으면 내용은 기간까지 남겨 둔다 (all 이면 모두) */
  sweep(all) {
    let names;
    try { names = fs.readdirSync(this.dir); } catch (_) { return; }
    const have = new Set(this.data.items.map((x) => x.id + '.bin')), broken = names.some((n) => n.includes('.broken-'));
    for (const n of names) {
      const p = path.join(this.dir, n);
      if (!/^tmp-|\.bin$|\.broken-/.test(n) || have.has(n) || this.busy.has(p)) continue;
      try {
        const old = fs.statSync(p).mtimeMs < Date.now() - this.data.keepDays * DAY;
        if (all || old || (!broken && n.endsWith('.bin')) || n.startsWith('tmp-')) fs.unlinkSync(p);
      } catch (_) {}
    }
  }

  remove(ids) { const s = new Set(ids); return this.removeItems((x) => s.has(x.id)); }
  clear() { const n = this.removeItems(() => true); this.sweep(true); return n; }
  /** 보관 기간이 지난 것을 지운다 */
  prune() {
    const t = this.now() - this.data.keepDays * DAY, n = this.removeItems((x) => x.at < t);
    this.sweep();
    return n;
  }
}

module.exports = { BackupStore, KEEP_DAYS, MAX_SIZE };
