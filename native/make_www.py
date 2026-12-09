"""把網頁版 App 複製成 iPhone App 用的 www：行情直接連 MAX（原生網路層，沒有跨網域限制）。
用法：python3 make_www.py <靜態檔資料夾> <輸出資料夾> [--smoke]
--smoke 只給雲端自動測試用：打開就自動用規則策略開始，方便截圖檢查。"""
import os, shutil, sys

src, dst = sys.argv[1], sys.argv[2]
smoke = "--smoke" in sys.argv[3:]
shutil.rmtree(dst, ignore_errors=True)
shutil.copytree(src, dst, ignore=shutil.ignore_patterns("sw.js", "config.js", "vercel.json"))
with open(os.path.join(dst, "config.js"), "w", encoding="utf-8") as f:
    f.write('/* iPhone App 版：行情直接連 MAX（由原生網路層處理）；AI 用自己的金鑰。 */\n'
            'window.MAXT_PROXY = "";\nwindow.MAXT_AI = "";\nwindow.MAXT_TITLE = "短線練習";\n'
            'window.MAXT_PRIVACY_URL = "https://max-trial-docs.vercel.app/privacy.html";\n'
            + ('window.MAXT_SMOKE = true;\n' if smoke else ''))
print("www ready", "(smoke)" if smoke else "", sorted(os.listdir(dst)))
