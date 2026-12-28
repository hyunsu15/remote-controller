'use strict';
/**
 * 메모리를 적게 쓰도록 켜질 때 정하는 것들. main.js 가 가장 먼저 부른다 (앱이 준비된 뒤에는 바꿀 수 없다).
 * - 그래픽 가속: 끄면 40MB 쯤 준다. 화면이 끊기는 PC 를 위해 설정에서 켤 수 있고, 다음에 켤 때 적용된다 (startup.json)
 * - 파일 작업 스레드: 윈도우에서는 하나에 8MB 씩 잡는다. Node 기본은 4개인데 2개로. 이것도 설정에서 바꾼다
 */
const { app } = require('electron');
const dns = require('dns');
const fs = require('fs');
const path = require('path');

const file = () => path.join(app.getPath('userData'), 'startup.json');
const DEFAULTS = { gpu: false, threads: 2 };
const THREADS = [2, 4, 8];

function get() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file(), 'utf8')) || {}; } catch (_) {}
  return pick(DEFAULTS, saved);
}

/** 쓸 수 있는 값만 골라 바꾼다 */
function pick(base, o) {
  return { gpu: typeof o.gpu === 'boolean' ? o.gpu : base.gpu, threads: THREADS.includes(o.threads) ? o.threads : base.threads };
}

function set(patch) {
  const next = pick(get(), patch || {});
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next));
  return next;
}

let threads = DEFAULTS.threads;
let pooled = process.platform !== 'win32' || !!process.env.UV_THREADPOOL_SIZE; // 쓰는 사람이 정해 두었으면 그대로
/**
 * 파일 작업 스레드를 정한 수만큼 만든다. 스레드는 처음 쓸 때 한꺼번에 생기므로 그 직전에 부른다 (안 쓰면 메모리도 안 쓴다).
 * 환경 변수는 바로 지운다: 남겨 두면 여기서 연 셸과 프로그램이 물려받는다
 */
function smallPool() {
  if (pooled) return;
  pooled = true;
  process.env.UV_THREADPOOL_SIZE = String(threads);
  fs.stat('.', () => {}); // 이때 스레드가 생긴다
  delete process.env.UV_THREADPOOL_SIZE;
}

function init() {
  const s = get();
  threads = s.threads;
  if (!s.gpu) app.disableHardwareAcceleration();
  const { lookup } = dns; // 서버 이름을 찾는 것도 같은 스레드를 쓴다
  dns.lookup = function (...a) { smallPool(); return lookup.apply(this, a); };
}

module.exports = { init, get, set, smallPool };
