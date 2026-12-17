'use strict';
/**
 * 접속 프로파일 + 비밀번호 모음(vault) 저장소.
 * 비밀번호 / 키 암호는 Electron safeStorage(Windows: DPAPI, 현재 Windows 사용자 계정에 묶임)로 암호화하여 저장.
 * 내보내기 시에는 사용자가 지정한 암호로 AES-256-GCM 암호화한다.
 *
 * 비밀번호 모음: 자주 바뀌는 비밀번호 n개를 한 곳에 모아 두고, 프로파일이 "모음에서 자동 시도" 모드이면
 * 접속 시 후보를 차례로 시도한다. 성공한 항목은 기억해 다음 접속 때 가장 먼저 시도한다.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const SECRET_FIELDS = ['password', 'passphrase'];
const PROFILE_FIELDS = ['name', 'group', 'protocol', 'host', 'port', 'username', 'keyPath', 'encoding',
  'remoteDir', 'localDir', 'startupCmd', 'ftpsInsecure', 'color',
  'pwMode', 'vaultIds', 'convEnabled', 'convRemote', 'convLocal', 'convExts', 'bookmarks'];

class ProfileStore {
  constructor(file) {
    this.file = file || path.join(app.getPath('userData'), 'profiles.json');
    this.data = { version: 2, profiles: [], vault: [] };
    this.temps = new Map(); // 빠른 연결용 임시 프로파일 (저장 안 함, 비밀번호 평문은 메모리에만)
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(this.data.profiles)) this.data.profiles = [];
      if (!Array.isArray(this.data.vault)) this.data.vault = [];
    } catch (e) {
      try { fs.copyFileSync(this.file, this.file + '.broken-' + Date.now()); } catch (_) {}
      this.data = { version: 2, profiles: [], vault: [] };
    }
  }

  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  encryptAvailable() {
    try { return safeStorage.isEncryptionAvailable(); } catch (_) { return false; }
  }

  seal(plain) {
    if (!plain) return '';
    if (this.encryptAvailable()) return 'dpapi:' + safeStorage.encryptString(plain).toString('base64');
    return 'plain:' + Buffer.from(plain, 'utf8').toString('base64');
  }

  unseal(sealed) {
    if (!sealed) return '';
    const i = sealed.indexOf(':');
    const kind = sealed.slice(0, i);
    const body = Buffer.from(sealed.slice(i + 1), 'base64');
    try {
      if (kind === 'dpapi') return safeStorage.decryptString(body);
      if (kind === 'plain') return body.toString('utf8');
    } catch (_) { /* 다른 Windows 계정에서 만든 암호문 등 */ }
    return '';
  }

  /* ---------------- 프로파일 ---------------- */
  list() {
    return this.data.profiles.map((p) => this.publicView(p));
  }

  publicView(p) {
    const v = { ...p };
    for (const f of SECRET_FIELDS) {
      v['has_' + f] = !!(p[f + 'Enc'] || p['_' + f]);
      delete v[f + 'Enc'];
      delete v['_' + f];
    }
    return v;
  }

  find(id) {
    return this.data.profiles.find((x) => x.id === id) || this.temps.get(id);
  }

  /** 접속에 사용할 비밀값 포함 전체 정보 (메인 프로세스 내부 전용) */
  getFull(id) {
    const p = this.find(id);
    if (!p) throw new Error('프로파일을 찾을 수 없습니다: ' + id);
    const full = { ...p };
    for (const f of SECRET_FIELDS) {
      full[f] = p['_' + f] != null ? p['_' + f] : this.unseal(p[f + 'Enc']);
      delete full[f + 'Enc'];
      delete full['_' + f];
    }
    full.candidates = this.candidates(full);
    return full;
  }

  /**
   * 시도할 비밀번호 후보 목록. [{key, password, label}]
   * 순서: (지난번 성공한 것) → 프로파일 자체 비밀번호 → 모음 항목 순서
   */
  candidates(full) {
    const out = [];
    if (full.password) out.push({ key: 'profile', password: full.password, label: '프로파일 비밀번호' });
    if (full.pwMode === 'vault') {
      let v = this.data.vault;
      if (Array.isArray(full.vaultIds) && full.vaultIds.length) v = v.filter((x) => full.vaultIds.includes(x.id));
      for (const e of v) {
        const pw = this.unseal(e.secretEnc);
        if (pw && !out.some((o) => o.password === pw)) out.push({ key: 'vault:' + e.id, password: pw, label: e.label });
      }
    }
    const i = out.findIndex((o) => o.key === full.lastPwKey);
    if (i > 0) out.unshift(...out.splice(i, 1));
    return out;
  }

  /** 접속에 성공한 후보를 기억 */
  markWorking(id, key) {
    if (!key || key === 'override') return false;
    const p = this.find(id);
    if (!p || p.lastPwKey === key) return false;
    p.lastPwKey = key;
    if (!this.temps.has(id)) this.persist();
    return true;
  }

  /**
   * 저장. input 의 password / passphrase:
   *   undefined → 기존 값 유지, '' → 삭제, 문자열 → 새 값
   */
  save(input) {
    const now = Date.now();
    let p = input.id ? this.data.profiles.find((x) => x.id === input.id) : null;
    if (!p) {
      p = { id: crypto.randomUUID(), createdAt: now };
      this.data.profiles.push(p);
    }
    for (const f of PROFILE_FIELDS) if (input[f] !== undefined) p[f] = input[f];
    p.port = parseInt(p.port, 10) || defaultPort(p.protocol);
    for (const f of SECRET_FIELDS) {
      if (input[f] !== undefined) p[f + 'Enc'] = this.seal(input[f]);
    }
    p.updatedAt = now;
    this.persist();
    return this.publicView(p);
  }

  /** 빠른 연결: 저장하지 않는 임시 프로파일 */
  createTemp(input) {
    const id = 'tmp-' + crypto.randomUUID();
    const p = { id, temp: true };
    for (const f of PROFILE_FIELDS) if (input[f] !== undefined) p[f] = input[f];
    p.port = parseInt(p.port, 10) || defaultPort(p.protocol);
    p.name = p.name || `${p.username ? p.username + '@' : ''}${p.host}:${p.port}`;
    if (input.password) p._password = input.password;
    if (!input.password && this.data.vault.length && !p.keyPath) p.pwMode = 'vault';
    this.temps.set(id, p);
    return this.publicView(p);
  }

  /** 임시 프로파일을 정식 프로파일로 저장 */
  saveTemp(id, extra = {}) {
    const t = this.temps.get(id);
    if (!t) throw new Error('임시 프로파일이 없습니다.');
    const input = { ...t, ...extra, id: undefined };
    if (t._password) input.password = t._password;
    delete input._password; delete input.temp;
    const saved = this.save(input);
    if (t.lastPwKey) this.markWorking(saved.id, t.lastPwKey);
    return saved;
  }

  duplicate(id) {
    const src = this.data.profiles.find((x) => x.id === id);
    if (!src) throw new Error('프로파일 없음');
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = crypto.randomUUID();
    copy.name = (src.name || src.host) + ' (복사본)';
    copy.createdAt = copy.updatedAt = Date.now();
    this.data.profiles.push(copy);
    this.persist();
    return this.publicView(copy);
  }

  remove(id) {
    this.data.profiles = this.data.profiles.filter((x) => x.id !== id);
    this.temps.delete(id);
    this.persist();
  }

  reorder(ids) {
    const map = new Map(this.data.profiles.map((p) => [p.id, p]));
    const out = ids.map((id) => map.get(id)).filter(Boolean);
    for (const p of this.data.profiles) if (!ids.includes(p.id)) out.push(p);
    this.data.profiles = out;
    this.persist();
  }

  /* ---------------- 비밀번호 모음 ---------------- */
  vaultList() {
    return this.data.vault.map((e) => ({
      id: e.id, label: e.label, updatedAt: e.updatedAt,
      usedBy: this.data.profiles.filter((p) => p.pwMode === 'vault' && (!p.vaultIds || !p.vaultIds.length || p.vaultIds.includes(e.id))).length,
      lastOk: this.data.profiles.filter((p) => p.lastPwKey === 'vault:' + e.id).length,
    }));
  }

  vaultSave({ id, label, password }) {
    let e = id ? this.data.vault.find((x) => x.id === id) : null;
    if (!e) {
      if (!password) throw new Error('비밀번호를 입력하세요.');
      e = { id: crypto.randomUUID(), createdAt: Date.now() };
      this.data.vault.push(e);
    }
    if (label !== undefined) e.label = label || '(이름 없음)';
    if (password) e.secretEnc = this.seal(password);
    e.updatedAt = Date.now();
    this.persist();
    return { id: e.id, label: e.label };
  }

  vaultDelete(id) {
    this.data.vault = this.data.vault.filter((x) => x.id !== id);
    for (const p of this.data.profiles) {
      if (Array.isArray(p.vaultIds)) p.vaultIds = p.vaultIds.filter((v) => v !== id);
      if (p.lastPwKey === 'vault:' + id) delete p.lastPwKey;
    }
    this.persist();
  }

  vaultReorder(ids) {
    const map = new Map(this.data.vault.map((e) => [e.id, e]));
    const out = ids.map((i) => map.get(i)).filter(Boolean);
    for (const e of this.data.vault) if (!ids.includes(e.id)) out.push(e);
    this.data.vault = out;
    this.persist();
  }

  vaultReveal(id) {
    const e = this.data.vault.find((x) => x.id === id);
    return e ? this.unseal(e.secretEnc) : '';
  }

  vaultByLabel(label) {
    const e = this.data.vault.find((x) => x.label === label);
    return e ? this.unseal(e.secretEnc) : null;
  }

  vaultAll() {
    return this.data.vault.map((e) => ({ label: e.label, password: this.unseal(e.secretEnc) }));
  }

  /* ---------------- 내보내기 / 가져오기 ---------------- */
  exportTo(file, includeSecrets, exportPass) {
    const out = { app: 'RemoteManager', version: 2, exportedAt: new Date().toISOString(), profiles: [], vault: [] };
    let key = null;
    if (includeSecrets) {
      if (!exportPass) throw new Error('내보내기 암호가 필요합니다.');
      const salt = crypto.randomBytes(16);
      key = crypto.scryptSync(exportPass, salt, 32);
      out.kdf = { alg: 'scrypt', salt: salt.toString('base64') };
    }
    for (const p of this.data.profiles) {
      const full = this.getFull(p.id);
      const e = { ...full };
      delete e.candidates;
      for (const f of SECRET_FIELDS) {
        delete e[f];
        if (includeSecrets && full[f]) e[f + 'Gcm'] = gcmEncrypt(key, full[f]);
      }
      out.profiles.push(e);
    }
    if (includeSecrets) {
      out.vault = this.data.vault.map((e) => ({ id: e.id, label: e.label, passwordGcm: gcmEncrypt(key, this.unseal(e.secretEnc)) }));
    }
    fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
    return out.profiles.length;
  }

  /** 가져오기: 항상 새 항목으로 추가 (모음은 같은 이름+비밀번호면 건너뜀) */
  importFrom(file, importPass) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data.profiles)) throw new Error('올바른 프로파일 파일이 아닙니다.');
    let key = null;
    if (data.kdf) {
      if (!importPass) throw new Error('이 파일은 암호로 보호되어 있습니다. 암호를 입력하세요.');
      key = crypto.scryptSync(importPass, Buffer.from(data.kdf.salt, 'base64'), 32);
    }
    const vaultMap = new Map();
    for (const v of data.vault || []) {
      if (!key || !v.passwordGcm) continue;
      const pw = gcmDecrypt(key, v.passwordGcm);
      const ex = this.data.vault.find((x) => x.label === v.label && this.unseal(x.secretEnc) === pw);
      vaultMap.set(v.id, ex ? ex.id : this.vaultSave({ label: v.label, password: pw }).id);
    }
    let n = 0;
    for (const e of data.profiles) {
      const input = { ...e, id: undefined };
      for (const f of SECRET_FIELDS) {
        delete input[f + 'Gcm'];
        if (e[f + 'Gcm'] && key) input[f] = gcmDecrypt(key, e[f + 'Gcm']);
      }
      if (Array.isArray(input.vaultIds)) input.vaultIds = input.vaultIds.map((v) => vaultMap.get(v)).filter(Boolean);
      const saved = this.save(input);
      if (e.lastPwKey && e.lastPwKey.startsWith('vault:') && vaultMap.has(e.lastPwKey.slice(6))) {
        this.markWorking(saved.id, 'vault:' + vaultMap.get(e.lastPwKey.slice(6)));
      }
      n++;
    }
    return n;
  }
}

function defaultPort(protocol) {
  if (protocol === 'ftp' || protocol === 'ftps') return 21;
  return 22;
}

function gcmEncrypt(key, text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

function gcmDecrypt(key, b64) {
  const b = Buffer.from(b64, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  try {
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch (_) {
    throw new Error('암호가 올바르지 않습니다.');
  }
}

module.exports = { ProfileStore, defaultPort };
