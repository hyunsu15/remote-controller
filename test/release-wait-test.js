'use strict';
/** 릴리스에 무엇을 넣을지 정하기 (scripts/release-wait.js) */
const assert = require('assert');
const { decide } = require('../scripts/release-wait');
let n = 0, bad = 0;
const t = (name, fn) => { try { fn(); n++; console.log('  ✔ ' + name); } catch (e) { bad++; console.log('  ✘ ' + name + '\n' + e.stack); } };
const S = { o: ['completed', 'success'], x: ['completed', 'failure'], c: ['completed', 'cancelled'], q: ['queued', null], r: ['in_progress', null] };
/** 'oocoo' → windows, linux, mac-arm64, mac-arm64-b, mac-x64 순서 */
const jobs = (s) => ['windows', 'linux', 'mac-arm64', 'mac-arm64-b', 'mac-x64'].map((name, i) => ({ name, status: S[s[i]][0], conclusion: S[s[i]][1] }));
const go = (s, beta = true, min = 1) => { const d = decide(jobs(s), min * 60e3, beta); return d && (d.fail ? 'fail' : d.use.join() + (d.missing.length ? ' 없음:' + d.missing.join() : '')); };

t('모두 되면 M1 용은 하나만', () => assert.equal(go('ooooo'), 'windows,linux,mac-arm64,mac-x64'));
t('M1 한쪽이 배정받지 못하고 있어도 다른 쪽으로 바로', () => { assert.equal(go('ooqoo'), 'windows,linux,mac-arm64-b,mac-x64'); assert.equal(go('oooqo', false), 'windows,linux,mac-arm64,mac-x64'); });
t('M1 이 하나도 안 됐으면 기다린다', () => { assert.equal(go('ooqco'), null); assert.equal(go('ooqro', true, 14), null); });
t('M1 이 끝내 안 되면 시험판은 빼고, 정식판은 올리지 않는다', () => { assert.equal(go('oocco'), 'windows,linux,mac-x64 없음:M1 이후 맥'); assert.equal(go('oocco', false), 'fail'); });
t('인텔은 잠깐 기다리고 안 되면 빼고', () => { assert.equal(go('ooooq'), null); assert.equal(go('ooooq', false, 11), 'windows,linux,mac-arm64 없음:인텔 맥'); assert.equal(go('ooooc', false), 'windows,linux,mac-arm64 없음:인텔 맥'); });
t('윈도우·리눅스는 반드시', () => { assert.equal(go('xoooo'), 'fail'); assert.equal(go('ocooo'), 'fail'); assert.equal(go('orooo'), null); });
t('맥에서 켜지지 않으면(실패) 정식판은 올리지 않는다', () => { assert.equal(go('oooxo', false), 'fail'); assert.equal(go('oooox', false), 'fail'); });
t('아직 아무것도 없으면 기다린다', () => assert.equal(decide([], 0, true), null));
console.log(`\n통과 ${n}, 실패 ${bad}`); process.exit(bad ? 1 : 0);
