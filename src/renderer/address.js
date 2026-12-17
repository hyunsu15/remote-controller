'use strict';
/* 주소 한 줄 해석 (빠른 연결 / 프로파일 빠른 입력) */

/**
 * "user@host:port" 한 줄 해석
 * 지원: ssh://user@host:22, sftp://…, ftp://…, ftps://…, user@host, host:port, [::1]:22, user:pass@host
 */
function parseAddress(str) {
  let s = String(str || '').trim();
  if (!s) return null;
  const out = {};
  const m = /^([a-z]+):\/\//i.exec(s);
  if (m) {
    const pr = m[1].toLowerCase();
    out.protocol = pr === 'sftp' || pr === 'ssh' ? 'ssh' : pr === 'ftps' ? 'ftps' : pr === 'ftp' ? 'ftp' : undefined;
    s = s.slice(m[0].length);
  }
  s = s.replace(/\/.*$/, (p) => { out.path = p; return ''; });
  const at = s.lastIndexOf('@');
  if (at >= 0) {
    const cred = s.slice(0, at);
    s = s.slice(at + 1);
    const dec = (x) => { try { return decodeURIComponent(x); } catch (_) { return x; } };
    const ci = cred.indexOf(':');
    if (ci >= 0) { out.username = dec(cred.slice(0, ci)); out.password = dec(cred.slice(ci + 1)); }
    else out.username = dec(cred);
  }
  // 포트: [ipv6]:port, host:port, 또는 "host port"
  let hm = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
  if (hm) { out.host = hm[1]; if (hm[2]) out.port = +hm[2]; }
  else if ((hm = /^([^:\s]+)(?:[:\s]+(\d+))?$/.exec(s))) { out.host = hm[1]; if (hm[2]) out.port = +hm[2]; }
  else if (/^[0-9a-f:]+$/i.test(s) && s.includes('::')) out.host = s; // 괄호 없는 IPv6
  else return null;
  if (!out.host) return null;
  if (out.port && (out.port < 1 || out.port > 65535)) return null;
  return out;
}
