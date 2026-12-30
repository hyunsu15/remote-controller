'use strict';
/** 내 PC 안의 비교 점검 (앱 없이).  node test/localcompare-test.js */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const iconv = require('iconv-lite');
const { files, withServer, folders, sameBytes } = require('../src/main/localcompare');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-cmp-')), L = path.join(TMP, '왼쪽'), R = path.join(TMP, '오른쪽');
const T0 = new Date('2026-01-02T03:04:05Z'), T1 = new Date('2026-02-02T03:04:05Z');
const put = (root, p, c, t = T0) => { const f = path.join(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); fs.utimesSync(f, t, t); return f; };
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ✔', name); } catch (e) { fail++; console.log('  ✘', name, '\n     ', e.stack.split('\n').slice(0, 14).join('\n      ')); } };

(async () => {
  const MB = 1024 * 1024, big = Buffer.alloc(3 * MB + 7, 'x'), big2 = Buffer.from(big); big2[big2.length - 1] = 1;
  await t('두 파일: 같음, 다름, 인코딩과 줄바꿈', async () => {
    const a = put(TMP, 'a.txt', '한글\n둘\n'), b = put(TMP, 'b.txt', '한글\n둘\n'), c = put(TMP, 'c.txt', iconv.encode('한글\n둘\n', 'cp949')), d = put(TMP, 'd.txt', '한글\r\n셋\r\n');
    assert.strictEqual((await files(a, b)).same, true);
    const x = await files(a, c); assert.deepStrictEqual([x.kind, x.same, x.a.enc, x.b.enc, x.a.text === x.b.text], ['text', false, 'UTF-8', 'EUC-KR', true]);
    assert.strictEqual((await files(a, d)).b.text, '한글\r\n셋\r\n');
  });
  await t('글자 파일이 아니거나 크면 같은지만', async () => {
    const a = put(TMP, 'a.bin', Buffer.from([0, 1, 2, 0])), b = put(TMP, 'b.bin', Buffer.from([0, 1, 3, 0]));
    let r = await files(a, b); assert.deepStrictEqual([r.kind, r.same], ['binary', false]);
    const x = put(TMP, 'x.big', big), y = put(TMP, 'y.big', big), z = put(TMP, 'z.big', big2);
    r = await files(x, y); assert.deepStrictEqual([r.kind, r.same, r.a.text], ['big', true, undefined]);
    assert.strictEqual((await files(x, z)).same, false, '마지막 바이트만 다름');
    await assert.rejects(files(x, TMP), /폴더입니다/); await assert.rejects(files(x, path.join(TMP, '없음')), /ENOENT/);
  });
  await t('내 PC 파일과 서버 파일: 내용, 큰 파일은 체크섬(구할 수 없으면 모름), 없는 파일', async () => {
    const srv = (hash) => ({
      statFile: async (p) => { try { const s = fs.statSync(p); return { size: s.size, mtime: +s.mtime }; } catch (_) { return null; } },
      readHead: async (p, max) => ({ buf: fs.readFileSync(p).subarray(0, max) }),
      hashFiles: hash && (async ([f]) => new Map([[f.path, hash === 'fail' ? '' : require('crypto').createHash('sha256').update(fs.readFileSync(f.path)).digest('hex')]])),
    });
    const at = (n) => path.join(TMP, n), kind = async (h, a, b) => { const r = await withServer(srv(h), at(a), at(b)); return [r.kind, r.same]; };
    const r = await withServer(srv(), at('a.txt'), at('d.txt')); assert.deepStrictEqual([r.kind, r.same, r.a.text, r.b.text], ['text', false, '한글\n둘\n', '한글\r\n셋\r\n']);
    assert.deepStrictEqual([await kind(1, 'a.txt', 'b.txt'), await kind(1, 'a.bin', 'b.bin')], [['text', true], ['binary', false]]);
    assert.deepStrictEqual([await kind(1, 'x.big', 'y.big'), await kind(1, 'x.big', 'z.big'), await kind(0, 'x.big', 'y.big'), await kind('fail', 'x.big', 'y.big'), await kind(0, 'x.big', 'a.txt')], [['big', true], ['big', false], ['big', null], ['big', null], ['big', false]]);
    await assert.rejects(withServer(srv(), at('a.txt'), at('없음')), /서버에 파일이 없습니다/); await assert.rejects(withServer(srv(1), at('x.big'), at('y.big'), () => true), /cancelled/);
  });
  await t('딱 1MB, 빈 파일, 멈추기', async () => {
    const a = put(TMP, 'm1', Buffer.alloc(MB)), b = put(TMP, 'm2', Buffer.alloc(MB)), c = put(TMP, 'm3', Buffer.alloc(MB + 1)), e = put(TMP, 'e1', ''), f = put(TMP, 'e2', '');
    assert.deepStrictEqual([await sameBytes(a, b), await sameBytes(a, c), await sameBytes(e, f), await sameBytes(e, a)], [true, false, true, false]);
    await assert.rejects(sameBytes(a, b, () => true), /cancelled/);
  });

  put(L, '같음.txt', '1'); put(R, '같음.txt', '1');
  put(L, '시간만.txt', '22'); put(R, '시간만.txt', '22', T1);
  put(L, '속/크기.txt', '333'); put(R, '속/크기.txt', '4444', T1);
  put(L, '속/내용만.txt', 'aaa'); put(R, '속/내용만.txt', 'bbb'); // 크기와 시간까지 같음
  put(L, '왼쪽만/깊은/가.txt', 'x'); put(R, '오른쪽만.txt', 'x'); fs.mkdirSync(path.join(L, '빈것'));
  put(L, '파일폴더', 'x'); put(R, '파일폴더/안.txt', 'x'); put(L, 'node_modules/x.js', 'x');
  const rows = (r) => Object.fromEntries(r.rows.map((x) => [x.rel, x.kind + (x.newer ? '>' + x.newer : '') + (x.content ? '*' : '')]));
  await t('폴더: 내용까지', async () => {
    const r = await folders(L, R, { by: 'hash' });
    assert.deepStrictEqual(rows(r), { '빈것': 'l', '속/내용만.txt': 'diff*', '속/크기.txt': 'diff>r', '오른쪽만.txt': 'r', '왼쪽만/깊은/가.txt': 'l', '파일폴더': 'skip' });
    assert.strictEqual(r.same, 2); assert.strictEqual(r.excluded, 1);
    const x = r.rows.find((k) => k.rel === '속/크기.txt'); assert.deepStrictEqual([x.lpath, x.rpath], [path.join(L, '속', '크기.txt'), path.join(R, '속', '크기.txt')]);
    assert.strictEqual(r.rows.find((k) => k.rel === '왼쪽만/깊은/가.txt').rpath, path.join(R, '왼쪽만', '깊은', '가.txt'));
  });
  await t('폴더: 크기 + 수정 시간', async () => {
    const r = rows(await folders(L, R, { by: 'time' })); assert.strictEqual(r['시간만.txt'], 'diff>r'); assert.strictEqual(r['속/내용만.txt'], undefined);
  });
  await t('폴더: 멈추기, 없는 폴더, 아무것도 바꾸지 않음', async () => {
    await assert.rejects(folders(L, R, { by: 'hash' }, null, () => true), /cancelled/);
    await assert.rejects(folders(L, path.join(TMP, '없음'), {}), /ENOENT/); await assert.rejects(folders(L, '::drives', {}), /먼저 여세요/);
    assert.ok(!fs.existsSync(path.join(R, '왼쪽만')) && !fs.existsSync(path.join(L, '오른쪽만.txt')));
  });
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n통과 ${pass}, 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
