'use strict';
/**
 * 오류 메시지에 "어떻게 하면 되는지" 한 줄을 붙인다. (처음 쓰는 사람용)
 * 이미 해결 안내가 붙어 있으면 그대로 둔다.
 */
const HINTS = [
  // 클라우드 저장소 (아래의 "로그인 실패"·"권한" 보다 먼저 본다)
  [/액세스 키|비밀 키/,
    '액세스 키와 비밀 키를 저장소 관리 화면에서 다시 복사해 넣으세요. 둘 다 맞다면 서비스 주소와 지역(region)을 확인하세요.'],
  [/지역\(region\)이 맞지 않습니다/,
    '서버 편집에서 지역을 위에 적힌 값으로 바꾸세요. 적힌 값이 없으면 저장소 관리 화면에서 버킷의 지역을 확인하세요.'],
  [/버킷 목록을 볼 수 없습니다/,
    '서버 편집에서 버킷 이름을 적으면 그 버킷만 엽니다.'],
  [/이 키로는 권한이 없습니다/,
    '저장소 관리 화면에서 이 키에 그 버킷·폴더의 권한(목록 보기, 읽기, 쓰기, 지우기)이 있는지 확인하세요. 한 폴더만 볼 수 있는 키라면 서버 편집의 시작 폴더에 그 폴더를 적으세요.'],
  [/버킷이 없습니다/,
    '버킷 이름의 철자와 지역(region)을 확인하세요. MinIO 처럼 직접 운영하는 저장소라면 서버 편집에서 "버킷 이름을 주소 앞에 붙이지 않기"를 켜 보세요.'],
  [/시계가 저장소와/,
    '이 PC 의 날짜와 시간을 맞춘 뒤 다시 연결하세요. (Windows: 설정 → 시간 및 언어 → 지금 동기화)'],
  [/TLS 인증서 검증 실패/,
    '사내에서 직접 만든 인증서라면 그 옵션을 켜세요. 인터넷에 있는 서버라면 주소가 맞는지 먼저 확인하세요.'],
  [/HTTP 423/,
    '다른 사람이 파일을 닫은 뒤 다시 시도하세요.'],
  [/시도 횟수 초과|MaxAuthTries|Too many authentication/i,
    '서버가 허용하는 로그인 시도 횟수를 넘었습니다. 비밀번호 목록을 쓰면 맞는 비밀번호를 위로 올리거나 틀린 항목을 지우세요.'],
  [/인증 실패|로그인 실패|\b530\b|All configured authentication methods failed|authentication/i,
    '사용자 이름과 비밀번호를 확인하세요 (대소문자, 한/영 상태). 키로 로그인하는 서버라면 서버 편집 → 고급 설정에서 개인키를 지정하세요.'],
  [/privateKey|private key|Unsupported key|Cannot parse|passphrase/i,
    '개인키 파일 형식을 읽지 못했거나 키 암호가 필요합니다. 서버 편집 → 고급 설정의 "키 암호"를 확인하세요. PuTTY(.ppk) 키는 PuTTYgen 에서 OpenSSH 형식으로 내보내 쓰세요.'],
  [/ECONNREFUSED|연결 거부/,
    '서버 주소와 포트가 맞는지, 서버에서 SSH(보통 22번)·FTP(보통 21번) 서비스가 켜져 있는지 확인하세요.'],
  [/ENOTFOUND|EAI_AGAIN|주소를 찾을 수 없/,
    '서버 주소 철자를 확인하거나 IP 주소로 넣어 보세요. 사내 서버라면 VPN 연결이 필요할 수 있습니다.'],
  [/EHOSTUNREACH|ENETUNREACH|ENETDOWN/,
    '네트워크로 서버에 닿을 수 없습니다. 인터넷·VPN 연결과 서버 주소를 확인하세요.'],
  [/ETIMEDOUT|Timed out|연결 시간 초과|Timeout/i,
    '서버가 응답하지 않습니다. 주소·포트가 맞는지, 방화벽이나 VPN 이 필요한 망인지 확인하세요.'],
  [/ECONNRESET|ECONNABORTED|연결이 닫혔습니다|Connection lost|socket hang up|EPIPE/i,
    '서버가 연결을 끊었습니다. 접속 허용 IP 제한이나 동시 접속 수 제한일 수 있습니다. 잠시 후 다시 연결해 보세요.'],
  [/ENOSPC|No space|\b552\b|disk full|quota/i,
    '저장 공간(디스크 용량·할당량)이 부족합니다. 공간을 비운 뒤 다시 시도하세요.'],
  [/EBUSY|being used by another process|사용 중/i,
    '다른 프로그램이 그 파일을 열고 있습니다. 닫고 다시 시도하세요.'],
  [/권한이 없습니다|Permission denied|EACCES|EPERM|\b553\b/i,
    '이 계정에는 그 파일·폴더 권한이 없습니다. 다른 폴더를 쓰거나 서버 관리자에게 권한을 요청하세요. (서버는 우클릭 → 권한 변경으로 바꿀 수 있는 경우도 있습니다)'],
  [/파일이나 폴더가 없습니다|ENOENT|No such file|\b550\b.*(not found|No such)/i,
    '다른 곳에서 지워졌거나 이름이 바뀌었을 수 있습니다. 새로고침(F5) 해 보세요.'],
  [/연결이 끊어졌습니다|파일 세션이 없습니다/,
    '⟳ 다시 연결 버튼을 누르거나 Ctrl+Shift+R 을 누르세요.'],
];

function withHint(msg) {
  msg = String(msg || '');
  if (/\n→ /.test(msg) || /\(우클릭 → /.test(msg)) return msg;
  for (const [re, hint] of HINTS) if (re.test(msg)) return msg + '\n→ ' + hint;
  return msg;
}

module.exports = { withHint };
