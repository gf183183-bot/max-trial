@echo off
chcp 65001 >nul
rem 用 Tailscale Funnel 把這台電腦的 App 主機（127.0.0.1:8790）開成 https 公開網址。只要做一次，重開機也會保留。
net session >nul 2>&1
if errorlevel 1 (
  echo 需要系統管理員權限，請在跳出的視窗按「是」。
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
set "TS="
where tailscale >nul 2>nul && set "TS=tailscale"
if not defined TS if exist "%ProgramFiles%\Tailscale\tailscale.exe" set "TS=%ProgramFiles%\Tailscale\tailscale.exe"
if not defined TS (
  echo 找不到 Tailscale。請先到 https://tailscale.com/download/windows 下載安裝，並用 Google 帳號登入，再執行這個檔案。
  pause
  exit /b 1
)
echo 正在開啟公開網址。第一次會出現一個網址，請用瀏覽器打開並按同意開啟 Funnel。
"%TS%" funnel --bg 8790
echo.
"%TS%" funnel status
echo.
echo 上面 https:// 開頭、.ts.net 結尾的就是 App 網址：用 iPhone 的 Safari 打開，再「分享」→「加入主畫面」。
echo 要關掉公開網址：用系統管理員身分執行 tailscale funnel --https=443 off
pause
