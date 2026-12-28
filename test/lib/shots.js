'use strict';
/**
 * 화면 비교: 이 PC 에서 지난번에 찍은 기준 화면과 다른 곳이 있는지 본다.
 * 글꼴·배율이 PC 마다 달라 기준 화면은 저장소에 넣지 않고 test/out/shots 에 둔다. 달라져도 실패로 치지 않고 알려만 준다.
 */
const PIXEL = 48;      // 색이 이만큼은 달라야 다른 점 (글자 가장자리의 미세한 차이는 무시)
const RATIO = 0.0005;  // 전체의 0.05% 가 넘게 달라야 달라진 화면

/** a, b: { width, height, data } (픽셀마다 4바이트). 반환 { changed, ratio, box: [x0, y0, x1, y1] | null } */
function compare(a, b) {
  if (a.width !== b.width || a.height !== b.height) return { changed: true, ratio: 1, box: null, size: true };
  let n = 0, x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs(a.data[i] - b.data[i]) <= PIXEL && Math.abs(a.data[i + 1] - b.data[i + 1]) <= PIXEL && Math.abs(a.data[i + 2] - b.data[i + 2]) <= PIXEL) continue;
    n++;
    const x = (i / 4) % a.width, y = Math.floor(i / 4 / a.width);
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const ratio = n / (a.width * a.height);
  return { changed: ratio > RATIO, ratio, box: n ? [x0, y0, x1, y1] : null };
}

/** 달라진 곳만 잘라 앞뒤를 위아래로 붙일 영역 (둘레를 조금 남긴다) */
function crop(box, width, height, pad = 24) {
  const x = Math.max(0, box[0] - pad), y = Math.max(0, box[1] - pad);
  return { x, y, width: Math.min(width, box[2] + pad + 1) - x, height: Math.min(height, box[3] + pad + 1) - y };
}

module.exports = { compare, crop, PIXEL, RATIO };
