/* MAX 自動交易・試用版：手機畫面。資料都來自 app.js 的本機 api()。 */
"use strict";
const APP_VERSION = "試用版 1.0";
const APP_BUILD = "1.0.202612091111";
const APP = window.MAXT_APP;
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v == null ? "" : v).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};
const S = {
  env: null, tab: "overview", state: null, cv: null, draft: null, dirty: false,
  bt: null, btResult: null, btCompare: null, btBusy: false, rec: "trades", recData: null,
  ord: {side: "buy", type: "market", amount: "", qty: "", price: ""}, timer: null, busy: false,
  ob: {brain: "ai", provider: "", key: "", strategy: "ema_cross", bot: true},
};
const STATE_LABEL = {running: ["自動交易中", "run"], off: ["自動交易關閉", ""], halted: ["今日停損", "stop"], error: ["連線異常", "err"], starting: ["載入行情", ""]};
const ACT_LABEL = {buy: "買進", sell: "賣出", hold: "觀望"};
const LOGO = `<div class="logo"><svg width="30" height="30" viewBox="0 0 24 24" fill="#fff"><rect x="4.6" y="13" width="3.4" height="6" rx=".6"/><rect x="10.3" y="8" width="3.4" height="7" rx=".6"/><rect x="16" y="4" width="3.4" height="7" rx=".6"/><rect x="6" y="11.5" width=".6" height="9"/><rect x="11.7" y="6.5" width=".6" height="10"/><rect x="17.4" y="2.5" width=".6" height="10"/></svg></div>`;

// ── 格式 ──
const nf = new Intl.NumberFormat("zh-TW", {maximumFractionDigits: 0});
const bad = n => n == null || n === "" || isNaN(n);
const money = n => bad(n) ? "—" : nf.format(Math.round(n));
const signed = n => bad(n) ? "—" : (n > 0.5 ? "+" : n < -0.5 ? "−" : "") + nf.format(Math.abs(Math.round(n)));
const pct = (n, d = 2) => bad(n) ? "—" : (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(d) + "%";
const plainPct = (n, d = 1) => bad(n) ? "—" : (+n).toFixed(d) + "%";
const tone = n => bad(n) ? "" : n > 0.5 ? "up" : n < -0.5 ? "down" : "";
const toneP = n => bad(n) ? "" : n > 0.005 ? "up" : n < -0.005 ? "down" : "";
// 數量無條件捨去到 8 位：精度以下的零頭不會顯示成「可賣 0.00000001」
const qty = n => bad(n) ? "—" : (Math.floor(+n * 1e8 + 1e-4) / 1e8).toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
function tm(ts, date = true) {
  if (!ts) return "—";
  const d = new Date(ts * 1000), p = x => String(x).padStart(2, "0");
  return (date ? `${p(d.getMonth() + 1)}/${p(d.getDate())} ` : "") + `${p(d.getHours())}:${p(d.getMinutes())}`;
}
const dateOnly = ts => { const d = new Date(ts * 1000); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
const now = () => Date.now() / 1000;
function until(ts) { const s = Math.max(0, Math.round(ts - now())); return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`; }
const cfgOf = cv => cv.config.envs.paper;
const NATIVE = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === "function" && window.Capacitor.isNativePlatform());
const APP_TITLE = window.MAXT_TITLE || "MAX 自動交易";
const PRIVACY_URL = window.MAXT_PRIVACY_URL || "privacy.html";
const standalone = () => NATIVE || (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;

// ── 連線（本機引擎）──
class ApiErr extends Error { constructor(msg, status) { super(msg); this.status = status; } }
async function api(path, body) {
  try { return await APP.api(path, body); }
  catch (e) { throw new ApiErr(e.message || String(e), e.status || 400); }
}

// ── 提示與對話框 ──
let toastTimer;
function toast(msg, err) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, err ? 5000 : 2600);
}
function dialog({title, body, ok = "確定", danger = false, cancel = "取消"}) {
  return new Promise(resolve => {
    const m = $("#modal"), f = $("#modalForm");
    $("#modalTitle").textContent = title; $("#modalBody").textContent = body || "";
    $("#modalOk").textContent = ok; $("#modalOk").className = "btn " + (danger ? "danger" : "primary");
    $("#modalCancel").textContent = cancel || "取消"; $("#modalCancel").hidden = cancel === null;
    $("#modalBtns").className = "btns" + (cancel === null ? "" : " two");
    m.hidden = false;
    const done = v => { m.hidden = true; f.onsubmit = null; $("#modalCancel").onclick = null; resolve(v); };
    f.onsubmit = e => { e.preventDefault(); done(true); };
    $("#modalCancel").onclick = () => done(false);
  });
}
const info = (title, body) => dialog({title, body, ok: "知道了", cancel: null});

// ── 選環境 ──
async function showChooser() {
  stopPolling();
  S.env = null;
  $("#top").hidden = true; $("#tabs").hidden = true; $("#view").innerHTML = ""; $("#onboard").hidden = true;
  const box = $("#chooserBody");
  $("#chooser").hidden = false;
  let ov = null;
  try { ov = await api("/api/overview"); } catch (e) {}
  const p = ov ? ov.paper : null;
  const st = s => (STATE_LABEL[s] || ["—"])[0];
  box.innerHTML = `${LOGO}<h3>選擇交易環境</h3><p>MAX 交易所的即時行情・${esc(APP_VERSION)}</p>
    <button class="envcard paper" data-act="enter-env">
      <span class="t">虛擬環境<span class="tag">模擬資金</span></span>
      <span class="d">用真實行情、虛擬的資金練習：手動下市價、限價單，或讓 AI 自動做短線，不會動到真的錢。</span>
      ${p && APP.onboarded() ? `<span class="s num"><span>模擬總資產 <b>${money(p.equity)}</b></span><span class="${tone(p.total_pnl)}">累計 ${signed(p.total_pnl)}</span><span>${esc(st(p.state))}</span>${p.open_orders ? `<span>掛單 ${p.open_orders} 張</span>` : ""}</span>` : ""}
    </button>
    <button class="envcard live off" data-act="live-info">
      <span class="t">實體環境<span class="tag">試用版未開放</span></span>
      <span class="d">用真的錢在 MAX 下單，要在自己的電腦上跑桌電版。</span>
    </button>
    <p class="foot">帳戶、設定、紀錄都只存在這支手機。不是投資建議。</p>`;
}
function enterEnv() {
  $("#chooser").hidden = true;
  if (!APP.onboarded()) { showOnboard(); return; }
  startMain();
}
async function startMain() {
  S.env = "paper"; S.bt = null; S.btResult = null; S.btCompare = null; S.recData = null; S.dirty = false;
  S.ord = {side: "buy", type: "market", amount: "", qty: "", price: ""};
  $("#onboard").hidden = true; $("#chooser").hidden = true; $("#top").hidden = false; $("#tabs").hidden = false;
  try { await Promise.all([refreshState(), loadConfig()]); } catch (e) { toast(e.message, true); }
  if (location.hash !== "#overview") location.hash = "#overview"; else route();
  schedule(); syncWake();
}

// ── 第一次使用 ──
function showOnboard() {
  const ob = S.ob;
  if (!ob.provider) ob.provider = APP.hasAiServer() ? "server" : "gemini";
  $("#onboard").hidden = false;
  renderOnboard();
}
function renderOnboard() {
  const ob = S.ob, C = window.MAXT_CORE;
  const provs = Object.entries(C.AI_PROVIDERS).filter(([k]) => k !== "server" || APP.hasAiServer());
  const provBtns = provs.map(([k, v]) => `<button type="button" class="opt ${ob.provider === k ? "on" : ""}" data-act="ob-prov" data-key="${k}"><b>${esc(v.replace(/（.*）/, ""))}</b><span>${k === "server" ? "不用申請，直接用（建議）" : k === "gemini" ? "Google AI Studio 可以免費申請" : "用自己的 Anthropic API 金鑰"}</span></button>`).join("");
  const keyBox = ob.provider === "server" ? "" : `<label class="field"><span>${ob.provider === "gemini" ? "Gemini" : "Claude"} API 金鑰</span>
      <input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(ob.key)}" data-ob="key" placeholder="貼上金鑰">
      <small>${ob.provider === "gemini" ? `到 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> 免費申請。` : `到 <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Anthropic Console</a> 申請（要付費）。`}金鑰只存在這支手機，App 直接連 ${ob.provider === "gemini" ? "Google" : "Anthropic"}。</small></label>`;
  const strat = Object.entries(C.STRATEGIES).map(([k, v]) => `<button type="button" class="chip ${ob.strategy === k ? "on" : ""}" data-act="ob-strat" data-key="${k}">${esc(v.name)}</button>`).join("");
  $("#onboardBody").innerHTML = `${LOGO}<h3>開始之前</h3>
    <p>用 MAX 交易所的真實行情、虛擬的 10 萬台幣練習短線交易。不會動到真的錢，也不需要 MAX 帳號。</p>
    <section class="card"><h2>誰來做交易決定？</h2><div class="form">
      <div class="seg" role="group" aria-label="交易大腦"><button type="button" class="${ob.brain === "ai" ? "on" : ""}" data-act="ob-brain" data-key="ai">AI 主導</button><button type="button" class="${ob.brain === "rules" ? "on" : ""}" data-act="ob-brain" data-key="rules">規則策略</button></div>
      ${ob.brain === "ai" ? `<p class="desc">每根 15 分 K 收盤時，AI 看行情和 8 種策略的訊號，決定買、賣或不動，也決定這筆下多少、停損停利放哪。停損由程式盯盤執行。</p>
        <div class="opts">${provBtns}</div>${keyBox}`
      : `<p class="desc">選一種策略，訊號出現就照規則買賣，不問 AI。之後可以在「回測」比較 8 種策略的歷史表現。</p>
        <div class="chips">${strat}</div><p class="desc">${esc(C.STRATEGIES[ob.strategy].desc)}</p>`}
    </div></section>
    <label class="check"><input type="checkbox" data-ob="bot" ${ob.bot ? "checked" : ""}><span>現在就開啟自動交易（之後可以隨時關）</span></label>
    <p class="foot">App 開著時才會即時盯盤；關掉再打開時，會先補算這段期間的停損停利。虛擬成交用當下報價計算，和真實成交會有差距。這不是投資建議。</p>
    <button class="btn primary" data-act="ob-go">開始</button>`;
}

// ── 小圖 ──
function sparkline(vals) {
  if (!vals || vals.length < 2) return "";
  const lo = Math.min(...vals), hi = Math.max(...vals), r = hi - lo || 1, W = 300, H = 64;
  const pts = vals.map((v, i) => [(i / (vals.length - 1)) * W, H - 4 - ((v - lo) / r) * (H - 10)]);
  const line = pts.map(p => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ");
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <polygon points="0,${H} ${line} ${W},${H}" fill="var(--accent)" opacity=".1"/>
    <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3.5" fill="var(--accent)"/></svg>`;
}
function equityChart(curve, start) {
  if (!curve || curve.length < 2) return "";
  const W = 340, H = 190, L = 54, R = 8, T = 10, B = 24;
  const vals = curve.flatMap(p => [p[1], p[2]]).concat([start]);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.08 || hi * 0.01 || 1; lo -= pad; hi += pad;
  const x = i => L + (i / (curve.length - 1)) * (W - L - R);
  const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = k => curve.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + "," + y(p[k]).toFixed(1)).join("");
  const grid = [hi - pad, (hi + lo) / 2, lo + pad].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="var(--line)"/>
    <text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="var(--mute)">${esc(money(v))}</text>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="資產曲線">${grid}
    <line x1="${L}" x2="${W - R}" y1="${y(start).toFixed(1)}" y2="${y(start).toFixed(1)}" stroke="var(--mute)" stroke-dasharray="2 4" opacity=".7"/>
    <path d="${path(2)}" fill="none" stroke="var(--mute)" stroke-width="1.6" stroke-dasharray="5 4"/>
    <path d="${path(1)}" fill="none" stroke="var(--accent)" stroke-width="2.2"/>
    <circle cx="${x(curve.length - 1).toFixed(1)}" cy="${y(curve[curve.length - 1][1]).toFixed(1)}" r="3.5" fill="var(--accent)"/>
    <text x="${L}" y="${H - 6}" font-size="11" fill="var(--mute)">${esc(dateOnly(curve[0][0]))}</text>
    <text x="${W - R}" y="${H - 6}" font-size="11" fill="var(--mute)" text-anchor="end">${esc(dateOnly(curve[curve.length - 1][0]))}</text></svg>
    <div class="legend"><span><b style="background:var(--accent)"></b>策略</span><span><b style="background:var(--mute)"></b>同金額買進持有</span><span><b style="background:none;border-top:2px dotted var(--mute);height:0"></b>起始資金</span></div>`;
}

// ── 上方狀態列 ──
function renderTop() {
  const st = S.state;
  if (!st) return;
  const [label, cls] = STATE_LABEL[st.state] || ["—", ""];
  const pill = $("#statePill"); pill.textContent = label; pill.className = "pill " + cls;
  $("#sub").textContent = `${st.market_label} · ${st.period_label} K · ${st.ai.mode === "lead" ? "AI 主導" : st.strategy.name + (st.ai.mode === "review" ? "＋AI 複核" : "")}`;
}

// ── 總覽 ──
let installEvt = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; });
window.addEventListener("appinstalled", () => { installEvt = null; store.set("maxt_install_done", "1"); if (S.tab === "overview") render(); });
function renderOverview() {
  const st = S.state;
  if (!st) return `<div class="skel"></div><div class="skel"></div>`;
  const b = st.book, s = st.status;
  const out = [];
  if (!standalone() && !store.get("maxt_install_done") && !store.get("maxt_install_hide")) out.push(`<div class="banner tip">把這個網頁加到手機主畫面，就能像 App 一樣全螢幕打開。
      <div class="btns two"><button class="btn quiet" data-act="install">${installEvt ? "安裝到主畫面" : "怎麼加"}</button><button class="btn quiet" data-act="install-hide">先不用</button></div></div>`);
  if (st.ai.mode !== "off" && st.ai.problem) out.push(`<div class="banner warn">AI 還不能用：${esc(st.ai.problem)}。AI 設定好之前，自動交易不會進場（停損照常）。<button class="link" data-act="goto" data-tab="config">去設定</button></div>`);
  if (st.state === "error") out.push(`<div class="banner err">行情連線異常，這段時間不會自動交易，App 會自動重試。<br><span class="small">${esc(s.error)}</span></div>`);
  if (st.state === "halted") out.push(`<div class="banner warn">今日虧損已達上限 ${money(st.risk.daily_loss_twd)} 元，今天不再自動開新倉；停損仍然有效。</div>`);
  const wakeOK = "wakeLock" in navigator, wakeOn = store.get("maxt_wake") === "1";
  out.push(`<section class="card"><div class="botcard"><div class="txt">
      <div class="mid">自動交易${st.bot_on ? "開著" : "關閉"}</div>
      <div class="msg" style="margin-top:2px">${esc(s.msg || "")}</div></div>
      <button class="switch ${st.bot_on ? "on" : ""}" data-act="bot">${st.bot_on ? "關閉" : "開啟"}</button></div>
      ${st.bot_on ? `<p class="desc" style="margin-top:10px">App 開著才會即時盯盤；關掉再打開時，會先補算這段期間的停損停利。</p>${wakeOK ? `<div class="chips" style="margin-top:8px"><button class="chip ${wakeOn ? "on" : ""}" data-act="wake">螢幕保持亮著：${wakeOn ? "開" : "關"}</button></div>` : ""}` : ""}</section>`);
  const used = b.day_pnl < 0 ? Math.min(100, -b.day_pnl / st.risk.daily_loss_twd * 100) : 0;
  out.push(`<section class="card"><h2>模擬總資產（台幣）</h2>
      <div class="big num">${money(b.equity)}</div>
      <div class="msg num"><span class="${tone(b.total_pnl)}">累計 ${signed(b.total_pnl)}（${pct(b.total_pnl / b.start_cash * 100)}）</span>・可用現金 ${money(b.available_cash)}</div>
      <div class="row" style="margin-top:10px"><span>今日損益</span><span class="num ${tone(b.day_pnl)}">${signed(b.day_pnl)}</span></div>
      ${used >= 1 ? `<div class="bar"><i style="width:${used.toFixed(0)}%"></i></div><div class="small mute num" style="margin-top:4px">單日虧損額度已用 ${used.toFixed(0)}%（上限 ${money(st.risk.daily_loss_twd)}）</div>` : ""}</section>`);
  const nxt = s.next_close_ts ? `下次判斷 ${tm(s.next_close_ts, false)}（${until(s.next_close_ts)}後）` : "";
  out.push(`<section class="card"><h2>${esc(st.market_label)} 現價<span class="small num">${s.bid ? `買一 ${money(s.bid)}・賣一 ${money(s.ask)}` : ""}</span></h2>
      <div class="big num">${s.price ? money(s.price) : "載入中…"}</div>${sparkline(s.closes)}
      <div class="msg small">${esc(st.period_label)} K，最近 ${s.closes ? s.closes.length : 0} 根・${esc(nxt)}</div></section>`);
  if (b.holding) {
    out.push(`<section class="card"><h2>持倉<button class="act" data-act="goto" data-tab="trade">下單</button></h2>
      <div class="row first"><span>數量</span><span class="num">${qty(b.qty)} ${esc(st.base)}</span></div>
      <div class="row"><span>平均成本</span><span class="num">${money(b.avg_cost)}</span></div>
      <div class="row"><span>未實現損益</span><span class="num ${tone(b.unrealized)}">${signed(b.unrealized)}（${pct(b.unrealized / b.cost * 100)}）</span></div>
      <div class="row"><span>停損價</span><span class="num">${b.sl_price ? money(b.sl_price) + `（${pct((b.sl_price / b.avg_cost - 1) * 100)}）` : "—"}</span></div>
      <div class="row"><span>停利價</span><span class="num">${b.tp_price ? money(b.tp_price) + `（${pct((b.tp_price / b.avg_cost - 1) * 100)}）` : "未設定"}</span></div>
      <div class="row"><span>持有自</span><span>${tm(b.entry_ts)}</span></div>
      <p class="desc" style="margin-top:6px">${st.bot_on ? "停損、停利由程式盯盤執行；AI 主導時，AI 會在每根 K 線收盤時決定要不要賣或上移停損。" : "自動交易關閉時，停損停利不會自動執行。"}</p>
      <div class="btns"><button class="btn quiet" data-act="sell-all">全部賣出</button></div></section>`);
  } else out.push(`<section class="card"><h2>持倉</h2><div class="empty">目前沒有持倉。</div></section>`);
  if (b.orders && b.orders.length) out.push(`<section class="card"><h2>掛單中 ${b.orders.length} 張<button class="act" data-act="goto" data-tab="trade">查看</button></h2>${b.orders.slice(0, 3).map((o, i) => `<div class="tr ${i ? "" : "first"}"><div class="h"><span><span class="sig ${o.side}">限價${o.side === "buy" ? "買" : "賣"}</span><span class="num">${qty(o.qty)}</span> @ <span class="num">${money(o.price)}</span></span><span class="small mute">#${o.id}</span></div></div>`).join("")}</section>`);
  out.push(renderBrain(st));
  const evs = (st.events || []).slice(0, 6).map(e => `<div class="ev ${esc(e.level)}"><i></i><div>${esc(e.text)}<small>${tm(e.ts)}</small></div></div>`).join("") || `<div class="empty">還沒有事件。</div>`;
  out.push(`<section class="card"><h2>最近事件<button class="act" data-act="goto" data-tab="records">全部紀錄</button></h2>${evs}</section>`);
  return out.join("");
}
function renderBrain(st) {
  const s = st.status, sig = s.signal, dec = s.decision, ai = s.ai_last, mode = st.ai.mode;
  const title = mode === "lead" ? "AI 主導" : mode === "review" ? `${st.strategy.name}＋AI 複核` : st.strategy.name;
  let html = `<section class="card"><h2>判斷<span class="small">${esc(title)}${mode !== "off" ? "・" + esc(st.ai.provider) : ""}</span></h2>`;
  if (mode !== "off") {
    if (s.ai_busy) html += `<div class="mid">AI 判斷中…</div>`;
    else if (ai) {
      html += `<div class="row first"><span>AI ${tm(ai.ts)}</span><span>${ai.ok ? `<span class="sig ${ai.action}">${ACT_LABEL[ai.action]}</span><span class="num small">信心 ${Math.round(ai.confidence * 100)}%</span>` : `<span class="up small">沒有回應</span>`}</span></div>
        <div class="msg">${esc(ai.ok ? ai.reason : ai.error)}<span class="small">（${(ai.ms / 1000).toFixed(1)} 秒）</span></div>`;
      if (ai.ok && ai.action === "buy" && dec && dec.plan) html += `<div class="plan num"><span>用額度 ${dec.plan.size_pct.toFixed(0)}%</span><span>停損 ${dec.plan.sl_pct.toFixed(2)}%</span><span>停利 ${dec.plan.tp_pct ? dec.plan.tp_pct.toFixed(2) + "%" : "不設"}</span></div>`;
    } else html += `<div class="empty">${mode === "lead" ? "每根 K 線收盤時，AI 會看行情和 8 種策略的訊號，決定買、賣或不動。" : "策略喊買進時，會先問 AI 同不同意。"}</div>`;
  }
  if (sig) html += `<div class="row" style="margin-top:8px"><span>${mode === "lead" ? "參考：" : ""}${esc(st.strategy.name)} ${tm(sig.ts + st.period * 60, false)}</span><span><span class="sig ${sig.action}">${ACT_LABEL[sig.action]}</span></span></div><div class="msg">${esc(sig.reason)}</div>`;
  else if (mode === "off") html += `<div class="empty">${st.bot_on ? "等第一根 K 線收盤後判斷。" : "開啟自動交易後，每根 K 線收盤時判斷一次。"}</div>`;
  if (dec && (dec.action !== "hold" || mode !== "off")) html += `<div class="msg"><b>結果：</b>${esc(ACT_LABEL[dec.action])}（${esc(dec.by)}）</div>`;
  return html + `</section>`;
}

// ── 下單 ──
function renderTrade() {
  const st = S.state;
  if (!st) return `<div class="skel"></div>`;
  const b = st.book, s = st.status, o = S.ord;
  const fee = st.fee_rate_pct / 100;
  const px = o.type === "limit" ? +o.price : (o.side === "buy" ? s.ask : s.bid);
  let preview = "";
  if (o.side === "buy") {
    const amt = +o.amount;
    if (amt > 0 && px > 0) preview = `<div class="row"><span>預估數量</span><span class="num">${qty(amt / px * (1 - fee))} ${esc(st.base)}</span></div><div class="row"><span>手續費約</span><span class="num">${money(amt * fee)} 元（從幣扣）</span></div>`;
  } else {
    const q = +o.qty;
    if (q > 0 && px > 0) preview = `<div class="row"><span>預估拿回</span><span class="num">${money(q * px * (1 - fee))} 元</span></div><div class="row"><span>手續費約</span><span class="num">${money(q * px * fee)} 元</span></div>`;
  }
  const amountChips = [1000, 5000, 10000, 20000].map(v => `<button type="button" class="chip" data-act="ord-amt" data-v="${v}">${money(v)}</button>`).join("") + `<button type="button" class="chip" data-act="ord-amt" data-v="all">全部</button>`;
  const qtyChips = [25, 50, 100].map(v => `<button type="button" class="chip" data-act="ord-qty" data-v="${v}">${v}%</button>`).join("");
  const note = o.type === "market" ? `虛擬市價：以目前${o.side === "buy" ? "賣一" : "買一"}價成交。`
    : `限價單會掛著，${o.side === "buy" ? "價格跌到" : "價格漲到"}限價才成交，成交價就是你的限價。掛單期間會先保留${o.side === "buy" ? "資金" : "數量"}。App 關著時，下次打開會用 K 線補算有沒有到價。`;
  let html = `<section class="card"><div class="quote"><div><div class="small mute">${esc(st.market_label)}</div><div class="big num">${money(s.price)}</div></div>
      <div class="ba num">買一 <b>${money(s.bid)}</b><br>賣一 <b>${money(s.ask)}</b></div></div></section>
    <section class="card"><div class="form">
      <div class="seg" role="group" aria-label="買賣"><button type="button" class="${o.side === "buy" ? "on buy" : ""}" data-act="ord-side" data-v="buy">買進</button><button type="button" class="${o.side === "sell" ? "on sell" : ""}" data-act="ord-side" data-v="sell">賣出</button></div>
      <div class="seg" role="group" aria-label="單別"><button type="button" class="${o.type === "market" ? "on" : ""}" data-act="ord-type" data-v="market">市價</button><button type="button" class="${o.type === "limit" ? "on" : ""}" data-act="ord-type" data-v="limit">限價</button></div>
      ${o.type === "limit" ? `<label class="field"><span>限價（台幣）</span><input class="bigin num" type="number" inputmode="decimal" step="any" value="${esc(o.price)}" data-ord="price" placeholder="${money(o.side === "buy" ? s.bid : s.ask)}"></label>` : ""}
      ${o.side === "buy" ? `<label class="field"><span>買進金額（台幣）<span class="num">可用 ${money(b.available_cash)}</span></span><input class="bigin num" type="number" inputmode="decimal" step="any" value="${esc(o.amount)}" data-ord="amount" placeholder="0"></label><div class="chips">${amountChips}</div>`
        : `<label class="field"><span>賣出數量（${esc(st.base)}）<span class="num">可賣 ${qty(b.available_qty)}</span></span><input class="bigin num" type="number" inputmode="decimal" step="any" value="${esc(o.qty)}" data-ord="qty" placeholder="0"></label><div class="chips">${qtyChips}</div>`}
      <div class="preview" ${preview ? "" : "hidden"}>${preview}</div>
      <p class="desc">${esc(note)}</p>
      <button class="btn ${o.side === "buy" ? "danger" : "primary"}" data-act="ord-submit" style="${o.side === "sell" ? "background:var(--down);border-color:var(--down)" : ""}">虛擬${o.type === "limit" ? "掛" : ""}${o.side === "buy" ? "買進" : "賣出"}</button>
      ${st.bot_on ? `<p class="desc">自動交易開著：機器人會一起管理這個帳戶的持倉（包含停損與 AI 賣出）。</p>` : ""}
    </div></section>`;
  const orders = (b.orders || []).map((x, i) => `<div class="tr ${i ? "" : "first"}"><div class="h"><span><span class="sig ${x.side}">限價${x.side === "buy" ? "買" : "賣"}</span><span class="num">${qty(x.qty)}</span> @ <span class="num">${money(x.price)}</span></span><button class="chip" data-act="ord-cancel" data-id="${x.id}">取消</button></div><small>#${x.id}・${tm(x.ts)} 掛單・${x.side === "buy" ? `保留 ${money(x.qty * x.price)} 元` : "保留數量"}</small></div>`).join("") || `<div class="empty">沒有掛單。</div>`;
  html += `<section class="card"><h2>掛單中</h2>${orders}</section>`;
  const trades = (st.trades || []).map((t, i) => `<div class="tr ${i ? "" : "first"}"><div class="h"><span><span class="sig ${t.side}">${ACT_LABEL[t.side]}</span><span class="num">${qty(t.qty)}</span> @ <span class="num">${money(t.price)}</span></span><span class="num ${tone(t.pnl)}">${t.pnl == null ? money(t.amount) + " 元" : signed(t.pnl)}</span></div><small>${esc(t.time)}・${esc(t.source)}</small></div>`).join("") || `<div class="empty">還沒有成交。</div>`;
  return html + `<section class="card"><h2>最近成交<button class="act" data-act="goto" data-tab="records">全部</button></h2>${trades}</section>`;
}

// ── 回測 ──
const maxDays = period => Math.floor(10000 * period / 1440);
function btDefaults() {
  const c = cfgOf(S.cv);
  return {strategy: c.strategy, params: JSON.parse(JSON.stringify(c.params)), period: c.period, days: Math.min(30, maxDays(c.period))};
}
function renderBacktest() {
  if (!S.cv) return `<div class="skel"></div>`;
  if (!S.bt) S.bt = btDefaults();
  const o = S.cv.options, bt = S.bt, c = cfgOf(S.cv), spec = o.strategies[bt.strategy];
  const strats = Object.entries(o.strategies).map(([k, v]) => `<button type="button" class="chip ${k === bt.strategy ? "on" : ""}" data-act="bt-strategy" data-key="${k}">${esc(v.name)}</button>`).join("");
  const params = spec.params.map(p => `<label class="field"><span>${esc(p.label)}</span><input type="number" inputmode="decimal" step="${p.step || 1}" min="${p.min}" max="${p.max}" value="${bt.params[bt.strategy][p.key]}" data-bt="${p.key}"></label>`).join("");
  const periods = Object.entries(o.periods).map(([k, v]) => `<option value="${k}" ${+k === +bt.period ? "selected" : ""}>${esc(v)}</option>`).join("");
  const md = maxDays(bt.period);
  const days = [7, 14, 30, 60, 90].map(d => `<button type="button" class="chip ${d === bt.days ? "on" : ""}" data-act="bt-days" data-days="${d}" ${d > md ? "disabled" : ""}>${d} 天</button>`).join("");
  const r = c.risk;
  return `<section class="card"><h2>回測設定<span class="small">真實歷史行情</span></h2><div class="form">
      <div class="chips" role="group" aria-label="策略">${strats}</div>
      <p class="desc">${esc(spec.desc)}</p>
      <div class="grid2">${params}</div>
      <div class="grid2"><label class="field"><span>K 線週期</span><select data-bt="period">${periods}</select></label>
        <label class="field"><span>市場</span><select disabled><option>${esc(o.markets[c.market])}</option></select></label></div>
      <div class="field"><span>期間（這個週期最多 ${md} 天）</span><div class="chips">${days}</div></div>
      <p class="desc">每筆 ${money(r.order_twd)}、停損 ${r.stop_loss_pct}%、停利 ${r.take_profit_pct ? r.take_profit_pct + "%" : "不設"}、單日虧損上限 ${money(r.daily_loss_twd)}、手續費 ${S.cv.config.fee_rate_pct}%，起始資金 ${money(S.cv.config.paper_start_cash)}。</p>
      <div class="btns two"><button class="btn primary" data-act="bt-run" ${S.btBusy ? "disabled" : ""}>${S.btBusy ? "計算中…" : "開始回測"}</button><button class="btn" data-act="bt-compare" ${S.btBusy ? "disabled" : ""}>比較全部策略</button></div>
    </div></section>` + (S.btCompare ? renderCompare() : "") + (S.btResult ? renderBtResult() : "") +
    `<p class="desc" style="padding:0 4px">回測只能測規則策略，不含 AI（AI 讀過歷史行情，回測會失真）。AI 主導的效果請開自動交易觀察。過去的表現不代表未來。</p>`;
}
function renderBtResult() {
  const r = S.btResult, o = S.cv.options;
  const trades = (r.trade_list || []).slice().reverse().slice(0, 30).map((t, i) => `<div class="tr ${i ? "" : "first"}"><div class="h"><span>${tm(t.entry_ts)} → ${t.exit_ts ? tm(t.exit_ts) : "持有中"}</span><span class="num ${tone(t.pnl)}">${signed(t.pnl)}（${pct(t.pct)}）</span></div>
      <small>${money(t.entry_price)} → ${money(t.exit_price)}・${esc(t.exit_reason)}</small></div>`).join("") || `<div class="empty">這段期間沒有交易。</div>`;
  return `<section class="card"><h2>回測結果<span class="small">${esc(r.strategy_name)} ${esc(Object.values(r.params).join(" / "))}・${esc(o.periods[r.period])}</span></h2>
    <div class="msg small" style="margin:0 0 10px">${esc(dateOnly(r.start_ts))}–${esc(dateOnly(r.end_ts))}，${money(r.bars)} 根 K 線</div>
    <div class="vs"><div><div class="small mute">策略報酬</div><div class="mid num ${toneP(r.return_pct)}">${pct(r.return_pct)}</div><div class="small num ${tone(r.pnl)}">${signed(r.pnl)} 元</div></div>
      <div><div class="small mute">同金額買進持有</div><div class="mid num ${toneP(r.bh_return_pct)}">${pct(r.bh_return_pct)}</div><div class="small num ${tone(r.bh_pnl)}">${signed(r.bh_pnl)} 元</div></div></div>
    ${equityChart(r.curve, r.start_cash)}
    <div class="grid2" style="margin-top:12px">
      <div class="tile"><div class="l">最大回撤</div><div class="v num">${plainPct(r.max_dd_pct, 2)}</div></div>
      <div class="tile"><div class="l">交易次數・勝率</div><div class="v num">${r.trades} 次・${bad(r.win_rate) ? "—" : r.win_rate.toFixed(0) + "%"}</div></div>
      <div class="tile"><div class="l">平均每筆</div><div class="v num ${toneP(r.avg_trade_pct)}">${pct(r.avg_trade_pct)}</div></div>
      <div class="tile"><div class="l">獲利因子</div><div class="v num">${bad(r.profit_factor) ? "—" : r.profit_factor.toFixed(2)}</div></div>
      <div class="tile"><div class="l">持倉時間占比</div><div class="v num">${plainPct(r.exposure_pct, 0)}</div></div>
      <div class="tile"><div class="l">手續費</div><div class="v num">${money(r.fees)} 元</div></div>
    </div>
    <p class="desc" style="margin-top:10px">幣價同期 ${pct(r.price_change_pct)}。${r.halted_days ? `有 ${r.halted_days} 天碰到單日虧損上限。` : ""}短線交易次數多，手續費影響很大。</p>
    <div class="btns"><button class="btn" data-act="bt-apply">套用這組策略</button></div></section>
    <section class="card"><h2>交易明細<span class="small">最近 30 筆</span></h2>${trades}</section>`;
}
function renderCompare() {
  const c = S.btCompare;
  const rows = c.compare.map(r => r.error ? `<tr><td>${esc(r.strategy_name)}</td><td colspan="4" class="mute">${esc(r.error)}</td></tr>`
    : `<tr data-act="bt-pick" data-key="${r.strategy}"><td>${esc(r.strategy_name)}<br><span class="small mute">${esc(Object.values(r.params).join(" / "))}</span></td>
      <td class="num ${toneP(r.return_pct)}">${pct(r.return_pct)}</td><td class="num">${plainPct(r.max_dd_pct)}</td><td class="num">${r.trades}</td><td class="num">${bad(r.win_rate) ? "—" : r.win_rate.toFixed(0) + "%"}</td></tr>`).join("");
  const bh = c.compare.find(r => !r.error);
  return `<section class="card"><h2>全部策略比較<span class="small">${esc(dateOnly(c.start_ts))}–${esc(dateOnly(c.end_ts))}</span></h2>
    <div style="overflow-x:auto"><table class="tbl"><thead><tr><th>策略</th><th>報酬</th><th>最大回撤</th><th>次數</th><th>勝率</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="desc" style="margin-top:8px">${bh ? `同金額買進持有：${pct(bh.bh_return_pct)}。` : ""}點一列可以看那個策略的詳細回測。</p></section>`;
}

// ── 紀錄 ──
function renderRecords() {
  const segs = [["trades", "成交"], ["ai", "AI 判斷"], ["events", "事件"]].map(([k, v]) => `<button type="button" class="${S.rec === k ? "on" : ""}" data-act="rec-tab" data-key="${k}">${v}</button>`).join("");
  let body = `<div class="empty">載入中…</div>`;
  const d = S.recData;
  if (d && d.kind === S.rec) {
    if (S.rec === "trades") {
      body = d.items.map((t, i) => `<div class="tr ${i ? "" : "first"}"><div class="h"><span><span class="sig ${t.side}">${ACT_LABEL[t.side]}</span><span class="num">${qty(t.qty)}</span> @ <span class="num">${money(t.price)}</span></span><span class="num ${tone(t.pnl)}">${t.pnl == null ? money(t.amount) + " 元" : signed(t.pnl)}</span></div>
        <small>${esc(t.time)}・${esc(t.source)}・${esc(t.reason)}${t.note ? "・" + esc(t.note) : ""}</small></div>`).join("") || `<div class="empty">還沒有成交。</div>`;
    } else if (S.rec === "ai") {
      body = d.items.map((a, i) => `<div class="tr ${i ? "" : "first"}"><div class="h"><span>${a.ok ? `<span class="sig ${a.action}">${ACT_LABEL[a.action]}</span><span class="num small">${Math.round(a.confidence * 100)}%</span>${a.size_pct ? `<span class="small mute"> 額度 ${Math.round(a.size_pct)}%・停損 ${(+a.stop_loss_pct || 0).toFixed(2)}%</span>` : ""}${a.stop_price ? `<span class="small mute"> 停損上移 ${money(a.stop_price)}</span>` : ""}` : `<span class="up">沒有回應</span>`}</span><span class="small mute">${tm(a.ts)}</span></div>
        <small>${esc(a.ok ? a.reason : a.error)}${a.signal ? `｜參考策略：${esc(ACT_LABEL[a.signal.action] || "")}` : ""}・${(a.ms / 1000).toFixed(1)} 秒</small></div>`).join("") || `<div class="empty">還沒有 AI 判斷紀錄。</div>`;
    } else {
      body = d.items.map(e => `<div class="ev ${esc(e.level)}"><i></i><div>${esc(e.text)}<small>${tm(e.ts)}</small></div></div>`).join("") || `<div class="empty">還沒有事件。</div>`;
    }
  }
  return `<section class="card"><div class="seg" role="group" aria-label="紀錄類別">${segs}</div></section><section class="card">${body}</section>`;
}
async function loadRecords() {
  const kind = S.rec;
  try {
    let items;
    if (kind === "trades") items = (await api("/api/trades")).trades;
    else if (kind === "ai") items = (await api("/api/ai_log")).items;
    else items = (await api("/api/events")).items;
    S.recData = {kind, items};
  } catch (e) { S.recData = {kind, items: []}; toast(e.message, true); }
  if (S.tab === "records") render();
}

// ── 設定 ──
const get = (obj, path) => path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);
function setPath(obj, path, val) { const ks = path.split("."); let o = obj; ks.slice(0, -1).forEach(k => { o = o[k]; }); o[ks[ks.length - 1]] = val; }
const ep = p => `envs.paper.${p}`;
function numField(label, path, opt = {}) {
  const v = get(S.draft, path);
  return `<label class="field"><span>${esc(label)}</span><input type="number" inputmode="decimal" step="${opt.step || "any"}" ${opt.min != null ? `min="${opt.min}"` : ""} ${opt.max != null ? `max="${opt.max}"` : ""} value="${esc(v)}" data-path="${path}" data-type="num">${opt.hint ? `<small>${esc(opt.hint)}</small>` : ""}</label>`;
}
function selectField(label, path, options, opt = {}) {
  const v = String(get(S.draft, path));
  return `<label class="field"><span>${esc(label)}</span><select data-path="${path}" data-type="${opt.type || "str"}">${Object.entries(options).map(([k, n]) => `<option value="${esc(k)}" ${String(k) === v ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>${opt.hint ? `<small>${esc(opt.hint)}</small>` : ""}</label>`;
}
function renderConfig() {
  if (!S.cv || !S.draft) return `<div class="skel"></div>`;
  const o = S.cv.options, d = S.draft.envs.paper, st = S.state;
  const out = [];
  const aiModes = Object.entries(o.ai_modes).map(([k, v]) => `<button type="button" class="${d.ai.mode === k ? "on" : ""}" data-act="ai-mode" data-key="${k}">${esc(v)}</button>`).join("");
  const aiDesc = {off: "只用下面選的規則策略，不問 AI。", review: "規則策略喊買進時，先問 AI 同不同意；同意時 AI 也決定下多少和停損停利。", lead: "每根 K 線收盤時由 AI 決定買、賣或不動，還有這筆用多少（最多每筆上限）、停損停利放哪，持倉中可以把停損往上移。8 種規則策略的訊號都會給 AI 參考。"}[d.ai.mode];
  const prov = d.ai.provider;
  const problem = st && st.ai && st.ai.problem;
  const keyField = prov === "server" ? `<p class="desc">用這個網址主人提供的 AI，不用自己申請金鑰。用的人多時可能要排隊或暫時不能用。</p>`
    : `<label class="field"><span>${prov === "gemini" ? "Gemini" : "Claude"} API 金鑰</span><input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(d.ai.key)}" data-path="${ep("ai.key")}" data-type="str" placeholder="貼上金鑰">
      <small>${prov === "gemini" ? `到 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> 免費申請。` : `到 <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Anthropic Console</a> 申請。`}金鑰只存在這支手機，App 直接連 ${prov === "gemini" ? "Google" : "Anthropic"}。</small></label>`;
  out.push(`<section class="card"><h2>AI</h2><div class="form">
    <div class="seg" role="group" aria-label="AI 模式">${aiModes}</div><p class="desc">${esc(aiDesc)}</p>
    ${selectField("AI 來源", ep("ai.provider"), o.ai_providers)}
    ${keyField}
    <label class="field"><span>模型</span><input type="text" value="${esc(d.ai.model)}" placeholder="${esc(o.ai_default_models[prov])}" data-path="${ep("ai.model")}" data-type="str" autocapitalize="off" spellcheck="false"><small>留空就用預設 ${esc(o.ai_default_models[prov])}</small></label>
    ${problem && d.ai.mode !== "off" ? `<div class="banner warn">目前還不能用：${esc(problem)}</div>` : ""}
    <div class="grid2">${numField("信心門檻（0–1）", ep("ai.min_confidence"), {min: 0, max: 1, step: 0.05, hint: "AI 信心低於這個就不動作"})}${numField("等待上限（秒）", ep("ai.timeout"), {min: 10, max: 300, step: 5})}</div>
    <button class="btn quiet" data-act="test-ai">用現在的行情測試 AI</button></div></section>`);
  const sp = o.strategies[d.strategy];
  const params = sp.params.map(p => numField(p.label, ep(`params.${d.strategy}.${p.key}`), {min: p.min, max: p.max, step: p.step || 1})).join("");
  out.push(`<section class="card"><h2>市場與規則策略</h2><div class="form">
    <div class="grid2">${selectField("市場", ep("market"), o.markets)}${selectField("K 線週期", ep("period"), o.periods, {type: "int", hint: "短線建議 15 分"})}</div>
    ${selectField(d.ai.mode === "lead" ? "主要參考策略" : "策略", ep("strategy"), Object.fromEntries(Object.entries(o.strategies).map(([k, v]) => [k, v.name])))}
    <p class="desc">${esc(sp.desc)}</p><div class="grid2">${params}</div></div></section>`);
  out.push(`<section class="card"><h2>風控（AI 也不能超過）</h2><div class="form">
    <div class="grid2">${numField("每筆最多金額", ep("risk.order_twd"), {min: 100, step: 100})}${numField("單日虧損上限", ep("risk.daily_loss_twd"), {min: 100, step: 100, hint: "達到後當天不再開新倉"})}</div>
    <div class="grid2">${numField("最大停損 %", ep("risk.stop_loss_pct"), {min: 0.3, max: 20, step: 0.1, hint: "AI 只能設得更近"})}${numField("停利 %", ep("risk.take_profit_pct"), {min: 0, max: 500, step: 0.5, hint: "0 = 交給 AI 或策略"})}</div></div></section>`);
  out.push(`<section class="card"><h2>虛擬帳戶</h2><div class="form">
    <div class="grid2">${numField("手續費率 %", "fee_rate_pct", {min: 0, max: 1, step: 0.005, hint: "MAX 一般會員吃單 0.15%"})}${numField("更新頻率（秒）", "poll_seconds", {min: 10, max: 120, step: 5, hint: "多久抓一次報價、檢查停損"})}</div>
    ${numField("起始資金", "paper_start_cash", {min: 1000, step: 1000, hint: "重設帳戶時套用"})}
    <button class="btn quiet" data-act="reset-paper">重設虛擬帳戶</button></div></section>`);
  out.push(`<section class="card"><h2>關於</h2>
    <div class="row first"><span>版本</span><span>${esc(APP_VERSION)}<span class="small mute">（${esc(APP_BUILD)}）</span></span></div>
    <div class="row"><span>行情</span><span>MAX 交易所即時報價</span></div>
    <div class="row"><span>資料存放</span><span>只在這支手機</span></div>
    <p class="desc" style="margin-top:8px">試用版只有虛擬環境，不會連你的 MAX 帳戶、不會動到真的錢。App 開著時才會即時盯盤，關掉再打開會補算停損停利與掛單。這不是投資建議。<a href="${esc(PRIVACY_URL)}" target="_blank" rel="noopener">隱私權政策</a></p>
    <div class="btns two"><button class="btn quiet" data-act="choose-env">回到選環境</button><button class="btn quiet" data-act="wipe">清除這支手機的資料</button></div></section>`);
  if (S.dirty) out.push(savebarHtml());
  return out.join("");
}
const savebarHtml = () => `<div class="savebar"><div class="savebar-inner"><span>有未儲存的變更</span><button class="btn" data-act="discard">放棄</button><button class="btn primary" data-act="save">儲存</button></div></div>`;

// ── 畫面切換 ──
function render() {
  if (!S.env) return;
  renderTop();
  const t = S.tab;
  $("#view").innerHTML = t === "trade" ? renderTrade() : t === "backtest" ? renderBacktest() : t === "records" ? renderRecords() : t === "config" ? renderConfig() : renderOverview();
  document.querySelectorAll(".tabs a").forEach(a => a.classList.toggle("on", a.dataset.tab === t));
}
function route() {
  if (!S.env) return;
  const t = (location.hash || "").slice(1);
  S.tab = ["overview", "trade", "backtest", "records", "config"].includes(t) ? t : "overview";
  if (S.tab === "records") { S.recData = null; loadRecords(); }
  if (S.tab === "config" && S.cv && !S.dirty) S.draft = JSON.parse(JSON.stringify(S.cv.config));
  render(); window.scrollTo(0, 0); schedule();
}
window.addEventListener("hashchange", route);

// ── 資料更新 ──
async function refreshState() {
  if (!S.env) return;
  try {
    S.state = await api("/api/state");
    if (S.tab === "overview" || (S.tab === "trade" && !isEditing())) render(); else renderTop();
  } catch (e) { toast(e.message, true); }
}
const isEditing = () => document.activeElement && document.activeElement.matches && document.activeElement.matches("input,select");
async function loadConfig() {
  S.cv = await api("/api/config");
  if (!S.dirty) S.draft = JSON.parse(JSON.stringify(S.cv.config));
}
function stopPolling() { clearTimeout(S.timer); S.timer = null; }
function schedule() {
  stopPolling();
  if (!S.env) return;
  S.timer = setTimeout(async () => { if (!document.hidden) await refreshState(); schedule(); }, ["overview", "trade"].includes(S.tab) ? 3000 : 15000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.env) { refreshState(); schedule(); } syncWake(); });

// ── 螢幕保持亮著（自動交易開著、使用者打開這個選項時）──
let wakeLock = null;
async function syncWake() {
  const want = store.get("maxt_wake") === "1" && APP.botOn() && !document.hidden;
  try {
    if (want && !wakeLock && "wakeLock" in navigator) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; }); }
    else if (!want && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
  } catch (e) { wakeLock = null; }
}

// ── 操作 ──
async function act(name, el) {
  if (S.busy) return;
  const run = async (fn, okMsg) => {
    S.busy = true;
    try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
    catch (e) { toast(e.message, true); return undefined; }
    finally { S.busy = false; }
  };
  const st = S.state;
  switch (name) {
    case "choose-env": if (S.dirty && !(await dialog({title: "放棄未儲存的設定？", body: "回到選環境會放棄設定頁還沒儲存的變更。", ok: "放棄"}))) break; S.dirty = false; showChooser(); break;
    case "enter-env": enterEnv(); break;
    case "live-info": await info("實體環境要用桌電版", "試用版只開放虛擬環境。\n\n要用真的錢交易，需要在自己的電腦上執行桌電版，連自己的 MAX 帳戶（API 金鑰只放在自己的電腦，只開查詢與交易、不開提領），手機再當遙控器。"); break;
    case "goto": location.hash = "#" + el.dataset.tab; break;
    case "install": {
      if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch (e) {} installEvt = null; render(); break; }
      const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/i.test(ua), inApp = /Line\/|FBAN|FBAV|Instagram/i.test(ua);
      await info("加到主畫面", (inApp ? "你現在是在 LINE 或臉書裡打開的，先點右上角選「用預設瀏覽器開啟」（iPhone 選 Safari）。\n\n" : "") +
        (ios ? "iPhone：用 Safari 打開這個網址 → 點下方的「分享」按鈕 → 往下找「加入主畫面」→ 新增。"
          : "Android：用 Chrome 打開這個網址 → 點右上角「⋮」→「加到主畫面」或「安裝應用程式」。") +
        "\n\n加好之後，從主畫面的「MAX 試用」圖示打開，就會是全螢幕的 App。");
      break;
    }
    case "install-hide": store.set("maxt_install_hide", "1"); render(); break;
    case "wake": {
      const on = store.get("maxt_wake") !== "1";
      store.set("maxt_wake", on ? "1" : "0"); render();
      if (on) toast("自動交易開著時，螢幕會保持亮著（會比較耗電）");
      syncWake();
      break;
    }
    case "bot": {
      const on = !st.bot_on;
      if (on && st.ai.mode !== "off" && st.ai.problem) toast("提醒：AI 還沒設定好，設定好之前不會進場", true);
      const r = await run(() => api("/api/bot", {on}), on ? "已開啟自動交易，從下一根 K 線收盤開始判斷" : "已關閉自動交易");
      if (r) { S.state = r; render(); syncWake(); }
      break;
    }
    case "sell-all": {
      const b = st.book;
      if (!(await dialog({title: "全部賣出？", body: `賣出 ${qty(b.available_qty)} ${st.base}，以目前的買一價成交（虛擬）。`, ok: "賣出", danger: true}))) break;
      const r = await run(() => api("/api/order", {side: "sell", type: "market"}));
      if (r) { toast(`已賣出，這筆損益 ${signed(r.fill.pnl)} 元`); S.state = r.state; render(); }
      break;
    }
    case "ord-side": S.ord.side = el.dataset.v; S.ord.price = ""; render(); break;
    case "ord-type": S.ord.type = el.dataset.v; S.ord.price = ""; render(); break;
    case "ord-amt": S.ord.amount = el.dataset.v === "all" ? String(Math.floor(st.book.available_cash)) : el.dataset.v; render(); break;
    case "ord-qty": { const v = st.book.available_qty * (+el.dataset.v) / 100; S.ord.qty = el.dataset.v === "100" ? String(st.book.available_qty) : (Math.floor(v * 1e8) / 1e8).toString(); render(); break; }
    case "ord-cancel": {
      const r = await run(() => api("/api/order/cancel", {id: +el.dataset.id}), "已取消掛單");
      if (r) { S.state = r.state; render(); }
      break;
    }
    case "ord-submit": {
      const o = S.ord, body = {side: o.side, type: o.type};
      let desc;
      const px = o.type === "limit" ? +o.price : null;
      if (o.type === "limit" && !(px > 0)) { toast("請輸入限價", true); break; }
      if (o.side === "buy") {
        if (!(+o.amount > 0)) { toast("請輸入買進金額", true); break; }
        body.amount = +o.amount;
        desc = `${o.type === "limit" ? `限價 ${money(px)} ` : "市價"}買進 ${money(body.amount)} 元的 ${st.base}`;
      } else {
        if (!(+o.qty > 0)) { toast("請輸入賣出數量", true); break; }
        body.qty = +o.qty >= st.book.available_qty - 1e-12 ? "all" : +o.qty;
        desc = `${o.type === "limit" ? `限價 ${money(px)} ` : "市價"}賣出 ${qty(+o.qty)} ${st.base}`;
      }
      if (px) body.price = px;
      if (!(await dialog({title: "確認虛擬下單", body: desc, ok: "送出"}))) break;
      const r = await run(() => api("/api/order", body));
      if (r) {
        if (r.fill) toast(`已成交：${ACT_LABEL[r.fill.side]} ${qty(r.fill.qty)} @ ${money(r.fill.price)}`);
        else toast(`已掛單 #${r.order.id}`);
        S.ord.amount = ""; S.ord.qty = ""; S.state = r.state; render();
      }
      break;
    }
    case "bt-strategy": S.bt.strategy = el.dataset.key; render(); break;
    case "bt-days": S.bt.days = +el.dataset.days; render(); break;
    case "bt-pick": S.bt.strategy = el.dataset.key; await act("bt-run"); break;
    case "bt-run":
    case "bt-compare": {
      const compare = name === "bt-compare";
      S.btBusy = true; render();
      const req = {strategy: S.bt.strategy, params: S.bt.params[S.bt.strategy], period: S.bt.period, days: S.bt.days, compare};
      const r = await run(() => api("/api/backtest", req));
      S.btBusy = false;
      if (r) { if (compare) S.btCompare = r; else S.btResult = r; }
      render();
      if (r && !compare) setTimeout(() => { const cards = document.querySelectorAll("#view .card"); const target = cards[S.btCompare ? 2 : 1]; if (target) target.scrollIntoView({behavior: "smooth", block: "start"}); }, 30);
      break;
    }
    case "bt-apply": {
      const r = S.btResult;
      if (!(await dialog({title: "套用這組策略？", body: `規則策略改成「${r.strategy_name}」${Object.values(r.params).join(" / ")}，K 線週期 ${S.cv.options.periods[r.period]}。${cfgOf(S.cv).ai.mode === "lead" ? "\nAI 主導時，這是給 AI 的主要參考策略。" : ""}`, ok: "套用"}))) break;
      const cv = await run(() => api("/api/config", {settings: {strategy: r.strategy, period: r.period, params: {[r.strategy]: r.params}}}), "已套用，下一根 K 線收盤開始生效");
      if (cv) { S.cv = cv; S.draft = JSON.parse(JSON.stringify(cv.config)); S.dirty = false; refreshState(); }
      break;
    }
    case "rec-tab": S.rec = el.dataset.key; S.recData = null; render(); loadRecords(); break;
    case "ai-mode": setPath(S.draft, ep("ai.mode"), el.dataset.key); S.dirty = true; render(); break;
    case "save": {
      const settings = JSON.parse(JSON.stringify(S.draft.envs.paper)); delete settings.bot_on;
      const glob = {fee_rate_pct: S.draft.fee_rate_pct, poll_seconds: S.draft.poll_seconds, paper_start_cash: S.draft.paper_start_cash};
      const cv = await run(() => api("/api/config", {settings, global: glob}), "設定已儲存");
      if (cv) { S.cv = cv; S.draft = JSON.parse(JSON.stringify(cv.config)); S.dirty = false; S.bt = null; render(); refreshState(); }
      break;
    }
    case "discard": S.draft = JSON.parse(JSON.stringify(S.cv.config)); S.dirty = false; render(); break;
    case "test-ai": {
      if (S.dirty) { toast("請先儲存設定，再測試 AI", true); break; }
      toast("AI 判斷中，可能要等一下…");
      const r = await run(() => api("/api/test/ai", {}));
      if (r) await info(r.ok ? "AI 有回應" : "AI 沒有回應", r.ok ? `判斷：${ACT_LABEL[r.action]}（信心 ${Math.round(r.confidence * 100)}%）${r.size_pct ? `\n額度 ${Math.round(r.size_pct)}%，停損 ${(+r.stop_loss_pct || 0).toFixed(2)}%，停利 ${r.take_profit_pct ? (+r.take_profit_pct).toFixed(2) + "%" : "不設"}` : ""}\n理由：${r.reason}\n花了 ${(r.ms / 1000).toFixed(1)} 秒。這是測試，不會下單。` : r.error);
      break;
    }
    case "reset-paper": {
      if (S.dirty) { toast("請先儲存或放棄設定的變更", true); break; }
      if (!(await dialog({title: "重設虛擬帳戶？", body: `清空虛擬的持倉、掛單、損益和成交紀錄，起始資金 ${money(S.cv.config.paper_start_cash)}。設定會保留。`, ok: "重設", danger: true}))) break;
      const r = await run(() => api("/api/paper/reset", {start_cash: S.cv.config.paper_start_cash}), "虛擬帳戶已重設");
      if (r) { S.state = r; await loadConfig(); render(); }
      break;
    }
    case "wipe": {
      if (!(await dialog({title: "清除這支手機的資料？", body: "虛擬帳戶、紀錄、設定和 AI 金鑰都會刪掉，回到第一次打開的樣子。", ok: "全部清除", danger: true}))) break;
      APP.wipe(); location.hash = ""; location.reload();
      break;
    }
    // 第一次使用
    case "ob-brain": S.ob.brain = el.dataset.key; renderOnboard(); break;
    case "ob-prov": S.ob.provider = el.dataset.key; renderOnboard(); break;
    case "ob-strat": S.ob.strategy = el.dataset.key; renderOnboard(); break;
    case "ob-go": {
      const ob = S.ob;
      if (ob.brain === "ai" && ob.provider !== "server" && !ob.key.trim()) { toast("請貼上 AI 金鑰，或改用規則策略", true); break; }
      const r = await run(() => api("/api/onboard", {brain: ob.brain, provider: ob.provider, key: ob.key, strategy: ob.strategy, bot_on: ob.bot}));
      if (r) { await startMain(); if (ob.bot) toast("自動交易開著，下一根 K 線收盤時開始判斷"); }
      break;
    }
  }
}
document.addEventListener("click", e => {
  const el = e.target.closest("[data-act]");
  if (!el || el.disabled) return;
  e.preventDefault();
  act(el.dataset.act, el);
});
document.addEventListener("change", e => {
  const el = e.target;
  if (el.dataset.path) {
    let v = el.value;
    if (el.dataset.type === "num") v = v === "" ? "" : Number(v);
    if (el.dataset.type === "int") v = parseInt(v, 10);
    setPath(S.draft, el.dataset.path, v); S.dirty = true;
    if (/(\.strategy|\.ai\.provider|\.market|\.period)$/.test(el.dataset.path)) render(); else ensureSavebar();
  } else if (el.dataset.bt) {
    if (el.dataset.bt === "period") { S.bt.period = +el.value; S.bt.days = Math.min(S.bt.days, maxDays(S.bt.period)); render(); }
    else S.bt.params[S.bt.strategy][el.dataset.bt] = Number(el.value);
  } else if (el.dataset.ob === "bot") S.ob.bot = el.checked;
});
document.addEventListener("input", e => {
  const el = e.target;
  if (el.dataset.path) {
    if (el.dataset.type === "str") setPath(S.draft, el.dataset.path, el.value);
    if (!S.dirty) { S.dirty = true; ensureSavebar(); }
  }
  if (el.dataset.ob === "key") S.ob.key = el.value;
  if (el.dataset.ord) {
    // 只更新預估區塊，不重畫整頁（不然手機鍵盤會收起來）
    S.ord[el.dataset.ord] = el.value;
    const pv = $(".preview"), tmp = document.createElement("div");
    tmp.innerHTML = renderTrade();
    const np = tmp.querySelector(".preview");
    if (pv && np) { pv.innerHTML = np.innerHTML; pv.hidden = np.hidden; }
  }
});
function ensureSavebar() {
  if (S.tab !== "config" || $(".savebar")) return;
  const div = document.createElement("div");
  div.innerHTML = savebarHtml();
  $("#view").appendChild(div.firstChild);
}

// ── 啟動：引擎先跑，畫面每次打開都先選環境 ──
function boot() {
  if (!APP || !window.MAXT_CORE) { document.body.innerHTML = "<p style='padding:24px'>App 載入失敗，請重新整理。</p>"; return; }
  if (APP_TITLE !== "MAX 自動交易") { document.title = APP_TITLE; const h = $("#top h1"); if (h && h.firstChild) h.firstChild.nodeValue = APP_TITLE; }
  APP.start();
  if (!NATIVE && "serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
  if (window.MAXT_SMOKE && !APP.onboarded()) {
    // 只在雲端自動測試的版本：自動用規則策略開始，方便截圖檢查
    api("/api/onboard", {brain: "rules", strategy: "ema_cross", bot_on: true}).then(startMain).catch(e => toast(e.message, true));
    return;
  }
  showChooser();
}
boot();
