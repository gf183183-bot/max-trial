/* MAX 自動交易・試用版：手機上的虛擬交易執行環境。
 * - 行情：MAX 公開 API（真實價格）。部署在 Cloudflare 時經由同網域的 /max 轉接，避開瀏覽器跨網域限制。
 * - 帳戶、設定、紀錄：存在這支手機（localStorage）。
 * - App 打開時每 15 秒更新報價、檢查停損停利與掛單；K 線收盤時由策略或 AI 判斷。
 * - App 關著的期間，下次打開會用歷史 K 線補算（規則策略會完整補跑；AI 模式只補停損停利與掛單）。
 * 對外提供 api(path, body)，回傳格式和桌電版伺服器一樣，畫面程式不用改。
 */
(function (root) {
  "use strict";
  const C = root.MAXT_CORE;
  const KEY = "maxt_trial_v1";
  const PROXY = root.MAXT_PROXY || "";        // 例如 "/max"（Cloudflare 主機轉接）
  const AI_SERVER = root.MAXT_AI || "";       // 例如 "/ai"（主機上有放 Gemini 金鑰時）
  const TRADE_MAX = 300, AI_MAX = 150, EV_MAX = 200;
  const RANGES = {
    "ai.min_confidence": [0, 1], "ai.timeout": [10, 300], "risk.order_twd": [100, 10000000], "risk.daily_loss_twd": [100, 10000000],
    "risk.stop_loss_pct": [0.3, 20], "risk.take_profit_pct": [0, 500], fee_rate_pct: [0, 1], paper_start_cash: [1000, 100000000], poll_seconds: [10, 120],
  };
  const CFG_NAMES = {market: "市場", period: "K 線週期", strategy: "策略", params: "策略參數", ai: "AI", risk: "風控", fee_rate_pct: "手續費率", paper_start_cash: "起始資金", poll_seconds: "更新頻率"};
  const LABELS = {"ai.min_confidence": "AI 信心門檻", "ai.timeout": "AI 等待上限", "risk.order_twd": "每筆買進金額", "risk.daily_loss_twd": "單日虧損上限",
    "risk.stop_loss_pct": "最大停損 %", "risk.take_profit_pct": "停利 %", fee_rate_pct: "手續費率", paper_start_cash: "虛擬起始資金", poll_seconds: "更新頻率"};

  // ── 儲存 ──
  function defaults() {
    return {
      cfg: {
        market: "btctwd", period: 15, strategy: "ema_cross",
        params: Object.fromEntries(Object.entries(C.STRATEGIES).map(([k, v]) => [k, Object.fromEntries(v.params.map(p => [p.key, p.default]))])),
        ai: {mode: "lead", provider: AI_SERVER ? "server" : "gemini", key: "", model: "", min_confidence: 0.6, timeout: 60},
        risk: {order_twd: 20000, daily_loss_twd: 3000, stop_loss_pct: 2, take_profit_pct: 0, max_slippage_pct: 0.3},
        bot_on: false,
      },
      glob: {fee_rate_pct: 0.15, paper_start_cash: 100000, poll_seconds: 15},
      book: C.newBook(100000, "btctwd"), trades: [], ai_log: [], events: [], onboarded: false, v: 1,
    };
  }
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) { const d = JSON.parse(raw), base = defaults(); return {...base, ...d, cfg: deepMerge(base.cfg, d.cfg || {}), glob: {...base.glob, ...(d.glob || {})}}; }
    } catch (e) {}
    return defaults();
  }
  let S = load();
  if (S.cfg.ai.provider === "server" && !AI_SERVER) S.cfg.ai.provider = "gemini";   // 換到沒有主機 AI 的網址時
  let saveWarned = false;
  function save() {
    S.trades = S.trades.slice(0, TRADE_MAX); S.ai_log = S.ai_log.slice(0, AI_MAX); S.events = S.events.slice(0, EV_MAX);
    try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { if (!saveWarned) { saveWarned = true; event("warn", "這個瀏覽器不能儲存資料（可能是無痕模式），關掉 App 後帳戶會重來"); } }
  }
  function deepMerge(a, b) {
    const out = JSON.parse(JSON.stringify(a));
    for (const k of Object.keys(b || {})) {
      if (b[k] && typeof b[k] === "object" && !Array.isArray(b[k]) && out[k] && typeof out[k] === "object") out[k] = deepMerge(out[k], b[k]);
      else out[k] = b[k];
    }
    return out;
  }

  // ── 狀態 ──
  const st = {price: null, bid: null, ask: null, updated: null, closes: [], candle_ts: [], next_close_ts: null, last_closed_ts: null, spec: null,
    signal: null, decision: null, ai_last: null, ai_busy: false, ai_problem: null, msg: "啟動中", error: "", err_count: 0, live_check: null};
  let candles = [], lastKline = 0, deciding = null, timer = null, htf = {ts: 0, ind: null};
  const fee = () => S.glob.fee_rate_pct / 100;
  const now = () => C.nowTs();

  function event(level, text) {
    S.events.unshift({ts: now(), level, text, env: "paper"});
    st.msg = level === "trade" || level === "warn" || level === "error" ? text : st.msg;
  }

  // ── MAX 行情 ──
  // 先走主機轉接（/max）；主機轉接失敗時改試直連 MAX，記住哪一條通。
  const DIRECT = "https://max-api.maicoin.com";
  let route = PROXY ? [PROXY, DIRECT] : [DIRECT];
  async function maxGet(path, params) {
    const qs = params ? "?" + new URLSearchParams(params) : "";
    let lastErr = null;
    for (const base of route) {
      let r;
      try { r = await fetch(base + path + qs, {cache: "no-store"}); }
      catch (e) { lastErr = new Error(base === DIRECT ? "連不上 MAX 行情（瀏覽器可能擋住直連，要透過主機轉接）" : "連不上行情主機，請檢查網路"); continue; }
      if (r.ok) {
        if (route[0] !== base) route = [base, ...route.filter(x => x !== base)];
        return r.json();
      }
      lastErr = new Error(r.status === 429 ? "行情查詢太頻繁，稍後會自動重試" : `MAX 回應錯誤 HTTP ${r.status}`);
      if (r.status < 500 && r.status !== 403) break;
    }
    throw lastErr;
  }
  async function getTicker(m) {
    const t0 = await maxGet("/api/v3/ticker", {market: m}), t = t0.ticker || t0, last = +t.last;
    const f = k => (+t[k] > 0 ? +t[k] : last);
    return {bid: f("buy"), ask: f("sell"), last, at: +t.at || now()};
  }
  async function getKlines(m, period, limit) {
    const rows = await maxGet("/api/v3/k", {market: m, period, limit: Math.min(limit, 10000)});
    return (rows || []).map(r => ({ts: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], vol: +r[5]})).filter(k => isFinite(k.close)).sort((a, b) => a.ts - b.ts);
  }
  const specCache = {};
  async function getSpec(m) {
    const hit = specCache[m];
    if (hit && now() - hit.fetched < 3600) return hit;
    const rows = await maxGet("/api/v3/markets");
    const x = (rows || []).find(r => r.id === m);
    if (!x) throw new Error(`MAX 沒有 ${m} 這個市場`);
    return (specCache[m] = {market: m, status: x.status || "active", base: x.base_unit || m.slice(0, -3), quote: x.quote_unit || "twd",
      base_prec: +x.base_unit_precision || 8, quote_prec: +x.quote_unit_precision || 1, min_base: +x.min_base_amount || 0, min_quote: +x.min_quote_amount || 0, fetched: now()});
  }
  function needBars(cfg) { return Math.max(Math.max(...Object.keys(C.STRATEGIES).map(s => C.warmup(s, cfg.params[s]))) + 5, 100); }

  // ── 成交後 ──
  function afterFill(fill, source, reason, spec, ts) {
    const b = S.book;
    if (fill.side === "sell" && !C.Book.holding(b, spec.min_base)) C.Book.closeRound(b);
    const t = ts || now();
    S.trades.unshift({time: C.fmtTime(t), ts: t, mode: "paper", market: S.cfg.market, side: fill.side, price: fill.price, qty: fill.qty,
      amount: fill.amount, fee: fill.fee, pnl: fill.pnl, source, reason, order_id: "", note: fill.note});
    const text = `${fill.side === "buy" ? "買進" : "賣出"} ${Number(fill.qty.toPrecision(6))} ${spec.base.toUpperCase()} @ ${Math.round(fill.price).toLocaleString("en-US")}（${source}）` +
      (fill.pnl === null || fill.pnl === undefined ? "" : `，這筆損益 ${fill.pnl >= 0 ? "+" : ""}${Math.round(fill.pnl).toLocaleString("en-US")} 元`);
    S.events.unshift({ts: t, level: "trade", text, env: "paper"});
    st.msg = text;
  }

  // ── 下單（自動交易與手動共用）──
  function execute(side, reason, source, spec, quote, opt = {}) {
    const cfg = S.cfg, b = S.book, f = fee();
    const fail = msg => { st.msg = msg; if (opt.manual) throw new C.TradeError(msg); event("warn", msg); return null; };
    if (!C.Book.holding(b, spec.min_base) && !b.orders.length) b.market = cfg.market;
    if (b.market !== cfg.market) return fail(`帳戶持有的是 ${b.market}，和設定的市場不同，請先處理持倉`);
    let amount = opt.amount;
    if (side === "buy" && !opt.manual) {
      const [ok, why, amt] = C.checkEntry(cfg, b, quote, spec, C.twDay(opt.ts || now()), f);
      if (!ok) return fail(`不進場：${why}`);
      amount = amt;
      if (opt.plan && opt.plan.size_pct) { amount = amount * opt.plan.size_pct / 100; if (amount < Math.max(spec.min_quote, 1)) return fail(`不進場：AI 決定的金額 ${Math.round(amount)} 元低於 MAX 最小下單金額`); }
    }
    if (side === "sell") {
      if (!C.Book.holding(b, spec.min_base)) return fail("目前沒有可以賣的持倉");
      if (!opt.manual && b.orders.some(o => o.side === "sell")) { b.orders = b.orders.filter(o => o.side !== "sell"); event("info", "自動交易要賣出，先取消手動的賣出掛單"); }
    }
    let fill;
    try {
      fill = side === "buy" ? C.Paper.buy(b, amount, quote, spec, f, opt.ts || now()) : C.Paper.sell(b, quote, spec, f, opt.qty === undefined ? null : opt.qty);
    } catch (e) { save(); return fail(`${side === "buy" ? "買進" : "賣出"}沒有成交：${e.message}`); }
    if (side === "buy" && !opt.manual) {
      const plan = opt.plan || {}, avg = C.Book.avg(b);
      const sl = plan.sl_pct || cfg.risk.stop_loss_pct, tp = opt.plan ? plan.tp_pct : cfg.risk.take_profit_pct;
      b.stop_price = avg * (1 - sl / 100); b.tp_price = tp ? avg * (1 + tp / 100) : null;
    }
    afterFill(fill, source, reason, spec, opt.ts);
    save();
    return fill;
  }

  // ── AI ──
  function aiReady(ai) {
    if (ai.provider === "server") return AI_SERVER ? [true, ""] : [false, "這個網址沒有提供主機 AI，請改用自己的 Gemini 或 Claude 金鑰"];
    if (!(ai.key || "").trim()) return [false, `還沒填 ${ai.provider === "claude" ? "Claude" : "Gemini"} 金鑰（設定 → AI）`];
    return [true, ""];
  }
  async function postJSON(url, body, headers, timeoutSec) {
    // 逾時用計時器判斷，不只靠 AbortController（原生 App 的網路層不一定支援中止）
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let t;
    const timeout = new Promise((_, rej) => { t = setTimeout(() => { if (ctl) ctl.abort(); rej(new Error(`超過 ${timeoutSec} 秒沒有回應`)); }, timeoutSec * 1000); });
    const run = (async () => {
      const r = await fetch(url, {method: "POST", headers: {"content-type": "application/json", ...headers}, body: JSON.stringify(body), ...(ctl ? {signal: ctl.signal} : {})});
      let data = {}; try { data = await r.json(); } catch (e) {}
      if (!r.ok) { const err = data.error; throw new Error(`HTTP ${r.status}：${(err && (err.message || err)) || "AI 服務錯誤"}`); }
      return data;
    })();
    try { return await Promise.race([run, timeout]); }
    catch (e) {
      if (e.name === "AbortError") throw new Error(`超過 ${timeoutSec} 秒沒有回應`);
      if (e instanceof TypeError) throw new Error("連不上 AI 服務");
      throw e;
    } finally { clearTimeout(t); run.catch(() => {}); }
  }
  async function callAI(ai, prompt) {
    const model = ai.model || C.AI_DEFAULT_MODELS[ai.provider];
    if (ai.provider === "server") return (await postJSON(AI_SERVER + "/gemini", {system: C.SYSTEM, prompt, model}, {}, ai.timeout)).text || "";
    if (ai.provider === "gemini") {
      const d = await postJSON(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {systemInstruction: {parts: [{text: C.SYSTEM}]}, contents: [{role: "user", parts: [{text: prompt}]}],
          generationConfig: {maxOutputTokens: 8192, responseMimeType: "application/json"}}, {"x-goog-api-key": ai.key.trim()}, ai.timeout);   // 新版 Flash 不吃 temperature
      return ((((d.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || "").join("");
    }
    const d = await postJSON("https://api.anthropic.com/v1/messages", {model, max_tokens: 500, system: C.SYSTEM, messages: [{role: "user", content: prompt}]},
      {"Authorization": `Bearer ${ai.key.trim()}`, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true"}, ai.timeout);
    return (d.content || []).filter(b => b.type === "text").map(b => b.text).join("");
  }
  async function aiDecide(cfg, ctx, mode) {
    const t0 = Date.now(), out = {ok: false, provider: cfg.ai.provider, model: cfg.ai.model || C.AI_DEFAULT_MODELS[cfg.ai.provider], mode, ts: now(), holding: ctx.position.holding};
    try { Object.assign(out, C.parseDecision(await callAI(cfg.ai, C.buildPrompt(ctx, mode))), {ok: true}); }
    catch (e) { out.error = String(e.message || e).slice(0, 200); }
    out.ms = Date.now() - t0;
    return out;
  }
  async function getHtf(m) {
    if (now() - htf.ts < 300 && htf.m === m) return htf.ind;
    try { const k = (await getKlines(m, 60, 120)).filter(c => c.ts + 3600 <= now()); htf = {ts: now(), m, ind: k.length > 30 ? C.indicators(k) : null}; }
    catch (e) { htf = {ts: now(), m, ind: null}; }
    return htf.ind;
  }

  async function decideAndAct(closed, quote, spec, lastTs) {
    const cfg = JSON.parse(JSON.stringify(S.cfg)), b = S.book, f = fee();
    const p = cfg.params[cfg.strategy];
    let [action, reason] = C.latest(cfg.strategy, closed, p);
    const holding = C.Book.holding(b, spec.min_base);
    if (action === "buy" && holding) { action = "hold"; reason += "（已持倉，不加碼）"; }
    else if (action === "sell" && !holding) { action = "hold"; reason += "（目前沒有持倉）"; }
    const signal = {action, reason, ts: lastTs, strategy: cfg.strategy};
    st.signal = signal;
    let decision = {action, reason, by: "策略"};
    const mode = cfg.ai.mode, th = cfg.ai.min_confidence;
    if (mode !== "off" && !(mode === "review" && action !== "buy")) {
      const [ok, why] = aiReady(cfg.ai);
      if (!ok) {
        if (st.ai_problem !== why) event("warn", `AI 還不能用，自動交易先不進場：${why}`);
        st.ai_problem = why;
        decision = {action: "hold", reason: `AI 尚未設定（${why}），先不進場；停損仍然有效`, by: "AI"};
      } else {
        st.ai_problem = null;
        const recent = S.trades.slice(0, 5).map(t => ({time: t.time, side: t.side, price: Math.round(t.price), pnl: t.pnl === null ? null : Math.round(t.pnl), source: t.source}));
        const ctx = C.buildContext(cfg, closed, quote, b, spec, f, signal, {hints: C.hints(closed, cfg.params), htf: await getHtf(cfg.market), recent, stops: C.positionStops(cfg, b)});
        st.ai_busy = true;
        const res = await aiDecide(cfg, ctx, mode);
        st.ai_busy = false;
        st.ai_last = res;
        S.ai_log.unshift({...res, env: "paper", market: cfg.market, price: quote.last, signal});
        const conf = `${Math.round(res.confidence * 100)}%`;
        if (!res.ok) { event("warn", `AI 沒有回應，這次不動作：${res.error}`); decision = {action: "hold", reason: `AI 無法判斷，這次不動作（${res.error}）`, by: "AI"}; }
        else if (!C.Book.holding(b, spec.min_base)) {
          if (res.action === "buy" && res.confidence >= th) {
            const plan = C.planFromAi(cfg, res);
            decision = {action: "buy", reason: `${mode === "review" ? signal.reason + "；AI 同意" : "AI 判斷買進"}（${conf}）：${res.reason}｜用 ${plan.size_pct.toFixed(0)}% 額度，停損 ${plan.sl_pct.toFixed(2)}%` + (plan.tp_pct ? `、停利 ${plan.tp_pct.toFixed(2)}%` : ""), by: mode === "review" ? "策略＋AI" : "AI", plan};
          } else decision = {action: "hold", reason: mode === "review" ? `AI 不同意買進（${conf}）：${res.reason}` : `AI 建議先不買（${conf}）：${res.reason}`, by: mode === "review" ? "AI 否決" : "AI"};
        } else if (res.action === "sell" && res.confidence >= th) decision = {action: "sell", reason: `AI 判斷賣出（${conf}）：${res.reason}`, by: "AI"};
        else decision = {action: "hold", reason: `AI 判斷續抱（${conf}）：${res.reason}`, by: "AI", adjust: {stop_price: res.stop_price > 0 ? res.stop_price : null, take_profit_price: res.take_profit_price}};
      }
    }
    decision.ts = lastTs;
    st.decision = decision;
    if (!S.cfg.bot_on) { st.msg = "判斷期間自動交易被關掉了，這次不動作"; save(); return; }
    if (S.cfg.market !== cfg.market) { st.msg = "判斷期間市場被換掉了，這次不動作"; save(); return; }
    if (decision.action === "buy" || decision.action === "sell") {
      let q = quote; try { q = await getTicker(cfg.market); } catch (e) {}
      execute(decision.action, decision.reason, decision.by, spec, q, {plan: decision.plan});
    } else {
      if (decision.adjust && C.Book.holding(b, spec.min_base)) applyAdjust(decision.adjust, spec);
      st.msg = decision.reason;
    }
    save();
  }
  function applyAdjust(adj, spec) {
    const b = S.book, bid = st.bid || 0, [sl, tp] = C.positionStops(S.cfg, b), notes = [];
    if (adj.stop_price && sl && sl < adj.stop_price && adj.stop_price < bid * 0.999) { b.stop_price = adj.stop_price; notes.push(`停損從 ${Math.round(sl).toLocaleString("en-US")} 上移到 ${Math.round(adj.stop_price).toLocaleString("en-US")}`); }
    const ntp = adj.take_profit_price;
    if (ntp !== null && ntp !== undefined) {
      if (ntp === 0 && b.tp_price) { b.tp_price = null; notes.push("取消停利價"); }
      else if (ntp > bid * 1.001 && (!tp || Math.abs(ntp - tp) / tp > 0.0005)) { b.tp_price = ntp; notes.push(`停利價改為 ${Math.round(ntp).toLocaleString("en-US")}`); }
    }
    if (notes.length) event("info", "AI " + notes.join("，"));
  }

  // ── 每次更新 ──
  async function tick() {
    const cfg = S.cfg, b = S.book, P = cfg.period * 60, f = fee();
    const spec = await getSpec(cfg.market);
    const quote = await getTicker(cfg.market);
    const t = now();
    if (!candles.length || candles.market !== cfg.market || candles.period !== cfg.period || t - lastKline > 60 || (st.next_close_ts && t >= st.next_close_ts)) {
      candles = await getKlines(cfg.market, cfg.period, needBars(cfg) + 2); candles.market = cfg.market; candles.period = cfg.period; lastKline = t;
    }
    const closed = candles.filter(c => c.ts + P <= t), last = candles[candles.length - 1];
    const forming = last && last.ts + P > t ? last : null;
    C.Book.rollDay(b, C.twDay(t), quote.bid, f);
    if (!C.Book.holding(b, spec.min_base) && !b.orders.length) b.market = cfg.market;
    Object.assign(st, {price: quote.last, bid: quote.bid, ask: quote.ask, updated: t, spec, closes: candles.slice(-80).map(c => c.close), candle_ts: candles.slice(-80).map(c => c.ts),
      last_closed_ts: closed.length ? closed[closed.length - 1].ts : null, next_close_ts: forming ? forming.ts + P : (closed.length ? closed[closed.length - 1].ts + 2 * P : null), error: "", err_count: 0});
    if (b.orders.length) for (const [o, fill] of C.Paper.match(b, quote, candles.filter(c => c.ts <= t), spec, f, t)) afterFill(fill, "手動限價", `限價單 #${o.id} 到價成交`, spec);
    if (!cfg.bot_on) { st.msg = "自動交易關閉中，可以手動下單"; save(); return; }
    if (C.Book.holding(b, spec.min_base)) {
      const [sl, tp] = C.positionStops(cfg, b), avg = C.Book.avg(b), bid = quote.bid;
      const pc = `（成本 ${Math.round(avg).toLocaleString("en-US")}，${((bid / avg - 1) * 100).toFixed(2)}%）`;
      if (sl && bid <= sl) { execute("sell", `目前可賣價 ${Math.round(bid).toLocaleString("en-US")} 跌到停損價 ${Math.round(sl).toLocaleString("en-US")}${pc}`, "停損", spec, quote); return; }
      if (tp && bid >= tp) { execute("sell", `目前可賣價 ${Math.round(bid).toLocaleString("en-US")} 漲到停利價 ${Math.round(tp).toLocaleString("en-US")}${pc}`, "停利", spec, quote); return; }
    }
    if (!closed.length) { st.msg = "等待第一根 K 線收盤"; save(); return; }
    const lastTs = closed[closed.length - 1].ts;
    if (lastTs <= b.last_candle_ts) { if (!deciding) st.msg = st.next_close_ts ? `等待 ${C.fmtTime(st.next_close_ts, false)} 收盤後判斷` : "等待 K 線收盤"; save(); return; }
    if (deciding) return;
    b.last_candle_ts = lastTs; save();
    deciding = decideAndAct(closed, quote, spec, lastTs).catch(e => event("warn", `判斷時發生錯誤：${e.message}`)).finally(() => { deciding = null; st.ai_busy = false; save(); });
  }

  // ── 補算 App 關閉期間 ──
  async function catchUp() {
    const cfg = S.cfg, b = S.book, P = cfg.period * 60, t = now(), f = fee();
    if (!b.last_candle_ts) return;
    const gap = Math.floor((t - b.last_candle_ts) / P);
    if (gap < 2) return;
    const spec = await getSpec(cfg.market);
    const ks = await getKlines(cfg.market, cfg.period, Math.min(10000, gap + needBars(cfg) + 5));
    const closed = ks.filter(c => c.ts + P <= t), start = closed.findIndex(c => c.ts > b.last_candle_ts);
    if (start < 0) return;
    const rulesOnly = cfg.ai.mode === "off", end = rulesOnly ? closed.length : closed.length - 1;
    let n = 0, fills = 0;
    for (let i = start; i < end; i++) {
      const c = closed[i], closeTs = c.ts + P;
      C.Book.rollDay(b, C.twDay(c.ts), c.open, f);
      for (const [o, fill] of C.Paper.match(b, null, [c], spec, f, closeTs)) { afterFill(fill, "手動限價・補算", `限價單 #${o.id} 到價成交`, spec, closeTs); fills++; }
      if (cfg.bot_on && C.Book.holding(b, spec.min_base)) {
        const [sl, tp] = C.positionStops(cfg, b);
        if (sl && c.low <= sl) { const px = Math.min(c.open, sl); if (execute("sell", `補算：價格跌到停損價 ${Math.round(sl).toLocaleString("en-US")}`, "停損・補算", spec, {bid: px, ask: px, last: px}, {ts: closeTs})) fills++; }
        else if (tp && c.high >= tp) { const px = Math.max(c.open, tp); if (execute("sell", `補算：價格漲到停利價 ${Math.round(tp).toLocaleString("en-US")}`, "停利・補算", spec, {bid: px, ask: px, last: px}, {ts: closeTs})) fills++; }
      }
      if (cfg.bot_on && rulesOnly) {
        const [a, why] = C.latest(cfg.strategy, closed.slice(0, i + 1), cfg.params[cfg.strategy]);
        const q = {bid: c.close * 0.9998, ask: c.close * 1.0002, last: c.close}, holding = C.Book.holding(b, spec.min_base);
        if (a === "buy" && !holding) { if (execute("buy", `補算：${why}`, "策略・補算", spec, q, {ts: closeTs})) fills++; }
        else if (a === "sell" && holding) { if (execute("sell", `補算：${why}`, "策略・補算", spec, q, {ts: closeTs})) fills++; }
      }
      b.last_candle_ts = c.ts; n++;
    }
    if (n) event("info", `補算 App 關閉期間的 ${n} 根 K 線，成交 ${fills} 筆` + (rulesOnly ? "" : "（AI 模式只補算停損停利與掛單）"));
    save();
  }

  // ── 主迴圈 ──
  let loggedOk = false;
  async function loop() {
    clearTimeout(timer);
    try {
      await tick();
      if (!loggedOk && st.price) { loggedOk = true; try { console.info(`[maxt] 行情正常 ${S.cfg.market} ${st.price}`); } catch (e) {} }
    }
    catch (e) {
      st.err_count++; st.error = String(e.message || e).slice(0, 300);
      if (st.err_count <= 3) try { console.warn(`[maxt] 更新失敗：${st.error}`); } catch (e2) {}
      if (st.err_count === 3) event("error", `連續 3 次更新失敗，這段期間不會自動交易：${st.error}`);
    }
    timer = setTimeout(loop, S.glob.poll_seconds * 1000);
  }
  let started = false;
  async function start() {
    if (started) return; started = true;
    try { await catchUp(); } catch (e) { event("warn", `補算失敗：${e.message}`); }
    loop();
  }
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => {
    if (!document.hidden && started) { catchUp().catch(() => {}).finally(loop); }
  });

  function botMsg() {
    if (!S.cfg.bot_on) return "自動交易關閉中，可以手動下單";
    return st.next_close_ts ? `自動交易開著，${C.fmtTime(st.next_close_ts, false)} 收盤後開始判斷` : "自動交易開著，下一根 K 線收盤後開始判斷";
  }

  // ── 給畫面用的資料 ──
  function stateOf() {
    if (st.price === null) return "starting";
    if (st.err_count >= 3) return "error";
    if (!S.cfg.bot_on) return "off";
    if (S.book.halted_day === C.twDay(now())) return "halted";
    return "running";
  }
  function snapshot() {
    const cfg = S.cfg, b = S.book, f = fee(), spec = st.spec || {}, px = st.bid || C.Book.avg(b) || 0;
    const [sl, tp] = C.positionStops(cfg, b);
    const s = JSON.parse(JSON.stringify(st)); delete s.spec;
    return {
      env: "paper", env_label: "虛擬環境", server_time: now(), state: stateOf(), bot_on: cfg.bot_on, market: cfg.market, market_label: C.MARKETS[cfg.market],
      base: (spec.base || cfg.market.slice(0, -3)).toUpperCase(), period: cfg.period, period_label: C.PERIODS[cfg.period],
      strategy: {key: cfg.strategy, name: C.STRATEGIES[cfg.strategy].name, params: cfg.params[cfg.strategy]},
      ai: {mode: cfg.ai.mode, mode_label: C.AI_MODES[cfg.ai.mode], provider: C.AI_PROVIDERS[cfg.ai.provider].replace(/（.*）/, ""), problem: cfg.ai.mode === "off" ? null : (aiReady(cfg.ai)[1] || null)},
      risk: cfg.risk, fee_rate_pct: S.glob.fee_rate_pct,
      book: {qty: b.qty, holding: C.Book.holding(b, spec.min_base || 0), avg_cost: C.Book.avg(b), cost: b.cost, realized: b.realized, fees: b.fees, trades: b.trades, wins: b.wins,
        unrealized: px ? C.Book.unreal(b, px, f) : 0, total_pnl: px ? C.Book.total(b, px, f) : b.realized, day_pnl: px ? C.Book.dayPnl(b, px, f) : 0,
        cash: b.cash, start_cash: b.start_cash, available_cash: C.Book.availCash(b), available_qty: C.Book.availQty(b), equity: px ? C.Book.equity(b, px, f) : b.cash,
        sl_price: sl, tp_price: tp, entry_ts: b.entry_ts, market: b.market, orders: [...b.orders].sort((x, y) => y.ts - x.ts)},
      status: s, events: S.events.slice(0, 20), spec: {min_base: spec.min_base, min_quote: spec.min_quote, base_prec: spec.base_prec, quote_prec: spec.quote_prec},
      trades: S.trades.slice(0, 5), live: {allowed: false, keys: false, check: null}, hard_max_order_twd: 50000, trial: true,
    };
  }
  function configView() {
    return {
      config: {envs: {paper: S.cfg}, fee_rate_pct: S.glob.fee_rate_pct, paper_start_cash: S.glob.paper_start_cash, poll_seconds: S.glob.poll_seconds},
      options: {env_labels: C.ENV_LABELS, markets: C.MARKETS, periods: C.PERIODS, strategies: C.STRATEGIES, ai_modes: C.AI_MODES,
        ai_providers: AI_SERVER ? C.AI_PROVIDERS : Object.fromEntries(Object.entries(C.AI_PROVIDERS).filter(([k]) => k !== "server")),
        ai_default_models: C.AI_DEFAULT_MODELS, hard_max_order_twd: 10000000, hard_max_daily_loss_twd: 10000000, hard_max_slippage_pct: 1},
      secrets: {max_keys: false, allow_live: false, anthropic: !!S.cfg.ai.key, gemini: !!S.cfg.ai.key, telegram: false, ntfy: false},
      trial: {ai_server: !!AI_SERVER, proxy: !!PROXY},
    };
  }
  function validate(cfg, glob) {
    const errors = [], get = (o, p) => p.split(".").reduce((x, k) => x[k], o), set = (o, p, v) => { const ks = p.split("."); const t = ks.slice(0, -1).reduce((x, k) => x[k], o); t[ks[ks.length - 1]] = v; };
    if (!C.MARKETS[cfg.market]) { errors.push("市場不支援"); cfg.market = "btctwd"; }
    cfg.period = parseInt(cfg.period, 10); if (!C.PERIODS[cfg.period]) { errors.push("K 線週期不支援"); cfg.period = 15; }
    if (!C.STRATEGIES[cfg.strategy]) { errors.push("策略不存在"); cfg.strategy = "ema_cross"; }
    for (const n of Object.keys(C.STRATEGIES)) { const [clean, errs] = C.validateParams(n, cfg.params[n]); cfg.params[n] = clean; errs.forEach(e => errors.push(`${C.STRATEGIES[n].name}：${e}`)); }
    if (!C.AI_MODES[cfg.ai.mode]) cfg.ai.mode = "off";
    if (!C.AI_PROVIDERS[cfg.ai.provider] || (cfg.ai.provider === "server" && !AI_SERVER)) cfg.ai.provider = AI_SERVER ? "server" : "gemini";
    cfg.ai.key = String(cfg.ai.key || "").trim().slice(0, 200); cfg.ai.model = String(cfg.ai.model || "").trim().slice(0, 80);
    for (const [path, [lo, hi]] of Object.entries(RANGES)) {
      const target = path.includes(".") ? cfg : glob;
      let v = Number(get(target, path));
      if (!isFinite(v)) { errors.push(`${LABELS[path]} 不是數字`); continue; }
      if (v < lo || v > hi) { errors.push(`${LABELS[path]} 必須在 ${lo} 到 ${hi} 之間`); v = C.clamp(v, lo, hi); }
      set(target, path, v);
    }
    return errors;
  }

  // ── 對畫面的 API（和桌電版伺服器同樣的路徑與回應）──
  class ApiError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }
  const num = (v, label) => { const f = Number(v); if (v === null || v === undefined || v === "" || !isFinite(f)) throw new ApiError(`請輸入${label}`); if (f <= 0) throw new ApiError(`${label}要大於 0`); return f; };
  async function api(path, body) {
    const p = path.split("?")[0];
    try {
      switch (p) {
        case "/api/login": case "/api/live/unlock": case "/api/live/lock": case "/api/logout": return {ok: true, token: "local"};
        case "/api/overview": { const s = snapshot(); return {paper: {state: s.state, bot_on: s.bot_on, equity: s.book.equity, total_pnl: s.book.total_pnl, start_cash: s.book.start_cash, open_orders: s.book.orders.length}, live: {trial: true}}; }
        case "/api/state": return snapshot();
        case "/api/config": {
          if (body === undefined) return configView();
          const cfg = deepMerge(S.cfg, body.settings || {}), glob = {...S.glob, ...(body.global || {})};
          cfg.bot_on = S.cfg.bot_on;
          const errs = validate(cfg, glob);
          if (errs.length) throw new ApiError(errs.join("；"));
          if (cfg.market !== S.cfg.market && (C.Book.holding(S.book, (st.spec || {}).min_base || 0) || S.book.orders.length)) throw new ApiError("帳戶還有持倉或掛單，請先賣出或取消再換市場");
          const changed = Object.keys(cfg).filter(k => JSON.stringify(cfg[k]) !== JSON.stringify(S.cfg[k])).concat(Object.keys(glob).filter(k => glob[k] !== S.glob[k]));
          S.cfg = cfg; S.glob = glob; if (changed.length) event("info", "設定已更新：" + [...new Set(changed.map(k => CFG_NAMES[k] || k))].join("、"));
          save(); setTimeout(loop, 50);
          return configView();
        }
        case "/api/bot": {
          const on = !!body.on;
          if (S.cfg.bot_on !== on) {
            S.cfg.bot_on = on;
            if (on) S.book.last_candle_ts = Math.max(S.book.last_candle_ts, st.last_closed_ts || 0);
            st.msg = botMsg();
            event("info", on ? "已開啟自動交易" : "已關閉自動交易"); save(); setTimeout(loop, 50);
          }
          return snapshot();
        }
        case "/api/order": {
          const cfg = S.cfg, spec = await getSpec(cfg.market), quote = await getTicker(cfg.market), b = S.book;
          st.bid = quote.bid; st.ask = quote.ask; st.price = quote.last;
          if (body.type === "limit") {
            const price = num(body.price, "限價");
            if (!C.Book.holding(b, spec.min_base) && !b.orders.length) b.market = cfg.market;
            const q = body.side === "buy" ? num(body.amount, "買進金額") / price : (body.qty === "all" || body.qty == null ? C.Book.availQty(b) : num(body.qty, "賣出數量"));
            let kind, obj;
            try { [kind, obj] = C.Paper.placeLimit(b, body.side, price, q, quote, spec, fee(), now()); } catch (e) { throw new ApiError(e.message); }
            if (kind === "fill") { afterFill(obj, "手動", "限價單立即成交", spec); save(); return {fill: obj, state: snapshot()}; }
            event("info", `掛限價${body.side === "buy" ? "買" : "賣"}單 #${obj.id}：${Number(obj.qty.toPrecision(6))} ${spec.base.toUpperCase()} @ ${Math.round(obj.price).toLocaleString("en-US")}`);
            save(); return {order: obj, state: snapshot()};
          }
          let fill;
          try {
            fill = body.side === "buy" ? execute("buy", "手機手動下單", "手動", spec, quote, {manual: true, amount: num(body.amount, "買進金額")})
              : execute("sell", "手機手動下單", "手動", spec, quote, {manual: true, qty: body.qty === "all" || body.qty == null ? undefined : num(body.qty, "賣出數量")});
          } catch (e) { throw new ApiError(e.message); }
          return {fill, state: snapshot()};
        }
        case "/api/order/cancel": {
          let o; try { o = C.Paper.cancel(S.book, +body.id); } catch (e) { throw new ApiError(e.message); }
          event("info", `已取消限價單 #${o.id}`); save(); return {order: o, state: snapshot()};
        }
        case "/api/backtest": {
          const cfg = S.cfg, name = body.strategy || cfg.strategy, period = +body.period || cfg.period;
          if (!C.STRATEGIES[name]) throw new ApiError("沒有這個策略");
          if (!C.PERIODS[period]) throw new ApiError("不支援這個週期");
          const [params, errs] = C.validateParams(name, body.params || cfg.params[name]); if (errs.length) throw new ApiError(errs.join("；"));
          const days = C.clamp(+body.days || 30, 1, 3650), bars = Math.floor(days * 1440 / period);
          const limit = Math.min(10000, bars + Math.max(...Object.keys(C.STRATEGIES).map(s => C.warmup(s, cfg.params[s]))) + 5);
          const spec = await getSpec(cfg.market), t = now();
          const ks = (await getKlines(cfg.market, period, limit)).filter(c => c.ts + period * 60 <= t);
          if (ks.length < 2) throw new ApiError("MAX 沒有回傳足夠的 K 線");
          const btCfg = {market: cfg.market, risk: cfg.risk, fee_rate_pct: S.glob.fee_rate_pct, start_cash: S.glob.paper_start_cash};
          const k0 = Math.max(0, Math.min(ks.length - bars, ks.length - 2));   // 最後 bars 根是回測期間，前面的只用來暖機
          if (body.compare) {
            const rows = Object.keys(C.STRATEGIES).map(s => {
              try { const r = C.backtest(ks, s, s === name ? params : cfg.params[s], btCfg, 0.05, spec, k0); return {strategy: s, strategy_name: r.strategy_name, params: r.params, return_pct: r.return_pct, pnl: r.pnl, bh_return_pct: r.bh_return_pct, max_dd_pct: r.max_dd_pct, trades: r.trades, win_rate: r.win_rate, profit_factor: r.profit_factor, exposure_pct: r.exposure_pct}; }
              catch (e) { return {strategy: s, strategy_name: C.STRATEGIES[s].name, error: e.message}; }
            });
            return {compare: rows, bars: ks.length - k0, start_ts: ks[k0].ts, end_ts: ks[ks.length - 1].ts, market: cfg.market, period, capped: bars + 5 > 10000};
          }
          let r; try { r = C.backtest(ks, name, params, btCfg, 0.05, spec, k0); } catch (e) { throw new ApiError(e.message); }
          return Object.assign(r, {market: cfg.market, period, capped: bars + 5 > 10000, requested_days: days});
        }
        case "/api/trades": return {env: "paper", trades: S.trades.slice(0, 200)};
        case "/api/ai_log": return {items: S.ai_log.slice(0, 100)};
        case "/api/events": return {items: S.events.slice(0, 150)};
        case "/api/test/ai": {
          const cfg = S.cfg, [ok, why] = aiReady(cfg.ai);
          if (!ok) return {ok: false, error: why, ms: 0};
          const spec = await getSpec(cfg.market), quote = await getTicker(cfg.market);
          const ks = (await getKlines(cfg.market, cfg.period, needBars(cfg) + 2)).filter(c => c.ts + cfg.period * 60 <= now());
          const [a, why2] = C.latest(cfg.strategy, ks, cfg.params[cfg.strategy]);
          const ctx = C.buildContext(cfg, ks, quote, S.book, spec, fee(), {action: a, reason: why2}, {hints: C.hints(ks, cfg.params), htf: await getHtf(cfg.market), recent: [], stops: C.positionStops(cfg, S.book)});
          const res = await aiDecide(cfg, ctx, "lead"); res.note = "這是測試，不會下單"; return res;
        }
        case "/api/paper/reset": {
          const cash = +body.start_cash || S.glob.paper_start_cash;
          if (!(cash >= 1000 && cash <= 100000000)) throw new ApiError("起始資金要在 1,000 到 100,000,000 之間");
          S.glob.paper_start_cash = cash;
          S.book = C.newBook(cash, S.cfg.market); S.book.last_candle_ts = st.last_closed_ts || 0; S.trades = []; S.ai_log = [];
          event("info", `虛擬帳戶已重設，起始資金 ${cash.toLocaleString("en-US")}`); save(); setTimeout(loop, 50);
          return snapshot();
        }
        case "/api/onboard": {
          S.onboarded = true;
          if (body.brain === "ai") { S.cfg.ai.mode = "lead"; if (body.provider) S.cfg.ai.provider = body.provider; if (body.key !== undefined) S.cfg.ai.key = String(body.key).trim(); }
          else { S.cfg.ai.mode = "off"; if (body.strategy && C.STRATEGIES[body.strategy]) S.cfg.strategy = body.strategy; }
          S.cfg.bot_on = !!body.bot_on;
          if (S.cfg.bot_on) S.book.last_candle_ts = Math.max(S.book.last_candle_ts, st.last_closed_ts || 0);
          st.msg = botMsg();
          event("info", body.brain === "ai" ? "交易大腦：AI 主導" : `交易大腦：${C.STRATEGIES[S.cfg.strategy].name}`); save(); setTimeout(loop, 50);
          return snapshot();
        }
        default: throw new ApiError("沒有這個功能", 404);
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(e.message || String(e), 502);
    }
  }

  function wipe() { clearTimeout(timer); try { localStorage.removeItem(KEY); } catch (e) {} S = defaults(); }

  root.MAXT_APP = {api, start, wipe, onboarded: () => S.onboarded, hasAiServer: () => !!AI_SERVER, botOn: () => S.cfg.bot_on,
    _state: () => S, _st: st, _tick: tick, _loop: loop, _catchUp: catchUp, _idle: async () => { while (deciding) await deciding; }};
})(typeof window !== "undefined" ? window : globalThis);
