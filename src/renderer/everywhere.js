'use strict';
/**
 * ListPick: 쳐서 거르고 ↑↓ Enter 로 고르는 목록 창 (파일 구조, 쓰인 곳, 최근 파일, 리팩토링 메뉴)
 * Everywhere: 통합 검색 (Shift 두 번, IntelliJ 의 Search Everywhere). 기능·열린 탭·파일·서버·설정을 한 칸에서 찾아 바로 실행한다
 */

/** 행 { icon, name, sub, tag(앞에 흐리게), key(단축키), find(함께 찾는 말), depth, dim, run } 이 친 말에 얼마나 맞는지. 안 맞으면 -1 */
function rowScore(row, words) {
  if (!words.length) return 0;
  const name = row.name.toLowerCase(), tight = name.replace(/\s+/g, ''), rest = `${name} ${row.tag || ''} ${row.sub || ''} ${row.find || ''}`.toLowerCase();
  const known = new Set((row.find || '').toLowerCase().split(/\s+/));
  let total = 0;
  for (const w of words) {
    if (name.startsWith(w)) total += 100;
    else if (known.has(w)) total += 85; // "로그" 는 "프로그램" 보다 실시간 보기
    else if (name.includes(w) || tight.includes(w)) total += 70;
    else if (rest.includes(w)) total += 40;
    else if (hasWord(rest, w)) total += 25;
    else if (/^[\w$]{2,}$/.test(w) && subseq(tight, w) >= 40) total += 10;
    else return -1;
  }
  return total;
}
const wordsOf = (text) => text.trim().toLowerCase().split(/\s+/).filter(Boolean);

function pickRow(r, on, words, act) {
  return el('div.qo-item.lp-item' + (on ? '.active' : '') + (r.dim ? '.dim' : ''), {
    title: r.sub || r.name,
    onmousedown: (e) => { e.preventDefault(); if (e.button === 0) act(e); },
    style: r.depth ? { paddingLeft: 10 + r.depth * 18 + 'px' } : null,
  },
  r.icon ? el('span', r.icon) : null, r.tag ? el('span.lp-tag', r.tag) : null,
  el('span.qo-name' + (r.mono ? '.mono' : ''), highlight(r.name, words)), r.sub ? el('span.qo-path', r.sub) : null,
  r.state ? el('span.lp-state' + (r.state === '켜짐' ? '.on' : ''), r.state) : null, r.key ? el('kbd', r.key) : null);
}

/** 위아래 키로 고르는 입력칸과 목록. rows() 를 다시 그릴 때마다 묻는다 */
function pickKeys(input, list, st, choose) {
  const mark = () => { const items = list.querySelectorAll('.lp-item'); items.forEach((x, i) => x.classList.toggle('active', i === st.active)); if (items[st.active]) items[st.active].scrollIntoView({ block: 'nearest' }); };
  input.addEventListener('keydown', (e) => {
    const n = list.querySelectorAll('.lp-item').length, move = (d, stop) => { e.preventDefault(); if (!n) return; st.active = stop ? Math.max(0, Math.min(n - 1, st.active + d)) : (st.active + d + n) % n; st.moved = true; mark(); };
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'PageDown') move(12, true);
    else if (e.key === 'PageUp') move(-12, true);
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); choose(e); }
  });
  return mark;
}

const ListPick = {
  /** buttons: [{ label, run }] 창 아래 버튼. 고르면 창을 닫고 run() */
  async open({ title, rows, active = 0, placeholder = '', note = '', width = 700, buttons = [] }) {
    const input = el('input.input.qo-input', { placeholder, spellcheck: false }), list = el('div.qo-list.lp-list');
    const st = { active };
    let shown = rows, closeFn = null;
    const go = (r) => { if (!r) return; closeFn(null); r.run(); };
    const draw = (first) => {
      const words = wordsOf(input.value);
      shown = words.length ? rows.map((r) => [rowScore(r, words), r]).filter((x) => x[0] >= 0).map((x) => x[1]) : rows;
      if (!first) st.active = 0;
      list.replaceChildren(...shown.slice(0, 1000).map((r, i) => pickRow(r, i === st.active, words, () => go(r))));
      if (!shown.length) list.append(el('div.muted.lp-none', rows.length ? '일치하는 것이 없습니다.' : note || '없습니다.'));
    };
    const mark = pickKeys(input, list, st, () => go(shown[st.active]));
    input.addEventListener('input', () => draw());
    draw(true);
    const v = await modal({
      title, width: Math.min(width, window.innerWidth - 60),
      body: el('div', input, note && rows.length ? el('div.hint', note) : null, list),
      buttons: [...buttons.map((b) => ({ label: b.label, value: b })), { label: '닫기', value: null }],
      onOpen: (_b, close) => { closeFn = close; setTimeout(mark, 0); },
    });
    if (v) v.run();
  },
};

const Everywhere = {
  TABS: [['all', '전체'], ['files', '파일'], ['acts', '기능'], ['servers', '서버'], ['here', '이 파일']],
  LIMIT: { all: { acts: 8, here: 6, tabs: 6, recent: 8, servers: 6, settings: 5, files: 12 } },
  NAMES: { acts: '기능', here: '이 파일의 함수', tabs: '열린 탭', recent: '최근 연 파일', servers: '서버', settings: '설정', files: '파일' },

  /** 켜고 끄는 설정: 목록에서 바로 바꾼다 */
  TOGGLES: [
    ['editorComplete', '편집기: 자동 완성', 'completion'], ['editorColor', '편집기: 문법 색 입히기', 'syntax highlight'], ['editorBrackets', '편집기: 괄호 짝 표시', 'bracket'],
    ['editorSame', '편집기: 같은 단어 표시', 'highlight usages'], ['editorFold', '편집기: 코드 접기 표시', 'folding'], ['editorAutoClose', '편집기: 괄호·따옴표 자동으로 닫기', 'auto close'],
    ['editorDraft', '편집기: 고치던 내용 임시 보관', 'draft 복구'], ['editorDiff', '편집기: 저장 전에 바뀐 줄 보기', 'diff'],
    ['autoLocal', '내 PC 폴더가 바뀌면 저절로 새로 고침', 'refresh 자동 갱신'], ['autoRemote', '터미널에서 명령을 실행하면 서버 파일 새로 고침', 'refresh 자동 갱신'],
    ['termLinks', '터미널의 파일:줄 을 Ctrl+클릭으로 열기', 'link stack trace 오류 줄'],
    ['termJson', '터미널·로그의 JSON 에 [{ } 보기 좋게] 보이기', 'json 정렬 포맷 pretty format'],
    ['autoPw', '비밀번호가 만료되면 목록의 다른 것으로 바꾸기', 'password 암호 자동 변경'],
    ['procCount', '서버에서 실행 중인 스크립트 개수 표시', 'process 상태 줄'], ['procMark', '실행 중인 스크립트 표시와 저장 전 알림', 'process 점'], ['procSudo', '실행 중인 스크립트: 다른 계정 것은 sudo 로', 'process root'],
  ],

  /** 사람마다 다르게 부르는 말 [메뉴 이름, 함께 찾는 말] */
  ALIAS: [
    [/실시간 보기/, '로그 log tail 꼬리 보기 알림'], [/이전 버전|삭제한 파일/, '백업 복원 복구 되돌리기 살리기 지운 파일 backup restore undo'], [/한글 인코딩/, '한글 깨짐 깨져 깨진 글자 euc-kr cp949 utf-8 encoding charset'],
    [/스크립트 실행/, '배치 sh script run'], [/실행 중인 스크립트/, '프로세스 ps kill 배치 sh process'], [/압축|풀기/, 'zip tar gz 7z unzip 압축 해제 archive'], [/비교/, 'diff compare 다른 점 차이'],
    [/권한/, 'chmod permission 실행 권한'], [/최근 바뀐/, 'recent 변경 수정된 파일'], [/동기화/, 'sync 맞추기'], [/동시 입력/, 'broadcast 여러 서버 함께'], [/숨김/, 'hidden 점 파일 안 보임'],
  ],
  alias(where, name) { const s = `${where.split('›').slice(1).join(' ')} ${name}`; return this.ALIAS.filter(([re]) => re.test(s)).map((x) => x[1]).join(' '); },

  /** 어느 서버의 비밀번호를 바꿀지: 보고 있는 서버, 없으면 고르게 */
  changePw(a) {
    if (a && a.kind === 'term') return PwChange.open(curTerm(a), { reason: 'manual' });
    const now = a && a.profile && Profiles.byId(a.profile.id);
    if (now && Profiles.isSSH(now)) return PwChange.forProfile(now);
    const list = State.profiles.filter((p) => Profiles.isSSH(p));
    return ListPick.open({ title: '🔑 어느 서버의 비밀번호를 바꿀까요?', placeholder: '서버 이름이나 주소', rows: list.map((p) => ({ icon: '🖥', name: p.name || p.host, sub: Profiles.who(p), run: () => PwChange.forProfile(p) })) });
  },
  /** 파일을 고르지 않고 "로그" 를 찾았을 때: 지금 폴더의 파일에서 고르게. 로그 같은 것과 최근에 바뀐 것부터 */
  pickLog(pane) {
    const log = (e) => /\.(log|out|err)(\.|$)|log/i.test(e.name), list = pane.entries.filter((e) => !e.isDir).sort((x, y) => log(y) - log(x) || (y.mtime || 0) - (x.mtime || 0));
    return ListPick.open({ title: '📺 어느 파일을 실시간으로 볼까요?', placeholder: '파일 이름', note: `${pane.cwd} 의 ${list.length ? '파일입니다. 다른 폴더의 로그는 그 폴더를 연 다음 파일을 우클릭 → 실시간 보기' : '폴더에는 파일이 없습니다. 로그가 있는 폴더를 먼저 여세요.'}`,
      rows: list.map((e) => ({ icon: '📄', name: e.name, sub: [fmtSize(e.size), e.mtime && fmtDate(e.mtime)].filter(Boolean).join(' · '), run: () => pane.tab.openTail(e) })) });
  },

  /** 지금 보고 있는 파일 화면의 패널 (없으면 null) */
  pane() {
    const a = App.active;
    if (!a) return null;
    if (a.kind === 'edit') { const f = Editors.filesOf(a.profile.id); return f && f.remote; }
    const f = a.dock && a.dock.files ? a.dock.files : a;
    return (f.activePane && f.activePane.cwd && f.activePane.cwd !== '::drives' && (!f.activePane.isRemote || f.fsId)) ? f.activePane : null;
  },
  base(pane) { const a = App.active; return a && a.kind === 'edit' ? Editors.rootOf(a) : pane.cwd; },

  acts() {
    const a = App.active, ed = a && a.kind === 'edit' ? a : null, pane = this.pane(), out = [];
    const app = (id, run, ok = true) => { const x = Keys.action(id); if (ok) out.push({ icon: '⚙', name: x.label.replace(/ \(.*\)$/, ''), key: Keys.label(id), find: x.alias, run }); };
    const more = (name, run, find, key, ok = true) => { if (ok) out.push({ icon: '⚙', name, find, key, run }); };
    if (ed) for (const id of Object.keys(EDIT_RUN)) { const x = Keys.action(id); out.push({ icon: '✎', name: x.label, key: Keys.label(id), find: x.alias, dim: !ed.can(id), run: () => { ed.cm.focus(); ed.act(id); } }); }
    more('⚙ 환경 설정', () => Settings.open(), 'settings preferences 옵션');
    more('🔔 지난 알림', () => Notices.open(), '오류 에러 실패 기록 로그 error log notification history');
    more('단축키 보기·바꾸기', () => Help.open('keys'), 'keymap shortcut 키 변경');
    more('🔑 서버 비밀번호 변경…', () => this.changePw(a), '비번 암호 바꾸기 password passwd change', '', State.profiles.some((p) => Profiles.isSSH(p)));
    app('app.help', () => Help.open());
    app('app.newServer', () => Profiles.edit(null));
    more('서버 추가·편집: 지금 서버', () => Profiles.edit(Profiles.byId(a.profile.id)), '서버 정보 수정', '', !!(a && a.profile && Profiles.byId(a.profile.id)));
    app('app.localFiles', () => App.openLocal());
    app('app.closeTab', () => App.closeTab(App.active), !!a);
    app('app.reopenTab', () => App.reopenClosed(), !!App.closedStack.length);
    app('app.split', () => (App.split ? App.unsplit() : App.splitNew(App.active)), !!a);
    app('app.togglePanel', () => a.dock.toggleKey(), !!(a && a.dock));
    app('app.newTerm', () => a.dock.newTerm(), !!(a && a.dock));
    app('app.reconnect', () => (a.dock ? a.dock.reconnect() : a.reconnect()), !!(a && a.reconnect));
    app('app.procs', () => Procs.open(a), Procs.can(a));
    more('⚡ 일괄 명령', () => App.openBatch(), '여러 서버 명령 batch');
    more('📜 스크립트', () => App.openScripts(), '예약 배포 자동 실행 cron crontab 크론 스케줄 schedule script');
    if (pane && !ed && pane.isRemote && pane.tab.isSSH && !pane.selected().some((e) => !e.isDir)) more('📺 로그 실시간 보기…', () => this.pickLog(pane), 'log tail 꼬리 보기');
    if (pane && !ed) {
      app('files.quickOpen', () => QuickOpen.open(pane));
      app('files.grep', () => ContentSearch.open(pane), !pane.isRemote || pane.tab.isSSH);
      app('files.newFile', () => pane.create('file')); app('files.newFolder', () => pane.create('dir')); app('files.refresh', () => pane.refresh());
    }
    // 화면 곳곳의 메뉴(⋯ 더보기, 우클릭)에 있는 것도 어디 있는지 몰라도 찾을 수 있게
    const seen = new Set(out.map((x) => x.name.replace(/[\s….]/g, '')));
    const here = [];
    for (const [where, items, last] of this.menus(a, pane, ed)) this.flat(items, where, seen, last ? out : here);
    out.unshift(...here); // 지금 화면에서 할 수 있는 일부터
    for (const r of out) { const m = /^([^\p{L}\p{N}("]+)(.+)$/u.exec(r.name); if (m) { r.icon = m[1].trim(); r.name = m[2]; } }
    for (const [k, name, find] of this.TOGGLES) out.push({ icon: '◐', name, find: find + ' 켜기 끄기 설정', state: Settings.get(k) ? '켜짐' : '꺼짐', stay: true, set: k, run: () => Settings.set(k, !Settings.get(k)) });
    return out;
  },

  /** 지금 화면에서 열 수 있는 메뉴들 [어디, 항목들]. 버튼 아래에 펼쳐지는 것도 있어 그 버튼을 넘긴다 */
  menus(a, pane, ed) {
    const list = [], add = (where, fn) => { try { list.push([where, fn().filter(Boolean)]); } catch (_) { /* 아직 연결 중인 화면 */ } };
    const btn = (t) => (t.el && t.el.querySelector('.more-btn')) || $('#btnFind');
    if (a && !ed) {
      const d = a.dock, sides = d ? [d.host, d.shown && d.panel] : [a];
      if (pane) { const s = pane.selected(); add(s.length ? `고른 것: ${s.length === 1 ? s[0].name : s.length + '개'}` : '지금 폴더', () => pane.menuItems()); }
      for (const t of sides) if (t && t.moreItems) add(`⋯ ${t === a && t.kind !== 'term' || t instanceof FilesTab ? '파일' : '터미널'} 더보기`, () => t.moreItems(btn(t)));
    }
    add('왼쪽 위 ⋯', () => App.menuItems());
    list[list.length - 1].push(true);
    return list;
  },
  flat(items, where, seen, out) {
    for (const it of items) {
      if (!it || it === '-' || it.header || it.disabled) continue;
      if (it.sub) { this.flat(it.sub, it.label === '더보기' ? where : `${where} › ${it.label.replace(/ ▸$/, '')}`, seen, out); continue; }
      const m = /^([^\p{L}\p{N}("]*)(.*)$/u.exec(it.label), name = m[2].trim(), id = name.replace(/[\s….]/g, '') + (/›/.test(where) ? where : '');
      if (!name || seen.has(id)) continue;
      seen.add(id);
      out.push({ icon: m[1].trim() || '⚙', name, sub: where, key: it.key, find: this.alias(where, name), run: it.action });
    }
  },

  /** 친 말에 맞는 기능이 있는지 (서버 찾기 칸에서) */
  has(text) { const w = wordsOf(text); return w.length > 0 && text.trim().length > 1 && this.acts().some((r) => rowScore(r, w) >= 40); },

  sources() {
    const ed = App.active && App.active.kind === 'edit' ? App.active : null;
    return {
      acts: this.acts(),
      here: ed ? ed.outline().map((x) => ({ icon: 'ƒ', name: x.name, sub: `${x.kind} · ${x.line + 1}줄`, run: () => ed.goTo({ line: x.line, ch: Math.max(0, ed.cm.getLine(x.line).indexOf(x.name)) }) })) : [],
      tabs: App.tabs.filter((t) => t !== App.active).map((t) => ({ icon: '▣', name: t.title, sub: t.path || (t.profile && t.profile.host) || '', run: () => App.activate(t) })),
      recent: Editors.recentRows().filter((r) => !ed || r.sub !== `${ed.profile.name || ed.profile.host}: ${ed.path}`),
      servers: State.profiles.map((p) => ({ icon: '🖥', name: p.name || p.host, sub: `${p.username ? p.username + '@' : ''}${p.host}${p.group ? ' · ' + p.group : ''}`, run: () => App.goServer(p) })),
    };
  },

  async openFile(pane, e, there) {
    const name = e.p.split(/[\\/]/).pop(), parent = e.p.slice(0, -name.length).replace(/(?!^)[\\/]$/, '');
    if (pane.isRemote && !e.d && !there) {
      const st = await api.call('editor:stat', pane.tab.fsId, e.p).catch(() => undefined);
      if (st === null) return toast('서버에 이 파일이 없습니다. 지워졌거나 이름이 바뀌었습니다.', 'error', 4000);
      return pane.tab.editRemote({ name, path: e.p, isDir: false, mtime: st && st.mtime, size: st && st.size });
    }
    const host = App.tabs.find((t) => t === pane.tab || (t.dock && t.dock.files === pane.tab));
    if (host) App.activate(host);
    if (e.d) return pane.go(e.p);
    await pane.go(/^[A-Za-z]:$/.test(parent) ? parent + '\\' : parent);
    pane.selectByPath(e.p);
    pane.listEl.focus();
  },

  /** tab: 처음 범위, text: 미리 쳐 둘 말 */
  async open(tab = 'all', text = '') {
    if ($('#modalRoot').children.length) return;
    const src = this.sources(), pane = this.pane(), base = pane && this.base(pane);
    const input = el('input.input.qo-input', { value: text, placeholder: tab === 'acts' ? '하고 싶은 일을 치세요 — 예) 비교, 인코딩, 비밀번호, 숨김 파일' : '기능, 파일, 서버, 설정 — 예) 이름 바꾸기, main.c, 주석', spellcheck: false });
    const tabs = el('div.seg.ew-tabs'), list = el('div.qo-list.lp-list'), foot = el('div.hint.ew-foot');
    const st = { active: 0 };
    let shown = [], index = null, asked = false, pages = null, closeFn = null, timer = null;

    const kinds = { all: ['acts', 'here', 'tabs', 'recent', 'servers', 'settings', 'files'], files: ['tabs', 'recent', 'files'], acts: ['acts', 'settings'], servers: ['servers'], here: ['here'] };
    const loadFiles = async () => {
      if (asked || !pane) return;
      asked = true;
      draw(true);
      try { index = (await QuickOpen.entriesOf(pane, base)).entries; } catch (_) { index = []; }
      if (list.isConnected) draw(true);
    };
    const rowsOf = (kind, words) => {
      if (kind === 'settings') {
        if (!words.length || input.value.trim().length < 2) return [];
        return Settings.search(input.value, pages = pages || Settings.form().pages).map((h) => ({ icon: '🛠', name: h.label, sub: `설정 › ${h.tabLabel}`, run: () => Settings.open(h) }));
      }
      if (kind === 'files') {
        if (!index || !words.length) return [];
        const toks = words.map((w) => w.replace(/\\/g, '/')), hit = [];
        for (const e of index) { let n = 0; for (const t of toks) { const s = scoreOf(e, t); if (s < 0) { n = -1; break; } n += s; } if (n >= 0) hit.push([n - e.lrel.length * 0.3 - (e.d ? 5 : 0), e]); }
        return hit.sort((a, b) => b[0] - a[0]).slice(0, 200).map(([, e]) => ({ icon: e.d ? '📁' : '📄', name: e.rel.split(/[\\/]/).pop(), sub: e.rel, file: e, run: () => this.openFile(pane, e) }));
      }
      // 켜고 끄는 설정은 하는 일보다 아래에: "비밀번호" 를 치고 Enter 했는데 설정이 꺼지지 않게
      return src[kind].map((r) => [rowScore(r, words), r]).filter((x) => x[0] >= 0).map(([n, r]) => [r.stay ? n - 100 * Math.max(1, words.length) : n, r]).sort((a, b) => b[0] - a[0] || !!a[1].dim - !!b[1].dim).map((x) => x[1]);
    };
    const draw = (keep) => {
      const words = wordsOf(input.value), was = shown[st.active];
      const groups = kinds[tab].map((k) => [k, rowsOf(k, words)]);
      if (tab === 'all' && !words.length) for (const g of groups) if (!['tabs', 'recent'].includes(g[0])) g[1] = [];
      // 잘 맞는 묶음을 위로. 파일은 늦게 오므로 늘 아래에 (고르던 줄이 밀리지 않게)
      if (tab === 'all' && words.length) groups.sort((a, b) => (a[0] === 'files') - (b[0] === 'files') || (b[1].length ? rowScore(b[1][0], words) : -1) - (a[1].length ? rowScore(a[1][0], words) : -1));
      shown = [];
      const kids = [];
      for (const [k, rows] of groups) {
        const cut = rows.slice(0, tab === 'all' ? this.LIMIT.all[k] : 300);
        if (!cut.length) continue;
        kids.push(el('div.ew-group', this.NAMES[k], rows.length > cut.length ? el('span.muted', ` ${rows.length.toLocaleString()}개 가운데 ${cut.length}개`) : null));
        for (const r of cut) { const i = shown.length; shown.push(r); kids.push(pickRow(r, false, words, (e) => { st.active = i; choose(e); })); }
      }
      const text = input.value.trim();
      if (text && pane && (tab === 'all' || tab === 'files') && (!pane.isRemote || pane.tab.isSSH)) {
        const i = shown.length, r = { icon: '🔎', name: `"${text}" 이(가) 들어 있는 파일 찾기`, sub: base, run: () => ContentSearch.open(pane, base, text) };
        shown.push(r);
        kids.push(el('div.ew-group', '파일 내용'), pickRow(r, false, [], (e) => { st.active = i; choose(e); }));
      }
      if (!shown.length) kids.push(el('div.muted.lp-none', words.length ? '찾는 것이 없습니다.' : { here: '편집기에서 파일을 열어 두었을 때 함수 목록이 나옵니다.', files: '찾을 파일 이름을 치세요.' }[tab] || '찾을 말을 치세요. Tab 으로 범위를 바꿉니다.'));
      const at = keep && st.moved && was ? shown.findIndex((r) => r.name === was.name && r.sub === was.sub) : 0;
      st.active = Math.max(0, at);
      list.replaceChildren(...kids);
      foot.textContent = (tab === 'servers' || tab === 'here' || tab === 'acts' ? '' : !pane ? '파일 이름은 서버나 내 PC 파일 화면을 열어 두면 함께 찾습니다. ' : asked && !index ? `⏳ ${base} 의 파일 목록을 읽는 중… ` : index ? `파일: ${base} 아래 ${index.length.toLocaleString()}개 ` : '') + 'Tab: 범위 · Enter: 실행·열기 · Ctrl+Enter: 파일이 있는 폴더로';
      mark();
    };
    const choose = async (e) => {
      const r = shown[st.active];
      if (!r) return;
      if (r.stay) { // 켜고 끄기: 창을 닫지 않고, 무엇이 바뀌었는지 알린다
        const again = () => { src.acts = this.acts(); if (!list.isConnected) return; const i = st.active; draw(); st.active = i; mark(); };
        const on = r.state !== '켜짐';
        r.run(); again();
        toastActs(`설정을 ${on ? '켰습니다' : '껐습니다'}: ${r.name}`, [['되돌리기', () => { Settings.set(r.set, !on); again(); }]], 'info', 7000);
        return;
      }
      closeFn(null);
      if (r.file && e && e.ctrlKey) return this.openFile(pane, r.file, true);
      return r.run();
    };
    const show = (k) => { tab = k; st.moved = false; [...tabs.children].forEach((b) => b.classList.toggle('on', b.dataset.k === k)); draw(); };
    const usable = this.TABS.filter(([k]) => k !== 'here' || src.here.length);
    for (const [k, label] of usable) tabs.append(el('button', { type: 'button', tabindex: -1, dataset: { k }, onclick: () => { show(k); input.focus(); } }, label));
    const mark = pickKeys(input, list, st, choose);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.altKey) return;
      e.preventDefault(); e.stopPropagation();
      const i = usable.findIndex(([k]) => k === tab), n = usable.length;
      show(usable[(i + (e.shiftKey ? n - 1 : 1)) % n][0]);
      if (input.value.trim().length > 1) loadFiles();
    });
    input.addEventListener('input', () => {
      st.moved = false;
      draw();
      // 서버의 파일 목록은 두 글자를 치고 잠깐 멈췄을 때 한 번만 읽는다
      clearTimeout(timer);
      if (input.value.trim().length > 1 && tab !== 'acts' && tab !== 'servers' && tab !== 'here') timer = setTimeout(loadFiles, 250);
    });
    show(tab);
    await modal({
      title: tab === 'acts' ? '기능 찾기' : '통합 검색', width: Math.min(820, window.innerWidth - 60), body: el('div.ew', tabs, input, list, foot),
      buttons: [{ label: '닫기', value: null }], onOpen: (_b, close) => { closeFn = close; },
    });
    clearTimeout(timer);
  },

  /** Shift 만 짧게 두 번. 그사이 다른 키나 마우스를 쓰면 처음부터 다시 센다 */
  watch() {
    let down = 0, last = 0;
    const reset = () => { down = 0; last = 0; };
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Shift' || e.ctrlKey || e.altKey || e.metaKey) return reset();
      if (!e.repeat) down = e.timeStamp;
    }, true);
    window.addEventListener('keyup', (e) => {
      if (e.key !== 'Shift' || !down) return;
      const quick = e.timeStamp - down < 300, twice = last && down - last < 400;
      down = 0;
      last = quick ? e.timeStamp : 0;
      if (!quick || !twice) return;
      reset();
      if (Settings.get('shiftShift') !== false && !$('#modalRoot').children.length) this.open();
    }, true);
    window.addEventListener('mousedown', reset, true);
    window.addEventListener('blur', reset);
  },
};
