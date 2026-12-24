'use strict';
/** npm install 뒤에: node-pty 의 맥용 도우미가 실행 권한 없이 배포되어, 그대로 두면 내 PC 터미널이 열리지 않는다 */
const fs = require('fs');
const path = require('path');

if (process.platform === 'darwin') {
  for (const arch of ['arm64', 'x64']) {
    const f = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds', 'darwin-' + arch, 'spawn-helper');
    if (fs.existsSync(f)) fs.chmodSync(f, 0o755);
  }
}
