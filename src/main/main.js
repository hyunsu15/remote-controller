'use strict';
const startup = require('./startup');
startup.init(); // 앱이 준비되기 전에
require('./ssh2-patch'); // ssh2 보다 먼저 로드되어야 함

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, clipboard, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

const { ProfileStore } = require('./profiles');
const { KnownHosts, TerminalSession, execOnce, connectSSH, probe } = require('./ssh');
const { AppImport } = require('./external');
const { inspectKey } = require('./keyfile');
const pwc = require('./pwchange');
const { PwRotate } = require('./pwrotate');
const { TailSession } = require('./tail');
const { createRemoteFS } = require('./remotefs');
const localfs = require('./localfs');
const { LocalWatch } = require('./localwatch');
const { LocalTerminal, shells: localShells } = require('./localterm');
const { calm } = require('./calm');
const { TransferManager } = require('./transfer');
const { Leftovers } = require('./leftovers');
const { Taskbar } = require('./taskbar');
const { ENCODINGS } = require('./encoding');
const conv = require('./convert');
const { ScriptStore, Automation, LocalRun, makeResolver, asksOf, needAnswers, INTERP, DEFAULT_INTERP } = require('./scripts');
const { Scheduler } = require('./scheduler');
const opener = require('./opener');
const { withHint } = require('./errors');
const { RemoteEdits, serverKey } = require('./editor');
const { registerTextEditor } = require('./texteditor');
const { DraftStore, registerDrafts } = require('./drafts');
const { registerEditRun } = require('./editrun');
const { registerProcs } = require('./procs');
const { registerArchive } = require('./archive');
const { BackupStore } = require('./backups');
const { DeployRuns } = require('./deploy');
const { EXAMPLE: DEPLOY_EXAMPLE, BUILD_EXAMPLE, SQL_EXAMPLE } = require('./deploysteps');

let win = null;
let store, rotate, knownHosts, transfers, scriptStore, scheduler, backups, deploys, drafts, archives, leftovers;
const localRuns = new Map(); // runId → LocalRun
const terms = new Map();   // id → TerminalSession | LocalTerminal
const fsSess = new Map();  // id → RemoteFS
const editAsks = new Map(); // 덮어쓸지 묻는 중 id → resolve
const tails = new Map();   // id → TailSession
const pwAsks = new Map();  // 로그인 중 비밀번호 변경 질문 id → resolve
let idSeq = 0;
const newId = (p) => p + (++idSeq) + '_' + Date.now().toString(36);

const out = calm((channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); });
const { send } = out;

/** 로그인 중 서버가 비밀번호 변경을 요구 → 화면에 새 비밀번호를 물어봄 */
function askPwChange(info) {
  return new Promise((resolve) => {
    const id = 'pw' + (++idSeq);
    pwAsks.set(id, resolve);
    send('pwchange:ask', id, info);
    setTimeout(() => { if (pwAsks.has(id)) { pwAsks.delete(id); resolve(null); } }, 5 * 60 * 1000);
  });
}

/** 사용자는 편집기를 보고 있을 때가 많으니, 이 창이 뒤에 있으면 작업 표시줄을 깜빡인다 */
function alertUser() {
  if (!win || win.isDestroyed() || win.isFocused()) return;
  win.flashFrame(true);
  win.once('focus', () => { if (win && !win.isDestroyed()) win.flashFrame(false); });
}

/** Windows 알림. 누르면 창을 앞으로 */
function notify(title, body) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body });
    n.on('click', () => { if (!win || win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.focus(); });
    n.show();
  } catch (_) {}
}
const taskbar = new Taskbar({
  bar: (v, mode) => { if (win && !win.isDestroyed()) win.setProgressBar(v, { mode }); },
  focused: () => !win || win.isDestroyed() || win.isFocused(),
  flash: alertUser, notify,
});

/** 서버 파일 열어서 고치기 */
const edits = new RemoteEdits({
  sessions: fsSess, send, alert: alertUser,
  ask: (info) => new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve(false);
    const id = 'ed' + (++idSeq);
    editAsks.set(id, resolve);
    send(info.backup ? 'backup:ask' : 'edit:conflict', id, info);
  }),
});

/** 접속 컨텍스트: 처음 보는 호스트 키는 묻지 않고 기억해 두고, 전과 달라졌을 때만 묻는다 */
/** 화면이 목록에서 고른 것(entryId)을 실제 비밀번호로. 목록의 비밀번호는 화면에 보내지 않는다 */
function fromList(profileId, ans) {
  if (!ans || !ans.entryId) return ans;
  const e = store.otherPws(profileId, null).find((x) => x.id === ans.entryId);
  if (!e) throw new Error('고른 비밀번호가 목록에 없습니다.');
  return { ...ans, next: e.password, label: e.label, save: true };
}

function sshCtx() {
  return {
    knownHosts,
    // 로그인 중 비밀번호 변경 요구 (keyboard-interactive / 서버의 변경 요청)
    askPwChange: async ({ profile, text, kind, current, again }) => {
      const others = rotate.rest(profile.id, current).map((e) => ({ id: e.id, label: e.label }));
      const ans = fromList(profile.id, await rotate.atLogin({ profile, current, again },
        (auto) => askPwChange({ profileId: profile.id, name: profile.name || profile.host, host: profile.host, username: profile.username || '', text, kind, auto, others })));
      if (ans && ans.next && ans.save !== false && !ans.auto) { try { store.beginPwChange(profile.id, ans.next, ans.label); } catch (_) {} }
      return ans;
    },
    onPwChangeFailed: (profile) => rotate.loginFailed(profile.id),
    onPwChanged: (profile, ans) => {
      rotate.loginChanged(profile.id);
      if (ans.save === false) return;
      const r = store.finishPwChange(profile.id, true, ans.peers);
      send('pw:changed', { profileId: profile.id, peers: r ? r.peers : 0, during: 'login', auto: ans.auto ? { label: ans.label, tried: ans.tried } : null });
    },
    // 비밀번호 모음 중 성공한 항목 기억
    onAuth: (profile, cand) => {
      if (!cand || !cand.key || cand.key === 'override' || cand.key === 'changed') return;
      if (cand.key === 'pending') {
        if (store.markWorking(profile.id, 'pending')) send('pw:changed', { profileId: profile.id, peers: 0, during: 'confirm' });
        return;
      }
      const changed = store.markWorking(profile.id, cand.key);
      // 성공한 모음 항목이 바뀌었을 때만 알림 (매번 알리면 번거로움)
      if (changed && cand.key.startsWith('list:')) send('auth:used', { profileId: profile.id, label: cand.label });
    },
    askHostKey: async ({ hostPort, fingerprint, previous }) => {
      if (!previous) { send('hostkey:new', { hostPort, fingerprint }); return true; } // 묻지는 않고 기억했다고 알림
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        title: '⚠ 전에 접속한 서버와 다릅니다',
        message: `${hostPort} 의 서버 고유 키(호스트 키)가 지난번과 다릅니다.\n서버를 다시 설치했거나 장비를 바꿨다면 정상입니다. 그런 일이 없었다면 누군가 연결을 가로채는 것일 수 있으니 접속하지 말고 서버 관리자에게 확인하세요.`,
        detail: `지난번: ${previous}\n지금: ${fingerprint}`,
        buttons: ['접속 안 함', '새 키로 바꾸고 접속'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return r.response === 1;
    },
  };
}

/** IPC 핸들러: 결과를 {ok,data}|{ok:false,error} 로 감싸 깔끔한 오류 메시지를 전달 */
function handle(channel, fn) {
  const files = /^(local|fs|arc):/.test(channel); // 파일 작업 스레드를 쓰는 요청
  ipcMain.handle(channel, async (_e, ...args) => {
    if (files) startup.smallPool();
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) { return { ok: false, error: withHint((err && err.message) || String(err)) }; }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    title: 'RemoteManager',
    backgroundColor: '#1e1f24',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false, // 명령·주소·스크립트에 맞춤법 빨간 줄이 생기지 않게
    },
  });
  // 맥은 메뉴가 있어야 입력칸에서 ⌘C · ⌘V · ⌘A 가 되고 ⌘Q 로 끌 수 있다
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { label: '창', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }] }]) : null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !input.control && !input.shift && !input.alt && !input.meta) win.webContents.toggleDevTools();
  });
  // 외부 링크는 브라우저로
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  let flushed = false;
  win.on('close', (e) => {
    const local = [...terms.values()].filter((t) => t.local);
    const on = new Map([...terms.values(), ...fsSess.values()].filter((t) => !t.local && t.profile).map((t) => [serverKey(t.profile), t.profile.name || t.profile.host])); // 터미널과 파일을 함께 열어도 서버는 하나
    const active = on.size, names = [...on.values()];
    const running = local.filter((t) => t.busy).length; // 그냥 떠 있는 내 PC 터미널은 묻지 않는다
    const busy = transfers.list().filter((j) => j.status === 'running' || j.status === 'queued').length;
    const packing = archives.count();
    const ed = edits.summary();
    if (active === 0 && busy === 0 && !packing && !running && !ed.unsent.length && !ed.unsaved.length) return;
    const open = [active && `연결된 서버 ${active}대(${names.slice(0, 3).join(', ')}${active > 3 ? ` 외 ${active - 3}대` : ''})`, busy && `진행 중인 전송 ${busy}건`, packing && `압축하거나 푸는 일 ${packing}건`, running && `실행 중인 내 PC 터미널 명령 ${running}개`].filter(Boolean);
    const head = open.length ? `${open.join(', ')}${/건$/.test(open[open.length - 1]) ? '이' : '가'} 있습니다. ` : '';
    const lost = ed.unsaved.length ? `내장 편집기에 서버로 저장하지 않은 내용이 있습니다: ${ed.unsaved.join(', ')}\n${ed.drafts ? '종료하면 서버에는 올라가지 않습니다. 고치던 내용은 이 PC 에 보관되어 다음에 되살릴 수 있습니다.' : '종료하면 사라집니다.'}\n` : '';
    const detail = lost + (ed.unsent.length ? `아직 서버에 올리지 못한 수정이 있습니다: ${ed.unsent.join(', ')}\n종료하면 올라가지 않습니다.`
      : ed.open ? `편집하려고 연 서버 파일 ${ed.open}개는 종료한 뒤 저장하면 서버에 올라가지 않습니다.` : '') || undefined;
    const r = dialog.showMessageBoxSync(win, {
      type: ed.unsent.length || lost ? 'warning' : 'question', buttons: ['종료', '취소'], defaultId: 1, cancelId: 1, noLink: true,
      message: `${head}종료할까요?`, detail,
    });
    if (r === 1) return e.preventDefault();
    if (!ed.unsaved.length || !ed.drafts || flushed) return;
    // 마지막으로 친 글자까지 임시 보관에 넣은 다음 닫는다
    e.preventDefault();
    const go = () => { flushed = true; if (win) win.destroy(); };
    Promise.race([win.webContents.executeJavaScript('Drafts.flushAll()'), new Promise((ok) => setTimeout(ok, 2000))]).then(go, go);
  });
  win.on('focus', () => taskbar.seen());
  win.on('closed', () => { win = null; });
}

/** 윈도우 포터블: 풀어 둔 폴더에 같이 들어 있는 "지우기" 프로그램 (scripts/win-launcher/Remover.cs). 없으면 null */
function removerPath() {
  if (process.platform !== 'win32' || !process.env.PORTABLE_EXECUTABLE_FILE) return null;
  const p = path.join(path.dirname(process.execPath), '..', 'RemoteManager 지우기.exe');
  return fs.existsSync(p) ? p : null;
}

function registerIpc() {
  handle('app:info', () => ({
    encodings: ENCODINGS,
    platform: process.platform,
    encryptAvailable: store.encryptAvailable(),
    defaultConvExts: conv.DEFAULT_EXTS,
    syncExclude: require('./sync').DEFAULT_EXCLUDE,
    interps: Object.entries(INTERP).filter(([, v]) => process.platform === 'win32' || !v.win).map(([id, v]) => ({ id, label: v.label, outEnc: v.outEnc })),
    defaultInterp: DEFAULT_INTERP,
    home: app.getPath('home'),
    version: app.getVersion(),
    userData: app.getPath('userData'),
    canRemove: !!removerPath(),
  }));
  /** 창이 뒤에 있을 때만 깜빡이고 알림을 띄운다 */
  handle('app:notify', (title, body) => { if (win && !win.isDestroyed() && !win.isFocused()) { alertUser(); notify(String(title), String(body || '')); } });
  handle('app:xferAlert', (on) => taskbar.setOn(on));
  handle('app:startup', () => startup.get());
  handle('app:setStartup', (patch) => startup.set(patch));
  /** 지우기 창을 열고 앱은 끈다 (켜져 있으면 지울 수 없다) */
  handle('app:remove', async () => {
    await opener.launch(removerPath(), []);
    win.close();
  });

  /* ---- 프로파일 ---- */
  handle('profiles:list', () => store.list());
  handle('profiles:save', (p) => store.save(p));
  handle('profiles:delete', (id) => store.remove(id));
  handle('profiles:duplicate', (id) => store.duplicate(id));
  handle('profiles:temp', (p) => store.createTemp(p));
  handle('profiles:saveTemp', (id, extra) => store.saveTemp(id, extra));

  /* ---- 비밀번호 모음 ---- */
  handle('profiles:addPw', (id, entry) => store.addPw(id, entry));
  handle('profiles:revealPw', (id, entryId) => store.revealPw(id, entryId));
  handle('profiles:reorder', (ids) => store.reorder(ids));
  /** 서버에 닿는지만 확인 (비밀번호를 묻기 전). 닿지 않으면 오류 */
  handle('conn:probe', (host, port) => probe(host, port));
  /** 연결 테스트: 저장하지 않은 입력값으로 접속 → 홈 폴더 목록까지 확인 */
  handle('conn:test', async (d) => {
    let base = {};
    if (d.id) { try { base = store.getFull(d.id); } catch (_) {} }
    const prof = { ...base, ...d, id: d.id || 'conn-test' };
    prof.password = d.password || base.password || '';
    prof.passphrase = d.passphrase || (d.keyPath === base.keyPath && base.passphrase) || '';
    const cands = [];
    const add = (c) => { if (c.password && !cands.some((x) => x.password === c.password)) cands.push(c); };
    if (d.password) add({ key: 'override', password: d.password });
    (d.pwListPlain || []).forEach((pw) => add({ key: 'override', password: pw }));
    (base.candidates || []).forEach(add);
    prof.candidates = cands;
    const t0 = Date.now();
    const f = createRemoteFS(prof, sshCtx());
    try {
      const home = await f.open();
      try { await f.list(home); } catch (_) {}
      return { ms: Date.now() - t0, home, encoding: f.encoding };
    } finally { try { f.close(); } catch (_) {} }
  });
  const stamp = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');
  handle('profiles:export', async (includeSecrets, pass, ids, suggestName) => {
    const r = await dialog.showSaveDialog(win, {
      title: '서버 목록 내보내기', defaultPath: (suggestName || 'remote-profiles') + '-' + stamp() + '.json',
      filters: [{ name: 'RemoteManager 서버 목록 (JSON)', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    return { count: store.exportTo(r.filePath, includeSecrets, pass, ids), file: r.filePath };
  });
  /** 파일 고르기 + 미리보기 (file 을 주면 고르지 않고 그 파일) */
  handle('profiles:pickImport', async (file) => {
    if (!file) {
      const r = await dialog.showOpenDialog(win, { title: '서버 목록 가져오기', filters: [{ name: 'RemoteManager 서버 목록 (JSON)', extensions: ['json'] }], properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return null;
      file = r.filePaths[0];
    }
    return store.peekImport(file);
  });
  handle('profiles:import', (file, pass, indices, dupMode) => store.importFrom(file, pass, indices, dupMode));
  /* PuTTY · WinSCP · FileZilla 에서 가져오기 */
  const appImport = new AppImport(store);
  handle('profiles:scanApps', (file) => appImport.peek(file));
  handle('profiles:pickAppFile', async () => {
    const r = await dialog.showOpenDialog(win, { title: '서버 목록 파일 고르기', properties: ['openFile'],
      filters: [{ name: 'sitemanager.xml · WinSCP.ini · PuTTY .reg', extensions: ['xml', 'ini', 'reg'] }] });
    return r.canceled ? null : r.filePaths[0] || null;
  });
  handle('profiles:importApps', (token, indices, withPassword) => appImport.run(token, indices, withPassword));
  handle('scripts:export', async (ids, suggestName) => {
    const r = await dialog.showSaveDialog(win, {
      title: '스크립트 내보내기', defaultPath: (suggestName || 'remote-scripts') + '-' + stamp() + '.json',
      filters: [{ name: 'RemoteManager 스크립트 (JSON)', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    return { count: scriptStore.exportTo(r.filePath, ids, store.list()), file: r.filePath };
  });
  handle('scripts:pickImport', async (file) => {
    if (!file) {
      const r = await dialog.showOpenDialog(win, {
        title: '스크립트 가져오기', properties: ['openFile'],
        filters: [
          { name: '스크립트 (묶음 .json, .cmd .bat .ps1 .py .js .sh .vbs .txt)', extensions: ['json', 'cmd', 'bat', 'ps1', 'py', 'pyw', 'js', 'mjs', 'sh', 'vbs', 'txt'] },
          { name: '모든 파일', extensions: ['*'] },
        ],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      file = r.filePaths[0];
    }
    return scriptStore.peekImport(file);
  });
  handle('scripts:import', (file, opts) => { const r = scriptStore.importFrom(file, opts, store.list()); scheduler.refresh(); return r; });
  handle('scripts:saveRaw', async (id) => {
    const sc = scriptStore.list().find((x) => x.id === id);
    if (!sc) throw new Error('스크립트가 없습니다.');
    const ext = scriptStore.rawExt(id);
    const base = String(sc.name || 'script').replace(/[\\/:*?"<>|]/g, '_').replace(/\.(cmd|bat|ps1|py|js|sh|vbs|txt)$/i, '');
    const r = await dialog.showSaveDialog(win, { title: '스크립트를 파일로 저장', defaultPath: base + ext, filters: [{ name: ext.slice(1).toUpperCase(), extensions: [ext.slice(1)] }, { name: '모든 파일', extensions: ['*'] }] });
    if (r.canceled || !r.filePath) return null;
    return scriptStore.saveRaw(id, r.filePath);
  });
  handle('knownhosts:list', () => knownHosts.map);
  handle('knownhosts:remove', (hp) => knownHosts.remove(hp));

  handle('dialog:openFile', async (opts = {}) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'showHiddenFiles'], ...opts });
    return r.canceled ? null : r.filePaths[0];
  });
  /** 키 파일을 쓸 수 있는지. id 가 있고 암호를 안 넣었으면 저장된 암호로. 키 내용은 화면에 보내지 않는다 */
  handle('key:check', (file, passphrase, id) => {
    let pass = passphrase || '';
    if (!pass && id) { try { const f = store.getFull(id); if (f.keyPath === file) pass = f.passphrase; } catch (_) {} }
    const { state, message } = inspectKey(file, pass);
    return { state, message };
  });
  handle('dialog:openFiles', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths;
  });
  /** 글을 내 PC 파일로 저장. 저장한 경로 (취소하면 null) */
  handle('file:saveText', async (name, text) => {
    let dir = '';
    try { dir = app.getPath('downloads'); } catch (_) {}
    const r = await dialog.showSaveDialog(win, { title: '파일로 저장', defaultPath: path.join(dir, name), filters: [{ name: '텍스트', extensions: ['txt', 'log'] }, { name: '모든 파일', extensions: ['*'] }] });
    if (r.canceled || !r.filePath) return null;
    await fs.promises.writeFile(r.filePath, process.platform === 'win32' ? text.replace(/\r?\n/g, '\r\n') : text);
    return r.filePath;
  });
  handle('dialog:openDir', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  /* ---- 터미널 ---- */
  // override: 접속 시 입력받은 사용자 이름·비밀번호 (저장하지 않음)
  const profileFor = (id, override) => {
    const prof = store.getFull(id);
    if (override && override.username) prof.username = override.username;
    if (override && override.keyPath) { // 키 파일로 로그인하겠다고 고름: 틀린 비밀번호는 같이 보내지 않는다
      if (override.passphrase || override.keyPath !== prof.keyPath) prof.passphrase = override.passphrase || '';
      prof.keyPath = override.keyPath;
      prof.password = '';
      prof.candidates = [];
      return prof;
    }
    if (override && override.password) {
      // 목록에 이미 있는 비밀번호면 그 항목으로 시도해 성공 시 기억되게 함
      const known = prof.candidates.find((c) => c.password === override.password);
      prof.candidates = [known || { key: 'override', password: override.password }, ...prof.candidates.filter((c) => c.password !== override.password)];
      if (!known) prof.password = override.password;
    }
    return prof;
  };
  handle('term:open', async (profileId, cols, rows, override, opts) => {
    const prof = profileFor(profileId, override);
    if (prof.protocol && prof.protocol !== 'ssh') throw new Error('SSH 서버가 아니라 터미널을 쓸 수 없습니다.');
    const id = newId('t');
    const t = new TerminalSession(id, prof, send);
    await t.open(sshCtx(), cols, rows, opts && opts.cwd);
    terms.set(id, t);
    return { id, ...t.encInfo() };
  });
  /** 이미 열린 터미널의 연결로 셸을 하나 더. 그 연결로 안 되면 null (화면이 따로 접속한다) */
  handle('term:openMore', async (mateId, cols, rows, cwd) => {
    const m = terms.get(mateId);
    if (!m || m.local || m.closed || m.released) return null;
    const id = newId('t'), t = new TerminalSession(id, m.profile, send);
    if (!(await t.openOn(m, cols, rows, cwd))) return null;
    terms.set(id, t);
    return { id, ...t.encInfo() };
  });
  /* ---- 내 PC 터미널 ---- */
  handle('localterm:shells', () => localShells().map(({ id, label, short, desc }) => ({ id, label, short, desc })));
  handle('localterm:open', (shellId, cols, rows, cwd) => {
    const id = newId('t');
    const t = new LocalTerminal(id, send);
    const r = t.open(shellId, cols, rows, cwd);
    terms.set(id, t);
    return { id, ...r };
  });
  handle('localterm:busy', (id) => { const t = terms.get(id); return !!(t && t.local && t.busy); });
  /** 폴더 옮기기. 명령이 실행 중이면 그 프로그램에 입력되므로 보내지 않고 false */
  handle('localterm:cd', (id, dir) => {
    const t = terms.get(id);
    if (!t || !t.local || t.busy) return false;
    t.cd(dir);
    return true;
  });

  ipcMain.on('term:write', (_e, id, data) => { const t = terms.get(id); if (t) { out.typed(id); t.write(data); } });
  ipcMain.on('term:resize', (_e, id, cols, rows) => { const t = terms.get(id); if (t) t.resize(cols, rows); });
  handle('term:setEncoding', (id, e) => { const t = terms.get(id); if (t) { t.setEncoding(e); return t.encInfo(); } });
  handle('term:close', (id) => { const t = terms.get(id); if (t) { t.close(); terms.delete(id); out.drop(id); } });

  /* ---- 서버 비밀번호 변경 ---- */
  handle('pwchange:answer', (id, ans) => { const r = pwAsks.get(id); if (r) { pwAsks.delete(id); r(ans || null); } });
  /** 지금 쓰는 비밀번호: 그 터미널이 실제로 쓴 것, 없으면 저장된 것 가운데 먼저 쓰는 것 */
  const currentPw = (profileId, termId) => {
    const t = termId ? terms.get(termId) : null;
    if (t && t.password) return t.password;
    try { const f = store.getFull(profileId); return (f.candidates[0] && f.candidates[0].password) || f.password; } catch (_) { return ''; }
  };
  /** 새 비밀번호를 저장한 뒤 결과 반영 (보내기 전에 begin, 끝나면 finish) */
  const runChange = async (profileId, ans, fn) => {
    if (!ans || !ans.next) throw new Error('새 비밀번호를 입력하세요.');
    const save = ans.save !== false;
    if (save) store.beginPwChange(profileId, ans.next, ans.label);
    let r;
    try { r = await fn(); } catch (e) { if (save) store.finishPwChange(profileId, false); throw e; }
    if (save) {
      if (r.result === 'ok') r.peers = (store.finishPwChange(profileId, true, ans.peers) || {}).peers || 0;
      else if (r.result === 'fail') store.finishPwChange(profileId, false);
      // unknown: 저장해 둔 새 비밀번호를 남겨 다음 접속 때 먼저 시도
    }
    return r;
  };
  /** 이 터미널에 떠 있는 passwd 대화(로그인 직후 강제 변경)에 자동 응답 */
  handle('term:changePw', async (termId, ans) => {
    const t = terms.get(termId);
    if (!t || t.closed) throw new Error('터미널이 연결되어 있지 않습니다.');
    ans = fromList(t.profile.id, ans);
    const current = ans.current || t.password;
    if (!current) throw new Error('현재 비밀번호를 입력하세요. (키로 접속한 경우 저장된 비밀번호가 없습니다)');
    if (ans.next === current) throw new Error('새 비밀번호가 지금 비밀번호와 같습니다.');
    const r = await runChange(t.profile.id, ans, () => t.changePassword({
      current, next: ans.next, onStatus: (m) => send('script:status', termId, { state: 'info', message: m }),
    }));
    if (r.result === 'ok') t.password = ans.next;
    return r;
  });
  /** 만료로 떠 있는 passwd 에 비밀번호 목록의 다른 것으로 답하기 */
  handle('term:autoPw', (termId) => {
    const t = terms.get(termId);
    if (!t || t.closed) throw new Error('터미널이 연결되어 있지 않습니다.');
    return rotate.inShell(t, (m) => send('script:status', termId, { state: 'info', message: m }));
  });
  /** 비밀번호 목록에서 바꿔 쓸 수 있는 것들 (이름만, 다음 차례부터) */
  handle('pw:others', (profileId, termId) => rotate.rest(profileId, currentPw(profileId, termId)).map((e) => ({ id: e.id, label: e.label })));
  /** 따로 접속해서(보이지 않는 셸) passwd 실행 — 프로파일 메뉴, 터미널 메뉴 */
  handle('pw:change', async (profileId, ans) => {
    ans = fromList(profileId, ans);
    const prof = store.getFull(profileId);
    if (prof.protocol && prof.protocol !== 'ssh') throw new Error('SSH 서버가 아니면 명령을 실행할 수 없어 비밀번호를 바꿀 수 없습니다. 서버 관리자에게 요청하거나 SSH 로 접속하세요.');
    const conn = await connectSSH(prof, sshCtx());
    try {
      const current = ans.current || (conn.authCandidate && conn.authCandidate.password) || prof.password;
      if (!current) throw new Error('현재 비밀번호를 입력하세요. (키로 접속한 경우 저장된 비밀번호가 없습니다)');
      if (ans.next === current) throw new Error('새 비밀번호가 지금 비밀번호와 같습니다.');
      return await runChange(profileId, ans, () => pwc.changeOnConn(conn, { current, next: ans.next, encoding: prof.encoding }));
    } finally { try { conn.end(); } catch (_) {} }
  });
  /** 같은 비밀번호를 쓰는 다른 프로파일 (termId 가 있으면 그 터미널이 실제로 쓴 비밀번호 기준) */
  handle('pw:peers', (profileId, termId) => {
    return store.peersWithPassword(profileId, currentPw(profileId, termId));
  });
  /** 직접 passwd 로 바꾼 비밀번호를 목록 맨 앞에 */
  handle('profiles:addPwFront', (id, entry) => store.addPwFront(id, entry));

  /* ---- 로그 실시간 보기 (tail -f) ---- */
  handle('tail:start', async (profileId, rawPath, opts) => {
    const prof = profileFor(profileId, opts && opts.override);
    const id = opts && opts.id ? opts.id : newId('l');
    const old = tails.get(id);
    if (old) old.stop();
    const t = new TailSession(id, prof, rawPath, opts || {}, send);
    tails.set(id, t);
    try { await t.start(sshCtx()); } catch (e) { tails.delete(id); throw e; }
    return { id, mode: t.mode, encoding: t.encoding };
  });
  handle('tail:stop', (id) => { const t = tails.get(id); if (t) { t.stop(); tails.delete(id); } });
  handle('fs:rawPath', (id, p) => getFs(id).toRaw(p));

  /* ---- 원격 파일 ---- */
  const getFs = (id) => {
    const f = fsSess.get(id);
    if (!f) throw new Error('파일 세션이 없습니다. 다시 연결하세요.');
    if (f.closed) throw new Error('연결이 끊어졌습니다. 다시 연결하세요.');
    return f;
  };
  /** termId: 같은 서버에 이미 열린 터미널. 있으면 그 연결을 같이 쓴다 (다시 로그인하지 않게) */
  handle('fs:open', async (profileId, override, termId) => {
    const prof = profileFor(profileId, override);
    const t = terms.get(termId), same = (k) => (t.profile[k] || '') === (prof[k] || '');
    const shared = t && !t.local && !t.closed && !t.released && ['id', 'host', 'port', 'username', 'protocol'].every(same) ? t.conn : null;
    const f = createRemoteFS(prof, { ...sshCtx(), shared });
    const id = newId('f');
    f.onAutoEncoding = (e) => send('fs:autoEncoding', id, e);
    const home = await f.open();
    f.onClose = () => { edits.onClosed(id); send('fs:closed', id); };
    fsSess.set(id, f);
    f.leftovers = leftovers;
    leftovers.clean(f, (p) => transfers.keeps(f, p)).catch(() => {}); // 끊겨서 남은 임시 파일
    edits.onOpened(id);
    let start = home;
    if (prof.remoteDir) {
      try { await f.list(prof.remoteDir); start = prof.remoteDir; } catch (_) {}
    }
    return { id, home, start, kind: f.kind, canChmod: f.canChmod, ...f.encInfo() };
  });
  handle('fs:list', (id, p) => getFs(id).list(p));
  handle('fs:mkdir', (id, p) => getFs(id).mkdir(p));
  handle('fs:createFile', (id, p) => getFs(id).createFile(p));
  handle('fs:canCopy', (id) => getFs(id).canCopy());
  handle('fs:chmod', (id, p, mode) => getFs(id).chmod(p, mode));
  /** 이전 버전 보관·되돌리기. fs:rename 과 fs:remove 도 여기서 (먼저 보관하고 나서 한다) */
  require('./backup-ipc').register({
    handle, send, backups, getFs,
    save: async (defaultPath) => { const r = await dialog.showSaveDialog(win, { title: '이전 버전을 내 PC 에 저장', defaultPath }); return r.canceled ? null : r.filePath || null; },
  });
  handle('fs:setEncoding', (id, e) => { const f = getFs(id); f.setEncoding(e); return f.encInfo(); });
  handle('fs:index', (id, dir) => getFs(id).index(dir));
  handle('fs:recent', (id, dir, opts) => getFs(id).recent(dir, opts));
  /** 폴더 비교 (읽기만). token 으로 진행 상황을 보내고 멈춘다 */
  const syncStop = new Set();
  const syncTell = (token) => { let last = 0; return (p) => { if (Date.now() - last < 150) return; last = Date.now(); send('sync:progress', token, p); }; };
  handle('sync:compare', async (id, token, ldir, rdir, opts) => {
    const f = getFs(id);
    try { return await require('./sync').compare(f, ldir, rdir, opts, syncTell(token), () => syncStop.has(token) || !!f.closed); } finally { syncStop.delete(token); }
  });
  /** 내 PC 안에서 두 폴더 · 두 파일 비교 */
  handle('local:compareDirs', async (token, left, right, opts) => {
    try { return await require('./localcompare').folders(left, right, opts, syncTell(token), () => syncStop.has(token)); } finally { syncStop.delete(token); }
  });
  handle('local:compareFiles', async (token, a, b) => {
    try { return await require('./localcompare').files(a, b, () => syncStop.has(token)); } finally { syncStop.delete(token); }
  });
  /** 내 PC 파일과 서버 파일의 내용 */
  handle('fs:compareFile', async (token, id, local, remote) => {
    const f = getFs(id);
    try { return await require('./localcompare').withServer(f, local, remote, () => syncStop.has(token) || !!f.closed); } finally { syncStop.delete(token); }
  });
  handle('sync:cancel', (token) => { syncStop.add(token); });
  /** 미리보기: 앞부분만 읽어 base64 로 */
  const headMax = (m) => Math.max(1024, Math.min(parseInt(m, 10) || 1024 * 1024, 20 * 1024 * 1024));
  handle('fs:readHead', async (id, p, max) => {
    max = headMax(max);
    const r = await getFs(id).readHead(p, max);
    return { data: r.buf.toString('base64'), size: r.size, truncated: r.size == null ? r.buf.length >= max : r.size > r.buf.length };
  });
  handle('fs:grep', (id, dir, opts) => getFs(id).grep(dir, opts));
  handle('local:grep', (dir, opts) => {
    if (!opts || !opts.pattern) throw new Error('검색어를 입력하세요.');
    if (opts.regex) { try { new RegExp(opts.pattern); } catch (e) { throw new Error('정규식 오류: ' + e.message); } }
    return require('./search').localGrep(dir, opts);
  });
  handle('local:readHead', async (p, max) => {
    max = headMax(max);
    const st = await fs.promises.stat(p);
    const fh = await fs.promises.open(p, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, max));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return { data: buf.subarray(0, bytesRead).toString('base64'), size: st.size, truncated: st.size > bytesRead };
    } finally { await fh.close(); }
  });
  handle('fs:compact', (id, dirs) => getFs(id).compact(dirs));
  handle('local:index', (dir) => localfs.index(dir));
  handle('local:compact', (dirs) => localfs.compact(dirs));
  handle('fs:close', (id) => {
    const f = fsSess.get(id);
    transfers.cancelSession(id);
    if (f) { fsSess.delete(id); f.close(); }
    edits.onClosed(id);
  });

  /** 원격 파일 열기/편집: 임시 폴더로 받아 기본 프로그램으로 열고, 저장하면 자동 업로드 (editor.js) */
  handle('fs:edit', async (id, remotePath, mtime, convert, how, force) => {
    getFs(id);
    const r = await edits.open(id, remotePath, mtime, convert, force);
    if (!r.unsent) await opener.openWith(r.local, how);
    return r;
  });
  registerTextEditor({ handle, edits, send, getFs });
  registerEditRun({ handle, getFs, send });
  /** 실행 중인 스크립트: 파일 연결이 없으면(터미널만 연 탭) 터미널의 연결로 */
  const termShells = new WeakMap();
  const getShell = (id) => {
    const t = terms.get(id);
    if (!t) { const f = getFs(id); if (!f._sh) throw new Error('SSH 로 접속한 서버에서만 볼 수 있습니다.'); return f; }
    if (t.local || t.closed || !t.conn) throw new Error('서버에 연결되어 있지 않습니다.');
    if (!termShells.has(t.conn)) { const f = createRemoteFS(t.profile, sshCtx()); f.conn = t.conn; termShells.set(t.conn, f); }
    return termShells.get(t.conn);
  };
  archives = registerArchive({ handle, send, getFs });
  registerProcs({ handle, getShell });
  registerDrafts({ handle, getStore: () => drafts });
  handle('edit:answer', (id, yes) => { const r = editAsks.get(id); if (r) { editAsks.delete(id); r(!!yes); } });
  handle('edit:affected', (id, profile) => edits.affected(id, profile));

  /* ---- 로컬 파일 ---- */
  const watch = new LocalWatch({ list: localfs.list, mtime: async (d) => (await fs.promises.stat(d)).mtimeMs, tell: (dir, list) => send('local:changed', dir, list) });
  handle('local:home', () => localfs.home());
  /** 처음 여는 내 PC 폴더: 받은 파일이 쌓여도 되는 다운로드 폴더. 사용자 폴더는 시스템 폴더가 많아 헷갈린다 */
  handle('local:start', () => {
    try { const p = app.getPath('downloads'); if (fs.existsSync(p)) return p; } catch (_) {}
    return localfs.home();
  });
  handle('local:list', (p) => localfs.list(p));
  handle('local:watch', (dirs, again) => watch.set(dirs, again));
  handle('local:parent', (p) => localfs.parent(p));
  handle('local:mkdir', (p) => fs.promises.mkdir(p));
  handle('local:rename', (a, b, over) => localfs.rename(a, b, over));
  handle('local:trash', async (paths) => { for (const p of paths) await shell.trashItem(p); });
  handle('local:open', (p, how) => opener.openWith(p, how));
  handle('local:createFile', (p) => fs.promises.writeFile(p, '', { flag: 'wx' }));
  handle('open:editors', () => opener.detectEditors());
  handle('open:pickProgram', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '열 프로그램 선택', properties: ['openFile'],
      defaultPath: process.platform === 'win32' ? process.env.ProgramFiles : process.platform === 'darwin' ? '/Applications' : '/usr/bin',
      filters: process.platform === 'win32' ? [{ name: '프로그램', extensions: ['exe'] }, { name: '모든 파일', extensions: ['*'] }] : [],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('local:reveal', (p) => shell.showItemInFolder(p));
  handle('local:exists', (p) => fs.existsSync(p));
  // 네트워크 공유 폴더
  handle('local:netUses', () => localfs.netUses());
  handle('local:connectShare', (o) => localfs.connectShare(o));
  handle('local:isNetwork', (p) => localfs.isNetworkFresh(p));
  handle('local:hasBin', (p) => localfs.hasBin(p));
  handle('local:rmPermanent', (paths) => localfs.removePermanent(paths));
  handle('local:places', () => {
    const out = [];
    for (const [k, label, icon] of [['desktop', '바탕 화면', '🖥'], ['documents', '문서', '📄'], ['downloads', '다운로드', '⬇'], ['pictures', '사진', '🖼'], ['videos', '동영상', '🎞'], ['music', '음악', '🎵'], ['home', '내 폴더', '🏠']]) {
      try { const p = app.getPath(k); if (p && fs.existsSync(p)) out.push({ label, icon, path: p }); } catch (_) {}
    }
    return out;
  });
  handle('local:statMany', async (paths) => {
    const out = [];
    for (const p of paths) {
      try {
        const st = await fs.promises.stat(p);
        out.push({ path: p, name: path.basename(p), isDir: st.isDirectory(), size: st.size, mtime: st.mtimeMs });
      } catch (_) {}
    }
    return out;
  });

  /* ---- 클립보드 ---- */
  handle('clip:read', () => clipboard.readText());
  handle('clip:write', (t) => clipboard.writeText(String(t || '')));

  /* ---- 전송 ---- */
  handle('xfer:enqueue', (opts) => {
    // 서버 간 전송: 보내는 쪽 세션(srcSessId)에서 읽어 받는 쪽(sessId)에 바로 쓴다
    if (opts.direction === 'relay') return transfers.enqueue(getFs(opts.sessId), { ...opts, srcFs: getFs(opts.srcSessId) });
    return transfers.enqueue(getFs(opts.sessId), opts);
  });
  handle('xfer:cancel', (jid) => transfers.cancel(jid));
  handle('xfer:retry', (jid, sessId, opts) => transfers.retry(jid, sessId ? getFs(sessId) : null, sessId, (sid) => getFs(sid), opts));
  handle('xfer:dropPart', (jid, sessId) => transfers.dropPart(jid, sessId ? getFs(sessId) : null));
  handle('xfer:local', (opts) => transfers.enqueueLocal(opts));
  handle('xfer:undo', (ids) => transfers.undo(ids));
  handle('xfer:clear', () => transfers.clearFinished());
  handle('xfer:policy', (p) => transfers.setPolicy(p));
  handle('xfer:answer', (askId, resp) => transfers.answer(askId, resp));
  handle('xfer:list', () => transfers.list());

  /* ---- 스크립트 ---- */
  handle('scripts:list', () => scriptStore.list());
  handle('scripts:save', (sc) => { const r = scriptStore.save(sc); scheduler.refresh(); return r; });
  handle('scripts:delete', (id) => { scriptStore.remove(id); scheduler.refresh(); });

  /* ---- 예약 실행 ---- */
  handle('schedule:next', () => scheduler.nextMap());
  handle('schedule:history', (scriptId, limit) => scheduler.history(scriptId, limit));
  handle('schedule:clear', (scriptId) => scheduler.clearHistory(scriptId));
  handle('schedule:runNow', async (scriptId) => {
    const sc = scriptStore.list().find((x) => x.id === scriptId);
    if (!sc) throw new Error('스크립트가 없습니다.');
    return scheduler.summary(await scheduler.run(sc, 'manual'));
  });

  /** 열린 터미널에서 원격 자동화 스크립트 실행 */
  handle('term:runScript', async (termId, script, runId) => {
    const t = terms.get(termId);
    const ready = () => {
      if (!t) throw new Error('터미널이 없습니다.');
      if (t.closed) throw new Error('터미널 연결이 끊어졌습니다.');
      if (t.automation) throw new Error('이미 스크립트가 실행 중입니다.');
    };
    ready();
    needAnswers(script);
    await deploys.check(script, [t.profile], { built: !!runId }); // 문법과 올릴 내 PC 파일을 먼저 확인
    ready(); // 확인하는 사이에 끊겼을 수 있음
    const resolve = makeResolver({ profile: t.profile, password: t.password, store, answers: script.answers });
    const status = (state, info) => send('script:status', termId, { state, ...info });
    const dep = deploys.target({ script, runId, profile: t.profile, session: t, resolve, trigger: 'terminal', ctx: sshCtx() }); // 배포 단계가 없으면 null
    const auto = new Automation(t, script, resolve, dep ? dep.report(status) : status, dep);
    t.runAutomation(auto).catch((e) => send('script:status', termId, { state: 'error', message: e.message }));
    return true;
  });
  handle('term:stopScript', (termId) => { const t = terms.get(termId); if (t) t.stopAutomation(); });

  /* ---- 배포 도우미 (배포 단계가 든 서버 자동화 스크립트) ---- */
  const profilesOf = (pids) => (pids || []).map((id) => store.getFull(id));
  handle('deploy:check', (script, pids) => deploys.check(script, profilesOf(pids)));
  handle('deploy:begin', (script, pids) => deploys.view(deploys.begin({ script, profiles: profilesOf(pids), trigger: 'window' })));
  handle('deploy:prepare', (runId, script, pids) => deploys.prepare(deploys.get(runId), script, profilesOf(pids)));
  handle('deploy:stopLocal', (runId) => deploys.stopLocal(runId));
  handle('deploy:fail', (runId, pid, message) => deploys.fail(runId, pid, message));
  handle('deploy:finish', (runId) => deploys.finish(runId));
  handle('deploy:list', (scriptId) => deploys.list(scriptId));
  handle('scripts:asks', (script) => asksOf(script));
  handle('deploy:example', (kind) => ({ build: BUILD_EXAMPLE, sql: SQL_EXAMPLE })[kind] || DEPLOY_EXAMPLE);
  handle('deploy:plan', (runId, pids, overrides) => deploys.plan(runId, pids, overrides));
  handle('deploy:rollback', (planId, picks) => deploys.rollback(planId, picks));

  /** 로컬 스크립트 실행 */
  handle('local:run', (runId, script, profileId) => {
    let profile = null, password = '';
    if (profileId) {
      profile = store.getFull(profileId);
      password = (profile.candidates[0] && profile.candidates[0].password) || profile.password || '';
    }
    const run = new LocalRun(runId, script, {
      profile, password, store,
      onData: (text) => send('local:data', runId, text),
      onInfo: (msg) => send('local:info', runId, msg),
      onExit: (code) => { localRuns.delete(runId); send('local:exit', runId, code); },
    });
    run.start();
    localRuns.set(runId, run);
    return true;
  });
  ipcMain.on('local:input', (_e, runId, text) => { const r = localRuns.get(runId); if (r) r.input(text); });
  handle('local:stop', (runId) => { const r = localRuns.get(runId); if (r) r.stop(); });

  /* ---- 일괄 명령 ---- */
  handle('batch:run', async (runId, profileIds, command, timeoutSec) => {
    const ctx = sshCtx();
    return Promise.all(profileIds.map(async (pid) => { // 반환: 서버마다 성공했는지
      let prof;
      try {
        prof = store.getFull(pid);
        send('batch:result', runId, pid, { status: 'running' });
        const r = await execOnce(prof, ctx, command, (timeoutSec || 120) * 1000);
        send('batch:result', runId, pid, { status: 'done', ...r });
        return r.code === 0;
      } catch (e) {
        send('batch:result', runId, pid, { status: 'error', error: withHint(e.message) });
        return false;
      }
    }));
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  if (process.platform === 'win32') app.setAppUserModelId('local.remote-manager'); // Windows 알림 표시용
  // 맥에서 Finder 로 켜면 PATH 에 Homebrew 가 없어 스크립트의 python3 등을 못 찾는다
  if (process.platform === 'darwin') process.env.PATH = [...new Set([...(process.env.PATH || '').split(':'), '/opt/homebrew/bin', '/usr/local/bin'])].filter(Boolean).join(':');
  app.whenReady().then(() => {
    store = new ProfileStore();
    rotate = new PwRotate({ store, connect: (p) => connectSSH(p, { ...sshCtx(), askPwChange: null }) });
    knownHosts = new KnownHosts(path.join(app.getPath('userData'), 'known_hosts.json'));
    backups = new BackupStore({ dir: path.join(app.getPath('userData'), 'backups'), seal: (s) => store.seal(s), unseal: (s) => store.unseal(s) });
    drafts = new DraftStore({ dir: path.join(app.getPath('userData'), 'drafts'), seal: (s) => store.seal(s), unseal: (s) => store.unseal(s) });
    leftovers = new Leftovers(path.join(app.getPath('userData'), 'leftovers.json'));
    transfers = new TransferManager((ch, x) => { send(ch, x); if (ch === 'xfer:update') taskbar.update(x); }, { backups, leftovers, bin: { move: (p) => shell.trashItem(p), has: localfs.hasBin } });
    leftovers.clean(require('./leftovers').PC).catch(() => {}); // 지난번에 받다가 꺼져 남은 것
    edits.backups = backups;
    const prune = () => { try { backups.prune(); } catch (_) {} };
    prune();
    setInterval(prune, 6 * 60 * 60 * 1000).unref();
    scriptStore = new ScriptStore(path.join(app.getPath('userData'), 'scripts.json'));
    deploys = new DeployRuns({ dir: path.join(app.getPath('userData'), 'deploys'), backups, store, sshCtx, send });
    scheduler = new Scheduler({
      scriptStore, store, send, sshCtx, deploys,
      logFile: path.join(app.getPath('userData'), 'schedule-log.json'),
      notify,
    });
    scheduler.start();
    registerIpc();
    createWindow();
  });
  app.on('window-all-closed', async () => {
    if (archives) archives.cleanup(); // 만들다 만 압축 파일을 남기지 않는다
    if (transfers) transfers.sweepPc(true);
    if (scheduler) scheduler.stop();
    for (const r of localRuns.values()) r.stop();
    for (const t of terms.values()) t.close();
    for (const t of tails.values()) t.stop();
    edits.stopAll();
    for (const f of fsSess.values()) f.close();
    await require('./localterm').settled(); // 창은 이미 닫혔다
    app.quit();
  });
}
