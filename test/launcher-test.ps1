# 윈도우 포터블 실행기와 "지우기" 프로그램 점검.
#   powershell -ExecutionPolicy Bypass -File test\launcher-test.ps1 dist\RemoteManager-x.y.z-portable.exe [화면을 저장할 폴더]
# 임시 폴더에 풀고 임시 데이터 폴더를 쓴다. RemoteManager 가 켜져 있으면 돌지 않는다. 실패가 있으면 종료 코드 1.
param([Parameter(Mandatory)][string]$Exe, [string]$Shots)
$ErrorActionPreference = 'Stop'
if (Get-Process RemoteManager -EA SilentlyContinue) { 'RemoteManager 를 먼저 끄세요.'; exit 2 }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f); }
'@
$Exe = (Resolve-Path $Exe).Path
$T = Join-Path $env:TEMP ('rm launcher 점검 ' + [IO.Path]::GetRandomFileName().Substring(0, 6)) # 빈칸과 한글이 든 경로
$root = "$T\cache"; $data = "$T\data"; $ud = "$T\profile"
New-Item -ItemType Directory $T, $data | Out-Null
$env:RM_PORTABLE_ROOT = $root; $env:RM_PORTABLE_DATA = $data
$script:failed = 0
function Check($name, $ok, $info) { if ($ok) { "PASS $name" } else { $script:failed++; "FAIL $name  -> $info" } }
function WaitFor([scriptblock]$f, $sec = 30) { $s = [Diagnostics.Stopwatch]::StartNew(); while ($s.Elapsed.TotalSeconds -lt $sec) { $r = & $f; if ($r) { return $r }; Start-Sleep -Milliseconds 60 } }
function AppWin($dir = $root) { Get-Process RemoteManager -EA SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -like "$dir\*" } | Select-Object -First 1 }
function Start-App($file = $Exe) { $s = [Diagnostics.Stopwatch]::StartNew(); $p = Start-Process $file "`"--user-data-dir=$ud`"" -PassThru; $w = WaitFor { AppWin }; $script:sec = $s.Elapsed.TotalSeconds; $script:launcher = $p; $w }
function Stop-App($w) { if ($w) { [void]$w.CloseMainWindow(); [void]$w.WaitForExit(10000) }; [void]$launcher.WaitForExit(15000); [void](WaitFor { -not (Get-Process RemoteManager -EA SilentlyContinue) } 10) }
function Homes { @(Get-ChildItem $root -Directory -Force | ForEach-Object Name) }
# 창과 단추
$AE = [Windows.Automation.AutomationElement]; $TS = [Windows.Automation.TreeScope]
function Wins($id) { $c = New-Object Windows.Automation.PropertyCondition($AE::ProcessIdProperty, $id); @($AE::RootElement.FindAll($TS::Subtree, (New-Object Windows.Automation.AndCondition($c, (New-Object Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [Windows.Automation.ControlType]::Window)))))) }
function Texts($w) { ($w.FindAll($TS::Descendants, [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -join '|' }
function Press($w, $name) { $b = $w.FindFirst($TS::Descendants, (New-Object Windows.Automation.PropertyCondition($AE::NameProperty, $name))); if (-not $b) { throw "단추가 없음: $name" }; [void][W]::PostMessage([IntPtr]$b.Current.NativeWindowHandle, 0xF5, 0, 0); Start-Sleep -Milliseconds 400 }
function Shot($w, $name) { if (-not $Shots) { return }; $r = $w.Current.BoundingRectangle; $b = New-Object Drawing.Bitmap ([int]$r.Width), ([int]$r.Height); $g = [Drawing.Graphics]::FromImage($b); $dc = $g.GetHdc(); [void][W]::PrintWindow([IntPtr]$w.Current.NativeWindowHandle, $dc, 2); $g.ReleaseHdc($dc); $b.Save("$Shots\$name.png") }
# 이 점검이 휴지통으로 보낸 것 (원래 있던 폴더로 가려낸다)
function InBin { @((New-Object -ComObject Shell.Application).Namespace(10).Items() | Where-Object { $_.ExtendedProperty('System.Recycle.DeletedFrom') -eq $T } | ForEach-Object { $_.Path }) }
function MsgBox($id, $has) { WaitFor { Wins $id | Where-Object { (Texts $_) -like "*$has*" } | Select-Object -Last 1 } 10 }

try {
  # ---------- 풀기 ----------
  $w = Start-App
  Check ('처음 켜기 ({0:n1}초)' -f $sec) $w '창이 뜨지 않음'
  $h = @(Homes)[0]; $exeDir = "$root\$h"
  Check '버전 폴더 하나만' ((Homes).Count -eq 1 -and $h -notlike '.*') (Homes)
  Check '안내 파일과 지우기 프로그램' ((Test-Path "$root\이 폴더는 지워도 됩니다.txt") -and (Get-Item "$root\RemoteManager 지우기.exe").Length -lt 500KB) (Get-ChildItem $root).Name
  Stop-App $w
  $w = Start-App; Check ('두 번째 켜기 ({0:n1}초)' -f $sec) ($w -and $sec -lt 4) $sec; Stop-App $w
  $bad = "$exeDir\locales\ko.pak"; Remove-Item $bad
  $w = Start-App; Check '없어진 파일을 다시 푼다' ($w -and (Test-Path $bad)) ''; Stop-App $w

  # ---------- 예전 버전 ----------
  Copy-Item $exeDir "$root\1.0.0-running" -Recurse; Copy-Item $exeDir "$root\1.0.0-idle" -Recurse; New-Item -ItemType Directory "$root\.tmp-1" | Out-Null
  $old = Start-Process "$root\1.0.0-running\RemoteManager.exe" "`"--user-data-dir=$T\old`"" -PassThru; [void](WaitFor { AppWin "$root\1.0.0-running" })
  $n = (Get-ChildItem "$root\1.0.0-running" -Recurse -File).Count
  Remove-Item "$exeDir\.ready" # 새로 푼 것처럼
  $p = Start-Process $Exe "`"--user-data-dir=$ud`"" -PassThru; $launcher = $p; $w = WaitFor { AppWin $exeDir }; [void]$p.WaitForExit(20000)
  Check '켜져 있는 예전 버전은 그대로' (-not $old.HasExited -and (Get-ChildItem "$root\1.0.0-running" -Recurse -File).Count -eq $n) (Homes)
  Check '안 쓰는 예전 버전과 풀다 만 폴더는 지운다' (((Homes | Sort-Object) -join ',') -eq (($h, '1.0.0-running' | Sort-Object) -join ',')) (Homes)
  [void]$old.CloseMainWindow(); [void]$old.WaitForExit(10000); Stop-App $w

  # ---------- 두 번 누르기 ----------
  Remove-Item "$exeDir\.ready"
  $a = Start-Process $Exe "`"--user-data-dir=$ud`"" -PassThru; Start-Sleep -Milliseconds 250; $b = Start-Process $Exe "`"--user-data-dir=$ud`"" -PassThru
  $launcher = $a; $w = WaitFor { AppWin }; [void]$a.WaitForExit(20000); [void]$b.WaitForExit(20000); Start-Sleep 1
  Check '연달아 두 번 눌러도 창 하나' ($a.ExitCode -eq 0 -and $b.ExitCode -eq 0 -and @(Get-Process RemoteManager | Where-Object MainWindowHandle -ne 0).Count -eq 1) "$($a.ExitCode) $($b.ExitCode)"

  # ---------- 지우기 (앱이 켜져 있는 동안) ----------
  Set-Content "$data\profiles.json" '{}'
  $rm = Start-Process "$root\RemoteManager 지우기.exe" -PassThru; $d = MsgBox $rm.Id '프로그램 파일'
  Check '지우기 창' $d ''
  Shot $d 'remover'
  Press $d '지우기'; $m = MsgBox $rm.Id '켜져 있습니다'
  Check '켜져 있으면 지우지 않는다' ($m -and (Test-Path "$exeDir\RemoteManager.exe")) ''
  Press $m '확인'; Stop-App $w

  # ---------- 서버 목록은 남기기 (기본) ----------
  Press $d '지우기'; $m = MsgBox $rm.Id '지웠습니다'
  Check '프로그램 파일만 지운다' ($m -and -not (Test-Path $root) -and (Test-Path "$data\profiles.json")) "$(Test-Path $root) $(Test-Path $data) $(Wins $rm.Id | ForEach-Object { Texts $_ })"
  Check '서버 목록을 남겼다고 알려 준다' ((Texts $m) -like '*남겨 두었습니다*') (Texts $m)
  Press $m '확인'; [void]$rm.WaitForExit(5000)

  # ---------- 서버 목록까지 지우기: 한 번 더 묻고, 취소할 수 있다 ----------
  $w = Start-App; Stop-App $w
  $rm = Start-Process "$root\RemoteManager 지우기.exe" -PassThru; $d = MsgBox $rm.Id '프로그램 파일'
  Press $d '저장한 서버 목록·비밀번호·설정도 지우기'; Press $d '지우기'; $m = MsgBox $rm.Id '모두 없어집니다'
  Check '서버 목록을 지우기 전에 한 번 더 묻는다' $m ''
  Shot $m 'remover-confirm'
  Press $m '취소'; Start-Sleep -Milliseconds 300
  Check '취소하면 아무것도 지우지 않는다' ((Test-Path "$data\profiles.json") -and (Test-Path "$exeDir\RemoteManager.exe")) ''
  Press $d '지우기'; $m = MsgBox $rm.Id '모두 없어집니다'; Press $m '확인'; $m = MsgBox $rm.Id '지웠습니다'
  Check '둘 다 지운다 (서버 목록은 휴지통으로)' ($m -and -not (Test-Path $root) -and -not (Test-Path $data) -and @(InBin).Count -eq 1) "$(Test-Path $root) $(Test-Path $data) $(InBin)"
  Press $m '확인'; [void]$rm.WaitForExit(5000)

  # ---------- 손상된 exe ----------
  $cut = "$T\cut.exe"; $f = [IO.File]::OpenRead($Exe); $buf = New-Object byte[] (30MB); [void]$f.Read($buf, 0, $buf.Length); $f.Close(); [IO.File]::WriteAllBytes($cut, $buf)
  $p = Start-Process $cut -PassThru; $m = MsgBox $p.Id '준비하지 못했습니다'
  Check '덜 받은 exe 는 이유를 알려 주고 끝난다' ($m -and -not (Test-Path $root)) ''
  if ($m) { Press $m '확인' }; [void]$p.WaitForExit(5000)
} catch { $failed++; "FAIL 점검 중 오류: $_ ($($_.InvocationInfo.ScriptLineNumber)줄)" }
finally {
  Get-Process RemoteManager, 'RemoteManager 지우기' -EA SilentlyContinue | Where-Object { $_.Path -like "$T\*" } | Stop-Process -Force
  Start-Sleep -Milliseconds 500; Remove-Item $T -Recurse -Force -EA SilentlyContinue
  InBin | ForEach-Object { Remove-Item -LiteralPath $_, ($_ -replace '\\\$R([^\\]*)$', '\$I$1') -Recurse -Force -EA SilentlyContinue }
  Get-ChildItem $env:TEMP -Filter 'RemoteManager-remove-*.exe' | Remove-Item -Force -EA SilentlyContinue
}
"실패 $failed 개"; exit [int]($failed -gt 0)
