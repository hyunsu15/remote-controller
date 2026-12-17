'use strict';
/**
 * ssh2 의 SFTP 클라이언트는 파일명을 UTF-8 로 고정해서 주고받는다.
 * EUC-KR / CP949 서버를 지원하기 위해, SFTP.js 를 로드할 때 소스를 변형하여
 * 경로/파일명을 "latin1(바이트 그대로)" 문자열로 주고받도록 바꾼다.
 * 실제 문자 인코딩 변환은 encoding.js 에서 우리가 직접 수행한다.
 *
 * 반드시 ssh2 를 require 하기 전에 이 파일을 require 해야 한다.
 */
const Module = require('module');
const path = require('path');
const fs = require('fs');

const TARGET = path.join('ssh2', 'lib', 'protocol', 'SFTP.js');
const PATH_VARS = ['path', 'filename', 'oldPath', 'newPath', 'linkPath', 'targetPath'];

function transform(src) {
  let out = src;
  for (const v of PATH_VARS) {
    out = out.split(`Buffer.byteLength(${v})`).join(`Buffer.byteLength(${v}, 'latin1')`);
    out = out.split(`buf.utf8Write(${v},`).join(`buf.latin1Write(${v},`);
  }
  // 클라이언트 NAME 응답(readdir / realpath / readlink) 의 filename, longname 을 latin1 로 읽는다.
  const rd = (name) => `const ${name} = bufferParser.readString(true);`;
  const wr = (name) =>
    `const ${name} = ((b) => (b === undefined ? undefined : b.toString('latin1')))(bufferParser.readString());`;
  const clientStart = out.indexOf('const CLIENT_HANDLERS');
  const serverStart = out.indexOf('const SERVER_HANDLERS');
  if (clientStart < 0 || serverStart < 0) throw new Error('ssh2 SFTP.js 구조가 예상과 다릅니다.');
  let client = out.slice(clientStart, serverStart);
  for (const n of ['filename', 'longname']) {
    if (!client.includes(rd(n))) throw new Error('ssh2 SFTP.js 패치 실패: ' + n);
    client = client.split(rd(n)).join(wr(n));
  }
  out = out.slice(0, clientStart) + client + out.slice(serverStart);
  return out;
}

const origJs = Module._extensions['.js'];
Module._extensions['.js'] = function (module, filename) {
  if (filename.endsWith(TARGET)) {
    const src = fs.readFileSync(filename, 'utf8');
    module._compile(transform(src), filename);
    return;
  }
  return origJs(module, filename);
};

module.exports = { transform };
