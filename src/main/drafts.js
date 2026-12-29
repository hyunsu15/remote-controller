'use strict';
/**
 * 내장 편집기에서 고치던(아직 서버에 저장하지 않은) 내용의 임시 보관. 프로그램이 갑자기 꺼져도 다음에 되살린다.
 * - 파일 하나에 <자리>.bin 하나. 설정 파일에는 비밀번호가 들어 있기 쉬워 AES-256-GCM 으로 암호화하고, 열쇠는 seal(DPAPI 등)로 잠근다.
 * - 저장하거나 버리면 지운다. 남은 것도 30일이 지나면 지운다.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEEP = 30 * 24 * 60 * 60 * 1000;
const MAX = 8 * 1024 * 1024; // 글자 수

class DraftStore {
  /** opts: { dir, seal(str) → str, unseal(str) → str, now?() } */
  constructor(opts) {
    Object.assign(this, { now: Date.now }, opts);
    this.keyFile = path.join(this.dir, 'key');
  }

  key() {
    if (this._key) return this._key;
    let sealed = '';
    try { sealed = fs.readFileSync(this.keyFile, 'utf8'); } catch (_) {}
    let k = Buffer.from((sealed && this.unseal(sealed)) || '', 'base64');
    if (k.length !== 32) { // 처음이거나, 다른 계정에서 만들어 열 수 없다 (예전 보관은 어차피 못 읽으므로 새로 만든다)
      k = crypto.randomBytes(32);
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.keyFile, this.seal(k.toString('base64')), 'utf8');
    }
    return (this._key = k);
  }

  file(profileId, remotePath) {
    return path.join(this.dir, crypto.createHash('sha256').update(`${profileId}\n${remotePath}`).digest('hex').slice(0, 32) + '.bin');
  }

  /** d: { profileId, path, name, text, base(서버에 있던 내용의 지문) } */
  save(d) {
    if (typeof d.text !== 'string' || d.text.length > MAX) return false;
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', this.key(), iv);
    const body = Buffer.concat([c.update(JSON.stringify({ ...d, at: this.now() }), 'utf8'), c.final()]);
    const f = this.file(d.profileId, d.path), tmp = f + '.tmp';
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), body]));
    fs.renameSync(tmp, f);
    return true;
  }

  read(file) {
    try {
      const b = fs.readFileSync(file), d = crypto.createDecipheriv('aes-256-gcm', this.key(), b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
    } catch (_) { return null; }
  }

  get(profileId, remotePath) {
    const f = this.file(profileId, remotePath);
    return fs.existsSync(f) ? this.read(f) : null;
  }

  drop(profileId, remotePath) { fs.rmSync(this.file(profileId, remotePath), { force: true }); return true; }

  files() { try { return fs.readdirSync(this.dir).filter((n) => /\.(bin|tmp)$/.test(n)).map((n) => path.join(this.dir, n)); } catch (_) { return []; } }

  /** 내용은 빼고, 최근 것부터. 오래된 것과 읽지 못하는 것은 지운다 */
  list() {
    const out = [];
    for (const f of this.files()) {
      const d = f.endsWith('.bin') && this.read(f);
      if (!d || this.now() - d.at > KEEP) { fs.rmSync(f, { force: true }); continue; }
      const { text, base, ...rest } = d;
      out.push(rest);
    }
    return out.sort((a, b) => b.at - a.at);
  }

  clear() { for (const f of this.files()) fs.rmSync(f, { force: true }); return true; }
}

/** getStore(): 앱이 켜진 뒤에 만들어지는 DraftStore */
function registerDrafts({ handle, getStore }) {
  handle('draft:save', (d) => getStore().save(d));
  handle('draft:get', (profileId, p) => getStore().get(profileId, p));
  handle('draft:drop', (profileId, p) => getStore().drop(profileId, p));
  handle('draft:list', () => getStore().list());
  handle('draft:clear', () => getStore().clear());
}

module.exports = { DraftStore, registerDrafts };
