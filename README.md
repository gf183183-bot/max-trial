# MAX 自動交易・試用版

用 MAX 交易所的真實行情，以虛擬資金練習加密貨幣短線交易的手機 App。
可以手動下市價、限價單，也可以讓 AI 或 8 種規則策略自動交易（15 分 K），還能回測比較策略。
每個人的帳戶、設定、紀錄只存在自己的手機。這不是投資建議。

## 安裝到 iPhone

用 Safari 打開 App 網址 → 點下方「分享」→「加入主畫面」。之後從主畫面的「MAX 試用」圖示打開。
從 LINE 打開的話，先選「用預設瀏覽器開啟」。

## 檔案

- `docs/`：App 本體（GitHub Pages 的網址就是這個資料夾）
- `worker.js`、`wrangler.jsonc`：Cloudflare 版本（選用：行情轉接，還有用主人的 Gemini 金鑰提供 AI 給試用的人）
- `src/`：原始碼。`python3 src/build.py`（需要 Node.js）會重新產生 `src/dist/`
