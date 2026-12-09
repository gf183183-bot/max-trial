@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 短線練習 主機
set "PY="
if not "%~1"=="" if exist "%~1" set PY="%~1"
if not defined PY call :findpy
if not defined PY (
  echo 找不到 Python。請雙擊同一個資料夾裡的 setup.bat，它會幫你安裝和設定。
  pause
  exit /b 1
)
:loop
%PY% trial_server.py
echo.
echo 主機停止了，5 秒後自動重新啟動（要結束請直接關掉這個視窗）
timeout /t 5 >nul
goto loop

:findpy
py -3 -c "import sys" >nul 2>nul && (set "PY=py -3" & goto :eof)
python -c "import sys" >nul 2>nul && (set "PY=python" & goto :eof)
for /d %%D in ("%LOCALAPPDATA%\Programs\Python\Python3*") do if exist "%%D\python.exe" set PY="%%D\python.exe"
goto :eof
