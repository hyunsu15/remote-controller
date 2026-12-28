'use strict';
/**
 * 바뀐 파일과 관련된 테스트 고르기.
 * - Node 테스트: 그 테스트가 (건너건너) require 하는 파일이 바뀌면 고른다.
 * - 화면 테스트: 아래 표를 따른다. 표에 없는 파일이 바뀌면 화면 테스트를 모두 고른다 (빠뜨리는 것보다 낫다).
 */
const fs = require('fs'), path = require('path');

const SRC = {
  'renderer/address.js': ['cloud', 'edit', 'ux'], 'renderer/batch.js': ['polish'], 'renderer/bookmarks.js': ['main', 'local'],
  'renderer/dock.js': ['open', 'main', 'ux', 'sync'], 'renderer/files.js': ['cloud', 'edit', 'editor', 'backups', 'open', 'xfer', 'safe', 'main', 'sync', 'local', 'ux'],
  'renderer/editor.js': ['editor'], 'renderer/diffview.js': ['editor', 'backups'], 'renderer/deploy.js': ['deploy'], 'renderer/backups.js': ['backups', 'xfer', 'sync'],
  'renderer/keys.js': ['term', 'first', 'safe', 'localterms'], 'renderer/localfiles.js': ['local', 'localterms', 'main'], 'renderer/localterm.js': ['local', 'localterms'],
  'renderer/openwith.js': ['edit', 'editor', 'main'], 'renderer/pathcomplete.js': ['main'], 'renderer/preview.js': ['polish', 'main'],
  'renderer/profiles.js': ['cloud', 'connect', 'dialog', 'ux', 'safe', 'polish', 'first', 'sync', 'main'], 'renderer/pwchange.js': ['connect', 'main', 'term'],
  'renderer/quickopen.js': ['main'], 'renderer/scripts.js': ['deploy', 'safe', 'connect', 'main'], 'renderer/search.js': ['main'],
  'renderer/settings.js': ['light', 'editor', 'backups', 'dialog', 'safe', 'term', 'main'], 'renderer/sync.js': ['sync', 'backups'], 'renderer/tail.js': ['main'],
  'renderer/terminal.js': ['light', 'term', 'open', 'first', 'connect', 'main'], 'renderer/termfind.js': ['term'], 'renderer/termsuggest.js': ['main'], 'renderer/termlight.js': ['light', 'term', 'deploy'], 'main/startup.js': ['light'],
  'renderer/transfers.js': ['backups', 'xfer', 'connect', 'first'],
  'main/convert.js': ['main'], 'main/editor.js': ['edit', 'editor', 'backups'], 'main/texteditor.js': ['editor'], 'main/backups.js': ['backups', 'deploy'], 'main/backup-ipc.js': ['backups'],
  'main/deploy.js': ['deploy'], 'main/deploysteps.js': ['deploy'], 'main/s3fs.js': ['cloud'], 'main/webdavfs.js': ['cloud'], 'main/cloudhttp.js': ['cloud'], 'main/sigv4.js': ['cloud'], 'main/xml.js': ['cloud'], 'main/external.js': ['ux'], 'main/localfs.js': ['local'], 'main/localterm.js': ['local', 'localterms'],
  'main/opener.js': ['main', 'edit'], 'main/pwchange.js': ['connect', 'main', 'term'], 'main/scheduler.js': ['deploy', 'main'], 'main/scripts.js': ['deploy', 'safe', 'main'],
  'main/search.js': ['main'], 'main/sync.js': ['sync'], 'main/tail.js': ['main'], 'main/transfer.js': ['backups', 'deploy', 'xfer', 'sync', 'main', 'connect'],
};

/** 파일이 require 하는 프로젝트 안의 파일들 (건너건너) */
function deps(file, seen = new Set()) {
  file = path.resolve(file);
  if (seen.has(file) || !fs.existsSync(file)) return seen;
  seen.add(file);
  if (!file.endsWith('.js')) return seen;
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?:require|fork)\(\s*(?:path\.join\(__dirname,\s*)?['"]([^'"]+)['"]/g)) {
    if (!/^\.|\.js$/.test(m[1])) continue;
    const p = path.resolve(path.dirname(file), m[1]);
    deps(fs.existsSync(p + '.js') ? p + '.js' : p, seen);
  }
  return seen;
}

/** 실행 결과에 영향이 없는 파일 */
const ignore = (f) => /\.(md|txt|pdf)$/i.test(f) && !f.startsWith('test/') || /^(scripts|\.github|\.claude)\//.test(f) || f === '.gitignore';

/**
 * tests: [{ name, file, gui }], changed: 저장소 기준 경로들. 반환: 고른 테스트 이름 Set
 */
function select(root, tests, changed) {
  const out = new Set();
  const list = changed.map((f) => f.replace(/\\/g, '/')).filter((f) => !ignore(f));
  const all = (pred) => tests.filter(pred).forEach((t) => out.add(t.name));
  for (const f of list) {
    if (/^package(-lock)?\.json$/.test(f) || f === 'test/run.js') { all(() => true); break; }
    const abs = path.join(root, f);
    for (const t of tests) if (t.file === abs || (!t.gui || !f.startsWith('src/')) && t.deps.has(abs)) out.add(t.name);
    if (!f.startsWith('src/')) continue;
    const key = f.slice(4);
    const same = 'gui-' + path.basename(f, '.js');
    if (SRC[key]) { const want = new Set(SRC[key].map((n) => 'gui-' + n).concat(same)); all((t) => t.gui && want.has(t.name)); }
    else all((t) => t.gui);
  }
  return out;
}

module.exports = { select, deps, SRC };
