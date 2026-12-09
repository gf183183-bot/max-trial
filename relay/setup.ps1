<#
  短線練習：一鍵把這台 Windows 電腦設定成 App 主機
    1. 找到（或安裝）Python
    2. 啟動 App 主機（只聽本機 127.0.0.1:8790），確認抓得到 MAX 行情
    3. 開機自動啟動、插電不睡眠（會先問）
    4. 用 Tailscale Funnel 開 https 公開網址，給你和朋友的手機用
  重複執行沒關係：做過的步驟會自動略過。
#>
param(
  [switch]$CI,         # 自動測試：不問問題、不安裝軟體、不開瀏覽器
  [switch]$FunnelOnly  # 內部用：以系統管理員身分只做第 4 步的 funnel
)

$ErrorActionPreference = 'Continue'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Port = 8790
$Bat = Join-Path $Here 'start_trial.bat'
$LinkName = 'MAX-trial-host.lnk'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
try { $Host.UI.RawUI.WindowTitle = '短線練習 主機設定' } catch {}

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }
function Step([int]$N, [string]$Text) { Write-Host ''; Write-Host "[$N/4] $Text" -ForegroundColor Cyan }
function Ask([string]$Question) {
  if ($CI) { return $true }
  while ($true) {
    $a = Read-Host "$Question（Y/N）"
    if ($a -match '^\s*[Yy]') { return $true }
    if ($a -match '^\s*[Nn]') { return $false }
  }
}
function Finish([int]$Code) {
  if (-not $CI) { Write-Host ''; [void](Read-Host '按 Enter 關閉這個視窗') }
  exit $Code
}
function Has([string]$Name) { return [bool](Get-Command $Name -ErrorAction SilentlyContinue) }
function Open-Url([string]$Url) { if (-not $CI) { try { Start-Process $Url } catch {} } }
function Test-Url([string]$Url, [int]$Timeout = 3) {
  try { return ((Invoke-WebRequest -UseBasicParsing -TimeoutSec $Timeout -Uri $Url).StatusCode -eq 200) } catch { return $false }
}

# ---------- Python ----------
function Test-Python([string]$Exe, [string[]]$Pre) {
  try {
    $out = @(& $Exe @Pre -c "import sys; print(sys.executable); print(sys.version_info >= (3, 8))" 2>$null)
    if ($LASTEXITCODE -eq 0 -and $out.Count -ge 2 -and "$($out[-1])".Trim() -eq 'True') {
      $p = "$($out[0])".Trim()
      if ($p -and (Test-Path -LiteralPath $p)) { return $p }
    }
  } catch {}
  return $null
}
function Find-Python {
  if (Has 'py') { $p = Test-Python 'py' @('-3'); if ($p) { return $p } }
  foreach ($c in @('python', 'python3')) {
    if (Has $c) { $p = Test-Python $c @(); if ($p) { return $p } }
  }
  $globs = @("$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$env:ProgramFiles\Python3*\python.exe", 'C:\Python3*\python.exe')
  foreach ($g in $globs) {
    $hits = @(Get-ChildItem -Path $g -ErrorAction SilentlyContinue | Sort-Object { [int](($_.Directory.Name) -replace '\D', '') } -Descending)
    foreach ($h in $hits) { $p = Test-Python $h.FullName @(); if ($p) { return $p } }
  }
  return $null
}

# ---------- 本機主機 ----------
function Get-Health {
  try { return ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "http://127.0.0.1:$Port/healthz").Content | ConvertFrom-Json) } catch { return $null }
}
# 關掉正在跑的主機（python 和外面那層 start_trial.bat 視窗），才能換成這個資料夾的最新版本
function Stop-Relay($Health) {
  $procId = 0
  if ($Health -and $Health.pid) { $procId = [int]$Health.pid }
  if ($procId -gt 0) {
    $cur = Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue
    for ($k = 0; $k -lt 3 -and $cur; $k++) {
      $cur = Get-CimInstance Win32_Process -Filter "ProcessId=$($cur.ParentProcessId)" -ErrorAction SilentlyContinue
      if ($cur -and $cur.Name -ieq 'cmd.exe' -and "$($cur.CommandLine)" -match 'start_trial\.bat') {
        Stop-Process -Id $cur.ProcessId -Force -ErrorAction SilentlyContinue
        break
      }
    }
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
  }
  for ($i = 0; $i -lt 10 -and (Get-Health); $i++) { Start-Sleep -Seconds 1 }
  if (Get-Health) {
    Say '舊的主機關不掉：請關掉工作列上的「短線練習 主機」視窗，再雙擊 setup.bat。' 'Red'
    Finish 1
  }
}

# ---------- MAX 行情（經過本機主機） ----------
function Get-Ticker {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 15 -Uri "http://127.0.0.1:$Port/max/api/v3/ticker?market=btctwd"
    $t = $r.Content | ConvertFrom-Json
    if ([double]$t.last -gt 0) { return [double]$t.last }
  } catch {}
  return 0
}

# ---------- Tailscale ----------
function Find-Tailscale {
  $c = Get-Command 'tailscale' -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($p in @("$env:ProgramFiles\Tailscale\tailscale.exe", "${env:ProgramFiles(x86)}\Tailscale\tailscale.exe")) {
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  return $null
}
function Get-TsStatus {
  try {
    $raw = (& $script:TS status --json 2>$null | Out-String)
    if ($raw -and $raw.Trim().StartsWith('{')) { return ($raw | ConvertFrom-Json) }
  } catch {}
  return $null
}
# 執行 tailscale，邊印邊找 login.tailscale.com 的網址，找到就自動用瀏覽器打開
function Invoke-Ts([string[]]$TsArgs) {
  $opened = @{}
  $lines = New-Object System.Collections.Generic.List[string]
  & $script:TS @TsArgs 2>&1 | ForEach-Object {
    $line = "$_"
    $lines.Add($line)
    Write-Host "    $line"
    if ($line -match '(https://login\.tailscale\.com/\S+)') {
      $u = $Matches[1]
      if (-not $opened.ContainsKey($u)) {
        $opened[$u] = $true
        Say '    → 已幫你用瀏覽器打開上面的網址：在網頁上登入或按同意（Enable），完成後回到這個視窗。' 'Yellow'
        Open-Url $u
      }
    }
  }
  return [pscustomobject]@{ Code = $LASTEXITCODE; Text = ($lines -join "`n") }
}

if ($FunnelOnly) {
  $TS = Find-Tailscale
  if (-not $TS) { Finish 1 }
  $r = Invoke-Ts @('funnel', '--bg', "$Port")
  Finish $r.Code
}

Write-Host '==== 短線練習：把這台電腦設定成 App 主機 ====' -ForegroundColor Green
Say '中途會問幾個問題，照畫面回答就好；重複執行也沒關係。'
Get-ChildItem -LiteralPath $Here -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue

# 1. Python
Step 1 '找 Python（App 主機用它執行）'
$Py = Find-Python
if (-not $Py -and -not $CI -and (Has 'winget')) {
  Say '這台電腦還沒有 Python。' 'Yellow'
  if (Ask '要現在自動安裝 Python 3.12 嗎（免費，約 1～2 分鐘）？') {
    winget install -e --id Python.Python.3.12 --scope user --source winget
    $Py = Find-Python
  }
}
if (-not $Py) {
  Say '找不到 Python。請到 https://www.python.org/downloads/ 下載安裝（若有「Add python.exe to PATH」請勾選），裝好後再雙擊 setup.bat。' 'Red'
  Open-Url 'https://www.python.org/downloads/'
  Finish 1
}
Say "Python：$Py" 'Green'

# 2. 主機
Step 2 '啟動 App 主機'
$EnvFile = Join-Path $Here 'env.txt'
$EnvExample = Join-Path $Here 'env.example.txt'
if (-not (Test-Path -LiteralPath $EnvFile) -and (Test-Path -LiteralPath $EnvExample)) { Copy-Item -LiteralPath $EnvExample -Destination $EnvFile }
$CmdArgs = '/c ""' + $Bat + '" "' + $Py + '""'
$old = Get-Health
if ($old) {
  Say '主機已經在執行，換成這個資料夾的版本重新啟動…'
  Stop-Relay $old
}
Start-Process -FilePath $env:ComSpec -ArgumentList $CmdArgs -WorkingDirectory $Here -WindowStyle Minimized
$h = $null
for ($i = 0; $i -lt 30 -and -not $h; $i++) { Start-Sleep -Seconds 1; $h = Get-Health }
if (-not $h) { Say '主機沒有啟動成功：請打開工作列上的「短線練習 主機」視窗，把訊息拍照傳給 Claude。' 'Red'; Finish 1 }
Say "App 主機 v$($h.version) 已啟動（工作列上的「短線練習 主機」視窗不要關）。" 'Green'
$last = Get-Ticker
if ($last -gt 0) { Say ('MAX 行情正常：BTC/TWD 最新價 {0:N0}' -f $last) 'Green' }
else { Say '主機抓不到 MAX 行情（網路不通或被 MAX 擋）。App 會顯示更新失敗，請把這個畫面拍照傳給 Claude。' 'Yellow' }

# 3. 開機自動啟動、不睡眠
Step 3 '開機自動啟動、插電不睡眠'
$Lnk = Join-Path ([Environment]::GetFolderPath('Startup')) $LinkName
$wantLink = Test-Path -LiteralPath $Lnk
if (-not $wantLink) { $wantLink = Ask '開機登入 Windows 後，自動啟動 App 主機？' }
if ($wantLink) {
  try {
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($Lnk)
    $s.TargetPath = $env:ComSpec
    $s.Arguments = $CmdArgs
    $s.WorkingDirectory = $Here
    $s.WindowStyle = 7
    $s.Description = '短線練習 App 主機'
    $s.Save()
    Say "已設定開機自動啟動（不要的話，刪掉「啟動」資料夾裡的 $LinkName）。" 'Green'
  } catch { Say "開機自動啟動沒設定成功：$($_.Exception.Message)" 'Yellow' }
}
if (-not $CI) {
  if (Ask '插電時不要讓電腦自動睡眠（睡著時手機會連不到）？') {
    powercfg /change standby-timeout-ac 0 | Out-Null
    powercfg /change hibernate-timeout-ac 0 | Out-Null
    Say '已設定：插電時不自動睡眠（螢幕還是會照常關掉）。' 'Green'
  }
}

# 4. 公開網址
Step 4 '開 https 公開網址（Tailscale，免費）'
$TS = Find-Tailscale
if (-not $TS) {
  if ($CI) { Say '（測試模式：這台沒有 Tailscale，略過）'; Finish 0 }
  Say '還沒有安裝 Tailscale（用來給手機一個 https 網址）。' 'Yellow'
  if ((Has 'winget') -and (Ask '要現在自動安裝 Tailscale 嗎（會跳出系統管理員詢問，請按「是」）？')) {
    winget install -e --id Tailscale.Tailscale --source winget
    $TS = Find-Tailscale
  }
  if (-not $TS) {
    Say '請到 https://tailscale.com/download/windows 下載安裝，裝好後再雙擊 setup.bat。' 'Red'
    Open-Url 'https://tailscale.com/download/windows'
    Finish 1
  }
}
$st = $null
for ($i = 0; $i -lt 30; $i++) {
  $st = Get-TsStatus
  if ($st -and $st.BackendState -and (@('NoState', 'Starting') -notcontains $st.BackendState)) { break }
  Start-Sleep -Seconds 1
}
if (-not $st -or $st.BackendState -ne 'Running') {
  Say 'Tailscale 要登入一次（可以用 Google 帳號）。瀏覽器會打開登入頁，登入完回到這個視窗。' 'Yellow'
  [void](Invoke-Ts @('up'))
  $st = Get-TsStatus
  if (-not $st -or $st.BackendState -ne 'Running') {
    Say '請按工作列右下角的 Tailscale 圖示 → Log in 登入；登入好會自動繼續（最多等 10 分鐘）…' 'Yellow'
    for ($i = 0; $i -lt 300; $i++) {
      Start-Sleep -Seconds 2
      $st = Get-TsStatus
      if ($st -and $st.BackendState -eq 'Running') { break }
    }
  }
  if (-not $st -or $st.BackendState -ne 'Running') { Say 'Tailscale 還沒登入。登入後再雙擊 setup.bat 一次就好。' 'Red'; Finish 1 }
}
Say 'Tailscale 已登入。' 'Green'
Say '開公開網址：第一次會打開 Tailscale 網頁，請按同意（Enable）。' 'Yellow'
$r = Invoke-Ts @('funnel', '--bg', "$Port")
if ($r.Code -ne 0) {
  Say '需要系統管理員權限，請在跳出的視窗按「是」。' 'Yellow'
  try {
    $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-FunnelOnly')
    if ($p.ExitCode -ne 0) { Say '公開網址沒有開好，請看剛才那個視窗的訊息。' 'Red'; Finish 1 }
  } catch { Say '沒有取得系統管理員權限，公開網址沒有開好。' 'Red'; Finish 1 }
}
$st = Get-TsStatus
$dns = ''
if ($st -and $st.Self -and $st.Self.DNSName) { $dns = ([string]$st.Self.DNSName).TrimEnd('.') }
if (-not $dns) { Say '找不到這台電腦的 Tailscale 網址，請再執行一次 setup.bat。' 'Red'; Finish 1 }
$Url = "https://$dns/"
Say '確認公開網址中（第一次要申請憑證，最多約 1 分鐘）…'
$ok = $false
for ($i = 0; $i -lt 6 -and -not $ok; $i++) { $ok = Test-Url ($Url + 'healthz') 20; if (-not $ok) { Start-Sleep -Seconds 5 } }
[IO.File]::WriteAllText((Join-Path $Here 'app_url.txt'), $Url + "`r`n")
if (-not $CI) { try { Set-Clipboard -Value $Url } catch {} }

Write-Host ''
Write-Host '======================================================' -ForegroundColor Green
Write-Host "  完成！App 網址：$Url" -ForegroundColor Green
Write-Host '======================================================' -ForegroundColor Green
Say '  網址已複製：貼到 LINE 傳給自己（想試用的朋友也傳同一個）。'
Say '  iPhone：用 Safari 打開 → 下方「分享」→「加入主畫面」。'
Say '  這台電腦要開著；開機登入後主機會自動啟動。網址也存在 relay\app_url.txt。'
if (-not $ok) { Say '  （剛開好，第一次打開可能要等一下；打不開就過 1 分鐘再試）' 'Yellow' }
Open-Url $Url
Finish 0
