'use strict';
/* 파일 이름 고르기: 찾기 칸의 *.log · 여러 낱말 · !빼기, 글자를 쳐서 그 파일로 가기 (화면 없이 시험할 수 있게 따로 둔다) */

/** 찾기 칸에 친 것 → (이름) => 맞는지. 비었으면 null */
function nameFilter(text) {
  const tests = String(text || '').toLowerCase().split(/\s+/).filter((w) => w && w !== '!').map((w) => {
    const not = w[0] === '!', s = not ? w.slice(1) : w;
    let fits = (n) => n.includes(s);
    if (/[*?]/.test(s)) {
      const re = new RegExp('^' + s.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.') + '$', 's');
      fits = (n) => re.test(n);
    }
    return not ? (n) => !fits(n) : fits;
  });
  return tests.length ? (name) => { const n = name.toLowerCase(); return tests.every((t) => t(n)); } : null;
}
/** 특별한 기호 없이 그냥 글자를 친 것인지 */
const isPlainFilter = (text) => !/[*?]|(^|\s)!/.test(text);

const HANGUL_KEYS = ['r,R,s,e,E,f,a,q,Q,t,T,d,w,W,c,z,x,v,g', 'k,o,i,O,j,p,u,P,h,hk,ho,hl,y,n,nj,np,nl,b,m,ml,l', ',r,R,rt,s,sw,sg,e,f,fr,fa,fq,ft,fx,fv,fg,a,q,qt,t,T,d,w,c,z,x,v,g'].map((s) => s.split(','));
/** 한글 이름을 두벌식으로 칠 때 누르는 영문 키 (보고서 → qhrhtj). 파일 목록에서는 한/영 상태와 상관없이 영문으로 들어온다 */
const hangulKeys = (s) => s.replace(/[가-힣]/g, (c) => { const k = c.charCodeAt(0) - 0xac00; return HANGUL_KEYS[0][Math.floor(k / 588)] + HANGUL_KEYS[1][Math.floor((k % 588) / 28)] + HANGUL_KEYS[2][k % 28]; }).toLowerCase();

/** 친 글자로 시작하는 이름의 차례. from: 지금 자리(없으면 -1). 같은 글자를 거듭 치면 다음 것으로. 없으면 -1 */
function typedIndex(names, typed, from) {
  const t = typed.toLowerCase(), again = t.length > 1 && [...t].every((c) => c === t[0]);
  const find = (q, start) => {
    for (const key of [(n) => n.toLowerCase(), hangulKeys]) {
      for (let i = 0; i < names.length; i++) { const k = (start + i) % names.length; if (key(names[k]).startsWith(q)) return k; }
    }
    return -1;
  };
  if (!names.length || !t) return -1;
  const at = find(t, t.length === 1 ? from + 1 : Math.max(0, from));
  return at < 0 && again ? find(t[0], from + 1) : at;
}

if (typeof module !== 'undefined') module.exports = { nameFilter, isPlainFilter, hangulKeys, typedIndex };
