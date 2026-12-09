/*
 * MAX 自動交易・試用版 —— Cloudflare Worker（整個 App 就這一個檔案）
 * 版本 __VERSION__
 *
 * 這個 Worker 做三件事：
 *   1. 提供手機 App 畫面（加到主畫面後就像一般 App）。
 *   2. /max/…  轉接 MAX 交易所的公開行情（只有報價、K 線、市場資訊，唯讀）。
 *   3. /ai/…   （選用）用你的 Gemini 金鑰提供 AI 給試用的人，他們就不用自己申請金鑰。
 *
 * 要開第 3 項：在這個 Worker 的 Settings → Variables and Secrets 新增一個 Secret，
 *   名稱 GEMINI_API_KEY，值貼上 Google AI Studio 的金鑰。不加也能用（試用的人改用自己的金鑰或規則策略）。
 * 可選的設定（一般變數）：AI_PER_IP_10MIN（每個人每 10 分鐘最多幾次，預設 12）、AI_PER_HOUR（全部人每小時最多幾次，預設 300）。
 *
 * 這個 Worker 不會碰任何人的 MAX 帳戶，也不能下真的單。
 */

const VERSION = "__VERSION__";
const FILES = /*__FILES__*/ {};
const SYSTEM = /*__SYSTEM__*/ "";

const MAX_API = "https://max-api.maicoin.com";
const MAX_ROUTES = {"/api/v3/ticker": 3, "/api/v3/k": 15, "/api/v3/markets": 3600};   // 路徑 → 快取秒數
const MAX_PARAMS = ["market", "period", "limit"];
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/";
const DEFAULT_MODEL = "gemini-flash-latest";

const SEC = {"x-content-type-options": "nosniff", "referrer-policy": "no-referrer"};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "connect-src 'self' https://max-api.maicoin.com https://generativelanguage.googleapis.com https://api.anthropic.com; " +
  "manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const memo = new Map();      // 行情短暫快取（同一台機器上的請求共用）
const aiHits = new Map();    // 每個 IP 的 AI 使用時間
let aiHour = {start: 0, n: 0};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {status, headers: {"content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SEC}});
}
function bytes(b64) {
  const bin = atob(b64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function prune(map, now) { for (const [k, v] of map) if ((v.exp || 0) <= now) map.delete(k); }

// ── App 畫面 ──
function serveFile(path, env, method) {
  let body, type, cache = "no-cache";
  if (path === "/config.js") {
    body = `window.MAXT_PROXY = "/max";\nwindow.MAXT_AI = ${env.GEMINI_API_KEY ? '"/ai"' : '""'};\n`;
    type = "text/javascript; charset=utf-8";
  } else {
    const f = FILES[path === "/" ? "/index.html" : path];
    if (!f) return null;
    body = f.b64 ? bytes(f.body) : f.body;
    type = f.type;
    if (f.b64) cache = "public, max-age=86400";
  }
  const headers = {"content-type": type, "cache-control": cache, ...SEC};
  if (type.startsWith("text/html")) headers["content-security-policy"] = CSP;
  if (path === "/sw.js") headers["service-worker-allowed"] = "/";
  return new Response(method === "HEAD" ? null : body, {headers});
}

// ── MAX 行情轉接 ──
async function proxyMax(url) {
  const path = url.pathname.slice(4);
  const ttl = MAX_ROUTES[path];
  if (!ttl) return json({error: "不支援的行情路徑"}, 404);
  const q = new URLSearchParams();
  for (const k of MAX_PARAMS) {
    const v = url.searchParams.get(k);
    if (v === null) continue;
    if (!/^[a-z0-9]{1,16}$/i.test(v)) return json({error: "參數格式不對"}, 400);
    q.set(k, v);
  }
  const key = path + (String(q) ? "?" + q : "");
  const now = Date.now(), hit = memo.get(key);
  const out = (status, body) => new Response(body, {status, headers: {"content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SEC}});
  // K 線：快取不能跨過收盤時間，不然剛收盤的那根會拿到收盤前的舊資料
  const periodMs = path === "/api/v3/k" ? (Math.max(1, +q.get("period") || 1) * 60e3) : 0;
  const fresh = h => h && h.exp > now && (!periodMs || h.at >= Math.floor(now / periodMs) * periodMs);
  if (fresh(hit)) return out(200, hit.body);
  let r;
  try { r = await fetch(MAX_API + key, {headers: {"accept": "application/json", "user-agent": "maxt-trial/" + VERSION}}); }
  catch (e) { return json({error: "連不上 MAX"}, 502); }
  const body = await r.text();
  if (r.ok) {
    if (memo.size > 200) prune(memo, now);
    memo.set(key, {exp: now + ttl * 1000, at: now, body});
    return out(200, body);
  }
  return out(r.status === 403 || r.status >= 500 ? 502 : r.status, body);
}

// ── AI（主機提供 Gemini）──
function allowAi(ip, env, now) {
  const perIp = Math.max(1, +env.AI_PER_IP_10MIN || 12), perHour = Math.max(1, +env.AI_PER_HOUR || 300);
  if (now - aiHour.start > 3600e3) aiHour = {start: now, n: 0};
  if (aiHour.n >= perHour) return false;
  const list = (aiHits.get(ip) || []).filter(t => now - t < 600e3);
  if (list.length >= perIp) { aiHits.set(ip, list); return false; }
  list.push(now); aiHits.set(ip, list); aiHour.n++;
  if (aiHits.size > 2000) for (const [k, v] of aiHits) if (!v.some(t => now - t < 600e3)) aiHits.delete(k);
  return true;
}
async function proxyAi(request, env, url) {
  if (url.pathname === "/ai/status") return json({enabled: !!env.GEMINI_API_KEY});
  if (url.pathname !== "/ai/gemini" || request.method !== "POST") return json({error: "沒有這個功能"}, 404);
  if (!env.GEMINI_API_KEY) return json({error: "這個網址沒有提供 AI，請在設定改用自己的金鑰"}, 503);
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return json({error: "不允許其他網站使用"}, 403);
  const raw = await request.text();
  if (raw.length > 20000) return json({error: "內容太長"}, 413);
  let body;
  try { body = JSON.parse(raw); } catch (e) { return json({error: "格式不對"}, 400); }
  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  if (!prompt.includes("MAX 交易所")) return json({error: "只提供交易判斷使用"}, 400);
  if (!allowAi(request.headers.get("cf-connecting-ip") || "?", env, Date.now())) return json({error: "AI 使用太頻繁，請過幾分鐘再試（或在設定改用自己的金鑰）"}, 429);
  let model = String(body.model || "");
  if (!/^gemini-[a-z0-9.\-]*flash[a-z0-9.\-]*$/i.test(model)) model = env.GEMINI_MODEL || DEFAULT_MODEL;
  let r;
  try {
    r = await fetch(GEMINI + encodeURIComponent(model) + ":generateContent", {
      method: "POST", headers: {"content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY},
      body: JSON.stringify({systemInstruction: {parts: [{text: SYSTEM}]}, contents: [{role: "user", parts: [{text: prompt}]}],
        generationConfig: {maxOutputTokens: 8192, responseMimeType: "application/json"}}),   // 新版 Flash 不吃 temperature；思考與回答共用上限
    });
  } catch (e) { return json({error: "連不上 Gemini"}, 502); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 429) return json({error: "主機的 AI 額度暫時用完了，請稍後再試或改用自己的金鑰"}, 429);
    const msg = data && data.error && data.error.message ? String(data.error.message).slice(0, 160) : "";
    return json({error: `Gemini 錯誤 HTTP ${r.status}${msg ? "：" + msg : ""}`}, 502);
  }
  const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
  return json({text: parts.map(p => p.text || "").join("")});
}

export default {
  async fetch(request, env) {
    env = env || {};
    const url = new URL(request.url), path = url.pathname;
    try {
      if (path.startsWith("/max/")) return request.method === "GET" ? await proxyMax(url) : json({error: "只能讀取"}, 405);
      if (path.startsWith("/ai/")) return await proxyAi(request, env, url);
      if (request.method !== "GET" && request.method !== "HEAD") return json({error: "不支援"}, 405);
      return serveFile(path, env, request.method) || new Response("找不到這個頁面", {status: 404, headers: {"content-type": "text/plain; charset=utf-8", ...SEC}});
    } catch (e) {
      return json({error: "主機發生錯誤"}, 500);
    }
  },
};
