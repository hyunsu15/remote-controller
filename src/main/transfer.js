'use strict';
/**
 * 전송 대기열.
 * - 세션(파일 관리자 탭)마다 하나의 순차 큐, 세션끼리는 병렬
 * - 작은 파일은 여러 개를 함께 보낸다 (파일마다 서버의 답을 몇 번씩 기다리므로 하나씩 보내면 대부분이 기다리는 시간이다).
 *   폴더 안의 파일(eachFile)과, 함께 고른 낱개 파일(pump) 둘 다. 몇 개까지인지는 서버 종류마다 다르다 (fsys.parallel, 없으면 하나씩).
 *   같은 이름을 어떻게 할지 정하는 것(묻는 창 포함)은 고른 순서대로 하나씩만 한다.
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
 * - 이전 내용 보관(backups.js): 서버 파일을 덮어쓰거나 지우기 직전에 보관한다. 보관하지 못한 파일은 건드리지 않고 실패로 남기며,
 *   다시 시도할 때 noBackup 을 주면 그 파일들만 보관하지 않고 진행한다.
 * - 내 PC 파일을 덮어쓸 때는 옆에 다 받은 다음 있던 것을 휴지통으로 보내고 바꿔 끼운다. 휴지통이 없는 곳은 바로 덮어쓴다.
 */
const fs = require('fs');
const path = require('path');
const posix = path.posix;
const os = require('os');
const { safeLocalName, isNetworkFresh } = require('./localfs');
const { Lanes } = require('./lanes');
const { AHEAD, CHUNK } = require('./sftpflow');
const conv = require('./convert');
const { serverKey } = require('./editor');
const { PC } = require('./leftovers');
const { Transform, pipeline } = require('stream');

let seq = 0;

// 이어받기 전에 견주는 양: 맨 앞, 그리고 끊긴 곳 바로 앞 (빠른 전송은 2MB 안에서 순서 없이 쓰므로 그만큼은 본다)
const HEAD = 64 * 1024;
const TAIL = AHEAD * CHUNK;
// 함께 보내는 파일들의 크기 합. 큰 파일은 하나로도 회선을 다 쓰므로 혼자 보낸다
const TOGETHER = 4 * 1024 * 1024;
const FOLDERS = 8; // 폴더를 만들거나 읽는 것은 이만큼만 함께
const SWAP = 1024 * 1024; // 서버에 있던 파일을 이만한 것으로 바꿀 때는 옆에 다 올린 다음 이름을 바꾼다
const HEAVY = 1024 * 1024; // 이보다 많이 보낼 때는 터미널과 같이 쓰는 연결을 피한다 (remotefs.js heavy)
const PC_SMALL = 1024 * 1024;
const PC_TOGETHER = 4; // 내 PC 안에서 작은 파일을 함께 복사하는 수
const LIST_MS = 5000; // 함께 고른 파일들이 받는 폴더의 목록을 같이 쓰는 시간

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
  /** opts: { backups?: BackupStore, leftovers?: Leftovers, bin?: { move(경로), has(경로) } 내 PC 의 휴지통 } */
  constructor(send, opts = {}) {
    this.send = send;
    this.backups = opts.backups || null;
    this.leftovers = opts.leftovers || null;
    this.bin = opts.bin || null;
    this.parts = new Map(); // 올리거나 받다 끊긴 임시 파일: 받는 파일 "서버|경로" → { tmp, sig 무엇을 올리던 것인지, was 있던 파일, agreed }
    this.half = new Set(); // 올리다가 끊긴 서버 파일 "서버|경로": 거기 있는 조각은 이전 버전으로 보관하지 않는다
    this.jobs = new Map();
    this.queues = new Map(); // sessId → [jobId]
    this.running = new Map(); // sessId → Set(jobId)
    this.writing = new Map(); // 지금 쓰고 있는 받는 쪽 파일 → 끝나면 풀리는 Promise
    this.policy = 'ask';
    this.asks = new Map();
    this.askSeq = 0;
  }

  setPolicy(p) { this.policy = p; }

  snapshot(job) {
    const { fsys, srcFs, relayAbort, cancelled, sticky, lastEmit, item, undo, group, redo, sending, backs, agreed, sent, ...rest } = job;
    rest.canUndo = !!(undo && (undo.created.length || undo.moved.length)) && !job.undone;
    return rest;
  }

  /** 내 PC 안에서 복사/이동. opts: { tabUid, label, move, items, destDir } */
  enqueueLocal(opts) {
    return this.enqueue(localAdapter(), {
      sessId: 'local:' + (opts.tabUid || ''), label: opts.label || '내 PC', tabUid: opts.tabUid,
      direction: opts.move ? 'move' : 'copy', items: opts.items, destDir: opts.destDir, local: true, redo: opts.redo, noBackup: opts.noBackup, again: opts.again, sent: opts.sent, choice: opts.choice, agreed: opts.agreed,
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
    const group = { sticky: null, jobs: [], turn: Promise.resolve(), lists: new Map(), taken: new Map() }; // 한 번에 고른 것들: "나머지에도 적용"이 여기까지 미친다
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
        already: 0, // 건너뛴 것 가운데 다시 시도하기 전에 이미 보낸 것
        sent: opts.sent || new Map(), // 끝낸 파일(받는 쪽 원래 이름) → 보낸 것 { size, mtime }. 다시 시도할 때 건너뛴다
        renamed: 0, savedAs: opts.direction === 'scopy' && it.as && it.as !== it.name ? it.as : '', // 같은 이름이 있어 새 이름으로 저장한 것
        viaPc: false, linksSkipped: 0, // 서버 안에서 복사
        changed: 0, deleted: 0, // 폴더 동기화
        backing: false, bakFailed: 0, bigNote: '', // 이전 내용 보관: 하는 중, 못 해서 건드리지 않은 파일 수, 커서 보관하지 않은 파일
        agreed: opts.agreed || new Map(), // 덮어쓰기로 정한 파일 → 그때 있던 것 { size, mtime }. 다시 시도할 때 또 묻지 않게
        binned: 0, // 덮어쓰면서 휴지통으로 보낸 내 PC 파일 수
        left: [], // 취소해서 앞부분만 남은 새 파일 [{ path, pc, size }]
        broken: '', // 있던 내용이 중간까지만 바뀐 채 멈춘 서버 파일
        redo: opts.redo || new Set(), noBackup: !!opts.noBackup,
        out: '', // 내 PC 에 받은 파일·폴더의 진짜 경로 (받기, 내 PC 안 복사·이동)
        current: '', startedAt: 0, endedAt: 0,
        srcMtime: it.mtime || 0,
        // 텍스트 파일 내용 변환 {remote, local, exts} | null
        convert: opts.convert && opts.convert.remote && opts.convert.local && conv.normPair(opts.convert) ? opts.convert : null,
        converted: 0, resumed: 0,
        tabUid: opts.tabUid || null,
        local: !!opts.local,
        srcFs: opts.srcFs || null, srcSessId: opts.srcSessId || null, srcLabel: opts.srcLabel || '',
        item: it,
        fsys, cancelled: false, sticky: opts.choice || null,
        again: !!opts.again && !it.plan, // 다시 시도하는 것: 끝낸 것은 건너뛰고, 올리거나 받다 만 것은 묻지 않고 이어서, 나머지는 처음처럼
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

  /** 한 번에 보낼 수 있는 파일 수 */
  lanes(job) {
    const n = (x) => x.parallel || 1;
    return job.srcFs ? Math.min(n(job.fsys), n(job.srcFs)) : n(job.fsys);
  }

  pump(sessId) {
    const q = this.queues.get(sessId) || [];
    if (!this.running.has(sessId)) this.running.set(sessId, new Set());
    const run = this.running.get(sessId);
    while (q.length) {
      const job = this.jobs.get(q[0]);
      if (!job || job.status !== 'queued') { q.shift(); continue; }
      if (run.size && !this.fits(job, [...run].map((id) => this.jobs.get(id)))) return;
      q.shift();
      run.add(job.id);
      this.runOne(job, run);
    }
  }

  /** 지금 보내는 것들과 함께 보내도 되는지: 함께 고른 작은 파일끼리만. 서버 안 복사는 하나마다 명령 채널을 쓰므로 하나씩 (서버는 대개 채널을 10개까지만 받는다) */
  fits(job, now) {
    const all = [...now, job];
    return all.every((j) => j && j.group === job.group && !j.isDir && !j.item.plan && !j.local && j.direction !== 'scopy' && j.item.size != null)
      && all.length <= this.lanes(job) && all.reduce((n, j) => n + j.item.size, 0) <= TOGETHER;
  }

  async runOne(job, run) {
    const { sessId } = job;
    try {
      await this.runJob(job);
      if (job.left.length) await this.measure(job);
      // 함께 보내던 작은 파일은 취소를 눌러도 끝까지 갈 수 있다: 다 보냈으면 완료
      job.status = job.cancelled && job.filesDone + job.skipped < job.files ? 'cancelled' : (job.skipped > job.already && job.filesDone === 0 && job.files > 0 ? 'skipped' : 'done');
    } catch (e) {
      if (job.left.length) await this.measure(job);
      job.status = job.cancelled ? 'cancelled' : 'error';
      if (!job.cancelled) job.error = e.message || String(e);
    }
    job.endedAt = Date.now();
    job.current = '';
    this.emit(job, true);
    run.delete(job.id);
    const more = run.size > 0 || (this.queues.get(sessId) || []).some((id) => (this.jobs.get(id) || {}).status === 'queued');
    this.send('xfer:finished', { sessId, direction: job.direction, destDir: job.destDir, status: job.status, more });
    this.pump(sessId);
  }

  /** 취소하고 남은 조각이 얼마나 되는지. 없어졌으면 뺀다. 끊겼으면 모르는 채로 둔다 */
  async measure(job) {
    const one = async (x) => {
      try {
        // 끊은 뒤에도 보내던 조각이 마저 써질 수 있다: 크기가 멈출 때까지 (길어야 1초)
        for (let i = 0; i < 12; i++) {
          const st = x.pc ? await fs.promises.stat(x.path).catch((e) => { if (e.code === 'ENOENT') return null; throw e; }) : await job.fsys.statFile(x.path);
          if (!st) return null;
          if (st.size === x.size) break;
          x.size = st.size;
          await new Promise((r) => setTimeout(r, 80));
        }
      } catch (_) { /* 모름 */ }
      return x;
    };
    const late = new Promise((r) => setTimeout(r, 3000, null)); // 답이 없는 서버 때문에 끝났다는 표시가 늦지 않게
    job.left = (await Promise.all(job.left.map((x) => Promise.race([one(x), late.then(() => x)])))).filter(Boolean);
  }

  /** 취소하고 남은 앞부분을 지운다. 그사이 다른 일로 바뀐 파일은 건드리지 않는다. fsys: 다시 연결했으면 새 연결 */
  async dropPart(id, fsys) {
    const job = this.jobs.get(id);
    if (!job || !job.left.length) return;
    const f = fsys || job.fsys, keep = [];
    if (job.left.some((x) => !x.pc) && f.closed) throw new Error('연결이 끊어졌습니다. 다시 연결한 뒤에 지우세요.');
    for (const x of job.left) {
      const key = this.fileKey(job, x.path);
      if (!this.half.has(key) || this.writing.has(this.writeKey(job, x.path))) continue; // 이미 이어서 보냈거나 보내는 중
      const st = x.pc ? await fs.promises.stat(x.path).catch(() => null) : await f.statFile(x.path);
      const other = st && x.size != null && st.size !== x.size; // 이제 우리 조각이 아니다: 다음에 덮어쓸 때 보통 파일처럼 묻고 보관하게
      if (other) keep.push(x.path);
      else if (st) { if (x.pc) await fs.promises.unlink(x.path); else await f.discard(x.path); }
      this.half.delete(key);
    }
    job.left = [];
    this.emit(job, true);
    if (keep.length) throw new Error('그사이 크기가 바뀌어 지우지 않았습니다: ' + keep.join(', '));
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
      // 전송을 끊으면 같은 연결로 함께 보내던 파일도 끊긴다: 그것들도 모두 취소한 것이 아니면, 보내던 (작은) 파일까지만 마치고 멈춘다
      const now = [...(this.running.get(job.sessId) || [])].map((x) => this.jobs.get(x)).filter(Boolean);
      if (now.some((j) => !j.cancelled)) return;
      for (const j of now) if (j.relayAbort) j.relayAbort();
      job.fsys.abortTransfers();
    }
  }

  /** 실패/취소된 작업 다시 하기: 받다 만 파일은 이어받고, 다 받은 파일은 건너뜀. opts.noBackup: 보관하지 못한 파일은 보관하지 않고 진행 */
  retry(id, fsys, sessId, getFs, opts = {}) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('작업이 없습니다.');
    if (['queued', 'running'].includes(job.status)) throw new Error('아직 진행 중인 작업입니다.');
    this.jobs.delete(id);
    const more = { again: true, sent: job.sent, choice: job.sticky || job.group.sticky, redo: job.redo, agreed: job.agreed, noBackup: opts.noBackup }; // 처음에 고른 답(나머지에도 적용)도 그대로
    if (job.local) return this.enqueueLocal({ tabUid: job.tabUid, label: job.label, move: job.direction === 'move', items: [job.item], destDir: job.destDir, ...more });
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
      convert: job.convert, tabUid: job.tabUid,
      srcFs, srcSessId: job.srcSessId, srcLabel: job.srcLabel,
      ...more,
    });
  }

  cancelSession(sessId) {
    // 보내는 쪽 탭이 닫혀도 그 서버에서 읽던 서버 간 전송은 멈춘다
    for (const j of this.jobs.values()) if ((j.sessId === sessId || j.srcSessId === sessId) && (j.status === 'queued' || j.status === 'running')) this.cancel(j.id);
  }

  clearFinished() {
    for (const [id, j] of this.jobs) if (!['queued', 'running'].includes(j.status)) this.jobs.delete(id);
    this.sweepPc();
  }
  /** 이어받으려고 내 PC 에 둔 임시 파일 가운데 더는 쓸 일이 없는 것을 지운다. all: 앱을 끌 때 */
  sweepPc(all) {
    const on = new Set([...this.jobs.values()].map((j) => j.agreed));
    for (const [k, p] of this.parts) if (k.startsWith('pc|') && (all || !on.has(p.agreed))) { this.parts.delete(k); this.dropLocal(p.tmp); }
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
    if (job.redo.has(dst)) return 'overwrite'; // 덮어쓰기로 정했지만 이전 내용을 보관하지 못해 멈춘 파일 (크기가 같아도 건너뛰지 않게)
    const smaller = !job.local && (existing.size || 0) > 0 && existing.size < src.size;
    // 끊긴 파일인지: 필요할 때 한 번만 확인. 내용을 변환해 보내는 파일은 원본과 견줄 수 없고 어차피 처음부터 다시 보낸다
    const converts = !!job.convert && conv.isCandidate(dst, conv.parseExts(job.convert.exts));
    // 클라우드 저장소는 올리던 파일에 이어 쓸 수 없다: 끊긴 것이어도 처음부터 다시 올린다
    const noAppend = job.direction !== 'down' && !!job.fsys.noAppend;
    let partial = converts ? false : null, pol = job.sticky || job.group.sticky || this.policy;
    if (job.again) {
      const was = job.sent.get(dst), ok = job.agreed.get(dst), mine = this.half.has(this.fileKey(job, dst));
      if (was && was.size === src.size && was.mtime === src.mtime) { job.already++; return 'skip'; }
      if (ok && !mine && sameFile(ok, existing)) return 'overwrite'; // 임시 파일에 올리다 끊겨 있던 것이 그대로다
      if (mine) { // 우리가 올리거나 받다 만 파일
        const whole = existing.size === src.size;
        if (converts || !(whole || smaller) || !(await this.isPartial(job, src, dst, existing.size))) return 'overwrite'; // 크기가 같아도 가운데가 비었을 수 있다
        if (whole) { job.already++; return 'skip'; }
        return noAppend ? 'overwrite' : 'resume';
      }
    }
    if (pol === 'newer') {
      const differs = existing.size !== src.size || (src.mtime && existing.mtime && Math.abs(existing.mtime - src.mtime) > 2000 && src.mtime > existing.mtime);
      return differs ? 'overwrite' : 'skip';
    }
    if (pol === 'resume' && job.local) return existing.size === src.size && Math.abs((existing.mtime || 0) - (src.mtime || 0)) < 2000 ? 'skip' : 'overwrite';
    if (pol === 'resume') {
      // 받다 만(더 작은) 파일은 이어받기, 크기가 같으면 이미 끝난 것으로 보고 건너뜀, 더 크면 덮어쓰기
      const mine = this.half.has(this.fileKey(job, dst));
      // 크기가 같아도 끊긴 것이면 가운데가 비었을 수 있다
      if (existing.size === src.size) return mine && (converts || !(await this.isPartial(job, src, dst, existing.size))) ? 'overwrite' : 'skip';
      if (!smaller || converts) return 'overwrite';
      partial = await this.isPartial(job, src, dst, existing.size);
      if (partial) return noAppend ? 'overwrite' : 'resume';
      if (mine) return 'overwrite'; // 우리가 올리다 만 파일이다 (끝부분에 빈 곳이 있어 이어 쓸 수 없는 것)
      pol = this.policy === 'resume' ? 'ask' : this.policy; // 이름만 같은 다른 파일
      if (pol === 'newer') return 'overwrite'; // 크기가 다르다
    }
    if (pol === 'overwrite' || pol === 'skip') return pol;
    if (pol === 'rename') return 'rename';
    // ask
    if (noAppend) partial = false;
    if (partial === null) partial = smaller && await this.isPartial(job, src, dst, existing.size);
    const idle = (j) => j !== job && (j.status === 'queued' || (j.status === 'running' && !j.sending && !j.cancelled));
    const waiting = job.group.jobs.filter(idle).length; // 같이 고른 것 중 아직 보내기 시작하지 않은 것
    const askId = 'a' + (++this.askSeq);
    const resp = await new Promise((resolve) => {
      this.asks.set(askId, { jobId: job.id, resolve });
      this.send('xfer:ask', {
        askId, jobId: job.id, direction: job.direction, dst, from: src.src,
        src: { size: src.size, mtime: src.mtime }, existing: { size: existing.size, mtime: existing.mtime },
        many: job.isDir || waiting > 0, waiting, // 폴더이거나 여러 개를 골랐으면 물어볼 파일이 더 있을 수 있음
        canResume: partial, newName: next(),
      });
    });
    if (resp.action === 'cancel') {
      job.cancelled = true;
      // 창에서 취소하면 함께 고른 것 모두. 전송 목록의 ✕ 로 하나만 멈춘 것(one)은 그것만
      if (!resp.one) for (const j of job.group.jobs) if (idle(j)) { if (j.status === 'queued') this.cancel(j.id); else j.cancelled = true; }
      throw new Error('cancelled');
    }
    if (resp.applyAll) { job.sticky = resp.action; job.group.sticky = resp.action; }
    if (resp.action === 'newer') { job.sticky = 'newer'; return this.resolveConflict(job, src, dst, existing, next); }
    if (resp.action === 'resume') return partial ? 'resume' : 'overwrite';
    return resp.action;
  }

  /**
   * 서버 파일을 덮어쓰거나 지우기 직전에 지금 내용을 보관한다. 하지 못하면 오류 (그 파일은 건드리지 않는다)
   * src: 올릴 파일 {src, size} — 우리가 올리다 만 조각인지 견줄 때. 지울 때는 없음
   */
  async keepOld(job, dst, src) {
    if (!this.backups || (job.noBackup && job.redo.has(dst))) return;
    const f = job.fsys, was = job.current;
    const key = serverKey(f.profile) + '|' + dst;
    job.backs = (job.backs || 0) + 1;
    job.backing = true;
    try {
      if (src && this.half.has(key)) {
        const st = await f.statFile(dst);
        if (st && st.size < src.size && (!st.size || await this.isPartial(job, src, dst, st.size))) return;
      }
      job.current = '이전 내용 보관 중: ' + dst;
      this.emit(job, true);
      const r = await this.backups.capture(f, dst, {
        reason: job.item.plan ? 'sync' : job.direction === 'scopy' ? 'copy' : src ? 'upload' : 'delete', cancelled: () => job.cancelled,
        onProgress: (n, size) => { if (size > 1024 * 1024) job.current = `이전 내용 보관 중 ${Math.floor((n / size) * 100)}%: ${dst}`; this.emit(job); },
      });
      // 함께 고른 것 전체에서 한 번만 알린다
      if (r.skipped === 'size' && !job.group.big) { job.group.big = true; job.bigNote = dst; }
    } catch (e) {
      if (job.cancelled) throw new Error('cancelled');
      if (f.closed) throw e;
      job.redo.add(dst);
      job.bakFailed++;
      throw Object.assign(new Error(`이전 내용을 보관하지 못해 ${src ? '덮어쓰지' : '지우지'} 않았습니다: ${dst} (${e.message})`), { backup: true });
    } finally { job.backing = --job.backs > 0; job.current = was; }
    if (job.cancelled) throw new Error('cancelled');
  }

  /** 받는 쪽 파일을 가리키는 열쇠 (다시 연결해도 같다) */
  fileKey(job, dst) { return (job.direction === 'down' || !job.fsys.profile ? 'pc' : serverKey(job.fsys.profile)) + '|' + dst; }

  /** 서버에 쓰기. 중간에 끊기면 그 파일에는 조각이 남았다고 기억해 둔다. ex: 있던 파일, sent(): 쓰기 시작했는지 */
  async writeRemote(job, dst, write, ex, sent = () => false) {
    const key = this.fileKey(job, dst), f = job.fsys, ours = !ex || this.half.has(key); // ours: 새로 만들었거나 전에 우리가 올리다 만 것
    try { await write(); } catch (e) {
      this.half.add(key);
      // 저장소(S3)는 다 올려야 바뀐다. 권한이 없어 열지도 못한 것은 그대로다
      if (f.kind !== 's3' && (sent() || (ex && !f.closed && !sameFile(ex, await f.statFile(dst).catch(() => null) || ex)))) {
        const name = posix.basename(dst);
        if (ours && job.cancelled) job.left.push({ path: dst, pc: false, size: null });
        else if (ex) job.broken = dst;
        if (!job.cancelled) e.message += ex ? `\n⚠ 서버의 ${name} 이(가) 중간까지만 바뀌었습니다. 다시 시도하면 마저 올립니다.` : `\n서버에 ${name} 의 앞부분만 올라가 있습니다. 다시 시도하면 이어서 올립니다.`;
      }
      throw e;
    }
    this.half.delete(key);
    job.redo.delete(dst);
  }

  /**
   * 서버에 있던 큰 파일 바꾸기: 옆에 임시 이름으로 다 올린 다음 바꿔 끼운다. 도중에 끊기거나 취소해도 있던 파일은 그대로다.
   * 그렇게 할 수 없는 파일이면 false (그 파일에 바로 쓴다). sig: 무엇을 올리는지 (끊긴 것에 이어 올릴 때 견준다. 없으면 처음부터)
   * write(경로, 어디부터)
   */
  async swapRemote(job, dst, ex, item, sig, write) {
    const f = job.fsys, key = this.fileKey(job, dst), old = this.parts.get(key);
    if (!f.swapFile || !ex || ex.isLink || item.size < SWAP) return false;
    let tmp = old && old.tmp, offset = 0;
    if (old) {
      const st = await f.statFile(tmp).catch((e) => { if (f.closed) throw e; });
      if (sig && old.sig === sig && st && st.size && st.size <= item.size) offset = await this.goodUpTo(job, item, tmp, st.size);
      if (!offset) { await this.dropRemote(job, tmp); this.parts.delete(key); tmp = null; }
    }
    if (!tmp) {
      tmp = posix.join(posix.dirname(dst), `.rm-up-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
      if (this.leftovers) this.leftovers.begin(f, tmp);
      const ok = await f.swapFile(dst, tmp).catch((e) => { this.endTemp(f, tmp, false); throw e; });
      if (!ok) { this.endTemp(f, tmp, true); return false; }
    } else if (this.leftovers) this.leftovers.begin(f, tmp);
    let placing = false;
    this.parts.set(key, { tmp, sig, was: { size: ex.size, mtime: ex.mtime }, agreed: job.agreed });
    try {
      if (offset) job.current = `${item.src}  (이어 올리기 ${Math.round((offset / item.size) * 100)}%부터)`;
      if (offset < item.size) await write(tmp, offset);
      if (job.cancelled) throw new Error('cancelled');
      placing = true;
      await f.swapIn(tmp, dst);
    } catch (e) {
      if (f.closed) this.endTemp(f, tmp, false); else { this.parts.delete(key); await this.dropRemote(job, tmp); }
      if (!job.cancelled && !placing) e.message += `\n서버에 있던 ${posix.basename(dst)} 은(는) 그대로입니다.`;
      throw e;
    }
    this.parts.delete(key);
    this.endTemp(f, tmp, true);
    if (offset) job.resumed++;
    this.half.delete(key);
    job.redo.delete(dst);
    return true;
  }
  /** 우리가 올리다 끊긴 파일의 맞는 데까지. 빠른 전송은 마지막 TAIL 안에서 순서 없이 쓰므로 빈 곳은 거기에만 있다 */
  async goodUpTo(job, src, tmp, size) {
    if (await this.isPartial(job, src, tmp, size)) return size;
    const start = Math.max(0, size - TAIL), read = job.direction === 'up' ? readLocalRange : (p, a, n) => (job.srcFs || job.fsys).readRange(p, a, n), readTmp = job.direction === 'down' ? readLocalRange : (p, a, n) => job.fsys.readRange(p, a, n);
    if (start && !(await this.isPartial(job, src, tmp, start))) return 0;
    const [a, b] = [await read(src.src, start, size - start), await readTmp(tmp, start, size - start)], n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    return start + i;
  }
  /** 임시 파일 지우기. 끊겨서 못 지우면 다음에 연결할 때 */
  async dropRemote(job, tmp) {
    try { await job.fsys.discard(tmp); this.endTemp(job.fsys, tmp, true); } catch (_) { this.endTemp(job.fsys, tmp, false); }
  }
  endTemp(f, tmp, gone) { if (this.leftovers) this.leftovers.end(f, tmp, gone); }
  /** 이어서 올리려고 두는 임시 파일인지 (그 일이 전송 목록에 남아 있는 동안) */
  keeps(f, tmp) {
    const head = serverKey(f.profile) + '|', on = new Set([...this.jobs.values()].map((j) => j.agreed));
    return [...this.parts].some(([k, p]) => p.tmp === tmp && k.startsWith(head) && on.has(p.agreed));
  }

  /* ---- 내 PC 파일 덮어쓰기 ---- */
  dropLocal(tmp) {
    try { fs.rmSync(tmp, { force: true }); if (this.leftovers) this.leftovers.end(PC, tmp, true); } catch (_) { if (this.leftovers) this.leftovers.end(PC, tmp, false); }
  }
  /** 있던 파일을 휴지통으로 보낼 수 있는지. 링크는 건드리지 않고 가리키는 파일에 쓴다 */
  async binFor(job, dst, st) {
    if (!this.bin || !st || !st.size || st.isDirectory() || fs.lstatSync(dst).isSymbolicLink()) return false;
    const root = path.parse(path.resolve(dst)).root.toLowerCase(), known = job.group.bins || (job.group.bins = new Map());
    if (!known.has(root)) known.set(root, await this.bin.has(dst));
    return known.get(root);
  }
  /**
   * 옆에 임시 이름으로 다 만든 다음 있던 것을 휴지통으로 보내고 바꿔 끼운다. 도중에 멈춰도 있던 파일은 그대로다.
   * sig: 무엇을 받는지 (끊긴 것에 이어받을 때 견준다. 없으면 처음부터). write(경로, 어디부터), finish(경로): 다 받은 뒤 할 일
   */
  async swapLocal(job, dst, item, sig, write, finish) {
    const key = this.fileKey(job, dst);
    let p = this.parts.get(key), offset = 0;
    if (p) {
      const n = fs.existsSync(p.tmp) ? fs.statSync(p.tmp).size : -1;
      if (!sig || p.sig !== sig || n < 0) { this.parts.delete(key); this.dropLocal(p.tmp); p = null; }
      else if (!p.ready && n && n <= item.size) offset = await this.goodUpTo(job, item, p.tmp, n);
    }
    if (!p) {
      p = { tmp: path.join(path.dirname(dst), `.rm-down-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`), sig, ready: false };
      this.parts.set(key, p);
      if (this.leftovers) this.leftovers.begin(PC, p.tmp);
    }
    p.agreed = job.agreed;
    let how;
    try {
      if (!p.ready) {
        if (offset) job.current = `${item.src}  (이어받기 ${Math.round((offset / item.size) * 100)}%부터)`;
        if (!offset || offset < item.size) await write(p.tmp, offset);
        if (job.cancelled) throw new Error('cancelled');
        await finish(p.tmp);
        p.ready = true;
        if (offset) job.resumed++;
      }
      how = await this.placeLocal(job, dst, p.tmp);
    } catch (e) {
      if (job.cancelled || !sig) { this.parts.delete(key); this.dropLocal(p.tmp); }
      throw e;
    }
    this.parts.delete(key);
    if (this.leftovers) this.leftovers.end(PC, p.tmp, true);
    return how;
  }
  /** from 을 dst 자리에. 있던 것은 휴지통으로 (내용이 같으면 그럴 것 없이 바꾼다). return 'bin' | 'same' | '' */
  async placeLocal(job, dst, from) {
    let how = '';
    const [a, b] = await Promise.all([dst, from].map((x) => fs.promises.stat(x).catch(() => null)));
    if (a && b && a.size === b.size && a.size <= 4 * 1024 * 1024 && await require('./localcompare').sameBytes(dst, from).catch(() => false)) how = 'same';
    else if (a && !(job.noBackup && job.redo.has(dst))) {
      try { await this.bin.move(dst); } catch (_) {
        job.redo.add(dst);
        job.bakFailed++;
        throw Object.assign(new Error(`내 PC 에 있던 파일을 휴지통으로 옮기지 못해 덮어쓰지 않았습니다. 다른 프로그램에서 열고 있으면 닫고 다시 시도하세요: ${dst}`), { backup: true });
      }
      job.binned++;
      how = 'bin';
    }
    for (let i = 0; ; i++) {
      // 방금 치운 것을 백신이 잠시 잡고 있을 수 있다
      try { await fs.promises.rename(from, dst); break; } catch (e) { if (e.code === 'EXDEV') throw e; if (i > 4) throw friendlyFsError(e, dst); await new Promise((r) => setTimeout(r, 200)); }
    }
    job.redo.delete(dst);
    return how;
  }

  /** 이 파일은 덮어쓰기로 정했다고 기억한다 */
  agree(job, dst, ex) { job.agreed.set(dst, { size: ex.size, mtime: ex.mtime }); }
  /** 올리다 끊긴 것을 다시 하는데, 있던 파일은 지난번에 보관한 그대로인지 (같은 내용을 또 보관하지 않게) */
  kept(job, dst, ex) { const p = this.parts.get(this.fileKey(job, dst)); return !!(p && ex && p.agreed === job.agreed && sameFile(p.was, ex)); }

  /** 함께 고른 것들 가운데 하나만: 차례를 얻고, 놓는 함수를 돌려준다 */
  async takeTurn(group) {
    const before = group.turn;
    let done;
    group.turn = new Promise((r) => { done = r; });
    await before;
    return done;
  }

  /**
   * 계획의 파일들을 보낸다. 작은 파일은 여러 개를 함께.
   * 동기화는 하나가 실패해도 나머지를 계속하고 실패 목록을 돌려준다 (이전 내용을 보관하지 못한 것은 늘).
   * one(item, x): 어디에 쓸지 정하고 x.ready() 를 부른 뒤에 보낸다. 그때까지는 다음 파일로 넘어가지 않는다
   *   x.hold(경로): 받는 쪽 파일을 맡는다. 다른 파일이 거기에 쓰고 있으면 끝날 때까지 기다린다 (대소문자만 다른 이름 등)
   *   x.at(바이트): 이 파일을 어디까지 보냈는지
   */
  async eachFile(job, plan, one) {
    const active = new Set(), failed = [];
    let bytes = 0, err = null, stopped = false;
    if (Math.max(job.totalBytes, job.group.jobs.reduce((n, j) => n + (j.totalBytes || 0), 0)) > HEAVY) {
      for (const f of [job.fsys, job.srcFs]) if (f && f.heavy) await f.heavy();
      if (job.cancelled) throw new Error('cancelled');
    }
    const start = (item, i, decided) => {
      const held = [];
      let sent = 0, over = false;
      const x = {
        at: (n) => { if (over) return; job.doneBytes += n - sent; sent = n; this.emit(job); },
        ready: () => {
          // 받는 쪽을 살펴보는 동안 취소했다: 그 때문에 목록을 못 읽었을 수 있으니, 있던 파일을 모르고 덮어쓰지 않게 여기서 멈춘다
          if (job.cancelled) throw new Error('cancelled');
          job.sending = true; decided();
        },
        hold: async (p) => {
          const key = this.writeKey(job, p);
          while (this.writing.has(key)) await this.writing.get(key);
          let free;
          this.writing.set(key, new Promise((r) => { free = r; }));
          held.push(() => { this.writing.delete(key); free(); });
        },
      };
      return one(item, x).then(() => { item.done = true; job.sent.set(item.dst, { size: item.size, mtime: item.mtime }); }, (e) => {
        if (!(job.item.plan || e.backup) || job.cancelled || job.fsys.closed) { err = err || e; return; }
        failed.push([i, e.backup ? e.message : `${item.src}: ${e.message}`]);
        job.doneBytes -= sent;
      }).finally(() => { over = true; for (const f of held) f(); });
    };
    for (const [i, item] of plan.entries()) {
      const size = item.size || 0;
      while (active.size && (active.size >= this.lanes(job) || bytes + size > TOGETHER)) await Promise.race(active);
      const pass = await this.takeTurn(job.group);
      if (err || job.cancelled) { stopped = !err; pass(); break; }
      await new Promise((decided) => {
        bytes += size;
        const run = start(item, i, decided).then(() => { active.delete(run); bytes -= size; decided(); });
        active.add(run);
      });
      pass();
    }
    await Promise.all(active); // 하나가 실패해도 함께 보내던 것은 마친다
    if (err) throw err;
    if (stopped) throw new Error('cancelled');
    return failed.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  }

  /**
   * 폴더 안을 모두 읽는다. 여러 폴더를 함께 읽지만 순서는 하나씩 내려가며 읽은 것과 같다.
   * read(폴더) → [{ dir: 하위 폴더 } | { file: 보낼 것 }], 반환 { dirs, plan }
   */
  async walkTree(job, max, root, read) {
    const lanes = new Lanes(max);
    const go = async (dir) => {
      const kids = await lanes.run(() => { if (job.cancelled) throw new Error('cancelled'); return read(dir); });
      for (const k of kids) if (k.file) { job.totalBytes += k.file.size || 0; job.files++; }
      this.emit(job);
      return { dir, kids: await lanes.all(kids.map((k) => (k.file ? k.file : go(k.dir)))) };
    };
    const dirs = [], plan = [], lay = (x) => { if (!x.kids) return plan.push(x); dirs.push(x.dir); x.kids.forEach(lay); };
    lay(await go(root));
    return { dirs, plan };
  }

  /** 서버에 폴더 만들기: 위 단계부터, 같은 단계는 함께. 반환: 새로 만든 폴더들 (안이 빈 것이 확실해 목록을 읽지 않아도 된다) */
  async makeDirs(job, f, dirs) {
    const made = new Set(), levels = new Map();
    for (const d of new Set(dirs)) { const n = d.split('/').length; if (!levels.has(n)) levels.set(n, []); levels.get(n).push(d); }
    for (const n of [...levels.keys()].sort((a, b) => a - b)) {
      const lanes = new Lanes(Math.min(FOLDERS, f.parallel || 1));
      await lanes.all(levels.get(n).map((d) => lanes.run(async () => {
        if (job.cancelled) throw new Error('cancelled');
        job.current = '폴더 생성: ' + d;
        this.emit(job);
        if (await f.xmkdir(d) === true) made.add(d);
      })));
    }
    return made;
  }

  /** 받는 쪽 파일을 가리키는 열쇠. 대소문자를 가리지 않는 곳과, 서버 인코딩으로 옮기면 같아지는 이름을 같은 파일로 본다 */
  writeKey(job, p) {
    let raw = p;
    if (job.direction !== 'down') { try { raw = job.fsys.toRaw(p) || p; } catch (_) { /* 옮길 수 없는 이름은 보낼 때 오류가 난다 */ } }
    return job.sessId + '|' + raw.toLowerCase();
  }

  /**
   * 받는 서버 폴더에 이미 있는 것 (폴더마다 한 번만 읽는다). 함께 고른 파일들은 잠깐 같은 목록을 쓰고,
   * 그 사이에 우리가 쓴 것(taken)은 따로 더한다. made: 방금 새로 만든 빈 폴더.
   * 폴더를 보낼 때는 곧 보낼 폴더들의 목록도 미리 함께 읽는다
   */
  remoteNames(job, f, plan, made = new Set()) {
    const soon = [...new Set(plan.map((x) => posix.dirname(x.dst)))].filter((d) => !made.has(d)), place = new Map(soon.map((d, i) => [d, i])), reading = new Map();
    const read = (dir) => {
      if (!reading.has(dir)) reading.set(dir, f.xlist(dir).then((es) => new Map(es.map((e) => [e.name, e])), () => Object.assign(new Map(), { unread: true })));
      return reading.get(dir);
    };
    const listings = new Map(), { lists, taken } = job.group;
    for (const d of made) listings.set(d, Object.assign(new Map(), { made: true }));
    const existingOf = async (rp) => {
      const dir = posix.dirname(rp);
      if (!listings.has(dir)) {
        let l = lists.get(dir);
        if (!l || Date.now() - l.at > LIST_MS) {
          if (place.has(dir)) for (const d of soon.slice(place.get(dir), place.get(dir) + Math.min(FOLDERS, f.parallel || 1))) read(d);
          const at = Date.now(), m = await read(dir);
          l = { at, m };
          if (!job.isDir && !m.unread) lists.set(dir, l);
        }
        listings.set(dir, l.m);
      }
      return taken.get(rp) || listings.get(dir).get(posix.basename(rp));
    };
    const fresh = (rp) => {
      const dir = posix.dirname(rp), names = listings.get(dir);
      return uniqueName(rp, (n) => names.has(n) || taken.has(posix.join(dir, n)), posix);
    };
    return { listings, existingOf, fresh, take: (rp, item) => taken.set(rp, { size: item.size, mtime: item.mtime }) };
  }

  /** 보관하지 못해 건너뛴 파일이 있으면 오류로 */
  checkFailed(failed) {
    if (failed.length) throw new Error(failed.length === 1 ? failed[0] : `${failed.length}개 실패 — ${failed.slice(0, 3).join(' / ')}`);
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
          await this.keepOld(job, d.path);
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
        failed.push(e.backup ? e.message : `${d.path}: ${e.message}`);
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
    let made;
    const rootDst = posix.join(job.destDir, job.name);
    if (job.isDir) {
      job.current = '목록 수집 중…';
      this.emit(job, true);
      const w = await this.walkTree(job, Math.min(FOLDERS, src.parallel || 1), { from: job.src, to: rootDst }, async ({ from, to }) => (await src.xlist(from)).filter((k) => !(k.isDir && k.isLink)) // 링크된 폴더는 순환 위험 → 건너뜀
        .map((k) => { const d = posix.join(to, k.name); return k.isDir ? { dir: { from: k.path, to: d } } : { file: { src: k.path, dst: d, size: k.size || 0, mtime: k.mtime || 0 } }; }));
      for (const x of w.plan) plan.push(x);
      made = await this.makeDirs(job, dst, w.dirs.map((d) => d.to));
    } else {
      plan.push({ src: job.src, dst: rootDst, size: job.item.size || 0, mtime: job.item.mtime || 0 });
      job.totalBytes = job.item.size || 0;
    }

    const { listings, existingOf, fresh, take } = this.remoteNames(job, dst, plan, made);
    const streams = this.abortable(job);

    const failed = await this.eachFile(job, plan, async (item, x) => {
      let dstPath = item.dst;
      let offset = 0;
      await x.hold(dstPath);
      const ex = await existingOf(dstPath);
      if (ex) {
        if (ex.isDir) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dstPath);
        const r = await this.resolveConflict(job, item, dstPath, { size: ex.size, mtime: ex.mtime }, () => posix.basename(fresh(dstPath)));
        if (r === 'skip') { job.skipped++; x.at(item.size); return; }
        if (r === 'resume' && ex.size < item.size) offset = ex.size;
        if (r === 'rename') { dstPath = fresh(dstPath); await x.hold(dstPath); this.noteRename(job, posix.basename(dstPath)); }
      }
      take(dstPath, item);
      x.ready();
      const over = dstPath === item.dst && !offset;
      if (over && ex) this.agree(job, dstPath, ex);
      if (over && mayExist(dst, ex, listings, dstPath) && !this.kept(job, dstPath, ex)) await this.keepOld(job, dstPath, item);
      job.current = item.src + ' → ' + dstPath + (offset ? `  (이어 보내기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
      this.emit(job, true);
      let wrote = 0;
      const at = (n) => { wrote = n; x.at(n); };
      const pipe = (to, from, into) => this.pipeFile(job, src, item, from, at, streams, (rs) => into(() => dst.writeFrom(rs, to, item.mtime, from, item.size)));
      if (!over || !(await this.swapRemote(job, dstPath, ex, item, `${job.srcSessId ? serverKey(src.profile) : ''}|${item.src}|${item.size}|${item.mtime}`, (to, from) => pipe(to, from, (go) => go())))) {
        await pipe(dstPath, offset, (go) => this.writeRemote(job, dstPath, go, over ? ex : null, () => wrote > offset));
      }
      if (offset) job.resumed++;
      job.filesDone++;
      x.at(item.size);
    });
    this.checkFailed(failed);
  }

  /** 취소하면 끊을 스트림들을 담는 곳 */
  abortable(job) {
    const streams = new Set();
    job.relayAbort = () => { for (const rs of streams) { try { rs.destroy(new Error('cancelled')); } catch (_) {} } };
    return streams;
  }

  /** src 에서 읽는 대로 write(스트림) 로 쓴다. at(n): 이 파일을 어디까지 보냈는지, streams: 취소할 때 끊을 것들 */
  async pipeFile(job, src, item, offset, at, streams, write) {
    const rs = await src.readStream(item.src, offset, item.size);
    streams.add(rs);
    if (job.cancelled) rs.destroy(new Error('cancelled'));
    let n = offset;
    const counter = new Transform({
      transform: (chunk, _e, cb) => { n += chunk.length; at(Math.min(n, item.size)); cb(null, chunk); },
    });
    pipeline(rs, counter, () => {});
    try {
      await write(counter);
    } catch (e) {
      if (job.cancelled) throw new Error('cancelled');
      throw new Error(`${item.src}: ${e.message}`);
    } finally {
      streams.delete(rs);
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
    if (this.leftovers) this.leftovers.begin(f, tmp);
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
      if (it.over) await this.keepOld(job, to, { src: job.src, size: it.size || 0 });
      f.keepRawName(job.src, to);
      await f.rename(tmp, to, !!it.over);
      this.endTemp(f, tmp, true);
      job.redo.delete(to);
      it.tmp = null;
      if (!job.viaPc) { job.doneBytes = job.totalBytes = Math.max(job.totalBytes, job.doneBytes); job.files = job.filesDone = 1; }
    } catch (e) {
      job.relayAbort = null;
      this.endTemp(f, tmp, false);
      if (f.closed) throw new Error('복사하는 중에 연결이 끊겼습니다. 다시 시도하면 처음부터 복사합니다.');
      try { await f.discard(tmp); it.tmp = null; this.endTemp(f, tmp, true); } catch (_) {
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
    const streams = this.abortable(job);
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
        } else await this.pipeFile(job, f, item, 0, (n) => { job.doneBytes = base + n; this.emit(job); }, streams, (rs) => f.writeFrom(rs, item.dst, item.mtime, 0, item.size));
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
    const undo = job.undo = { created: [], moved: [], dirsCreated: [], dirsRemoved: [], overwritten: 0, binned: 0 };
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

    // 작은 파일은 몇 개씩 함께. 같은 이름을 묻는 것은 하나씩 차례로 하고, 끝난 것만 되돌리기 기록에 남긴다
    const active = new Map(); // 쓰고 있는 받는 쪽 파일 → Promise
    let bad = null;
    const drain = async (n) => { while (active.size > n) await Promise.race(active.values()); };
    const copyOne = async (item, dst, ex) => {
      let sent = 0;
      const at = (n) => { job.doneBytes += n - sent; sent = n; this.emit(job); };
      let done = false, how = '';
      const near = move && path.parse(path.resolve(item.src)).root.toLowerCase() === path.parse(path.resolve(dst)).root.toLowerCase();
      const times = async (p) => { try { await fs.promises.utimes(p, new Date(item.atime || item.mtime), new Date(item.mtime)); } catch (_) {} };
      if (ex && await this.binFor(job, dst, ex)) {
        if (near) try { how = await this.placeLocal(job, dst, item.src); done = true; } catch (e) { if (e.code !== 'EXDEV') throw e; }
        else {
          how = await this.swapLocal(job, dst, item, '', (tmp) => copyFileProgress(job, item.src, tmp, item.size, at), times);
          if (move) { try { await fs.promises.unlink(item.src); } catch (e) { throw friendlyFsError(e, item.src); } }
          done = true;
        }
      }
      if (ex) { if (how === 'bin') undo.binned++; else if (how !== 'same') undo.overwritten++; }
      if (move && !done) {
        try { await fs.promises.rename(item.src, dst); done = true; } catch (e) { if (e.code !== 'EXDEV') throw friendlyFsError(e, item.src); }
      }
      if (!done) {
        try { await copyFileProgress(job, item.src, dst, item.size, at); } catch (e) { at(0); throw e; }
        await times(dst);
        if (move) {
          try { await fs.promises.unlink(item.src); } catch (e) { throw friendlyFsError(e, item.src); }
        }
      }
      job.sent.set(item.dst, { size: item.size, mtime: item.mtime });
      if (move) undo.moved.push([item.src, dst]);
      else if (rootExisted || !isDir) { if (!ex) undo.created.push(dst); }
      job.filesDone++;
      at(item.size);
    };
    try { for (const item of plan) {
      if (bad) break;
      if (job.cancelled) throw new Error('cancelled');
      let dst = item.dst;
      let ex = null;
      if (active.has(dst.toLowerCase())) await drain(0); // 대소문자만 다른 이름
      try { ex = fs.statSync(dst); } catch (_) {}
      if (ex) {
        await drain(0); // 묻는 동안 뒤에서 따로 진행되지 않게
        if (bad) break;
        if (ex.isDirectory()) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dst);
        if (same(item.src, dst)) { job.skipped++; job.doneBytes += item.size; continue; }
        const r = await this.resolveConflict(job, item, dst, { size: ex.size, mtime: ex.mtimeMs }, () => path.basename(uniqueLocal(dst)));
        if (r === 'skip') { job.skipped++; job.doneBytes += item.size; this.emit(job); continue; }
        if (r === 'rename') { dst = uniqueLocal(dst); ex = null; this.noteRename(job, path.basename(dst)); }
      }
      const small = item.size <= PC_SMALL, key = dst.toLowerCase();
      await drain(small ? PC_TOGETHER - 1 : 0);
      if (bad) break;
      if (job.cancelled) throw new Error('cancelled');
      job.current = item.src;
      this.emit(job, !small);
      active.set(key, copyOne(item, dst, ex).catch((e) => { bad = bad || e; }).finally(() => active.delete(key)));
      if (!small) await drain(0);
    } } finally { await drain(0); } // 실패하거나 취소해도 하던 것은 마친다 (되돌리기 기록에 빠지지 않게)
    if (bad) throw bad;
    // 이동: 비워진 원본 폴더 정리 (깊은 것부터)
    if (move && isDir) {
      for (const [d] of dirs.slice().reverse()) {
        try { await fs.promises.rmdir(d); undo.dirsRemoved.push(d); } catch (_) { /* 남은 파일이 있으면 그대로 */ }
      }
    }
  }

  /** 내 PC 복사/이동 되돌리기. 복사한 것은 휴지통으로, 옮긴 것은 제자리로 */
  async undo(ids) {
    const out = { restored: 0, trashed: 0, failed: [], overwritten: 0, binned: 0 };
    const { shell } = require('electron');
    for (const id of ids.slice().reverse()) {
      const job = this.jobs.get(id);
      if (!job || !job.undo || job.undone) continue;
      if (['queued', 'running'].includes(job.status)) throw new Error('작업이 아직 끝나지 않았습니다. 끝난 뒤에 되돌리세요.');
      const u = job.undo;
      out.overwritten += u.overwritten;
      out.binned += u.binned;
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
    const rootDst = path.join(job.destDir, safeLocalName(job.name));
    if (job.item.plan) {
      plan.push(...job.item.plan);
      for (const d of job.item.dirs || []) fs.mkdirSync(d, { recursive: true });
    } else if (job.isDir) {
      job.current = '목록 수집 중…';
      this.emit(job, true);
      const w = await this.walkTree(job, Math.min(FOLDERS, f.parallel || 1), { from: job.src, to: rootDst }, async ({ from, to }) => (await f.xlist(from)).filter((k) => !(k.isDir && k.isLink)) // 링크된 폴더는 순환 위험 → 건너뜀
        .map((k) => { const d = path.join(to, safeLocalName(k.name)); return k.isDir ? { dir: { from: k.path, to: d } } : { file: { src: k.path, dst: d, size: k.size, mtime: k.mtime } }; }));
      for (const x of w.plan) plan.push(x);
      for (const d of w.dirs) fs.mkdirSync(d.to, { recursive: true });
    } else {
      plan.push({ src: job.src, dst: rootDst, size: job.totalBytes, mtime: job.srcMtime });
    }
    job.out = job.item.plan ? job.destDir : rootDst;

    const busy = (p) => this.writing.has(this.writeKey(job, p));
    const failed = await this.eachFile(job, plan, async (item, x) => {
      let dst = item.dst;
      let st = null;
      let offset = 0;
      let swap = false; // 있던 것을 휴지통으로 보내고 바꾼다
      await x.hold(dst);
      try { st = fs.statSync(dst); } catch (_) {}
      const convertThis = job.convert && conv.isCandidate(dst, conv.parseExts(job.convert.exts));
      if (st) {
        if (job.item.plan && st.isDirectory()) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dst);
        const r = await this.resolveConflict(job, item, dst, { size: st.size, mtime: st.mtimeMs }, () => path.basename(uniqueLocal(dst, busy)));
        if (r === 'skip') { job.skipped++; x.at(item.size); return; }
        if (r === 'rename') { dst = uniqueLocal(dst, busy); if (!job.isDir && !job.item.plan) job.out = dst; await x.hold(dst); this.noteRename(job, path.basename(dst)); }
        if (r === 'resume' && !convertThis && st.size < item.size) offset = st.size; // 변환 대상은 처음부터
        if (r !== 'rename' && !offset && !this.half.has(this.fileKey(job, dst))) { swap = await this.binFor(job, dst, st); this.agree(job, dst, { size: st.size, mtime: st.mtimeMs }); }
      }
      x.ready();
      job.current = item.src + (offset ? `  (이어받기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
      this.emit(job, true);
      if (job.item.plan) { item.started = true; fs.mkdirSync(path.dirname(dst), { recursive: true }); }
      const finish = (p) => {
        if (!convertThis) return;
        try {
          const r = conv.convertFile(p, p, job.convert.remote, job.convert.local);
          if (r.changed) job.converted++;
          rememberOrig(f, item.src, r.kind);
        } catch (_) { /* 변환 실패 시 원본 그대로 둠 */ }
      };
      if (swap) await this.swapLocal(job, dst, item, `${item.src}|${item.size}|${item.mtime}`, (tmp, at) => f.download(item.src, tmp, x.at, item.mtime, at, item.size), finish);
      else {
        const key = this.fileKey(job, dst);
        this.half.add(key); // 끝나기 전에 멈추면 거기 있는 것은 우리가 받다 만 조각이다
        try { await f.download(item.src, dst, x.at, item.mtime, offset, item.size); } catch (e) {
          if (job.cancelled) job.left.push({ path: dst, pc: true, size: null });
          throw e;
        }
        this.half.delete(key);
        if (offset) job.resumed++;
        finish(dst);
      }
      job.filesDone++;
      x.at(item.size);
    });
    if (job.item.plan) await this.finishPlan(job, failed); else this.checkFailed(failed);
  }

  /* -------- 업로드: 로컬 → 원격 -------- */
  async runUpload(job) {
    const f = job.fsys;
    const plan = [];
    let made;
    const rootDst = posix.join(job.destDir, job.name);
    if (job.item.plan) {
      plan.push(...job.item.plan);
      made = await this.makeDirs(job, f, job.item.dirs || []);
    } else if (job.isDir) {
      job.current = '목록 수집 중…';
      this.emit(job, true);
      const w = await this.walkTree(job, 4, { from: job.src, to: rootDst }, async ({ from, to }) => {
        const out = [];
        for (const e of await fs.promises.readdir(from, { withFileTypes: true })) {
          const lp = path.join(from, e.name), rp = posix.join(to, e.name);
          let st;
          try { st = await fs.promises.stat(lp); } catch (_) { continue; }
          if (!st.isDirectory()) out.push({ file: { src: lp, dst: rp, size: st.size, mtime: st.mtimeMs } });
          else if (!e.isSymbolicLink()) out.push({ dir: { from: lp, to: rp } });
        }
        return out;
      });
      for (const x of w.plan) plan.push(x);
      made = await this.makeDirs(job, f, w.dirs.map((d) => d.to));
    } else {
      let st = null;
      try { st = fs.statSync(job.src); } catch (e) { throw new Error('내 PC 파일을 읽을 수 없습니다: ' + job.src); }
      job.totalBytes = st.size;
      plan.push({ src: job.src, dst: rootDst, size: st.size, mtime: st.mtimeMs });
    }

    const { listings, existingOf, fresh, take } = this.remoteNames(job, f, plan, made);

    const failed = await this.eachFile(job, plan, async (item, x) => {
      let dst = item.dst;
      let offset = 0;
      await x.hold(dst);
      if (job.item.plan) { const st = await fs.promises.stat(item.src); item.size = st.size; item.mtime = st.mtimeMs; } // 비교한 뒤 또 고쳤을 수 있음
      const convertThis = job.convert && conv.isCandidate(item.src, conv.parseExts(job.convert.exts));
      const ex = await existingOf(dst);
      if (ex) {
        if (ex.isDir) throw new Error('같은 이름의 폴더가 이미 있습니다: ' + dst);
        const r = await this.resolveConflict(job, item, dst, { size: ex.size, mtime: ex.mtime }, () => posix.basename(fresh(dst)));
        if (r === 'skip') { job.skipped++; x.at(item.size); return; }
        if (r === 'resume' && !convertThis && ex.size < item.size) offset = ex.size;
        if (r === 'rename') { dst = fresh(dst); await x.hold(dst); this.noteRename(job, posix.basename(dst)); }
      }
      take(dst, item);
      x.ready();
      job.current = item.src + (offset ? `  (이어 올리기 ${Math.round((offset / item.size) * 100)}%부터)` : '');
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
      try {
        const over = dst === item.dst && !offset, size = tmp ? fs.statSync(tmp).size : item.size;
        if (over && ex) this.agree(job, dst, ex);
        if (over && mayExist(f, ex, listings, dst) && !this.kept(job, dst, ex)) await this.keepOld(job, dst, { src: srcFile, size });
        item.started = true;
        let wrote = 0;
        const write = (to, from) => f.upload(srcFile, to, (n) => { wrote = n; x.at(Math.min(n, item.size)); }, item.mtime, from);
        if (!over || !(await this.swapRemote(job, dst, ex, { src: srcFile, size }, tmp ? null : `${item.src}|${item.size}|${item.mtime}`, write))) {
          await this.writeRemote(job, dst, () => write(dst, offset), dst === item.dst ? ex : null, () => wrote > offset);
        }
        if (offset) job.resumed++;
      } finally {
        if (tmp) { try { fs.unlinkSync(tmp); } catch (_) {} }
      }
      job.filesDone++;
      x.at(item.size);
    });
    if (job.item.plan) await this.finishPlan(job, failed); else this.checkFailed(failed);
  }
}

const sameFile = (a, b) => a.size === b.size && Math.abs((a.mtime || 0) - (b.mtime || 0)) <= 2000;

/**
 * 서버에 이 파일이 있을 수 있는지: 목록에 있거나, 목록을 못 읽었거나, 목록에 안 나올 수 있는 숨김 파일이거나,
 * EUC-KR 서버의 한글 이름 (짧은 이름은 자동 감지가 다른 글자로 읽어 목록에서 못 찾는 일이 있다)
 */
function mayExist(f, ex, listings, p) {
  const name = posix.basename(p), names = listings.get(posix.dirname(p));
  if (names.made) return !!ex; // 우리가 방금 만든 폴더
  return !!ex || !!names.unread || name.startsWith('.') || (f.encoding !== 'utf8' && /[^\x00-\x7f]/.test(name));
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

/** busy(경로): 아직 파일은 없지만 곧 쓸 이름인지 */
function uniqueLocal(p, busy = () => false) {
  return uniqueName(p, (n) => { const q = path.join(path.dirname(p), n); return fs.existsSync(q) || busy(q); }, path);
}

module.exports = { TransferManager };
