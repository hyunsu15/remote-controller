'use strict';
/**
 * 여러 서버 고르기 (일괄 명령, 서버 스크립트가 함께 쓴다): 이름으로 거르기, 그룹째 고르기, 전체·해제, 몇 개 골랐는지.
 * [전체]·[해제]와 그룹 칸은 지금 보이는 것만 바꾼다. 걸러서 안 보이는 것도 골라 둔 것은 그대로이고, 몇 개인지 알린다.
 */
class ServerPick {
  /** picked: 고른 id 의 Set (이 안을 고친다). onChange(고른 수). cls: 목록 상자의 클래스. few: 서버가 이보다 적으면 거르기·전체 줄을 두지 않는다 */
  constructor({ picked, onChange, cls, few = 1 }) {
    Object.assign(this, { picked, onChange, few });
    this.filter = el('input.filter-input.sp-filter', { placeholder: '이름·주소·그룹으로 거르기', spellcheck: false, 'aria-label': '서버 거르기', oninput: () => this.draw(),
      onkeydown: (e) => { if (e.key === 'Escape' && this.filter.value) { e.stopPropagation(); this.filter.value = ''; this.draw(); } } });
    this.count = el('span.sp-count', { role: 'status' });
    this.allBtn = el('button.btn.small', { type: 'button', onclick: () => this.set(this.shown(), true) }, '전체');
    this.noneBtn = el('button.btn.small', { type: 'button', onclick: () => this.set(this.shown(), false) }, '해제');
    this.bar = el('div.sp-bar', this.filter, this.count, this.allBtn, this.noneBtn);
    this.list = el('div.' + cls);
    this.draw();
  }

  all() { return Profiles.grouped(State.profiles.filter((p) => Profiles.isSSH(p))).flatMap(([, ps]) => ps); } // 왼쪽 서버 목록과 같은 순서
  /** 고른 서버들 (지운 서버는 뺀다) */
  chosen() { return this.all().filter((p) => this.picked.has(p.id)); }
  shown() {
    const words = this.filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return this.all().filter((p) => { const t = [p.name, p.host, p.group, p.username].join(' ').toLowerCase(); return words.every((w) => t.includes(w)); });
  }
  set(ps, on) { for (const p of ps) if (on) this.picked.add(p.id); else this.picked.delete(p.id); this.draw(); }

  draw() {
    const ps = this.shown(), top = this.list.scrollTop, n = this.chosen().length, hidden = n - ps.filter((p) => this.picked.has(p.id)).length, total = this.all().length, any = !!total;
    this.bar.classList.toggle('hidden', total < this.few);
    this.count.textContent = `${n}개 선택${hidden ? ` (${hidden}개 안 보임)` : ''}`;
    this.count.title = hidden ? '고른 서버 가운데 지금 거르기에 맞지 않아 목록에 안 보이는 것도 함께 실행합니다' : '';
    this.count.classList.toggle('on', !!n);
    this.allBtn.title = this.filter.value.trim() ? '지금 보이는 서버를 모두 고릅니다' : '모든 서버를 고릅니다';
    this.noneBtn.title = this.filter.value.trim() ? '지금 보이는 서버만 해제합니다' : '모두 해제합니다';
    this.allBtn.disabled = ps.every((p) => this.picked.has(p.id));
    this.noneBtn.disabled = !ps.some((p) => this.picked.has(p.id));
    this.list.replaceChildren();
    if (!any) this.list.append(noServers(() => this.draw()));
    else if (!ps.length) this.list.append(el('div.muted.sp-none', '맞는 서버가 없습니다.'));
    const groups = Profiles.grouped(ps);
    for (const [g, list] of groups) {
      if (g || groups.length > 1) {
        const on = list.filter((p) => this.picked.has(p.id)).length;
        const cb = el('input', { type: 'checkbox', checked: on === list.length, onchange: () => this.set(list, cb.checked) });
        cb.indeterminate = on > 0 && on < list.length;
        this.list.append(el('label.batch-group', cb, el('span.sp-name', g || '(그룹 없음)'), el('span.muted.small', `${on ? on + '/' : ''}${list.length}`)));
      }
      for (const p of list) {
        const cb = el('input', { type: 'checkbox', checked: this.picked.has(p.id), dataset: { id: p.id }, onchange: () => { this.set([p], cb.checked); const at = this.list.querySelector(`[data-id="${CSS.escape(p.id)}"]`); if (at) at.focus(); } });
        this.list.append(el('label.batch-host', { title: `${p.name || p.host} · ${Profiles.addrOf(p)}` }, cb, el('span.dot', { style: { background: p.color || '#5b8def' } }), el('span.sp-name', p.name || p.host), el('span.muted.small.sp-addr', Profiles.addrOf(p))));
      }
    }
    this.list.scrollTop = top;
    this.onChange(n);
  }
}
