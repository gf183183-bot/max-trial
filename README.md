# MAX 自動交易・試用版

用 MAX 交易所的真實行情，以虛擬資金練習加密貨幣短線交易的手機 App。
可以手動下市價、限價單，也可以讓 AI 或 8 種規則策略自動交易（15 分 K），還能回測比較策略。
每個人的帳戶、設定、紀錄只存在自己的手機。這不是投資建議。

## 安裝到 iPhone

用 Safari 打開 App 網址 → 點下方「分享」→「加入主畫面」。之後從主畫面的「MAX 試用」圖示打開。
從 LINE 打開的話，先選「用預設瀏覽器開啟」。

## 用你的電腦當主機（目前的作法）

MAX 只讓一般電腦、手機直接連，網頁跨網域和雲端中繼都會被擋，所以 App 由你的電腦提供，行情也由這台電腦抓。
Windows：下載 [main.zip](https://github.com/gf183183-bot/max-trial/archive/refs/heads/main.zip) 解壓縮，雙擊 `relay\setup.bat`，照畫面回答，最後會給你 App 網址。詳見 [`relay/README.md`](relay/README.md)。

## 檔案

- `docs/`：App 本體，部署在 Vercel（專案 Root Directory 設成 `docs`，推上 main 就會自動更新）。`vercel.json` 把 `/max/api/v3/ticker|k|markets` 轉接到 MAX 公開 API（MAX 不允許網頁直接跨網域讀取）。
- `worker.js`、`wrangler.jsonc`：Cloudflare Worker 版本。MAX 的防火牆會擋 Cloudflare Worker 發出的連線，所以行情目前不走這個版本。
- `relay/`：在你的電腦上當主機（App 畫面＋MAX 行情轉接＋選用的 AI）。
- `src/`：原始碼。`python3 src/build.py`（需要 Node.js）會產生 `src/dist/`：`vercel/`（= docs）、`static/`、`worker.js`。

## iPhone App（TestFlight）

`native/` 是 iPhone App 的外殼（Capacitor）：App 裡的網路請求走原生網路層，可以直接連 MAX。
推上 `main` 後，GitHub Actions 的「iPhone App」會在雲端 Mac 上編譯、用模擬器實測並截圖。
在專案的 Settings → Secrets and variables → Actions 加入 `ASC_KEY_ID`、`ASC_ISSUER_ID`、`ASC_KEY_P8`、`APPLE_TEAM_ID` 之後，同一個流程會簽章並上傳到 TestFlight。
