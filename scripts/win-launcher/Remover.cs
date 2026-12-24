using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;

/* "RemoteManager 지우기.exe": 포터블 exe 를 지운 뒤에도 남는 폴더를 정리한다.
 *  - 풀어 둔 프로그램 파일: 언제나 지운다 (다시 받으면 되는 것)
 *  - 서버 목록·비밀번호·설정: 직접 고른 때에만, 한 번 더 묻고, 휴지통으로 보낸다
 */
static class Remover {
  /** 서버 목록이 있는 곳. 점검할 때만 환경 변수로 바꾼다 */
  static string Data {
    get {
      var t = Environment.GetEnvironmentVariable("RM_PORTABLE_DATA");
      return string.IsNullOrEmpty(t) ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), Launcher.App) : t;
    }
  }

  static long SizeOf(string dir) {
    try { return new DirectoryInfo(dir).GetFiles("*", System.IO.SearchOption.AllDirectories).Sum(f => f.Length); } catch (IOException) { return 0; } catch (UnauthorizedAccessException) { return 0; }
  }

  static bool AppRunning(string root) {
    return System.Diagnostics.Process.GetProcessesByName(Launcher.App).Length > 0 || Directory.Exists(root) && Directory.GetDirectories(root).Any(Launcher.Running);
  }

  /** 앱이 막 꺼졌거나 보안 프로그램이 파일을 보고 있으면 잠깐 동안 지워지지 않는다. 몇 초 동안 다시 해 본다 */
  static void Retry(Action job) {
    for (int i = 0; ; i++) {
      try { job(); return; }
      catch (IOException) { if (i >= 25) throw; } catch (UnauthorizedAccessException) { if (i >= 25) throw; }
      System.Threading.Thread.Sleep(200);
    }
  }

  public static int Run(string self) {
    string root = Launcher.Root;
    // 이 프로그램은 풀어 둔 폴더 안에서만 쓴다. 엉뚱한 곳으로 옮겨 실행해도 정해진 폴더만 지운다
    bool hasRoot = Directory.Exists(root), hasData = Directory.Exists(Data);
    var f = new Form {
      Text = Launcher.App + " 지우기", FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, ShowIcon = false,
      StartPosition = FormStartPosition.CenterScreen, ClientSize = new Size(470, 218), Font = new Font("Malgun Gothic", 9), AutoScaleDimensions = new SizeF(96, 96), AutoScaleMode = AutoScaleMode.Dpi,
    };
    var gray = SystemColors.GrayText;
    f.Controls.Add(new Label { Text = "이 PC 에 남은 " + Launcher.App + " 파일을 지웁니다.", AutoSize = true, Location = new Point(16, 14) });
    f.Controls.Add(new CheckBox { Text = "프로그램 파일 (" + SizeOf(root) / 1048576 + "MB)", Checked = true, Enabled = false, AutoSize = true, Location = new Point(18, 44) });
    f.Controls.Add(new Label { Text = root, AutoEllipsis = true, ForeColor = gray, Location = new Point(35, 66), Size = new Size(420, 18) });
    var data = new CheckBox { Name = "data", Text = "저장한 서버 목록·비밀번호·설정도 지우기", Enabled = hasData, AutoSize = true, Location = new Point(18, 94) };
    f.Controls.Add(data);
    f.Controls.Add(new Label { Text = hasData ? Data : "저장한 것이 없습니다", AutoEllipsis = true, ForeColor = gray, Location = new Point(35, 116), Size = new Size(420, 18) });
    f.Controls.Add(new Label { Text = "내려받은 exe 파일은 직접 지워 주세요.", AutoSize = true, ForeColor = gray, Location = new Point(16, 148) });
    var ok = new Button { Name = "ok", Text = "지우기", Location = new Point(284, 178), Size = new Size(82, 28) };
    var no = new Button { Text = "취소", DialogResult = DialogResult.Cancel, Location = new Point(372, 178), Size = new Size(82, 28) };
    f.Controls.Add(ok); f.Controls.Add(no); f.CancelButton = no; f.ActiveControl = no;
    ok.Click += (s, a) => {
      f.UseWaitCursor = true;
      for (int i = 0; i < 15 && AppRunning(root); i++) System.Threading.Thread.Sleep(200); // 방금 껐으면 끝날 때까지 잠깐
      f.UseWaitCursor = false;
      if (AppRunning(root)) {
        MessageBox.Show(f, Launcher.App + " 이(가) 켜져 있습니다. 먼저 끄고 다시 눌러 주세요.", f.Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
        return;
      }
      if (data.Checked && MessageBox.Show(f, "저장한 서버와 비밀번호가 모두 없어집니다. 계속할까요?\r\n\r\n휴지통으로 보내므로, 휴지통을 비우기 전에는 되돌릴 수 있습니다.", f.Text,
        MessageBoxButtons.OKCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
      f.DialogResult = DialogResult.OK;
    };
    if (f.ShowDialog() != DialogResult.OK) return 0;

    string left = "";
    if (data.Checked) {
      try { Retry(() => { if (Directory.Exists(Data)) FileSystem.DeleteDirectory(Data, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin); }); }
      catch (Exception e) { left += "\r\n" + Data + "\r\n  " + e.Message; }
    }
    // 실행 중인 자기 자신은 지울 수 없어 임시 폴더로 옮긴다 (수십 KB, 디스크 정리 때 없어진다)
    if (hasRoot) {
      try {
        if (self.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) File.Move(self, Path.Combine(Path.GetTempPath(), Launcher.App + "-remove-" + DateTime.Now.Ticks + ".exe"));
        Retry(() => { if (Directory.Exists(root)) Directory.Delete(root, true); });
      } catch (Exception e) { left += "\r\n" + root + "\r\n  " + e.Message; }
    }
    if (left == "") MessageBox.Show("지웠습니다." + (hasData && !data.Checked ? "\r\n\r\n서버 목록과 설정은 남겨 두었습니다. 나중에 다시 쓰면 그대로 나옵니다." : ""), f.Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
    else MessageBox.Show("일부를 지우지 못했습니다. 다른 프로그램이 쓰고 있을 수 있으니 잠시 뒤 직접 지워 주세요.\r\n" + left, f.Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
    return left == "" ? 0 : 1;
  }
}
