'use strict';
/**
 * 전송을 작업 표시줄과 Windows 알림으로 알려 준다 (창을 보고 있지 않아도 알 수 있게).
 *  - 보내는 동안 진행률, 실패하면 빨갛게 (창을 보면 지운다)
 *  - 모두 끝났는데 창이 뒤에 있으면 깜빡인다. 오래(LONG) 걸린 것은 Windows 알림도 띄운다
 * 이어서 시작한 것까지 한 묶음으로 센다: 진행 중인 것이 하나도 없어지면 끝난 것이다
 */
const LONG = 10000, EVERY = 200;
const LIVE = ['queued', 'running'];

class Taskbar {
  /** ui: { bar(값, 상태), focused(), flash(), notify(제목, 내용) } */
  constructor(ui, now = Date.now) {
    Object.assign(this, { ui, now, on: true, jobs: new Map(), live: 0, total: 0, done: 0, since: 0, shown: false, at: 0 });
  }

  setOn(on) {
    this.on = !!on;
    if (!on && this.shown) this.bar(-1);
  }

  bar(v, mode = 'normal') { this.shown = v >= 0; this.at = this.now(); this.ui.bar(v, mode); }

  /** 전송 하나의 새 소식 (xfer:update) */
  update(j) {
    const was = this.jobs.get(j.id), live = LIVE.includes(j.status);
    if (!was && !live) return;
    if (!this.live && live) { this.since = this.now(); this.failed = false; }
    this.live += (live ? 1 : 0) - (was && was.live ? 1 : 0);
    this.total += (j.totalBytes || 0) - (was ? was.total : 0);
    this.done += Math.min(j.doneBytes || 0, j.totalBytes || 0) - (was ? was.done : 0);
    this.jobs.set(j.id, { live, status: j.status, name: j.name, error: j.error, direction: j.direction, total: j.totalBytes || 0, done: Math.min(j.doneBytes || 0, j.totalBytes || 0) });
    if (!this.live) return this.end();
    if (this.on && (!this.shown || this.now() - this.at >= EVERY)) this.bar(this.total ? Math.min(1, this.done / this.total) : 0);
  }

  end() {
    const all = [...this.jobs.values()], took = this.now() - this.since;
    this.jobs.clear();
    this.total = this.done = 0;
    const bad = all.filter((j) => j.status === 'error'), ok = all.filter((j) => j.status === 'done');
    if (!this.on) return;
    const seen = this.ui.focused();
    if (bad.length && !seen) this.bar(1, 'error'); else this.bar(-1);
    if (seen || !(bad.length || ok.length)) return; // 직접 취소했거나 보고 있다
    this.ui.flash();
    if (took < LONG) return;
    const what = { up: '업로드', down: '다운로드', copy: '복사', scopy: '복사', move: '이동' };
    const of = (list) => (list.every((j) => j.direction === list[0].direction) && what[list[0].direction]) || '전송';
    if (bad.length) this.ui.notify(all.length > 1 ? `${all.length}개 중 ${bad.length}개 ${of(bad)} 실패` : `${of(bad)} 실패`, `${bad[0].name}: ${bad[0].error || ''}`);
    else this.ui.notify(`${of(ok)} 완료`, ok.length > 1 ? `${ok[0].name} 외 ${ok.length - 1}개` : ok[0].name);
  }

  /** 사용자가 창을 봄: 실패 표시를 지운다 */
  seen() { if (!this.live && this.shown) this.bar(-1); }
}

module.exports = { Taskbar, LONG };
