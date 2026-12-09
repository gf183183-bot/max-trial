# 用你的電腦當 App 主機（給 iPhone 用）

MAX 不讓網頁直接抓行情，雲端中繼又會被 MAX 的防火牆擋，所以由這台電腦抓 MAX 公開行情、提供 App 畫面，再用 Tailscale（免費）給手機一個 https 網址。
電腦要開著；朋友的手機也是經過這台電腦。

## 設定（Windows，一次，約 10 分鐘）

1. 在電腦下載 https://github.com/gf183183-bot/max-trial/archive/refs/heads/main.zip ，按右鍵「解壓縮全部」。
2. 打開解壓出來的 `relay` 資料夾，雙擊 `setup.bat`。若跳出「Windows 已保護您的電腦」：按「其他資訊」→「仍要執行」。
3. 照畫面回答：
   - 沒有 Python、Tailscale 時會問要不要自動安裝：按 Y；跳出系統管理員詢問按「是」。
   - Tailscale 第一次要登入（可用 Google 帳號），瀏覽器會自動打開登入頁。
   - 第一次開公開網址時，瀏覽器會打開 Tailscale 網頁：按同意（Enable）。
   - 開機自動啟動、插電不睡眠：建議都按 Y。
4. 最後會顯示 `https://電腦名稱.xxxx.ts.net/`，而且已經複製好：貼到 LINE 傳給自己 → iPhone 用 Safari 打開 →「分享」→「加入主畫面」。

## 平常

- 電腦開機、登入 Windows 後主機會自動啟動（工作列上的「短線練習 主機」視窗不要關）。
- 忘了網址：看 `relay\app_url.txt`，或再雙擊一次 `setup.bat`。
- 更新：下載新的 zip，解壓後整包覆蓋原本的資料夾（選「取代」），再雙擊 `setup.bat`。你的 `env.txt` 不會被蓋掉。
- 選用 AI 金鑰：用記事本打開 `relay\env.txt`，填 `GEMINI_API_KEY=你的金鑰`（https://aistudio.google.com/apikey 免費申請），存檔後再雙擊 `setup.bat`。試用的人就不用自己申請。
- 關掉公開網址：用系統管理員身分開「命令提示字元」，執行 `tailscale funnel --https=443 off`。
- 主機只聽這台電腦自己（127.0.0.1），只轉接 MAX 公開行情（報價、K 線、市場資訊），碰不到任何人的 MAX 帳戶，也不會開放電腦裡的其他東西。

## 檔案

- `setup.bat`／`setup.ps1`：一鍵設定（找或裝 Python、啟動主機、開機自動啟動、Tailscale 公開網址）。
- `start_trial.bat`：主機的視窗（當掉會自動重開）。
- `trial_server.py`：主機本體（Python 內建模組，不用另外安裝套件）。
- `env.example.txt`：設定範本，第一次執行 `setup.bat` 會複製成 `env.txt`。
