'use strict';
/**
 * 서버 파일 열어서 고치기: 임시 폴더로 받아 열고, 저장하면 자동으로 서버에 올린다.
 * - 올리기 전에 서버 파일이 받은 뒤로 바뀌었는지(크기·수정 시간) 보고, 바뀌었으면 물어본다.
 * - 편집은 "서버(주소·포트·사용자) + 경로"에 묶인다. 재연결해서 세션이 바뀌거나 같은 서버의 다른 탭이 열려 있으면
 *   그 연결로 올리고, 연결이 없으면 알린 뒤 그 서버에 다시 연결될 때 이어서 올린다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const conv = require('./convert');
const localfs = require('./localfs');
const { withHint } = require('./errors');

const WAIT = 700; // 저장이 끝나기를 기다리는 시간 (한 번 저장에 여러 번 알림이 온다)
const FAIL_MS = 12000;
const HALF_MAX = 20 * 1024 * 1024; // 올리다 끊긴 내용을 기억해 두는 크기

const sig = (p) => { try { const s = fs.statSync(p); return s.size + ':' + s.mtimeMs; } catch (_) { return null; } };
const PORTS = { ftp: 21, ftps: 21 };
/** 클라우드 저장소는 같은 주소라도 버킷·시작 주소가 다르면 다른 곳이다 */
const cloudKey = (p) => (p.protocol === 's3' || p.protocol === 'webdav' ? [p.secure === false ? 'http' : 'https', p.bucket || '', p.basePath || ''] : []);
const serverKey = (p) => [p.protocol || 'ssh', String(p.host || '').toLowerCase(), +p.port || PORTS[p.protocol] || 22, p.username || '', ...cloudKey(p)].join('|');
/** 서버 파일이 달라졌는지. null = 없음, 수정 시간을 모르면(0) 크기만. 클라우드 저장소는 내용 표시(etag)도 본다 */
const differs = (a, b) => (!a || !b ? a !== b : a.size !== b.size || !!(a.mtime && b.mtime && a.mtime !== b.mtime) || !!(a.etag && b.etag && a.etag !== b.etag));

class RemoteEdits {
  /**
   * opts: { sessions: Map(id → RemoteFS), send(channel, ...), ask({name, path, gone, size} | {name, path, backup: 까닭}) → Promise<bool>, alert(),
   *         backups?: BackupStore (올리기 전 내용을 보관) }
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.map = new Map(); // 임시 파일 경로 → 편집
    this.cuts = new Map(); // 세션 id → 끊기면 부를 함수들
    this.salt = crypto.randomBytes(6).toString('hex'); // 지난 실행에서 남은 임시 파일을 덮어쓰지 않게
  }

  /** 이 편집을 올릴 수 있는 연결 [id, fs]: 열었던 연결, 없으면 같은 서버의 다른 연결 */
  live(ed, exceptId) {
    const ok = (id, f) => f && !f.closed && id !== exceptId && serverKey(f.profile) === ed.key;
    const own = this.sessions.get(ed.fsId);
    if (ok(ed.fsId, own)) return [ed.fsId, own];
    return [...this.sessions].reverse().find(([id, f]) => ok(id, f)) || null;
  }

  /** 아직 서버에 올라가지 않은 수정이 있는지 */
  unsent(ed) { const s = sig(ed.local); return !!s && s !== ed.sent; }

  /** 파일을 받아 편집을 시작한다. 올리지 못한 수정이 남아 있으면 force 일 때만 새로 받는다 */
  async open(id, remotePath, mtime, convert, force) {
    const f = this.sessions.get(id);
    const key = serverKey(f.profile);
    const local = this.localPath(key, remotePath);
    const old = this.map.get(local);
    if (old && !force && this.unsent(old)) return { local, unsent: true };

    const base = await this.stat(f, remotePath); // 받기 전에 봐야 받는 사이 바뀐 것도 알 수 있다
    const tmp = local + '.rmdown';
    let converted = false;
    let keep = false; // 원래 UTF-8 이던 파일은 저장 후 올릴 때도 그대로 (EUC-KR 로 바꾸지 않음)
    const useConv = convert && conv.normPair(convert) && conv.isCandidate(local, conv.parseExts(convert.exts));
    try {
      await f.download(remotePath, tmp, null, mtime);
      // 내용 인코딩 변환 (예: 서버 EUC-KR 파일을 PC 에서 UTF-8 로 편집)
      if (useConv) {
        try {
          const r = conv.convertFile(tmp, tmp, convert.remote, convert.local);
          converted = r.changed;
          keep = conv.keepAsIs(r.kind, convert);
        } catch (_) {}
      }
      fs.copyFileSync(tmp, local);
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
    if (this.map.has(local)) this.stop(this.map.get(local));

    const ed = this.track(local, id, f, remotePath, base, { convert: useConv && !keep ? convert : null });
    ed.w = fs.watch(local, () => {
      clearTimeout(ed.timer);
      ed.timer = setTimeout(() => { if (sig(local) !== ed.tried) this.flush(ed); }, WAIT);
    });
    ed.w.on('error', () => {});
    return { local, converted };
  }

  /** 받아 둘 자리. kind: 외부 프로그램과 내장 편집기가 같은 파일을 열어도 서로 덮어쓰지 않게 */
  localPath(key, remotePath, kind) {
    const h = crypto.createHash('md5').update([this.salt, key, remotePath, ...(kind ? [kind] : [])].join('\n')).digest('hex').slice(0, 10);
    return path.join(localfs.tempDir(h), localfs.safeLocalName(path.posix.basename(remotePath)));
  }

  /** 받아 둔 파일을 편집으로 등록한다. extra.text 가 있으면 내장 편집기 (texteditor.js) */
  track(local, id, f, remotePath, base, extra) {
    const s = sig(local);
    const ed = { local, key: serverKey(f.profile), pid: f.profile.id, fsId: id, remote: remotePath, raw: f.toRaw(remotePath), base, convert: null, sent: s, tried: s, failed: false, busy: false, again: false, dead: false, timer: null, ...extra };
    this.map.set(local, ed);
    return ed;
  }

  stop(ed) {
    ed.dead = true;
    clearTimeout(ed.timer);
    try { ed.w.close(); } catch (_) {}
    if (this.map.get(ed.local) === ed) this.map.delete(ed.local);
  }

  /** 모르면 undefined, 없으면 null */
  async stat(f, p) { try { return await f.statFile(p); } catch (_) { return undefined; } }

  /** 저장된 내용을 올린다. 올리는 중(묻는 중)에 또 저장하면 끝난 뒤 이어서 */
  async flush(ed) {
    if (ed.busy) { ed.again = true; return; }
    ed.busy = true;
    try {
      do { ed.again = false; await this.upload(ed); } while (ed.again && !ed.dead && sig(ed.local) !== ed.tried);
    } finally { ed.busy = false; if (ed.onDone && !ed.dead) ed.onDone(); }
  }

  async upload(ed) {
    ed.tried = sig(ed.local);
    if (!ed.tried || ed.tried === ed.sent) return;
    let on = this.live(ed);
    let writing = false;
    try {
      if (!on) return this.offline(ed);
      on[1].remember(ed.remote, ed.raw);
      const now = await this.guard(on[0], this.stat(on[1], ed.remote));
      if (ed.base !== undefined && now !== undefined && differs(ed.base, now)) {
        this.alert();
        const yes = await this.ask({ name: path.posix.basename(ed.remote), path: ed.remote, gone: !now, size: now ? now.size : 0, fsId: on[0], local: ed.local });
        if (ed.dead) return;
        if (!yes) {
          ed.failed = false;
          ed.tried = sig(ed.local); // 묻는 동안 저장한 것까지 함께 미룬다
          return;
        }
        ed.base = now;
        on = this.live(ed); // 묻는 동안 끊겼을 수 있음
        if (!on) return this.offline(ed);
        on[1].remember(ed.remote, ed.raw);
      }
      if (this.backups && now !== null && !(await this.keepOld(on, ed, now))) return;
      ed.tried = sig(ed.local);
      const s = ed.tried;
      let src = ed.local, tmp = null;
      if (ed.convert) {
        const r = conv.convertBuffer(fs.readFileSync(ed.local), ed.convert.local, ed.convert.remote);
        if (r.changed) { tmp = ed.local + '.rmconv'; fs.writeFileSync(tmp, r.buf); src = tmp; }
      }
      writing = true;
      try { await this.guard(on[0], on[1].upload(src, ed.remote, null)); ed.half = null; }
      catch (e) { try { if (fs.statSync(src).size <= HALF_MAX) ed.half = fs.readFileSync(src); } catch (_) {} throw e; }
      finally { if (tmp) { try { fs.unlinkSync(tmp); } catch (_) {} } }
      writing = false;
      ed.sent = s;
      ed.failed = false;
      ed.fsId = on[0];
      ed.base = await this.guard(on[0], this.stat(on[1], ed.remote)).catch(() => undefined);
      this.send('notify', { type: 'ok', text: `저장된 내용을 업로드했습니다${tmp ? ` (${ed.convert.local.toUpperCase()}→${ed.convert.remote.toUpperCase()} 변환)` : ''}: ${ed.remote}${this.bigNote(ed)}`, refreshFs: on[0] });
    } catch (e) {
      ed.failed = true;
      const lost = !on || on[1].closed || this.sessions.get(on[0]) !== on[1];
      // 쓰다가 끊기면 서버 파일이 우리 때문에 달라졌을 수 있으니 다음에는 묻지 않는다
      if (writing) ed.base = lost ? undefined : await this.stat(on[1], ed.remote);
      if (lost) return this.offline(ed);
      this.alert();
      this.send('notify', { type: 'error', ms: FAIL_MS, text: withHint(`자동 업로드 실패 (${ed.remote}): ${e.message}`) });
    }
  }

  /**
   * 덮어쓰기 전에 서버의 지금 내용을 보관한다 (backups.js). 보관하지 못하면 그래도 올릴지 묻는다.
   * 반환: 이어서 올려도 되는지
   */
  async keepOld(on, ed, now) {
    const [id, f] = on;
    try {
      if (ed.half && now && now.size < ed.half.length) { // 지난번에 우리가 올리다 끊긴 조각이면 보관할 내용이 아니다
        const b = now.size ? await this.guard(id, f.readRange(ed.remote, 0, now.size)) : Buffer.alloc(0);
        if (b.equals(ed.half.subarray(0, now.size))) return true;
      }
      const r = await this.guard(id, this.backups.capture(f, ed.remote, { reason: 'edit', cancelled: () => f.closed }));
      if (r.skipped === 'size') ed.big = ed.big || 1;
      return true;
    } catch (e) {
      if (f.closed || this.sessions.get(id) !== f) throw e; // 보관이 아니라 연결 문제
      this.alert();
      const yes = await this.ask({ name: path.posix.basename(ed.remote), path: ed.remote, backup: e.message, fsId: id });
      if (ed.dead) return false;
      if (!yes) { ed.failed = false; ed.tried = sig(ed.local); return false; }
      if (f.closed || this.sessions.get(id) !== f) throw new Error('연결이 끊겼습니다'); // 묻는 동안 끊김
      return true;
    }
  }

  /** 너무 커서 보관하지 않은 파일이면 한 번만 알린다 */
  bigNote(ed) {
    if (ed.big !== 1) return '';
    ed.big = 2;
    return '\n파일이 커서 고치기 전 내용은 보관하지 않았습니다.';
  }

  offline(ed) {
    ed.failed = true;
    this.alert();
    this.send('notify', { type: 'error', ms: FAIL_MS, relink: ed.pid, text: `아직 서버에 올리지 못했습니다: ${ed.remote}\n→ 서버와 연결되어 있지 않습니다. 이 서버를 다시 연결하면 이어서 올립니다.` });
  }

  /** 연결이 끊기면 응답을 기다리지 않고 끝낸다 */
  guard(id, promise) {
    if (!this.cuts.has(id)) this.cuts.set(id, new Set());
    const set = this.cuts.get(id);
    let cut;
    const stop = new Promise((_, rej) => { cut = () => rej(new Error('연결이 끊겼습니다')); });
    set.add(cut);
    return Promise.race([promise, stop]).finally(() => set.delete(cut));
  }

  onClosed(id) { for (const cut of [...(this.cuts.get(id) || [])]) cut(); this.cuts.delete(id); }

  /** 서버에 (다시) 연결됨: 못 올린 것을 이어서 */
  onOpened(id) {
    const key = serverKey(this.sessions.get(id).profile);
    for (const ed of this.map.values()) if (ed.key === key && ed.failed) this.flush(ed);
  }

  /** 이 연결을 닫으면 더는 올라가지 않는 파일 이름들 (같은 서버의 다른 연결이 있으면 그쪽으로 올라가므로 뺀다) */
  affected(id, profile) {
    const key = serverKey(profile);
    return [...this.map.values()].filter((ed) => ed.key === key && !this.live(ed, id)).map((ed) => path.posix.basename(ed.remote));
  }

  /** 프로그램 종료 확인용. unsaved: 내장 편집기에서 고치고 서버에 올리지 않은 파일 이름 */
  summary() {
    const all = [...this.map.values()].filter((ed) => !ed.text);
    return { unsaved: this.unsaved || [], drafts: !!this.drafts, open: all.filter((ed) => this.live(ed)).length, unsent: all.filter((ed) => this.unsent(ed)).map((ed) => path.posix.basename(ed.remote)) };
  }

  stopAll() { for (const ed of [...this.map.values()]) this.stop(ed); }
}

module.exports = { RemoteEdits, serverKey, differs, sig };
