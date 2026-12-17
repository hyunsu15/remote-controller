'use strict';
/**
 * 전송 대기열.
 * - 세션(파일 관리자 탭)마다 하나의 순차 큐, 세션끼리는 병렬
 * - 폴더는 하나의 작업으로 묶어서 재귀 전송 (전체 바이트/파일 수 진행률)
 * - 같은 이름이 있을 때: ask(물어보기) / overwrite / skip / newer(다르거나 새로운 경우만)
 */
const fs = require('fs');
const path = require('path');
const posix = path.posix;
const os = require('os');
const { safeLocalName } = require('./localfs');
const conv = require('./convert');

let seq = 0;

class TransferManager {
  constructor(send) {
    this.send = send;
    this.jobs = new Map();
    this.queues = new Map(); // sessId → [jobId]
    this.running = new Map(); // sessId → jobId
    this.policy = 'ask';
    this.asks = new Map();
    this.askSeq = 0;
  }

  setPolicy(p) { this.policy = p; }

  snapshot(job) {
    const { fsys, cancelled, sticky, lastEmit, item, ...rest } = job;
    return rest;
  }

  emit(job, force) {
    const now = Date.now();
    if (!force && job.lastEmit && now - job.lastEmit < 150) return;
    job.lastEmit = now;
    this.send('xfer:update', this.snapshot(job));
  }

  list() { return [...this.jobs.values()].map((j) => this.snapshot(j)); }

  /**
   * @param fsys     원격 어댑터
   * @param opts     { sessId, label, direction: 'up'|'down', items:[{path,name,isDir,size,mtime}], destDir }
   */
  enqueue(fsys, opts) {
    const ids = [];
    for (const it of opts.items) {
      const id = 'x' + (++seq);
      const job = {
        id, sessId: opts.sessId, label: opts.label || '',
        direction: opts.direction,
        name: it.name, src: it.path, isDir: !!it.isDir,
        destDir: opts.destDir,
        status: 'queued', error: null,
        totalBytes: it.isDir ? 0 : (it.size || 0), doneBytes: 0,
        files: it.isDir ? 0 : 1, filesDone: 0, skipped: 0,
        current: '', startedAt: 0, endedAt: 0,
        srcMtime: it.mtime || 0,
        // 텍스트 파일 내용 변환 {remote, local, exts} | null
        convert: opts.convert && opts.convert.remote && opts.convert.local && conv.normPair(opts.convert) ? opts.convert : null,
        converted: 0, resumed: 0,
        tabUid: opts.tabUid || null,
        item: it,
        fsys, cancelled: false, sticky: opts.resume ? 'resume' : null,
      };
      this.jobs.set(id, job);
      if (!this.queues.has(opts.sessId)) this.queues.set(opts.sessId, []);
      this.queues.get(opts.sessId).push(id);
      this.emit(job, true);
      ids.push(id);
    }
    this.pump(opts.sessId);
    return ids;
  }

  async pump(sessId) {
    if (this.running.has(sessId)) return;
    const q = this.queues.get(sessId) || [];
    const id = q.shift();
    if (!id) return;
    const job = this.jobs.get(id);
    if (!job || job.status !== 'queued') return this.pump(sessId);
    this.running.set(sessId, id);
    try {
      await this.runJob(job);
      job.status = job.cancelled ? 'cancelled' : (job.skipped && job.filesDone === 0 && job.files > 0 ? 'skipped' : 'done');
    } catch (e) {
      job.status = job.cancelled ? 'cancelled' : 'error';
      if (!job.cancelled) job.error = e.message || String(e);
    }
    job.endedAt = Date.now();
    job.current = '';
    this.emit(job, true);
    this.send('xfer:finished', { sessId, direction: job.direction, destDir: job.destDir, status: job.status });
    this.running.delete(sessId);
    this.pump(sessId);
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      this.emit(job, true);
    } else if (job.status === 'running') {
      job.cancelled = true;
      // 대기 중인 "덮어쓰기?" 질문이 있으면 취소
      for (const [k, a] of this.asks) if (a.jobId === id) { a.resolve({ action: 'cancel' }); this.asks.delete(k); }
      job.fsys.abortTransfers();
    }
  }

  /** 실패/취소된 작업 다시 하기: 받다 만 파일은 이어받고, 다 받은 파일은 건너뜀 */
  retry(id, fsys, sessId) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('작업이 없습니다.');
    if (['queued', 'running'].includes(job.status)) throw new Error('아직 진행 중인 작업입니다.');
    this.jobs.delete(id);
    return this.enqueue(fsys, {
      sessId, label: job.label, direction: job.direction, items: [job.item], destDir: job.destDir,
      convert: job.convert, tabUid: job.tabUid, resume: true,
    });
  }

  cancelSession(sessId) {
    for (const j of this.jobs.values()) if (j.sessId === sessId && (j.status === 'queued' || j.status === 'running')) this.cancel(j.id);
  }

  clearFinished() {
    for (const [id, j] of this.jobs) if (!['queued', 'running'].includes(j.status)) this.jobs.delete(id);
  }

  answer(askId, resp) {
    const a = this.asks.get(askId);
    if (!a) return;
    this.asks.delete(askId);
    a.resolve(resp);
  }

  /** 같은 이름 충돌 처리. return 'overwrite' | 'skip' | {rename: newPath} */
  async resolveConflict(job, src, dst, existing) {
    let pol = job.sticky || this.policy;
    if (pol === 'newer') {
      const differs = existing.size !== src.size || (src.mtime && existing.mtime && Math.abs(existing.mtime - src.mtime) > 2000 && src.mtime > existing.mtime);
      return differs ? 'overwrite' : 'skip';
    }
    if (pol === 'resume') {
      // 받다 만(더 작은) 파일은 이어받기, 크기가 같으면 이미 끝난 것으로 보고 건너뜀, 더 크면 덮어쓰기
      if ((existing.size || 0) < (src.size || 0)) return 'resume';
      return existing.size === src.size ? 'skip' : 'overwrite';
    }
    if (pol === 'overwrite' || pol === 'skip') return pol;
    if (pol === 'rename') return 'rename';
    // ask
    const askId = 'a' + (++this.askSeq);
    const resp = await new Promise((resolve) => {
      this.asks.set(askId, { jobId: job.id, resolve });
      this.send('xfer:ask', {
        askId, jobId: job.id, direction: job.direction, dst,
        src: { size: src.size, mtime: src.mtime }, existing: { size: existing.size, mtime: existing.mtime },
        canResume: (existing.size || 0) > 0 && existing.size < src.size,
      });
    });
    if (resp.action === 'cancel') { job.cancelled = true; throw new Error('cancelled'); }
    if (resp.applyAll) job.sticky = resp.action;
    if (resp.action === 'newer' || (resp.action === 'resume' && resp.applyAll)) { job.sticky = resp.action; return this.resolveConflict(job, src, dst, existing); }
    if (resp.action === 'resume') return existing.size < src.size ? 'resume' : 'overwrite';
    return resp.action;
  }

  async runJob(job) {
    job.status = 'running';
    job.startedAt = Date.now();
    this.emit(job, true);
    if (job.direction === 'down') await this.runDownload(job);
    else await this.runUpload(job);
  }

  /* -------- 다운로드: 원격 → 로컬 -------- */
  async runDownload(job) {
    const f = job.fsys;
    const plan = []; // {src, dst, size, mtime}
    const dirs = [];
    const rootDst = path.join(job.destDir, safeLocalName(job.name));
    if (job.isDir) {
      job.current = '목록 수집 중…';
      this.emit(job, true);
      const walk = async (rdir, ldir) => {
        if (job.cancelled) throw new Error('cancelled');
        dirs.push(ldir);
        const kids = await f.xlist(rdir);
        for (const k of kids) {
          const ld = path.join(ldir, safeLocalName(k.name));
          if (k.isDir && !k.isLink) await walk(k.path, ld);
          else if (k.isDir && k.isLink) continue; // 링크된 폴더는 순환 위험 → 건너뜀
          else { plan.push({ src: k.path, dst: ld, size: k.size, mtime: k.mtime }); job.totalBytes += k.size; job.files++; }
        }
        this.emit(job);
      };
      await walk(job.src, rootDst);
      for (const d of dirs) fs.mkdirSync(d, { recursive: true });
    } else {
      plan.push({ src: job.src, dst: rootDst, size: job.totalBytes, mtime: job.srcMtime });
    }

    for (const item of plan) {
      if (job.cancelled) throw new Error('cancelled');
      let dst = item.dst;
      let st = null;
      let offset = 0;
      try { st = fs.statSync(dst); } catch (_) {}
      const convertThis = job.convert && conv.isCandidate(dst, conv.parseExts(job.convert.exts));
      if (st) {
        const r = await this.resolveConflict(job, item, dst, { size: st.size, mtime: st.mtimeMs });
        if (r === 'skip') { job.skipped++; job.doneBytes += item.size; this.emit(job); continue; }
        if (r === 'rename') dst = uniqueLocal(dst);
        if (r === 'resume' && !convertThis && st.size < item.size) offset = st.size; // 변환 대상은 처음부터
      }
      job.current = item.src + (offset ? `  (이어받기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
      const base = job.doneBytes;
      this.emit(job, true);
      await f.download(item.src, dst, (n) => { job.doneBytes = base + n; this.emit(job); }, item.mtime, offset);
      if (offset) job.resumed++;
      if (convertThis) {
        try {
          const r = conv.convertFile(dst, dst, job.convert.remote, job.convert.local);
          if (r.changed) job.converted++;
        } catch (_) { /* 변환 실패 시 원본 그대로 둠 */ }
      }
      job.doneBytes = base + item.size;
      job.filesDone++;
      this.emit(job);
    }
  }

  /* -------- 업로드: 로컬 → 원격 -------- */
  async runUpload(job) {
    const f = job.fsys;
    const plan = [];
    const dirs = [];
    const rootDst = posix.join(job.destDir, job.name);
    if (job.isDir) {
      job.current = '목록 수집 중…';
      this.emit(job, true);
      const walk = async (ldir, rdir) => {
        if (job.cancelled) throw new Error('cancelled');
        dirs.push(rdir);
        const ents = await fs.promises.readdir(ldir, { withFileTypes: true });
        for (const e of ents) {
          const lp = path.join(ldir, e.name);
          const rp = posix.join(rdir, e.name);
          let st;
          try { st = await fs.promises.stat(lp); } catch (_) { continue; }
          if (st.isDirectory()) { if (!e.isSymbolicLink()) await walk(lp, rp); }
          else { plan.push({ src: lp, dst: rp, size: st.size, mtime: st.mtimeMs }); job.totalBytes += st.size; job.files++; }
        }
        this.emit(job);
      };
      await walk(job.src, rootDst);
      for (const d of dirs) {
        if (job.cancelled) throw new Error('cancelled');
        job.current = '폴더 생성: ' + d;
        this.emit(job);
        await f.xmkdir(d);
      }
    } else {
      let st = null;
      try { st = fs.statSync(job.src); } catch (e) { throw new Error('로컬 파일을 읽을 수 없습니다: ' + job.src); }
      job.totalBytes = st.size;
      plan.push({ src: job.src, dst: rootDst, size: st.size, mtime: st.mtimeMs });
    }

    // 원격 대상 폴더별 기존 파일 목록(충돌 검사용) 캐시
    const listings = new Map();
    const existingOf = async (rp) => {
      const dir = posix.dirname(rp);
      if (!listings.has(dir)) {
        let m = new Map();
        try { for (const e of await f.xlist(dir)) m.set(e.name, e); } catch (_) {}
        listings.set(dir, m);
      }
      return listings.get(dir).get(posix.basename(rp));
    };

    for (const item of plan) {
      if (job.cancelled) throw new Error('cancelled');
      let dst = item.dst;
      let offset = 0;
      const convertThis = job.convert && conv.isCandidate(item.src, conv.parseExts(job.convert.exts));
      const ex = await existingOf(dst);
      if (ex) {
        if (ex.isDir) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dst);
        const r = await this.resolveConflict(job, item, dst, { size: ex.size, mtime: ex.mtime });
        if (r === 'skip') { job.skipped++; job.doneBytes += item.size; this.emit(job); continue; }
        if (r === 'resume' && !convertThis && ex.size < item.size) offset = ex.size;
        if (r === 'rename') {
          const names = listings.get(posix.dirname(dst));
          dst = uniqueName(dst, (n) => names.has(n), posix);
        }
      }
      job.current = item.src + (offset ? `  (이어 올리기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
      const base = job.doneBytes;
      this.emit(job, true);
      let srcFile = item.src;
      let tmp = null;
      if (convertThis) {
        try {
          const r = conv.convertBuffer(fs.readFileSync(item.src), job.convert.local, job.convert.remote);
          if (r.changed) {
            tmp = path.join(os.tmpdir(), `rm-conv-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
            fs.writeFileSync(tmp, r.buf);
            srcFile = tmp;
            job.converted++;
          }
        } catch (_) { /* 변환 실패 시 원본 그대로 업로드 */ }
      }
      try {
        await f.upload(srcFile, dst, (n) => { job.doneBytes = base + Math.min(n, item.size); this.emit(job); }, item.mtime, offset);
        if (offset) job.resumed++;
      } finally {
        if (tmp) { try { fs.unlinkSync(tmp); } catch (_) {} }
      }
      job.doneBytes = base + item.size;
      job.filesDone++;
      this.emit(job);
    }
  }
}

function uniqueName(p, exists, P) {
  const dir = P.dirname(p), ext = P.extname(p), base = P.basename(p, ext);
  for (let i = 1; i < 10000; i++) {
    const n = `${base} (${i})${ext}`;
    if (!exists(n)) return P.join(dir, n);
  }
  return p;
}

function uniqueLocal(p) {
  return uniqueName(p, (n) => fs.existsSync(path.join(path.dirname(p), n)), path);
}

module.exports = { TransferManager };
