'use strict';
/** 로그의 글자 읽기: 줄마다 인코딩을 판단하는지. 어디서 끊겨 와도 같은지, 섞인 줄·깨진 줄 하나가 나머지를 막지 않는지 */
const assert = require('assert'), iconv = require('iconv-lite');
const { LineDecoder } = require('../src/main/encoding'), { TailSession } = require('../src/main/tail');
let ok = 0, bad = 0;
const t = async (n, f) => { try { await f(); ok++; console.log('  ✔ ' + n); } catch (e) { bad++; console.log('  ✘ ' + n + '\n    ' + (e.stack || e)); } };
const u = (s) => Buffer.from(s), k = (s) => iconv.encode(s, 'cp949'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (parts) => { const d = new LineDecoder(); const s = parts.map((p) => d.write(p)).join('') + d.rest(true); return [s, d.seen]; };
const tail = () => { const ev = [], x = new TailSession('a', { encoding: 'auto' }, '/l', { lines: 0 }, (ch, _i, s) => ev.push([ch, s])); return { x, ev, text: () => ev.filter((e) => e[0] === 'tail:data').map((e) => e[1]).join('') }; };

(async () => {
  await t('UTF-8 · EUC-KR · 영문 로그', () => {
    assert.deepStrictEqual(read([u('서버 시작\n오류 발생\n')]), ['서버 시작\n오류 발생\n', 'utf8']);
    assert.deepStrictEqual(read([k('서버 시작\n오류 발생\n')]), ['서버 시작\n오류 발생\n', 'cp949']);
    assert.deepStrictEqual(read([u('INFO ok\n')]), ['INFO ok\n', null]);
  });
  await t('섞인 로그는 줄마다', () => {
    const got = read([Buffer.concat([u('INFO a\n서버 시작\n'), k('INFO 오류 발생\n'), u('끝 ERROR x\n'), k('다시 시작\n')])]);
    assert.deepStrictEqual(got, ['INFO a\n서버 시작\nINFO 오류 발생\n끝 ERROR x\n다시 시작\n', 'mixed']);
  });
  await t('한글이 아닌 깨진 바이트가 있어도 나머지가 나옴', () => {
    const [s] = read([Buffer.concat([u('INFO a\n'), Buffer.from([0x63, 0xe9, 10, 0xff, 0xfe, 10]), u('ERROR b\n서버\n')])]);
    assert.ok(/^INFO a\nc.\n..?\nERROR b\n서버\n$/.test(s), JSON.stringify(s));
  });
  await t('글자가 잘린 UTF-8 줄을 EUC-KR 로 읽지 않음', () => {
    const [s, seen] = read([Buffer.concat([u('주문 처리 실패 상세 내용'), u('가').subarray(0, 2), u('\n')])]);
    assert.ok(s.startsWith('주문 처리 실패 상세 내용'), s); assert.strictEqual(seen, 'utf8');
  });
  await t('어디서 끊겨 와도 같음 (한 바이트씩까지)', () => {
    const want = 'INFO a\n서버 시작 €\n오류 발생 똠방각하\n\n끝 ✔\n줄바꿈 없는 끝', raw = Buffer.concat([u('INFO a\n서버 시작 €\n'), k('오류 발생 똠방각하\n'), u('\n끝 ✔\n줄바꿈 없는 끝')]);
    for (let n = 1; n < 12; n++) { const parts = []; for (let i = 0; i < raw.length; i += n) parts.push(raw.subarray(i, i + n)); assert.strictEqual(read(parts)[0], want, n + '바이트씩'); }
  });
  await t('줄바꿈이 오지 않으면 잠깐 뒤 온 데까지, 잘린 글자는 다음에', async () => {
    for (const [name, enc] of [['UTF-8', u], ['EUC-KR', k]]) {
      const { x, text } = tail(), b = enc('진행 중 계속'); x.push(b.subarray(0, b.length - 1)); assert.strictEqual(text(), ''); await sleep(700);
      assert.strictEqual(text(), '진행 중 계', name); x.push(Buffer.concat([b.subarray(b.length - 1), enc('함\n')])); await sleep(150); x.stop(); assert.strictEqual(text(), '진행 중 계속함\n', name);
    }
  });
  await t('영문은 줄바꿈을 기다리지 않음, 무엇으로 읽는지 알림', async () => {
    const { x, ev, text } = tail(); x.push(u('loading...')); assert.strictEqual(text(), 'loading...'); assert.ok(!ev.some((e) => e[0] === 'tail:encoding'), JSON.stringify(ev));
    x.push(u('서버\n')); x.push(k('오류\n')); x.end(''); assert.deepStrictEqual(ev.filter((e) => e[0] === 'tail:encoding').map((e) => e[1]), ['utf8', 'mixed']); assert.strictEqual(text(), 'loading...서버\n오류\n');
  });
  await t('큰 로그도 금방 (섞인 5만 줄)', () => {
    const raw = Buffer.concat(Array.from({ length: 50000 }, (_, i) => (i % 2 ? u : k)(`2026-12-31 INFO 처리 ${i}\n`))), at = Date.now(), [s] = read([raw]);
    assert.strictEqual(s.split('\n')[49999], '2026-12-31 INFO 처리 49999'); assert.ok(Date.now() - at < 3000, Date.now() - at + 'ms');
  });
  console.log(bad ? `실패 ${bad}개, 통과 ${ok}개` : `모두 통과 (${ok}개)`);
  process.exit(bad ? 1 : 0);
})();
