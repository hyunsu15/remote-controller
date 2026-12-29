'use strict';
/**
 * 터미널에 출력이 계속 흐를 때 화면을 덜 자주 그리게 한다.
 * 한 줄 올 때마다 보내면 1초에 60번씩 화면 전체를 다시 그려 CPU 코어 하나를 거의 다 쓴다. 잠깐(MS) 모았다가 한 번에 보낸다.
 *  - 쉬다가 처음 온 출력은 바로 보낸다
 *  - 키를 누른 뒤 TYPING 동안은 모으지 않는다: 친 글자, vi 화면 움직임이 늦게 보이지 않게
 *  - 같은 터미널의 다른 알림(끝남, 비밀번호 만료 등)은 모아 둔 출력 다음에 나간다
 */
const MS = 50, TYPING = 500, BIG = 256 * 1024;

function calm(send, now = Date.now) {
  const terms = new Map(); // 터미널 id → { text, timer, sent: 마지막으로 보낸 때, typed: 마지막으로 키를 누른 때 }
  const of = (id) => { let t = terms.get(id); if (!t) terms.set(id, t = { text: '', timer: null, sent: 0, typed: 0 }); return t; };
  const flush = (id) => {
    const t = terms.get(id);
    if (!t) return;
    clearTimeout(t.timer); t.timer = null;
    if (!t.text) return;
    const s = t.text; t.text = ''; t.sent = now();
    send('term:data', id, s);
  };
  return {
    send(channel, id, ...rest) {
      if (channel !== 'term:data') {
        if (terms.has(id)) flush(id);
        send(channel, id, ...rest);
        if (channel === 'term:exit') terms.delete(id);
        return;
      }
      const t = of(id), at = now();
      t.text += rest[0];
      if (at - t.sent >= MS || at - t.typed < TYPING || t.text.length > BIG) flush(id);
      else if (!t.timer) t.timer = setTimeout(flush, MS - (at - t.sent), id);
    },
    /** 사용자가 키를 눌렀다 */
    typed(id) { of(id).typed = now(); flush(id); },
    /** 터미널을 닫았다 */
    drop(id) { const t = terms.get(id); if (t) { clearTimeout(t.timer); terms.delete(id); } },
  };
}

module.exports = { calm, MS, TYPING };
