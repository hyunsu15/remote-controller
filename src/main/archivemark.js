'use strict';
/**
 * 푼 것이 그 뒤에 바뀌었는지 알아보는 표시: 안의 이름·크기·시각을 모은 짧은 글.
 * 되돌릴 때 다시 구해 다르면, 누가 고치거나 넣은 것이 있다는 뜻이다. 구할 수 없으면 null
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const MAX = 100000; // 내 PC 에서 이보다 많으면 세지 않는다

async function pc(paths) {
  const h = crypto.createHash('sha1');
  let n = 0;
  const add = async (p, name) => {
    if (++n > MAX) throw new Error('too many');
    const s = await fs.promises.lstat(p);
    if (!s.isDirectory()) { h.update(`${name}|${s.size}|${s.mtimeMs}\n`); return; }
    h.update(name + '/\n');
    for (const x of (await fs.promises.readdir(p)).sort()) await add(path.join(p, x), name + '/' + x);
  };
  try { for (const p of paths) await add(p, path.basename(p)); return h.digest('hex'); } catch (_) { return null; }
}

// "total" 줄은 디스크가 나중에 채우면 달라지므로 뺀다
const SH = 'LC_ALL=C; export LC_ALL; { for p; do ls -lARn --time-style=full-iso "$p" 2>/dev/null || ls -lARn "$p" 2>/dev/null; done; } | grep -v "^total" | cksum';
async function server(f, paths) {
  try { const m = /^(\d+)\s+(\d+)/.exec((await f._sh(SH, paths.map((p) => f.toRaw(p)), { timeout: 20000 })).out); return m && +m[2] ? `${m[1]}:${m[2]}` : null; } catch (_) { return null; }
}

module.exports = { pc, server };
