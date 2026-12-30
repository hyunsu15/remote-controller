'use strict';
/**
 * 스크립트 기능
 *  1) 원격 터미널 자동화 : SSH 터미널에 명령을 차례로 입력하고, 비밀번호 프롬프트 등에 자동 응답
 *  2) 로컬 스크립트 실행 : .cmd/.bat/.ps1/.py/.js/.sh/.vbs 등을 실행, 출력 표시, 프롬프트 자동 응답,
 *                          RM_HOST / RM_USER / RM_PASSWORD 등 환경변수 제공
 * 비밀번호는 메인 프로세스 안에서만 치환되며 화면(렌더러)으로 전달되지 않는다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const enc = require('./encoding');
const { tempDir } = require('./localfs');
const { parseDeploy, isDeploy, isLocalAnswer, EXAMPLE, BUILD_EXAMPLE, SQL_EXAMPLE } = require('./deploysteps');

const WIN = process.platform === 'win32';
const DEFAULT_INTERP = WIN ? 'cmd' : 'bash';

/* ---------------- 저장소 ---------------- */
class ScriptStore {
  constructor(file) {
    this.file = file;
    try { this.items = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { this.items = null; }
    if (!Array.isArray(this.items)) this.items = defaultScripts();
  }
  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2), 'utf8');
  }
  list() { return this.items; }
  save(s) {
    let it = s.id ? this.items.find((x) => x.id === s.id) : null;
    if (!it) { it = { id: crypto.randomUUID(), createdAt: Date.now() }; this.items.push(it); }
    if (s.schedule) {
      // 예약 시각을 바꾸면 기준 시각을 새로, 그대로면 마지막 실행 기록 유지
      const o = it.schedule || {};
      // 한 번 실행하고 꺼진 예약: 시각이 그대로면 (열어 둔 화면에서 다시 저장해도) 다시 켜지 않는다
      if (s.schedule.enabled && s.schedule.type === 'once' && o.type === 'once' && !o.enabled && o.lastRun && o.at === s.schedule.at) s = { ...s, schedule: { ...s.schedule, enabled: false } };
      const key = (x) => JSON.stringify(x.type === 'once' ? [!!x.enabled, x.type, x.at] : [!!x.enabled, x.type, x.time, x.days, x.every, x.at]);
      s = key(o) !== key(s.schedule)
        ? { ...s, schedule: { ...s.schedule, since: Date.now(), lastRun: undefined, lastSkipped: undefined } }
        : { ...s, schedule: { ...s.schedule, since: o.since, lastRun: o.lastRun, lastSkipped: o.lastSkipped } };
    }
    Object.assign(it, s, { id: it.id, updatedAt: Date.now() });
    this.persist();
    return it;
  }
  remove(id) { this.items = this.items.filter((x) => x.id !== id); this.persist(); }

  /* ---- 내보내기 / 가져오기 ---- */
  /**
   * 스크립트 묶음(.json) 내보내기. 대상 프로파일은 다른 PC에서도 찾을 수 있게 서버 정보로 바꿔 저장.
   * profiles: 현재 프로파일 목록(공개 정보)
   */
  exportTo(file, ids, profiles) {
    const ref = (pid) => {
      const p = (profiles || []).find((x) => x.id === pid);
      return p ? { name: p.name, protocol: p.protocol || 'ssh', host: p.host, port: p.port, username: p.username || '', ...(p.bucket && { bucket: p.bucket }), ...(p.basePath && { basePath: p.basePath }) } : null;
    };
    const sel = Array.isArray(ids) && ids.length ? this.items.filter((x) => ids.includes(x.id)) : this.items;
    if (!sel.length) throw new Error('내보낼 스크립트가 없습니다.');
    const out = {
      app: 'RemoteManager', kind: 'scripts', version: 1, exportedAt: new Date().toISOString(),
      scripts: sel.map((sc) => {
        const { id, createdAt, updatedAt, targets, target, ...rest } = sc;
        const o = { ...rest };
        if (o.schedule) { const { lastRun, since, lastSkipped, ...sch } = o.schedule; o.schedule = sch; }
        if (Array.isArray(targets)) o.targetRefs = targets.map(ref).filter(Boolean);
        if (target) o.targetRef = ref(target);
        return o;
      }),
    };
    fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
    return out.scripts.length;
  }

  /** 가져오기 전 미리보기. .json 묶음 또는 스크립트 파일 하나(.cmd .ps1 .py …) */
  peekImport(file) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.json') {
      let data;
      try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { throw new Error('JSON 파일을 읽을 수 없습니다.'); }
      if (data && Array.isArray(data.profiles)) throw new Error('서버 목록 파일입니다. 왼쪽 위 ⋯ → "내보낸 파일(.json)에서 가져오기"를 쓰세요.');
      if (!data || !Array.isArray(data.scripts)) throw new Error('올바른 스크립트 파일이 아닙니다.');
      return {
        file, type: 'bundle',
        items: data.scripts.map((sc, idx) => ({ idx, name: sc.name || '(이름 없음)', kind: sc.kind === 'local' ? 'local' : 'remote', runsHere: /^\s*@local\s/im.test(sc.content || ''), dup: this.items.some((x) => x.name === sc.name) })),
      };
    }
    const st = fs.statSync(file);
    if (st.size > 2 * 1024 * 1024) throw new Error('스크립트 파일이 너무 큽니다 (2MB 초과).');
    const interp = EXT_INTERP[ext] || null;
    const name = path.basename(file);
    return { file, type: 'raw', interp, items: [{ idx: 0, name, kind: interp ? 'local' : 'remote', dup: this.items.some((x) => x.name === name) }] };
  }

  /**
   * 가져오기. 같은 이름이 있으면 이름 뒤에 (2), (3)… 을 붙여 새로 추가.
   * opts.kind: 스크립트 파일 하나를 가져올 때 'local' | 'remote', opts.indices: 묶음에서 고른 항목
   */
  importFrom(file, opts = {}, profiles = []) {
    const peek = this.peekImport(file);
    const uniq = (name) => {
      let n = name || '(이름 없음)', k = 2;
      while (this.items.some((x) => x.name === n)) n = `${name} (${k++})`;
      return n;
    };
    const match = (r) => {
      if (!r) return null;
      const same = profiles.find((p) => (p.protocol || 'ssh') === (r.protocol || 'ssh') && p.host === r.host
        && String(p.port || '') === String(r.port || '') && (p.username || '') === (r.username || '')
        && (p.bucket || '') === (r.bucket || '') && (p.basePath || '') === (r.basePath || ''));
      return (same || profiles.find((p) => r.name && p.name === r.name) || {}).id || null;
    };
    const added = [];
    let unmatched = 0;
    if (peek.type === 'bundle') {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const pick = Array.isArray(opts.indices) ? new Set(opts.indices) : null;
      data.scripts.forEach((sc, idx) => {
        if (pick && !pick.has(idx)) return;
        const { targetRefs, targetRef, id, ...rest } = sc;
        const o = { ...rest, name: uniq(sc.name), kind: sc.kind === 'local' ? 'local' : 'remote' };
        if (o.schedule) o.schedule = { ...o.schedule, enabled: false }; // 가져온 예약은 꺼진 상태로 (확인 후 켜기)
        if (Array.isArray(targetRefs)) {
          o.targets = targetRefs.map(match).filter(Boolean);
          unmatched += targetRefs.length - o.targets.length;
        }
        if (targetRef) { o.target = match(targetRef) || ''; if (!o.target) unmatched++; }
        added.push(this.save(o).id);
      });
    } else {
      const buf = fs.readFileSync(file);
      const kind = opts.kind || peek.items[0].kind;
      const interp = peek.interp || DEFAULT_INTERP;
      const content = decodeScriptFile(buf);
      const o = { name: uniq(path.basename(file)), kind, useDefault: true, responders: [], content };
      if (kind === 'local') Object.assign(o, { interp, outEnc: '' });
      else o.targets = [];
      added.push(this.save(o).id);
    }
    return { count: added.length, ids: added, unmatched };
  }

  /** 스크립트 내용을 원래 형식의 파일로 저장 (cmd 는 CP949, ps1 은 UTF-8 BOM …) */
  saveRaw(id, file) {
    const sc = this.items.find((x) => x.id === id);
    if (!sc) throw new Error('스크립트가 없습니다.');
    const info = sc.kind === 'local' ? INTERP[sc.interp && sc.interp !== 'auto' ? sc.interp : DEFAULT_INTERP] : null;
    let body = String(sc.content || '');
    let buf;
    if (!info) buf = Buffer.from(body.replace(/\r?\n/g, '\r\n'), 'utf8');
    else {
      if (info.ext === '.cmd' || info.ext === '.vbs') body = body.replace(/\r?\n/g, '\r\n');
      if (info.ext === '.sh') body = body.replace(/\r\n/g, '\n');
      buf = info.fileEnc === 'utf8bom' ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]) : enc.encode(body, info.fileEnc);
    }
    fs.writeFileSync(file, buf);
    return file;
  }

  rawExt(id) {
    const sc = this.items.find((x) => x.id === id);
    if (!sc || sc.kind !== 'local') return '.txt';
    return (INTERP[sc.interp && sc.interp !== 'auto' ? sc.interp : DEFAULT_INTERP] || { ext: '.txt' }).ext;
  }
}

/** 스크립트 파일 글자 해석: BOM/UTF-8 이면 UTF-8, 아니면 CP949(한글 Windows 메모장 ANSI) */
function decodeScriptFile(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  const u = buf.toString('utf8');
  if (!u.includes('\ufffd')) return u;
  return enc.decode(buf, 'cp949');
}

function defaultScripts() {
  return [
    {
      id: crypto.randomUUID(), name: '예제) 서버 상태 보기', kind: 'remote', useDefault: true,
      content: [
        '# 아래에서 대상 서버를 고르고 실행하면 한 줄씩 차례로 입력됩니다. (# 으로 시작하는 줄은 설명)',
        'uptime',
        'df -h',
        'free -m',
      ].join('\n'),
      responders: [],
    },
    {
      id: crypto.randomUUID(), name: '예제) su 로 계정 전환 후 명령', kind: 'remote', useDefault: true,
      content: [
        '# 줄마다 하나씩 터미널에 입력합니다. "#" 은 주석.',
        '# 비밀번호 프롬프트(Password:, 암호:)가 나오면 {password} 가 자동 입력됩니다.',
        '# @expect 패턴 => 응답   : 출력에 패턴이 나오면 응답을 입력',
        '# @wait 패턴             : 출력에 패턴이 나올 때까지 기다림',
        '# @send 텍스트 / @type 텍스트(엔터 없이) / @sleep 초 / @timeout 초 / @key ctrl-c',
        '# 치환: {password} {pw:목록이름} {user} {host} {port}',
        '',
        '@expect (?i)password for .*: => {password}',
        'su - root',
        'whoami',
        'df -h',
        'exit',
      ].join('\n'),
      responders: [],
    },
    { id: crypto.randomUUID(), ...EXAMPLE }, // 배포 단계 예제
    { id: crypto.randomUUID(), ...BUILD_EXAMPLE },
    { id: crypto.randomUUID(), ...SQL_EXAMPLE },
    !WIN ? {
      id: crypto.randomUUID(), name: '예제) 내 PC 의 bash 에서 비밀번호 받기', kind: 'local', useDefault: true, interp: 'bash',
      content: [
        '# RM_HOST / RM_PORT / RM_USER / RM_PASSWORD 환경변수를 쓸 수 있습니다.',
        'echo "대상 서버: $RM_USER@$RM_HOST:$RM_PORT"',
        'printf "Password: "; read -r PW',
        'if [ "$PW" = "$RM_PASSWORD" ]; then echo "비밀번호 자동 입력 성공"; else echo "비밀번호 불일치"; fi',
      ].join('\n'),
      responders: [],
    } : {
      id: crypto.randomUUID(), name: '예제) 내 PC 의 cmd 에서 비밀번호 받기', kind: 'local', useDefault: true,
      interp: 'cmd', outEnc: 'cp949',
      content: [
        '@echo off',
        'rem RM_HOST / RM_PORT / RM_USER / RM_PASSWORD 환경변수를 쓸 수 있습니다.',
        'echo 대상 서버: %RM_USER%@%RM_HOST%:%RM_PORT%',
        'set /p PW=Password: ',
        'if "%PW%"=="%RM_PASSWORD%" (echo 비밀번호 자동 입력 성공) else (echo 비밀번호 불일치)',
      ].join('\r\n'),
      responders: [],
    },
  ];
}

/* ---------------- 치환 ---------------- */
/**
 * {password} {pw:라벨} {user} {host} {port}
 * {pw:라벨} 은 대상 프로파일의 비밀번호 목록에서 이름으로 찾는다. ({vault:라벨} 도 같은 뜻으로 허용)
 * {ask:이름} 은 실행할 때 사용자가 입력한 값 (answers). 저장하지 않는다
 */
function makeResolver({ profile, password, store, answers }) {
  const byLabel = (label) => {
    const c = profile && Array.isArray(profile.candidates) ? profile.candidates.find((x) => x.label === label) : null;
    return c ? c.password : null;
  };
  return (s) => String(s || '').replace(/\{(password|user|host|port|(?:pw|vault|ask):[^}]+)\}/g, (m, k) => {
    if (k === 'password') return password || '';
    if (k === 'user') return (profile && profile.username) || '';
    if (k === 'host') return (profile && profile.host) || '';
    if (k === 'port') return String((profile && profile.port) || '');
    if (k.startsWith('ask:')) { const v = (answers || {})[k.slice(4).trim()]; return v == null ? m : v; }
    if (/^(pw|vault):/.test(k)) { const v = byLabel(k.slice(k.indexOf(':') + 1).trim()); return v == null ? m : v; }
    return m;
  });
}

/** 실행할 때 물어볼 것들의 이름 ({ask:이름}, 겹치면 한 번만) */
function asksOf(script) {
  const text = [...String(script.content || '').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)), ...(script.responders || []).map((r) => (r && r.response) || '')].join('\n');
  return [...new Set([...text.matchAll(/\{ask:([^}]+)\}/g)].map((m) => m[1].trim()))];
}

/** 물어본 값이 다 있는지. 없으면 {ask:…} 글자가 그대로 입력되므로 시작하지 않는다 */
function needAnswers(script, why = '') {
  const no = asksOf(script).filter((k) => !(script.answers && script.answers[k]));
  if (no.length) throw new Error(`실행할 때 입력해야 하는 값이 있습니다: ${no.join(', ')}${why}`);
}

/* ---------------- 자동 응답 ---------------- */
const DEFAULT_PW_RE = /(password|passphrase|passwd|암호|비밀번호|패스워드)[^\r\n]{0,60}[:：]\s*$/i;

function toRegex(pat) {
  let p = String(pat || '');
  let flags = '';
  if (p.startsWith('(?i)')) { p = p.slice(4); flags = 'i'; }
  try { return new RegExp(p, flags); }
  catch (_) { return new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags); }
}

class Responder {
  /** rules: [{pattern, response}], useDefault: 비밀번호 프롬프트 기본 응답 */
  constructor(rules, useDefault, resolve, report) {
    this.rules = (rules || []).filter((r) => r && r.pattern).map((r) => ({ re: toRegex(r.pattern), response: r.response || '', label: r.pattern }));
    if (useDefault) this.rules.push({ re: DEFAULT_PW_RE, response: '{password}', label: '비밀번호 프롬프트', secret: true });
    this.resolve = resolve;
    this.report = report || (() => {});
    this.repeat = new Map();
    this.disabled = false;
  }
  add(pattern, response) { this.rules.unshift({ re: toRegex(pattern), response, label: pattern }); }
  /** tail 에 매칭되면 응답 문자열(엔터 포함) 반환 */
  check(tail) {
    if (this.disabled) return null;
    const lastLines = tail.slice(-400);
    for (const r of this.rules) {
      if (r.re.test(lastLines)) {
        const n = (this.repeat.get(r.label) || 0) + 1;
        this.repeat.set(r.label, n);
        if (n > 3) {
          this.disabled = true;
          this.report(`같은 프롬프트("${r.label}")가 계속 반복되어 자동 응답을 멈췄습니다. 비밀번호가 틀렸을 수 있습니다.`);
          return null;
        }
        this.report(`자동 응답: ${r.label}`);
        return this.resolve(r.response) + '\r';
      }
    }
    return null;
  }
  /** 명령 입력 등 정상 진행 시 반복 카운터 초기화 */
  progress() { this.repeat.clear(); }
}

/* ---------------- 원격 터미널 자동화 ---------------- */
const PROMPT_RE = /[$#>%][ \t]*$/;

function parseSteps(content) {
  const steps = [];
  String(content || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || /^\s*#/.test(line)) return;
    const m = /^\s*@(\w+)\s*(.*)$/.exec(line);
    if (m) {
      const cmd = m[1].toLowerCase();
      const arg = m[2];
      if (cmd === 'expect') {
        const k = arg.indexOf('=>');
        if (k < 0) throw new Error(`${i + 1}번째 줄: @expect 패턴 => 응답 형식이어야 합니다.`);
        steps.push({ t: 'expect', pattern: arg.slice(0, k).trim(), response: arg.slice(k + 2).trim(), line: i + 1 });
      } else if (['wait', 'send', 'type', 'sleep', 'timeout', 'key', 'echo', 'prompt', 'idle'].includes(cmd)) {
        steps.push({ t: cmd, arg, line: i + 1 });
      } else {
        const dep = parseDeploy(cmd, arg, i + 1); // @local @upload @backup @check @log
        if (!dep) throw new Error(`${i + 1}번째 줄: 알 수 없는 명령 @${cmd}`);
        steps.push(dep);
      }
    } else {
      steps.push({ t: 'cmd', arg: line, line: i + 1 });
    }
  });
  return steps;
}

const KEYS = { 'ctrl-c': '\x03', 'ctrl-d': '\x04', 'ctrl-z': '\x1a', 'ctrl-l': '\x0c', enter: '\r', tab: '\t', esc: '\x1b', 'ctrl-u': '\x15' };

class Automation {
  /**
   * @param session TerminalSession (write(str) 를 가짐)
   * @param script  {content, responders, useDefault}
   * @param deploy  배포 단계를 맡는 DeployTarget (deploy.js). 배포 단계가 없으면 없어도 된다
   */
  constructor(session, script, resolve, report, deploy) {
    this.session = session;
    this.steps = parseSteps(script.content);
    this.deploy = deploy || null;
    if (!deploy && isDeploy(this.steps)) throw new Error('여기서는 배포 단계(@upload 등)를 실행할 수 없습니다.');
    this.resolve = resolve;
    this.report = report; // (state, info)
    this.responder = new Responder(script.responders, script.useDefault !== false, resolve, (m) => this.report('info', { message: m }));
    this.tail = '';
    this.lastData = Date.now();
    this.timeoutMs = 120000;
    this.idleMs = script.idleMs || 400; // 테스트는 짧게 준다 (스크립트에서는 @idle)
    this.promptRe = PROMPT_RE;
    this.failStop = !!script.failStop; // 명령의 종료 코드가 0 이 아니면 실패로 보고 멈춘다
    this.stopped = false;
    this.waiters = [];
  }

  feed(text) {
    this.lastData = Date.now();
    this.tail = (this.tail + text).slice(-4000);
    const resp = this.responder.check(stripAnsi(this.tail));
    if (resp != null) {
      this.tail = '';
      setTimeout(() => this.session.write(resp), 80);
    }
    for (const w of this.waiters.slice()) w();
  }

  send(s) {
    this.tail = '';
    this.session.write(s);
  }

  /** cond() 가 참이 될 때까지 대기 (출력이 올 때마다/주기적으로 확인) */
  waitFor(cond, timeoutMs, what) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const check = () => {
        if (this.stopped) { cleanup(); return reject(new Error('stopped')); }
        if (cond()) { cleanup(); return resolve(); }
        if (Date.now() - t0 > timeoutMs) { cleanup(); return reject(new Error(`${Math.round(timeoutMs / 1000)}초 동안 ${what}을(를) 기다렸지만 나타나지 않았습니다.`)); }
      };
      const iv = setInterval(check, 100);
      const cleanup = () => { clearInterval(iv); this.waiters = this.waiters.filter((w) => w !== check); };
      this.waiters.push(check);
      check();
    });
  }

  /** 셸 프롬프트가 나타나고 잠시 조용해질 때까지 */
  waitPrompt(timeoutMs) {
    return this.waitFor(() => Date.now() - this.lastData >= this.idleMs && this.promptRe.test(stripAnsi(this.tail).replace(/\r/g, '')), timeoutMs, '셸 프롬프트');
  }

  /** 방금 명령의 종료 코드. 셸이 아닌 곳(sqlplus 등, 프롬프트가 > 로 끝남)이나 답을 알아볼 수 없으면 그냥 지나간다 */
  async exitCode(s) {
    const end = (/([$#%>])[ \t]*$/.exec(stripAnsi(this.tail).replace(/\r/g, '')) || [])[1];
    if (!end || end === '>') return;
    this.send(` echo "rm-exit:"${end === '%' ? '$status' : '$?'}\r`); // 입력한 줄에는 따옴표가 있어 답과 섞이지 않는다
    await sleep(100);
    await this.waitPrompt(Math.min(15000, this.timeoutMs));
    const m = /rm-exit:(\d+)/.exec(stripAnsi(this.tail));
    if (!m) this.report('info', { message: '종료 코드를 확인하지 못했습니다: ' + describe(s) });
    else if (m[1] !== '0') throw new Error(`명령이 실패했습니다 (종료 코드 ${m[1]}): ${describe(s)}`);
  }

  async run() {
    const total = this.steps.length;
    let end;
    this.report('running', { step: 0, total, message: '셸 준비 대기 중' });
    try {
      if (this.deploy) await this.deploy.begin(this);
      // 접속 직후 프롬프트 대기 (못 찾아도 진행)
      try { await this.waitPrompt(15000); } catch (e) { if (this.stopped) throw e; }
      for (let i = 0; i < total; i++) {
        if (this.stopped) throw new Error('stopped');
        const s = this.steps[i];
        this.report('running', { step: i + 1, total, message: describe(s) });
        if (this.deploy) await this.deploy.before(i);
        switch (s.t) {
          case 'cmd':
            this.responder.progress();
            this.send(this.resolve(s.arg) + '\r');
            await sleep(150);
            await this.waitPrompt(this.timeoutMs);
            if (this.failStop) await this.exitCode(s);
            break;
          case 'send': this.send(this.resolve(s.arg) + '\r'); await sleep(200); break;
          case 'type': this.send(this.resolve(s.arg)); await sleep(100); break;
          case 'key': {
            const k = KEYS[s.arg.trim().toLowerCase()];
            if (!k) throw new Error(`${s.line}번째 줄: 알 수 없는 키 ${s.arg}`);
            this.send(k); await sleep(200); break;
          }
          case 'sleep': await sleep(Math.max(0, parseFloat(s.arg) || 1) * 1000); break;
          case 'timeout': this.timeoutMs = Math.max(1, parseFloat(s.arg) || 120) * 1000; break;
          case 'idle': this.idleMs = Math.max(50, parseFloat(s.arg) * 1000 || 400); break;
          case 'prompt': this.promptRe = toRegex(s.arg); break;
          case 'expect': if (!isLocalAnswer(this.steps, i)) this.responder.add(s.pattern, s.response); break;
          case 'echo': this.report('info', { message: this.resolve(s.arg).replace(/\{password\}/g, '') }); break;
          case 'wait': {
            const re = toRegex(s.arg);
            const startTail = this.tail;
            void startTail;
            await this.waitFor(() => re.test(stripAnsi(this.tail)), this.timeoutMs, `"${s.arg}"`);
            break;
          }
          default: if (this.deploy) await this.deploy.exec(s); break;
        }
      }
      end = ['done', { step: total, total, message: '완료' }];
    } catch (e) {
      end = this.stopped || e.message === 'stopped' ? ['stopped', { message: '중지됨' }] : ['error', { message: e.message }];
    }
    if (this.deploy) await this.deploy.end(); // 파일 연결까지 정리한 뒤에 끝났다고 알린다
    this.report(...end);
  }

  stop() {
    this.stopped = true;
    if (this.deploy) this.deploy.abort();
  }
}

function describe(s) {
  if (s.t === 'cmd') return s.arg.replace(/\{password\}/g, '****').slice(0, 80);
  if (s.t === 'send' || s.t === 'type') return '@' + s.t + ' ' + s.arg.replace(/\{password\}/g, '****').slice(0, 60);
  if (s.t === 'expect') return `@expect ${s.pattern}`;
  return '@' + s.t + ' ' + (s.arg || '').replace(/\{password\}/g, '****');
}

function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/\x1b[()][A-Z0-9]/g, '');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 로컬 스크립트 ---------------- */
const INTERP = {
  cmd: { ext: '.cmd', fileEnc: 'cp949', outEnc: 'cp949', label: 'CMD (.cmd/.bat)', win: true },
  powershell: { ext: '.ps1', fileEnc: 'utf8bom', outEnc: 'utf8', label: 'PowerShell (.ps1)', win: true },
  python: { ext: '.py', fileEnc: 'utf8', outEnc: 'utf8', label: 'Python (.py)' },
  node: { ext: '.js', fileEnc: 'utf8', outEnc: 'utf8', label: 'JavaScript (.js, 내장 Node)' },
  bash: { ext: '.sh', fileEnc: 'utf8', outEnc: 'utf8', label: WIN ? 'Bash (.sh, Git Bash/WSL)' : 'Bash (.sh)' },
  vbs: { ext: '.vbs', fileEnc: 'cp949', outEnc: 'cp949', label: 'VBScript (.vbs)', win: true },
};
const EXT_INTERP = { '.cmd': 'cmd', '.bat': 'cmd', '.ps1': 'powershell', '.py': 'python', '.pyw': 'python', '.js': 'node', '.mjs': 'node', '.sh': 'bash', '.vbs': 'vbs' };

function findBash() {
  if (!WIN) return 'bash';
  const cands = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe'),
  ];
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  return 'bash';
}

let pythonCmd = null;
function findPython() {
  if (pythonCmd) return pythonCmd;
  for (const c of WIN ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    try { const r = spawnSync(c, ['--version'], { windowsHide: true, timeout: 5000 }); if (r.status === 0) return (pythonCmd = c); } catch (_) {}
  }
  return (pythonCmd = WIN ? 'python' : 'python3');
}

/** 실행 명령 구성 */
function commandFor(interp, file) {
  switch (interp) {
    case 'cmd': return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/c', file] };
    case 'powershell': return { cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file] };
    case 'python': return { cmd: findPython(), args: ['-u', file] };
    case 'node': return { cmd: process.execPath, args: [file], env: { ELECTRON_RUN_AS_NODE: '1' } };
    case 'bash': return { cmd: findBash(), args: [WIN ? file.replace(/\\/g, '/') : file] };
    case 'vbs': return { cmd: 'cscript.exe', args: ['//nologo', file] };
    default: return { cmd: file, args: [] };
  }
}

class LocalRun {
  /**
   * script: {content, filePath, interp, cwd, outEnc, responders, useDefault, vaultEnv, args}
   * ctx: {profile, password, store, onData(text), onExit(code), onInfo(msg)}
   */
  constructor(id, script, ctx) {
    this.id = id;
    this.script = script;
    this.ctx = ctx;
    this.tmp = null;
  }

  start() {
    const s = this.script;
    let file = s.filePath && s.filePath.trim();
    let interp = s.interp && s.interp !== 'auto' ? s.interp : null;
    if (file) {
      if (!fs.existsSync(file)) throw new Error('스크립트 파일이 없습니다: ' + file);
      if (!interp) interp = EXT_INTERP[path.extname(file).toLowerCase()] || 'exe';
    }
    if (!WIN && INTERP[interp] && INTERP[interp].win) throw new Error(`${INTERP[interp].label} 스크립트는 Windows 에서만 실행할 수 있습니다.`);
    if (!file) {
      if (!interp) interp = DEFAULT_INTERP;
      const info = INTERP[interp];
      if (!info) throw new Error('알 수 없는 실행 방식: ' + interp);
      const dir = tempDir('scripts');
      file = path.join(dir, `run-${this.id}${info.ext}`);
      let body = String(s.content || '');
      if (interp === 'cmd' || interp === 'vbs') body = body.replace(/\r?\n/g, '\r\n');
      if (interp === 'bash') body = body.replace(/\r\n/g, '\n');
      if (interp === 'cmd') body = '@chcp 949 >nul\r\n' + body; // 파일을 CP949 로 쓰므로, 영문 윈도우 등 코드 페이지가 다른 곳에서도 한글이 깨지지 않게
      let buf;
      if (info.fileEnc === 'utf8bom') buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]);
      else buf = enc.encode(body, info.fileEnc);
      fs.writeFileSync(file, buf);
      this.tmp = file;
    }
    if (interp === 'powershell' && WIN) file = this.psWrapper(file);
    const c = commandFor(interp, file);
    const p = this.ctx.profile;
    const env = { ...process.env, ...(c.env || {}), PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' };
    if (!c.env || !c.env.ELECTRON_RUN_AS_NODE) delete env.ELECTRON_RUN_AS_NODE;
    if (p) {
      env.RM_HOST = p.host || ''; env.RM_PORT = String(p.port || ''); env.RM_USER = p.username || '';
      env.RM_PROTOCOL = p.protocol || 'ssh'; env.RM_PASSWORD = this.ctx.password || '';
    }
    if (s.vaultEnv && p && Array.isArray(p.candidates)) {
      p.candidates.forEach((v, i) => { env['RM_PW_' + (i + 1)] = v.password; env['RM_PW_' + (i + 1) + '_LABEL'] = v.label; });
    }
    this.outEnc = enc.norm(s.outEnc || (INTERP[interp] || {}).outEnc || 'utf8');
    this.decOut = enc.streamDecoder(this.outEnc);
    this.decErr = enc.streamDecoder(this.outEnc);
    const resolve = makeResolver({ profile: p, password: this.ctx.password, store: this.ctx.store });
    this.responder = new Responder(s.responders, s.useDefault !== false, resolve, (m) => this.ctx.onInfo(m));
    this.tail = '';
    const cwd = s.cwd && fs.existsSync(s.cwd) ? s.cwd : (s.filePath ? path.dirname(file) : os.homedir());
    const args = [...c.args, ...splitArgs(s.args || '')];
    // 있는 .bat/.cmd 파일도 CP949 로 보고 읽는다 → 명령 창의 코드 페이지를 맞춘다 (영문 윈도우에서 한글이 ?? 로 나옴)
    const run = interp === 'cmd' && !this.tmp && this.outEnc === enc.norm('cp949') ? ['/d', '/c', 'chcp', '949>nul', '&', ...args.slice(2)] : args;
    this.child = spawn(c.cmd, run, { cwd, env, windowsHide: true, detached: !WIN, stdio: ['pipe', 'pipe', 'pipe'] }); // detached: 그만두기에서 딸린 프로그램까지 끝내려고
    this.ctx.onInfo(`실행: ${path.basename(c.cmd)} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}  (출력 인코딩 ${this.outEnc.toUpperCase()})`);
    this.child.stdout.on('data', (d) => this.onOut(this.decOut.write(d)));
    this.child.stderr.on('data', (d) => this.onOut(this.decErr.write(d), true));
    this.child.on('error', (e) => { this.ctx.onInfo('실행 실패: ' + e.message + (e.code === 'ENOENT' ? ' (프로그램이 설치되어 있지 않거나 PATH 에 없습니다)' : '')); this.finish(-1); });
    this.child.on('close', (code) => this.finish(code));
  }

  /**
   * PowerShell 은 입력이 파이프일 때 Read-Host 프롬프트를 출력하지 않아 자동 응답이 불가능하다.
   * 프롬프트를 출력하는 Read-Host 로 바꿔 끼우고 입출력을 UTF-8 로 맞추는 래퍼를 만든다.
   */
  psWrapper(target) {
    const dir = tempDir('scripts');
    const w = path.join(dir, `wrap-${this.id}.ps1`);
    const body = [
      '$enc = New-Object System.Text.UTF8Encoding $false',
      '[Console]::OutputEncoding = $enc; [Console]::InputEncoding = $enc; $OutputEncoding = $enc',
      'function Read-Host {',
      '  param([Parameter(Position=0)][object]$Prompt, [switch]$AsSecureString, [switch]$MaskInput)',
      '  if ($Prompt) { [Console]::Out.Write("$Prompt" + \': \') }',
      '  [Console]::Out.Flush()',
      '  $l = [Console]::In.ReadLine()',
      '  if ($AsSecureString) { return (ConvertTo-SecureString $l -AsPlainText -Force) }',
      '  return $l',
      '}',
      `& '${target.replace(/'/g, "''")}' @args`,
      'exit $LASTEXITCODE',
    ].join('\r\n');
    fs.writeFileSync(w, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]));
    this.tmpWrap = w;
    return w;
  }

  onOut(text, isErr) {
    if (!text) return;
    this.ctx.onData(isErr ? `\x1b[91m${text}\x1b[0m` : text);
    this.tail = (this.tail + text).slice(-4000);
    const resp = this.responder.check(this.tail);
    if (resp != null) {
      this.tail = '';
      setTimeout(() => this.input(resp.replace(/\r$/, '\r\n'), true), 80);
    }
  }

  input(text, auto) {
    if (!this.child || this.child.exitCode != null) return;
    if (!auto) this.responder.progress();
    if (!WIN) text = text.replace(/\r\n?/g, '\n');
    try { this.child.stdin.write(enc.encode(text, this.outEnc)); } catch (_) {}
  }

  stop() {
    if (!this.child || this.child.exitCode != null) return;
    if (!WIN) { try { process.kill(-this.child.pid, 'SIGKILL'); } catch (_) { this.child.kill(); } return; }
    try { spawnSync('taskkill', ['/pid', String(this.child.pid), '/T', '/F'], { windowsHide: true }); } catch (_) { try { this.child.kill(); } catch (__) {} }
  }

  finish(code) {
    if (this.finished) return;
    this.finished = true;
    for (const t of [this.tmp, this.tmpWrap]) if (t) setTimeout(() => { try { fs.unlinkSync(t); } catch (_) {} }, 1000);
    this.ctx.onExit(code);
  }
}

function splitArgs(s) {
  const out = [];
  String(s).replace(/"([^"]*)"|(\S+)/g, (m, a, b) => { out.push(a != null ? a : b); });
  return out;
}

module.exports = { ScriptStore, Automation, LocalRun, Responder, makeResolver, asksOf, needAnswers, parseSteps, toRegex, INTERP, DEFAULT_INTERP, stripAnsi, findBash };
