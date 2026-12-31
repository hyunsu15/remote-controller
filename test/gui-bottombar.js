'use strict';
/** GUI 점검: 맨 아래 줄의 [🗂 파일][⌨ 터미널]. 닫은 자리에서 마우스를 옮기지 않고 다시 켠다 (진짜 마우스) */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('bottombar');
const root = T.mk('root'); fs.writeFileSync(path.join(root, 'a.txt'), 'a');
startServer(2615, 'utf8', root, {});
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [{ id: 'a', name: '운영', group: '', protocol: 'ssh', host: '127.0.0.1', port: 2615, username: 'test', encoding: 'utf8', passwordEnc: 'plain:' + Buffer.from('테스트pw').toString('base64'), bookmarks: [] }] }));

T.run(async ({ win, js, until, quiet, clickXY, toasts, clear, shot, check }) => {
  win.setSize(1200, 800); await until(`document.querySelectorAll('.profile').length === 1`);
  const at = (k) => js(`(() => { const r = document.querySelector('#barView [data-view=${k}]').getBoundingClientRect(); return r.width ? [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)] : null; })()`);
  const see = () => js(`(() => { const d = App.active.dock, on = (s) => ['files', 'term'].filter((k) => document.querySelector(s + '[data-view=' + k + ']').classList.contains('on')).join('+');
    return [['files', 'term'].filter((k) => d.visible(k)).join('+'), on('#barView '), on('.tabview.active .view-toggles ')].join(' '); })()`);
  const all = (v) => `${v} ${v} ${v}`; // 실제로 보이는 것, 아래 버튼, 위 버튼이 늘 같다
  const state = async (label, v) => check(label, await until(`(() => { const d = App.active.dock; return ['files', 'term'].filter((k) => d.visible(k)).join('+') === '${v}'; })()`, 4000) && await see() === all(v), await see());
  const same = async (label, k, first, then) => { // 같은 점을 두 번 누른다
    const p = await at(k); await clickXY(...p); await quiet(); await state(label + ': 닫힘', first);
    check(label + ': 버튼은 그 자리', String(await at(k)) === String(p), [p, await at(k)]);
    await clickXY(...p); await quiet(); await state(label + ': 같은 자리에서 다시 켜짐', then);
  };

  check('탭이 없으면 버튼도 없음', await js(`document.querySelector('#barView').offsetParent === null`));
  await js(`App.goServer(Profiles.byId('a')); true`); await until(`App.active?.dock?.term?.state === 'open' && App.active.dock.files?.fsId && App.active.dock.files.remote.view.length`);
  await quiet(); await js(`document.querySelector('.srv-tip button')?.click(); true`); await quiet(); await clear();
  await state('서버 탭: 둘 다 켜짐', 'files+term');
  await same('서버 터미널', 'term', 'files', 'files+term');
  await same('서버 파일', 'files', 'term', 'files+term');
  check('숨겨도 연결은 그대로', await js(`App.active.dock.term.state === 'open' && !!App.active.dock.files.fsId`));
  await clickXY(...await at('term')); await quiet(); check('숨긴 터미널의 안내도 남지 않음', await js(`(() => { const t = document.querySelector('.term-tip'); return !!t && !t.classList.contains('hidden') && t.offsetParent === null; })()`), await js(`document.querySelector('.term-tip')?.className`)); await shot('01-server-noterm'); await clickXY(...await at('files')); await quiet();
  await state('하나 남은 것은 끄지 않음', 'files'); check('까닭을 알림', /하나는 켜져/.test(await toasts()), await toasts()); await clear();
  check('아래 버튼은 목록을 여닫지 않음', await js(`Transfers.collapsed`));

  await js(`App.openLocal(); true`); await until(`App.active?.kind === 'local' && App.active.activePane?.cwd`); await quiet();
  await state('내 PC: 처음에는 파일만', 'files');
  await clickXY(...await at('term')); await until(`App.active.dock.panel?.active?.state === 'open'`, 20000); await quiet(); await state('내 PC: 아래에서 터미널 켜기', 'files+term');
  await same('내 PC 터미널', 'term', 'files', 'files+term'); await same('내 PC 파일', 'files', 'term', 'files+term');
  { const p = await js(`(() => { const r = App.active.dock.panel.active.tabEl.querySelector('.lt-x').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`); await clickXY(...p); }
  await until(`!App.active.dock.panel`, 8000); await quiet(); await state('✕ 로 끝내도 버튼이 맞음', 'files');
  await clickXY(...await at('term')); await until(`App.active.dock.panel?.active?.state === 'open'`, 20000); await state('✕ 로 끝낸 뒤 아래에서 다시 켜기', 'files+term'); await shot('02-pc', { mask: ['.xterm', '.pc-side', '.panes'] });

  await js(`App.activate(App.tabs.find((t) => t.profile?.id === 'a')); true`); await quiet(); await state('탭을 옮기면 그 탭 것', 'files');
  win.setSize(900, 600); await quiet(); check('좁은 창에서도 다 보임', await js(`(() => { const w = innerWidth; return [...document.querySelectorAll('#barView button, #btnXferToggle')].every((b) => { const r = b.getBoundingClientRect(); return r.width > 10 && r.right <= w; }); })()`)); await shot('03-small');
  await js(`App.openBatch(); true`); await quiet();
  check('파일·터미널이 없는 탭에서는 숨김', await js(`document.querySelector('#barView').offsetParent === null`));
});
