'use strict';
/* 주소 한 줄 해석 (빠른 연결 / 서버 편집의 주소 칸) */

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

/* ---------- 왼쪽 위 한 칸: 서버 찾기 + 바로 연결 ---------- */
const Finder = {
  /** 이름이 아니라 주소로 친 것이면 해석 결과 (user@host, ftp://…, 1.2.3.4, host:22) */
  address(str) {
    const s = String(str || '').trim();
    if (!/^[a-z]+:\/\/./i.test(s) && !/^[^\s@]+@[^\s@]+/.test(s) && !/^\d{1,3}(\.\d{1,3}){3}([:\s]\d+)?$/.test(s) && !/^[\w-]+(\.[\w-]+)*:\d{2,5}$/.test(s)) return null;
    return parseAddress(s);
  },

  history(q) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('quickHistory') || '[]'); } catch (_) {}
    return list.filter((h) => h.toLowerCase().includes(q) && parseAddress(h)).slice(0, 5);
  },

  /** 친 주소와 똑같은 저장된 서버. 비슷한 주소(10.0.0.5 ↔ 10.0.0.50)로 잘못 들어가지 않게 완전히 같을 때만 */
  saved(a) {
    const same = State.profiles.filter((p) => p.host === a.host && (!a.username || p.username === a.username) && (!a.protocol || (p.protocol || 'ssh') === a.protocol) &&
      (a.port ? +p.port === a.port : true));
    return same.length === 1 && !a.password && !a.path ? same[0] : null;
  },

  /** Enter 로 열 줄 */
  target(str) {
    const a = this.address(str);
    const list = $('#profileList');
    if (!a) return list.querySelector('.profile[data-id]') || list.querySelector('.quick-row');
    const p = this.saved(a);
    return (p && list.querySelector(`.profile[data-id="${p.id}"]`)) || list.querySelector('.quick-row');
  },

  /** mode: undefined(설정대로) | 'files' | 'term' */
  enter(mode) {
    const box = $('#profileSearch');
    const row = box.value.trim() && this.target(box.value);
    if (!row) return box.value.trim() ? toast('맞는 서버가 없습니다. 바로 연결하려면 사용자@주소 로 입력하세요. (예: root@192.168.0.10)', 'info', 4000) : undefined;
    if (row.go) return row.go(mode);
    App.goServer(Profiles.byId(row.dataset.id), mode);
    box.value = '';
    Profiles.render();
  },
};
