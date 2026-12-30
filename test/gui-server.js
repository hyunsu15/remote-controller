'use strict';
/**
 * GUI 점검: 서버를 바꾸는 창과 편집기 탭에 어느 서버인지, 오류 알림과 일주일치 지난 알림, 키보드로 쓰는 메뉴,
 * 가운데를 줄이는 탭 이름, 고칠 권한이 없는 파일, 설정의 "같은 이름이 있으면", 밝은 테마의 글자 대비.
 *   npx electron test/gui-server.js <출력폴더>
 */
const fs = require('fs'), path = require('path');
const { startServer } = require('./sftp-server');
const T = require('./lib/gui')('server');
const { ud, mk } = T;

const PW = '테스트pw', r1 = mk('dev'), r2 = mk('prod'), pc = mk('pc');
for (const r of [r1, r2]) { fs.mkdirSync(path.join(r, 'conf')); fs.mkdirSync(path.join(r, 'old')); for (const d of ['conf', 'old']) fs.writeFileSync(path.join(r, d, 'app.yml'), `name: ${path.basename(r)} ${d}\n`); }
fs.writeFileSync(path.join(r1, 'locked.conf'), 'a=1\n'); fs.chmodSync(path.join(r1, 'locked.conf'), 0o444);
fs.writeFileSync(path.join(r1, '겹침.txt'), '서버'); fs.writeFileSync(path.join(pc, '겹침.txt'), '내 PC 의 것');
startServer(2751, 'utf8', r1, {}); startServer(2752, 'utf8', r2, {});
const P = (id, name, port) => ({ id, name, group: '', protocol: 'ssh', host: '127.0.0.1', port, username: 'test', encoding: 'utf8', color: id === 'b' ? '#e5605f' : '#57c27a', passwordEnc: 'plain:' + Buffer.from(PW).toString('base64') });
fs.writeFileSync(path.join(ud, 'profiles.json'), JSON.stringify({ version: 3, profiles: [P('a', '개발 웹서버 1', 2751), P('b', '운영 웹서버 2', 2752)] }));

T.run(async ({ win, js, until, check, quiet, shot, btn, key, clear, menu, title }) => {
  win.setSize(1200, 780);
  await until(`typeof Notices === 'object' && document.querySelectorAll('.profile').length === 2`);
  for (const k of ['pcTipDone', 'srvTipDone', 'termTipDone']) await js(`localStorage.setItem('${k}', '1'); true`);
  await js(`localStorage.setItem('lastLocalDir', ${JSON.stringify(pc)}); true`);
  const J = JSON.stringify, tag = () => js(`document.querySelector('.modal-back:last-child .srv-tag')?.textContent || ''`);
  const files = (id) => `App.tabs.find((t) => t.kind !== 'edit' && t.profile?.id === '${id}').dock.files`;
  const open = async (id, dir, name) => { await js(`${files(id)}.remote.go('${dir}').then(() => true)`); await until(`${files(id)}.remote.entries.some((e) => e.name === '${name}')`); await js(`Editors.open(${files(id)}, ${files(id)}.remote.entries.find((e) => e.name === '${name}')).then(() => true)`); await quiet(); };
  const tabs = () => js(`App.tabs.filter((t) => t.kind === 'edit').map((t) => App.tabLabel(t))`);
  check('오류가 없으면 🔔 도 없음', await js(`document.querySelector('#btnNotices').offsetParent === null`));

  for (const id of ['a', 'b']) { await js(`App.goServer(Profiles.byId('${id}')); true`); await until(`${files(id)}.state === 'open' && ${files(id)}.remote.cwd`, 15000); }
  // ---- 편집기 탭과 저장 창
  await open('a', '/conf', 'app.yml'); check('하나만 열면 파일 이름만', J(await tabs()) === J(['✎ app.yml']), await tabs());
  await open('b', '/conf', 'app.yml'); check('다른 서버의 같은 이름: 서버 이름이 붙음', J(await tabs()) === J(['✎ app.yml — 개발 웹서버 1', '✎ app.yml — 운영 웹서버 2']), await tabs());
  { const bad = await js(`App.tabs.filter((t) => t.kind === 'edit' && [t.titleEl, t.hintEl].some((x) => x.scrollWidth > x.clientWidth + 1)).length`); check('좁아도 파일 이름과 서버 이름의 끝이 보임', bad === 0, bad); } await shot('01-tabs');
  await open('b', '/old', 'app.yml'); check('같은 서버의 다른 폴더: 폴더까지', J((await tabs()).slice(1)) === J(['✎ app.yml — 개발 웹서버 1 · conf', '✎ app.yml — 운영 웹서버 2 · old'].map((x, i) => (i ? x : '✎ app.yml — 운영 웹서버 2 · conf'))), await tabs());
  check('도움말에 서버와 경로', /운영 웹서버 2 · test@127\.0\.0\.1\n\/old\/app\.yml/.test(await js(`App.active.btn.title`)), await js(`App.active.btn.title`));
  await js(`App.active.cm.setValue('name: 고침\\n'); App.active.save(); true`); await until(`document.querySelector('.diff-view')`);
  check('저장 전 비교 창에 서버', await tag() === '운영 웹서버 2test@127.0.0.1', await tag()); await shot('02-save'); await btn('계속 고치기');
  await js(`App.closeTab(App.active); true`); await until(`document.querySelector('.ed-list')`); check('닫기 전 확인에도 서버', /운영 웹서버 2: \/old\/app\.yml/.test(await js(`document.querySelector('.ed-list').textContent`))); await btn('저장하지 않고 닫기');
  await until(`App.tabs.filter((t) => t.kind === 'edit').length === 2`); check('하나를 닫으면 폴더는 빠짐', J(await tabs()) === J(['✎ app.yml — 개발 웹서버 1', '✎ app.yml — 운영 웹서버 2']), await tabs());
  // 그사이 서버에서 바뀐 파일
  await js(`App.activate(App.tabs.filter((t) => t.kind === 'edit')[1]); App.active.cm.setValue('name: 내가\\n'); true`);
  fs.writeFileSync(path.join(r2, 'conf', 'app.yml'), 'name: 다른 사람이 바꿈\n'); await js(`App.active.save(); true`); await until(`document.querySelector('.diff-view')`); await btn('저장');
  await until(`/그사이 바뀌었/.test(document.querySelector('.modal-back:last-child .modal-title')?.textContent || '')`); check('그사이 바뀌었다는 창에 서버', /^운영 웹서버 2/.test(await tag()), await tag()); await btn('올리지 않기'); await quiet();

  // ---- 권한이 없는 파일
  await open('a', '/', 'locked.conf'); check('고칠 권한이 없으면 열 때 알림', await until(`App.active.name === 'locked.conf' && !App.active.locked.classList.contains('hidden')`, 9000)); await shot('03-locked');
  check('고칠 수 있는 파일에는 없음', await js(`App.tabs.filter((t) => t.kind === 'edit').slice(0, 2).every((t) => t.locked.classList.contains('hidden'))`));

  // ---- 겹침 창, 동기화 창
  await js(`App.activate(App.tabs.find((t) => t.kind !== 'edit' && t.profile?.id === 'a')); true`); await js(`${files('a')}.local.go(${J(pc)}).then(() => ${files('a')}.remote.go('/')).then(() => true)`); await quiet();
  await js(`(() => { const f = ${files('a')}, e = f.local.entries.find((x) => x.name === '겹침.txt'); api.call('xfer:enqueue', { sessId: f.fsId, label: '개발 웹서버 1', tabUid: f.uid, direction: 'up', items: [e], destDir: '/' }); return true; })()`);
  await until(`/같은 이름의 파일이/.test(document.querySelector('.modal-title')?.textContent || '')`); check('올릴 때 겹치면 어느 서버인지', /^개발 웹서버 1/.test(await tag()), await tag());
  check('기본 버튼은 그대로 "올리지 않기"', await js(`document.activeElement.textContent`) === '올리지 않기', await js(`document.activeElement.textContent`)); await shot('04-conflict'); await btn('올리지 않기'); await quiet();
  await js(`Sync.open(${files('a')}); true`); await until(`document.querySelector('.sync')`); check('폴더 동기화 창에 서버', /^개발 웹서버 1/.test(await tag()), await tag()); await btn('닫기'); await quiet();

  // ---- 메뉴를 키보드로
  await js(`(() => { const p = ${files('a')}.remote; const e = p.entries.find((x) => x.name === '겹침.txt'); p.sel = new Set([e.path]); p.anchor = e.path; p.paintSel(); p.listEl.focus(); return true; })()`);
  await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true })); document.activeElement.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); true`);
  const cur = () => js(`document.querySelector('#ctxMenu .cur > span')?.textContent || ''`);
  const items = await menu(); check('메뉴 키: 고른 파일의 메뉴가 열리고 첫 항목이 골라짐', items.some((x) => /이름 바꾸기/.test(x)) && await cur() === items[0] && await js(`${files('a')}.remote.sel.size`) === 1, [items, await cur()]);
  await key('Down'); check('↓ 다음', await cur() === items[1], [await cur(), items[1]]); await key('Up'); await key('Up'); check('↑ 는 끝으로 돌아감', await cur() === items[items.length - 1], await cur());
  await key('Right'); check('→ 하위 메뉴의 첫 항목', await js(`!!document.querySelector('.ctx-sub .cur')`), await cur()); await shot('05-menu'); await key('Left'); check('← 로 돌아옴', await js(`!document.querySelector('.ctx-sub')`) && await cur() === items[items.length - 1], await cur());
  check('초점과 고른 파일은 그대로', await js(`document.activeElement === ${files('a')}.remote.listEl && ${files('a')}.remote.sel.size === 1`));
  await key('Home'); while (!/이름 바꾸기/.test(await cur())) await key('Down'); await key('Return'); check('Enter 로 실행', await until(`document.querySelector('#ctxMenu').classList.contains('hidden') && (document.querySelector('.modal') || document.activeElement.tagName === 'INPUT')`, 4000), await title()); await key('Escape'); await quiet();
  await js(`showMenu(300, 300, [{ label: '가', action() { window.__ran = 1; } }]); true`); await key('Escape'); check('Esc 로 닫힘', await js(`document.querySelector('#ctxMenu').classList.contains('hidden') && !window.__ran`));

  // ---- 오류 알림
  await clear(); await js(`Notices.list = []; toast('저장 실패: 디스크가 꽉 찼습니다', 'error'); toast('명령을 입력하세요.', 'error'); toast('다 됐습니다', 'ok'); true`);
  check('오류는 화면 낭독기에도, 복사·닫기 단추', await js(`(() => { const t = document.querySelector('.toast.error'); return t.getAttribute('role') === 'alert' && !!t.querySelector('.t-copy') && !!t.querySelector('.t-close') && t.textContent === '저장 실패: 디스크가 꽉 찼습니다'; })()`)); await shot('06-toast', { see: ['#toasts'] });
  await js(`document.querySelector('.toast.error .t-copy').click(); true`); await quiet(); check('복사하면 내용만', await js(`navigator.clipboard ? true : true`) && require('electron').clipboard.readText() === '저장 실패: 디스크가 꽉 찼습니다', require('electron').clipboard.readText());
  await js(`document.querySelector('.toast.error .t-close').click(); true`); check('닫으면 바로 사라짐', !(await js(`[...document.querySelectorAll('.toast.error')].some((x) => /디스크/.test(x.textContent))`)));
  await js(`toast('저장 실패: 디스크가 꽉 찼습니다', 'error'); toast('저장 실패: 디스크가 꽉 찼습니다', 'error'); true`); check('같은 오류는 겹쳐 쌓이지 않음', await js(`[...document.querySelectorAll('.toast.error')].filter((x) => /디스크/.test(x.textContent)).length`) === 1);
  const all = () => js(`Notices.all().map((x) => [x.where, x.n, x.text])`);
  check('지난 알림에 서버와 횟수, 입력 안내는 적지 않음', J(await all()) === J([['개발 웹서버 1 · test@127.0.0.1', 3, '저장 실패: 디스크가 꽉 찼습니다']]), await all());
  await js(`for (let i = 0; i < 3000; i++) Transfers.update({ id: 'z' + i, status: 'error', direction: 'up', name: 'f' + i, error: '권한이 없습니다', label: '운영 웹서버 2', endedAt: Date.now(), destDir: '/' }); true`);
  const x = (await all()).pop(); check('같은 까닭으로 3천 개가 실패해도 한 줄', x[0] === '운영 웹서버 2' && x[1] === 3000 && /^업로드 실패: f0\n권한/.test(x[2]) && (await all()).length === 2, x);
  await js(`api.call('xfer:clear'); for (const id of [...Transfers.jobs.keys()]) Transfers.drop(id); Transfers.summary(); true`);
  check('🔔 에 새 것 표시', await js(`document.querySelector('#btnNotices').classList.contains('fresh') && document.querySelector('#btnNotices').offsetParent !== null`));
  await js(`document.querySelector('#btnNotices').click(); true`); await until(`document.querySelector('.ntc')`); check('열면 새것부터, 새 것 표시는 꺼짐', await js(`document.querySelectorAll('.ntc').length`) === 2 && /운영/.test(await js(`document.querySelector('.ntc').textContent`)) && !(await js(`document.querySelector('#btnNotices').classList.contains('fresh')`))); await shot('07-notices');
  await js(`(() => { const i = document.querySelector('.ntc-view input'); i.value = '디스크'; i.dispatchEvent(new Event('input')); return true; })()`); check('찾기', await js(`document.querySelectorAll('.ntc').length`) === 1); await btn('닫기');
  // 다시 켜도 남고, 일주일이 지나면 없어진다
  await js(`Notices.save(); const l = JSON.parse(localStorage.getItem('notices')); l.unshift({ at: Date.now() - 6.9 * 864e5, n: 1, text: '엿새 전', where: '', key: 'k1' }); l.unshift({ at: Date.now() - 7.1 * 864e5, n: 1, text: '여드레째', where: '', key: 'k0' }); localStorage.setItem('notices', JSON.stringify(l)); window.__old = 1; true`);
  win.webContents.reload(); await until(`!window.__old && typeof Notices === 'object' && document.querySelectorAll('.profile').length === 2`); await quiet();
  check('껐다 켜도 남고 일주일이 지난 것은 빠짐', J((await all()).map((y) => y[2].slice(0, 4))) === J(['엿새 전', '저장 실', '업로드 ']), await all());
  await js(`Notices.open(); true`); await until(`document.querySelector('.ntc')`); await btn('모두 지우기'); check('모두 지우면 🔔 도 없어짐', await until(`document.querySelector('#btnNotices').classList.contains('hidden')`) && await js(`localStorage.getItem('notices')`) === '[]');

  // ---- 설정의 "같은 이름이 있으면"
  await js(`Settings.open(); true`); await until(`document.querySelector('.settings-grid')`);
  const row = `[...document.querySelectorAll('.form-row')].find((r) => r.querySelector('.form-label').textContent === '같은 이름이 있으면')`;
  await js(`(() => { [...document.querySelectorAll('.set-tabs button')].find((b) => b.textContent === '파일').click(); const s = ${row}.querySelector('select'); s.value = 'overwrite'; s.dispatchEvent(new Event('change')); return true; })()`); await shot('08-settings'); await btn('저장'); await quiet();
  check('설정에서 바꾸면 전송 줄에도', await js(`document.querySelector('#xferPolicy').value === 'overwrite' && Transfers.policy === 'overwrite' && !JSON.parse(localStorage.getItem('settings')).xferPolicy`));
  await js(`Settings.open(); true`); await until(`document.querySelector('.settings-grid')`); await js(`(() => { const s = ${row}.querySelector('select'); s.value = 'ask'; s.dispatchEvent(new Event('change')); return true; })()`); await btn('취소'); await quiet(); if (await title()) await btn('버리고 닫기');
  check('취소하면 그대로', await js(`Transfers.policy`) === 'overwrite');

  // ---- 탭 이름의 가운데 줄이기, 글자 대비
  await js(`while (App.tabs.length) App.tabs[0].btn.remove(), App.tabs.shift(); for (const n of ['가나다 회사 운영 웹서버 01', '가나다 회사 운영 웹서버 02', '짧은 이름']) App.addTab(new BatchTab(), { activate: false }), App.setTitle(App.tabs[App.tabs.length - 1], n); true`).catch(() => {});
  const cut = await js(`App.tabs.map((t) => { t.btn.style.maxWidth = '150px'; const h = t.btn.querySelector('.tt-head'), b = t.btn.querySelector('.tt-tail'); return [t.titleEl.textContent, h.scrollWidth > h.clientWidth, b && b.textContent, !b || b.getBoundingClientRect().right <= t.btn.getBoundingClientRect().right]; })`);
  check('긴 이름은 가운데가 줄고 끝은 보임', J(cut) === J([['가나다 회사 운영 웹서버 01', true, '서버 01', true], ['가나다 회사 운영 웹서버 02', true, '서버 02', true], ['짧은 이름', false, null, true]]), cut); await shot('09-long-tabs');
  const low = await js(`(() => { document.documentElement.classList.add('light'); const g = getComputedStyle(document.documentElement), L = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.trim().slice(i, i + 2), 16) / 255).map((v) => (v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; }, out = [];
    for (const f of ['--warn', '--err']) for (const b of ['--bg', '--bg2']) { const x = L(g.getPropertyValue(f)), y = L(g.getPropertyValue(b)), r = (Math.max(x, y) + .05) / (Math.min(x, y) + .05); if (r < 4.5) out.push(f + ' / ' + b + ' ' + r.toFixed(2)); } return out; })()`);
  check('밝은 테마의 주황·빨강 글씨 대비 4.5 이상', !low.length, low);
});
