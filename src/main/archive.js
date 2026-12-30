'use strict';
/** 압축하기·풀기 요청 받기. side 가 'pc' 면 내 PC 에서(localarchive.js), 아니면 그 서버 안에서(serverarchive.js) */
const pc = require('./localarchive');
const server = require('./serverarchive');
const mark = require('./archivemark');

function registerArchive({ handle, send, getFs }) {
  const jobs = new Map(), marks = (side, paths) => (side === 'pc' ? mark.pc(paths) : mark.server(getFs(side), paths));
  /** spec: { op: pack|unpack, side, items|file, dest, name, here, password } → 결과, { cancelled }, { needPassword }, { failed: 까닭, viaPc: 내려받으면 풀 수 있을 만한지 }(서버에서 풀 때) */
  handle('arc:run', async (token, spec) => {
    const c = new AbortController(), stops = [];
    let last = 0;
    const job = {
      signal: c.signal, stopped: () => c.signal.aborted,
      tell: (p) => { const now = Date.now(); if (now - last < 120) return; last = now; send('arc:progress', token, p); },
      hold: (end) => { stops.push(end); if (c.signal.aborted) end(); }, // 서버 명령을 멈추는 함수
    };
    jobs.set(token, () => { c.abort(); for (const f of stops) f(); });
    const act = spec.op === 'pack' ? 'compress' : 'extract';
    try {
      const r = spec.side === 'pc' ? await pc[act](spec, job) : await server[act](getFs(spec.side), spec, job);
      if (spec.op !== 'pack' && r.paths) r.mark = await marks(spec.side, r.paths);
      return r;
    } catch (e) {
      if (c.signal.aborted) return { cancelled: true };
      if (e.viaPc) return { failed: e.message, viaPc: true };
      throw e;
    } finally { jobs.delete(token); }
  });
  handle('arc:cancel', (token) => { const f = jobs.get(token); if (f) f(); });
  /** 푼 것의 지금 표시. 풀었을 때의 mark 와 다르면 그 뒤에 바뀐 것 */
  handle('arc:mark', marks);
  /** 그 서버에서 zip 을 만들 수 있는지 */
  handle('arc:canZip', async (fsId) => { const t = await server.tools(getFs(fsId)); return t.has('zip') || t.has('python3'); });
  return { count: () => jobs.size,
    /** 앱을 끌 때: 하던 것을 멈추고 만들다 만 것을 지운다 */
    cleanup: () => { for (const f of jobs.values()) f(); pc.cleanup(); } };
}

module.exports = { registerArchive };
