# 用你的電腦當主機（給 iPhone 用）

MAX 不讓網頁直接抓行情，雲端中繼又會被 MAX 的防火牆擋，所以由這台電腦抓 MAX 公開行情，再交給手機上的 App。
電腦要一直開著；朋友的手機也是經過這台電腦抓行情。

## 第一次設定（Windows，約 10 分鐘）

1. 安裝 Python 3：https://www.python.org/downloads/ ，安裝時勾選「Add python.exe to PATH」。
2. 下載這個專案：https://github.com/gf183183-bot/max-trial/archive/refs/heads/main.zip ，解壓縮到例如 `D:\max-trial`。
3. 雙擊 `relay\start_trial.bat`，看到「已啟動」就好，這個視窗不要關。
4. 安裝 Tailscale：https://tailscale.com/download/windows ，用 Google 帳號登入。
5. 雙擊 `relay\setup_funnel.bat`，跳出系統管理員詢問按「是」。第一次會給你一個網址，用瀏覽器打開按同意開啟 Funnel。
6. 視窗最後會顯示 `https://電腦名稱.xxxx.ts.net`：這就是 App 網址。iPhone 用 Safari 打開 →「分享」→「加入主畫面」。

## 之後

- 每次開機雙擊 `relay\start_trial.bat` 就好（公開網址會一直保留）。想開機自動執行：按 Win+R 輸入 `shell:startup`，把 start_trial.bat 的捷徑放進去。
- 選用：用記事本打開 `relay\env.txt`，填 `GEMINI_API_KEY=你的金鑰`（https://aistudio.google.com/apikey 免費申請），重開 start_trial.bat 後，試用的人不用自己申請 AI 金鑰。
- 只轉接 MAX 公開行情（報價、K 線、市場資訊），碰不到任何人的 MAX 帳戶。
