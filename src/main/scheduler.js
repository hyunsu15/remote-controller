'use strict';
/**
 * 스크립트 예약 실행
 * - schedule: { enabled, type: 'daily'|'weekly'|'interval'|'once', time:'HH:MM', days:[0..6], every:분, at:'YYYY-MM-DDTHH:MM',
 *               timeoutMin, notify:'always'|'error'|'never', lastRun, since }
 * - 원격 스크립트는 터미널 탭 없이 백그라운드로 접속해서 실행하고, 출력과 결과를 기록에 남긴다.
 * - 프로그램이 켜져 있는 동안만 동작. 1시간 넘게 놓친 예약은 건너뛴다(절전 후 깨어났을 때 몰아서 실행하지 않음).
 */
const fs = require('fs');
const { TerminalSession } = require('./ssh');
const { Automation, LocalRun, makeResolver, needAnswers, stripAnsi } = require('./scripts');
const { redactor } = require('./deploy');

const LATE_MS = 60 * 60 * 1000;
const OUT_MAX = 20000;
const LOG_MAX = 300;

function parseHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  return m && +m[1] < 24 && +m[2] < 60 ? [+m[1], +m[2]] : null;
}

/** 다음 실행 시각 (ms) 또는 null */
function nextRun(sch, from = Date.now()) {
  if (!sch || !sch.enabled) return null;
  if (sch.type === 'interval') {
    const every = Math.max(1, parseInt(sch.every, 10) || 60) * 60000;
    const base = sch.lastRun || sch.since || from;
    let t = base + every;
    if (t <= from) t = base + Math.ceil((from - base) / every) * every;
    if (t <= from) t += every;
    return t;
  }
  if (sch.type === 'once') {
    const t = Date.parse(sch.at);
    if (isNaN(t) || (sch.lastRun && sch.lastRun >= t)) return null;
    if (sch.since && sch.since > t + 60000) return null; // 저장할 때 이미 지난 시각
    return t;
  }
  const hm = parseHM(sch.time);
  if (!hm) return null;
  const days = sch.type === 'weekly' ? (Array.isArray(sch.days) ? sch.days.map(Number) : []) : [0, 1, 2, 3, 4, 5, 6];
  if (!days.length) return null;
  const now = new Date(from);
  for (let i = 0; i < 8; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, hm[0], hm[1], 0, 0);
    if (d.getTime() > from && days.includes(d.getDay())) return d.getTime();
  }
  return null;
}

const tail = (s) => (s.length > OUT_MAX ? '…(앞부분 생략)\n' + s.slice(-OUT_MAX) : s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Scheduler {
  /**
   * opts: { scriptStore, store, logFile, send(channel, ...), notify(title, body), sshCtx(), deploys?: DeployRuns }
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.next = new Map();
    this.running = new Set();
    this.seq = 0;
    this.log = [];
    try { this.log = JSON.parse(fs.readFileSync(this.logFile, 'utf8')); } catch (_) { this.log = []; }
    if (!Array.isArray(this.log)) this.log = [];
  }

  start(intervalMs = 15000) {
    this.refresh();
    this.timer = setInterval(() => this.tick(), intervalMs);
  }

  stop() { clearInterval(this.timer); }

  refresh() {
    this.next.clear();
    const now = Date.now();
    for (const sc of this.scriptStore.list()) {
      const sch = sc.schedule;
      if (!sch || !sch.enabled) continue;
      if (sch.type === 'interval' && !sch.since) { sch.since = now; this.scriptStore.persist(); }
      const t = nextRun(sch, now - 1000);
      if (t) this.next.set(sc.id, t);
    }
    this.send && this.send('schedule:next', this.nextMap());
  }

  nextMap() { return Object.fromEntries(this.next); }

  tick(now = Date.now()) {
    for (const [id, t] of [...this.next]) {
      if (t > now) continue;
      this.next.delete(id);
      const sc = this.scriptStore.list().find((x) => x.id === id);
      if (!sc || !sc.schedule || !sc.schedule.enabled) continue;
      if (now - t > LATE_MS) { this.markRun(sc, now, true); continue; } // 너무 늦음 → 건너뜀
      if (this.running.has(id)) continue;
      this.run(sc, 'schedule').catch(() => {});
    }
  }

  /** 실행 후 lastRun 기록, '한 번' 예약은 끔, 다음 시각 계산 */
  markRun(sc, at, skipped) {
    const item = this.scriptStore.list().find((x) => x.id === sc.id);
    if (!item || !item.schedule) return;
    item.schedule.lastRun = at;
    if (item.schedule.type === 'once') item.schedule.enabled = false;
    if (skipped) item.schedule.lastSkipped = at;
    this.scriptStore.persist();
    const t = nextRun(item.schedule, Date.now());
    if (t) this.next.set(sc.id, t); else this.next.delete(sc.id);
    this.send && this.send('schedule:next', this.nextMap());
  }

  /** 스크립트 실행 (trigger: 'schedule' | 'manual'). 기록 항목을 돌려줌 */
  async run(sc, trigger = 'manual') {
    if (this.running.has(sc.id)) throw new Error('이미 실행 중입니다.');
    this.running.add(sc.id);
    const startedAt = Date.now();
    const sch = sc.schedule || {};
    const timeoutMs = Math.max(1, parseFloat(sch.timeoutMin) || 10) * 60000;
    const entry = { id: 'r' + startedAt.toString(36) + (++this.seq), scriptId: sc.id, name: sc.name, kind: sc.kind, trigger, startedAt, runs: [] };
    this.send && this.send('schedule:started', { scriptId: sc.id, name: sc.name, trigger });
    try {
      if (sc.kind === 'local') entry.runs.push(await this.runLocal(sc, timeoutMs));
      else {
        const targets = sc.targets || [];
        if (!targets.length) entry.runs.push({ target: '-', status: 'error', message: '대상 서버가 없습니다.', output: '' });
        else entry.runs.push(...(await this.runTargets(sc, targets, timeoutMs, trigger, entry)));
      }
    } finally {
      this.running.delete(sc.id);
    }
    entry.endedAt = Date.now();
    entry.status = entry.runs.every((r) => r.status === 'ok') ? 'ok' : 'error';
    this.log.unshift(entry);
    if (this.log.length > LOG_MAX) this.log.length = LOG_MAX;
    this.saveLog();
    if (trigger === 'schedule') this.markRun(sc, startedAt);
    const notify = sch.notify || 'always';
    if (this.notify && (notify === 'always' || (notify === 'error' && entry.status !== 'ok'))) {
      const bad = entry.runs.filter((r) => r.status !== 'ok');
      this.notify(`${entry.status === 'ok' ? '✔' : '✘'} 스크립트 ${trigger === 'schedule' ? '예약 실행' : '실행'}: ${sc.name}`,
        entry.status === 'ok' ? `완료 (${entry.runs.length}곳, ${Math.round((entry.endedAt - startedAt) / 1000)}초)` : bad.map((r) => `${r.target}: ${r.message}`).join('\n').slice(0, 250));
    }
    this.send && this.send('schedule:ran', this.summary(entry));
    return entry;
  }

  summary(e) {
    return { ...e, runs: e.runs.map((r) => ({ target: r.target, status: r.status, message: r.message, code: r.code })) };
  }

  /** 대상 서버 모두. 배포 단계가 있거나 "한 서버씩" 이면 차례로 실행하고, 실패하면 남은 서버는 시작하지 않는다 */
  async runTargets(sc, targets, timeoutMs, trigger, entry) {
    if (!this.deploys) return Promise.all(targets.map((pid) => this.runRemote(sc, pid, timeoutMs, trigger)));
    const profiles = targets.map((id) => { try { return this.store.getFull(id); } catch (_) { return { id, name: id }; } });
    let chk, run = null;
    try {
      needAnswers(sc, '. 예약과 백그라운드 실행에서는 물어볼 수 없으니, 스크립트 창에서 실행하세요.');
      chk = await this.deploys.check(sc, profiles.filter((p) => p.host));
      if (chk.deploy || (chk.oneByOne && targets.length > 1)) run = this.deploys.begin({ script: sc, profiles, trigger });
    } catch (e) { return [{ target: '-', status: 'error', message: e.message + '\n(서버에는 접속하지 않았습니다)', output: '' }]; }
    if (run) entry.deployId = run.id;
    const one = async (pid) => {
      const r = await this.runRemote(sc, pid, timeoutMs, trigger, run);
      if (run && r.status !== 'ok') this.deploys.fail(run.id, pid, r.message);
      return r;
    };
    try {
      if (run && chk.locals.some((x) => x.once)) {
        let late = false;
        const timer = setTimeout(() => { late = true; this.deploys.stopLocal(run.id); }, timeoutMs);
        try { await this.deploys.prepare(run, sc, profiles.filter((p) => p.host)); } catch (e) {
          return [{ target: '내 PC', status: 'error', message: (late ? `시간 초과 (${Math.round(timeoutMs / 60000)}분)` : e.message) + '\n(서버에는 접속하지 않았습니다)', output: run.local.out }];
        } finally { clearTimeout(timer); }
      }
      if (!chk.oneByOne) return await Promise.all(targets.map(one));
      const out = [];
      for (const [i, pid] of targets.entries()) {
        out.push(out.some((r) => r.status !== 'ok') ? { target: profiles[i].name || profiles[i].host, status: 'skipped', message: '앞 서버가 실패해 시작하지 않음', output: '' } : await one(pid));
      }
      return out;
    } finally { if (run) this.deploys.finish(run.id); }
  }

  async runRemote(sc, pid, timeoutMs, trigger, run) {
    let prof;
    try { prof = this.store.getFull(pid); } catch (_) { return { target: pid, status: 'error', message: '서버가 목록에서 삭제되었습니다.', output: '' }; }
    const target = `${prof.name || prof.host} (${prof.username ? prof.username + '@' : ''}${prof.host})`;
    let out = '';
    const session = new TerminalSession('sch' + (++this.seq), prof, (ch, _id, data) => {
      if (ch === 'term:data') out = (out + data).slice(-OUT_MAX * 2);
    });
    const ctx = this.sshCtx();
    if (trigger === 'schedule') ctx.askHostKey = async ({ previous }) => !previous; // 아무도 없을 때 대화상자로 멈추지 않게: 처음 보는 키는 기억하고 접속, 바뀐 키는 거부
    ctx.askPwChange = null; // 백그라운드 실행 중에는 비밀번호 변경을 묻지 않음 (서버가 요구하면 실패로 기록)
    try {
      await session.open(ctx, 200, 50);
    } catch (e) {
      const m = /host key|호스트 키/i.test(e.message) ? e.message + ' (전에 접속한 서버와 키가 다릅니다. 직접 접속해서 새 키로 바꿔도 되는지 확인하세요)' : e.message;
      return { target, status: 'error', message: m, output: '' };
    }
    let final = null;
    let timedOut = false;
    const resolve = makeResolver({ profile: prof, password: session.password, store: this.store });
    const onState = (state, info) => { if (['done', 'error', 'stopped'].includes(state)) final = { state, ...info }; };
    let auto;
    try {
      const dep = run ? this.deploys.target({ script: sc, runId: run.id, profile: prof, session, resolve, ctx }) : null;
      auto = new Automation(session, sc, resolve, dep ? dep.report(onState) : onState, dep);
    } catch (e) { session.close(); return { target, status: 'error', message: e.message, output: '' }; }
    const timer = setTimeout(() => { timedOut = true; auto.stop(); }, timeoutMs);
    try { await session.runAutomation(auto); } catch (e) { final = { state: 'error', message: e.message }; }
    clearTimeout(timer);
    await sleep(400); // 마지막 출력
    session.close();
    const ok = final && final.state === 'done';
    return {
      target, status: ok ? 'ok' : 'error',
      message: timedOut ? `시간 초과 (${Math.round(timeoutMs / 60000)}분)` : ok ? '완료' : (final ? final.message : '알 수 없는 오류'),
      output: tail(redactor(prof, session.password)(stripAnsi(out).replace(/\r\n/g, '\n').replace(/\r/g, ''))),
    };
  }

  runLocal(sc, timeoutMs) {
    return new Promise((resolve) => {
      let profile = null, password = '';
      if (sc.target) {
        try {
          profile = this.store.getFull(sc.target);
          password = (profile.candidates[0] && profile.candidates[0].password) || profile.password || '';
        } catch (_) { profile = null; }
      }
      let out = '';
      let timedOut = false;
      const target = profile ? `이 PC (${profile.name || profile.host})` : '이 PC';
      const run = new LocalRun('sch' + (++this.seq), sc, {
        profile, password, store: this.store,
        onData: (t) => { out = (out + t).slice(-OUT_MAX * 2); },
        onInfo: (m) => { out += `[${m}]\n`; },
        onExit: (code) => {
          clearTimeout(timer);
          const ok = code === 0 && !timedOut;
          resolve({ target, status: ok ? 'ok' : 'error', code, message: timedOut ? `시간 초과 (${Math.round(timeoutMs / 60000)}분)` : ok ? '완료' : `종료 코드 ${code}`, output: tail(stripAnsi(out).replace(/\r\n/g, '\n')) });
        },
      });
      const timer = setTimeout(() => { timedOut = true; run.stop(); }, timeoutMs);
      try { run.start(); } catch (e) { clearTimeout(timer); resolve({ target, status: 'error', message: e.message, output: '' }); }
    });
  }

  history(scriptId, limit = 50) {
    return (scriptId ? this.log.filter((e) => e.scriptId === scriptId) : this.log).slice(0, limit);
  }

  clearHistory(scriptId) {
    this.log = scriptId ? this.log.filter((e) => e.scriptId !== scriptId) : [];
    this.saveLog();
  }

  saveLog() {
    try { fs.writeFileSync(this.logFile, JSON.stringify(this.log), 'utf8'); } catch (_) {}
  }
}

module.exports = { Scheduler, nextRun, parseHM };
