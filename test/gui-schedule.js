'use strict';
/** GUI 점검: 스크립트 예약 — 저장한 뒤의 다음 실행, 끝난 "한 번만" 예약이 다시 켜지지 않음, 백그라운드 실행 전 확인, 명령이 실패하면 멈추기. 시험 서버(2480~2481)를 스스로 띄운다 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('schedule');
const cmds = [[], []];
for (const i of [0, 1]) startServer(2480 + i, 'utf8', T.mk('root'), { onCmd: (c) => cmds[i].push(c) });
const pw = 'plain:' + Buffer.from('테스트pw').toString('base64'), pad = (n) => String(n).padStart(2, '0');
const local = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
fs.writeFileSync(path.join(T.ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [0, 1].map((i) => ({ id: 'w' + i, name: '운영 WAS ' + (i + 1), group: '운영', protocol: 'ssh', host: '127.0.0.1', port: 2480 + i, username: 'test', encoding: 'utf8', passwordEnc: pw, bookmarks: [] })) }));
const sc = (id, name, o) => ({ id, name, kind: 'remote', content: 'echo ' + id, useDefault: true, responders: [], targets: ['w0'], ...o });
fs.writeFileSync(path.join(T.ud, 'scripts.json'), JSON.stringify([
  sc('once', '한 번 예약', { schedule: { enabled: true, type: 'once', at: local(Date.now() - 120000), notify: 'never' } }),
  sc('two', 'WAS 재시작', { content: 'fail 5\nafter', targets: ['w0', 'w1'], oneByOne: true }),
]));
require('electron').dialog.showMessageBox = async () => ({ response: 0 }); // 처음 보는 호스트 키

T.run(async ({ win, js, until, quiet, btn, title, body, toasts, clear, shot, check }) => {
  win.setSize(1200, 860); await quiet();
  const V = `App.tabs.find((t) => t.kind === 'scripts')`, E = `${V}.editor`, stored = (id) => JSON.parse(fs.readFileSync(path.join(T.ud, 'scripts.json'), 'utf8')).find((x) => x.id === id).schedule;
  const pick = async (id) => { await js(`document.querySelector('.sc-item[data-id="${id}"]').click(); true`); await until(`${V}.cur && ${V}.cur.id === '${id}'`); await js(`document.querySelectorAll('.sc-editor details.adv').forEach((d) => { d.open = true; }); true`); };
  const set = (sel, v) => js(`(() => { const i = ${E}.querySelector(${JSON.stringify(sel)}); if (i.type === 'checkbox') { if (i.checked !== ${JSON.stringify(v)}) i.click(); } else { i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
  const state = () => js(`[${E}.querySelector('.sch .muted.small').textContent, [...${E}.querySelectorAll('details.adv summary span')].map((x) => x.textContent.trim())[1], ${E}.querySelector('.sch input[type=checkbox]').checked]`);
  const save = async () => { await clear(); await js(`${V}.save(); true`); await until(`document.querySelector('.toast')`); await quiet(); return String(await toasts()); };

  // 1. 끝난 한 번짜리 예약
  await js(`App.openScripts(); true`); await until(`${V}?.items?.length`); await pick('once');
  check('예약되어 있던 것이 실행되고 저절로 꺼짐', await until(`!${E}.querySelector('.sch input[type=checkbox]').checked`, 30000) && cmds[0].filter((c) => c === 'echo once').length === 1 && !stored('once').enabled, [cmds[0], stored('once')]);
  check('저장할 것이 생기지 않음', !(await js(`${V}.dirty`)));
  await set('textarea.sc-content', 'echo once # 고침'); await save(); check('명령만 고쳐 저장해도 예약은 꺼진 채로', !stored('once').enabled && !!stored('once').lastRun, stored('once'));
  await set('.sch input[type=checkbox]', true); let s = await save(); check('같은 시각으로 다시 켜면 켜지지 않고 까닭을 알림', !stored('once').enabled && /이미 실행했습니다/.test(s) && !(await state())[2] && !(await js(`${V}.dirty`)), [s, await state()]);

  // 2. 저장한 뒤의 화면
  await set('.sch input[type=datetime-local]', local(Date.now() + 864e5)); await set('.sch input[type=checkbox]', true); check('저장하기 전', (await state())[0] === '저장하면 예약됩니다.', await state());
  s = await save(); let v = await state(); check('저장하면 다음 실행 시각', /저장했습니다\. 다음 실행: /.test(s) && /^다음 실행: /.test(v[0]) && /^한 번: 20/.test(v[1]) && stored('once').enabled, [s, v]); await shot('01-saved');
  await set('.sch input[type=datetime-local]', ''); s = await save(); v = await state(); check('날짜를 비우면 실행되지 않는다고 알림', /예약은 실행되지 않습니다\. 날짜와 시각을 고르세요/.test(s) && /실행되지 않습니다/.test(v[0]) && await js(`document.querySelector('.sc-item[data-id=once] .sc-sched').textContent`) === '⚠', [s, v]);
  await set('.sch input[type=datetime-local]', local(Date.now() - 600000)); s = await save(); check('지난 시각도', /이미 지난 시각/.test(s), s);
  await set('.sch select', 'weekly'); await js(`${E}.querySelectorAll('.sch-days input').forEach((i) => { if (i.checked) i.click(); }); true`); s = await save(); check('요일을 고르지 않아도', /요일을 고르세요/.test(s), s);
  await set('.sch input[type=checkbox]', false); await save();

  // 3. 백그라운드 실행 전 확인
  await pick('two'); cmds[0].length = cmds[1].length = 0;
  check('실패를 보지 않는다고 알림', await js(`[...${E}.querySelectorAll('.warn-text')].some((x) => x.offsetParent && /명령이 실패해도 다음 서버로/.test(x.textContent))`)); await shot('02-two');
  const run = async () => { await clear(); await js(`[...${E}.querySelectorAll('.sch button')].find((b) => /백그라운드로/.test(b.textContent)).click(); true`); await until(`document.querySelector('.modal-back')`); };
  await run(); check('여러 서버면 어디서 하는지 보이고 묻는다', await title() === '백그라운드로 실행' && /운영 WAS 1.*운영 WAS 2/s.test(await body()) && /명령이 실패해도/.test(await body()), await body()); await shot('03-ask');
  await btn('취소'); await quiet(); check('취소하면 실행하지 않음', !cmds[0].length && !cmds[1].length, cmds);
  await set('.sc-fail input', true); check('명령이 실패하면 멈춤을 켜면 그 안내는 없음', !(await js(`[...${E}.querySelectorAll('.warn-text')].some((x) => x.offsetParent && /다음 서버로/.test(x.textContent))`)));
  await run(); await btn('2개 서버에서 실행'); await until(`/실패/.test(document.querySelector('.sch-hist').textContent) || document.querySelector('.toast.error')`, 30000); await quiet();
  check('첫 서버에서 실패하면 다음 명령도 다음 서버도 하지 않음', cmds[0].join() === 'fail 5' && !cmds[1].length, cmds); check('기록에 종료 코드', /종료 코드 5/.test(await js(`document.querySelector('.sch-hist').textContent`)), await js(`document.querySelector('.sch-hist').textContent`));
});
