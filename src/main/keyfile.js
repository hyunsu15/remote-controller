'use strict';
/**
 * 로그인에 쓰는 개인키 파일을 미리 읽어 본다. 못 쓰는 키를 그대로 보내면 서버의 "로그인 거부"로만 보여서,
 * 왜 못 쓰는지와 어떻게 고치는지를 접속하기 전에 알린다.
 */
const fs = require('fs');
const { utils } = require('ssh2');

const MAX = 1024 * 1024; // 키 파일은 몇 KB 다. 엉뚱한 큰 파일을 고르면 읽지 않는다
const PPK = 'PuTTY 형식(.ppk) 키라서 바로 쓸 수 없습니다.\n→ PuTTYgen 에서 이 키를 열고 Conversions → Export OpenSSH key 로 저장한 파일을 고르세요.';

/** 반환 { state, message, data }. state: ok | missing | ppk | locked(암호 필요) | badpass | public | bad */
function inspectKey(file, passphrase) {
  let data;
  try {
    if (fs.statSync(file).size > MAX) return { state: 'bad', message: '키 파일이 아닌 것 같습니다 (너무 큽니다).\n→ 서버를 준 곳에서 받은 .pem 파일이나 id_rsa · id_ed25519 같은 파일을 고르세요.' };
    data = fs.readFileSync(file);
  } catch (e) {
    return { state: 'missing', message: e.code === 'ENOENT' ? `키 파일이 없습니다: ${file}\n→ 파일을 옮겼거나 지웠다면 다시 고르세요.` : `키 파일을 읽을 수 없습니다: ${file}\n→ 파일 권한을 확인하거나 다른 폴더로 옮긴 뒤 다시 고르세요.` };
  }
  const r = utils.parseKey(data, passphrase || undefined);
  if (!(r instanceof Error)) {
    if ((Array.isArray(r) ? r[0] : r).isPrivateKey()) return { state: 'ok', message: '', data };
    return { state: 'public', message: '공개키(.pub) 파일입니다. 로그인에는 짝이 되는 개인키가 필요합니다.\n→ 같은 폴더에서 이름 끝에 .pub 이 없는 파일을 고르세요.' };
  }
  const head = data.subarray(0, 4096).toString('latin1');
  const ppk = head.startsWith('PuTTY-User-Key-File');
  if (/no passphrase given|passphrase.*required/i.test(r.message)) return { state: 'locked', message: '암호가 걸린 키입니다.\n→ "키 암호" 칸에 이 키의 암호를 넣으세요.' };
  if (ppk && !/integrity|passphrase/i.test(r.message)) return { state: 'ppk', message: PPK };
  if (passphrase && (/passphrase|integrity|decrypt|bad decrypt/i.test(r.message) || /ENCRYPTED/.test(head))) return { state: 'badpass', message: '키 암호가 맞지 않습니다.\n→ "키 암호"를 다시 넣으세요. 서버 비밀번호와는 다른 암호입니다.' };
  return ppk ? { state: 'ppk', message: PPK } : { state: 'bad', message: '키 파일로 읽을 수 없는 파일입니다.\n→ "-----BEGIN … PRIVATE KEY-----" 로 시작하는 파일(.pem, id_rsa, id_ed25519 등)을 고르세요.' };
}

module.exports = { inspectKey };
