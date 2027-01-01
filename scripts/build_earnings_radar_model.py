#!/usr/bin/env python3
"""
Rolling Multi-Horizon Earnings Radar Model Builder (v5.0.0)
-----------------------------------------------------------
Trains 4 lead-time-specific models (D-0, D-5, D-15, D-30 trading days before earnings)
for `game/radar/` using expanding-window walk-forward training, strict real-world
disclosure lags (SI: US-12d / HK-8d / A-2d; FA: prior_q announced<obs or q_end+60d<=obs;
Options IV/OVDV: d<obs; EEO: ym<obs_YYYY-MM), and sign-constrained Ridge shrinkage.

Preserves `daily_20d`, `intraday` (v4.5) and `earnings_pre` (D-0 v4.9.1 for roulette/)
untouched inside `data/signal_models.json`, and writes/updates `earnings_radar`.
"""
import datetime
import json
import math
import os
import urllib.request
import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = "/tmp/ern_cache"
TOOLS_BASE = "https://kaizhu2.github.io/tools/"
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
BJT = datetime.timezone(datetime.timedelta(hours=8))

FEAT_NAMES = [
    "pre_vol5_20", "pre_vol10_60", "pre_ret60", "pre_amihud20",
    "pre_gk20", "pre_hist_ern_move", "pre_boll_bw", "pre_atr_rat",
    "pre_rv5_20", "pre_rv60", "pre_iv30", "pre_vrp", "pre_iv_chg4w", "pre_iv_pct1y",
    "lag_r1w", "eeo_tp_upside", "eeo_tp_rev1m", "eeo_buy_rat", "eeo_fwd_pe",
    "opt_sk", "opt_pcr", "opt_pcr_chg1m",
    "fa_roe_chg", "si_short_pct", "si_rz_pct", "pre_max_ret20", "pre_hi250_prox",
]

# Economic-prior allowed sign map for sign-constrained Ridge shrinkage (prevents regime-flipping noise!)
DIR_ALLOWED_SIGNS = {
    0: -1.0,   # vol5_20 (short-term crowding -> sell-the-news)
    1: -1.0,   # vol10_60
    2: -1.0,   # ret60 (3M runup)
    3: +1.0,   # amihud20 (clean chip)
    8: -1.0,   # rv5_20 (short-term vol spike)
    11: -1.0,  # vrp (expensive options event premium)
    14: -1.0,  # lag_r1w (prior quarter reaction mean-reversion)
    15: +1.0,  # eeo_tp_upside (valuation cushion)
    16: -1.0,  # eeo_tp_rev1m (last-minute target hike raises bar)
    17: +1.0,  # eeo_buy_rat (consensus quality)
    19: +1.0,  # opt_sk (defensive skew)
    20: -1.0,  # opt_pcr
    22: +1.0,  # fa_roe_chg (ROE QoQ expansion)
}

VOL_ALLOWED_SIGNS = {
    0: +1.0, 1: +1.0, 4: +1.0, 5: +1.0, 6: +1.0, 7: +1.0,
    8: +1.0, 9: +1.0, 10: +1.0, 11: +1.0, 12: +1.0, 13: +1.0,
    17: -1.0, 18: +1.0, 20: -1.0, 21: +1.0,
    23: +1.0, 24: +1.0, 25: +1.0, 26: -1.0,
}

# Horizon-specific active feature masks (drop stale ultra-short features at D-15 / D-30!)
HORIZON_CONFIGS = [
    {"key": "d0",  "lead": 0,  "max_days": 3,   "label": "D-0..3 临门冲刺模型",
     "dir1_idx": [0, 1, 2, 3, 8, 11, 22],
     "dir5_idx": [0, 1, 2, 3, 8, 11, 14, 15, 16, 17, 19, 20, 22]},
    {"key": "d5",  "lead": 5,  "max_days": 10,  "label": "D-4..10 考前1周模型",
     "dir1_idx": [1, 2, 3, 8, 11, 14, 17, 19, 22],
     "dir5_idx": [1, 2, 3, 11, 14, 15, 16, 17, 19, 20, 22]},
    {"key": "d15", "lead": 15, "max_days": 22,  "label": "D-11..22 考前3周模型",
     "dir1_idx": [1, 3, 11, 14, 15, 16, 17, 19, 22],
     "dir5_idx": [1, 2, 3, 14, 15, 16, 17, 19, 20, 22]},
    {"key": "d30", "lead": 30, "max_days": 999, "label": "D-23+ 远期1–2月结构模型",
     "dir1_idx": [2, 3, 14, 15, 16, 17, 19, 20, 22],
     "dir5_idx": [2, 3, 14, 15, 16, 17, 19, 20, 22]},
]


def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


def parse_dt(s):
    return datetime.date(int(s[:4]), int(s[5:7]), int(s[8:10]))


def q_key(s):
    s = str(s or "").replace(":", "-")
    if "-Q" in s:
        p = s.split("-Q")
        if p[0].isdigit() and p[1][:1].isdigit():
            return int(p[0]) * 10 + int(p[1][:1])
    return 0


def q_end_dt(qk):
    yr, q = qk // 10, qk % 10
    md = {1: (3, 31), 2: (6, 30), 3: (9, 30), 4: (12, 31)}.get(q, (12, 31))
    return datetime.date(yr, md[0], md[1])


def spearman(x, y):
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    m = np.isfinite(x) & np.isfinite(y)
    if m.sum() < 15:
        return float("nan")
    x, y = x[m], y[m]
    rx = np.argsort(np.argsort(x)).astype(float)
    ry = np.argsort(np.argsort(y)).astype(float)
    rx -= rx.mean()
    ry -= ry.mean()
    denom = math.sqrt(float((rx * rx).sum() * (ry * ry).sum()))
    return float((rx * ry).sum() / denom) if denom > 1e-12 else 0.0


def fetch_cached(rel_path, local_name, binary=False):
    os.makedirs(CACHE_DIR, exist_ok=True)
    # Check local /tmp/wb_tools first if present, else /tmp/ern_cache, else download
    wb_tools_p = os.path.join("/tmp/wb_tools", rel_path)
    if os.path.exists(wb_tools_p):
        p = wb_tools_p
    else:
        p = os.path.join(CACHE_DIR, local_name)
        if not os.path.exists(p):
            req = urllib.request.Request(TOOLS_BASE + rel_path, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=25) as r:
                raw = r.read()
            with open(p, "wb") as f:
                f.write(raw)
    if binary:
        return np.fromfile(p, dtype=np.float32)
    with open(p, "r", encoding="utf-8") as f:
        return json.load(f)


def load_all_sources():
    daily_all = {m: json.load(open(os.path.join(REPO_ROOT, "data", f"daily_{m}.json"), encoding="utf-8")).get("stocks", {}) for m in ("US", "HK", "A")}
    ern_all = {m: fetch_cached(f"ern/data/ern_{m}.json", f"ern_{m}.json") for m in ("US", "HK", "A")}
    eeo_all = {m: fetch_cached(f"eeo/data/eeo_{m}.json", f"eeo_{m}.json") for m in ("US", "HK", "A")}
    si_all = {m: fetch_cached(f"si/data/si_hist_{m}.json", f"si_hist_{m}.json") for m in ("US", "HK", "A")}
    fa_all = {m: fetch_cached(f"fa/data/fa_{m}.json", f"fa_{m}.json") for m in ("US", "HK", "A")}
    ov_hist = {m: fetch_cached(f"ovdv/data/ovdv_hist_{m}.json", f"ovdv_hist_{m}.json") for m in ("US", "HK")}
    iv_meta = fetch_cached("hvg/data/hvg_iv_meta.json", "hvg_iv_meta.json")
    hs_dates = fetch_cached("hs/data/hs_meta.json", "hs_meta.json").get("dates", [])
    iv_arr = fetch_cached("hvg/data/hvg_iv.bin", "hvg_iv.bin", binary=True).reshape(iv_meta["n_stocks"], iv_meta["n_dates"])
    return daily_all, ern_all, eeo_all, si_all, fa_all, ov_hist, iv_meta, hs_dates, iv_arr


def extract_horizon_rows(sources, lead_days):
    daily_all, ern_all, eeo_all, si_all, fa_all, ov_hist, iv_meta, hs_dates, iv_arr = sources
    iv_by_code = iv_meta["by_code"]
    ln2c = 2.0 * math.log(2.0) - 1.0
    rows = []
    for mkt in ("US", "HK", "A"):
        stocks = daily_all[mkt]
        ern = ern_all[mkt]
        si_lag = {"US": 12, "HK": 8, "A": 2}[mkt]
        for code, evs in ern.items():
            st = stocks.get(code)
            if not st or not evs:
                continue
            dts, o, h, l, c, v = st["d"], st["o"], st["h"], st["l"], st["c"], st["v"]
            n = len(dts)
            if n < 150:
                continue
            evs_sorted = sorted([x for x in evs if x and x.get("d")], key=lambda x: x["d"])
            q_ann_dt = {q_key(x.get("p")): parse_dt(str(x["d"])[:10]) for x in evs_sorted if q_key(x.get("p"))}
            prev_abs5, prev_r1ws = [], []
            for e in evs_sorted:
                ed = str(e["d"])[:10]
                yr = int(ed[:4]) if ed[:4].isdigit() else 0
                lo_i, hi_i = 0, n - 1
                while lo_i < hi_i:
                    mid = (lo_i + hi_i) >> 1
                    if dts[mid] < ed:
                        lo_i = mid + 1
                    else:
                        hi_i = mid
                idx = lo_i
                if dts[idx] < ed:
                    continue
                tm = str(e.get("t") or e.get("tm") or "").strip()
                is_amc = (mkt == "US" and tm >= "16:00") or (mkt in ("HK", "A") and tm >= "15:00")
                t0 = idx if (dts[idx] == ed and is_amc) else (idx - 1)
                obs = t0 - lead_days
                if obs >= 65 and t0 + 20 < n and c[t0] >= 1.0 and c[obs] >= 1.0 and v[obs] > 0:
                    r1d = (c[t0 + 1] / c[t0] - 1.0) * 100.0
                    r5d = (c[t0 + 5] / c[t0] - 1.0) * 100.0
                    if abs(r1d) <= 80 and abs(r5d) <= 150 and yr >= 2022:
                        obs_dt = dts[obs]
                        obs_date = parse_dt(obs_dt)
                        c0 = c[obs]
                        dr = [(c[k] / c[k - 1] - 1.0) for k in range(obs - 59, obs + 1) if c[k - 1] > 0]
                        rv5 = math.sqrt(sum(x * x for x in dr[-5:]) / 5.0 * 252.0) * 100.0
                        rv20 = math.sqrt(sum(x * x for x in dr[-20:]) / 20.0 * 252.0) * 100.0
                        rv60 = math.sqrt(sum(x * x for x in dr) / len(dr) * 252.0) * 100.0
                        rv5_20 = clamp(rv5 / max(5.0, rv20), 0.3, 2.5)
                        gk_s = sum(max(0.0, 0.5 * math.log(h[k] / l[k]) ** 2 - ln2c * math.log(c[k] / o[k]) ** 2) for k in range(obs - 19, obs + 1) if o[k] > 0 and l[k] > 0 and h[k] >= l[k] and c[k] > 0)
                        gk20 = clamp(math.sqrt(gk_s / 20.0) * 100.0, 0.3, 12.0)
                        v5 = sum(max(0.0, v[k]) for k in range(obs - 4, obs + 1)) / 5.0
                        v20 = sum(max(0.0, v[k]) for k in range(obs - 19, obs + 1)) / 20.0
                        v10 = sum(max(0.0, v[k]) for k in range(obs - 9, obs + 1)) / 10.0
                        v60 = sum(max(0.0, v[k]) for k in range(obs - 59, obs + 1)) / 60.0
                        vol5_20 = clamp(math.log((v5 + 1.0) / (v20 + 1.0)), -1.5, 1.5)
                        vol10_60 = clamp(math.log((v10 + 1.0) / (v60 + 1.0)), -1.5, 1.5)
                        ret60 = clamp((c0 / c[obs - 60] - 1.0) * 100.0, -60.0, 100.0) if c[obs - 60] > 0 else 0.0
                        ami = clamp(math.log(1.0 + (sum(abs(c[k] / c[k - 1] - 1.0) / max(1e-3, c[k] * max(0.0, v[k])) for k in range(obs - 19, obs + 1)) / 20.0) * 1e9), 0.0, 10.0)
                        w20 = c[obs - 19 : obs + 1]
                        m20 = sum(w20) / 20.0
                        bw20 = clamp(4.0 * math.sqrt(sum((x - m20) ** 2 for x in w20) / 20.0) / m20 * 100.0, 2.0, 60.0)
                        trs = [max(h[k] - l[k], abs(h[k] - c[k - 1]), abs(l[k] - c[k - 1])) for k in range(obs - 59, obs + 1)]
                        atr_rat = clamp((sum(trs[-14:]) / 14.0) / max(1e-8, sum(trs) / 60.0), 0.4, 2.2)
                        hist_move = clamp(sum(prev_abs5[-4:]) / len(prev_abs5[-4:]), 1.0, 25.0) if prev_abs5 else float("nan")
                        lag_r1w = clamp(prev_r1ws[-1], -30.0, 30.0) if prev_r1ws else float("nan")

                        iv30 = vrp = iv_chg4w = iv_pct1y = float("nan")
                        rec_iv = iv_by_code.get(code)
                        if rec_iv:
                            row_iv = iv_arr[rec_iv["i"]]
                            ii = -1
                            for j, d in enumerate(hs_dates):
                                if d < obs_dt:
                                    ii = j
                                else:
                                    break
                            if ii >= 0:
                                cur = ii
                                while cur >= max(0, ii - 2) and (not np.isfinite(row_iv[cur]) or row_iv[cur] <= 0):
                                    cur -= 1
                                if cur >= max(0, ii - 2) and np.isfinite(row_iv[cur]) and row_iv[cur] > 0:
                                    iv30 = clamp(float(row_iv[cur]), 10.0, 150.0)
                                    vrp = clamp(iv30 - rv20, -40.0, 60.0)
                                    if cur >= 4 and np.isfinite(row_iv[cur - 4]) and row_iv[cur - 4] > 0:
                                        iv_chg4w = clamp(iv30 - float(row_iv[cur - 4]), -30.0, 40.0)
                                    w52 = [float(x) for x in row_iv[max(0, cur - 51) : cur + 1] if np.isfinite(x) and x > 0]
                                    if len(w52) >= 12:
                                        iv_pct1y = sum(1 for x in w52 if x <= iv30) / len(w52) * 100.0

                        tp_upside = tp_rev1m = buy_rat = fwd_pe = float("nan")
                        rec_e = eeo_all[mkt].get(code)
                        if rec_e and rec_e.get("ym"):
                            ym0 = obs_dt[:7]
                            ei = -1
                            for j, ym in enumerate(rec_e["ym"]):
                                if ym < ym0:
                                    ei = j
                                else:
                                    break
                            if ei >= 1:
                                def ge(k, j):
                                    a = rec_e.get(k)
                                    return float(a[j]) if (a and 0 <= j < len(a) and a[j] is not None) else float("nan")
                                tp0, tp1, px0, b0, s0, pe0 = ge("tp", ei), ge("tp", ei - 1), ge("px", ei), ge("buy", ei), ge("sell", ei), ge("pe", ei)
                                if np.isfinite(tp0) and np.isfinite(px0) and px0 > 0:
                                    tp_upside = clamp((tp0 / px0 - 1.0) * 100.0, -50.0, 100.0)
                                if np.isfinite(tp0) and np.isfinite(tp1) and tp1 > 0:
                                    tp_rev1m = clamp((tp0 / tp1 - 1.0) * 100.0, -30.0, 30.0)
                                if np.isfinite(b0) and np.isfinite(s0):
                                    buy_rat = b0 / max(1.0, b0 + s0)
                                if np.isfinite(pe0) and pe0 > 0:
                                    fwd_pe = clamp(pe0, 3.0, 120.0)

                        opt_sk = opt_pcr = opt_pcr_chg1m = float("nan")
                        rec_o = ov_hist.get(mkt, {}).get(code)
                        if rec_o and rec_o.get("d"):
                            oi = -1
                            for j, d in enumerate(rec_o["d"]):
                                if d < obs_dt:
                                    oi = j
                                else:
                                    break
                            if oi >= 1:
                                def go(k, j):
                                    a = rec_o.get(k)
                                    return float(a[j]) if (a and 0 <= j < len(a) and a[j] is not None) else float("nan")
                                sk0, p0, p1 = go("sk", oi), go("pcr", oi), go("pcr", oi - 1)
                                if np.isfinite(sk0):
                                    opt_sk = clamp(sk0, -15.0, 25.0)
                                if np.isfinite(p0):
                                    opt_pcr = clamp(p0, 0.2, 2.5)
                                if np.isfinite(p0) and np.isfinite(p1):
                                    opt_pcr_chg1m = clamp(p0 - p1, -0.8, 0.8)

                        si0 = rz0 = float("nan")
                        rec_s = si_all[mkt].get(code)
                        if rec_s and rec_s.get("d"):
                            cut = (obs_date - datetime.timedelta(days=si_lag)).isoformat()
                            sii = -1
                            for j, d in enumerate(rec_s["d"]):
                                if d <= cut:
                                    sii = j
                            if sii >= 0:
                                a_si, a_rz = rec_s.get("si"), rec_s.get("rz")
                                if a_si and a_si[sii] is not None:
                                    si0 = clamp(float(a_si[sii]), 0.0, 25.0)
                                if a_rz and a_rz[sii] is not None:
                                    rz0 = clamp(float(a_rz[sii]), 0.0, 15.0)

                        roe_chg = float("nan")
                        rec_f = fa_all[mkt].get(code)
                        ck = q_key(e.get("p"))
                        if rec_f and rec_f.get("q") and ck:
                            fi = -1
                            for j, q in enumerate(rec_f["q"]):
                                qk = q_key(q)
                                if qk < ck:
                                    ann = q_ann_dt.get(qk)
                                    if (ann is not None and ann < obs_date) or (ann is None and q_end_dt(qk) + datetime.timedelta(days=60) <= obs_date):
                                        fi = j
                            if fi >= 1:
                                a_r = rec_f.get("roe")
                                if a_r and a_r[fi] is not None and a_r[fi - 1] is not None:
                                    roe_chg = clamp(float(a_r[fi]) - float(a_r[fi - 1]), -15.0, 15.0)

                        max_ret20 = clamp(max(dr[-20:]) * 100.0, 0.0, 25.0)
                        hi250 = max(h[max(0, obs - 249) : obs + 1])
                        hi250_prox = clamp(c0 / hi250, 0.3, 1.0) if hi250 > 0 else 0.85

                        rows.append({
                            "mkt": mkt, "yr": yr, "r1d": r1d, "r5d": r5d, "abs1d": abs(r1d), "abs5d": abs(r5d),
                            "f": [
                                vol5_20, vol10_60, ret60, ami, gk20, hist_move, bw20, atr_rat,
                                rv5_20, clamp(rv60, 8.0, 120.0), iv30, vrp, iv_chg4w, iv_pct1y, lag_r1w,
                                tp_upside, tp_rev1m, buy_rat, fwd_pe, opt_sk, opt_pcr, opt_pcr_chg1m,
                                roe_chg, si0, rz0, max_ret20, hi250_prox,
                            ],
                        })
                if t0 >= 65 and t0 + 20 < n and c[t0] >= 1.0:
                    prev_abs5.append(abs((c[t0 + 5] / c[t0] - 1.0) * 100.0))
                if e.get("r1w") is not None and np.isfinite(float(e["r1w"])):
                    prev_r1ws.append(float(e["r1w"]))
    return rows


INTER_SIGNS = [+1.0, -1.0, -1.0]  # [short_squeeze(si*roe), sell_news_trap(tp_rev+*vrp+), crowd_vol_trap(vol5+*rv5+)]

def fit_sign_constrained_ridge(is_rows, allowed_signs, active_idx, yk, mu, sd, lam=450.0, prior_blend=0.35, decay_hl=1.5, use_inter=False):
    """Time-decayed Sign-Constrained Ridge on rank-normalized target + optional 2-way economic interactions."""
    idx_list = [i for i in active_idx if i in allowed_signs]
    n_base = len(FEAT_NAMES)
    inter_s = INTER_SIGNS if use_inter else []
    n_cols = len(idx_list) + len(inter_s)
    if n_cols == 0:
        return [0.0] * (n_base + len(inter_s))
    X = np.zeros((len(is_rows), n_cols))
    y = np.array([r[yk] for r in is_rows], dtype=float)
    yr = np.argsort(np.argsort(y)).astype(float)
    yr = (yr - yr.mean()) / max(1e-6, yr.std())
    sw = np.ones(len(is_rows), dtype=float)
    if decay_hl is not None:
        max_yr = max(r["yr"] for r in is_rows)
        for ri, r in enumerate(is_rows):
            sw[ri] = math.pow(0.5, max(0.0, float(max_yr - r["yr"])) / decay_hl)
        sw /= sw.mean()
    need_z = set(idx_list + ([0, 8, 11, 16, 22, 23] if use_inter else []))
    for ri, r in enumerate(is_rows):
        zs = {fi: (clamp((r["f"][fi] - mu[fi]) / sd[fi], -3.5, 3.5) if np.isfinite(r["f"][fi]) else 0.0) for fi in need_z}
        for ci, fi in enumerate(idx_list):
            X[ri, ci] = zs[fi]
        if use_inter:
            X[ri, len(idx_list) + 0] = clamp(zs[23] * zs[22], -4.0, 4.0)
            X[ri, len(idx_list) + 1] = clamp(max(0.0, zs[16]) * max(0.0, zs[11]), 0.0, 6.0)
            X[ri, len(idx_list) + 2] = clamp(max(0.0, zs[0]) * max(0.0, zs[8]), 0.0, 6.0)
    wk = np.linalg.solve((X * sw[:, None]).T @ X + lam * np.eye(n_cols), (X * sw[:, None]).T @ yr)
    w_ridge = np.zeros(n_base + len(inter_s))
    w_prior = np.zeros(n_base + len(inter_s))
    for ci, fi in enumerate(idx_list):
        sgn = allowed_signs[fi]
        w_prior[fi] = sgn
        if wk[ci] * sgn > 0:
            w_ridge[fi] = float(wk[ci])
    for ii, sgn in enumerate(inter_s):
        ci = len(idx_list) + ii
        w_prior[n_base + ii] = 0.5 * sgn
        if wk[ci] * sgn > 0:
            w_ridge[n_base + ii] = float(wk[ci])
    if np.abs(w_ridge).sum() > 1e-8:
        w_ridge /= np.abs(w_ridge).sum()
    if np.abs(w_prior).sum() > 1e-8:
        w_prior /= np.abs(w_prior).sum()
    w = (1.0 - prior_blend) * w_ridge + prior_blend * w_prior
    if np.abs(w).sum() > 1e-8:
        w /= np.abs(w).sum()
    return [round(float(x), 4) for x in w]


def score_rows(rows, w, mu, sd):
    n_base = len(FEAT_NAMES)
    has_inter = len(w) > n_base
    out = []
    for r in rows:
        s = 0.0
        for i in range(n_base):
            if w[i] == 0.0 or not np.isfinite(r["f"][i]):
                continue
            s += w[i] * clamp((r["f"][i] - mu[i]) / sd[i], -3.5, 3.5)
        if has_inter:
            def gz(fi):
                v = r["f"][fi]
                return clamp((v - mu[fi]) / sd[fi], -3.5, 3.5) if np.isfinite(v) else 0.0
            s += w[n_base + 0] * clamp(gz(23) * gz(22), -4.0, 4.0)
            s += w[n_base + 1] * clamp(max(0.0, gz(16)) * max(0.0, gz(11)), 0.0, 6.0)
            s += w[n_base + 2] * clamp(max(0.0, gz(0)) * max(0.0, gz(8)), 0.0, 6.0)
        out.append(s)
    return out


def build_quintiles(rows, w, mu, sd, mode):
    scs = score_rows(rows, w, mu, sd)
    paired = sorted(zip(scs, rows), key=lambda x: x[0])
    n = len(paired)
    qs = []
    for q in range(1, 6):
        ch = paired[int((q - 1) * n / 5) : int(q * n / 5)]
        lo_s = round(ch[0][0], 4) if q > 1 else -99.0
        hi_s = round(ch[-1][0], 4) if q < 5 else 99.0
        if mode == "dir":
            qs.append({
                "q": q, "lo": lo_s, "hi": hi_s, "n": len(ch),
                "win_1d": round(100.0 * sum(1 for _, r in ch if r["r1d"] > 0) / len(ch), 1),
                "avg_1d": round(sum(r["r1d"] for _, r in ch) / len(ch), 2),
                "win_5d": round(100.0 * sum(1 for _, r in ch if r["r5d"] > 0) / len(ch), 1),
                "avg_5d": round(sum(r["r5d"] for _, r in ch) / len(ch), 2),
            })
        else:
            qs.append({
                "q": q, "lo": lo_s, "hi": hi_s, "n": len(ch),
                "avg_abs5d": round(sum(r["abs5d"] for _, r in ch) / len(ch), 2),
                "avg_abs1d": round(sum(r["abs1d"] for _, r in ch) / len(ch), 2),
                "big8_prob": round(100.0 * sum(1 for _, r in ch if r["abs5d"] >= 8.0) / len(ch), 1),
                "big12_prob": round(100.0 * sum(1 for _, r in ch if r["abs5d"] >= 12.0) / len(ch), 1),
            })
    return qs


def main():
    sources = load_all_sources()
    # Dynamic rolling split: OOS = latest year with >= 150 events, IS = all strictly prior years
    probe = extract_horizon_rows(sources, 0)
    yr_counts = {}
    for r in probe:
        yr_counts[r["yr"]] = yr_counts.get(r["yr"], 0) + 1
    valid_yrs = sorted(y for y, cnt in yr_counts.items() if cnt >= 150)
    oos_yr = valid_yrs[-1]
    is_yrs = [y for y in valid_yrs if y < oos_yr]

    horizons_out = {}
    vol_idx = sorted(VOL_ALLOWED_SIGNS.keys())
    print(f"Rolling Multi-Horizon Earnings Radar Builder | IS={is_yrs[0]}-{is_yrs[-1]} | OOS={oos_yr}")

    for cfg in HORIZON_CONFIGS:
        lead = cfg["lead"]
        rows = probe if lead == 0 else extract_horizon_rows(sources, lead)
        is_r = [r for r in rows if r["yr"] < oos_yr]
        oos_r = [r for r in rows if r["yr"] == oos_yr]
        mu = [round(float(np.nanmean([r["f"][i] for r in is_r])), 6) for i in range(len(FEAT_NAMES))]
        sd = [round(max(1e-6, float(np.nanstd([r["f"][i] for r in is_r]))), 6) for i in range(len(FEAT_NAMES))]

        use_inter = cfg["key"] in ("d0", "d5")
        w1 = fit_sign_constrained_ridge(is_r, DIR_ALLOWED_SIGNS, cfg["dir1_idx"], "r1d", mu, sd, lam=450.0, prior_blend=0.45, decay_hl=1.5, use_inter=use_inter)
        w5 = fit_sign_constrained_ridge(is_r, DIR_ALLOWED_SIGNS, cfg["dir5_idx"], "r5d", mu, sd, lam=450.0, prior_blend=0.40, decay_hl=1.5, use_inter=use_inter)
        wv = fit_sign_constrained_ridge(is_r, VOL_ALLOWED_SIGNS, vol_idx, "abs5d", mu, sd, lam=250.0, prior_blend=0.15, decay_hl=1.5, use_inter=False)

        ic1_is = round(spearman(score_rows(is_r, w1, mu, sd), [r["r1d"] for r in is_r]), 4)
        ic1_oos = round(spearman(score_rows(oos_r, w1, mu, sd), [r["r1d"] for r in oos_r]), 4)
        ic5_is = round(spearman(score_rows(is_r, w5, mu, sd), [r["r5d"] for r in is_r]), 4)
        ic5_oos = round(spearman(score_rows(oos_r, w5, mu, sd), [r["r5d"] for r in oos_r]), 4)
        icv_is = round(spearman(score_rows(is_r, wv, mu, sd), [r["abs5d"] for r in is_r]), 4)
        icv_oos = round(spearman(score_rows(oos_r, wv, mu, sd), [r["abs5d"] for r in oos_r]), 4)

        print(f"  [{cfg['key']:>3}] {cfg['label']:<18} | T+1 IS={ic1_is:+.4f} OOS={ic1_oos:+.4f} | T+5 IS={ic5_is:+.4f} OOS={ic5_oos:+.4f} | Vol IS={icv_is:+.4f} OOS={icv_oos:+.4f}")
        horizons_out[cfg["key"]] = {
            "lead_days": lead,
            "max_days": cfg["max_days"],
            "label": cfg["label"],
            "n_is": len(is_r),
            "n_oos": len(oos_r),
            "mu": mu,
            "sd": sd,
            "direction_1d": {
                "weights": w1, "is_ic": ic1_is, "oos_ic": ic1_oos,
                "oos_quintiles": build_quintiles(oos_r, w1, mu, sd, "dir"),
            },
            "direction_5d": {
                "weights": w5, "is_ic": ic5_is, "oos_ic": ic5_oos,
                "oos_quintiles": build_quintiles(oos_r, w5, mu, sd, "dir"),
            },
            "volatility_5d": {
                "weights": wv, "is_ic": icv_is, "oos_ic": icv_oos,
                "oos_quintiles": build_quintiles(oos_r, wv, mu, sd, "vol"),
            },
        }

    sm_path = os.path.join(REPO_ROOT, "data", "signal_models.json")
    with open(sm_path, "r", encoding="utf-8") as f:
        sm = json.load(f)
    now_iso = datetime.datetime.now(BJT).strftime("%Y-%m-%dT%H:%M:%S+08:00")
    out = {"updated_at": now_iso, "schema_version": "5.1.0"}
    for k, val in sm.items():
        if k not in ("updated_at", "schema_version"):
            out[k] = val
    out["earnings_radar"] = {
        "version": "5.1.0",
        "method": "Time-Decayed (HL=1.5y) Expanding-Window Multi-Horizon Sign-Constrained Ridge + 2-Way Interactions (D-0/D-5) & Smooth Interpolation",
        "train_years": f"{is_yrs[0]}-{is_yrs[-1]}",
        "oos_year": oos_yr,
        "pit_lag_policy": "SI: US-12d(FINRA)/HK-8d(SFC)/A-2d(T+1); FA: prior_q announced<obs or q_end+60d<=obs; Options IV/OVDV: d<obs; EEO: ym<obs_YYYY-MM",
        "features": FEAT_NAMES,
        "horizons": horizons_out,
    }
    with open(sm_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"Wrote data/signal_models.json (schema_version=5.1.0), size={os.path.getsize(sm_path)} bytes")


if __name__ == "__main__":
    main()
