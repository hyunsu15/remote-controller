'use strict';
/**
 * 서버 파일 되돌리기: 앱이 서버 파일을 덮어쓰거나 지우기 직전에 이전 내용을 내 PC 에 보관한다.
 * - 보관 기간(기본 30일)이 지나면 지운다. 끄면 새로 보관하지 않고, 이미 보관한 것은 기간까지 남긴다.
 * - 설정 파일에는 비밀번호가 들어 있기 쉬워 내용은 AES-256-GCM 으로 암호화한다. 열쇠는 seal(DPAPI 등)로 잠가 둔다.
 * - 배포처럼 되돌리기가 꼭 있어야 하는 곳은 force 로 부른다 (꺼져 있거나 큰 파일이어도 보관).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { serverKey } = require('./editor');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30;
const MAX_SIZE = 100 * 1024 * 1024;

class BackupStore {
  /** opts: { dir, seal(str) → str, unseal(str) → str, now?() } */
  constructor(opts) {
    this.dir = opts.dir;
    this.seal = opts.seal;
    this.unseal = opts.unseal;
    this.now = opts.now || Date.now;
    this.indexFile = path.join(this.dir, 'index.json');
    this.data = { version: 1, enabled: true, keepDays: KEEP_DAYS, maxSize: MAX_SIZE, key: '', items: [] };
    this.load();
  }

  load() {
    if (!fs.existsSync(this.indexFile)) return;
    try {
      const d = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      this.data = { ...this.data, ...d, items: Array.isArray(d.items) ? d.items : [] };
    } catch (_) {
      try { fs.copyFileSync(this.indexFile, this.indexFile + '.broken-' + Date.now()); } catch (__) {}
    }
  }

  persist() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.indexFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
    fs.renameSync(tmp, this.indexFile);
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
  tmp() { return path.join(os.tmpdir(), `rm-bak-${process.pid}-${crypto.randomBytes(6).toString('hex')}`); }

  /* ---------------- 보관 ---------------- */
  /**
   * 덮어쓰거나 지우기 직전에 부른다. f: RemoteFS, info: { reason: 'edit'|'upload'|'sync'|'delete'|'restore'|'deploy', runId?, force? }
   * 반환: 보관한 항목 | { existed: false } 서버에 파일이 없음 | { skipped: 'off' | 'size', size? }
   * 보관하지 못하면 오류를 던진다. 계속할지는 부른 쪽이 정한다.
   */
  async capture(f, remotePath, info = {}) {
    if (!info.force && !this.data.enabled) return { skipped: 'off' };
    const st = await f.statFile(remotePath);
    if (!st) return { existed: false };
    if (!info.force && st.size > this.data.maxSize) return { skipped: 'size', size: st.size };
    const id = crypto.randomUUID();
    const tmp = this.tmp();
    const part = this.blob(id) + '.part';
    try {
      const key = this.key();
      await f.download(remotePath, tmp, null, 0);
      fs.mkdirSync(this.dir, { recursive: true });
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      await pipeline(fs.createReadStream(tmp), c, fs.createWriteStream(part));
      const item = {
        id, server: serverKey(f.profile), serverName: f.profile.name || f.profile.host, path: remotePath,
        size: fs.statSync(tmp).size, mtime: st.mtime || 0, at: this.now(), reason: info.reason || 'upload',
        iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'),
      };
      if (info.runId) item.runId = info.runId;
      fs.renameSync(part, this.blob(id));
      this.data.items.unshift(item);
      this.persist();
      return this.view(item);
    } finally {
      for (const p of [tmp, part]) { try { fs.unlinkSync(p); } catch (_) {} }
    }
  }

  view(x) {
    const { iv, tag, ...v } = x;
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
    finally { try { fs.unlinkSync(tmp); } catch (_) {} }
  }

  /** 서버에 되돌린다. 지금 서버에 있는 내용도 먼저 보관한다 (되돌리기의 되돌리기) */
  async restore(f, id, info = {}) {
    const x = this.find(id);
    if (serverKey(f.profile) !== x.server) throw new Error('이 백업은 다른 서버의 파일입니다: ' + x.serverName);
    const tmp = this.tmp();
    try {
      await this.extract(id, tmp);
      const before = await this.capture(f, x.path, { reason: 'restore', force: true, ...info });
      await f.upload(tmp, x.path, null, x.mtime || undefined);
      return { path: x.path, before };
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
  }

  /* ---------------- 정리 ---------------- */
  removeItems(pred) {
    const gone = this.data.items.filter(pred);
    if (!gone.length) return 0;
    this.data.items = this.data.items.filter((x) => !gone.includes(x));
    this.persist(); // 목록을 먼저 고친다: 중간에 꺼져도 목록에 있는데 내용이 없는 일은 없게
    for (const x of gone) { try { fs.unlinkSync(this.blob(x.id)); } catch (_) {} }
    return gone.length;
  }

  remove(ids) { const s = new Set(ids); return this.removeItems((x) => s.has(x.id)); }
  clear() { return this.removeItems(() => true); }
  /** 보관 기간이 지난 것을 지운다 */
  prune() { const t = this.now() - this.data.keepDays * DAY; return this.removeItems((x) => x.at < t); }
}

module.exports = { BackupStore, KEEP_DAYS, MAX_SIZE };
