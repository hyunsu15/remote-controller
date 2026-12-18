'use strict';
/**
 * npm run dist 전에 실행 (predist).
 * dist 바로 아래의 예전 버전 배포 파일(.exe/.zip/.pdf)을 지운다.
 * 지금 package.json 버전의 파일은 남긴다. 예전 배포본은 GitHub Release 에 있다.
 */
const fs = require('fs');
const path = require('path');

const dist = path.join(__dirname, '..', 'dist');
if (!fs.existsSync(dist)) process.exit(0);
const { version } = require('../package.json');
const esc = version.replace(/\./g, '\\.');
// RemoteManager-1.5.0-portable.exe / -1.5.0-dev-portable.exe 만 지금 버전.
// 1.5.0 일 때 1.5.0-beta.1, 1.5.01 같은 것은 예전 것으로 본다
const current = new RegExp(`-${esc}(-dev)?-portable\\.[a-z]+$`, 'i');

for (const name of fs.readdirSync(dist)) {
  const p = path.join(dist, name);
  if (!/\.(exe|zip|pdf)$/i.test(name) || !fs.statSync(p).isFile()) continue;
  if (current.test(name)) continue;
  fs.unlinkSync(p);
  console.log('지움 (예전 버전): dist/' + name);
}
