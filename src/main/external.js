'use strict';
/**
 * 다른 프로그램(PuTTY · WinSCP · FileZilla)에 저장된 서버 목록 읽기. 읽기만 하고 원본은 바꾸지 않는다.
 *  - PuTTY    : 레지스트리 HKCU\Software\SimonTatham\PuTTY\Sessions
 *  - WinSCP   : 레지스트리 HKCU\Software\Martin Prikryl\WinSCP 2\Sessions, 또는 WinSCP.ini
 *  - FileZilla: %APPDATA%\FileZilla\sitemanager.xml
 * 결과 항목은 프로파일 모양(name, group, protocol, host, port, username, password …)이고 비밀번호는 화면으로 보내지 않는다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const iconv = require('iconv-lite');

const PUTTY_KEY = 'Software\\SimonTatham\\PuTTY\\Sessions';
const WINSCP_KEY = 'Software\\Martin Prikryl\\WinSCP 2\\Sessions';
const MAX_FILE = 20 * 1024 * 1024;

/* ---------- 글자 ---------- */
/** %XX 풀기. UTF-8 이 아니면 한글 Windows 코드페이지(CP949)로 */
function unescapePct(s) {
  if (!/%[0-9a-f]{2}/i.test(s)) return s;
  const parts = [];
  for (let i = 0; i < s.length;) {
    const m = /^%([0-9a-f]{2})/i.exec(s.slice(i, i + 3));
    if (m) { parts.push(Buffer.from([parseInt(m[1], 16)])); i += 3; }
    else { const ch = String.fromCodePoint(s.codePointAt(i)); parts.push(Buffer.from(ch, 'utf8')); i += ch.length; }
  }
  return decodeBytes(Buffer.concat(parts));
}

function decodeBytes(b) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (_) { return iconv.decode(b, 'cp949'); } // TextDecoder 는 맨 앞 BOM 을 뺀다
}

function decodeFile(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  return decodeBytes(b);
}

/* ---------- .reg / .ini → Map(키 → {값}) ---------- */
function parseReg(text) {
  const out = new Map();
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    let m = /^\[(-?)(.+)\]\s*$/.exec(line);
    if (m) { cur = m[1] ? null : {}; if (cur) out.set(m[2], cur); continue; }
    if (!cur) continue;
    if ((m = /^"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"\s*$/.exec(line))) cur[m[1].replace(/\\(.)/g, '$1')] = m[2].replace(/\\(.)/g, '$1');
    else if ((m = /^"((?:[^"\\]|\\.)*)"=dword:([0-9a-f]{1,8})\s*$/i.exec(line))) cur[m[1].replace(/\\(.)/g, '$1')] = parseInt(m[2], 16);
  }
  return out;
}

function parseIni(text) {
  const out = new Map();
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*\[(.+)\]\s*$/.exec(line);
    if (m) { cur = {}; out.set(m[1], cur); continue; }
    const i = line.indexOf('=');
    if (cur && i > 0) cur[line.slice(0, i).trim()] = line.slice(i + 1);
  }
  return out;
}

/** 키 이름이 …\Sessions\<이름> 인 것만 [이름, 값] 으로 */
function sessionsUnder(map, base) {
  const mark = (base + '\\').toLowerCase();
  const out = [];
  for (const [k, v] of map) {
    const i = k.toLowerCase().indexOf(mark);
    if (i < 0 || (i > 0 && k[i - 1] !== '\\')) continue;
    const name = k.slice(i + mark.length);
    if (name && !/^Default(%20| )Settings$/i.test(name)) out.push([name, v]);
  }
  return out;
}

/* ---------- 결과 모으기 ---------- */
class Found {
  constructor() { this.items = []; this.skipped = []; this.errors = []; }
  skip(source, name, why) { this.skipped.push({ source, name, why }); }
  add(source, e) {
    let host = String(e.host || '').trim();
    let username = String(e.username || '').trim();
    const at = host.lastIndexOf('@');
    if (at >= 0) { username = username || host.slice(0, at); host = host.slice(at + 1); }
    if (!host) return this.skip(source, e.name || '(이름 없음)', '주소 없음');
    const def = e.protocol === 'ssh' ? 22 : e.secure === undefined ? 21 : e.secure ? 443 : 80; // secure 는 클라우드 저장소에만 있다
    const port = parseInt(e.port, 10);
    const it = {
      source, name: String(e.name || host).trim() || host, group: e.group || '', protocol: e.protocol, host, username,
      port: port >= 1 && port <= 65535 ? port : def,
      encoding: e.encoding || 'auto', keyPath: e.protocol === 'ssh' ? (e.keyPath || '') : '',
      remoteDir: e.remoteDir || '', localDir: e.localDir || '', password: e.password || '',
    };
    for (const k of ['secure', 'basePath', 'region', 'bucket', 'pathStyle']) if (e[k] !== undefined) it[k] = e[k];
    it.keyNote = keyNote(it.keyPath);
    this.items.push(it);
  }
}

function keyNote(file) {
  if (!file) return '';
  let head;
  try {
    const fd = fs.openSync(file, 'r');
    try { const b = Buffer.alloc(40); head = b.subarray(0, fs.readSync(fd, b, 0, 40, 0)).toString('latin1'); } finally { fs.closeSync(fd); }
  } catch (_) { return `키 파일이 이 PC 에 없습니다: ${file}`; }
  return head.startsWith('PuTTY-User-Key-File') ? `PuTTY 형식(.ppk) 키입니다. 연결이 안 되면 OpenSSH 형식으로 바꿔 주세요: ${file}` : '';
}

const korean = (cp) => {
  const s = String(cp || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s === 'utf8' || s === '65001') return 'utf8';
  if (['cp949', '949', 'ms949', 'windows949', 'uhc', 'win949'].includes(s)) return 'cp949';
  if (['euckr', '51949', 'ksc5601'].includes(s)) return 'euc-kr';
  return 'auto';
};

/* ---------- PuTTY ---------- */
function readPutty(map, found) {
  for (const [raw, v] of sessionsUnder(map, PUTTY_KEY)) {
    const name = unescapePct(raw);
    const proto = String(v.Protocol || 'ssh').toLowerCase();
    if (proto !== 'ssh') { found.skip('PuTTY', name, proto === 'serial' ? '시리얼 연결' : proto); continue; }
    found.add('PuTTY', { name, protocol: 'ssh', host: v.HostName, port: v.PortNumber, username: v.UserName, keyPath: v.PublicKeyFile, encoding: korean(v.LineCodePage) });
  }
}

/* ---------- WinSCP ---------- */
/** WinSCP 가 저장한 비밀번호 풀기. 마스터 암호로 잠갔거나 형식이 다르면 '' */
function winscpPassword(hex, key) {
  if (!/^([0-9a-f]{2})+$/i.test(hex || '')) return '';
  const b = Buffer.from(hex, 'hex').map((x) => ~(x ^ 0xa3) & 0xff);
  let i = 0;
  const next = () => (i < b.length ? b[i++] : 0);
  const flag = next();
  let len = flag;
  if (flag === 0xff) {
    const ver = next();
    if (ver === 0) len = next();
    else if (ver === 2) len = next() * 256 + next();
    else return '';
  }
  const junk = next(); // 뒤이은 채움 글자 수
  i += junk;
  if (!len || i + len > b.length) return '';
  const text = b.subarray(i, i + len);
  if (flag !== 0xff) return decodeBytes(text);
  const k = Buffer.from(key, 'utf8');
  return text.length > k.length && text.subarray(0, k.length).equals(k) ? decodeBytes(text.subarray(k.length)) : '';
}

function readWinscp(list, found) {
  for (const [raw, v] of list) {
    const full = unescapePct(raw);
    if (+v.IsWorkspace) continue;
    const cut = full.lastIndexOf('/');
    const name = full.slice(cut + 1), group = cut > 0 ? full.slice(0, cut) : '';
    const S = (k) => unescapePct(String(v[k] == null ? '' : v[k]));
    if (!S('HostName')) continue; // 폴더 표시용 항목 등
    const fsp = v.FSProtocol == null || v.FSProtocol === '' ? 1 : +v.FSProtocol;
    const ftps = +v.Ftps || 0;
    if (![0, 1, 2, 5, 6, 7].includes(fsp)) { found.skip('WinSCP', name, '지원하지 않는 방식'); continue; }
    const password = S('PasswordPlain') || winscpPassword(String(v.Password || ''), S('UserName') + S('HostName'));
    if (fsp >= 6) {
      const e = { name, group, host: S('HostName'), port: v.PortNumber, username: S('UserName'), password, localDir: existingDir(S('LocalDirectory')), secure: ftps > 0 };
      const dir = S('RemoteDirectory').replace(/\/+$/, '');
      if (fsp === 6) found.add('WinSCP', { ...e, protocol: 'webdav', basePath: dir }); // WinSCP 의 시작 폴더가 WebDAV 주소의 폴더 부분
      else {
        const region = S('S3DefaultRegion');
        const aws = /^s3\.amazonaws\.com$/i.test(e.host); // 지역이 없는 옛 주소는 지역별 주소로
        found.add('WinSCP', { ...e, protocol: 's3', region, remoteDir: dir, pathStyle: +v.S3UrlStyle === 1, ...(aws && { secure: true, port: 443, host: `s3.${region || 'us-east-1'}.amazonaws.com` }) });
      }
      continue;
    }
    if (fsp === 5 && ftps === 1) { found.skip('WinSCP', name, '암시적 FTPS'); continue; }
    const protocol = fsp === 5 ? (ftps ? 'ftps' : 'ftp') : 'ssh';
    found.add('WinSCP', {
      name, group, protocol, host: S('HostName'), port: v.PortNumber, username: S('UserName'), keyPath: S('PublicKeyFile'),
      remoteDir: S('RemoteDirectory'), localDir: existingDir(S('LocalDirectory')),
      password,
    });
  }
}

const existingDir = (d) => { try { return d && path.isAbsolute(d) && fs.statSync(d).isDirectory() ? d : ''; } catch (_) { return ''; } };

/* ---------- FileZilla ---------- */
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e] !== undefined ? ENT[e] : m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

/** 사이트 관리자 파일에 필요한 만큼만 읽는 XML 해석기 (외부 엔티티·DTD 는 무시) */
function parseXml(text) {
  const root = { tag: '', attrs: {}, kids: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (let m; (m = re.exec(text));) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length > 1 && top.tag === m[2]) stack.pop(); }
    else if (m[3]) {
      const n = { tag: m[3], attrs: {}, kids: [], text: '' };
      for (const a of (m[4] || '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) n.attrs[a[1]] = unxml(a[2] !== undefined ? a[2] : a[3]);
      top.kids.push(n);
      if (!m[5]) stack.push(n);
    } else if (m[6]) top.text += unxml(m[6]);
  }
  return root;
}

/** FileZilla 의 경로 표기 "1 0 4 home 4 test" (종류, 앞부분 길이, 이어서 길이+이름) → /home/test */
function fzPath(s) {
  const m = /^([01]) (\d+) ?/.exec(s || '');
  if (!m || m[2] !== '0') return '';
  let i = m[0].length;
  const segs = [];
  while (i < s.length) {
    const n = /^(\d+) /.exec(s.slice(i));
    if (!n) return '';
    i += n[0].length;
    const seg = s.slice(i, i + +n[1]);
    if (seg.length !== +n[1]) return '';
    segs.push(seg);
    i += seg.length + 1;
  }
  return '/' + segs.join('/');
}

function readFilezilla(text, found) {
  const child = (n, tag) => n.kids.find((k) => k.tag === tag);
  const val = (n, tag) => { const c = child(n, tag); return c ? c.text.trim() : ''; };
  const servers = parseXml(text).kids.flatMap((k) => (k.tag === 'FileZilla3' ? k.kids : [k])).filter((k) => k.tag === 'Servers');
  if (!servers.length) throw new Error('FileZilla 사이트 관리자 파일(sitemanager.xml)이 아닙니다.');
  const walk = (node, group) => {
    for (const n of node.kids) {
      if (n.tag === 'Folder') { walk(n, [group, n.text.trim()].filter(Boolean).join('/')); continue; }
      if (n.tag !== 'Server') continue;
      const host = val(n, 'Host');
      const name = val(n, 'Name') || n.text.trim() || host;
      const proto = { 0: 'ftp', 1: 'ssh', 4: 'ftps', 6: 'ftp' }[val(n, 'Protocol') || '0'];
      if (!proto) { found.skip('FileZilla', name, val(n, 'Protocol') === '3' ? '암시적 FTPS' : '지원하지 않는 방식'); continue; }
      const pass = child(n, 'Pass');
      let password = '';
      if (pass && pass.text && (pass.attrs.encoding || 'plain') === 'base64') password = Buffer.from(pass.text.trim(), 'base64').toString('utf8');
      else if (pass && !pass.attrs.encoding) password = pass.text; // 옛 버전은 그대로 저장. crypt(마스터 암호)는 풀 수 없음
      const enc = val(n, 'EncodingType');
      found.add('FileZilla', {
        name, group, protocol: proto, host, port: val(n, 'Port'), username: val(n, 'User'), password, keyPath: val(n, 'Keyfile'),
        encoding: enc === 'UTF-8' ? 'utf8' : enc === 'Custom' ? korean(val(n, 'CustomEncoding')) : 'auto',
        localDir: existingDir(val(n, 'LocalDir')), remoteDir: fzPath(val(n, 'RemoteDir')),
      });
    }
  };
  servers.forEach((s) => walk(s, ''));
}

/* ---------- 찾기 ---------- */
/** 레지스트리 키를 읽음 (없으면 null). reg export 는 유니코드 그대로 나온다. 임시 파일은 바로 지움 */
function exportReg(key) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  let dir;
  try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-reg-')); } catch (e) { return Promise.reject(e); }
  const file = path.join(dir, 'k.reg');
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  return new Promise((resolve) => {
    execFile(exe, ['export', 'HKCU\\' + key, file, '/y'], { windowsHide: true, timeout: 10000 }, (err) => {
      let text = null;
      try { if (!err) text = decodeFile(fs.readFileSync(file)); } catch (_) {}
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
      resolve(text);
    });
  });
}

function readSmall(file) {
  if (fs.statSync(file).size > MAX_FILE) throw new Error('파일이 너무 큽니다.');
  return decodeFile(fs.readFileSync(file));
}

/** 이 PC 에서 찾기. opts.readReg 는 시험용 */
async function scan(opts = {}) {
  const found = new Found();
  const readReg = opts.readReg || exportReg;
  const appData = opts.appData || process.env.APPDATA || '';
  const [putty, winscp] = await Promise.all([readReg(PUTTY_KEY), readReg(WINSCP_KEY)]);
  const step = (source, fn) => { try { fn(); } catch (e) { found.errors.push(`${source}: ${e.message}`); } };
  if (putty) step('PuTTY', () => readPutty(parseReg(putty), found));
  if (winscp) step('WinSCP', () => readWinscp(sessionsUnder(parseReg(winscp), WINSCP_KEY), found));
  const ini = path.join(appData, 'WinSCP.ini'), fz = path.join(appData, 'FileZilla', 'sitemanager.xml');
  if (appData && fs.existsSync(ini)) step('WinSCP', () => readWinscp(sessionsUnder(parseIni(readSmall(ini)), 'Sessions'), found));
  if (appData && fs.existsSync(fz)) step('FileZilla', () => readFilezilla(readSmall(fz), found));
  return found;
}

/** 직접 고른 파일 (sitemanager.xml / WinSCP.ini / .reg) */
function scanFile(file) {
  const found = new Found();
  const text = readSmall(file);
  if (/^\s*</.test(text)) readFilezilla(text, found);
  else if (/^\s*(Windows Registry Editor|REGEDIT4)/.test(text)) {
    const map = parseReg(text);
    readPutty(map, found);
    readWinscp(sessionsUnder(map, WINSCP_KEY), found);
  } else {
    const list = sessionsUnder(parseIni(text), 'Sessions');
    if (!list.length) throw new Error('서버 목록이 들어 있는 파일이 아닙니다. sitemanager.xml · WinSCP.ini · .reg 파일을 고르세요.');
    readWinscp(list, found);
  }
  return found;
}

/** 찾은 것을 메인 프로세스에 들고 있다가, 화면에는 비밀번호를 뺀 목록만 준다 */
class AppImport {
  constructor(store) { this.store = store; this.last = null; }

  async peek(file) {
    const found = file ? scanFile(file) : await scan();
    const key = (e) => [e.protocol, e.host.toLowerCase(), e.port, e.username, e.basePath || ''].join('|');
    // 같은 서버가 여러 프로그램에 있으면 비밀번호가 있는 쪽을 고른다
    const best = new Map();
    for (const e of found.items) { const b = best.get(key(e)); if (!b || (!b.password && e.password)) best.set(key(e), e); }
    this.last = { token: crypto.randomUUID(), items: found.items };
    return {
      token: this.last.token, skipped: found.skipped, errors: found.errors,
      items: found.items.map((e, idx) => {
        const dup = this.store.findSame(e), b = best.get(key(e));
        return { idx, source: e.source, name: e.name, group: e.group, protocol: e.protocol, host: e.host, port: e.port, username: e.username, secure: e.secure, basePath: e.basePath, bucket: e.bucket,
          hasPassword: !!e.password, hasKey: !!e.keyPath, keyNote: e.keyNote,
          dup: dup ? { name: dup.name || dup.host } : null, twin: b !== e ? b.source : null };
      }),
    };
  }

  run(token, indices, withPassword) {
    if (!this.last || this.last.token !== token) throw new Error('목록이 오래되었습니다. 가져오기를 다시 열어 주세요.');
    const picked = this.last.items.filter((_, i) => indices.includes(i));
    const r = { added: 0, withPw: 0, withKey: 0 };
    for (const { source, keyNote: _n, password, ...e } of picked) {
      const pw = withPassword ? password : '';
      this.store.save(pw ? { ...e, password: pw } : e);
      r.added++;
      if (pw) r.withPw++; else if (e.keyPath) r.withKey++;
    }
    this.last = null;
    return r;
  }
}

module.exports = { AppImport, scan, scanFile, exportReg, parseReg, winscpPassword, fzPath, unescapePct };
