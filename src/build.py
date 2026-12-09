"""把試用版打包成一個 Cloudflare Worker 檔案（dist/worker.js），另外輸出一般網站用的靜態檔（dist/static）。"""
import base64, json, os, shutil, subprocess, time

HERE = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(HERE, "dist")
VERSION = time.strftime("1.0.%Y%m%d%H%M")
TEXT = {
    "/index.html": "text/html; charset=utf-8",
    "/engine.js": "text/javascript; charset=utf-8",
    "/app.js": "text/javascript; charset=utf-8",
    "/ui.js": "text/javascript; charset=utf-8",
    "/sw.js": "text/javascript; charset=utf-8",
    "/manifest.webmanifest": "application/manifest+json; charset=utf-8",
}
BIN = {"/icon-192.png": "image/png", "/icon-512.png": "image/png", "/apple-touch-icon.png": "image/png"}


def read(name, mode="r"):
    with open(os.path.join(HERE, name.lstrip("/")), mode, **({} if "b" in mode else {"encoding": "utf-8"})) as f:
        return f.read()


def text_of(path):
    s = read(path)
    if path == "/sw.js":
        s = s.replace("__VERSION__", VERSION)
    if path == "/ui.js":
        s = s.replace('const APP_BUILD = "dev";', f'const APP_BUILD = "{VERSION}";')
    return s


def main():
    files = {p: {"type": t, "body": text_of(p)} for p, t in TEXT.items()}
    files.update({p: {"type": t, "body": base64.b64encode(read(p, "rb")).decode(), "b64": True} for p, t in BIN.items()})
    system = subprocess.run(["node", "-e", "global.window=globalThis;require('./engine.js');process.stdout.write(MAXT_CORE.SYSTEM)"],
                            cwd=HERE, capture_output=True, text=True, check=True).stdout
    assert system.startswith("你是"), system
    src = read("worker_src.js")
    src = src.replace("__VERSION__", VERSION)
    src = src.replace("/*__FILES__*/ {}", json.dumps(files, ensure_ascii=False, indent=0).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))
    src = src.replace('/*__SYSTEM__*/ ""', json.dumps(system, ensure_ascii=False))
    shutil.rmtree(DIST, ignore_errors=True)
    os.makedirs(os.path.join(DIST, "static"))
    with open(os.path.join(DIST, "worker.js"), "w", encoding="utf-8") as f:
        f.write(src)
    for p in list(TEXT) + list(BIN) + ["/config.js"]:
        dst = os.path.join(DIST, "static", p.lstrip("/"))
        if p in BIN:
            shutil.copy(os.path.join(HERE, p.lstrip("/")), dst)
        else:
            with open(dst, "w", encoding="utf-8") as f:
                f.write(text_of(p) if p in TEXT else read(p))
    shutil.copy(os.path.join(DIST, "worker.js"), os.path.join(DIST, "worker_check.mjs"))
    subprocess.run(["node", "--check", os.path.join(DIST, "worker_check.mjs")], check=True)
    os.remove(os.path.join(DIST, "worker_check.mjs"))
    print("built", VERSION, os.path.getsize(os.path.join(DIST, "worker.js")), "bytes")


if __name__ == "__main__":
    main()
