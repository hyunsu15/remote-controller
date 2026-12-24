using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

/* 포터블 exe 뒤에 붙는 앱 파일 묶음.
 *   [실행기 exe]["RMPACK01"][목차 길이 int32][목차 SHA-256][목차][블록 0][블록 1]…
 *   앱 파일을 모두 이어 붙인 것을 같은 크기로 잘라 블록마다 따로 압축한다. 그래서 여러 코어가 동시에 풀 수 있다.
 */
static class Payload {
  public const string Magic = "RMPACK01";

  /** exe 본문이 끝나는 곳. 여기서부터 묶음이다 (코드 서명은 맨 뒤에 붙으므로 영향이 없다) */
  public static long PeEnd(Stream f) {
    var r = new BinaryReader(f);
    f.Position = 0x3c; int pe = r.ReadInt32();
    f.Position = pe + 6; int sections = r.ReadUInt16();
    f.Position = pe + 20; int optional = r.ReadUInt16();
    long end = 0;
    for (int i = 0; i < sections; i++) {
      f.Position = pe + 24 + optional + i * 40 + 16;
      long size = r.ReadUInt32(), at = r.ReadUInt32();
      end = Math.Max(end, size + at);
    }
    return end;
  }

  public static byte[] Sha(byte[] b, int n) { using (var s = new SHA256Cng()) return s.ComputeHash(b, 0, n); }
  public static bool Same(byte[] a, byte[] b) { if (a.Length != b.Length) return false; for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false; return true; }
  public static void ReadFully(Stream f, byte[] b, int n) { int at = 0; while (at < n) { int r = f.Read(b, at, n - at); if (r <= 0) throw new EndOfStreamException("파일이 잘려 있습니다."); at += r; } }
}

/** Windows 에 들어 있는 압축 기능 (cabinet.dll, LZMS) */
static class Lz {
  const uint LZMS = 5;
  [DllImport("cabinet.dll", SetLastError = true)] static extern bool CreateCompressor(uint a, IntPtr r, out IntPtr h);
  [DllImport("cabinet.dll", SetLastError = true)] static extern bool SetCompressorInformation(IntPtr h, int c, ref uint v, UIntPtr n);
  [DllImport("cabinet.dll", SetLastError = true)] static extern bool Compress(IntPtr h, byte[] i, UIntPtr il, byte[] o, UIntPtr ol, out UIntPtr n);
  [DllImport("cabinet.dll")] static extern bool CloseCompressor(IntPtr h);
  [DllImport("cabinet.dll", SetLastError = true)] static extern bool CreateDecompressor(uint a, IntPtr r, out IntPtr h);
  [DllImport("cabinet.dll", SetLastError = true)] static extern bool Decompress(IntPtr h, byte[] i, UIntPtr il, byte[] o, UIntPtr ol, out UIntPtr n);
  [DllImport("cabinet.dll")] static extern bool CloseDecompressor(IntPtr h);
  static void Check(bool ok) { if (!ok) throw new Win32Exception(); }

  public static byte[] Pack(byte[] d, int len) {
    IntPtr h; Check(CreateCompressor(LZMS, IntPtr.Zero, out h));
    try {
      uint block = (uint)Math.Max(len, 1 << 20);
      Check(SetCompressorInformation(h, 1, ref block, (UIntPtr)4u));
      var o = new byte[len + len / 8 + 4096]; UIntPtr n;
      Check(Compress(h, d, (UIntPtr)(uint)len, o, (UIntPtr)(uint)o.Length, out n));
      Array.Resize(ref o, (int)n);
      return o;
    } finally { CloseCompressor(h); }
  }

  public static void Unpack(byte[] s, int sl, byte[] o, int ol) {
    IntPtr h; Check(CreateDecompressor(LZMS, IntPtr.Zero, out h));
    try {
      UIntPtr n; Check(Decompress(h, s, (UIntPtr)(uint)sl, o, (UIntPtr)(uint)ol, out n));
      if ((int)n != ol) throw new InvalidDataException("압축을 푼 크기가 다릅니다.");
    } finally { CloseDecompressor(h); }
  }
}

/** 목차: 버전, 파일 이름과 크기, 블록마다의 압축 크기와 SHA-256 */
class Index {
  public string Self, Version, Id;
  public int Chunk; public long Total, Data;
  public string[] Names; public long[] Sizes;
  public int[] Packed; public byte[][] Sha;
  public long Done; // 진행 막대용

  /** 묶음이 없으면(정리 프로그램) null */
  public static Index Read(string self) {
    using (var f = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete)) {
      long at = Payload.PeEnd(f);
      if (f.Length == at) return null;
      var r = new BinaryReader(f, Encoding.UTF8);
      f.Position = at;
      if (Encoding.ASCII.GetString(r.ReadBytes(8)) != Payload.Magic) throw new InvalidDataException("앱 파일 묶음이 없습니다.");
      int len = r.ReadInt32(); var sha = r.ReadBytes(32);
      if (len <= 0 || len > 1 << 24) throw new InvalidDataException("목차가 손상되었습니다.");
      var b = r.ReadBytes(len);
      if (b.Length != len || !Payload.Same(sha, Payload.Sha(b, len))) throw new InvalidDataException("목차가 손상되었습니다.");
      var x = new Index { Self = self, Data = f.Position, Id = BitConverter.ToString(sha, 0, 6).Replace("-", "").ToLowerInvariant() };
      r = new BinaryReader(new MemoryStream(b), Encoding.UTF8);
      x.Version = r.ReadString(); x.Chunk = r.ReadInt32(); x.Total = r.ReadInt64();
      int n = r.ReadInt32(); x.Names = new string[n]; x.Sizes = new long[n];
      for (int i = 0; i < n; i++) { x.Names[i] = r.ReadString(); x.Sizes[i] = r.ReadInt64(); }
      n = r.ReadInt32(); x.Packed = new int[n]; x.Sha = new byte[n][]; long sum = 0;
      for (int i = 0; i < n; i++) { x.Packed[i] = r.ReadInt32(); x.Sha[i] = r.ReadBytes(32); sum += x.Packed[i]; }
      if (f.Length < x.Data + sum) throw new InvalidDataException("파일이 잘려 있습니다.");
      return x;
    }
  }

  int BlockLen(int b) { return (int)Math.Min(Chunk, Total - (long)b * Chunk); }

  /** 풀어 둔 폴더가 온전한지: 다 풀었다는 표시 + 모든 파일의 크기 */
  public bool Ready(string home) {
    if (!File.Exists(Path.Combine(home, ".ready"))) return false;
    for (int i = 0; i < Names.Length; i++) {
      var f = new FileInfo(Path.Combine(home, Names[i]));
      if (!f.Exists || f.Length != Sizes[i]) return false;
    }
    return true;
  }

  /** 여러 코어가 블록을 풀고, 한 스레드가 순서대로 파일에 쓴다. 메모리는 (코어 수 + 2) 블록까지만 쓴다 */
  public void Extract(string to) {
    int n = Packed.Length, workers = Math.Max(1, Math.Min(Environment.ProcessorCount, 8)), next = 0, written = 0;
    var pos = new long[n]; long p = Data; for (int i = 0; i < n; i++) { pos[i] = p; p += Packed[i]; }
    var ready = new byte[n][]; var pool = new Stack<byte[]>(); var gate = new object(); Exception err = null;
    var threads = new Thread[workers];
    for (int t = 0; t < workers; t++) {
      threads[t] = new Thread(() => {
        try {
          using (var f = new FileStream(Self, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, 1)) {
            for (;;) {
              int b; byte[] o = null;
              lock (gate) {
                while (err == null && next < n && next - written >= workers + 2) Monitor.Wait(gate);
                if (err != null || next >= n) return;
                b = next++;
                if (pool.Count > 0) o = pool.Pop();
              }
              if (o == null) o = new byte[Chunk];
              var c = new byte[Packed[b]];
              f.Position = pos[b]; Payload.ReadFully(f, c, c.Length);
              if (!Payload.Same(Payload.Sha(c, c.Length), Sha[b])) throw new InvalidDataException("파일이 손상되었습니다.");
              Lz.Unpack(c, c.Length, o, BlockLen(b));
              lock (gate) { ready[b] = o; Monitor.PulseAll(gate); }
            }
          }
        } catch (Exception e) { lock (gate) { if (err == null) err = e; Monitor.PulseAll(gate); } }
      });
      threads[t].IsBackground = true; threads[t].Start();
    }
    // 파일을 닫을 때마다 보안 프로그램이 검사하느라 오래 걸린다. 뒤에서 닫고 마지막에 한꺼번에 기다린다
    var closing = new List<Task>(); FileStream w = null; int fi = 0; long left = 0;
    try {
      Action open = () => {
        for (; fi < Names.Length; fi++) {
          var fn = Path.Combine(to, Names[fi]);
          Directory.CreateDirectory(Path.GetDirectoryName(fn));
          w = new FileStream(fn, FileMode.Create, FileAccess.Write, FileShare.Read, 1);
          if (Sizes[fi] > 0) { w.SetLength(Sizes[fi]); left = Sizes[fi]; return; }
          w.Dispose(); w = null;
        }
      };
      open();
      for (int b = 0; b < n; b++) {
        byte[] o;
        lock (gate) { while (err == null && ready[b] == null) Monitor.Wait(gate); if (err != null) throw new IOException(err.Message, err); o = ready[b]; ready[b] = null; }
        for (int at = 0, len = BlockLen(b); at < len;) {
          int m = (int)Math.Min(Math.Min(len - at, left), 4 << 20);
          w.Write(o, at, m); at += m; left -= m; Done += m;
          if (left == 0) { var c = w; w = null; closing.Add(Task.Run(() => c.Dispose())); fi++; open(); }
        }
        lock (gate) { written = b + 1; pool.Push(o); Monitor.PulseAll(gate); }
      }
    } catch (Exception e) { lock (gate) { if (err == null) err = e; Monitor.PulseAll(gate); } throw; }
    finally {
      if (w != null) w.Dispose();
      foreach (var t in threads) t.Join();
      try { Task.WaitAll(closing.ToArray()); } catch (AggregateException) { if (err == null) throw; }
    }
  }
}
