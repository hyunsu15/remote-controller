'use strict';
/**
 * 화면 테스트 공통 코드. 앱을 임시 폴더로 띄우고, 화면 조작·확인 도우미를 준다.
 *
 *   const T = require('./lib/gui')('edit');          // 이름은 파일 이름 gui-edit.js 의 뒷부분
 *   fs.writeFileSync(path.join(T.ud, 'profiles.json'), …); startServer(…);
 *   T.run(async ({ js, until, check, quiet, shot, key, btn }) => { … });
 *
 * 기다리기: 시간을 정해 기다리는 sleep 대신 until(조건) 이나 quiet() 를 쓴다.
 *   quiet() 는 앱이 하던 일(화면 ↔ 메인 요청, 곧 울릴 타이머)이 끝나고 화면이 더 바뀌지 않을 때까지 기다린다.
 *   "아무 일도 일어나지 않는다" 를 볼 때처럼 시간이 꼭 필요할 때만 sleep 을 쓴다.
 */
const { app, ipcMain, nativeImage, shell } = require('./quiet').electron;
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { compare, crop } = require('./shots'), explain = require('./explain');

const REPO = path.join(__dirname, '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 진행 중인 화면 → 메인 요청 수. main.js 를 읽기 전에 감싸 둔다 */
/** 진짜 휴지통은 쓰지 않는다: 지우고 이름만 적어 둔다 */
global.TRASHED = [];
shell.trashItem = async (p) => { fs.lstatSync(p); global.TRASHED.push(path.basename(p)); fs.rmSync(p, { recursive: true }); };
const pending = new Map(); let calls = 0;
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (ch, fn) => handle(ch, async (...a) => { const id = ++calls; pending.set(id, Date.now()); try { return await fn(...a); } finally { pending.delete(id); } });

module.exports = function gui(name, { timeout = 150000 } = {}) {
  const arg = process.argv.slice(2).find((a) => !a.startsWith('-') && !a.endsWith('.js'));
  const OUT = arg ? path.resolve(arg) : path.join(REPO, 'test', 'out', 'gui-' + name);
  const BASE = path.join(REPO, 'test', 'out', 'shots', 'gui-' + name);
  const accept = !!process.env.RM_ACCEPT_SHOTS;
  // 폴더는 두고 안만 비운다: 윈도우에서는 지운 폴더를 바로 다시 만들면 막힐 때가 있다
  fs.mkdirSync(OUT, { recursive: true });
  for (const n of fs.readdirSync(OUT)) fs.rmSync(path.join(OUT, n), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  // 폴더 이름이 늘 같아야 화면 비교에서 경로가 달라 보이지 않는다. 작업 폴더마다 따로 두어 동시에 돌려도 섞이지 않게
  let tmp = path.join(fs.realpathSync.native(os.tmpdir()), 'rm-test-' + crypto.createHash('md5').update(path.resolve(REPO)).digest('hex').slice(0, 6), name);
  // 앞서 돈 것을 백신 등이 아직 잡고 있어 지우지 못하면 옆에 새로 만든다
  for (const at = tmp, i = [1]; ; tmp = at + ++i[0]) { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); break; } catch (e) { if (i[0] > 5) throw e; } }
  const mk = (n) => { let d = path.join(tmp, n); for (let i = 2; fs.existsSync(d); i++) d = path.join(tmp, n + i); fs.mkdirSync(d, { recursive: true }); return d; };
  const ud = mk('userdata');
  app.setPath('userData', ud);
  app.setPath('downloads', mk('downloads')); // 처음 여는 내 PC 폴더: 테스트가 진짜 다운로드 폴더를 열지 않게
  fs.writeFileSync(path.join(app.getPath('downloads'), '받은 파일.txt'), '시험\n');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // 다른 창에 가려도 화면을 그리게

  const log = []; let failed = 0, passed = 0, started = false, ended = false;
  // 확인 하나하나에 걸린 시간: 느려진 곳을 찾을 때 test/out/gui-<이름>/times.txt 를 본다
  const times = []; let lap = Date.now();
  const check = (label, ok, info) => {
    times.push([Date.now() - lap, label]); lap = Date.now();
    if (ok) passed++; else failed++;
    if (ok) { explain.passed(); log.push('PASS ' + label); } else log.push(explain.failed(label, info)); // 예상값과 실제값
    return !!ok;
  };
  /**
   * 값이 지난번과 같은지. 기준은 test/gui-<이름>.facts.json 에 있고 저장소에 함께 넣는다.
   * line: '이름: 값'. 날짜·시각·걸린 시간처럼 매번 다른 것은 지우고 견준다. 일부러 바꿨으면 --accept 로 기준을 고친다
   */
  const FACTS = path.join(REPO, 'test', `gui-${name}.facts.json`);
  const known = fs.existsSync(FACTS) ? JSON.parse(fs.readFileSync(FACTS, 'utf8')) : {}, seen = {};
  const TEMP = [...new Set([fs.realpathSync.native(os.tmpdir()), os.tmpdir()])];
  const steady = (s) => TEMP.reduce((t, d) => t.replaceAll(d, '<임시>'), s.replaceAll(tmp, '<tmp>')).replace(/\d{4}-\d\d-\d\d/g, '<날짜>')
    .replace(/(?<![\d.:])\d{1,2}:\d\d(:\d\d)?(?!\d)/g, '<시각>').replace(/\d+(\.\d+)?초/g, '<초>').replace(/[\d.,]+ [KMG]?B\/s/g, '<속도>').replace(/\d{12,}/g, '<번호>');
  const fact = (line) => {
    const k = line.indexOf(': '), label = line.slice(0, k), now = steady(line.slice(k + 2));
    seen[label] = now;
    if (accept) return;
    if (now === known[label]) { passed++; log.push('PASS ' + label); } else { failed++; log.push(explain.differs(label, known[label], now)); }
  };
  const wait = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { if (await fn()) return true; if (Date.now() - t > ms) return false; await sleep(Math.min(40, 5 + (Date.now() - t) / 5)); } };

  const finish = (win, code) => {
    if (ended) return; ended = true;
    const lost = Object.keys(known).filter((k) => !(k in seen));
    if (accept && Object.keys(seen).length && !failed) fs.writeFileSync(FACTS, JSON.stringify(seen, null, 1) + '\n');
    else if (!accept) for (const k of lost) { failed++; log.push(explain.differs(k, known[k], '확인하지 못함')); }
    log.push(failed ? `실패 ${failed}개, 통과 ${passed}개` : `모두 통과 (${passed}개)`);
    fs.writeFileSync(path.join(OUT, 'result.txt'), log.join('\n') + '\n');
    fs.writeFileSync(path.join(OUT, 'times.txt'), times.sort((a, b) => b[0] - a[0]).map(([ms, l]) => `${String(ms).padStart(6)}ms ${l}`).join('\n') + '\n');
    console.log(log.join('\n'));
    app.quit = () => {}; // 창이 닫혀 앱이 먼저 꺼지면 실패한 테스트도 코드 0 으로 끝난다
    if (win && !win.isDestroyed()) win.destroy();
    process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
    const bye = () => app.exit(code ?? (failed ? 1 : 0));
    const lt = require.cache[require.resolve('../../src/main/localterm')]; // 앱과 똑같이 셸이 끝나기를 기다린다
    if (lt) lt.exports.settled().then(bye, bye); else bye();
  };

  function helpers(win) {
    const wc = win.webContents;
    const exec = (c) => wc.executeJavaScript(c, true);
    /** 참·거짓을 내는 코드가 거짓이면, 그때 화면의 값이 무엇이었는지 적어 둔다 (확인이 실패했을 때 보이게) */
    const js = async (c) => {
      const p = explain.pageCode(c), v = await exec(p ? p.code : c);
      if (p && !v) await exec(explain.PAGE_READ).then((rows) => explain.sawPage(p.caps, rows), () => {});
      return v;
    };
    const until = async (c, ms = 15000) => {
      const ok = await wait(typeof c === 'function' ? c : () => exec(`!!(${c})`), ms);
      if (!ok && typeof c === 'string') {
        const p = explain.pageCode(`!!(${c})`, true);
        try { const now = await exec(p ? p.code : `!!(${c})`); explain.sawWait(c, ms / 1000, now, p && p.caps, p && await exec(explain.PAGE_READ)); } catch (_) {}
      }
      return ok;
    };
    /** 앱이 조용해질 때까지: 요청이 없고 화면이 calm ms 동안 그대로면 끝. 길어도 max 까지. fresh: 방금 키·클릭을 보냈으면 그것이 화면에 닿을 틈을 준다 */
    const quiet = async (max = 3000, calm = 25, fresh = true) => {
      const t = Date.now(), rest = () => js(`window.__timers?.size ? 10 : ${calm} - (performance.now() - (window.__changed || 0))`); // 마지막으로 바뀐 뒤 얼마나 더 기다리면 되는지
      if (fresh) await js('window.__changed = performance.now(); true');
      for (let left = fresh ? calm : await rest(); Date.now() - t < max; left = await rest()) {
        // 요청이 남아 있으면 더 기다린다. 다만 화면도 멈춘 채 1초가 넘은 요청은 사용자의 답을 기다리는 것(확인 창)으로 본다
        if (left <= 0) { if ([...pending.values()].every((at) => Date.now() - at > 1000)) break; left = 10; }
        await sleep(left + 2);
      }
      return Date.now() - t;
    };
    const press = async (keyCode, modifiers = [], char = keyCode === 'Return') => {
      wc.focus();
      for (const type of ['rawKeyDown', ...(char ? ['char'] : []), 'keyUp']) wc.sendInputEvent({ type, keyCode, modifiers });
      await quiet();
    };
    const type = async (s) => { wc.focus(); for (const ch of s) wc.sendInputEvent({ type: 'char', keyCode: ch }); await quiet(); };
    const clickXY = async (x, y, { button = 'left', count = 1 } = {}) => {
      for (let i = 1; i <= count; i++) for (const t of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type: t, x: Math.round(x), y: Math.round(y), button, clickCount: i });
      await quiet();
    };
    const click = async (sel, opts) => {
      const p = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + Math.min(50, r.width / 2), r.y + r.height / 2]; })()`);
      if (!p) throw new Error('누를 것이 없음: ' + sel);
      await clickXY(p[0], p[1], opts);
    };
    const TOP = `document.querySelector('.modal-back:last-child')`;
    const btn = async (t) => { const ok = await js(`(() => { const b = [...(${TOP}?.querySelectorAll('.modal-btns button') || [])].find((b) => b.textContent === ${JSON.stringify(t)}); if (b) b.click(); return !!b; })()`); await quiet(); return ok; };
    const title = () => js(`${TOP}?.querySelector('.modal-title')?.textContent || ''`);
    const body = () => js(`${TOP}?.querySelector('.modal-body')?.textContent || ''`);
    const toasts = () => js(`[...document.querySelectorAll('.toast')].map((x) => x.textContent).join('|')`);
    const clear = () => js(`document.querySelector('#toasts').innerHTML = ''; true`);
    const menu = () => js(`[...document.querySelectorAll('#ctxMenu > .ctx-item > span:first-child')].map((x) => x.textContent)`);

    /** 글 속의 날짜·시각을 늘 같은 값으로 바꾼다 / 되돌린다 */
    const freeze = () => js(`(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), re = /\\d{4}-\\d\\d-\\d\\d( \\d\\d:\\d\\d(:\\d\\d)?)?|\\b\\d\\d:\\d\\d:\\d\\d\\b/g; window.__frozen = [];
      while (w.nextNode()) { const n = w.currentNode, v = n.nodeValue.replace(re, (x) => x.replace(/\\d/g, '0')); if (v !== n.nodeValue) { __frozen.push([n, n.nodeValue, v]); n.nodeValue = v; } } return true; })()`);
    const thaw = () => js(`(() => { for (const [n, old, v] of window.__frozen || []) if (n.nodeValue === v) n.nodeValue = old; window.__frozen = []; return true; })()`);

    /** 화면을 찍고 지난번 기준과 비교한다. 매번 달라지는 날짜·속도·알림은 가린다. mask: 더 가릴 곳, see: 가리지 않을 곳 (선택자) */
    const shot = async (n, { mask = [], see = [] } = {}) => {
      await quiet(1500, 25, false);
      const hide = ['.c-mtime', '.xspeed', '.xterm-cursor', '#toasts', ...mask].filter((x) => !see.includes(x)).join(',');
      const css = await wc.insertCSS(`${hide}{visibility:hidden!important} *{caret-color:transparent!important;animation:none!important;transition:none!important}`);
      await freeze();
      // 바꾼 스타일이 그려진 다음에 찍는다 (안 그러면 그 전 화면이 찍힘)
      await Promise.race([js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'), sleep(300)]);
      const mark = path.join(BASE, n + '.png.sha1'), same = () => !accept && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === sum;
      let img = null, sum = '';
      const take = async () => { img = null; for (let i = 0; i < 4 && !img; i++) { try { img = await wc.capturePage(); if (img.isEmpty()) img = null; } catch (_) { await sleep(200); } } if (img) sum = crypto.createHash('sha1').update(img.toBitmap()).digest('hex'); };
      // 드물게 가리기 전 화면이 찍힌다 → 기준과 다르거나 기준을 새로 만들 때는 잠시 뒤 한 번 더
      try { await take(); if (!same()) { await sleep(120); await take(); } } finally { await wc.removeInsertedCSS(css); await thaw(); }
      if (!img) { log.push('(화면을 찍지 못함: ' + n + ')'); return; }
      const file = path.join(OUT, n + '.png'), base = path.join(BASE, n + '.png');
      // 대부분은 기준과 똑같다: 그림 파일로 만들지 않고 해시만 견준다
      if (same()) return;
      fs.writeFileSync(file, img.toPNG());
      if (accept || !fs.existsSync(base)) { fs.mkdirSync(BASE, { recursive: true }); fs.copyFileSync(file, base); fs.writeFileSync(mark, sum); return; }
      const raw = (i) => ({ ...i.getSize(), data: i.toBitmap() });
      const old = nativeImage.createFromPath(base), now = nativeImage.createFromPath(file);
      const r = compare(raw(old), raw(now));
      if (!r.changed) { fs.writeFileSync(mark, sum); return; }
      if (r.box) {
        const c = crop(r.box, now.getSize().width, now.getSize().height);
        fs.writeFileSync(path.join(OUT, n + '.before.png'), old.crop(c).toPNG());
        fs.writeFileSync(path.join(OUT, n + '.after.png'), now.crop(c).toPNG());
      }
      log.push(`SHOT ${n} ${r.size ? '크기가 다름' : (r.ratio * 100).toFixed(2) + '% 다름'}`);
    };
    return { win, js, until, wait, quiet, sleep, press, key: press, type, click, clickXY, btn, title, body, toasts, clear, menu, shot, check };
  }

  /** fn 을 실행하고 결과를 남긴 뒤 끝낸다. after: 정리할 것 */
  function run(fn, { after, noErrors = true } = {}) {
    // 그냥 두면 오류 창이 떠서 누가 닫을 때까지 멈춘다 (예: 시험 서버 포트를 다른 테스트가 씀)
    process.on('uncaughtException', (e) => { failed++; log.push('ERROR ' + e.stack); finish(null, 2); });
    // 켜지다 멈추면 어디까지 갔는지 남긴다
    let stage = '프로그램 읽는 중';
    const boot = setTimeout(() => { failed++; log.push(`FAIL 40초 안에 켜지지 않음 (${stage})`); finish(null, 2); }, 40000);
    app.whenReady().then(() => { if (!started) stage = '창 만들기 전'; });
    app.on('browser-window-created', (_e, win) => {
      if (started) return; started = true; stage = '화면 읽는 중';
      const h = helpers(win);
      const timer = setTimeout(() => { failed++; log.push(`FAIL 시간 초과 (${timeout / 1000}초)`); finish(win, 2); }, timeout);
      // __timers: 0.25초 안에 울릴 타이머. 타이머가 타이머를 거는 되풀이(진행률 등)는 세 번째부터 세지 않는다
      win.webContents.on('dom-ready', () => h.js(`window.__timers = new Set(); { const set = window.setTimeout, clear = window.clearTimeout; let deep = 0;
        window.setTimeout = (fn, ms, ...a) => { const d = deep + 1; if (typeof fn !== 'function' || ms > 250 || d > 3) return set(fn, ms, ...a);
          const id = set(() => { const was = deep; deep = d; try { fn(...a); } finally { deep = was; __timers.delete(id); } }, ms); __timers.add(id); return id; };
        window.clearTimeout = (id) => { __timers.delete(id); clear(id); }; }
        window.__errors = []; window.__changed = performance.now();
        addEventListener('error', (e) => __errors.push(e.message)); addEventListener('unhandledrejection', (e) => __errors.push('rejection: ' + (e.reason && e.reason.message || e.reason)));
        new MutationObserver(() => { window.__changed = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); true`));
      win.webContents.once('did-finish-load', async () => {
        clearTimeout(boot);
        // 테스트하는 동안 다른 창을 써도 초점을 가진 것처럼: 초점 표시·키 입력·끌기가 PC 를 쓰는지에 따라 달라지지 않게
        try { win.webContents.debugger.attach('1.3'); await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { log.push('(초점 흉내를 켜지 못함: ' + e.message + ')'); }
        try {
          await fn(h);
          if (noErrors && !win.isDestroyed()) { const e = await h.js('window.__errors'); check('화면 오류 없음', !e.length, e); }
        } catch (e) { failed++; log.push('ERROR ' + e.stack); try { await h.shot('99-error'); } catch (_) {} }
        try { if (after) await after(h); } catch (e) { failed++; log.push('ERROR 정리: ' + e.stack); }
        clearTimeout(timer);
        finish(win);
      });
    });
    require('../../src/main/main.js');
  }

  return { OUT, tmp, ud, mk, log, check, fact, sleep, wait, run };
};
