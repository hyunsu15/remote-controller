'use strict';
/**
 * 내장 편집기의 "실행": 사용자가 적은 명령 한 줄을 그 파일의 폴더에서 실행하고, 나오는 대로 화면에 보낸다.
 * .profile 의 환경(ORACLE_HOME, PATH 등)이 있어야 make·proc 가 되므로 로그인 셸로 돌린다.
 */
const enc = require('./encoding');
const LINE_MAX = 64 * 1024;
const q = (x) => "'" + x.replace(/'/g, "'\\''") + "'";

/** sh 로 돌릴 스크립트. $1 은 폴더. 첫 줄은 멈출 때 쓸 프로세스(묶음) 번호 */
function runScript(rawCmd) {
  const inner = `cd "$RM_DIR" || exit 1\n${rawCmd}`;
  return 'g=$(ps -o pgid= -p $$ 2>/dev/null | tr -d " "); case "$g" in "$$"|"$PPID") echo "RMRUN -$g";; *) echo "RMRUN $$";; esac; '
    + 'RM_DIR="$1"; export RM_DIR; s="${SHELL:-/bin/sh}"; case "$s" in *csh) f=-c;; *) f=-lc;; esac; '
    + `exec "$s" $f ${q(inner)} 2>&1 </dev/null`;
}

/** fs: SSH 연결(RemoteFS). onText(글자): 줄 단위로 모아서. 반환 { done: Promise<{ code, stopped }>, stop() } */
function startRun(fs, dir, cmd, onText) {
  let stream = null, pid = '', rest = '', stopped = false, ended = false, buf = [], timer = null;
  const flush = () => { clearTimeout(timer); timer = null; if (buf.length) { const t = buf.join(''); buf = []; onText(t); } };
  const line = (raw, nl) => {
    const m = !pid && /^RMRUN (-?\d+)\r?$/.exec(raw);
    if (m) { pid = m[1]; return; }
    buf.push(fs.fromRaw(raw) + (nl ? '\n' : ''));
    if (!timer) timer = setTimeout(flush, 60);
  };
  const take = (d) => {
    const parts = (rest + d.toString('latin1')).split('\n');
    rest = parts.pop();
    for (const p of parts) line(p, true);
    if (rest.length > LINE_MAX) { line(rest, false); rest = ''; }
  };
  const rawDir = fs.toRaw(dir), run = `sh -c ${q(runScript(enc.strToRaw(cmd, fs.encFor(rawDir))))} rm ${q(rawDir)}`; // 명령 속 한글은 그 폴더의 인코딩으로
  const done = new Promise((resolve, reject) => {
    const conn = fs.conn;
    let code = null;
    const end = (fn, v) => { if (ended) return; ended = true; conn.removeListener('close', lost); if (rest) line(rest, false); flush(); fn(v); };
    const lost = () => end(reject, new Error('연결이 끊어졌습니다.'));
    conn.on('close', lost);
    try {
      conn.exec(Buffer.from(run, 'latin1'), (err, s) => {
        if (err) return end(reject, err);
        stream = s;
        if (stopped) s.close();
        s.on('data', take); s.stderr.on('data', take);
        s.on('error', () => {});
        s.on('exit', (c) => { code = c == null ? -1 : c; });
        s.on('close', () => end(resolve, { code, stopped }));
        s.end();
      });
    } catch (e) { end(reject, e); }
  });
  const stop = () => {
    if (ended || stopped) return;
    stopped = true;
    if (pid) fs._sh(`kill -TERM -- ${pid} 2>/dev/null || kill -TERM ${pid.replace('-', '')} 2>/dev/null; true`, [], { timeout: 5000 }).catch(() => {});
    setTimeout(() => { if (!ended) try { stream && stream.close(); } catch (_) {} }, 1500);
  };
  return { done, stop };
}

function registerEditRun({ handle, getFs, send }) {
  const runs = new Map();
  handle('editor:run', async (runId, fsId, dir, cmd) => {
    const f = getFs(fsId);
    if (!f.conn || !f._sh) throw new Error('이 서버에서는 명령을 실행할 수 없습니다. SSH 로 접속하세요.');
    if (/[\r\n]/.test(cmd)) throw new Error('명령은 한 줄로 적으세요.');
    const r = startRun(f, dir, cmd, (text) => send('editor:out', runId, text));
    runs.set(runId, r);
    try { return await r.done; } finally { runs.delete(runId); }
  });
  handle('editor:stop', (runId) => { const r = runs.get(runId); if (r) r.stop(); return true; });
}

module.exports = { registerEditRun, startRun, runScript };
