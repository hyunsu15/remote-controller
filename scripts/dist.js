'use strict';
/**
 * npm run dist: 로컬 exe 빌드.
 * 버전은 푸시(릴리스)할 때만 올린다. 그래서
 *  - 지금 커밋이 vX.Y.Z 태그이고 고친 파일이 없으면 → RemoteManager-X.Y.Z-portable.exe (배포본과 같음)
 *  - 그 밖(푸시 전 작업)                         → RemoteManager-X.Y.Z-dev-portable.exe
 * GitHub Actions 는 이 스크립트를 쓰지 않고 build-win.js 를 바로 부른다. 맥·리눅스는 거기서만 만든다.
 */
const { execSync, spawnSync } = require('child_process');
const { version } = require('../package.json');

let release = false;
try {
  const tags = execSync('git tag --points-at HEAD', { encoding: 'utf8' }).split(/\s+/);
  const dirty = execSync('git status --porcelain --untracked-files=no', { encoding: 'utf8' }).trim();
  release = tags.includes('v' + version) && !dirty;
} catch (_) { /* git 이 없으면 dev 로 */ }

const name = `RemoteManager-${version}${release ? '' : '-dev'}-portable.exe`;
console.log(`빌드: dist/${name}${release ? ' (릴리스와 같은 버전)' : ' (푸시 전 작업본)'}`);
const args = process.platform === 'win32' ? [require('path').join(__dirname, 'build-win.js'), name] : [require.resolve('electron-builder/cli.js'), '--publish', 'never'];
const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
