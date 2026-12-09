"""
短線練習（MAX 自動交易試用版）—— 在你自己的電腦上當主機
==========================================================

MAX 不讓網頁直接跨網域抓行情，雲端中繼（Cloudflare、Vercel）又會被 MAX 的防火牆擋，
所以改由這台電腦抓 MAX 公開行情，再交給手機上的 App。

這個程式做三件事：
  1. 提供手機 App 的畫面（docs 資料夾裡的檔案）。
  2. /max/…  轉接 MAX 公開行情（只有報價、K 線、市場資訊；唯讀，碰不到任何人的帳戶）。
  3. /ai/…   （選用）用你的 Gemini 金鑰提供 AI 給試用的人。金鑰寫在同資料夾的 env.txt：GEMINI_API_KEY=...

只用 Python 標準函式庫（3.9 以上），不用安裝其他套件。
預設只聽 127.0.0.1:8790，讓 Tailscale Funnel 把它公開成 https 網址給手機用。
"""
import json
import os
import posixpath
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
VERSION = "1.1"


def read_env(path):
    out = {}
    try:
        with open(path, encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    out[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


# 設定檔：同資料夾的 env.txt（用記事本改就好）或 .env；環境變數優先
ENV = {**read_env(os.path.join(HERE, "env.txt")), **read_env(os.path.join(HERE, ".env")),
       **{k: v for k, v in os.environ.items() if k.startswith(("TRIAL_", "GEMINI_", "AI_", "MAXT_"))}}
PORT = int(ENV.get("TRIAL_PORT", "8790"))
HOST = ENV.get("TRIAL_HOST", "127.0.0.1")
WEB = os.path.abspath(ENV.get("TRIAL_WEB", os.path.join(HERE, "..", "docs")))
MAX_API = ENV.get("MAXT_MAX_BASE", "https://max-api.maicoin.com").rstrip("/")
GEMINI = ENV.get("GEMINI_BASE", "https://generativelanguage.googleapis.com/v1beta/models/").rstrip("/") + "/"
GEMINI_KEY = ENV.get("GEMINI_API_KEY", "")
DEFAULT_MODEL = ENV.get("GEMINI_MODEL", "gemini-flash-latest")
AI_PER_IP = max(1, int(ENV.get("AI_PER_IP_10MIN", "12")))
AI_PER_HOUR = max(1, int(ENV.get("AI_PER_HOUR", "300")))

MAX_ROUTES = {"/api/v3/ticker": 3, "/api/v3/k": 15, "/api/v3/markets": 3600}   # 路徑 → 快取秒數
MAX_PARAMS = ("market", "period", "limit")
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8", ".png": "image/png", ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8"}
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "connect-src 'self' https://max-api.maicoin.com https://generativelanguage.googleapis.com https://api.anthropic.com; "
       "manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


def load_system():
    """AI 的系統提示跟 App 用同一份（從 engine.js 讀出來），不接受前端送來的。"""
    try:
        with open(os.path.join(WEB, "engine.js"), encoding="utf-8") as f:
            m = re.search(r'const SYSTEM = ("(?:[^"\\]|\\.)*");', f.read())
        return json.loads(m.group(1)) if m else ""
    except (OSError, ValueError):
        return ""


SYSTEM = load_system()
memo, memo_lock = {}, threading.Lock()
ai_hits, ai_lock = {}, threading.Lock()
ai_hour = {"start": 0.0, "n": 0}
stats = {"max_ok": 0, "max_err": 0, "ai": 0, "last_error": ""}


def fetch(url, data=None, headers=None, timeout=15):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": f"max-trial-relay/{VERSION}", "Accept": "application/json", **(headers or {})},
                                 method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def proxy_max(path, query):
    ttl = MAX_ROUTES.get(path)
    if not ttl:
        return 404, {"error": "不支援的行情路徑"}
    q = {}
    for k in MAX_PARAMS:
        v = query.get(k)
        if v is None:
            continue
        if not re.fullmatch(r"[A-Za-z0-9]{1,16}", v):
            return 400, {"error": "參數格式不對"}
        q[k] = v
    key = path + ("?" + urllib.parse.urlencode(q) if q else "")
    now = time.time()
    period = max(1, int(q.get("period", "1") or 1)) * 60 if path == "/api/v3/k" else 0
    with memo_lock:
        hit = memo.get(key)
        # K 線：快取不能跨過收盤時間，不然剛收盤的那根會拿到收盤前的舊資料
        if hit and hit["exp"] > now and (not period or hit["at"] >= now // period * period):
            return 200, hit["body"]
    try:
        status, body = fetch(MAX_API + key)
    except Exception as e:  # 網路不通、DNS、逾時
        stats["max_err"] += 1
        stats["last_error"] = f"連不上 MAX：{e}"
        return 502, {"error": "這台電腦連不上 MAX"}
    if status == 200:
        stats["max_ok"] += 1
        with memo_lock:
            if len(memo) > 200:
                for k in [k for k, v in memo.items() if v["exp"] <= now]:
                    memo.pop(k, None)
            memo[key] = {"exp": now + ttl, "at": now, "body": body}
        return 200, body
    stats["max_err"] += 1
    stats["last_error"] = f"MAX 回應 HTTP {status}：{body[:120]!r}"
    return (502 if status == 403 or status >= 500 else status), body


def allow_ai(ip):
    now = time.time()
    with ai_lock:
        if now - ai_hour["start"] > 3600:
            ai_hour.update(start=now, n=0)
        if ai_hour["n"] >= AI_PER_HOUR:
            return False
        lst = [t for t in ai_hits.get(ip, []) if now - t < 600]
        if len(lst) >= AI_PER_IP:
            ai_hits[ip] = lst
            return False
        lst.append(now)
        ai_hits[ip] = lst
        ai_hour["n"] += 1
        if len(ai_hits) > 2000:
            for k in [k for k, v in ai_hits.items() if not any(now - t < 600 for t in v)]:
                ai_hits.pop(k, None)
        return True


def proxy_ai(body, ip):
    if not GEMINI_KEY:
        return 503, {"error": "這個網址沒有提供 AI，請在設定改用自己的金鑰"}
    if len(body) > 20000:
        return 413, {"error": "內容太長"}
    try:
        req = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return 400, {"error": "格式不對"}
    prompt = req.get("prompt") if isinstance(req, dict) else None
    if not isinstance(prompt, str) or "MAX 交易所" not in prompt:
        return 400, {"error": "只提供交易判斷使用"}
    if not allow_ai(ip):
        return 429, {"error": "AI 使用太頻繁，請過幾分鐘再試（或在設定改用自己的金鑰）"}
    model = str(req.get("model") or "")
    if not re.fullmatch(r"gemini-[a-z0-9.\-]*flash[a-z0-9.\-]*", model, re.I):
        model = DEFAULT_MODEL
    payload = {"systemInstruction": {"parts": [{"text": SYSTEM}]}, "contents": [{"role": "user", "parts": [{"text": prompt}]}],
               "generationConfig": {"maxOutputTokens": 8192, "responseMimeType": "application/json"}}
    try:
        status, raw = fetch(GEMINI + urllib.parse.quote(model) + ":generateContent", json.dumps(payload).encode("utf-8"),
                            {"Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY}, timeout=90)
    except Exception:
        return 502, {"error": "連不上 Gemini"}
    try:
        data = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        data = {}
    if status != 200:
        if status == 429:
            return 429, {"error": "主機的 AI 額度暫時用完了，請稍後再試或改用自己的金鑰"}
        msg = str(((data or {}).get("error") or {}).get("message") or "")[:160]
        return 502, {"error": f"Gemini 錯誤 HTTP {status}" + (f"：{msg}" if msg else "")}
    stats["ai"] += 1
    parts = (((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or [])
    return 200, {"text": "".join(p.get("text", "") for p in parts)}


class Handler(BaseHTTPRequestHandler):
    server_version = "max-trial-relay"
    sys_version = ""

    def log_message(self, fmt, *args):  # 每次行情查詢都記會太吵，只記錯誤
        pass

    def direct_local(self):
        """這台電腦自己直接連進來（不是經過 Tailscale 等轉接）"""
        return self.client_address[0] in ("127.0.0.1", "::1") and not any(
            self.headers.get(h) for h in ("X-Forwarded-For", "X-Forwarded-Host", "Forwarded", "Tailscale-Funnel-Request"))

    def client_ip(self):
        ip = self.client_address[0]
        if ip in ("127.0.0.1", "::1"):
            fwd = self.headers.get("X-Forwarded-For", "")
            if fwd:
                return fwd.split(",")[0].strip()
        return ip

    def send(self, status, body, ctype="application/json; charset=utf-8", cache="no-store", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
        if status >= 400 and not self.path.startswith("/max/"):
            sys.stderr.write(f"[{time.strftime('%H:%M:%S')}] {self.command} {self.path.split('?')[0]} → {status}\n")

    def serve_static(self, path):
        if path == "/config.js":
            return self.send(200, f'window.MAXT_PROXY = "/max";\nwindow.MAXT_AI = {json.dumps("/ai" if GEMINI_KEY else "")};\n',
                             "text/javascript; charset=utf-8", "no-cache")
        rel = posixpath.normpath(urllib.parse.unquote(path)).lstrip("/") or "index.html"
        full = os.path.abspath(os.path.join(WEB, *rel.split("/")))
        if not full.startswith(WEB + os.sep) or not os.path.isfile(full):
            return self.send(404, "找不到這個頁面", "text/plain; charset=utf-8")
        ext = os.path.splitext(full)[1].lower()
        if ext not in MIME:
            return self.send(404, "找不到這個頁面", "text/plain; charset=utf-8")
        with open(full, "rb") as f:
            data = f.read()
        extra = {"Content-Security-Policy": CSP} if ext == ".html" else {}
        return self.send(200, data, MIME[ext], "public, max-age=86400" if ext in (".png", ".ico") else "no-cache", extra)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        try:
            if u.path.startswith("/max/"):
                q = dict(urllib.parse.parse_qsl(u.query))
                status, body = proxy_max(u.path[4:], q)
                return self.send(status, body)
            if u.path == "/ai/status":
                return self.send(200, {"enabled": bool(GEMINI_KEY)})
            if u.path == "/healthz":
                info = {"ok": True, "version": VERSION, **stats}
                if self.direct_local():          # 給 setup.ps1 重新啟動用；經過公開網址的不給
                    info["pid"] = os.getpid()
                return self.send(200, info)
            return self.serve_static(u.path)
        except Exception as e:
            sys.stderr.write(f"錯誤：{e}\n")
            return self.send(500, {"error": "主機發生錯誤"})

    def do_POST(self):
        u = urllib.parse.urlsplit(self.path)
        if u.path != "/ai/gemini":
            return self.send(405 if not u.path.startswith("/ai/") else 404, {"error": "不支援"})
        origin = self.headers.get("Origin")
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
        if origin and urllib.parse.urlsplit(origin).netloc != host:
            return self.send(403, {"error": "不允許其他網站使用"})
        n = int(self.headers.get("Content-Length") or 0)
        if n > 20000:
            return self.send(413, {"error": "內容太長"})
        status, body = proxy_ai(self.rfile.read(n), self.client_ip())
        return self.send(status, body)

    def do_PUT(self):
        self.send(405, {"error": "不支援"})

    do_DELETE = do_PATCH = do_PUT


def main():
    for stream in (sys.stdout, sys.stderr):   # 輸出被導到檔案、又不是 UTF-8 時，中文不要讓程式當掉
        try:
            stream.reconfigure(errors="replace")
        except Exception:
            pass
    if not os.path.isfile(os.path.join(WEB, "index.html")):
        print(f"找不到 App 檔案：{WEB}\\index.html（這個程式要放在 max-trial 資料夾的 relay 裡執行）")
        sys.exit(1)
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    srv.daemon_threads = True
    print(f"短線練習 主機 v{VERSION} 已啟動：http://{'127.0.0.1' if HOST in ('0.0.0.0', '') else HOST}:{PORT}")
    print(f"AI：{'用 env.txt 裡的 GEMINI_API_KEY 提供給試用的人' if GEMINI_KEY else '沒有設定（試用的人用自己的金鑰或規則策略）'}")
    print("要給手機用：雙擊同資料夾的 setup.bat，它會開出 https 網址（詳見 README）。")
    print("這個視窗不要關。按 Ctrl+C 停止。")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
