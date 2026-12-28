using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

/* 빌드할 때만 쓴다: pack.exe <실행기.exe> <앱 폴더> <버전> <만들 exe> [압축해 둔 것을 모아 둘 폴더]
   앱 폴더의 거의 전부가 빌드마다 똑같은 Electron 이다. 블록(16MB)마다 압축한 것을 모아 두고, 내용이 같은 블록은 다시 압축하지 않는다. */
static class Pack {
  const int Chunk = 16 << 20;

  static int Main(string[] a) {
    string dir = Path.GetFullPath(a[1]).TrimEnd('\\');
    var clock = System.Diagnostics.Stopwatch.StartNew();
    // 비슷한 파일끼리 붙어 있으면 더 작아진다. 빌드마다 바뀌는 것(exe, 앱 코드)은 뒤로: 앞에 있으면 크기가 바뀔 때 뒤 블록이 모두 달라진다
    Func<string, int> late = f => f.Substring(dir.Length).StartsWith(@"\resources\", StringComparison.OrdinalIgnoreCase) ? 2 : Path.GetExtension(f).ToLowerInvariant() == ".exe" ? 1 : 0;
    var files = Directory.GetFiles(dir, "*", SearchOption.AllDirectories).OrderBy(late).ThenBy(f => Path.GetExtension(f).ToLowerInvariant(), StringComparer.Ordinal).ThenBy(f => f, StringComparer.Ordinal).ToArray();
    var sizes = files.Select(f => new FileInfo(f).Length).ToArray();
    var starts = new long[files.Length]; for (int i = 1; i < files.Length; i++) starts[i] = starts[i - 1] + sizes[i - 1];
    long total = sizes.Sum(); int blocks = (int)((total + Chunk - 1) / Chunk);
    var packed = new byte[blocks][]; string cache = a.Length > 4 ? a[4] : null; int reused = 0;
    var used = new string[blocks]; if (cache != null) Directory.CreateDirectory(cache);
    Parallel.For(0, blocks, new ParallelOptions { MaxDegreeOfParallelism = 4 }, b => { // 블록 하나에 메모리를 많이 써서 4개까지만
      long from = (long)b * Chunk; int len = (int)Math.Min(Chunk, total - from); var buf = new byte[len];
      for (int i = 0; i < files.Length; i++) {
        long s = Math.Max(from, starts[i]), e = Math.Min(from + len, starts[i] + sizes[i]);
        if (s >= e) continue;
        using (var f = File.OpenRead(files[i])) {
          f.Position = s - starts[i];
          int at = (int)(s - from), left = (int)(e - s);
          while (left > 0) { int r = f.Read(buf, at, left); if (r <= 0) throw new EndOfStreamException(files[i]); at += r; left -= r; }
        }
      }
      string kept = used[b] = cache == null ? null : Path.Combine(cache, BitConverter.ToString(Payload.Sha(buf, len)).Replace("-", "") + ".lz");
      if (kept != null && File.Exists(kept)) {
        try { packed[b] = File.ReadAllBytes(kept); if (Good(packed[b], buf, len)) { Interlocked.Increment(ref reused); return; } } catch (Exception) { } // 망가졌으면 다시 압축
      }
      packed[b] = Lz.Pack(buf, len);
      if (!Good(packed[b], buf, len)) throw new InvalidDataException("압축 확인 실패: 블록 " + b);
      if (kept != null) { string tmp = kept + ".tmp"; File.WriteAllBytes(tmp, packed[b]); File.Delete(kept); File.Move(tmp, kept); }
    });
    if (cache != null) foreach (var f in Directory.GetFiles(cache)) if (!used.Contains(f, StringComparer.OrdinalIgnoreCase)) File.Delete(f); // 이번에 쓰지 않은 것은 지운다
    var ms = new MemoryStream(); var w = new BinaryWriter(ms, Encoding.UTF8);
    w.Write(a[2]); w.Write(Chunk); w.Write(total);
    w.Write(files.Length); for (int i = 0; i < files.Length; i++) { w.Write(files[i].Substring(dir.Length + 1)); w.Write(sizes[i]); }
    w.Write(blocks); foreach (var p in packed) { w.Write(p.Length); w.Write(Payload.Sha(p, p.Length)); }
    w.Flush();
    var idx = ms.ToArray(); var launcher = File.ReadAllBytes(a[0]);
    if (Payload.PeEnd(new MemoryStream(launcher)) != launcher.Length) throw new InvalidDataException("실행기 뒤에 다른 내용이 붙어 있습니다.");
    using (var o = File.Create(a[3])) {
      o.Write(launcher, 0, launcher.Length);
      o.Write(Encoding.ASCII.GetBytes(Payload.Magic), 0, 8); o.Write(BitConverter.GetBytes(idx.Length), 0, 4);
      var sha = Payload.Sha(idx, idx.Length); o.Write(sha, 0, sha.Length); o.Write(idx, 0, idx.Length);
      foreach (var p in packed) o.Write(p, 0, p.Length);
      Console.WriteLine("  파일 {0}개, {1:F0}MB → {2:F1}MB ({3:F0}초, 블록 {4}개 중 {5}개는 지난번에 압축한 것)", files.Length, total / 1048576.0, o.Length / 1048576.0, clock.Elapsed.TotalSeconds, blocks, reused);
    }
    return 0;
  }

  /** 풀었을 때 원본과 같은지. 모아 둔 것도 빠짐없이 확인한다 */
  static bool Good(byte[] p, byte[] src, int len) {
    var check = new byte[len]; Lz.Unpack(p, p.Length, check, len);
    return Payload.Same(check, src);
  }
}
