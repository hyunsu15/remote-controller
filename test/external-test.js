'use strict';
// node test/external-test.js — PuTTY · WinSCP · FileZilla 서버 목록 읽기 점검 (만들어 낸 파일만 사용, 레지스트리는 바꾸지 않음)
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const X = require('../src/main/external');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rm-ext-'));
const pct = (b) => [...b].map((x) => (x > 32 && x < 127 && x !== 37 && x !== 92 ? String.fromCharCode(x) : '%' + x.toString(16).toUpperCase().padStart(2, '0'))).join('');
/** WinSCP 방식으로 잠그기 (시험용) */
const lock = (pw, key, { ver = 0, shift = 3, flag = true } = {}) => {
  const body = Buffer.from((flag ? key : '') + pw, 'utf8');
  const head = !flag ? [body.length] : ver === 2 ? [0xff, 2, body.length >> 8, body.length & 255] : [0xff, ver, body.length];
  return Buffer.from([...head, shift, ...Array(shift).fill(7), ...body, 1, 2, 3]).map((x) => ~x & 0xff ^ 0xa3).toString('hex').toUpperCase();
};

const REG = (body) => 'Windows Registry Editor Version 5.00\r\n\r\n' + body.replace(/\n/g, '\r\n');
const P = '[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions';
const W = '[HKEY_CURRENT_USER\\Software\\Martin Prikryl\\WinSCP 2\\Sessions';
const putty = REG(`${P}]

${P}\\Default%20Settings]
"HostName"="default.example"

${P}\\${pct(Buffer.from([0xbf, 0xee, 0xbf, 0xb5]))}%20web]
"HostName"="deploy@10.0.0.1"
"PortNumber"=dword:000008ae
"Protocol"="ssh"
"PublicKeyFile"="C:\\\\keys\\\\없는 키.ppk"
"LineCodePage"="CP949"
"Colour0"="1,2,3"

${P}\\switch]
"HostName"="10.0.0.2"
"Protocol"="telnet"

${P}\\same]
"HostName"="10.0.0.9"
"UserName"="root"
"PortNumber"=dword:00000016

${P}\\empty]
"HostName"=""
"Protocol"="ssh"
`);
const winscp = REG(`${W}\\Default%20Settings]
"HostName"="x"

${W}\\${pct(Buffer.from('\ufeff운영', 'utf8'))}/db]
"HostName"="10.0.0.9"
"UserName"="root"
"Password"="${lock('비번#1', 'root10.0.0.9')}"
"RemoteDirectory"="${pct(Buffer.from('\ufeff/자료/a b', 'utf8'))}"

${W}\\old]
"HostName"="10.0.0.10"
"UserName"="u"
"FSProtocol"=dword:00000005
"Ftps"=dword:00000003
"Password"="${lock('legacy', '', { flag: false })}"

${W}\\dav]
"HostName"="10.0.0.11"
"FSProtocol"=dword:00000006
"Ftps"=dword:00000003
"UserName"="d"
"Password"="${lock('dpw', 'd10.0.0.11')}"
"RemoteDirectory"="/remote.php/dav/a%20b/"

${W}\\aws]
"HostName"="s3.amazonaws.com"
"PortNumber"=dword:000001bb
"FSProtocol"=dword:00000007
"Ftps"=dword:00000003
"UserName"="AKIA"
"S3DefaultRegion"="ap-northeast-2"
"RemoteDirectory"="/my-bucket/dir"

${W}\\minio]
"HostName"="10.0.0.14"
"PortNumber"=dword:00002328
"FSProtocol"=dword:00000007
"UserName"="m"
"S3UrlStyle"=dword:00000001

${W}\\scsi]
"HostName"="10.0.0.15"
"FSProtocol"=dword:00000008

${W}\\implicit]
"HostName"="10.0.0.12"
"FSProtocol"=dword:00000005
"Ftps"=dword:00000001

${W}\\ws/0000]
"HostName"="10.0.0.13"
"IsWorkspace"=dword:00000001
`);
const fz = `<?xml version="1.0" encoding="UTF-8"?>
<!-- <Server><Host>주석</Host></Server> -->
<FileZilla3 version="3.66"><Servers>
 <Folder expanded="1">본사 &amp; 지사
  <Server><Host>ftp.example.com</Host><Port>2121</Port><Protocol>0</Protocol><User>hong</User><Pass encoding="base64">${Buffer.from('비밀<1>').toString('base64')}</Pass>
   <EncodingType>Custom</EncodingType><CustomEncoding>EUC-KR</CustomEncoding><Name>자료 서버</Name><RemoteDir>1 0 4 home 6 한글 dir</RemoteDir><LocalDir>${dir}</LocalDir></Server>
  <Folder>안쪽<Server><Host>10.1.1.1</Host><Protocol>1</Protocol><User>a</User><Pass encoding="crypt" pubkey="x">zzz</Pass><Name>잠김</Name></Server></Folder>
 </Folder>
 <Server><Host>10.1.1.2</Host><Port>990</Port><Protocol>3</Protocol><Name>옛 FTPS</Name></Server>
 <Server><Host>10.1.1.3</Host><Protocol>4</Protocol></Server>
</Servers></FileZilla3>`;

(async () => {
  try {
    // ---- PuTTY + WinSCP 레지스트리 + FileZilla 를 한 번에 ----
    fs.mkdirSync(path.join(dir, 'FileZilla'));
    fs.writeFileSync(path.join(dir, 'FileZilla', 'sitemanager.xml'), fz);
    const asked = [];
    const opts = { appData: dir, readReg: async (k) => { asked.push(k); return k.includes('PuTTY') ? putty : winscp; } };
    const f = await X.scan(opts);
    assert.deepStrictEqual(f.errors, []);
    assert.deepStrictEqual(asked, ['Software\\SimonTatham\\PuTTY\\Sessions', 'Software\\Martin Prikryl\\WinSCP 2\\Sessions']);
    const by = (n) => f.items.find((x) => x.name === n);
    let e = by('운영 web');
    assert.deepStrictEqual([e.source, e.host, e.port, e.username, e.protocol, e.encoding, e.keyPath], ['PuTTY', '10.0.0.1', 2222, 'deploy', 'ssh', 'cp949', 'C:\\keys\\없는 키.ppk']);
    assert.ok(/이 PC 에 없습니다/.test(e.keyNote));
    e = by('db');
    assert.deepStrictEqual([e.source, e.group, e.port, e.password, e.remoteDir, e.protocol], ['WinSCP', '운영', 22, '비번#1', '/자료/a b', 'ssh']);
    e = by('old');
    assert.deepStrictEqual([e.protocol, e.port, e.password], ['ftps', 21, 'legacy']);
    e = by('dav');
    assert.deepStrictEqual([e.protocol, e.secure, e.port, e.username, e.password, e.basePath, e.remoteDir], ['webdav', true, 443, 'd', 'dpw', '/remote.php/dav/a b', '']);
    e = by('aws');
    assert.deepStrictEqual([e.protocol, e.secure, e.host, e.port, e.region, e.remoteDir, e.pathStyle], ['s3', true, 's3.ap-northeast-2.amazonaws.com', 443, 'ap-northeast-2', '/my-bucket/dir', false]);
    e = by('minio');
    assert.deepStrictEqual([e.protocol, e.secure, e.host, e.port, e.pathStyle], ['s3', false, '10.0.0.14', 9000, true]);
    e = by('자료 서버');
    assert.deepStrictEqual([e.source, e.group, e.host, e.port, e.username, e.password, e.encoding, e.remoteDir, e.localDir],
      ['FileZilla', '본사 & 지사', 'ftp.example.com', 2121, 'hong', '비밀<1>', 'euc-kr', '/home/한글 dir', dir]);
    e = by('잠김');
    assert.deepStrictEqual([e.group, e.port, e.password, e.protocol], ['본사 & 지사/안쪽', 22, '', 'ssh']);
    assert.deepStrictEqual([by('10.1.1.3').protocol, by('10.1.1.3').port], ['ftps', 21]);
    assert.ok(!f.items.some((x) => /default|주석|10\.0\.0\.13|^x$/.test(x.host)), '기본값·주석·작업 공간은 제외');
    assert.deepStrictEqual(f.skipped.map((s) => s.name + ':' + s.why).sort(), ['scsi:지원하지 않는 방식', 'empty:주소 없음', 'implicit:암시적 FTPS', 'switch:telnet', '옛 FTPS:암시적 FTPS'].sort());

    // ---- 비밀번호 형식 ----
    assert.strictEqual(X.winscpPassword(lock('a'.repeat(300), 'uh', { ver: 2 }), 'uh'), 'a'.repeat(300));
    assert.strictEqual(X.winscpPassword(lock('pw', 'uh'), '다른키'), '', '다른 서버의 비밀번호는 쓰지 않음');
    assert.strictEqual(X.winscpPassword(lock('pw', 'uh', { ver: 1 }), 'uh'), '', '마스터 암호');
    for (const bad of ['', 'zz', 'A', 'A3', '5C5C', undefined]) assert.strictEqual(X.winscpPassword(bad, 'uh'), '');
    for (const [s, want] of [['1 0 4 home 4 test', '/home/test'], ['1 0', '/'], ['1 0 5 a b c', '/a b c'], ['', ''], ['1 0 9 home', ''], ['3 0 2 C:', '']]) assert.strictEqual(X.fzPath(s), want, s);
    assert.strictEqual(X.unescapePct('100% 완료'), '100% 완료');

    // ---- 파일 직접 고르기 ----
    const w = (n, d) => { const p = path.join(dir, n); fs.writeFileSync(p, d); return p; };
    assert.strictEqual(X.scanFile(w('p.reg', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(putty, 'utf16le')]))).items.length, 2);
    const ini = X.scanFile(w('WinSCP.ini', '\ufeff[Configuration]\r\nA=1\r\n[Sessions\\Default%20Settings]\r\nHostName=z\r\n[Sessions\\%EF%BB%BF%EC%9A%B4%EC%98%81/web]\r\nHostName=h1\r\nUserName=u\r\nPublicKeyFile=C:%5Ck.ppk\r\nPasswordPlain=p%25=1\r\n'));
    assert.deepStrictEqual(ini.items.map((x) => [x.name, x.group, x.host, x.keyPath, x.password]), [['web', '운영', 'h1', 'C:\\k.ppk', 'p%=1']]);
    assert.throws(() => X.scanFile(w('a.ini', 'hello')), /서버 목록이 들어 있는 파일이 아닙니다/);
    assert.throws(() => X.scanFile(w('a.xml', '<html></html>')), /FileZilla/);

    // ---- 화면으로 가는 목록에는 비밀번호가 없음, 같은 서버는 비밀번호 있는 쪽 ----
    const saved = [];
    const store = { findSame: (x) => (x.host === '10.1.1.1' ? { name: '이미' } : undefined), save: (x) => saved.push(x) };
    const imp = new X.AppImport(store);
    const pk = await imp.peek(path.join(dir, 'FileZilla', 'sitemanager.xml'));
    assert.ok(!JSON.stringify(pk).includes('비밀<1>'));
    assert.deepStrictEqual(pk.items.map((i) => !!i.dup), [false, true, false]);
    assert.throws(() => imp.run('틀린표', [0], true), /오래/);
    assert.deepStrictEqual(imp.run(pk.token, [0, 2], false), { added: 2, withPw: 0, withKey: 0 });
    assert.ok(saved.every((x) => !('password' in x) && !('source' in x)));
    const both = w('both.reg', putty + winscp.replace(/^.*\r\n/, ''));
    const pb = await imp.peek(both);
    const same = pb.items.filter((i) => i.host === '10.0.0.9');
    assert.deepStrictEqual(same.map((i) => [i.source, i.twin]), [['PuTTY', 'WinSCP'], ['WinSCP', null]]);
    imp.run(pb.token, [same[1].idx], true);
    assert.strictEqual(saved.pop().password, '비번#1');

    // ---- 실제 레지스트리 읽기 (읽기만) ----
    if (process.platform === 'win32') {
      const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('rm-reg-')).length;
      const t = await X.exportReg('Control Panel\\Mouse');
      assert.ok([...X.parseReg(t).keys()].some((k) => /Control Panel\\Mouse$/.test(k)));
      assert.strictEqual(await X.exportReg('Software\\없는키-rm-test'), null);
      assert.strictEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('rm-reg-')).length, before, '임시 파일을 지움');
    }
    console.log('external-test OK');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();
