'use strict';
/**
 * 시험용 SSH·FTP 서버(sftp-server.js, ftp-server.py)의 포트와 폴더.
 * run.js 는 이것을 쓰는 테스트마다 서버와 폴더를 따로 마련하고(RM_SERVER_SHIFT, RM_SERVER_DIR) 동시에 돌린다.
 * 환경 변수가 없으면(테스트 하나를 직접 실행할 때) 기본 포트와 test 폴더를 쓴다.
 */
const fs = require('fs'), path = require('path');
const SHIFT = +process.env.RM_SERVER_SHIFT || 0, BASE = process.env.RM_SERVER_DIR || path.join(__dirname, '..');
const DIRS = ['root-utf8', 'root-euckr', 'ftp-utf8', 'ftp-euckr'];

/** 기본 포트(2222~2227, 2121·2122) → 이 테스트가 쓸 포트 */
const port = (n) => n + SHIFT;
/** 서버 폴더. 예: dir('root-utf8', 'a.log') */
const dir = (...names) => path.join(BASE, ...names);

/** fs.cpSync 는 쓰지 않는다: 영문 윈도우의 Node 22 에서 한글 이름을 만나면 아무 말 없이 꺼지는 것으로 보인다 (GitHub 자동 테스트) */
function copy(from, to) {
  if (!fs.statSync(from).isDirectory()) return fs.copyFileSync(from, to);
  fs.mkdirSync(to, { recursive: true });
  for (const n of fs.readdirSync(from)) copy(path.join(from, n), path.join(to, n));
}

/** 저장소에 있는 처음 파일들(보고서, 한글폴더)로 새 서버 폴더를 만든다 */
function fresh(to) {
  fs.rmSync(to, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  for (const d of DIRS) {
    fs.mkdirSync(path.join(to, d), { recursive: true });
    for (const n of ['보고서_2026.txt', '한글폴더']) copy(path.join(__dirname, '..', d, n), path.join(to, d, n));
  }
}

module.exports = { port, dir, fresh };
