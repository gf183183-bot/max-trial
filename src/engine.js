/* MAX 自動交易・試用版引擎（在手機瀏覽器裡跑）
 * 和桌電版（Python）同一套邏輯：8 種短線策略、虛擬市價／限價單、停損停利、
 * 單日虧損上限、AI 主導／複核、回測。行情來自 MAX 公開 API（真實價格），帳戶存在這支手機。
 */
(function (root) {
  "use strict";

  // ── 常數 ──
  const MARKETS = {btctwd: "BTC/TWD", ethtwd: "ETH/TWD", soltwd: "SOL/TWD"};
  const PERIODS = {5: "5 分", 15: "15 分", 30: "30 分", 60: "1 小時"};
  const AI_MODES = {off: "關閉", review: "複核", lead: "主導"};
  const AI_PROVIDERS = {server: "主機提供（免金鑰）", gemini: "Gemini（自己的金鑰）", claude: "Claude（自己的金鑰）"};
  const AI_DEFAULT_MODELS = {server: "gemini-flash-latest", gemini: "gemini-flash-latest", claude: "claude-haiku-5-5"};
  const ENV_LABELS = {paper: "虛擬環境", live: "實體環境"};
  const ACT = {buy: "買進", sell: "賣出", hold: "觀望"};

  const STRATEGIES = {
    ema_cross: {name: "EMA 交叉", desc: "短 EMA 由下往上穿過長 EMA 時買進，反向穿過時賣出。15 分 K 常用 9／21，跟得上短線趨勢，盤整時容易被洗。",
      params: [{key: "fast", label: "短 EMA（根）", min: 2, max: 100, default: 9}, {key: "slow", label: "長 EMA（根）", min: 3, max: 200, default: 21}]},
    rsi: {name: "RSI 反轉", desc: "RSI 從超賣區往上回升時買進，從超買區往下回落時賣出。適合 15 分 K 的區間震盪，單邊大行情容易太早賣。",
      params: [{key: "n", label: "RSI 週期（根）", min: 2, max: 50, default: 14}, {key: "low", label: "超賣線", min: 5, max: 50, default: 30}, {key: "high", label: "超買線", min: 50, max: 95, default: 70}]},
    bollinger: {name: "布林通道", desc: "收盤跌破下軌後又站回時買進，碰到上軌或跌回中軌下方時賣出。短線的均值回歸。",
      params: [{key: "n", label: "中軌均線（根）", min: 5, max: 100, default: 20}, {key: "k", label: "標準差倍數", min: 1.0, max: 4.0, default: 2.0, step: 0.1, float: true}]},
    breakout: {name: "通道突破", desc: "收盤突破前 N 根的最高價時買進，跌破前 M 根的最低價時賣出。15 分 K 預設看前 20 根（5 小時）。",
      params: [{key: "entry", label: "突破看前幾根", min: 5, max: 200, default: 20}, {key: "exit", label: "跌破看前幾根", min: 3, max: 200, default: 10}]},
    macd: {name: "MACD", desc: "MACD 線由下往上穿過訊號線時買進，往下穿過時賣出。預設 12／26／9，抓短線動能轉折。",
      params: [{key: "fast", label: "快線（根）", min: 2, max: 50, default: 12}, {key: "slow", label: "慢線（根）", min: 3, max: 100, default: 26}, {key: "signal", label: "訊號線（根）", min: 2, max: 50, default: 9}]},
    kd: {name: "KD 指標", desc: "台股常用的 KD(9,3,3)。K 在低檔由下往上穿過 D 時買進，在高檔往下穿過 D 時賣出。",
      params: [{key: "n", label: "RSV 週期（根）", min: 3, max: 50, default: 9}, {key: "low", label: "低檔線", min: 5, max: 50, default: 25}, {key: "high", label: "高檔線", min: 50, max: 95, default: 75}]},
    supertrend: {name: "SuperTrend", desc: "用 ATR 畫一條跟著價格走的趨勢線，翻多時買進、翻空時賣出。趨勢行情抱得住，盤整時會來回。",
      params: [{key: "n", label: "ATR 週期（根）", min: 5, max: 50, default: 10}, {key: "mult", label: "ATR 倍數", min: 1.0, max: 6.0, default: 3.0, step: 0.1, float: true}]},
    volume_breakout: {name: "量能突破", desc: "收盤突破前 N 根高點、而且成交量放大到平均的幾倍以上才買進；收盤跌破 EMA20 時賣出。",
      params: [{key: "n", label: "看前幾根", min: 5, max: 100, default: 20}, {key: "k", label: "量能倍數", min: 1.0, max: 5.0, default: 1.5, step: 0.1, float: true}]},
  };

  // ── 小工具 ──
  const isNum = v => typeof v === "number" && isFinite(v);
  // 和 Python 一樣用「四捨六入五成雙」取整，顯示的數字才會完全一致
  const roundHalfEven = x => { const f = Math.floor(x), d = x - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : (f % 2 === 0 ? f : f + 1); };
  const fmtP = x => Math.abs(x) >= 100 ? roundHalfEven(x).toLocaleString("en-US") : String(Number(x.toPrecision(4)));
  const roundDown = (x, prec) => { const f = Math.pow(10, prec); return Math.floor(Number((x * f).toPrecision(15))) / f; };
  const roundUp = (x, prec) => { const f = Math.pow(10, prec); return Math.ceil(Number((x * f).toPrecision(15))) / f; };
  const twDay = ts => new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
  const pad = x => String(x).padStart(2, "0");
  const fmtTime = (ts, date = true) => { const d = new Date((ts + 8 * 3600) * 1000); return (date ? `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` : "") + `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const nowTs = () => Date.now() / 1000;

  // ── 指標（和 Python 版同算法）──
  function sma(v, n) { const out = new Array(v.length).fill(null); let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) out[i] = s / n; } return out; }
  function ema(v, n) {
    const out = new Array(v.length).fill(null); if (v.length < n) return out;
    const a = 2 / (n + 1); let e = 0; for (let i = 0; i < n; i++) e += v[i]; e /= n; out[n - 1] = e;
    for (let i = n; i < v.length; i++) { e = v[i] * a + e * (1 - a); out[i] = e; }
    return out;
  }
  function stdev(v, n) { const out = new Array(v.length).fill(null); for (let i = n - 1; i < v.length; i++) { let m = 0; for (let j = i - n + 1; j <= i; j++) m += v[j]; m /= n; let s = 0; for (let j = i - n + 1; j <= i; j++) s += (v[j] - m) ** 2; out[i] = Math.sqrt(s / n); } return out; }
  function rsi(c, n) {
    const out = new Array(c.length).fill(null); if (c.length <= n) return out;
    let g = 0, l = 0; for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; g += Math.max(d, 0); l += Math.max(-d, 0); } g /= n; l /= n;
    const val = (g, l) => l === 0 ? (g > 0 ? 100 : 50) : 100 - 100 / (1 + g / l);
    out[n] = val(g, l);
    for (let i = n + 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; out[i] = val(g, l); }
    return out;
  }
  function atr(k, n) {
    const out = new Array(k.length).fill(null), trs = [];
    for (let i = 0; i < k.length; i++) { const p = i ? k[i - 1].close : k[i].close; trs.push(Math.max(k[i].high - k[i].low, Math.abs(k[i].high - p), Math.abs(k[i].low - p))); if (i >= n - 1) { let s = 0; for (let j = i - n + 1; j <= i; j++) s += trs[j]; out[i] = s / n; } }
    return out;
  }
  function macdSeries(c, f, s, sg) {
    const ef = ema(c, f), es = ema(c, s);
    const line = c.map((_, i) => ef[i] !== null && es[i] !== null ? ef[i] - es[i] : null);
    const start = line.findIndex(v => v !== null); const sig = new Array(c.length).fill(null);
    if (start >= 0) { const e = ema(line.slice(start), sg); for (let i = 0; i < e.length; i++) sig[start + i] = e[i]; }
    return [line, sig];
  }
  function kdSeries(k, n) {
    const K = new Array(k.length).fill(null), D = new Array(k.length).fill(null); let kk = 50, dd = 50;
    for (let i = n - 1; i < k.length; i++) {
      let hh = -Infinity, ll = Infinity; for (let j = i - n + 1; j <= i; j++) { hh = Math.max(hh, k[j].high); ll = Math.min(ll, k[j].low); }
      const rsv = hh === ll ? 50 : (k[i].close - ll) / (hh - ll) * 100;
      kk = kk * 2 / 3 + rsv / 3; dd = dd * 2 / 3 + kk / 3; K[i] = kk; D[i] = dd;
    }
    return [K, D];
  }
  function supertrendSeries(k, n, mult) {
    const a = atr(k, n), out = new Array(k.length).fill(null); let trend = 1, up = null, dn = null;
    for (let i = 0; i < k.length; i++) {
      if (a[i] === null) continue;
      const hl2 = (k[i].high + k[i].low) / 2, bu = hl2 - mult * a[i], bd = hl2 + mult * a[i];
      if (up === null) { up = bu; dn = bd; } else { const p = k[i - 1].close; up = p > up ? Math.max(bu, up) : bu; dn = p < dn ? Math.min(bd, dn) : bd; }
      if (trend === 1 && k[i].close < up) trend = -1; else if (trend === -1 && k[i].close > dn) trend = 1;
      out[i] = [trend, trend === 1 ? up : dn];
    }
    return out;
  }

  // ── 策略 ──
  const FUNCS = {
    ema_cross(c, p) {
      const cl = c.map(k => k.close), f = ema(cl, p.fast), s = ema(cl, p.slow), out = new Array(c.length).fill(null);
      for (let i = 1; i < c.length; i++) {
        if ([f[i], s[i], f[i - 1], s[i - 1]].includes(null)) continue;
        if (f[i - 1] <= s[i - 1] && f[i] > s[i]) out[i] = ["buy", `EMA${p.fast} 向上穿越 EMA${p.slow}（${fmtP(f[i])} > ${fmtP(s[i])}）`];
        else if (f[i - 1] >= s[i - 1] && f[i] < s[i]) out[i] = ["sell", `EMA${p.fast} 向下穿越 EMA${p.slow}（${fmtP(f[i])} < ${fmtP(s[i])}）`];
      }
      return out;
    },
    rsi(c, p) {
      const r = rsi(c.map(k => k.close), p.n), out = new Array(c.length).fill(null);
      for (let i = 1; i < c.length; i++) {
        if (r[i] === null || r[i - 1] === null) continue;
        if (r[i - 1] < p.low && p.low <= r[i]) out[i] = ["buy", `RSI 由 ${r[i - 1].toFixed(1)} 回升到 ${r[i].toFixed(1)}，離開超賣區`];
        else if (r[i - 1] > p.high && p.high >= r[i]) out[i] = ["sell", `RSI 由 ${r[i - 1].toFixed(1)} 回落到 ${r[i].toFixed(1)}，離開超買區`];
      }
      return out;
    },
    bollinger(c, p) {
      const cl = c.map(k => k.close), mid = sma(cl, p.n), sd = stdev(cl, p.n), out = new Array(c.length).fill(null);
      for (let i = 1; i < c.length; i++) {
        if (mid[i] === null || mid[i - 1] === null) continue;
        const lo = mid[i] - p.k * sd[i], up = mid[i] + p.k * sd[i], loPrev = mid[i - 1] - p.k * sd[i - 1];
        if (cl[i - 1] < loPrev && cl[i] >= lo) out[i] = ["buy", `收盤 ${fmtP(cl[i])} 跌破下軌後站回（下軌 ${fmtP(lo)}）`];
        else if (cl[i] >= up) out[i] = ["sell", `收盤 ${fmtP(cl[i])} 碰到上軌 ${fmtP(up)}`];
        else if (cl[i - 1] >= mid[i - 1] && cl[i] < mid[i]) out[i] = ["sell", `收盤 ${fmtP(cl[i])} 跌回中軌 ${fmtP(mid[i])} 下方`];
      }
      return out;
    },
    breakout(c, p) {
      const out = new Array(c.length).fill(null);
      for (let i = 0; i < c.length; i++) {
        const close = c[i].close;
        if (i >= p.entry) { let hi = -Infinity; for (let j = i - p.entry; j < i; j++) hi = Math.max(hi, c[j].high); if (close > hi) { out[i] = ["buy", `收盤 ${fmtP(close)} 突破前 ${p.entry} 根高點 ${fmtP(hi)}`]; continue; } }
        if (i >= p.exit) { let lo = Infinity; for (let j = i - p.exit; j < i; j++) lo = Math.min(lo, c[j].low); if (close < lo) out[i] = ["sell", `收盤 ${fmtP(close)} 跌破前 ${p.exit} 根低點 ${fmtP(lo)}`]; }
      }
      return out;
    },
    macd(c, p) {
      const [line, sig] = macdSeries(c.map(k => k.close), p.fast, p.slow, p.signal), out = new Array(c.length).fill(null);
      for (let i = 1; i < c.length; i++) {
        if ([line[i], sig[i], line[i - 1], sig[i - 1]].includes(null)) continue;
        if (line[i - 1] <= sig[i - 1] && line[i] > sig[i]) out[i] = ["buy", `MACD ${Math.round(line[i]).toLocaleString("en-US")} 向上穿過訊號線 ${Math.round(sig[i]).toLocaleString("en-US")}`];
        else if (line[i - 1] >= sig[i - 1] && line[i] < sig[i]) out[i] = ["sell", `MACD ${Math.round(line[i]).toLocaleString("en-US")} 向下穿過訊號線 ${Math.round(sig[i]).toLocaleString("en-US")}`];
      }
      return out;
    },
    kd(c, p) {
      const [K, D] = kdSeries(c, p.n), out = new Array(c.length).fill(null);
      for (let i = 1; i < c.length; i++) {
        if ([K[i], D[i], K[i - 1], D[i - 1]].includes(null)) continue;
        if (K[i - 1] <= D[i - 1] && K[i] > D[i] && K[i] < p.low) out[i] = ["buy", `K ${K[i].toFixed(1)} 在低檔向上穿過 D ${D[i].toFixed(1)}`];
        else if (K[i - 1] >= D[i - 1] && K[i] < D[i] && K[i] > p.high) out[i] = ["sell", `K ${K[i].toFixed(1)} 在高檔向下穿過 D ${D[i].toFixed(1)}`];
      }
      return out;
    },
    supertrend(c, p) {
      const st = supertrendSeries(c, p.n, p.mult), out = new Array(c.length).fill(null);
      for (let i = 1; i < c.length; i++) {
        if (!st[i] || !st[i - 1]) continue;
        if (st[i - 1][0] === -1 && st[i][0] === 1) out[i] = ["buy", `SuperTrend 翻多，趨勢線 ${fmtP(st[i][1])}`];
        else if (st[i - 1][0] === 1 && st[i][0] === -1) out[i] = ["sell", `SuperTrend 翻空，趨勢線 ${fmtP(st[i][1])}`];
      }
      return out;
    },
    volume_breakout(c, p) {
      const cl = c.map(k => k.close), e20 = ema(cl, 20), out = new Array(c.length).fill(null);
      for (let i = Math.max(p.n, 1); i < c.length; i++) {
        let hi = -Infinity, sv = 0; for (let j = i - p.n; j < i; j++) { hi = Math.max(hi, c[j].high); sv += c[j].vol; }
        const avg = sv / p.n;
        if (cl[i] > hi && avg > 0 && c[i].vol >= p.k * avg) out[i] = ["buy", `收盤 ${fmtP(cl[i])} 突破前 ${p.n} 根高點，量是平均的 ${(c[i].vol / avg).toFixed(1)} 倍`];
        else if (e20[i] !== null && e20[i - 1] !== null && cl[i - 1] >= e20[i - 1] && cl[i] < e20[i]) out[i] = ["sell", `收盤 ${fmtP(cl[i])} 跌破 EMA20 ${fmtP(e20[i])}`];
      }
      return out;
    },
  };

  function warmup(name, p) {
    switch (name) {
      case "ema_cross": return p.slow * 4;
      case "rsi": return p.n * 5 + 2;
      case "bollinger": return p.n + 1;
      case "macd": return p.slow * 3 + p.signal;
      case "kd": return p.n * 5;
      case "supertrend": return p.n * 5;
      case "volume_breakout": return Math.max(p.n, 20) * 3;
      default: return Math.max(p.entry, p.exit) + 1;
    }
  }
  function validateParams(name, params) {
    const clean = {}, errors = [];
    for (const p of STRATEGIES[name].params) {
      let v = Number((params || {})[p.key] ?? p.default);
      if (!isFinite(v)) { v = p.default; errors.push(`${p.label} 不是數字`); }
      v = p.float ? Math.round(v * 100) / 100 : Math.round(v);
      if (v < p.min || v > p.max) { errors.push(`${p.label} 必須在 ${p.min}–${p.max}`); v = clamp(v, p.min, p.max); }
      clean[p.key] = v;
    }
    if (name === "ema_cross" && clean.fast >= clean.slow) { errors.push("短 EMA 要小於長 EMA"); clean.fast = 9; clean.slow = 21; }
    if (name === "rsi" && clean.low >= clean.high) { errors.push("超賣線要小於超買線"); clean.low = 30; clean.high = 70; }
    if (name === "macd" && clean.fast >= clean.slow) { errors.push("快線要小於慢線"); clean.fast = 12; clean.slow = 26; }
    if (name === "kd" && clean.low >= clean.high) { errors.push("低檔線要小於高檔線"); clean.low = 25; clean.high = 75; }
    return [clean, errors];
  }
  const signals = (name, c, p) => FUNCS[name](c, p);
  function describe(name, closed, p) {
    const cl = closed.map(k => k.close), last = cl[cl.length - 1];
    if (name === "ema_cross") { const f = ema(cl, p.fast).pop(), s = ema(cl, p.slow).pop(); return `EMA${p.fast} ${fmtP(f)} 在 EMA${p.slow} ${fmtP(s)} ${f > s ? "之上，偏多" : "之下，偏空"}；等待交叉`; }
    if (name === "rsi") { const r = rsi(cl, p.n).pop(); return `RSI ${r.toFixed(1)}（${r < p.low ? "超賣區" : r > p.high ? "超買區" : "中性區"}）；等待離開超買或超賣區`; }
    if (name === "bollinger") { const m = sma(cl, p.n).pop(), sd = stdev(cl, p.n).pop(); return `收盤 ${fmtP(last)}，下軌 ${fmtP(m - p.k * sd)}、中軌 ${fmtP(m)}、上軌 ${fmtP(m + p.k * sd)}`; }
    if (name === "macd") { const [l, s] = macdSeries(cl, p.fast, p.slow, p.signal); const a = l[l.length - 1], b = s[s.length - 1]; return `MACD ${Math.round(a).toLocaleString("en-US")} ${a > b ? "在訊號線之上，偏多" : "在訊號線之下，偏空"}；柱狀 ${Math.round(a - b).toLocaleString("en-US")}`; }
    if (name === "kd") { const [K, D] = kdSeries(closed, p.n); return `K ${K[K.length - 1].toFixed(1)}、D ${D[D.length - 1].toFixed(1)}；等待低檔黃金交叉或高檔死亡交叉`; }
    if (name === "supertrend") { const st = supertrendSeries(closed, p.n, p.mult).pop(); return `SuperTrend ${st[0] === 1 ? "偏多" : "偏空"}，趨勢線 ${fmtP(st[1])}`; }
    if (name === "volume_breakout") { const w = closed.slice(-p.n - 1, -1); const hi = Math.max(...w.map(k => k.high)); const avg = w.reduce((s, k) => s + k.vol, 0) / p.n; return `收盤 ${fmtP(last)}，突破價 ${fmtP(hi)}；量是平均的 ${(avg ? closed[closed.length - 1].vol / avg : 0).toFixed(1)} 倍（要 ${p.k} 倍）`; }
    const hi = Math.max(...closed.slice(-p.entry - 1, -1).map(k => k.high)), lo = Math.min(...closed.slice(-p.exit - 1, -1).map(k => k.low));
    return `收盤 ${fmtP(last)}，突破價 ${fmtP(hi)}、跌破價 ${fmtP(lo)}`;
  }
  function latest(name, closed, p) {
    const need = warmup(name, p);
    if (closed.length < need) return ["hold", `K 線不足（需要 ${need} 根，目前 ${closed.length} 根）`];
    const w = closed.slice(-(need + 300)), sig = signals(name, w, p);
    return sig[sig.length - 1] || ["hold", describe(name, w, p)];
  }
  function hints(closed, paramsBy) { return Object.keys(STRATEGIES).map(n => { const [a, r] = latest(n, closed, paramsBy[n]); return {strategy: STRATEGIES[n].name, action: a, reason: r}; }); }
  function indicators(closed) {
    const cl = closed.map(k => k.close), vols = closed.map(k => k.vol), last = cl[cl.length - 1];
    const pct = (a, b) => !b ? null : Math.round((a / b - 1) * 10000) / 100;
    const L = s => s.length && s[s.length - 1] !== null ? s[s.length - 1] : null;
    const e9 = L(ema(cl, 9)), e21 = L(ema(cl, 21)), mid = L(sma(cl, 20)), sd = L(stdev(cl, 20)), r = L(rsi(cl, 14)), a = L(atr(closed, 14));
    const avgV = vols.length > 21 ? vols.slice(-21, -1).reduce((s, v) => s + v, 0) / 20 : null;
    const [ml, ms] = macdSeries(cl, 12, 26, 9), [K] = kdSeries(closed, 9);
    const r2 = (v, d) => v === null ? null : Math.round(v * 10 ** d) / 10 ** d;
    return {
      close: last, ema9: r2(e9, 2), ema21: r2(e21, 2), close_vs_ema21_pct: pct(last, e21), rsi14: r2(r, 1),
      bollinger_pct_b: sd ? r2((last - (mid - 2 * sd)) / (4 * sd), 2) : null, atr14_pct: a ? r2(a / last * 100, 3) : null,
      volume_vs_avg20: avgV ? r2(vols[vols.length - 1] / avgV, 2) : null,
      macd_hist: L(ml) !== null && L(ms) !== null ? r2(L(ml) - L(ms), 2) : null, kd_k: r2(L(K), 1),
      change_4_bars_pct: cl.length > 4 ? pct(last, cl[cl.length - 5]) : null,
      change_16_bars_pct: cl.length > 16 ? pct(last, cl[cl.length - 17]) : null,
      change_96_bars_pct: cl.length > 96 ? pct(last, cl[cl.length - 97]) : null,
    };
  }

  // ── 帳本（和 Python 版同算法）──
  const EPS = 1e-12;
  function newBook(cash, market) {
    return {qty: 0, cost: 0, realized: 0, fees: 0, cash, start_cash: cash, trades: 0, wins: 0, entry_ts: null, round_pnl: 0,
      stop_price: null, tp_price: null, last_candle_ts: 0, day: "", day_start_pnl: 0, halted_day: "", orders: [], next_order_id: 1, market};
  }
  const Book = {
    avg: b => b.qty > EPS ? b.cost / b.qty : 0,
    holding: (b, minBase = 0) => b.qty > Math.max(minBase, EPS),
    unreal: (b, px, fee) => b.qty <= EPS ? 0 : b.qty * px * (1 - fee) - b.cost,
    total: (b, px, fee) => b.realized + Book.unreal(b, px, fee),
    equity: (b, px, fee) => b.cash + b.qty * px * (1 - fee),
    dayPnl: (b, px, fee) => Book.total(b, px, fee) - b.day_start_pnl,
    rollDay(b, today, px, fee) { if (b.day !== today) { b.day = today; b.day_start_pnl = Book.total(b, px, fee); return true; } return false; },
    resCash: b => b.orders.filter(o => o.side === "buy").reduce((s, o) => s + o.price * o.qty, 0),
    resQty: b => b.orders.filter(o => o.side === "sell").reduce((s, o) => s + o.qty, 0),
    availCash: b => Math.max(0, b.cash - Book.resCash(b)),
    availQty: b => Math.max(0, b.qty - Book.resQty(b)),
    applyBuy(b, q, px, fee, ts) { const spent = q * px; if (b.qty <= EPS) b.entry_ts = ts; b.qty += q * (1 - fee); b.cost += spent; b.fees += spent * fee; return {spent, fee: spent * fee}; },
    applySell(b, q, px, fee, dust = 0) {
      q = Math.min(q, b.qty); const gross = q * px, proceeds = gross * (1 - fee), basis = b.qty > EPS ? b.cost * (q / b.qty) : 0;
      let pnl = proceeds - basis; b.realized += pnl; b.round_pnl += pnl; b.fees += gross * fee; b.cost -= basis; b.qty -= q;
      const closed = b.qty <= Math.max(EPS, dust);
      if (closed) { b.realized -= b.cost; b.round_pnl -= b.cost; pnl -= b.cost; b.qty = 0; b.cost = 0; }
      return {proceeds, pnl, fee: gross * fee, closed};
    },
    closeRound(b) { const pnl = b.round_pnl; b.trades += 1; if (pnl > 0) b.wins += 1; b.entry_ts = null; b.round_pnl = 0; b.stop_price = b.tp_price = null; return pnl; },
  };
  const dustOf = spec => Math.pow(10, -spec.base_prec) * 10;

  // ── 虛擬下單 ──
  class TradeError extends Error {}
  const fillOf = (side, qty, price, res, note) => ({side, qty, price, amount: qty * price, fee: res.fee || 0, pnl: res.pnl === undefined ? null : res.pnl, note});
  function checkMin(q, px, spec, what) {
    if (q <= 0 || q < spec.min_base || q * px < spec.min_quote) throw new TradeError(`${what}低於 MAX 最小下單量（至少 ${spec.min_base} ${spec.base.toUpperCase()}，且金額至少 ${Math.round(spec.min_quote)} 元）`);
  }
  const Paper = {
    buy(b, amount, quote, spec, fee, ts) {
      const px = quote.ask, avail = Book.availCash(b);
      if (amount > avail + 1e-6) throw new TradeError(`可用資金只有 ${Math.round(avail).toLocaleString("en-US")} 元`);
      const q = roundDown(amount / px, spec.base_prec); checkMin(q, px, spec, "買進金額");
      const res = Book.applyBuy(b, q, px, fee, ts); b.cash -= res.spent;
      return fillOf("buy", q, px, res, "虛擬成交：以賣一價買進");
    },
    sell(b, quote, spec, fee, qty = null) {
      const px = quote.bid, avail = Book.availQty(b), want = qty === null ? avail : qty;
      if (want > avail + 1e-12) throw new TradeError(`可賣數量只有 ${avail}（其餘被賣出掛單保留）`);
      const q = roundDown(want, spec.base_prec); checkMin(q, px, spec, "賣出數量");
      const res = Book.applySell(b, q, px, fee, want >= b.qty - 1e-12 ? dustOf(spec) : 0); b.cash += res.proceeds;
      return fillOf("sell", q, px, res, "虛擬成交：以買一價賣出");
    },
    placeLimit(b, side, price, qty, quote, spec, fee, ts) {
      if (!isNum(price) || price <= 0) throw new TradeError("限價要大於 0");
      if (!(quote.bid * 0.5 <= price && price <= quote.ask * 1.5)) throw new TradeError(`限價 ${Math.round(price).toLocaleString("en-US")} 離目前價格太遠（要在 ${Math.round(quote.bid * 0.5).toLocaleString("en-US")}–${Math.round(quote.ask * 1.5).toLocaleString("en-US")} 之間）`);
      price = side === "buy" ? roundDown(price, spec.quote_prec) : roundUp(price, spec.quote_prec);
      qty = roundDown(qty, spec.base_prec); checkMin(qty, price, spec, "掛單");
      if (side === "buy") {
        if (qty * price > Book.availCash(b) + 1e-6) throw new TradeError(`可用資金只有 ${Math.round(Book.availCash(b)).toLocaleString("en-US")} 元`);
        if (quote.ask <= price) { const res = Book.applyBuy(b, qty, quote.ask, fee, ts); b.cash -= res.spent; return ["fill", fillOf("buy", qty, quote.ask, res, "限價單立即成交（以賣一價）")]; }
      } else {
        if (qty > Book.availQty(b) + 1e-12) throw new TradeError(`可賣數量只有 ${Book.availQty(b)}`);
        if (quote.bid >= price) { const res = Book.applySell(b, qty, quote.bid, fee, dustOf(spec)); b.cash += res.proceeds; return ["fill", fillOf("sell", qty, quote.bid, res, "限價單立即成交（以買一價）")]; }
      }
      const o = {id: b.next_order_id++, side, price, qty, ts}; b.orders.push(o); return ["order", o];
    },
    cancel(b, id) { const i = b.orders.findIndex(o => o.id === id); if (i < 0) throw new TradeError("找不到這張掛單（可能已經成交或取消）"); return b.orders.splice(i, 1)[0]; },
    match(b, quote, candles, spec, fee, ts) {
      const fills = [];
      for (const o of [...b.orders]) {
        const after = candles.filter(c => c.ts >= o.ts);
        if (o.side === "buy") {
          const low = Math.min(quote ? quote.ask : Infinity, ...after.map(c => c.low));
          if (low <= o.price) { b.orders.splice(b.orders.indexOf(o), 1); const res = Book.applyBuy(b, o.qty, o.price, fee, ts); b.cash -= res.spent; fills.push([o, fillOf("buy", o.qty, o.price, res, `限價單 #${o.id} 成交`)]); }
        } else {
          const high = Math.max(quote ? quote.bid : -Infinity, ...after.map(c => c.high));
          if (high >= o.price) {
            b.orders.splice(b.orders.indexOf(o), 1); const q = Math.min(o.qty, b.qty); if (q <= 0) continue;
            const res = Book.applySell(b, q, o.price, fee, dustOf(spec)); b.cash += res.proceeds;   // 掛單量是捨去過的，剩下的零頭一併歸零
            fills.push([o, fillOf("sell", q, o.price, res, `限價單 #${o.id} 成交`)]);
          }
        }
      }
      return fills;
    },
  };

  // ── 風控 ──
  function checkEntry(cfg, b, quote, spec, today, fee) {
    const r = cfg.risk;
    if (!MARKETS[cfg.market]) return [false, `${cfg.market} 不在允許清單`, 0];
    if (spec.status && spec.status !== "active") return [false, `MAX 市場狀態為 ${spec.status}，暫停下單`, 0];
    if (!(quote.ask > 0 && quote.bid > 0)) return [false, "報價異常", 0];
    if (quote.ask < quote.bid || (quote.ask - quote.bid) / quote.bid > 0.02) return [false, "買賣價差超過 2%，市場異常，先不進場", 0];
    if (b.halted_day === today) return [false, "今日已達虧損上限，停止開新倉到明天", 0];
    const dp = Book.dayPnl(b, quote.bid, fee);
    if (dp <= -r.daily_loss_twd) { b.halted_day = today; return [false, `今日已虧 ${Math.round(-dp).toLocaleString("en-US")} 元，達到上限 ${r.daily_loss_twd.toLocaleString("en-US")} 元，停止開新倉到明天`, 0]; }
    if (Book.holding(b, spec.min_base)) return [false, "已有持倉，不加碼", 0];
    const amount = Math.min(r.order_twd, Book.availCash(b));
    if (amount < Math.max(spec.min_quote, 1)) return [false, `可用金額 ${Math.round(amount)} 低於最小下單金額`, 0];
    return [true, "ok", amount];
  }
  function positionStops(cfg, b) {
    const avg = Book.avg(b); if (b.qty <= 0 || avg <= 0) return [null, null];
    const sl = cfg.risk.stop_loss_pct, tp = cfg.risk.take_profit_pct, floor = sl > 0 ? avg * (1 - sl / 100) : null;
    let s = b.stop_price || floor; if (floor && s < floor) s = floor;
    const t = b.tp_price || (tp > 0 ? avg * (1 + tp / 100) : null);
    return [s, t];
  }

  // ── AI ──
  const SYSTEM = "你是紀律嚴謹的加密貨幣短線交易員，只做現貨，不做空、不加槓桿。你會把手續費和滑價算進去，沒有把握就不動作。你的回答會直接被程式解析，只能輸出一個 JSON 物件，不要輸出任何其他文字。";
  const rp = x => x >= 1000 ? Math.round(x) : Math.round(x * 10000) / 10000;
  function buildContext(cfg, closed, quote, b, spec, fee, signal, extra) {
    const holding = Book.holding(b, spec.min_base), pos = {holding};
    if (holding) {
      const lastTs = closed[closed.length - 1].ts, P = cfg.period * 60;
      Object.assign(pos, {qty: Math.round(b.qty * 1e8) / 1e8, avg_cost: rp(Book.avg(b)), unrealized_pct: Math.round((quote.bid * (1 - fee) / Book.avg(b) - 1) * 10000) / 100,
        held_since: b.entry_ts ? fmtTime(b.entry_ts) : null, held_bars: Math.max(0, Math.floor((lastTs + P - (b.entry_ts || lastTs)) / P)),
        stop_price: extra.stops[0] ? rp(extra.stops[0]) : null, take_profit_price: extra.stops[1] ? rp(extra.stops[1]) : null});
    }
    return {
      market: MARKETS[cfg.market], period: PERIODS[cfg.period], now: fmtTime(nowTs()), bid: rp(quote.bid), ask: rp(quote.ask),
      fee_pct: Math.round(fee * 100000) / 1000, order_twd: cfg.risk.order_twd, max_sl_pct: cfg.risk.stop_loss_pct, position: pos,
      strategy: STRATEGIES[cfg.strategy].name, signal: {action: signal.action, reason: signal.reason}, hints: extra.hints || [],
      indicators: indicators(closed), htf: extra.htf || null, recent_trades: extra.recent || [],
      candles: closed.slice(-48).map(c => [fmtTime(c.ts), rp(c.open), rp(c.high), rp(c.low), rp(c.close), Math.round(c.vol * 10000) / 10000]),
    };
  }
  function buildPrompt(ctx, mode) {
    const pos = ctx.position, L = [
      `你在 MAX 交易所做 ${ctx.market} 現貨短線，看 ${ctx.period} K。現在 ${ctx.now}（台灣時間）。`,
      `買一 ${ctx.bid.toLocaleString("en-US")}，賣一 ${ctx.ask.toLocaleString("en-US")}。`,
      `費用：每次買或賣手續費 ${ctx.fee_pct}%，來回約 ${(ctx.fee_pct * 2).toFixed(2)}%，另有滑價。預期漲幅要明顯大於成本才值得進場。`];
    if (pos.holding) L.push(`目前持倉：${pos.qty}，成本 ${pos.avg_cost.toLocaleString("en-US")}，未實現 ${pos.unrealized_pct >= 0 ? "+" : ""}${pos.unrealized_pct.toFixed(2)}%，已持有 ${pos.held_bars} 根 K 線（自 ${pos.held_since}）。目前停損價 ${pos.stop_price || "無"}，停利價 ${pos.take_profit_price || "無"}。`);
    else L.push(`目前沒有持倉。這筆最多可用 ${ctx.order_twd.toLocaleString("en-US")} 元，停損最遠 ${ctx.max_sl_pct}%。`);
    if (ctx.hints.length) { L.push("各規則策略的判斷（只是參考）："); ctx.hints.forEach(h => L.push(`- ${h.strategy}：${ACT[h.action] || h.action}，${h.reason}`)); }
    L.push(`${ctx.period} K 指標：${JSON.stringify(ctx.indicators)}`);
    if (ctx.htf) L.push(`1 小時 K 指標（看大方向）：${JSON.stringify(ctx.htf)}`);
    if (ctx.recent_trades.length) L.push(`這個帳戶最近的成交：${JSON.stringify(ctx.recent_trades)}`);
    L.push(`最近 ${ctx.candles.length} 根已收盤 K 線（時間, 開, 高, 低, 收, 量）：`, JSON.stringify(ctx.candles), "");
    if (pos.holding) L.push("任務：決定這筆持倉要不要賣。", '- 賣出：action = "sell"',
      '- 續抱：action = "hold"。可以加 stop_price 把停損往上移（只能比目前停損價高，而且要低於買一價），或加 take_profit_price 調整停利價（0 代表取消停利）。',
      "- confidence 是 0 到 1 的數字；reason 用繁體中文，40 字以內。", "", "只輸出 JSON，例如：", '{"action": "hold", "confidence": 0.6, "stop_price": 0, "take_profit_price": 0, "reason": "……"}');
    else {
      const task = mode === "review" ? `規則策略「${ctx.strategy}」剛發出買進訊號（${ctx.signal.reason}），請判斷要不要同意。` : "決定現在要不要買進。規則策略的判斷只是參考，你可以不同意。";
      L.push(`任務：${task}`, `- 買進：action = "buy"，並給 size_pct（10 到 100，這筆用上限的幾成）、stop_loss_pct（0.3 到 ${ctx.max_sl_pct}）、take_profit_pct（0 代表不設，或 0.5 到 20）`,
        '- 不買：action = "hold"', "- 沒有把握就選 hold。confidence 是 0 到 1 的數字；reason 用繁體中文，40 字以內。", "", "只輸出 JSON，例如：",
        '{"action": "buy", "confidence": 0.7, "size_pct": 50, "stop_loss_pct": 1.2, "take_profit_pct": 2.5, "reason": "……"}');
    }
    return L.join("\n");
  }
  const ALIASES = {buy: "buy", "買": "buy", "買進": "buy", sell: "sell", "賣": "sell", "賣出": "sell", hold: "hold", "觀望": "hold", "不動": "hold", "續抱": "hold", wait: "hold", none: "hold"};
  function jsonObjects(t) {
    const out = []; let depth = 0, start = -1, inStr = false, esc = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{") { if (depth === 0) start = i; depth++; }
      else if (ch === "}" && depth) { depth--; if (depth === 0) { try { out.push(JSON.parse(t.slice(start, i + 1))); } catch (e) {} } }
    }
    return out;
  }
  function parseDecision(text) {
    text = (text || "").trim(); let cands = [];
    try { const w = JSON.parse(text); if (w && typeof w === "object" && typeof w.result === "string") return parseDecision(w.result); if (w && typeof w === "object" && !Array.isArray(w)) cands.push(w); } catch (e) {}
    cands = cands.concat(jsonObjects(text));
    const num = (o, k) => { const v = Number(o[k]); return o[k] === undefined || o[k] === null || o[k] === "" || !isFinite(v) ? null : v; };
    for (const o of cands) {
      if (!o || typeof o !== "object" || !("action" in o)) continue;
      const a = ALIASES[String(o.action).trim().toLowerCase()]; if (!a) continue;
      let conf = num(o, "confidence") || 0; if (conf > 1) conf /= 100; conf = clamp(conf, 0, 1);
      const out = {action: a, confidence: conf, reason: String(o.reason || "").trim().replace(/\n/g, " ").slice(0, 120) || "（沒有理由）"};
      for (const k of ["size_pct", "stop_loss_pct", "take_profit_pct", "stop_price", "take_profit_price"]) out[k] = num(o, k);
      return out;
    }
    throw new Error(`看不懂 AI 的回答：${text.slice(0, 150)}`);
  }
  function planFromAi(cfg, res) {
    const maxSl = cfg.risk.stop_loss_pct;
    let size = res.size_pct; size = size === null || size === undefined ? 100 : clamp(size, 10, 100);
    let sl = res.stop_loss_pct; sl = sl === null || sl === undefined ? maxSl : clamp(sl, 0.3, maxSl);
    let tp = res.take_profit_pct; if (tp === null || tp === undefined) tp = cfg.risk.take_profit_pct; tp = tp <= 0 ? 0 : clamp(tp, 0.5, 20);
    return {size_pct: size, sl_pct: sl, tp_pct: tp};
  }

  // ── 回測（和 Python 版同算法）──
  // startIndex 之前的 K 線只拿來算指標（暖機），交易與績效從 startIndex 開始算：比較策略時每個策略的交易期間都一樣
  function backtest(candles, name, params, cfg, slip = 0.05, spec = null, startIndex = 0) {
    spec = spec || {base_prec: 8, quote_prec: 2, min_base: 0, min_quote: 0};
    const fee = cfg.fee_rate_pct / 100, r = cfg.risk, start = cfg.start_cash, warm = warmup(name, params);
    if (candles.length < warm + 5) throw new Error(`K 線只有 ${candles.length} 根，這組參數至少要 ${warm + 5} 根`);
    const k0 = Math.max(0, Math.min(Math.floor(startIndex), candles.length - 2));
    const sigs = signals(name, candles, params), b = newBook(start, cfg.market), dust = dustOf(spec), held = () => b.qty > dust;
    const order = r.order_twd, first = candles[k0], last = candles[candles.length - 1];
    const bhAmt = Math.min(order, start), bhQty = bhAmt / (first.open * (1 + slip / 100)) * (1 - fee);
    const trades = [], curve = []; let pending = null, preason = "", open = null, peak = start, ddPct = 0, ddTwd = 0, inMkt = 0; const halted = new Set();
    const sell = (i, px, why) => { const q = roundDown(b.qty, spec.base_prec) || b.qty; const res = Book.applySell(b, q, px, fee, dust); b.cash += res.proceeds; const pnl = Book.closeRound(b); Object.assign(open, {exit_ts: candles[i].ts, exit_price: px, pnl, pct: pnl / open.cost * 100, exit_reason: why}); trades.push(open); open = null; };
    for (let i = k0; i < candles.length; i++) {
      const c = candles[i], day = twDay(c.ts); Book.rollDay(b, day, c.open, fee);
      if (pending === "buy" && !held()) {
        if (halted.has(day) || Book.dayPnl(b, c.open, fee) <= -r.daily_loss_twd) halted.add(day);
        else { const px = c.open * (1 + slip / 100), q = roundDown(Math.min(order, b.cash) / px, spec.base_prec); if (q > 0 && q >= spec.min_base && q * px >= spec.min_quote) { const res = Book.applyBuy(b, q, px, fee, c.ts); b.cash -= res.spent; open = {entry_ts: c.ts, entry_price: px, cost: res.spent, entry_reason: preason}; } }
      } else if (pending === "sell" && held()) sell(i, c.open * (1 - slip / 100), "策略賣出");
      pending = null;
      if (held()) {
        const avg = Book.avg(b), slp = r.stop_loss_pct > 0 ? avg * (1 - r.stop_loss_pct / 100) : null, tpp = r.take_profit_pct > 0 ? avg * (1 + r.take_profit_pct / 100) : null;
        if (slp && c.low <= slp) sell(i, Math.min(c.open, slp) * (1 - slip / 100), "停損");
        else if (tpp && c.high >= tpp) sell(i, Math.max(c.open, tpp) * (1 - slip / 100), "停利");
      }
      const eq = Book.equity(b, c.close, fee), bh = start - bhAmt + bhQty * c.close * (1 - fee);
      curve.push([c.ts, eq, bh]); peak = Math.max(peak, eq); ddTwd = Math.max(ddTwd, peak - eq); if (peak > 0) ddPct = Math.max(ddPct, (peak - eq) / peak * 100);
      if (held()) inMkt++;
      const s = sigs[i];
      if (s && i < candles.length - 1) { if (s[0] === "buy" && !held()) { pending = "buy"; preason = s[1]; } else if (s[0] === "sell" && held()) pending = "sell"; }
    }
    const final = Book.equity(b, last.close, fee);
    if (open) { const u = Book.unreal(b, last.close, fee); Object.assign(open, {exit_ts: null, exit_price: last.close, pnl: u, pct: u / open.cost * 100, exit_reason: "回測結束時仍持有"}); }
    const wins = trades.filter(t => t.pnl > 0), losses = trades.filter(t => t.pnl <= 0);
    const gw = wins.reduce((s, t) => s + t.pnl, 0), gl = -losses.reduce((s, t) => s + t.pnl, 0), bhFinal = curve[curve.length - 1][2];
    const step = Math.max(1, Math.floor(curve.length / 200)), sampled = curve.filter((_, i) => i % step === 0); if (sampled[sampled.length - 1] !== curve[curve.length - 1]) sampled.push(curve[curve.length - 1]);
    return {
      strategy: name, strategy_name: STRATEGIES[name].name, params, start_ts: first.ts, end_ts: last.ts, bars: candles.length - k0, start_cash: start, order_twd: order,
      final_equity: final, pnl: final - start, return_pct: (final / start - 1) * 100, bh_pnl: bhFinal - start, bh_return_pct: (bhFinal / start - 1) * 100,
      price_change_pct: (last.close / first.open - 1) * 100, max_dd_pct: ddPct, max_dd_twd: ddTwd, trades: trades.length, wins: wins.length,
      win_rate: trades.length ? wins.length / trades.length * 100 : null, avg_trade_pct: trades.length ? trades.reduce((s, t) => s + t.pct, 0) / trades.length : null,
      best_pct: trades.length ? Math.max(...trades.map(t => t.pct)) : null, worst_pct: trades.length ? Math.min(...trades.map(t => t.pct)) : null,
      profit_factor: gl > 0 ? gw / gl : null, fees: b.fees, exposure_pct: inMkt / (candles.length - k0) * 100, halted_days: halted.size,
      open_trade: open, trade_list: trades.concat(open ? [open] : []).slice(-100), curve: sampled.map(p => [p[0], Math.round(p[1] * 100) / 100, Math.round(p[2] * 100) / 100]),
      fee_rate_pct: cfg.fee_rate_pct, slip_pct: slip, risk: {...r},
    };
  }

  root.MAXT_CORE = {MARKETS, PERIODS, AI_MODES, AI_PROVIDERS, AI_DEFAULT_MODELS, ENV_LABELS, STRATEGIES, ACT, warmup, validateParams, signals, latest, describe, hints, indicators,
    ema, sma, rsi, atr, macdSeries, kdSeries, supertrendSeries, Book, newBook, Paper, TradeError, checkEntry, positionStops, dustOf, roundDown, roundUp, twDay, fmtTime,
    SYSTEM, buildContext, buildPrompt, parseDecision, planFromAi, backtest, clamp, nowTs};
  if (typeof module !== "undefined" && module.exports) module.exports = root.MAXT_CORE;
})(typeof window !== "undefined" ? window : globalThis);
