'use strict';
/**
 * 윈도우 포터블 exe 만들기 (npm run dist 와 GitHub Actions 가 같이 쓴다).
 *   node scripts/build-win.js [만들 파일 이름]
 *  1) electron-builder 로 앱 폴더(dist/win-unpacked)를 만들고
 *  2) 윈도우에 들어 있는 C# 컴파일러로 실행기(scripts/win-launcher)를 만들어
 *  3) 앱 폴더를 압축해 실행기 뒤에 붙인다
 */
const { spawnSync } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');
const { version } = require('../package.json');

if (process.platform !== 'win32') { console.error('윈도우에서만 만들 수 있습니다.'); process.exit(1); }
const root = path.join(__dirname, '..'), src = path.join(__dirname, 'win-launcher');
const dist = path.join(root, 'dist'), tmp = path.join(dist, 'launcher'), app = path.join(dist, 'win-unpacked');
const out = path.join(dist, process.argv[2] || `RemoteManager-${version}-portable.exe`);
const csc = path.join(process.env.windir || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root, ...opts });
  if (r.status !== 0) { console.error(`실패: ${path.basename(cmd)} ${r.error ? r.error.message : '(코드 ' + r.status + ')'}`); process.exit(r.status || 1); }
}
const compile = (exe, files, more = []) => run(csc, ['/nologo', '/codepage:65001', '/utf8output', '/o+', '/platform:x64', '/warnaserror+', '/out:' + path.join(tmp, exe), ...more, ...files.map((f) => path.resolve(src, f))]);

run(process.execPath, [require.resolve('electron-builder/cli.js'), '--win', 'dir', '--publish', 'never']);

fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
const num = version.split('-')[0] + '.0';
const info = path.join(tmp, 'Info.cs');
fs.writeFileSync(info, '\ufeff' + ['Title("RemoteManager")', 'Product("RemoteManager")', `FileVersion("${num}")`, `InformationalVersion("${version}")`].map((x) => `[assembly: System.Reflection.Assembly${x}]`).join('\n') + '\n');

compile('icon.exe', ['Icon.cs']);
const ico = path.join(tmp, 'app.ico');
run(path.join(tmp, 'icon.exe'), [path.join(app, 'RemoteManager.exe'), ico]);
compile('pack.exe', ['Pack.cs', 'Payload.cs']);
compile('launcher.exe', ['Launcher.cs', 'Payload.cs', 'Remover.cs', info],
  ['/target:winexe', '/win32icon:' + ico, '/win32manifest:' + path.join(src, 'app.manifest'), '/r:Microsoft.VisualBasic.dll']);
// 압축 방법이 바뀌면 모아 둔 것을 쓰지 않도록 폴더 이름에 압축 코드의 해시를 넣는다. GitHub 에서는 늘 처음부터
const keep = path.join(dist, 'pack-cache'), code = createHash('sha256').update(fs.readFileSync(path.join(src, 'Payload.cs'))).digest('hex').slice(0, 12);
if (fs.existsSync(keep)) for (const n of fs.readdirSync(keep)) if (n !== code) fs.rmSync(path.join(keep, n), { recursive: true, force: true });
console.log('압축하는 중… (처음에는 1~3분, 다음부터는 바뀐 것만)');
run(path.join(tmp, 'pack.exe'), [path.join(tmp, 'launcher.exe'), app, version, out, path.join(keep, code)]);
fs.rmSync(tmp, { recursive: true, force: true });
console.log('만들었습니다: ' + path.relative(root, out));
