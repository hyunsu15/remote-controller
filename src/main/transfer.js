'use strict';
/**
 * 전송 대기열.
 * - 세션(파일 관리자 탭)마다 하나의 순차 큐, 세션끼리는 병렬
 * - 폴더는 하나의 작업으로 묶어서 재귀 전송 (전체 바이트/파일 수 진행률)
 * - 같은 이름이 있을 때: ask(물어보기) / overwrite / skip / newer(다르거나 새로운 경우만)
 * - direction 'copy' / 'move': 내 PC 안에서 복사·이동 (되돌리기 기록을 남김)
 * - direction 'relay': 서버 간 전송. 보내는 서버(srcFs)에서 읽는 스트림을 받는 서버(fsys)에 바로 쓴다
 *   (내 PC 디스크를 거치지 않음, 내용은 바이트 그대로). 대기열은 받는 쪽 세션 것을 쓴다.
 * - direction 'scopy': 한 서버 안에서 복사. item { as: 받을 이름, over: 같은 이름을 덮어씀 } 은 화면에서 미리 정한다.
 *   임시 이름으로 다 만든 뒤 이름을 바꾸므로, 실패하거나 취소하면 아무것도 남지 않는다.
 * - 폴더 동기화: item.plan 에 [{src, dst, size, mtime, expect}] 를 주면 그 파일들만 한 작업으로 처리한다.
 *   expect(비교할 때 본 받는 쪽 파일, 없었으면 null)와 달라졌으면 덮어쓰지 않고, 파일 하나가 실패해도 나머지는 계속한다.
 *   item.dels 는 복사가 모두 성공한 뒤에만 지운다.
 */
const fs = require('fs');
const path = require('path');
const posix = path.posix;
const os = require('os');
const { safeLocalName, isNetworkFresh } = require('./localfs');
const conv = require('./convert');
const { Transform, pipeline } = require('stream');

let seq = 0;

// 이어받기 전에 견주는 양: 맨 앞, 그리고 끊긴 곳 바로 앞 (빠른 전송은 1MB 안에서 순서 없이 쓰므로 그만큼은 본다)
const HEAD = 64 * 1024;
const TAIL = 1024 * 1024;

/** 내 PC 파일의 start 부터 len 바이트 */
async function readLocalRange(p, start, len) {
  const h = await fs.promises.open(p, 'r');
  try {
    const buf = Buffer.alloc(len);
    let n = 0;
    while (n < len) {
      const { bytesRead } = await h.read(buf, n, len - n, start + n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    return buf.subarray(0, n);
  } finally { await h.close(); }
}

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
    const { fsys, srcFs, relayAbort, cancelled, sticky, lastEmit, item, undo, group, ...rest } = job;
    rest.canUndo = !!(undo && (undo.created.length || undo.moved.length)) && !job.undone;
    return rest;
  }

  /** 내 PC 안에서 복사/이동. opts: { tabUid, label, move, items, destDir } */
  enqueueLocal(opts) {
    return this.enqueue(localAdapter(), {
      sessId: 'local:' + (opts.tabUid || ''), label: opts.label || '내 PC', tabUid: opts.tabUid,
      direction: opts.move ? 'move' : 'copy', items: opts.items, destDir: opts.destDir, local: true,
    });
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
    const group = { sticky: null, jobs: [] }; // 한 번에 고른 것들: "나머지에도 적용"이 여기까지 미친다
    for (const it of opts.items) {
      const id = 'x' + (++seq);
      const job = {
        id, sessId: opts.sessId, label: opts.label || '',
        direction: opts.direction,
        name: it.name, src: it.path, isDir: !!it.isDir,
        destDir: opts.destDir,
        status: 'queued', error: null,
        totalBytes: it.isDir ? 0 : (it.size || 0), doneBytes: 0,
        files: it.plan ? it.plan.length : it.isDir ? 0 : 1, filesDone: 0, skipped: 0,
        renamed: 0, savedAs: opts.direction === 'scopy' && it.as && it.as !== it.name ? it.as : '', // 같은 이름이 있어 새 이름으로 저장한 것
        viaPc: false, linksSkipped: 0, // 서버 안에서 복사
        changed: 0, deleted: 0, // 폴더 동기화
        current: '', startedAt: 0, endedAt: 0,
        srcMtime: it.mtime || 0,
        // 텍스트 파일 내용 변환 {remote, local, exts} | null
        convert: opts.convert && opts.convert.remote && opts.convert.local && conv.normPair(opts.convert) ? opts.convert : null,
        converted: 0, resumed: 0,
        tabUid: opts.tabUid || null,
        local: !!opts.local,
        srcFs: opts.srcFs || null, srcSessId: opts.srcSessId || null, srcLabel: opts.srcLabel || '',
        item: it,
        fsys, cancelled: false, sticky: opts.resume && !it.plan ? 'resume' : null,
        group,
      };
      group.jobs.push(job);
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
      for (const [k, a] of this.asks) if (a.jobId === id) { a.resolve({ action: 'cancel', one: true }); this.asks.delete(k); }
      if (job.relayAbort) job.relayAbort();
      job.fsys.abortTransfers();
    }
  }

  /** 실패/취소된 작업 다시 하기: 받다 만 파일은 이어받고, 다 받은 파일은 건너뜀 */
  retry(id, fsys, sessId, getFs) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('작업이 없습니다.');
    if (['queued', 'running'].includes(job.status)) throw new Error('아직 진행 중인 작업입니다.');
    this.jobs.delete(id);
    if (job.local) return this.enqueueLocal({ tabUid: job.tabUid, label: job.label, move: job.direction === 'move', items: [job.item], destDir: job.destDir });
    let srcFs = null;
    if (job.direction === 'relay') {
      try { srcFs = getFs(job.srcSessId); } catch (_) { this.jobs.set(id, job); throw new Error('보내는 서버의 파일 탭이 닫혀 다시 할 수 없습니다. 그 서버 탭을 다시 열고 보내세요.'); }
    }
    let item = job.item;
    if (item.plan) { // 동기화: 아직 못 한 파일만
      const plan = item.plan.filter((x) => !x.done);
      item = { ...item, plan, size: plan.reduce((a, x) => a + x.size, 0) };
    }
    return this.enqueue(fsys, {
      sessId, label: job.label, direction: job.direction, items: [item], destDir: job.destDir,
      convert: job.convert, tabUid: job.tabUid, resume: true,
      srcFs, srcSessId: job.srcSessId, srcLabel: job.srcLabel,
    });
  }

  cancelSession(sessId) {
    // 보내는 쪽 탭이 닫혀도 그 서버에서 읽던 서버 간 전송은 멈춘다
    for (const j of this.jobs.values()) if ((j.sessId === sessId || j.srcSessId === sessId) && (j.status === 'queued' || j.status === 'running')) this.cancel(j.id);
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

  /**
   * 받는 쪽의 더 작은 파일이 정말 보내는 파일의 앞부분인지 (중간에 끊긴 것인지).
   * 이름만 같은 다른 파일에 이어 붙이면 두 파일이 섞이므로, 읽어 볼 수 없을 때도 아니라고 본다.
   */
  async isPartial(job, src, dst, size) {
    const reader = (local, f) => (local ? readLocalRange : (p, a, n) => f.readRange(p, a, n));
    const readSrc = reader(job.direction === 'up', job.srcFs || job.fsys);
    const readDst = reader(job.direction === 'down', job.fsys);
    const parts = size <= HEAD + TAIL ? [[0, size]] : [[0, HEAD], [size - TAIL, TAIL]];
    job.current = '이어받을 수 있는지 확인: ' + src.src;
    this.emit(job, true);
    try {
      for (const [start, len] of parts) {
        const a = await readSrc(src.src, start, len);
        if (job.cancelled) break;
        const b = await readDst(dst, start, len);
        if (a.length !== len || !a.equals(b)) return false;
      }
    } catch (e) {
      if (!job.cancelled && job.fsys.closed) throw e;
      if (!job.cancelled) return false;
    }
    if (job.cancelled) throw new Error('cancelled');
    return true;
  }

  /** 새 이름으로 저장함: 화면에 실제 이름을 알려 준다 */
  noteRename(job, name) {
    job.renamed++;
    if (!job.isDir) job.savedAs = name;
  }

  /** 같은 이름 충돌 처리. next(): "새 이름으로" 를 고르면 쓸 이름. return 'overwrite' | 'skip' | 'rename' | 'resume' */
  async resolveConflict(job, src, dst, existing, next) {
    if (job.item.plan) {
      const x = src.expect;
      if (src.started || (x && x.size === existing.size && Math.abs((x.mtime || 0) - (existing.mtime || 0)) <= 2000)) return 'overwrite';
      job.changed++;
      return 'skip';
    }
    let pol = job.sticky || job.group.sticky || this.policy;
    const smaller = !job.local && (existing.size || 0) > 0 && existing.size < src.size;
    // 끊긴 파일인지: 필요할 때 한 번만 확인. 내용을 변환해 보내는 파일은 원본과 견줄 수 없고 어차피 처음부터 다시 보낸다
    const converts = !!job.convert && conv.isCandidate(dst, conv.parseExts(job.convert.exts));
    let partial = converts ? false : null;
    if (pol === 'newer') {
      const differs = existing.size !== src.size || (src.mtime && existing.mtime && Math.abs(existing.mtime - src.mtime) > 2000 && src.mtime > existing.mtime);
      return differs ? 'overwrite' : 'skip';
    }
    if (pol === 'resume' && job.local) return existing.size === src.size && Math.abs((existing.mtime || 0) - (src.mtime || 0)) < 2000 ? 'skip' : 'overwrite';
    if (pol === 'resume') {
      // 받다 만(더 작은) 파일은 이어받기, 크기가 같으면 이미 끝난 것으로 보고 건너뜀, 더 크면 덮어쓰기
      if (existing.size === src.size) return 'skip';
      if (!smaller || converts) return 'overwrite';
      partial = await this.isPartial(job, src, dst, existing.size);
      if (partial) return 'resume';
      pol = this.policy === 'resume' ? 'ask' : this.policy; // 이름만 같은 다른 파일
      if (pol === 'newer') return 'overwrite'; // 크기가 다르다
    }
    if (pol === 'overwrite' || pol === 'skip') return pol;
    if (pol === 'rename') return 'rename';
    // ask
    if (partial === null) partial = smaller && await this.isPartial(job, src, dst, existing.size);
    const waiting = job.group.jobs.filter((j) => j.status === 'queued').length; // 같이 고른 것 중 아직 시작하지 않은 것
    const askId = 'a' + (++this.askSeq);
    const resp = await new Promise((resolve) => {
      this.asks.set(askId, { jobId: job.id, resolve });
      this.send('xfer:ask', {
        askId, jobId: job.id, direction: job.direction, dst,
        src: { size: src.size, mtime: src.mtime }, existing: { size: existing.size, mtime: existing.mtime },
        many: job.isDir || waiting > 0, waiting, // 폴더이거나 여러 개를 골랐으면 물어볼 파일이 더 있을 수 있음
        canResume: partial, newName: next(),
      });
    });
    if (resp.action === 'cancel') {
      job.cancelled = true;
      // 창에서 취소하면 함께 고른 것 모두. 전송 목록의 ✕ 로 하나만 멈춘 것(one)은 그것만
      if (!resp.one) for (const j of job.group.jobs) if (j.status === 'queued') this.cancel(j.id);
      throw new Error('cancelled');
    }
    if (resp.applyAll) { job.sticky = resp.action; job.group.sticky = resp.action; }
    if (resp.action === 'newer') { job.sticky = 'newer'; return this.resolveConflict(job, src, dst, existing, next); }
    if (resp.action === 'resume') return partial ? 'resume' : 'overwrite';
    return resp.action;
  }

  /** 계획의 파일을 차례로. 동기화는 하나가 실패해도 나머지를 계속하고 실패 목록을 돌려준다 */
  async eachFile(job, plan, one) {
    const failed = [];
    for (const item of plan) {
      if (job.cancelled) throw new Error('cancelled');
      const base = job.doneBytes;
      try { await one(item); item.done = true; } catch (e) {
        if (!job.item.plan || job.cancelled || job.fsys.closed) throw e;
        failed.push(`${item.src}: ${e.message}`);
        job.doneBytes = base;
      }
    }
    return failed;
  }

  /** 동기화 마무리: 받는 쪽에만 있던 것 지우기 (복사가 모두 성공했을 때만), 실패가 있으면 오류로 */
  async finishPlan(job, failed) {
    const dels = job.item.dels || [];
    if (failed.length) throw new Error(`${failed.length}개 실패${dels.length ? ' (삭제는 하지 않았습니다)' : ''} — ${failed.slice(0, 3).join(' / ')}`);
    const f = job.fsys;
    const up = job.direction === 'up';
    const seen = new Map();
    const same = (a, b) => a.size === b.size && Math.abs((a.mtime || 0) - (b.mtime || 0)) <= 2000;
    for (const d of dels) {
      if (job.cancelled) throw new Error('cancelled');
      job.current = '삭제: ' + d.path;
      this.emit(job);
      try {
        if (up) {
          if (d.isDir) { if (!(await f.xlist(d.path)).length) { await f.remove(d.path, true); job.deleted++; } continue; }
          const dir = posix.dirname(d.path);
          if (!seen.has(dir)) seen.set(dir, new Map((await f.xlist(dir)).map((e) => [e.path, e])));
          const now = seen.get(dir).get(d.path);
          if (!now) continue;
          if (now.isDir || now.isLink || !same(now, d)) { job.changed++; continue; }
          await f.remove(d.path, false);
        } else {
          let st;
          try { st = await fs.promises.lstat(d.path); } catch (_) { continue; }
          if (d.isDir) { try { await fs.promises.rmdir(d.path); job.deleted++; } catch (_) { /* 남은 것이 있으면 그대로 */ } continue; }
          if (!st.isFile() || !same({ size: st.size, mtime: st.mtimeMs }, d)) { job.changed++; continue; }
          await this.discardLocal(d.path);
        }
        job.deleted++;
      } catch (e) {
        if (job.cancelled || f.closed) throw e;
        failed.push(`${d.path}: ${e.message}`);
      }
    }
    if (failed.length) throw new Error(`삭제 ${failed.length}개 실패 — ${failed.slice(0, 3).join(' / ')}`);
  }

  /** 내 PC 파일 지우기: 휴지통으로 (공유 폴더는 휴지통이 없어 바로) */
  async discardLocal(p) {
    if (await isNetworkFresh(p)) await fs.promises.rm(p); else await require('electron').shell.trashItem(p);
  }

  async runJob(job) {
    job.status = 'running';
    job.startedAt = Date.now();
    this.emit(job, true);
    if (job.local) await this.runLocal(job);
    else if (job.direction === 'down') await this.runDownload(job);
    else if (job.direction === 'relay') await this.runRelay(job);
    else if (job.direction === 'scopy') await this.runServerCopy(job);
    else await this.runUpload(job);
  }

  /* -------- 서버 → 서버 (내 PC 를 거치지 않고 스트림으로) -------- */
  async runRelay(job) {
    const src = job.srcFs;
    const dst = job.fsys;
    if (!src) throw new Error('보내는 서버 연결이 없습니다.');
    const plan = [];
    const dirs = [];
    const rootDst = posix.join(job.destDir, job.name);
    if (job.isDir) {
      job.current = '목록 수집 중…';
      this.emit(job, true);
      const walk = async (sdir, ddir) => {
        if (job.cancelled) throw new Error('cancelled');
        dirs.push(ddir);
        for (const k of await src.xlist(sdir)) {
          const dp = posix.join(ddir, k.name);
          if (k.isDir) { if (!k.isLink) await walk(k.path, dp); continue; } // 링크된 폴더는 순환 위험 → 건너뜀
          plan.push({ src: k.path, dst: dp, size: k.size || 0, mtime: k.mtime || 0 });
          job.totalBytes += k.size || 0;
          job.files++;
        }
        this.emit(job);
      };
      await walk(job.src, rootDst);
      for (const d of dirs) {
        if (job.cancelled) throw new Error('cancelled');
        job.current = '폴더 생성: ' + d;
        this.emit(job);
        await dst.xmkdir(d);
      }
    } else {
      plan.push({ src: job.src, dst: rootDst, size: job.item.size || 0, mtime: job.item.mtime || 0 });
      job.totalBytes = job.item.size || 0;
    }

    const listings = new Map();
    const existingOf = async (rp) => {
      const dir = posix.dirname(rp);
      if (!listings.has(dir)) {
        const m = new Map();
        try { for (const e of await dst.xlist(dir)) m.set(e.name, e); } catch (_) {}
        listings.set(dir, m);
      }
      return listings.get(dir).get(posix.basename(rp));
    };

    for (const item of plan) {
      if (job.cancelled) throw new Error('cancelled');
      let dstPath = item.dst;
      let offset = 0;
      const ex = await existingOf(dstPath);
      if (ex) {
        if (ex.isDir) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dstPath);
        const fresh = () => { const names = listings.get(posix.dirname(dstPath)); return uniqueName(dstPath, (n) => names.has(n), posix); };
        const r = await this.resolveConflict(job, item, dstPath, { size: ex.size, mtime: ex.mtime }, () => posix.basename(fresh()));
        if (r === 'skip') { job.skipped++; job.doneBytes += item.size; this.emit(job); continue; }
        if (r === 'resume' && ex.size < item.size) offset = ex.size;
        if (r === 'rename') { dstPath = fresh(); this.noteRename(job, posix.basename(dstPath)); }
      }
      job.current = item.src + ' → ' + dstPath + (offset ? `  (이어 보내기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
      const base = job.doneBytes;
      this.emit(job, true);
      await this.pipeFile(job, src, dst, item, dstPath, offset, base);
      if (offset) job.resumed++;
      job.doneBytes = base + item.size;
      job.filesDone++;
      this.emit(job);
    }
  }

  /** src 에서 읽는 대로 dst 에 쓴다 */
  async pipeFile(job, src, dst, item, dstPath, offset, base) {
    const rs = await src.readStream(item.src, offset);
    let n = offset;
    const counter = new Transform({
      transform: (chunk, _e, cb) => { n += chunk.length; job.doneBytes = base + Math.min(n, item.size); this.emit(job); cb(null, chunk); },
    });
    job.relayAbort = () => { try { rs.destroy(new Error('cancelled')); } catch (_) {} };
    pipeline(rs, counter, () => {});
    try {
      await dst.writeFrom(counter, dstPath, item.mtime, offset);
    } catch (e) {
      if (job.cancelled) throw new Error('cancelled');
      throw new Error(`${item.src}: ${e.message}`);
    } finally {
      job.relayAbort = null;
      try { rs.destroy(); } catch (_) {}
    }
  }

  /* -------- 한 서버 안에서 복사 -------- */
  async runServerCopy(job) {
    const f = job.fsys, it = job.item;
    const to = posix.join(job.destDir, it.as || job.name);
    if ((job.destDir + '/').startsWith(job.src + '/')) throw new Error('폴더를 자기 자신 안으로 복사할 수 없습니다.');
    if (it.tmp) await f.discard(it.tmp).catch(() => {}); // 다시 시도: 연결이 끊겨 못 지운 것
    const tmp = it.tmp = posix.join(job.destDir, `${f.oneWay ? '' : '.'}rm-copy-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`); // FTP 는 점으로 시작하는 이름을 목록에서 빼는 서버가 많다
    try {
      job.current = '서버에서 복사 중…';
      this.emit(job, true);
      let ok = await f.canCopy();
      if (job.cancelled) throw new Error('cancelled');
      if (ok) {
        ok = await f.copyOnServer(job.src, tmp, job.isDir, {
          stop: (fn) => { job.relayAbort = fn; if (job.cancelled) fn(); },
          total: (n) => { job.totalBytes = n; this.emit(job); },
          bytes: (n) => { job.doneBytes = job.totalBytes ? Math.min(n, job.totalBytes * 0.99) : n; this.emit(job); },
        });
      }
      job.relayAbort = null;
      if (job.cancelled) throw new Error('cancelled');
      if (!ok) await this.copyThroughPc(job, tmp);
      if (job.cancelled) throw new Error('cancelled');
      f.keepRawName(job.src, to);
      await f.rename(tmp, to, !!it.over);
      it.tmp = null;
      if (!job.viaPc) { job.doneBytes = job.totalBytes = Math.max(job.totalBytes, job.doneBytes); job.files = job.filesDone = 1; }
    } catch (e) {
      job.relayAbort = null;
      if (f.closed) throw new Error('복사하는 중에 연결이 끊겼습니다. 다시 시도하면 처음부터 복사합니다.');
      try { await f.discard(tmp); it.tmp = null; } catch (_) {
        if (!job.cancelled) throw new Error(`${e.message} (만들던 ${tmp} 이(가) 서버에 남아 있습니다)`);
      }
      throw e;
    }
  }

  /** 서버에서 명령을 실행할 수 없을 때(FTP, SFTP 전용 계정): 내 PC 로 읽어 다시 쓴다 */
  async copyThroughPc(job, tmp) {
    const f = job.fsys, dirs = [], plan = [];
    job.viaPc = true;
    job.current = '목록 수집 중…';
    this.emit(job, true);
    if (job.isDir) {
      job.totalBytes = 0; job.files = 0;
      const walk = async (sdir, ddir, mode) => {
        if (job.cancelled) throw new Error('cancelled');
        dirs.push({ path: ddir, mode });
        for (const k of await f.xlist(sdir)) {
          const dp = posix.join(ddir, k.name);
          if (k.isDir && k.isLink) { job.linksSkipped++; continue; } // 순환 위험
          if (k.isDir) { await walk(k.path, dp, k.mode); continue; }
          plan.push({ src: k.path, dst: dp, size: k.size || 0, mtime: k.mtime || 0, mode: k.mode });
          job.totalBytes += k.size || 0;
          job.files++;
        }
        this.emit(job);
      };
      await walk(job.src, tmp, job.item.mode);
    } else plan.push({ src: job.src, dst: tmp, size: job.item.size || 0, mtime: job.item.mtime || 0, mode: job.item.mode });
    // 권한도 그대로 (FTP 는 대개 바꿀 수 없으므로 두고, 폴더는 안에 쓸 수 있어야 한다)
    const chmod = async (p, mode) => { if (f.kind === 'sftp' && mode != null) await f.chmod(p, mode & 0o777).catch(() => {}); };
    for (const d of dirs) {
      if (job.cancelled) throw new Error('cancelled');
      await f.xmkdir(d.path);
      await chmod(d.path, d.mode == null ? null : d.mode | 0o700);
    }
    const spool = path.join(os.tmpdir(), `rm-copy-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    try {
      for (const item of plan) {
        if (job.cancelled) throw new Error('cancelled');
        job.current = item.src + ' (이 PC 를 거쳐 복사)';
        this.emit(job, true);
        const base = job.doneBytes, half = (from) => (n) => { job.doneBytes = base + from + Math.floor(Math.min(n, item.size) / 2); this.emit(job); };
        if (f.oneWay) {
          await f.download(item.src, spool, half(0));
          if (job.cancelled) throw new Error('cancelled');
          await f.upload(spool, item.dst, half(Math.floor(item.size / 2)), item.mtime);
        } else await this.pipeFile(job, f, f, item, item.dst, 0, base);
        await chmod(item.dst, item.mode);
        job.doneBytes = base + item.size;
        job.filesDone++;
        this.emit(job);
      }
    } finally { fs.rmSync(spool, { force: true }); }
  }

  /* -------- 내 PC 안에서 복사 / 이동 -------- */
  async runLocal(job) {
    const move = job.direction === 'move';
    const src = job.src;
    const destDir = job.destDir;
    const undo = job.undo = { created: [], moved: [], dirsCreated: [], dirsRemoved: [], overwritten: 0 };
    let st;
    try { st = await fs.promises.lstat(src); } catch (_) { throw new Error('원본이 없습니다 (지워졌거나 옮겨졌을 수 있습니다): ' + src); }
    const isDir = st.isDirectory();
    if (isDir) {
      const rel = path.relative(src, destDir);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) throw new Error('폴더를 자기 자신 안으로 복사하거나 옮길 수 없습니다.');
    }
    let rootDst = path.join(destDir, job.name);
    const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
    if (same(path.dirname(src), destDir)) {
      if (move) { job.current = '같은 폴더라 옮길 필요가 없습니다.'; job.skipped++; job.files = 1; return; }
      rootDst = copyName(rootDst); // 같은 폴더에 복사 → "이름 - 복사본"
    }
    const rootExisted = fs.existsSync(rootDst);

    // 같은 드라이브 이동은 이름만 바꾸면 끝 (폴더도 한 번에)
    if (move && !rootExisted) {
      try {
        await fs.promises.rename(src, rootDst);
        undo.moved.push([src, rootDst]);
        job.files = job.filesDone = 1;
        job.doneBytes = job.totalBytes;
        return;
      } catch (e) {
        if (e.code !== 'EXDEV') throw friendlyFsError(e, src);
      }
    }

    // 목록 만들기
    const plan = [];
    const dirs = [];
    if (isDir) {
      job.current = '목록 수집 중…';
      this.emit(job, true);
      job.totalBytes = 0; job.files = 0;
      const walk = async (sdir, ddir) => {
        if (job.cancelled) throw new Error('cancelled');
        dirs.push([sdir, ddir]);
        const ents = await fs.promises.readdir(sdir, { withFileTypes: true });
        for (const e of ents) {
          const sp = path.join(sdir, e.name), dp = path.join(ddir, e.name);
          if (e.isSymbolicLink()) continue; // 링크는 건너뜀 (순환 위험)
          if (e.isDirectory()) await walk(sp, dp);
          else {
            let s2; try { s2 = await fs.promises.stat(sp); } catch (_) { continue; }
            plan.push({ src: sp, dst: dp, size: s2.size, mtime: s2.mtimeMs, atime: s2.atimeMs });
            job.totalBytes += s2.size; job.files++;
          }
        }
        this.emit(job);
      };
      await walk(src, rootDst);
      for (const [, d] of dirs) {
        if (!fs.existsSync(d)) { fs.mkdirSync(d, { recursive: true }); if (rootExisted) undo.dirsCreated.push(d); }
        else if (!fs.statSync(d).isDirectory()) throw new Error('같은 이름의 파일이 있어 폴더를 만들 수 없습니다: ' + d);
      }
      if (!rootExisted) { if (move) undo.dirsCreated.push(...dirs.map((x) => x[1])); else undo.created.push(rootDst); }
    } else {
      job.totalBytes = st.size; job.files = 1;
      plan.push({ src, dst: rootDst, size: st.size, mtime: st.mtimeMs, atime: st.atimeMs });
    }

    for (const item of plan) {
      if (job.cancelled) throw new Error('cancelled');
      let dst = item.dst;
      let ex = null;
      try { ex = fs.statSync(dst); } catch (_) {}
      if (ex) {
        if (ex.isDirectory()) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dst);
        if (same(item.src, dst)) { job.skipped++; job.doneBytes += item.size; continue; }
        const r = await this.resolveConflict(job, item, dst, { size: ex.size, mtime: ex.mtimeMs }, () => path.basename(uniqueLocal(dst)));
        if (r === 'skip') { job.skipped++; job.doneBytes += item.size; this.emit(job); continue; }
        if (r === 'rename') { dst = uniqueLocal(dst); ex = null; this.noteRename(job, path.basename(dst)); } else undo.overwritten++;
      }
      job.current = item.src;
      const base = job.doneBytes;
      this.emit(job, true);
      let done = false;
      if (move) {
        try { await fs.promises.rename(item.src, dst); done = true; } catch (e) { if (e.code !== 'EXDEV') throw friendlyFsError(e, item.src); }
      }
      if (!done) {
        await copyFileProgress(job, item.src, dst, item.size, (n) => { job.doneBytes = base + n; this.emit(job); });
        try { await fs.promises.utimes(dst, new Date(item.atime || item.mtime), new Date(item.mtime)); } catch (_) {}
        if (move) {
          try { await fs.promises.unlink(item.src); } catch (e) { throw friendlyFsError(e, item.src); }
        }
      }
      if (move) undo.moved.push([item.src, dst]);
      else if (rootExisted || !isDir) { if (!ex) undo.created.push(dst); }
      job.doneBytes = base + item.size;
      job.filesDone++;
      this.emit(job);
    }
    // 이동: 비워진 원본 폴더 정리 (깊은 것부터)
    if (move && isDir) {
      for (const [d] of dirs.slice().reverse()) {
        try { await fs.promises.rmdir(d); undo.dirsRemoved.push(d); } catch (_) { /* 남은 파일이 있으면 그대로 */ }
      }
    }
  }

  /** 내 PC 복사/이동 되돌리기. 복사한 것은 휴지통으로, 옮긴 것은 제자리로 */
  async undo(ids) {
    const out = { restored: 0, trashed: 0, failed: [], overwritten: 0 };
    const { shell } = require('electron');
    for (const id of ids.slice().reverse()) {
      const job = this.jobs.get(id);
      if (!job || !job.undo || job.undone) continue;
      if (['queued', 'running'].includes(job.status)) throw new Error('작업이 아직 끝나지 않았습니다. 끝난 뒤에 되돌리세요.');
      const u = job.undo;
      out.overwritten += u.overwritten;
      for (const p of u.created.slice().reverse()) {
        try {
          if (!fs.existsSync(p)) continue;
          // 공유 폴더(네트워크)는 휴지통이 없으니 바로 지운다 (이 작업이 만든 복사본이라 괜찮음)
          if (await isNetworkFresh(p)) await fs.promises.rm(p, { recursive: true }); else await shell.trashItem(p);
          out.trashed++;
        } catch (e) { out.failed.push(p + ': ' + e.message); }
      }
      for (const d of u.dirsRemoved.slice().reverse()) { try { fs.mkdirSync(d, { recursive: true }); } catch (_) {} }
      for (const [from, to] of u.moved.slice().reverse()) {
        try {
          if (fs.existsSync(from)) { out.failed.push(`${from}: 원래 자리에 같은 이름이 이미 있습니다`); continue; }
          fs.mkdirSync(path.dirname(from), { recursive: true });
          try { await fs.promises.rename(to, from); } catch (e) {
            if (e.code !== 'EXDEV') throw e;
            await fs.promises.cp(to, from, { recursive: true, preserveTimestamps: true });
            await fs.promises.rm(to, { recursive: true, force: true });
          }
          out.restored++;
        } catch (e) { out.failed.push(`${to}: ${e.message}`); }
      }
      for (const d of u.dirsCreated.slice().reverse()) { try { await fs.promises.rmdir(d); } catch (_) {} }
      job.undone = true;
      this.emit(job, true);
    }
    return out;
  }

  /* -------- 다운로드: 원격 → 로컬 -------- */
  async runDownload(job) {
    const f = job.fsys;
    const plan = []; // {src, dst, size, mtime}
    const dirs = [];
    const rootDst = path.join(job.destDir, safeLocalName(job.name));
    if (job.item.plan) {
      plan.push(...job.item.plan);
      for (const d of job.item.dirs || []) fs.mkdirSync(d, { recursive: true });
    } else if (job.isDir) {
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

    const failed = await this.eachFile(job, plan, async (item) => {
      let dst = item.dst;
      let st = null;
      let offset = 0;
      try { st = fs.statSync(dst); } catch (_) {}
      const convertThis = job.convert && conv.isCandidate(dst, conv.parseExts(job.convert.exts));
      if (st) {
        if (job.item.plan && st.isDirectory()) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dst);
        const r = await this.resolveConflict(job, item, dst, { size: st.size, mtime: st.mtimeMs }, () => path.basename(uniqueLocal(dst)));
        if (r === 'skip') { job.skipped++; job.doneBytes += item.size; this.emit(job); return; }
        if (r === 'rename') { dst = uniqueLocal(dst); this.noteRename(job, path.basename(dst)); }
        if (r === 'resume' && !convertThis && st.size < item.size) offset = st.size; // 변환 대상은 처음부터
      }
      job.current = item.src + (offset ? `  (이어받기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
      const base = job.doneBytes;
      this.emit(job, true);
      if (job.item.plan) { item.started = true; fs.mkdirSync(path.dirname(dst), { recursive: true }); }
      await f.download(item.src, dst, (n) => { job.doneBytes = base + n; this.emit(job); }, item.mtime, offset);
      if (offset) job.resumed++;
      if (convertThis) {
        try {
          const r = conv.convertFile(dst, dst, job.convert.remote, job.convert.local);
          if (r.changed) job.converted++;
          rememberOrig(f, item.src, r.kind);
        } catch (_) { /* 변환 실패 시 원본 그대로 둠 */ }
      }
      job.doneBytes = base + item.size;
      job.filesDone++;
      this.emit(job);
    });
    if (job.item.plan) await this.finishPlan(job, failed);
  }

  /* -------- 업로드: 로컬 → 원격 -------- */
  async runUpload(job) {
    const f = job.fsys;
    const plan = [];
    const dirs = [];
    const rootDst = posix.join(job.destDir, job.name);
    if (job.item.plan) {
      plan.push(...job.item.plan);
      for (const d of job.item.dirs || []) {
        if (job.cancelled) throw new Error('cancelled');
        job.current = '폴더 생성: ' + d;
        this.emit(job);
        await f.xmkdir(d);
      }
    } else if (job.isDir) {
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
      try { st = fs.statSync(job.src); } catch (e) { throw new Error('내 PC 파일을 읽을 수 없습니다: ' + job.src); }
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

    const failed = await this.eachFile(job, plan, async (item) => {
      let dst = item.dst;
      let offset = 0;
      if (job.item.plan) { const st = await fs.promises.stat(item.src); item.size = st.size; item.mtime = st.mtimeMs; } // 비교한 뒤 또 고쳤을 수 있음
      const convertThis = job.convert && conv.isCandidate(item.src, conv.parseExts(job.convert.exts));
      const ex = await existingOf(dst);
      if (ex) {
        if (ex.isDir) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dst);
        const fresh = () => { const names = listings.get(posix.dirname(dst)); return uniqueName(dst, (n) => names.has(n), posix); };
        const r = await this.resolveConflict(job, item, dst, { size: ex.size, mtime: ex.mtime }, () => posix.basename(fresh()));
        if (r === 'skip') { job.skipped++; job.doneBytes += item.size; this.emit(job); return; }
        if (r === 'resume' && !convertThis && ex.size < item.size) offset = ex.size;
        if (r === 'rename') { dst = fresh(); this.noteRename(job, posix.basename(dst)); }
      }
      job.current = item.src + (offset ? `  (이어 올리기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
      const base = job.doneBytes;
      this.emit(job, true);
      let srcFile = item.src;
      let tmp = null;
      // 서버에 있던 원래 파일이 이미 PC 쪽 인코딩(UTF-8)이면 바꾸지 않고 그대로 올린다
      let keep = false;
      if (convertThis) {
        let orig = f.contentOrig && f.contentOrig.get(dst);
        if (!orig && ex) { try { const h = await f.readHead(dst, 64 * 1024); orig = conv.contentKind(h.buf, h.size > h.buf.length); } catch (_) {} }
        keep = conv.keepAsIs(orig, job.convert);
        if (keep) job.keptEnc = (job.keptEnc || 0) + 1;
      }
      if (convertThis && !keep) {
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
      item.started = true;
      try {
        await f.upload(srcFile, dst, (n) => { job.doneBytes = base + Math.min(n, item.size); this.emit(job); }, item.mtime, offset);
        if (offset) job.resumed++;
      } finally {
        if (tmp) { try { fs.unlinkSync(tmp); } catch (_) {} }
      }
      job.doneBytes = base + item.size;
      job.filesDone++;
      this.emit(job);
    });
    if (job.item.plan) await this.finishPlan(job, failed);
  }
}

/** 받은 파일의 원래 내용 인코딩을 기억 (다시 올릴 때 원래대로 올리려고) */
function rememberOrig(f, remotePath, kind) {
  if (!kind || kind === 'ascii' || kind === 'binary') return;
  if (!f.contentOrig) f.contentOrig = new Map();
  if (f.contentOrig.size > 20000) f.contentOrig.clear();
  f.contentOrig.set(remotePath, kind);
}

function uniqueName(p, exists, P) {
  const dir = P.dirname(p), ext = P.extname(p), base = P.basename(p, ext);
  for (let i = 1; i < 10000; i++) {
    const n = `${base} (${i})${ext}`;
    if (!exists(n)) return P.join(dir, n);
  }
  return p;
}

/** 같은 폴더에 복사할 때 이름: "보고서 - 복사본.txt", "보고서 - 복사본 (2).txt" */
function copyName(p) {
  const dir = path.dirname(p), ext = fs.existsSync(p) && fs.statSync(p).isDirectory() ? '' : path.extname(p);
  const base = path.basename(p, ext);
  for (let i = 1; i < 10000; i++) {
    const n = path.join(dir, `${base} - 복사본${i > 1 ? ` (${i})` : ''}${ext}`);
    if (!fs.existsSync(n)) return n;
  }
  return p;
}

function friendlyFsError(e, p) {
  const m = { EBUSY: '다른 프로그램이 사용 중입니다', EPERM: '권한이 없거나 다른 프로그램이 사용 중입니다', EACCES: '권한이 없습니다', ENOSPC: '디스크 공간이 부족합니다', ENOENT: '파일이 없습니다' }[e.code];
  return new Error(m ? `${m}: ${p}` : e.message);
}

/** 큰 파일은 진행률을 보며 복사, 작은 파일은 OS 복사(빠름). 취소하면 만들던 파일은 지움 */
async function copyFileProgress(job, from, to, size, onBytes) {
  if (size < 16 * 1024 * 1024) {
    try { await fs.promises.copyFile(from, to); } catch (e) { throw friendlyFsError(e, e.path || from); }
    onBytes(size);
    return;
  }
  await new Promise((resolve, reject) => {
    const r = fs.createReadStream(from, { highWaterMark: 1024 * 1024 });
    const w = fs.createWriteStream(to);
    let n = 0, failed = false;
    const fail = (e) => {
      if (failed) return; failed = true;
      r.destroy(); w.destroy();
      w.once('close', () => { fs.unlink(to, () => {}); });
      reject(job.cancelled ? new Error('cancelled') : friendlyFsError(e, from));
    };
    job.fsys.active = { abort: () => fail(new Error('cancelled')) };
    r.on('data', (c) => { n += c.length; onBytes(n); });
    r.on('error', fail); w.on('error', fail);
    w.on('finish', resolve);
    r.pipe(w);
  }).finally(() => { job.fsys.active = null; });
}

function localAdapter() {
  return { active: null, abortTransfers() { if (this.active) this.active.abort(); } };
}

function uniqueLocal(p) {
  return uniqueName(p, (n) => fs.existsSync(path.join(path.dirname(p), n)), path);
}

module.exports = { TransferManager };
