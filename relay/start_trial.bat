@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 短線練習 主機
set "PY="
py -3 --version >nul 2>nul && set "PY=py -3"
if not defined PY python --version >nul 2>nul && set "PY=python"
if not defined PY (
  echo 找不到 Python。請先安裝 Python 3：https://www.python.org/downloads/
  echo 安裝時記得勾選「Add python.exe to PATH」，裝好後再雙擊這個檔案。
  pause
  exit /b 1
)
:loop
%PY% trial_server.py
echo.
echo 主機停止了，5 秒後自動重新啟動（要結束請直接關掉這個視窗）
timeout /t 5 >nul
goto loop
