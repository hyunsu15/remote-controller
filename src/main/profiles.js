'use strict';
/**
 * 접속 프로파일 저장소.
 * 비밀번호 / 키 암호는 Electron safeStorage(Windows: DPAPI, 현재 Windows 사용자 계정에 묶임)로 암호화하여 저장.
 * 내보내기 시에는 사용자가 지정한 암호로 AES-256-GCM 암호화한다.
 *
 * 비밀번호 목록(pwList): 프로파일마다 자주 바뀌는 비밀번호 n개를 두고, pwMode 가 'multi' 이면
 * 접속 시 차례로 시도한다. 성공한 항목은 기억해 다음 접속 때 가장 먼저 시도한다.
 * (v2 까지 있던 앱 전체 공용 모음(vault)은 v3 에서 각 프로파일의 목록으로 옮겨진다)
 *
 * 서버 비밀번호 변경: 새 비밀번호를 서버에 보내기 "전에" pendingPwEnc 에 먼저 저장해 둔다.
 * 성공하면 목록(또는 단일 비밀번호)으로 옮기고, 실패하면 지운다. 결과를 모르면(도중에 끊김) 남겨 두고
 * 다음 접속 때 가장 먼저 시도한다 — 서버에서는 바뀌었는데 앱이 새 비밀번호를 잃는 일이 없도록.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const SECRET_FIELDS = ['password', 'passphrase'];
const PROFILE_FIELDS = ['name', 'group', 'protocol', 'host', 'port', 'username', 'keyPath', 'encoding',
  'remoteDir', 'localDir', 'startupCmd', 'ftpsInsecure', 'color',
  'secure', 'basePath', 'region', 'bucket', 'pathStyle', // 클라우드 저장소 (S3 · WebDAV)
  'pwMode', 'convEnabled', 'convRemote', 'convLocal', 'convExts', 'bookmarks'];

class ProfileStore {
  constructor(file) {
    this.file = file || path.join(app.getPath('userData'), 'profiles.json');
    this.data = { version: 3, profiles: [] };
    this.temps = new Map(); // 빠른 연결용 임시 프로파일 (저장 안 함, 비밀번호 평문은 메모리에만)
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(this.data.profiles)) this.data.profiles = [];
    } catch (e) {
      try { fs.copyFileSync(this.file, this.file + '.broken-' + Date.now()); } catch (_) {}
      this.data = { version: 3, profiles: [] };
    }
    this.migrateVault();
    this.migrateEncAuto();
  }

  /** 인코딩 기본값을 "자동 감지"로: 기존 UTF-8(기본값) 프로파일도 자동으로. 한 번만 */
  migrateEncAuto() {
    if (this.data.encAuto) return;
    for (const p of this.data.profiles) if (!p.encoding || p.encoding === 'utf8') p.encoding = 'auto';
    this.data.encAuto = 1;
    if (this.data.profiles.length) { try { this.persist(); } catch (_) {} }
  }

  /** v2 공용 모음 → 각 프로파일의 비밀번호 목록 (원본 파일은 .before-v3 로 보관) */
  migrateVault() {
    const vault = Array.isArray(this.data.vault) ? this.data.vault : [];
    const needs = vault.length || this.data.profiles.some((p) => p.pwMode === 'vault' || p.vaultIds);
    if (!needs) { this.data.version = 3; return; }
    try { if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.before-v3'); } catch (_) {}
    for (const p of this.data.profiles) {
      if (p.pwMode === 'vault') {
        const ids = Array.isArray(p.vaultIds) && p.vaultIds.length ? p.vaultIds : null;
        const list = Array.isArray(p.pwList) ? p.pwList : [];
        for (const v of vault) {
          if (ids && !ids.includes(v.id)) continue;
          const e = { id: crypto.randomUUID(), label: v.label, secretEnc: v.secretEnc, updatedAt: v.updatedAt || Date.now() };
          list.push(e);
          if (p.lastPwKey === 'vault:' + v.id) p.lastPwKey = 'list:' + e.id;
        }
        p.pwList = list;
        p.pwMode = 'multi';
      }
      if (p.lastPwKey && p.lastPwKey.startsWith('vault:')) delete p.lastPwKey;
      delete p.vaultIds;
    }
    delete this.data.vault;
    this.data.version = 3;
    try { this.persist(); } catch (_) {}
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
    // 비밀번호 목록은 이름만 (비밀번호는 화면에 보내지 않음)
    v.pwList = (p.pwList || []).map((e) => ({ id: e.id, label: e.label, updatedAt: e.updatedAt, lastOk: p.lastPwKey === 'list:' + e.id }));
    v.has_pending = !!(p.pendingPwEnc || p._pendingPw);
    delete v.pendingPwEnc; delete v._pendingPw; delete v._pendingLabel;
    return v;
  }

  find(id) {
    return this.data.profiles.find((x) => x.id === id) || this.temps.get(id);
  }

  /** 접속에 사용할 비밀값 포함 전체 정보 (메인 프로세스 내부 전용) */
  getFull(id) {
    const p = this.find(id);
    if (!p) throw new Error('목록에서 서버를 찾을 수 없습니다: ' + id);
    const full = { ...p };
    for (const f of SECRET_FIELDS) {
      full[f] = p['_' + f] != null ? p['_' + f] : this.unseal(p[f + 'Enc']);
      delete full[f + 'Enc'];
      delete full['_' + f];
    }
    delete full.pwList;
    full.pendingPw = p._pendingPw != null ? p._pendingPw : this.unseal(p.pendingPwEnc);
    full.pendingPwLabel = p._pendingLabel || p.pendingPwLabel || '';
    delete full.pendingPwEnc; delete full._pendingPw; delete full._pendingLabel;
    full.candidates = this.candidates({ ...full, pwList: p.pwList });
    return full;
  }

  /**
   * 시도할 비밀번호 후보 목록. [{key, password, label}]
   * 순서: (지난번 성공한 것) → 프로파일 비밀번호 → 비밀번호 목록 순서
   */
  candidates(full) {
    const out = [];
    if (full.password) out.push({ key: 'profile', password: full.password, label: '저장된 비밀번호' });
    if (full.pwMode === 'multi') {
      for (const e of full.pwList || []) {
        const pw = this.unseal(e.secretEnc);
        if (pw && !out.some((o) => o.password === pw)) out.push({ key: 'list:' + e.id, password: pw, label: e.label });
      }
    }
    const i = out.findIndex((o) => o.key === full.lastPwKey);
    if (i > 0) out.unshift(...out.splice(i, 1));
    // 변경 결과를 모르는 새 비밀번호는 가장 먼저 (서버에서 바뀌었을 가능성이 크다)
    if (full.pendingPw) {
      const j = out.findIndex((o) => o.password === full.pendingPw);
      if (j >= 0) out.splice(j, 1);
      out.unshift({ key: 'pending', password: full.pendingPw, label: (full.pendingPwLabel || '새 비밀번호') + ' (변경 확인 중)' });
    }
    return out;
  }

  /** 접속에 성공한 후보를 기억 */
  markWorking(id, key) {
    if (!key || key === 'override' || key === 'changed') return false;
    // 결과를 몰랐던 새 비밀번호로 접속됨 → 변경이 된 것이니 확정
    if (key === 'pending') return !!this.finishPwChange(id, true);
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
    // 바로 연결한 서버: 파일에는 쓰지 않고 이번에 쓰는 정보만 고친다
    const temp = input.id && this.temps.get(input.id);
    if (temp) {
      const rename = followName(temp, input);
      for (const f of PROFILE_FIELDS) if (input[f] !== undefined) temp[f] = input[f];
      rename();
      return this.publicView(temp);
    }
    let p = input.id ? this.data.profiles.find((x) => x.id === input.id) : null;
    const rename = p ? followName(p, input) : () => {};
    if (!p) {
      p = { id: crypto.randomUUID(), createdAt: now };
      this.data.profiles.push(p);
    }
    for (const f of PROFILE_FIELDS) if (input[f] !== undefined) p[f] = input[f];
    p.port = parseInt(p.port, 10) || defaultPort(p.protocol, p.secure);
    rename();
    if (p.pwMode === 'vault') p.pwMode = 'multi';
    for (const f of SECRET_FIELDS) {
      if (input[f] !== undefined) p[f + 'Enc'] = this.seal(input[f]);
    }
    if (Array.isArray(input.pwList)) this.applyPwList(p, input.pwList);
    // 여러 개 모드로 바꾸면 기존 단일 비밀번호도 목록 맨 앞으로 옮김
    if (p.pwMode === 'multi' && p.passwordEnc) {
      const pw = this.unseal(p.passwordEnc);
      p.pwList = p.pwList || [];
      if (pw && !p.pwList.some((e) => this.unseal(e.secretEnc) === pw)) {
        const e = { id: crypto.randomUUID(), label: '기존 비밀번호', secretEnc: p.passwordEnc, updatedAt: now };
        p.pwList.unshift(e);
        if (p.lastPwKey === 'profile') p.lastPwKey = 'list:' + e.id;
      }
      p.passwordEnc = '';
    }
    p.updatedAt = now;
    this.persist();
    return this.publicView(p);
  }

  /**
   * 비밀번호 목록 갱신. list: [{id?, label, password?}] (화면 순서 그대로)
   * id 가 있고 password 가 없으면 기존 비밀번호 유지. 목록에서 빠진 항목은 삭제.
   */
  applyPwList(p, list) {
    const old = new Map((p.pwList || []).map((e) => [e.id, e]));
    const out = [];
    for (const it of list) {
      if (!it) continue;
      const ex = it.id ? old.get(it.id) : null;
      const secretEnc = it.password ? this.seal(it.password) : ex && ex.secretEnc;
      if (!secretEnc) continue;
      out.push({
        id: ex ? ex.id : crypto.randomUUID(),
        label: String(it.label || '').trim() || `비밀번호 ${out.length + 1}`,
        secretEnc,
        updatedAt: it.password || !ex ? Date.now() : ex.updatedAt,
      });
    }
    p.pwList = out;
    if (p.lastPwKey && p.lastPwKey.startsWith('list:') && !out.some((e) => 'list:' + e.id === p.lastPwKey)) delete p.lastPwKey;
  }

  /** 프로파일 목록에 비밀번호 추가 (인증 실패 후 새 비밀번호 입력 시) */
  addPw(id, { label, password }) {
    const p = this.data.profiles.find((x) => x.id === id);
    if (!p) throw new Error('목록에서 서버를 찾을 수 없습니다.');
    if (!password) throw new Error('비밀번호를 입력하세요.');
    p.pwList = p.pwList || [];
    if (!p.pwList.some((e) => this.unseal(e.secretEnc) === password)) {
      p.pwList.push({ id: crypto.randomUUID(), label: label || `비밀번호 ${p.pwList.length + 1}`, secretEnc: this.seal(password), updatedAt: Date.now() });
    }
    return this.save({ id, pwMode: 'multi' });
  }

  /* ---------------- 서버 비밀번호 변경 ---------------- */
  /** 서버에 보내기 전에 새 비밀번호를 먼저 저장 */
  beginPwChange(id, password, label) {
    const p = this.find(id);
    if (!p) throw new Error('목록에서 서버를 찾을 수 없습니다.');
    if (!password) throw new Error('새 비밀번호가 비어 있습니다.');
    if (this.temps.has(id)) { p._pendingPw = password; p._pendingLabel = label || ''; return; }
    p.pendingPwEnc = this.seal(password);
    p.pendingPwLabel = label || '';
    p.pendingAt = Date.now();
    this.persist();
  }

  /**
   * 변경 결과 반영. ok: 성공 → 새 비밀번호를 목록 맨 앞(최근)으로, 실패 → 버림.
   * peers: 같은 비밀번호를 쓰던 다른 프로파일 id (그 목록에도 새 비밀번호 추가)
   * return { peers: n } | null
   */
  finishPwChange(id, ok, peers) {
    const p = this.find(id);
    if (!p) return null;
    const temp = this.temps.has(id);
    const pw = temp ? p._pendingPw : this.unseal(p.pendingPwEnc);
    const label = (temp ? p._pendingLabel : p.pendingPwLabel) || defaultPwLabel();
    delete p.pendingPwEnc; delete p.pendingPwLabel; delete p.pendingAt; delete p._pendingPw; delete p._pendingLabel;
    if (!ok || !pw) { if (!temp) this.persist(); return null; }
    if (temp) { p._password = pw; return { peers: 0 }; }
    this.putNewPw(p, pw, label);
    let n = 0;
    for (const pid of peers || []) {
      const q = this.data.profiles.find((x) => x.id === pid);
      if (q && q !== p) { this.putNewPw(q, pw, label, true); n++; }
    }
    this.persist();
    return { peers: n };
  }

  /**
   * 새 비밀번호를 지금 쓰는 비밀번호로: 목록 방식이면 맨 앞에 추가(예전 것은 남김), 하나 방식이면 바꿈.
   * 목록에 이미 있던 것이면 자리는 그대로 두고 먼저 쓰기만 한다 (돌려쓰는 차례가 흐트러지지 않게)
   * keepOld: 실제로 바뀌었는지 모르는 다른 프로파일 → 하나 방식이어도 목록 방식으로 바꿔 예전 비밀번호를 남긴다
   */
  putNewPw(p, pw, label, keepOld) {
    if (keepOld && p.pwMode !== 'multi') {
      const old = this.unseal(p.passwordEnc);
      p.pwMode = 'multi';
      p.pwList = p.pwList || [];
      if (old && old !== pw) {
        const e = { id: crypto.randomUUID(), label: '기존 비밀번호', secretEnc: p.passwordEnc, updatedAt: Date.now() };
        p.pwList.unshift(e);
      }
      p.passwordEnc = '';
    }
    if (p.pwMode === 'multi') {
      p.pwList = p.pwList || [];
      let e = p.pwList.find((x) => this.unseal(x.secretEnc) === pw);
      if (!e) p.pwList.unshift(e = { id: crypto.randomUUID(), label: label || defaultPwLabel(), secretEnc: this.seal(pw), updatedAt: Date.now() });
      p.lastPwKey = 'list:' + e.id;
    } else {
      p.passwordEnc = this.seal(pw);
      p.lastPwKey = 'profile';
    }
    p.updatedAt = Date.now();
  }

  /** 비밀번호 목록에서 지금 것(current)이 아닌 것들. 지금 것 바로 다음부터 한 바퀴. [{ id, label, password }] */
  otherPws(id, current) {
    const p = this.find(id);
    if (!p || p.pwMode !== 'multi') return [];
    const all = (p.pwList || []).map((e) => ({ id: e.id, label: e.label, password: this.unseal(e.secretEnc) }));
    const i = all.findIndex((e) => e.password === current);
    return [...all.slice(i + 1), ...all.slice(0, i + 1)].filter((e, k, a) => e.password && e.password !== current && a.findIndex((x) => x.password === e.password) === k);
  }

  /** 같은 비밀번호를 쓰는 다른 프로파일 (같은 계정이 여러 서버에 있는 경우) */
  peersWithPassword(id, password) {
    if (!password) return [];
    const me = this.find(id);
    const out = [];
    for (const q of this.data.profiles) {
      if (q.id === id) continue;
      if ((q.protocol || 'ssh') !== 'ssh') continue;
      let full;
      try { full = this.getFull(q.id); } catch (_) { continue; }
      if (!full.candidates.some((c) => c.password === password)) continue;
      out.push({ id: q.id, name: q.name || q.host, host: q.host, username: q.username || '', sameUser: !!me && (q.username || '') === (me.username || '') });
    }
    return out;
  }

  /** 사용자가 직접 바꾼 비밀번호를 목록 맨 앞에 추가하고 다음 접속 때 먼저 쓰게 */
  addPwFront(id, { label, password }) {
    const p = this.data.profiles.find((x) => x.id === id);
    if (!p) throw new Error('목록에서 서버를 찾을 수 없습니다.');
    if (!password) throw new Error('비밀번호를 입력하세요.');
    this.putNewPw(p, password, label);
    this.persist();
    return this.publicView(p);
  }

  /**
   * 저장된 비밀번호 보기 (편집 화면의 👁 버튼, 사용자가 누를 때만)
   * entryId: 목록 항목 id | 'profile'(단일 비밀번호) | 'passphrase'(키 암호)
   */
  revealPw(id, entryId) {
    const p = this.find(id);
    if (!p) return '';
    if (entryId === 'profile') return p._password != null ? p._password : this.unseal(p.passwordEnc);
    if (entryId === 'passphrase') return p._passphrase != null ? p._passphrase : this.unseal(p.passphraseEnc);
    const e = (p.pwList || []).find((x) => x.id === entryId);
    return e ? this.unseal(e.secretEnc) : '';
  }

  /** 빠른 연결: 저장하지 않는 임시 프로파일 */
  createTemp(input) {
    const id = 'tmp-' + crypto.randomUUID();
    const p = { id, temp: true };
    for (const f of PROFILE_FIELDS) if (input[f] !== undefined) p[f] = input[f];
    p.port = parseInt(p.port, 10) || defaultPort(p.protocol, p.secure);
    p.name = p.name || autoNames(p)[1];
    if (input.password) p._password = input.password;
    this.temps.set(id, p);
    return this.publicView(p);
  }

  /** 임시 프로파일을 정식 프로파일로 저장 */
  saveTemp(id, extra = {}) {
    const t = this.temps.get(id);
    if (!t) throw new Error('바로 연결한 정보가 없습니다.');
    const input = { ...t, ...extra, id: undefined };
    if (t._password) input.password = t._password;
    delete input._password; delete input.temp;
    const saved = this.save(input);
    if (t.lastPwKey) this.markWorking(saved.id, t.lastPwKey);
    return saved;
  }

  duplicate(id) {
    const src = this.data.profiles.find((x) => x.id === id);
    if (!src) throw new Error('목록에서 서버를 찾을 수 없습니다.');
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = crypto.randomUUID();
    delete copy.pendingPwEnc; delete copy.pendingPwLabel; delete copy.pendingAt;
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

  /* ---------------- 내보내기 / 가져오기 ---------------- */
  /** ids 를 주면 그 프로파일만 내보냄 */
  exportTo(file, includeSecrets, exportPass, ids) {
    const out = { app: 'RemoteManager', kind: 'profiles', version: 3, exportedAt: new Date().toISOString(), profiles: [] };
    let key = null;
    if (includeSecrets) {
      if (!exportPass) throw new Error('내보내기 암호가 필요합니다.');
      const salt = crypto.randomBytes(16);
      key = crypto.scryptSync(exportPass, salt, 32);
      out.kdf = { alg: 'scrypt', salt: salt.toString('base64') };
      out.check = gcmEncrypt(key, 'RemoteManager'); // 가져올 때 암호 확인용
    }
    const sel = Array.isArray(ids) && ids.length ? this.data.profiles.filter((p) => ids.includes(p.id)) : this.data.profiles;
    if (!sel.length) throw new Error('내보낼 서버가 없습니다.');
    for (const p of sel) {
      const full = this.getFull(p.id);
      const e = { ...full };
      delete e.candidates; delete e.pendingPw; delete e.pendingPwLabel; delete e.pendingAt;
      for (const f of SECRET_FIELDS) {
        delete e[f];
        if (includeSecrets && full[f]) e[f + 'Gcm'] = gcmEncrypt(key, full[f]);
      }
      e.pwList = (p.pwList || []).map((x) => ({
        id: x.id, label: x.label,
        passwordGcm: includeSecrets ? gcmEncrypt(key, this.unseal(x.secretEnc)) : undefined,
      }));
      out.profiles.push(e);
    }
    fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
    return out.profiles.length;
  }

  readExport(file) {
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { throw new Error('JSON 파일을 읽을 수 없습니다.'); }
    if (data && data.kind === 'scripts') throw new Error('스크립트 파일입니다. 스크립트 탭에서 가져오세요.');
    if (!data || !Array.isArray(data.profiles)) throw new Error('올바른 서버 목록 파일이 아닙니다.');
    return data;
  }

  /** 같은 서버(프로토콜+호스트+포트+사용자, 클라우드 저장소는 버킷·주소까지)의 기존 프로파일 */
  findSame(e) {
    const port = parseInt(e.port, 10) || defaultPort(e.protocol, e.secure);
    return this.data.profiles.find((p) => (p.protocol || 'ssh') === (e.protocol || 'ssh') && p.host === e.host
      && (parseInt(p.port, 10) || defaultPort(p.protocol, p.secure)) === port && (p.username || '') === (e.username || '')
      && (p.bucket || '') === (e.bucket || '') && (p.basePath || '') === (e.basePath || ''));
  }

  /** 가져오기 전 미리보기 */
  peekImport(file) {
    const data = this.readExport(file);
    const items = data.profiles.map((e, idx) => {
      const dup = this.findSame(e);
      const pwCount = Array.isArray(e.pwList) ? e.pwList.length
        : (e.pwMode === 'vault' && Array.isArray(data.vault) ? data.vault.filter((v) => !e.vaultIds || !e.vaultIds.length || e.vaultIds.includes(v.id)).length : 0);
      return {
        idx, name: e.name || e.host, group: e.group || '', protocol: e.protocol || 'ssh', host: e.host, port: e.port, username: e.username || '', bucket: e.bucket || '', basePath: e.basePath || '', secure: e.secure,
        hasPassword: !!e.passwordGcm, pwCount, dup: dup ? { id: dup.id, name: dup.name || dup.host } : null,
      };
    });
    return { file, encrypted: !!data.kdf, exportedAt: data.exportedAt || '', items };
  }

  /**
   * 가져오기. indices: 가져올 항목 번호(없으면 전부), dupMode: 같은 서버가 있을 때 'new'(새로 추가) | 'replace'(덮어쓰기)
   * 암호를 먼저 모두 풀어 본 뒤 저장하므로, 암호가 틀리면 아무것도 바뀌지 않는다.
   */
  importFrom(file, importPass, indices, dupMode = 'new') {
    const data = this.readExport(file);
    let key = null;
    if (data.kdf) {
      if (!importPass) throw new Error('이 파일은 암호로 보호되어 있습니다. 암호를 입력하세요.');
      key = crypto.scryptSync(importPass, Buffer.from(data.kdf.salt, 'base64'), 32);
      if (data.check) gcmDecrypt(key, data.check);
    }
    const dec = (g) => (key && g ? gcmDecrypt(key, g) : '');
    const pick = Array.isArray(indices) ? new Set(indices) : null;
    // 1단계: 전부 해석 (저장 안 함)
    const plans = [];
    data.profiles.forEach((e, idx) => {
      if (pick && !pick.has(idx)) return;
      const input = { ...e, id: undefined };
      delete input.lastPwKey; delete input.vaultIds; delete input.candidates; delete input.pwList;
      for (const f of SECRET_FIELDS) {
        delete input[f + 'Gcm'];
        if (e[f + 'Gcm'] && key) input[f] = dec(e[f + 'Gcm']);
      }
      let list = [];
      let lastIdx = -1;
      if (Array.isArray(e.pwList)) {
        list = e.pwList.map((x) => ({ label: x.label, password: dec(x.passwordGcm) }));
        lastIdx = e.pwList.findIndex((x) => e.lastPwKey === 'list:' + x.id);
      } else if (e.pwMode === 'vault' && Array.isArray(data.vault)) {
        const ids = Array.isArray(e.vaultIds) && e.vaultIds.length ? e.vaultIds : null;
        const vs = data.vault.filter((v) => !ids || ids.includes(v.id));
        list = vs.map((v) => ({ label: v.label, password: dec(v.passwordGcm) }));
        lastIdx = vs.findIndex((v) => e.lastPwKey === 'vault:' + v.id);
        input.pwMode = 'multi';
      }
      plans.push({ e, input, list, lastIdx });
    });
    // 2단계: 저장
    let added = 0, replaced = 0;
    for (const { e, input, list, lastIdx } of plans) {
      const same = dupMode === 'replace' ? this.findSame(e) : null;
      const pwList = list.filter((x) => x.password);
      if (same) {
        input.id = same.id;
        if (input.password === undefined && !e.passwordGcm) delete input.password; // 비밀번호 없는 파일이면 기존 유지
        if (pwList.length || !data.kdf) input.pwList = pwList.length ? pwList : undefined;
        if (!input.pwList) delete input.pwList;
        replaced++;
      } else {
        input.pwList = pwList;
        added++;
      }
      const saved = this.save(input);
      const full = this.data.profiles.find((x) => x.id === saved.id);
      if (lastIdx >= 0 && list[lastIdx] && list[lastIdx].password) {
        const hit = (full.pwList || []).find((x) => this.unseal(x.secretEnc) === list[lastIdx].password);
        if (hit) this.markWorking(saved.id, 'list:' + hit.id);
      }
    }
    return { added, replaced, total: added + replaced };
  }
}

function defaultPwLabel() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')} 변경`;
}

/** 이름을 직접 짓지 않은 서버의 이름: 사용자@주소, 또는 (바로 연결) 사용자@주소:포트 */
function autoNames(p) {
  if (p.protocol === 's3') return [p.bucket || p.host, p.bucket || p.host]; // 액세스 키는 이름에 넣지 않는다
  const a = (p.username ? p.username + '@' : '') + p.host;
  return [a, `${a}:${p.port}`];
}

/** 이름이 주소 그대로였으면 사용자·주소를 고친 뒤에도 따라가게 한다. 고치기 전에 부르고, 돌려준 함수를 고친 뒤에 부른다 */
function followName(p, input) {
  const i = input.name === undefined || input.name === p.name ? autoNames(p).indexOf(p.name) : -1;
  return () => { if (i >= 0) p.name = autoNames(p)[i]; };
}

function defaultPort(protocol, secure) {
  if (protocol === 's3' || protocol === 'webdav') return secure === false ? 80 : 443;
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
