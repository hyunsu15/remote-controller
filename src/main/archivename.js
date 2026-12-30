'use strict';
/** 압축 파일 이름에 관한 규칙 (내 PC 와 서버가 같이 쓴다) */
const RE = /(\.tar\.(?:gz|bz2|xz|zst)|\.(?:zip|jar|war|ear|tar|tgz|tbz2?|txz|tzst|7z|gz|bz2|xz|zst))$/i;
const Z = { gz: 'gz', tgz: 'gz', bz2: 'bz2', tbz: 'bz2', tbz2: 'bz2', xz: 'xz', txz: 'xz', zst: 'zst', tzst: 'zst' };

/** return null | { type: zip|tar|7z|one, z: 압축 방식, server: 서버에서만 풀 수 있음 } */
function kindOf(name) {
  const m = RE.exec(name || '');
  if (!m || m.index === 0) return null;
  const x = m[1].toLowerCase().slice(1), last = x.split('.').pop();
  if (/^(zip|jar|war|ear)$/.test(x)) return { type: 'zip' };
  if (x === '7z') return { type: '7z' };
  if (x === 'tar') return { type: 'tar' };
  if (x.startsWith('tar.') || /^t/.test(x)) return { type: 'tar', z: Z[last] };
  return { type: 'one', z: Z[last], server: last === 'bz2' || last === 'xz' };
}
/** 확장자를 뗀 이름: app.tar.gz → app */
const baseOf = (name) => name.replace(RE, '') || name;

/** 겹치지 않는 이름: 보고서 (1).txt, app (1).tar.gz */
function freeName(name, isDir, taken, from = 1) {
  const k = !isDir && kindOf(name), dot = isDir ? -1 : k ? baseOf(name).length : name.lastIndexOf('.'), base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  let i = from;
  while (taken(`${base} (${i})${ext}`)) i++;
  return `${base} (${i})${ext}`;
}

const gb = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + 'GB' : Math.ceil(n / 1e6) + 'MB');
const spaceError = (need, have) => new Error(need ? `디스크 공간이 부족합니다. 풀면 ${gb(need)}인데 ${gb(have)} 남아 있습니다.` : '디스크 공간이 부족해 멈췄습니다. 만들던 것은 지웠습니다.');

module.exports = { kindOf, baseOf, freeName, spaceError };
