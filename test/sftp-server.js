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
  return origJs(module, filename);
};

const { Server, utils } = require('ssh2');
const { STATUS_CODE } = utils.sftp;

const USER = 'test';
const PASS = '테스트pw';
const hostKey = utils.generateKeyPairSync('ed25519').private;

function startServer(port, enc, root) {
  fs.mkdirSync(root, { recursive: true });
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

  new Server({ hostKeys: [hostKey] }, (client) => {
    let fails = 0;
    // MaxAuthTries 흉내: 비밀번호 3번 틀리면 연결 끊기
    const rejectPw = (ctx) => { if (++fails >= 3) { ctx.reject(); setTimeout(() => client.end(), 10); } else ctx.reject(); };
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password') {
        if (ctx.username === USER && ctx.password === PASS) return ctx.accept();
        return rejectPw(ctx);
      }
      if (ctx.method === 'keyboard-interactive') {
        return ctx.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
          if (ctx.username === USER && answers[0] === PASS) ctx.accept(); else rejectPw(ctx);
        });
      }
      ctx.reject(['password', 'keyboard-interactive']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (a) => a && a());
        session.on('window-change', (a) => a && a());
        session.on('env', (a) => a && a());
        session.on('exec', (acceptExec, _rej, info) => {
          const s = acceptExec();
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
          const out = `실행: ${info.command}\n결과: 안녕하세요 (${enc})\n`;
          s.write(iconv.encode(out, cenc));
          if (/fail/.test(info.command)) { s.stderr.write(iconv.encode("오류 발생\n", cenc)); s.exit(3); }
          else s.exit(0);
          s.end();
        });
        session.on('shell', (acceptShell) => {
          const s = acceptShell();
          const w = (t) => s.write(iconv.encode(t, cenc));
          w(`테스트 서버에 오신 것을 환영합니다 (${enc})\r\n$ `);
          let line = Buffer.alloc(0);
          let mode = 'sh';
          let prompt = '$ ';
          s.on('data', (d) => {
            for (const b of d) {
              if (b === 13) {
                const cmd = iconv.decode(line, cenc);
                line = Buffer.alloc(0);
                s.write('\r\n');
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
                if (cmd) w(`입력한 명령: ${cmd}\r\n한글 출력 테스트: 가나다라마바사 ㄱㄴㄷ 뷁\r\n`);
                w(prompt);
              } else if (b === 127) {
                if (line.length) { line = line.subarray(0, -1); s.write('\b \b'); }
              } else {
                line = Buffer.concat([line, Buffer.from([b])]);
                if (mode !== 'su') s.write(Buffer.from([b])); // 비밀번호는 화면에 안 보이게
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
            if (o.done) return sftp.status(id, STATUS_CODE.EOF);
            o.done = true;
            const list = [];
            for (const n of o.names) {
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
            fs.open(toDisk(p), f, (e, fd) => (e ? err(id, e) : sftp.handle(id, newHandle({ fd }))));
          });
          sftp.on('FSTAT', (id, h) => { const o = getH(h); fs.fstat(o.fd, (e, st) => (e ? err(id, e) : sftp.attrs(id, toAttrs(st)))); });
          sftp.on('READ', (id, h, off, len) => {
            const o = getH(h);
            const buf = Buffer.alloc(len);
            fs.read(o.fd, buf, 0, len, off, (e, n) => {
              if (e) return err(id, e);
              if (n === 0) return sftp.status(id, STATUS_CODE.EOF);
              sftp.data(id, buf.subarray(0, n));
            });
          });
          sftp.on('WRITE', (id, h, off, data) => {
            const o = getH(h);
            fs.write(o.fd, data, 0, data.length, off, (e) => (e ? err(id, e) : sftp.status(id, STATUS_CODE.OK)));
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
              if (attrs.mode != null) fs.chmodSync(toDisk(p), attrs.mode);
              sftp.status(id, STATUS_CODE.OK);
            } catch (e) { err(id, e); }
          });
          sftp.on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
        });
      });
    });
    client.on('error', () => {});
  }).listen(port, '127.0.0.1', () => console.log(`SSH/SFTP test server (${enc}) on 127.0.0.1:${port}  root=${root}`));
}

const base = __dirname;
startServer(2222, 'utf8', path.join(base, 'root-utf8'));
startServer(2223, 'euc-kr', path.join(base, 'root-euckr'));
startServer(2224, 'mixed', path.join(base, 'root-mixed'));
