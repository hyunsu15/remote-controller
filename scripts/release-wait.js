'use strict';
/**
 * 릴리스에 넣을 빌드가 갖춰질 때까지 기다린다 (.github/workflows/release.yml 의 release).
 * GitHub 의 맥은 배정받지 못해 15분 뒤 취소되는 일이 잦다. 그래서 M1 이후용은 두 종류의 맥에 함께 신청하고, 먼저 된 것으로 바로 올린다.
 *   반드시: windows, linux, 그리고 M1 이후 맥용 (시험판은 M1 용이 끝내 안 되면 빼고)
 *   있으면: 인텔 맥용
 */
const ARM = ['mac-arm64', 'mac-arm64-b'], INTEL = 'mac-x64';
const INTEL_WAIT = 10 * 60e3; // 다른 것이 다 된 뒤에도 인텔용을 기다리는 한도 (시작부터)

/** jobs: [{ name, status, conclusion }], waited: 기다린 ms → { fail } | { use: [이름], missing: [이름] } | null(더 기다림) */
function decide(jobs, waited, beta) {
  const of = (n) => jobs.find((j) => j.name === n) || {};
  const ok = (n) => of(n).conclusion === 'success', over = (n) => of(n).status === 'completed';
  const broken = (n) => of(n).conclusion === 'failure'; // 배정받지 못한 것은 cancelled
  for (const n of ['windows', 'linux']) if (over(n) && !ok(n)) return { fail: `${n} 빌드가 되지 않았습니다.` };
  if (!beta) for (const n of [...ARM, INTEL]) if (broken(n)) return { fail: `${n} 빌드가 실패했습니다.` };
  const arm = ARM.find(ok), noArm = ARM.every((n) => over(n) && !ok(n));
  if (noArm && !beta) return { fail: 'M1 이후 맥용을 만들지 못했습니다.' };
  if (!ok('windows') || !ok('linux') || !(arm || noArm)) return null;
  if (!over(INTEL) && waited < INTEL_WAIT) return null;
  return { use: ['windows', 'linux', arm, ok(INTEL) && INTEL].filter(Boolean), missing: [!arm && 'M1 이후 맥', !ok(INTEL) && '인텔 맥'].filter(Boolean) };
}

async function main() {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_REF_NAME, GITHUB_OUTPUT, GH_TOKEN } = process.env;
  const t0 = Date.now();
  let before = '';
  while (Date.now() - t0 < 38 * 60e3) {
    let jobs = [];
    try {
      const r = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/jobs?per_page=50`, { headers: { authorization: `Bearer ${GH_TOKEN}` } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      jobs = (await r.json()).jobs;
    } catch (e) { console.log('다시 물어봅니다:', e.message); }
    const line = jobs.map((j) => `${j.name}:${j.conclusion || j.status}`).join(' ');
    if (line && line !== before) console.log(before = line);
    const d = jobs.length ? decide(jobs, Date.now() - t0, GITHUB_REF_NAME.includes('-')) : null;
    if (d && d.fail) { console.log(`::error::${d.fail}`); process.exit(1); }
    if (d) {
      if (d.missing.length) console.log(`::warning::${d.missing.join(', ')}용 없이 올립니다.`);
      require('fs').appendFileSync(GITHUB_OUTPUT, `use=${d.use.join(' ')}\nmissing=${d.missing.join(', ')}\n`);
      return;
    }
    await new Promise((r) => setTimeout(r, 20e3));
  }
  console.log('::error::빌드가 끝나지 않습니다.'); process.exit(1);
}

module.exports = { decide };
if (require.main === module) main();
