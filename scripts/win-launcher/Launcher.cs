using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

/* 윈도우용 포터블 실행기.
 * 처음 한 번만 %LOCALAPPDATA%\RemoteManager-portable\<버전>-<해시>\ 에 풀고, 다음부터는 풀어 둔 것을 바로 켠다.
 * 뒤에 앱 파일 묶음이 없으면 "지우기" 프로그램으로 동작한다 (Remover.cs). 풀 때 자기 앞부분만 떼어 그 폴더에 넣어 둔다.
 */
static class Launcher {
  public const string App = "RemoteManager";
  public const string RemoverName = App + " 지우기.exe";
  const string NoteName = "이 폴더는 지워도 됩니다.txt";
  const string Note = "RemoteManager 를 빨리 켜려고 프로그램 파일을 풀어 둔 폴더입니다. 서버 목록과 비밀번호는 여기에 없습니다.\r\n\r\n"
    + "- 지워도 됩니다. 다음에 exe 를 켜면 다시 풀립니다.\r\n"
    + "- RemoteManager 를 더 쓰지 않으면 \"" + RemoverName + "\" 를 실행하세요. 서버 목록과 설정까지 지울지 고를 수 있습니다.\r\n"
    + "- 서버 목록과 설정은 %APPDATA%\\RemoteManager 에 있습니다. 그 폴더를 지우면 저장한 서버가 모두 사라집니다.\r\n";

  /** 풀어 두는 곳. 점검할 때만 환경 변수로 바꾼다 */
  public static string Root {
    get {
      var t = Environment.GetEnvironmentVariable("RM_PORTABLE_ROOT");
      return string.IsNullOrEmpty(t) ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), App + "-portable") : t;
    }
  }

  [STAThread] static int Main() {
    Application.EnableVisualStyles();
    string self = Assembly.GetExecutingAssembly().Location;
    try {
      var x = Index.Read(self);
      if (x == null) return Remover.Run(self);
      string root = Root, home = Path.Combine(root, x.Version + "-" + x.Id);
      bool fresh = false;
      // 두 번 눌러도 한쪽만 풀고, 나머지는 기다렸다가 풀린 것을 쓴다
      using (var m = new Mutex(false, App + "-portable-unpack")) {
        try { m.WaitOne(120000); } catch (AbandonedMutexException) { }
        try {
          if (!x.Ready(home)) { fresh = true; Directory.CreateDirectory(root); Splash(x, () => Unpack(x, root, home)); }
        } finally { m.ReleaseMutex(); }
      }
      var si = new ProcessStartInfo(Path.Combine(home, App + ".exe"), Args()) { UseShellExecute = false, WorkingDirectory = home };
      si.EnvironmentVariables["PORTABLE_EXECUTABLE_FILE"] = self;
      si.EnvironmentVariables["PORTABLE_EXECUTABLE_DIR"] = Path.GetDirectoryName(self);
      using (var p = Process.Start(si)) {
        if (fresh) { try { p.WaitForInputIdle(20000); } catch (InvalidOperationException) { } CleanOld(root, home); }
      }
      return 0;
    } catch (Exception e) {
      MessageBox.Show("프로그램을 준비하지 못했습니다.\r\n디스크에 빈 공간이 400MB 넘게 있는지 확인하고, 그래도 안 되면 파일을 다시 받아 보세요.\r\n\r\n" + e.Message, App, MessageBoxButtons.OK, MessageBoxIcon.Error);
      return 1;
    }
  }

  /** 임시 이름으로 다 푼 다음에 이름을 바꾼다. 중간에 꺼져도 덜 풀린 폴더를 쓰는 일이 없다 */
  static void Unpack(Index x, string root, string home) {
    string work = Path.Combine(root, ".tmp-" + Process.GetCurrentProcess().Id);
    try {
      x.Extract(work);
      File.WriteAllText(Path.Combine(work, ".ready"), x.Version + "\r\n");
      if (Directory.Exists(home)) Directory.Move(home, Path.Combine(root, ".old-" + DateTime.Now.Ticks));
      for (int i = 0; ; i++) {
        try { Directory.Move(work, home); break; }
        catch (IOException) { if (i > 50) throw; Thread.Sleep(200); } // 보안 프로그램이 막 푼 파일을 보고 있는 중
        catch (UnauthorizedAccessException) { if (i > 50) throw; Thread.Sleep(200); }
      }
    } catch { try { Directory.Delete(work, true); } catch (Exception) { } throw; }
    // 안내 파일과 지우기 프로그램. 못 써도 앱은 켠다
    try {
      File.WriteAllText(Path.Combine(root, NoteName), Note, new UTF8Encoding(true));
      using (var f = File.OpenRead(x.Self)) {
        var b = new byte[Payload.PeEnd(f)];
        f.Position = 0; Payload.ReadFully(f, b, b.Length);
        File.WriteAllBytes(Path.Combine(root, RemoverName), b);
      }
    } catch (IOException) { } catch (UnauthorizedAccessException) { }
  }

  /** 그 폴더의 앱이 켜져 있는지: 실행 중인 exe 는 쓰기로 열 수 없다 */
  public static bool Running(string dir) {
    var exe = Path.Combine(dir, App + ".exe");
    if (!File.Exists(exe)) return false;
    try { using (new FileStream(exe, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) return false; }
    catch (IOException) { return true; } catch (UnauthorizedAccessException) { return true; }
  }

  /** 새 버전을 풀었을 때만: 예전 버전과 풀다 만 폴더를 지운다. 켜져 있는 버전은 두고 다음에 지운다 */
  static void CleanOld(string root, string home) {
    foreach (var d in Directory.GetDirectories(root)) {
      if (string.Equals(d, home, StringComparison.OrdinalIgnoreCase) || Running(d)) continue;
      try { var t = Path.Combine(root, ".del-" + DateTime.Now.Ticks); Directory.Move(d, t); Directory.Delete(t, true); }
      catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
  }

  /** 받은 인수를 친 그대로 앱에 넘긴다 */
  static string Args() {
    string c = Environment.CommandLine; int i;
    if (c.StartsWith("\"")) i = c.IndexOf('"', 1) + 1;
    else { i = c.IndexOf(' '); if (i < 0) i = c.Length; }
    return c.Substring(i).TrimStart();
  }

  static void Splash(Index x, ThreadStart job) {
    Exception err = null;
    var f = new Form {
      Text = App, FormBorderStyle = FormBorderStyle.FixedDialog, ControlBox = false, StartPosition = FormStartPosition.CenterScreen,
      ClientSize = new Size(380, 80), Font = new Font("Malgun Gothic", 9), AutoScaleDimensions = new SizeF(96, 96), AutoScaleMode = AutoScaleMode.Dpi,
    };
    var bar = new ProgressBar { Location = new Point(16, 42), Size = new Size(348, 18), Maximum = 1000 };
    f.Controls.Add(new Label { Text = "처음 한 번만 준비합니다. 다음부터는 바로 켜집니다.", AutoSize = true, Location = new Point(16, 14) });
    f.Controls.Add(bar);
    var tick = new System.Windows.Forms.Timer { Interval = 100 };
    tick.Tick += (s, a) => bar.Value = (int)Math.Min(1000, x.Done * 1000 / x.Total);
    tick.Start();
    var t = new Thread(() => { try { job(); } catch (Exception e) { err = e; } f.BeginInvoke((Action)f.Close); });
    f.Shown += (s, a) => t.Start();
    Application.Run(f);
    t.Join();
    if (err != null) throw new IOException(err.Message, err);
  }
}
