using System;
using System.IO;
using System.Runtime.InteropServices;

/* 빌드할 때만 쓴다: 앱 exe 의 아이콘을 .ico 로 꺼내 실행기에도 같은 아이콘을 붙인다 */
static class IconDump {
  delegate bool NameProc(IntPtr m, IntPtr type, IntPtr name, IntPtr p);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryEx(string f, IntPtr h, uint flags);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool EnumResourceNames(IntPtr m, IntPtr type, NameProc cb, IntPtr p);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr FindResource(IntPtr m, IntPtr name, IntPtr type);
  [DllImport("kernel32.dll")] static extern IntPtr LoadResource(IntPtr m, IntPtr r);
  [DllImport("kernel32.dll")] static extern IntPtr LockResource(IntPtr r);
  [DllImport("kernel32.dll")] static extern int SizeofResource(IntPtr m, IntPtr r);

  static byte[] Get(IntPtr m, IntPtr name, int type) {
    var r = FindResource(m, name, (IntPtr)type);
    if (r == IntPtr.Zero) throw new Exception("아이콘을 찾지 못했습니다.");
    var b = new byte[SizeofResource(m, r)]; Marshal.Copy(LockResource(LoadResource(m, r)), b, 0, b.Length);
    return b;
  }

  static int Main(string[] a) {
    var m = LoadLibraryEx(Path.GetFullPath(a[0]), IntPtr.Zero, 2);
    if (m == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
    byte[] group = null;
    EnumResourceNames(m, (IntPtr)14, (h, t, n, p) => { group = Get(m, n, 14); return false; }, IntPtr.Zero);
    if (group == null) throw new Exception("아이콘이 없습니다.");
    int count = BitConverter.ToUInt16(group, 4); int at = 6 + count * 16; var images = new byte[count][];
    using (var w = new BinaryWriter(File.Create(a[1]))) {
      w.Write(group, 0, 6);
      for (int i = 0; i < count; i++) {
        images[i] = Get(m, (IntPtr)BitConverter.ToUInt16(group, 6 + i * 14 + 12), 3);
        w.Write(group, 6 + i * 14, 8); w.Write(images[i].Length); w.Write(at); at += images[i].Length;
      }
      foreach (var b in images) w.Write(b);
    }
    return 0;
  }
}
