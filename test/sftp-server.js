'use strict';
/**
 * 개발/테스트용 SSH+SFTP 서버 (ssh2 Server 기반). 실제 운영용 아님!
 *   node test/sftp-server.js
 *   - 127.0.0.1:2222  UTF-8 서버
 *   - 127.0.0.1:2223  EUC-KR 서버 (파일명/셸 출력이 EUC-KR 바이트)
 *   계정: test / 테스트pw
 *   루트: test/root-utf8, test/root-euckr
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');
const iconv = require('iconv-lite');

// 서버 쪽도 경로를 latin1(바이트) 로 주고받도록 SFTP.js 변형
const { transform } = require('../src/main/ssh2-patch.js');
const origJs = Module._extensions['.js'];
Module._extensions['.js'] = function (module, filename) {
  if (filename.endsWith(path.join('ssh2', 'lib', 'protocol', 'SFTP.js'))) {
    let src = transform(fs.readFileSync(filename, 'utf8'));
    src = src.split('Buffer.byteLength(longname)').join("Buffer.byteLength(longname, 'latin1')")
      .split('buf.utf8Write(longname,').join('buf.latin1Write(longname,');
    const s = src.indexOf('const SERVER_HANDLERS');
    src = src.slice(0, s) + src.slice(s).split('bufferParser.readString(true)')
      .join("((b) => (b === undefined ? undefined : b.toString('latin1')))(bufferParser.readString())");
    return module._compile(src, filename);
  }
  // 명령을 받은 바이트 그대로도 볼 수 있게 (EUC-KR 이름이 든 명령)
  if (filename.endsWith(path.join('ssh2', 'lib', 'protocol', 'handlers.misc.js'))) {
    return module._compile(fs.readFileSync(filename, 'utf8').replace(/(case 'exec': \/\/ C->S[\s\S]*?)data = bufferParser\.readString\(true\);/,
      "$1data = bufferParser.readString(); globalThis.__rmExecRaw = data.toString('latin1'); data = data.toString('utf8');"), filename);
  }
  return origJs(module, filename);
};

const { Server, utils } = require('ssh2');
const { STATUS_CODE } = utils.sftp;

/** 진짜 sh. 윈도우에서는 Git 에 들어 있는 것 */
let _sh = null;
/** 방금 쓴 파일은 윈도우에서 백신이 잠깐 잡고 있기도 하다 → 조금 기다렸다 다시 */
function readNow(f) {
  for (let i = 0; ; i++) {
    try { return fs.readFileSync(f); } catch (e) { if (i >= 20 || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}
function shPath() {
  if (_sh) return _sh;
  if (process.platform !== 'win32') return (_sh = 'sh');
  const git = require('child_process').execSync('where git', { encoding: 'utf8' }).split(/\r?\n/)[0];
  for (let d = path.dirname(git); d !== path.dirname(d); d = path.dirname(d)) for (const x of ['usr/bin/sh.exe', 'bin/sh.exe']) if (fs.existsSync(path.join(d, x))) return (_sh = path.join(d, x));
  return (_sh = 'sh');
}

const USER = 'test';
const PASS = '테스트pw';
// ssh2 가 가끔(약 270번에 한 번) 스스로도 못 읽는 키를 만든다 → 읽히는 것이 나올 때까지
let hostKey;
do hostKey = utils.generateKeyPairSync('ed25519').private; while (utils.parseKey(hostKey) instanceof Error);

/**
 * opts.expire: 'shell' = 로그인하면 셸에서 비밀번호 변경을 강제 (passwd 흉내, 바꾸면 연결 끊김)
 *              'kbd'   = keyboard-interactive 인증 중에 새 비밀번호를 물음
 * opts.used: 최근에 썼다고 거절할 비밀번호들, opts.oneTry: 한 번 거절하면 passwd 를 끝냄 (아니면 세 번까지 다시 물음)
 * opts.warn: 만료 예고 일수 (로그인 배너에 "will expire in N days")
 * opts.noShell: 'reject' = 셸 요청 거부, 'exit' = 안내만 찍고 바로 종료 (SFTP 전용 계정)
 * opts.onCmd(cmd): 셸에 친 명령을 시험 쪽에 알려 준다
 * opts.noExec: true = 명령 실행 거부 (SFTP 전용 계정), 'other' = 셸이 SFTP 와 다른 폴더를 봄 (chroot)
 * opts.maxOpen: 한 번에 열 수 있는 파일 수 (넘으면 FAILURE), opts.oneChannel: 연결 하나에 통로 하나만 허용
 * opts.sh: { env, out(글자) } 진짜 sh 로 돌리는 명령의 환경 변수와, 나온 내용을 고쳐 보낼 함수 (procs 시험)
 * opts.lag: 올린 조각을 받았다고 답하기 전에 쉬는 시간(ms). 도중에 바꿀 수 있다 (취소 시험)
 * opts.watch: { ok, bad, clients:Set, size } 를 주면 로그인 성공/실패 횟수, 접속 목록, 터미널 크기를 기록
 * 비밀번호는 서버마다 메모리에 두고, 바뀌면 다음 접속부터 새 비밀번호로만 들어간다.
 */
function startServer(port, enc, root, opts = {}) {
  fs.mkdirSync(root, { recursive: true });
  const st = { pass: opts.pass || PASS, expired: !!opts.expire };
  const ruleCheck = (np) => (np.length < 8 ? 'BAD PASSWORD: The password is shorter than 8 characters'
    : np === st.pass ? 'BAD PASSWORD: The password is the same as the old one'
    : (opts.used || []).includes(np) ? 'Password has been already used. Choose another.' : null);
  // mixed: 한 서버에 UTF-8 이름과 EUC-KR 이름이 섞인 경우 흉내 ('옛' 으로 시작하는 이름만 EUC-KR 바이트)
  const mixed = enc === 'mixed';
  const cenc = mixed ? 'utf8' : enc; // 파일 내용·명령 출력 인코딩
  const isUtf8 = (b) => Buffer.from(b.toString('utf8'), 'utf8').equals(b);
  const dec = mixed
    ? (raw) => raw.split('/').map((seg) => { const b = Buffer.from(seg, 'latin1'); return iconv.decode(b, isUtf8(b) ? 'utf8' : 'euc-kr'); }).join('/')
    : (raw) => iconv.decode(Buffer.from(raw, 'latin1'), enc);
  const encd = mixed
    ? (s) => s.split('/').map((seg) => iconv.encode(seg, seg.startsWith('옛') ? 'euc-kr' : 'utf8').toString('latin1')).join('/')
    : (s) => iconv.encode(s, enc).toString('latin1');
  const toDisk = (raw) => {
    const p = path.posix.normalize('/' + dec(raw)).replace(/^\/+/, '');
    return path.join(root, p);
  };
  const toAttrs = (st) => ({
    mode: st.mode, uid: 1000, gid: 1000, size: st.size,
    atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000),
  });
  const longname = (name, st) => {
    const d = st.isDirectory() ? 'drwxr-xr-x' : '-rw-r--r--';
    return encd(`${d} 1 test test ${st.size} Jan 1 00:00 `) + name;
  };

  const srv = new Server({ hostKeys: [hostKey] }, (client) => {
    let fails = 0;
    const W = opts.watch;
    if (W) {
      client.on('ready', () => { W.ok++; W.clients.add(client); });
      client.on('close', () => W.clients.delete(client));
    }
    // MaxAuthTries 흉내: 비밀번호 3번 틀리면 연결 끊기
    const rejectPw = (ctx) => { if (W) W.bad++; if (++fails >= 3) { ctx.reject(); setTimeout(() => client.end(), 10); } else ctx.reject(); };
    client.on('authentication', (ctx) => {
      if (fails >= 3) return; // 곧 끊을 연결이다. 그 사이에 온 맞는 비밀번호를 받아 주면 로그인된 뒤에 끊긴다
      if (ctx.method === 'password' && opts.expire !== 'kbd') {
        if (ctx.username === USER && ctx.password === st.pass) return ctx.accept();
        return rejectPw(ctx);
      }
      if (ctx.method === 'keyboard-interactive') {
        return ctx.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
          if (ctx.username !== USER || answers[0] !== st.pass) return rejectPw(ctx);
          if (opts.expire !== 'kbd' || !st.expired) return ctx.accept();
          // 만료: 같은 인증 안에서 새 비밀번호를 물음 (PAM 의 chauthtok 흉내)
          let left = opts.oneTry ? 1 : 3;
          const askNew = (why) => ctx.prompt([{ prompt: 'New password: ', echo: false }, { prompt: 'Retype new password: ', echo: false }],
            'Password change', why, (a) => {
              const bad = a[0] !== a[1] || ruleCheck(a[0] || '');
              if (bad) return --left > 0 && opts.used ? askNew(String(bad)) : ctx.reject();
              st.pass = a[0]; st.expired = false; ctx.accept();
            });
          askNew('You are required to change your password immediately (password expired)');
        });
      }
      if (ctx.method === 'publickey' && opts.key) {
        const k = require('ssh2').utils.parseKey(opts.key);
        if (ctx.username === USER && k.getPublicSSH().equals(ctx.key.data) && (!ctx.signature || k.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) return ctx.accept();
        return ctx.reject(['publickey', 'password']);
      }
      if (opts.expire === 'kbd') return ctx.reject(['keyboard-interactive']);
      ctx.reject(opts.key ? ['publickey', 'password'] : ['password', 'keyboard-interactive']);
    });
    client.on('ready', () => {
      client.on('session', (accept, reject) => {
        if (opts.oneChannel && client.rmUsed) return reject();
        client.rmUsed = true;
        const session = accept();
        const size = (i) => { if (W) W.size = { cols: i.cols, rows: i.rows }; };
        session.on('pty', (a, _r, i) => { size(i); a && a(); });
        session.on('window-change', (a, _r, i) => { size(i); a && a(); });
        session.on('env', (a) => a && a());
        session.on('exec', (acceptExec, rejExec, info) => {
          if (opts.noExec === true) return rejExec();
          const s = acceptExec();
          const sm = /^sh -c '((?:[^']|'\\'')*)' rm((?: '(?:[^']|'\\'')*')*)$/.exec(globalThis.__rmExecRaw);
          if (sm) {
            // 앱이 보내는 sh 스크립트는 흉내 내지 않고 진짜 sh 로 실행한다 ($1 … 의 서버 경로만 시험 폴더로 바꿔서)
            const un = (x) => x.replace(/'\\''/g, "'");
            const args = [...sm[2].matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => {
              const p = toDisk(un(m[1]));
              return (opts.noExec === 'other' ? path.join(root + '-other', path.relative(root, p)) : p).replace(/\\/g, '/');
            });
            if (W) (W.sh = W.sh || []).push(args);
            const c = require('child_process').spawn(shPath(), ['-c', Buffer.from(un(sm[1]), 'latin1').toString('utf8'), 'rm', ...args], { windowsHide: true, ...(opts.sh ? { env: { ...process.env, ...opts.sh.env } } : {}) });
            c.stdout.on('data', (d) => s.write(opts.sh && opts.sh.out ? Buffer.from(opts.sh.out(d.toString('latin1')), 'latin1') : d)); c.stderr.on('data', (d) => s.stderr.write(d));
            c.stdin.on('error', () => {});
            s.on('data', (d) => c.stdin.write(d)); s.on('end', () => c.stdin.end()); s.on('close', () => c.stdin.end());
            c.on('error', () => { s.exit(127); s.end(); });
            c.on('close', (code) => { try { s.exit(code || 0); s.end(); } catch (_) {} });
            return;
          }
          const fm = /^find '((?:[^']|'\\'')*)'/.exec(info.command);
          if (fm) {
            // 빠른 찾기용 find 흉내: 폴더는 끝에 / 를 붙여 먼저, 그다음 파일
            const dir = fm[1].replace(/'\\''/g, "'");
            const dirs = [], files = [];
            const walk = (rel) => {
              for (const n of fs.readdirSync(path.join(root, rel))) {
                if (['.git', 'node_modules'].includes(n)) continue;
                const r = rel + '/' + n;
                if (fs.statSync(path.join(root, r)).isDirectory()) { dirs.push(r); walk(r); } else files.push(r);
              }
            };
            const base = dir === '/' ? '' : dir.replace(/\/+$/, '');
            try { walk(base); } catch (_) {}
            const out = dirs.map((d) => d + '/').concat(files).join('\n') + '\n';
            s.write(Buffer.from(encd(out), 'latin1'));
            s.exit(0); s.end();
            return;
          }
          const gm = /^grep (-[a-zA-Z]+) (-E|-F) (.*?)((?:-e '(?:[^']|'\\'')*' )+)-- '((?:[^']|'\\'')*)'/.exec(info.command);
          if (gm) {
            // 내용 검색용 grep 흉내
            const un = (x) => x.replace(/'\\''/g, "'");
            const flags = gm[1], dir = un(gm[5]);
            // -e 가 여러 개면 (UTF-8·EUC-KR 바이트) 그중 이 서버 내용 인코딩으로 읽히는 것 하나라도 맞으면
            const pats = [...gm[4].matchAll(/-e '((?:[^']|'\\'')*)'/g)].map((m) => un(m[1])).filter((x) => !x.includes('\ufffd'));
            const pat = pats.map((x) => (gm[2] === '-E' ? x : x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('|');
            const incs = [...gm[3].matchAll(/--include='((?:[^']|'\\'')*)'/g)].map((m) => new RegExp('^' + un(m[1]).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'));
            const re = new RegExp(pat, flags.includes('i') ? 'i' : '');
            const out = [];
            const base = dir === '/' ? '' : dir.replace(/\/+$/, '');
            const walk = (rel) => {
              for (const n of fs.readdirSync(path.join(root, rel))) {
                if (['.git', 'node_modules'].includes(n)) continue;
                const r = rel + '/' + n;
                const full = path.join(root, r);
                if (fs.statSync(full).isDirectory()) { walk(r); continue; }
                if (incs.length && !incs.some((x) => x.test(n))) continue;
                const buf = fs.readFileSync(full);
                if (buf.includes(0)) continue;
                iconv.decode(buf, cenc).split(/\r?\n/).forEach((line, i) => { if (re.test(line)) out.push(r + (flags.includes('Z') ? '\0' : ':') + (i + 1) + ':' + line); });
              }
            };
            try { walk(base); } catch (_) {}
            s.write(Buffer.from(encd(out.join('\n') + (out.length ? '\n' : '')), 'latin1'));
            s.exit(0); s.end();
            return;
          }
          const hm = !opts.noHash && /^sha256sum (.+)$/.exec(info.command);
          if (hm) {
            // 체크섬 흉내: 못 읽는 파일은 출력에서 빠진다
            (opts.watch || {}).hashCmds = ((opts.watch || {}).hashCmds || 0) + 1;
            const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
            const names = hm[1] === '/dev/null' ? [] : [...hm[1].matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1].replace(/'\\''/g, "'"));
            if (hm[1] === '/dev/null') s.write(empty + '  /dev/null\n');
            for (const n of names) {
              try { s.write(Buffer.from(encd(`${require('crypto').createHash('sha256').update(readNow(path.join(root, n))).digest('hex')}  ${n}\n`), 'latin1')); } catch (e) { if (e.code !== 'ENOENT') console.log('(시험 서버가 파일을 읽지 못함: ' + e.code + ' ' + n + ')'); s.stderr.write('sha256sum: Permission denied\n'); }
            }
            s.exit(0); s.end();
            return;
          }
          const tm = /^tail -n (\d+) -F '((?:[^']|'\\'')*)'/.exec(info.command);
          if (tm) {
            // 로그 실시간 보기용 tail -F 흉내: 마지막 N 줄, 그 뒤 덧붙는 내용
            const raw = Buffer.from(tm[2].replace(/'\\''/g, "'"), 'utf8').toString('latin1');
            const file = toDisk(raw);
            let pos = 0;
            try {
              const buf = fs.readFileSync(file);
              const lines = buf.toString('latin1').split('\n');
              if (lines[lines.length - 1] === '') lines.pop();
              const n = parseInt(tm[1], 10);
              const last = n ? lines.slice(-n).join('\n') + (lines.length ? '\n' : '') : '';
              s.write(Buffer.from(last, 'latin1'));
              pos = buf.length;
            } catch (e) { s.write(`tail: cannot open '${tm[2]}' for reading: No such file or directory\n`); s.exit(1); s.end(); return; }
            const iv = setInterval(() => {
              try {
                const size = fs.statSync(file).size;
                if (size < pos) { s.write('tail: file truncated\n'); pos = 0; }
                if (size > pos) { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(size - pos); fs.readSync(fd, b, 0, b.length, pos); fs.closeSync(fd); pos = size; s.write(b); }
              } catch (_) {}
            }, 150);
            s.on('close', () => clearInterval(iv));
            s.on('data', () => {});
            return;
          }
          const out = `실행: ${info.command}\n결과: 안녕하세요 (${enc})\n`;
          s.write(iconv.encode(out, cenc));
          if (/fail/.test(info.command)) { s.stderr.write(iconv.encode("오류 발생\n", cenc)); s.exit(3); }
          else s.exit(0);
          s.end();
        });
        session.on('shell', (acceptShell, rejectShell) => {
          if (opts.noShell === 'reject') return rejectShell();
          const s = acceptShell();
          if (opts.noShell === 'exit') { s.write('This service allows sftp connections only.\r\n'); s.exit(1); s.end(); return; }
          const w = (t) => s.write(iconv.encode(t, cenc));
          let line = Buffer.alloc(0);
          let mode = 'sh';
          let prompt = '$ ';
          // passwd 흉내: pw = { step, forced, tries, next }
          let pw = null;
          const startPw = (forced) => { pw = { step: 'cur', forced, tries: 0 }; mode = 'pw'; w('Changing password for test.\r\nCurrent password: '); };
          const pwInput = (x) => {
            if (pw.step === 'cur') {
              if (x !== st.pass) { w('passwd: Authentication token manipulation error\r\npasswd: password unchanged\r\n'); return endPw(false); }
              pw.step = 'new'; w('New password: '); return;
            }
            if (pw.step === 'new') {
              const bad = ruleCheck(x);
              if (bad) {
                w(bad + '\r\n');
                if (opts.oneTry) { w('passwd: Authentication token manipulation error\r\npasswd: password unchanged\r\n'); return endPw(false); }
                if (++pw.tries >= 3) { w('passwd: Have exhausted maximum number of retries for service\r\npasswd: password unchanged\r\n'); return endPw(false); }
                w('New password: '); return;
              }
              pw.next = x; pw.step = 'retype'; w('Retype new password: '); return;
            }
            if (x !== pw.next) { w('Sorry, passwords do not match.\r\npasswd: Authentication token manipulation error\r\npasswd: password unchanged\r\n'); return endPw(false); }
            st.pass = x; st.expired = false;
            w('passwd: all authentication tokens updated successfully.\r\n');
            endPw(true);
          };
          let last = 0;
          const endPw = (ok) => {
            const forced = pw.forced;
            pw = null; mode = 'sh';
            // 로그인 때 강제로 바꾸게 한 경우: 성공하든 실패하든 연결 끊기 (실제 서버와 같음)
            if (forced) { setTimeout(() => { s.exit(ok ? 0 : 1); s.end(); client.end(); }, 50); return; }
            w(prompt);
          };
          w(`테스트 서버에 오신 것을 환영합니다 (${enc})\r\n`);
          if (opts.expire === 'shell' && st.expired) {
            w('WARNING: Your password has expired.\r\nYou must change your password now and login again!\r\n');
            startPw(true);
          } else {
            if (opts.warn) w(`Warning: your password will expire in ${opts.warn} days\r\n`);
            w('$ ');
          }
          s.on('data', (d) => {
            for (const b of d) {
              if (b === 3 && mode === 'pw') { w('^C\r\n'); line = Buffer.alloc(0); endPw(false); continue; }
              if (b === 3 && mode === 'sh') { w('^C\r\n' + prompt); line = Buffer.alloc(0); continue; }
              if (b === 9 && mode === 'sh') { s.write('\x07'); continue; } // Tab: 완성할 것이 없을 때의 셸처럼 소리만
              if (b === 13) {
                const cmd = iconv.decode(line, cenc);
                line = Buffer.alloc(0);
                s.write('\r\n');
                if (mode === 'pw') { pwInput(cmd); continue; }
                if (/^(env LC_ALL=C LANG=C )?passwd\s*$/.test(cmd)) { startPw(false); continue; }
                if (mode === 'su') {
                  mode = 'sh';
                  if (cmd === PASS) { prompt = '# '; w('인증 성공\r\n'); } else w('su: 인증 실패\r\n');
                  w(prompt);
                  continue;
                }
                if (cmd === 'exit') { if (prompt === '# ') { prompt = '$ '; w(prompt); continue; } s.exit(0); s.end(); return; }
                if (/^su( |$)/.test(cmd)) { mode = 'su'; w('Password: '); continue; }
                // 재연결 테스트용: drop = 연결 강제 끊기, cd = 프롬프트에 폴더 표시 (user@host:dir$)
                if (cmd === 'drop') { client.end(); return; }
                const cd = /^\s*cd\s+(?:--\s+)?(.+)$/.exec(cmd);
                if (cd) { const d = cd[1].replace(/^'(.*)'$/, '$1').replace(/^~\/'(.*)'$/, '~/$1'); prompt = `test@srv:${d}$ `; w(prompt); continue; }
                if (/^\s*echo "rm-exit:"\$(\?|status)$/.test(cmd)) { w(`rm-exit:${last}\r\n${prompt}`); last = 0; continue; } // 종료 코드. 'fail 3' 은 3 으로 끝나는 명령
                last = +(/^fail (\d+)/.exec(cmd) || [])[1] || 0;
                if (opts.onCmd) opts.onCmd(cmd); // 시험이 명령의 효과(로그 쓰기 등)를 흉내 낼 때
                if (cmd) w(`입력한 명령: ${cmd}\r\n한글 출력 테스트: 가나다라마바사 ㄱㄴㄷ 뷁\r\n`);
                w(prompt);
              } else if (b === 127) {
                if (line.length) { line = line.subarray(0, -1); s.write('\b \b'); }
              } else {
                line = Buffer.concat([line, Buffer.from([b])]);
                if (mode !== 'su' && mode !== 'pw') s.write(Buffer.from([b])); // 비밀번호는 화면에 안 보이게
              }
            }
          });
        });
        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          const handles = new Map();
          let hseq = 0;
          const newHandle = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(++hseq); handles.set(hseq, v); return b; };
          const getH = (b) => handles.get(b.readUInt32BE(0));
          const err = (id, e) => sftp.status(id, e && e.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : e && e.code === 'EACCES' ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE, e && e.message);

          sftp.on('REALPATH', (id, p) => {
            let r = path.posix.normalize('/' + dec(p));
            if (dec(p) === '.') r = '/';
            sftp.name(id, [{ filename: encd(r), longname: encd(r), attrs: {} }]);
          });
          sftp.on('STAT', (id, p) => fs.stat(toDisk(p), (e, st) => (e ? err(id, e) : sftp.attrs(id, toAttrs(st)))));
          sftp.on('LSTAT', (id, p) => fs.lstat(toDisk(p), (e, st) => (e ? err(id, e) : sftp.attrs(id, toAttrs(st)))));
          sftp.on('OPENDIR', (id, p) => {
            const d = toDisk(p);
            fs.readdir(d, (e, names) => {
              if (e) return err(id, e);
              sftp.handle(id, newHandle({ dir: d, names, done: false }));
            });
          });
          sftp.on('READDIR', (id, h) => {
            const o = getH(h);
            if (!o || !o.dir) return sftp.status(id, STATUS_CODE.FAILURE);
            if (!o.names.length && o.done) return sftp.status(id, STATUS_CODE.EOF);
            o.done = true;
            const list = [];
            for (const n of o.names.splice(0, 100)) { // OpenSSH 처럼 100개씩. 한꺼번에 보내면 2천여 개부터 크기 제한에 걸린다
              try {
                const st = fs.statSync(path.join(o.dir, n));
                const raw = encd(n);
                list.push({ filename: raw, longname: longname(raw, st), attrs: toAttrs(st) });
              } catch (_) {}
            }
            sftp.name(id, list);
          });
          sftp.on('OPEN', (id, p, flags) => {
            const f = utils.sftp.flagsToString(flags) || 'r';
            const now = [...handles.values()].filter((x) => x.fd != null).length;
            if (W) W.most = Math.max(W.most || 0, now + 1);
            if (opts.maxOpen && now >= opts.maxOpen) return sftp.status(id, STATUS_CODE.FAILURE, 'too many open files');
            fs.open(toDisk(p), f, (e, fd) => (e ? err(id, e) : sftp.handle(id, newHandle({ fd }))));
          });
          sftp.on('FSTAT', (id, h) => { const o = getH(h); fs.fstat(o.fd, (e, st) => (e ? err(id, e) : sftp.attrs(id, toAttrs(st)))); });
          sftp.on('READ', (id, h, off, len) => {
            const o = getH(h);
            if (!o || o.fd == null) return sftp.status(id, STATUS_CODE.FAILURE, 'invalid handle'); // 닫힌 핸들 (실제 서버와 같게)
            const buf = Buffer.alloc(len);
            fs.read(o.fd, buf, 0, len, off, (e, n) => {
              if (e) return err(id, e);
              if (n === 0) return sftp.status(id, STATUS_CODE.EOF);
              sftp.data(id, buf.subarray(0, n));
            });
          });
          sftp.on('WRITE', (id, h, off, data) => {
            const o = getH(h);
            if (!o || o.fd == null) return sftp.status(id, STATUS_CODE.FAILURE, 'invalid handle');
            fs.write(o.fd, data, 0, data.length, off, (e) => { const ok = () => (e ? err(id, e) : sftp.status(id, STATUS_CODE.OK)); if (opts.lag) setTimeout(ok, opts.lag); else ok(); });
          });
          sftp.on('CLOSE', (id, h) => {
            const k = h.readUInt32BE(0);
            const o = handles.get(k);
            handles.delete(k);
            if (o && o.fd != null) fs.close(o.fd, () => sftp.status(id, STATUS_CODE.OK));
            else sftp.status(id, STATUS_CODE.OK);
          });
          sftp.on('MKDIR', (id, p) => fs.mkdir(toDisk(p), (e) => (e ? err(id, e) : sftp.status(id, STATUS_CODE.OK))));
          sftp.on('RMDIR', (id, p) => fs.rmdir(toDisk(p), (e) => (e ? err(id, e) : sftp.status(id, STATUS_CODE.OK))));
          sftp.on('REMOVE', (id, p) => fs.unlink(toDisk(p), (e) => (e ? err(id, e) : sftp.status(id, STATUS_CODE.OK))));
          sftp.on('RENAME', (id, a, b) => fs.rename(toDisk(a), toDisk(b), (e) => (e ? err(id, e) : sftp.status(id, STATUS_CODE.OK))));
          sftp.on('SETSTAT', (id, p, attrs) => {
            try {
              if (attrs.mtime) fs.utimesSync(toDisk(p), attrs.atime || attrs.mtime, attrs.mtime);
              if (attrs.mode != null && W) (W.chmod = W.chmod || []).push([dec(p), (attrs.mode & 0o7777).toString(8)]);
              if (attrs.mode != null) fs.chmodSync(toDisk(p), attrs.mode);
              sftp.status(id, STATUS_CODE.OK);
            } catch (e) { err(id, e); }
          });
          sftp.on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
        });
      });
    });
    client.on('error', () => {});
  });
  return srv.listen(port, '127.0.0.1', () => console.log(`SSH/SFTP test server (${enc}) on 127.0.0.1:${port}  root=${root}`));
}

module.exports = { shPath, startServer, USER, PASS };

// 직접 실행할 때만 기본 서버들을 띄운다 (test/integration4.js 는 따로 띄움)
if (require.main === module && process.argv[2] === 'pwtest') {
  // test/integration4.js 가 매번 새로 띄우는 비밀번호 변경 시험 서버 (비밀번호가 처음 상태)
  const S = require('./lib/servers');
  startServer(2235, 'utf8', S.dir('root-utf8'), { expire: 'shell' });
  startServer(2236, 'utf8', S.dir('root-utf8'), { expire: 'kbd' });
  startServer(2237, 'utf8', S.dir('root-utf8'), { warn: 5 });
} else if (require.main === module) {
  const S = require('./lib/servers');
  startServer(S.port(2222), 'utf8', S.dir('root-utf8'));
  startServer(S.port(2223), 'euc-kr', S.dir('root-euckr'));
  startServer(S.port(2224), 'mixed', S.dir('root-mixed'));
  // 비밀번호 변경 시험용 (비밀번호가 바뀌면 서버를 다시 켤 때까지 새 비밀번호로만 들어감)
  startServer(S.port(2225), 'utf8', S.dir('root-utf8'), { expire: 'shell' });
  startServer(S.port(2226), 'utf8', S.dir('root-utf8'), { expire: 'kbd' });
  startServer(S.port(2227), 'utf8', S.dir('root-utf8'), { warn: 5 });
}
