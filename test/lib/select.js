'use strict';
/**
 * 바뀐 파일과 관련된 테스트 고르기.
 * - Node 테스트: 그 테스트가 (건너건너) require 하는 파일이 바뀌면 고른다.
 * - 화면 테스트: 아래 표를 따른다. 표에 없는 파일이 바뀌면 화면 테스트를 모두 고른다 (빠뜨리는 것보다 낫다).
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const SRC = {
  'renderer/batch.js': ['polish', 'novice'], 'renderer/address.js': ['cloud', 'edit', 'ux'], 'renderer/bookmarks.js': ['main', 'local'],
  'renderer/dock.js': ['open', 'main', 'ux', 'sync'], 'renderer/files.js': ['welcome', 'daily', 'novice', 'cloud', 'edit', 'editor', 'backups', 'open', 'xfer', 'safe', 'main', 'sync', 'local', 'ux'],
  'renderer/editor.js': ['editor', 'editassist'], 'renderer/editassist.js': ['editor'], 'renderer/editlang.js': ['editassist', 'editor'], 'renderer/editrun.js': ['editassist'], 'renderer/drafts.js': ['editassist', 'editor'], 'renderer/everywhere.js': ['tabsave', 'editassist'], 'renderer/diffview.js': ['editor', 'backups', 'compare'], 'renderer/compare.js': ['compare'], 'renderer/sendto.js': ['move', 'movepc', 'local'], 'renderer/deploy.js': ['deploy'], 'renderer/backups.js': ['novice', 'backups', 'xfer', 'sync'],
  'renderer/keys.js': ['editassist', 'daily', 'novice', 'term', 'first', 'safe', 'localterms'], 'renderer/localfiles.js': ['local', 'localterms', 'main', 'movepc', 'compare'], 'renderer/localterm.js': ['local', 'localterms'],
  'renderer/openwith.js': ['edit', 'editor', 'main'], 'renderer/pathcomplete.js': ['main'], 'renderer/preview.js': ['polish', 'main'],
  'renderer/profiles.js': ['welcome', 'novice', 'cloud', 'connect', 'dialog', 'ux', 'safe', 'polish', 'first', 'sync', 'main'], 'renderer/pwchange.js': ['autopw', 'connect', 'open', 'main', 'term'],
  'renderer/quickopen.js': ['main', 'editassist'], 'renderer/match.js': ['daily', 'editassist'], 'renderer/procs.js': ['procs'], 'main/procs.js': ['procs'], 'renderer/autorefresh.js': ['autorefresh', 'local', 'daily'], 'main/localwatch.js': ['autorefresh'], 'renderer/scripts.js': ['novice', 'deploy', 'safe', 'connect', 'main'], 'renderer/search.js': ['main', 'editassist'],
  'renderer/settings.js': ['editassist', 'novice', 'light', 'editor', 'backups', 'dialog', 'safe', 'term', 'main'], 'renderer/sync.js': ['sync', 'backups'], 'renderer/tail.js': ['main'],
  'renderer/terminal.js': ['welcome', 'daily', 'light', 'term', 'open', 'first', 'connect', 'main'], 'renderer/termfind.js': ['term'], 'renderer/termsuggest.js': ['main'], 'renderer/termlight.js': ['light', 'term', 'deploy'], 'main/startup.js': ['light'], 'main/taskbar.js': ['xfer'],
  'renderer/archive.js': ['archive'], 'main/archive.js': ['archive'], 'main/localarchive.js': ['archive'], 'main/serverarchive.js': ['archive'],
  'renderer/tabsave.js': ['tabsave', 'open', 'main'], 'renderer/notices.js': ['server', 'xfer', 'connect'],
  'renderer/transfers.js': ['daily', 'backups', 'xfer', 'connect', 'first'],
  'main/convert.js': ['main'], 'main/editor.js': ['edit', 'editor', 'backups'], 'main/texteditor.js': ['editor', 'editassist'], 'main/drafts.js': ['editassist', 'editor'], 'main/editrun.js': ['editassist'], 'main/backups.js': ['backups', 'deploy'], 'main/backup-ipc.js': ['backups'],
  'main/deploy.js': ['deploy'], 'main/deploysteps.js': ['deploy'], 'main/s3fs.js': ['cloud'], 'main/webdavfs.js': ['cloud'], 'main/cloudhttp.js': ['cloud'], 'main/sigv4.js': ['cloud'], 'main/xml.js': ['cloud'], 'main/external.js': ['ux'], 'main/localfs.js': ['local'], 'main/localterm.js': ['local', 'localterms'],
  'main/opener.js': ['main', 'edit'], 'main/pwchange.js': ['autopw', 'connect', 'main', 'term'], 'main/pwrotate.js': ['autopw'], 'main/scheduler.js': ['deploy', 'main'], 'main/scripts.js': ['deploy', 'safe', 'main'],
  'main/search.js': ['main'], 'main/sync.js': ['sync', 'compare'], 'main/localcompare.js': ['compare'], 'main/tail.js': ['main'], 'main/transfer.js': ['move', 'backups', 'deploy', 'xfer', 'sync', 'main', 'connect'],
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

/** 파일마다 내용의 짧은 해시. files: 저장소 기준 경로들 */
const snapshot = (root, files) => Object.fromEntries(files.filter((f) => !ignore(f)).sort().flatMap((f) => { try { return [[f, crypto.createHash('sha1').update(fs.readFileSync(path.join(root, f))).digest('base64').slice(0, 12)]]; } catch (_) { return []; } }));
/** 지난번에 통과한 뒤로 관련된 파일이 바뀐 테스트. passed: { 테스트 이름: 그때의 snapshot }. 통과한 적이 없으면 늘 고른다 */
const stale = (root, tests, passed, now) => new Set(tests.filter((t) => {
  const was = passed[t.name]; if (!was) return true;
  return select(root, [t], [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((f) => was[f] !== now[f])).has(t.name);
}).map((t) => t.name));

module.exports = { select, stale, snapshot, deps, SRC };
