@echo off
chcp 65001 >nul
rem 一鍵設定：雙擊這個檔案，照畫面回答就好（重複執行也沒關係）
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
exit /b %errorlevel%
