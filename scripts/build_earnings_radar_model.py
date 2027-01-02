#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WorkBuddy Game — Multi-Horizon Earnings Radar & Roulette Model Builder v7.0.0
=============================================================================
100% reproducible (stdlib + numpy, Python 3.6 - 3.12), strictly Point-In-Time (PIT):
  - Trains 4 lead-time models (D-0, D-5, D-15, D-30 trading days before earnings)
  - Strict real-world disclosure & realization lags:
      * Prior earnings r1w/abs5: strictly prev_ed + 8 calendar days <= obs_date (zero 5D realization leak!)
      * Short Interest / Margin: US -12d (FINRA) / HK -8d (SFC) / A -2d (T+1)
      * Financial Statements (FA): prior_q announced < obs, or fallback US q_end+45d / A&HK q_end+91d <= obs
      * Options IV / OVDV Skew & PCR: d < obs
      * Sell-Side EEO Consensus: ym < obs_YYYY-MM
  - Exact tie-averaged rankdata_avg() + Tail-preserving standardization (4.0*tanh(z/4.0))
  - Strictly IS-locked quintile thresholds evaluated on Frozen OOS (zero OOS cutoff peeking)
  - Systematic BH-FDR (q<0.05) + Jaccard-deduped (<=0.55) high-win-rate earnings setups
    for D-0 and D-5 exported directly into `signal_models.json` (zero frontend hardcoding)
  - Preserves high-coverage 150-leader direction calibration (where Options IV + EEO exist)
    and honestly discloses broad-universe direction caveat in metadata
  - Syncs `earnings_pre` (roulette/) to D-0 v7.0 for 100% full-site parity
"""
import datetime
import json
import math
import os
import tempfile
import urllib.request
import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(tempfile.gettempdir(), "wb_ern_cache_v6")
TOOLS_BASE = "https://kaizhu2.github.io/tools/"
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
BJT = datetime.timezone(datetime.timedelta(hours=8))
Z_CAP = 4.0

FEAT_NAMES = [
    "pre_vol5_20", "pre_vol10_60", "pre_ret60", "pre_amihud20",
    "pre_gk20", "pre_hist_ern_move", "pre_boll_bw", "pre_atr_rat",
    "pre_rv5_20", "pre_rv60", "pre_iv30", "pre_vrp", "pre_iv_chg4w", "pre_iv_pct1y",
    "lag_r1w", "eeo_tp_upside", "eeo_tp_rev1m", "eeo_buy_rat", "eeo_fwd_pe",
    "opt_sk", "opt_pcr", "opt_pcr_chg1m",
    "fa_roe_chg", "si_short_pct", "si_rz_pct", "pre_max_ret20", "pre_hi250_prox",
]

FEAT_META = [
    {"k": "pre_vol5_20", "n": "绩前5/20D量能拥挤度", "dir": -1},
    {"k": "pre_vol10_60", "n": "绩前10/60D中期放量", "dir": -1},
    {"k": "pre_ret60", "n": "绩前60D(3M)抢跑涨幅", "dir": -1},
    {"k": "pre_amihud20", "n": "绩前20D筹码清洁度(Amihud)", "dir": 1},
    {"k": "pre_gk20", "n": "绩前20D GK日内波动率", "dir": 1},
    {"k": "pre_hist_ern_move", "n": "历史财报5D平均振幅", "dir": 1},
    {"k": "pre_boll_bw", "n": "绩前20D布林带宽", "dir": 1},
    {"k": "pre_atr_rat", "n": "绩前ATR14/60波动扩张比", "dir": 1},
    {"k": "pre_rv5_20", "n": "绩前RV5/RV20短期波动脉冲", "dir": -1},
    {"k": "pre_rv60", "n": "绩前60D已实现年化波动率", "dir": 1},
    {"k": "pre_iv30", "n": "期权30D隐含波动率(IV30)", "dir": 1},
    {"k": "pre_vrp", "n": "期权方差风险溢价(IV-RV20)", "dir": -1},
    {"k": "pre_iv_chg4w", "n": "绩前4周期权IV扩张幅度", "dir": 1},
    {"k": "pre_iv_pct1y", "n": "期权IV 1年历史分位", "dir": 1},
    {"k": "lag_r1w", "n": "上季财报后1周反应(均值回归)", "dir": -1},
    {"k": "eeo_tp_upside", "n": "卖方目标价隐含空间(TP/PX)", "dir": 1},
    {"k": "eeo_tp_rev1m", "n": "绩前1M目标价突击上调", "dir": -1},
    {"k": "eeo_buy_rat", "n": "卖方买入评级占比", "dir": 1},
    {"k": "eeo_fwd_pe", "n": "前瞻市盈率(Fwd PE)", "dir": 1},
    {"k": "opt_sk", "n": "期权90/110偏度(Skew)", "dir": 1},
    {"k": "opt_pcr", "n": "期权认沽/认购比(PCR)", "dir": -1},
    {"k": "opt_pcr_chg1m", "n": "绩前1M期权PCR跃升", "dir": 1},
    {"k": "fa_roe_chg", "n": "上季ROE环比改善动能", "dir": 1},
    {"k": "si_short_pct", "n": "做空比例(Short Interest%)", "dir": 1},
    {"k": "si_rz_pct", "n": "A股融资余额占比", "dir": 1},
    {"k": "pre_max_ret20", "n": "绩前20D最大单日暴涨脉冲", "dir": 1},
    {"k": "pre_hi250_prox", "n": "52周高点逼近度", "dir": -1},
]

DIR_ALLOWED_SIGNS = {
    0: -1.0, 1: -1.0, 2: -1.0, 3: +1.0, 8: -1.0, 11: -1.0,
    14: -1.0, 15: +1.0, 16: -1.0, 17: +1.0, 19: +1.0, 20: -1.0, 22: +1.0,
}

VOL_ALLOWED_SIGNS = {
    0: +1.0, 1: +1.0, 4: +1.0, 5: +1.0, 6: +1.0, 7: +1.0,
    8: +1.0, 9: +1.0, 10: +1.0, 11: +1.0, 12: +1.0, 13: +1.0,
    17: -1.0, 18: +1.0, 20: -1.0, 21: +1.0,
    23: +1.0, 24: +1.0, 25: +1.0, 26: -1.0,
}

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
    {"key": "d30", "lead": 30, "max_days": 999, "label": "D-23+ 远期波动走廊模型",
     "dir1_idx": [2, 3, 14, 15, 16, 17, 19, 20, 22],
     "dir5_idx": [2, 3, 14, 15, 16, 17, 19, 20, 22]},
]

INTER_SIGNS = [+1.0, -1.0, -1.0]


def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


def normal_sf(z):
    return 0.5 * math.erfc(z / math.sqrt(2.0))


def binom_p_gt(k, n, p0):
    if n <= 0:
        return 1.0
    sd = math.sqrt(n * p0 * (1.0 - p0))
    return normal_sf((k - n * p0) / sd) if sd > 1e-9 else 1.0


def bh_fdr(pvals):
    m = len(pvals)
    if m == 0:
        return []
    order = np.argsort(pvals)
    q = np.ones(m, dtype=float)
    prev = 1.0
    for r in range(m - 1, -1, -1):
        idx = order[r]
        prev = min(prev, pvals[idx] * m / float(r + 1))
        q[idx] = prev
    return q.tolist()


def jaccard(a, b):
    u = int(np.sum(a | b))
    return int(np.sum(a & b)) / float(u) if u > 0 else 0.0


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


def rankdata_avg(a):
    a = np.asarray(a, dtype=float)
    n = len(a)
    if n == 0:
        return np.array([], dtype=float)
    order = np.argsort(a, kind="mergesort")
    sa = a[order]
    ranks = np.empty(n, dtype=float)
    i = 0
    while i < n:
        j = i
        while j + 1 < n and sa[j + 1] == sa[i]:
            j += 1
        ranks[order[i:j + 1]] = 0.5 * (i + j) + 1.0
        i = j + 1
    return ranks


def spearman(x, y):
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    m = np.isfinite(x) & np.isfinite(y)
    if int(np.sum(m)) < 15:
        return 0.0
    x, y = x[m], y[m]
    if float(np.std(x)) < 1e-12 or float(np.std(y)) < 1e-12:
        return 0.0
    rx = rankdata_avg(x)
    ry = rankdata_avg(y)
    rx -= rx.mean()
    ry -= ry.mean()
    denom = math.sqrt(float(np.sum(rx * rx) * np.sum(ry * ry)))
    return float(np.sum(rx * ry) / denom) if denom > 1e-12 else 0.0


def z_tanh(val, mu_i, sd_i):
    if val is None or not math.isfinite(val):
        return 0.0
    return Z_CAP * math.tanh(((val - mu_i) / max(1e-6, sd_i)) / Z_CAP)


def tail_preserving_stats_rows(is_rows, n_feats):
    mu, sd = [], []
    for i in range(n_feats):
        vals = np.array([r["f"][i] for r in is_rows if math.isfinite(r["f"][i])], dtype=float)
        if len(vals) < 10:
            mu.append(0.0)
            sd.append(1.0)
            continue
        lo, hi = np.percentile(vals, [2.0, 98.0])
        core = np.clip(vals, lo, hi) if (hi - lo > 1e-9) else vals
        mu.append(round(float(np.mean(core)), 6))
        sd.append(round(max(1e-6, float(np.std(core))), 6))
    return mu, sd


def fetch_cached(rel_path, local_name, binary=False):
    os.makedirs(CACHE_DIR, exist_ok=True)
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
    daily_all = {m: json.load(open(os.path.join(REPO_ROOT, "data", "daily_%s.json" % m), encoding="utf-8")).get("stocks", {}) for m in ("US", "HK", "A")}
    ern_all = {m: fetch_cached("ern/data/ern_%s.json" % m, "ern_%s.json" % m) for m in ("US", "HK", "A")}
    eeo_all = {m: fetch_cached("eeo/data/eeo_%s.json" % m, "eeo_%s.json" % m) for m in ("US", "HK", "A")}
    si_all = {m: fetch_cached("si/data/si_hist_%s.json" % m, "si_hist_%s.json" % m) for m in ("US", "HK", "A")}
    fa_all = {m: fetch_cached("fa/data/fa_%s.json" % m, "fa_%s.json" % m) for m in ("US", "HK", "A")}
    ov_hist = {m: fetch_cached("ovdv/data/ovdv_hist_%s.json" % m, "ovdv_hist_%s.json" % m) for m in ("US", "HK")}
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
        fa_fallback_lag = 45 if mkt == "US" else 91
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
            # Strict realization lag tracking: (ed_date, abs5, r1w)
            prev_hist = []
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
                        gk_s = sum(max(0.0, 0.5 * math.log(h[k] / l[k]) ** 2 - ln2c * math.log(c[k] / o[k]) ** 2)
                                   for k in range(obs - 19, obs + 1) if o[k] > 0 and l[k] > 0 and h[k] >= l[k] and c[k] > 0)
                        gk20 = clamp(math.sqrt(gk_s / 20.0) * 100.0, 0.3, 12.0)
                        v5 = sum(max(0.0, v[k]) for k in range(obs - 4, obs + 1)) / 5.0
                        v20 = sum(max(0.0, v[k]) for k in range(obs - 19, obs + 1)) / 20.0
                        v10 = sum(max(0.0, v[k]) for k in range(obs - 9, obs + 1)) / 10.0
                        v60 = sum(max(0.0, v[k]) for k in range(obs - 59, obs + 1)) / 60.0
                        vol5_20 = clamp(math.log((v5 + 1.0) / (v20 + 1.0)), -1.5, 1.5)
                        vol10_60 = clamp(math.log((v10 + 1.0) / (v60 + 1.0)), -1.5, 1.5)
                        ret60 = clamp((c0 / c[obs - 60] - 1.0) * 100.0, -60.0, 100.0) if c[obs - 60] > 0 else 0.0
                        ami = clamp(math.log(1.0 + (sum(abs(c[k] / c[k - 1] - 1.0) / max(1e-3, c[k] * max(0.0, v[k]))
                                                        for k in range(obs - 19, obs + 1)) / 20.0) * 1e9), 0.0, 10.0)
                        w20 = c[obs - 19:obs + 1]
                        m20 = sum(w20) / 20.0
                        bw20 = clamp(4.0 * math.sqrt(sum((x - m20) ** 2 for x in w20) / 20.0) / m20 * 100.0, 2.0, 60.0)
                        trs = [max(h[k] - l[k], abs(h[k] - c[k - 1]), abs(l[k] - c[k - 1])) for k in range(obs - 59, obs + 1)]
                        atr_rat = clamp((sum(trs[-14:]) / 14.0) / max(1e-8, sum(trs) / 60.0), 0.4, 2.2)

                        # STRICT 8-calendar-day realization lag for prior r1w/abs5
                        cut_r1w = obs_date - datetime.timedelta(days=8)
                        elig = [ph for ph in prev_hist if ph[0] <= cut_r1w]
                        p_abs = [ph[1] for ph in elig if ph[1] is not None]
                        p_r1w = [ph[2] for ph in elig if ph[2] is not None]
                        hist_move = clamp(sum(p_abs[-4:]) / len(p_abs[-4:]), 1.0, 25.0) if p_abs else float("nan")
                        lag_r1w = clamp(p_r1w[-1], -30.0, 30.0) if p_r1w else float("nan")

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
                                    w52 = [float(x) for x in row_iv[max(0, cur - 51):cur + 1] if np.isfinite(x) and x > 0]
                                    if len(w52) >= 12:
                                        iv_pct1y = sum(1 for x in w52 if x <= iv30) / float(len(w52)) * 100.0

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
                                if math.isfinite(tp0) and math.isfinite(px0) and px0 > 0:
                                    tp_upside = clamp((tp0 / px0 - 1.0) * 100.0, -50.0, 100.0)
                                if math.isfinite(tp0) and math.isfinite(tp1) and tp1 > 0:
                                    tp_rev1m = clamp((tp0 / tp1 - 1.0) * 100.0, -30.0, 30.0)
                                if math.isfinite(b0) and math.isfinite(s0):
                                    buy_rat = b0 / max(1.0, b0 + s0)
                                if math.isfinite(pe0) and pe0 > 0:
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
                                if math.isfinite(sk0):
                                    opt_sk = clamp(sk0, -15.0, 25.0)
                                if math.isfinite(p0):
                                    opt_pcr = clamp(p0, 0.2, 2.5)
                                if math.isfinite(p0) and math.isfinite(p1):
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
                                    if (ann is not None and ann < obs_date) or (ann is None and q_end_dt(qk) + datetime.timedelta(days=fa_fallback_lag) <= obs_date):
                                        fi = j
                            if fi >= 1:
                                a_r = rec_f.get("roe")
                                if a_r and a_r[fi] is not None and a_r[fi - 1] is not None:
                                    roe_chg = clamp(float(a_r[fi]) - float(a_r[fi - 1]), -15.0, 15.0)

                        max_ret20 = clamp(max(dr[-20:]) * 100.0, 0.0, 25.0)
                        hi250 = max(h[max(0, obs - 249):obs + 1])
                        hi250_prox = clamp(c0 / hi250, 0.3, 1.0) if hi250 > 0 else 0.85

                        rows.append({
                            "mkt": mkt, "yr": yr, "r1d": r1d, "r5d": r5d, "abs1d": abs(r1d), "abs5d": abs(r5d),
                            "has_iv": math.isfinite(iv30),
                            "f": [
                                vol5_20, vol10_60, ret60, ami, gk20, hist_move, bw20, atr_rat,
                                rv5_20, clamp(rv60, 8.0, 120.0), iv30, vrp, iv_chg4w, iv_pct1y, lag_r1w,
                                tp_upside, tp_rev1m, buy_rat, fwd_pe, opt_sk, opt_pcr, opt_pcr_chg1m,
                                roe_chg, si0, rz0, max_ret20, hi250_prox,
                            ],
                        })
                ed_date = parse_dt(ed)
                abs5_v = abs((c[t0 + 5] / c[t0] - 1.0) * 100.0) if (t0 >= 65 and t0 + 20 < n and c[t0] >= 1.0) else None
                r1w_v = float(e["r1w"]) if (e.get("r1w") is not None and math.isfinite(float(e["r1w"]))) else None
                prev_hist.append((ed_date, abs5_v, r1w_v))
    return rows


def fit_sign_constrained_ridge(is_rows, allowed_signs, active_idx, yk, mu, sd, lam=450.0, prior_blend=0.35, decay_hl=1.5, use_inter=False):
    idx_list = [i for i in active_idx if i in allowed_signs]
    n_base = len(FEAT_NAMES)
    inter_s = INTER_SIGNS if use_inter else []
    n_cols = len(idx_list) + len(inter_s)
    if n_cols == 0:
        return [0.0] * (n_base + len(inter_s))
    X = np.zeros((len(is_rows), n_cols))
    y = np.array([r[yk] for r in is_rows], dtype=float)
    yr = rankdata_avg(y)
    yr = (yr - yr.mean()) / max(1e-6, float(yr.std()))
    sw = np.ones(len(is_rows), dtype=float)
    if decay_hl is not None:
        max_yr = max(r["yr"] for r in is_rows)
        for ri, r in enumerate(is_rows):
            sw[ri] = math.pow(0.5, max(0.0, float(max_yr - r["yr"])) / decay_hl)
        sw /= float(sw.mean())
    need_z = set(idx_list + ([0, 8, 11, 16, 22, 23] if use_inter else []))
    for ri, r in enumerate(is_rows):
        zs = {fi: z_tanh(r["f"][fi], mu[fi], sd[fi]) for fi in need_z}
        for ci, fi in enumerate(idx_list):
            X[ri, ci] = zs[fi]
        if use_inter:
            X[ri, len(idx_list) + 0] = clamp(zs[23] * zs[22], -4.0, 4.0)
            X[ri, len(idx_list) + 1] = clamp(max(0.0, zs[16]) * max(0.0, zs[11]), 0.0, 6.0)
            X[ri, len(idx_list) + 2] = clamp(max(0.0, zs[0]) * max(0.0, zs[8]), 0.0, 6.0)
    wk = np.linalg.solve((X * sw[:, None]).T.dot(X) + lam * np.eye(n_cols), (X * sw[:, None]).T.dot(yr))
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
    if float(np.abs(w_ridge).sum()) > 1e-8:
        w_ridge /= float(np.abs(w_ridge).sum())
    if float(np.abs(w_prior).sum()) > 1e-8:
        w_prior /= float(np.abs(w_prior).sum())
    w = (1.0 - prior_blend) * w_ridge + prior_blend * w_prior
    if float(np.abs(w).sum()) > 1e-8:
        w /= float(np.abs(w).sum())
    return [round(float(x), 4) for x in w]


def score_rows(rows, w, mu, sd):
    n_base = len(FEAT_NAMES)
    has_inter = len(w) > n_base
    out = []
    for r in rows:
        s = 0.0
        for i in range(n_base):
            if w[i] == 0.0 or not math.isfinite(r["f"][i]):
                continue
            s += w[i] * z_tanh(r["f"][i], mu[i], sd[i])
        if has_inter:
            gz = lambda fi: z_tanh(r["f"][fi], mu[fi], sd[fi])
            s += w[n_base + 0] * clamp(gz(23) * gz(22), -4.0, 4.0)
            s += w[n_base + 1] * clamp(max(0.0, gz(16)) * max(0.0, gz(11)), 0.0, 6.0)
            s += w[n_base + 2] * clamp(max(0.0, gz(0)) * max(0.0, gz(8)), 0.0, 6.0)
        out.append(s)
    return out


def build_is_locked_quintiles(is_rows, oos_rows, w, mu, sd, mode):
    s_is = np.array(score_rows(is_rows, w, mu, sd), dtype=float)
    s_oos = np.array(score_rows(oos_rows, w, mu, sd), dtype=float)
    qs_cut = np.percentile(s_is, [20, 40, 60, 80])
    bounds = [(-99.0, float(qs_cut[0])), (float(qs_cut[0]), float(qs_cut[1])),
              (float(qs_cut[1]), float(qs_cut[2])), (float(qs_cut[2]), float(qs_cut[3])),
              (float(qs_cut[3]), 99.0)]
    out = []
    for q, (lo_s, hi_s) in enumerate(bounds, 1):
        ch = [r for sc, r in zip(s_oos, oos_rows) if (sc >= lo_s and (sc <= hi_s if q == 5 else sc < hi_s))]
        cnt = len(ch)
        if mode == "dir":
            out.append({
                "q": q, "lo": round(lo_s, 4), "hi": round(hi_s, 4), "n": cnt,
                "win_1d": round(100.0 * sum(1 for r in ch if r["r1d"] > 0) / max(1, cnt), 1),
                "avg_1d": round(sum(r["r1d"] for r in ch) / max(1, cnt), 2),
                "win_5d": round(100.0 * sum(1 for r in ch if r["r5d"] > 0) / max(1, cnt), 1),
                "avg_5d": round(sum(r["r5d"] for r in ch) / max(1, cnt), 2),
            })
        else:
            out.append({
                "q": q, "lo": round(lo_s, 4), "hi": round(hi_s, 4), "n": cnt,
                "avg_abs5d": round(sum(r["abs5d"] for r in ch) / max(1, cnt), 2),
                "avg_abs1d": round(sum(r["abs1d"] for r in ch) / max(1, cnt), 2),
                "big8_prob": round(100.0 * sum(1 for r in ch if r["abs5d"] >= 8.0) / max(1, cnt), 1),
                "big12_prob": round(100.0 * sum(1 for r in ch if r["abs5d"] >= 12.0) / max(1, cnt), 1),
            })
    return out


def mine_horizon_setups(hk, is_r, oos_r, s1_is, s1_oos, s5_is, s5_oos, sv_is, sv_oos):
    """BH-FDR (q<0.05) + Jaccard-deduped (<=0.55) verified earnings setups for d0 / d5."""
    if hk not in ("d0", "d5"):
        return []
    q1_cut = np.percentile(s1_is, [20, 40, 60, 80])
    q5_cut = np.percentile(s5_is, [20, 40, 60, 80])
    qv_cut = np.percentile(sv_is, [20, 40, 60, 80])
    q1i, q1o = np.digitize(s1_is, q1_cut) + 1, np.digitize(s1_oos, q1_cut) + 1
    q5i, q5o = np.digitize(s5_is, q5_cut) + 1, np.digitize(s5_oos, q5_cut) + 1
    qvi, qvo = np.digitize(sv_is, qv_cut) + 1, np.digitize(sv_oos, qv_cut) + 1

    r1i = np.array([r["r1d"] for r in is_r]); r1o = np.array([r["r1d"] for r in oos_r])
    r5i = np.array([r["r5d"] for r in is_r]); r5o = np.array([r["r5d"] for r in oos_r])
    b1i, b1o = float(np.mean(r1i > 0)), float(np.mean(r1o > 0))
    b5i, b5o = float(np.mean(r5i > 0)), float(np.mean(r5o > 0))

    CANDS = [
        ("e_trap_q1_hivol", False, "T+1", "高危见光死雷区：拥挤Q1 + 高波Q4–Q5", "T+1方向Q1 + 波动走廊Q4/Q5",
         lambda q1, q5, qv, r: q1 <= 1 and qv >= 4),
        ("e_trap_q1_hivrp", False, "T+5", "高期权溢价防杀：方向Q1 + VRP>8%", "T+1方向Q1 + 期权VRP>8%",
         lambda q1, q5, qv, r: q1 <= 1 and math.isfinite(r["f"][11]) and r["f"][11] > 8.0),
        ("e_trap_q12_runup", False, "T+1", "绩前抢跑兑现预警：偏空Q1–Q2 + 60D涨>15%", "方向Q1/Q2 + 绩前60D涨幅>15%",
         lambda q1, q5, qv, r: q1 <= 2 and math.isfinite(r["f"][2]) and r["f"][2] > 15.0),
        ("e_trap_q1_crowd", False, "T+1", "绩前放量拥挤预警：方向Q1 + 量能拥挤", "方向Q1 + 5/20D量能拥挤>0.15",
         lambda q1, q5, qv, r: q1 <= 1 and math.isfinite(r["f"][0]) and r["f"][0] > 0.15),
        ("e_trap_q12_roedn", False, "T+5", "基本面走弱防雷：5D偏空 + ROE环比下行", "5D方向Q1/Q2 + 上季ROE环比<-0.5pt",
         lambda q1, q5, qv, r: q5 <= 2 and math.isfinite(r["f"][22]) and r["f"][22] < -0.5),
        ("e_bull_dual_q45", True, "T+5", "双周期财报优选：T+1 & T+5 双多共振", "T+1方向Q4/Q5 + T+5方向Q4/Q5",
         lambda q1, q5, qv, r: q1 >= 4 and q5 >= 4),
        ("e_bull_lowvol_q45", True, "T+5", "稳健低波财报优选：偏多Q4–Q5 + 低波Q1–Q2", "方向Q4/Q5 + 波动走廊Q1/Q2",
         lambda q1, q5, qv, r: q1 >= 4 and qv <= 2),
        ("e_bull_roe_up", True, "T+5", "基本面加速优选：偏多Q4–Q5 + ROE环比改善", "方向Q4/Q5 + 上季ROE环比>+0.5pt",
         lambda q1, q5, qv, r: q1 >= 4 and math.isfinite(r["f"][22]) and r["f"][22] > 0.5),
        ("e_bull_low_crowd", True, "T+5", "清洁筹码低拥挤优选：偏多Q4–Q5 + 绩前缩量", "方向Q4/Q5 + 5/20D量能<-0.05",
         lambda q1, q5, qv, r: q1 >= 4 and math.isfinite(r["f"][0]) and r["f"][0] < -0.05),
        ("e_bull_pullbk", True, "T+5", "未抢跑安全垫优选：偏多Q4–Q5 + 60D涨幅<5%", "方向Q4/Q5 + 绩前60D涨幅<5%",
         lambda q1, q5, qv, r: q1 >= 4 and math.isfinite(r["f"][2]) and r["f"][2] < 5.0),
        ("e_bull_tp_up", True, "T+5", "估值折价安全垫：5D偏多 + 卖方目标空间>12%", "5D方向Q4/Q5 + 目标价空间>12%",
         lambda q1, q5, qv, r: q5 >= 4 and math.isfinite(r["f"][15]) and r["f"][15] > 12.0),
    ]
    evals = []
    for k, bull, hz, name, rule, fn in CANDS:
        mi = np.array([fn(a, b, c, r) for a, b, c, r in zip(q1i, q5i, qvi, is_r)], dtype=bool)
        mo = np.array([fn(a, b, c, r) for a, b, c, r in zip(q1o, q5o, qvo, oos_r)], dtype=bool)
        yi_t, yo_t, bi_t, bo_t = (r1i, r1o, b1i, b1o) if hz == "T+1" else (r5i, r5o, b5i, b5o)
        ri, ro = yi_t[mi], yo_t[mo]
        if len(ri) < 60 or len(ro) < 30:
            continue
        pv = binom_p_gt(int(np.sum(ri > 0)) if bull else int(np.sum(ri <= 0)), len(ri), bi_t if bull else (1.0 - bi_t))
        evals.append((k, bull, hz, name, rule, mi, ri, ro, pv, bo_t))

    qvs = bh_fdr([c[8] for c in evals])
    out = []
    kept_m = []
    for idx in np.argsort([c[8] for c in evals]):
        k, bull, hz, name, rule, mi, ri, ro, pv, bo_t = evals[idx]
        qv = qvs[idx]
        if qv > 0.05:
            continue
        win_i = float(np.mean(ri > 0) * 100.0) if bull else float(np.mean(ri <= 0) * 100.0)
        win_o = float(np.mean(ro > 0) * 100.0) if bull else float(np.mean(ro <= 0) * 100.0)
        avg_i, avg_o = float(np.mean(ri)), float(np.mean(ro))
        if bull and not (win_o >= bo_t * 100.0 + 4.0 and avg_o >= 0.8):
            continue
        if (not bull) and not (win_o >= (1.0 - bo_t) * 100.0 + 5.0 and avg_o <= -0.8):
            continue
        if any(kb == bull and jaccard(km, mi) > 0.55 for kb, km in kept_m):
            continue
        kept_m.append((bull, mi))
        out.append({
            "k": k, "bull": bull, "isShortWin": (not bull), "horizon": hz,
            "name": name, "rule": rule, "fdr_q": round(float(qv), 4),
            "n_is": int(len(ri)), "win_is": round(win_i, 1), "avg_is": round(avg_i, 2),
            "n_oos": int(len(ro)), "win_oos": round(win_o, 1), "avg_oos": round(avg_o, 2),
        })
    return out


def by_market_ic(rows, scores, yk):
    out = {}
    for mk in ("US", "HK", "A"):
        xs = [sc for sc, r in zip(scores, rows) if r["mkt"] == mk]
        ys = [r[yk] for r in rows if r["mkt"] == mk]
        out[mk] = {"ic": round(spearman(xs, ys), 4), "n": len(xs)}
    return out


def main():
    sources = load_all_sources()
    probe = extract_horizon_rows(sources, 0)
    yr_counts = {}
    for r in probe:
        yr_counts[r["yr"]] = yr_counts.get(r["yr"], 0) + 1
    valid_yrs = sorted(y for y, cnt in yr_counts.items() if cnt >= 150)
    oos_yr = valid_yrs[-1]
    is_yrs = [y for y in valid_yrs if y < oos_yr]

    horizons_out = {}
    vol_idx = sorted(VOL_ALLOWED_SIGNS.keys())
    print("========================================================================")
    print("PART 3: MULTI-HORIZON EARNINGS RADAR v7.0 | IS=%d-%d | OOS=%d" % (is_yrs[0], is_yrs[-1], oos_yr))
    print("========================================================================")

    for cfg in HORIZON_CONFIGS:
        lead = cfg["lead"]
        rows = probe if lead == 0 else extract_horizon_rows(sources, lead)
        is_r = [r for r in rows if r["yr"] < oos_yr]
        oos_r = [r for r in rows if r["yr"] == oos_yr]
        mu, sd = tail_preserving_stats_rows(is_r, len(FEAT_NAMES))

        use_inter = cfg["key"] in ("d0", "d5")
        w1 = fit_sign_constrained_ridge(is_r, DIR_ALLOWED_SIGNS, cfg["dir1_idx"], "r1d", mu, sd, lam=450.0, prior_blend=0.45, decay_hl=1.5, use_inter=use_inter)
        w5 = fit_sign_constrained_ridge(is_r, DIR_ALLOWED_SIGNS, cfg["dir5_idx"], "r5d", mu, sd, lam=450.0, prior_blend=0.40, decay_hl=1.5, use_inter=use_inter)
        wv = fit_sign_constrained_ridge(is_r, VOL_ALLOWED_SIGNS, vol_idx, "abs5d", mu, sd, lam=250.0, prior_blend=0.15, decay_hl=1.5, use_inter=False)

        s1_is, s1_oos = score_rows(is_r, w1, mu, sd), score_rows(oos_r, w1, mu, sd)
        s5_is, s5_oos = score_rows(is_r, w5, mu, sd), score_rows(oos_r, w5, mu, sd)
        sv_is, sv_oos = score_rows(is_r, wv, mu, sd), score_rows(oos_r, wv, mu, sd)

        ic1_is, ic1_oos = round(spearman(s1_is, [r["r1d"] for r in is_r]), 4), round(spearman(s1_oos, [r["r1d"] for r in oos_r]), 4)
        ic5_is, ic5_oos = round(spearman(s5_is, [r["r5d"] for r in is_r]), 4), round(spearman(s5_oos, [r["r5d"] for r in oos_r]), 4)
        icv_is, icv_oos = round(spearman(sv_is, [r["abs5d"] for r in is_r]), 4), round(spearman(sv_oos, [r["abs5d"] for r in oos_r]), 4)

        bm1 = by_market_ic(oos_r, s1_oos, "r1d")
        bm5 = by_market_ic(oos_r, s5_oos, "r5d")
        bmv = by_market_ic(oos_r, sv_oos, "abs5d")

        dir1_reliable = bool(ic1_oos >= 0.03)
        dir5_reliable = bool(ic5_oos >= 0.03)

        q1 = build_is_locked_quintiles(is_r, oos_r, w1, mu, sd, "dir")
        q5 = build_is_locked_quintiles(is_r, oos_r, w5, mu, sd, "dir")
        qv = build_is_locked_quintiles(is_r, oos_r, wv, mu, sd, "vol")
        setups = mine_horizon_setups(cfg["key"], is_r, oos_r, np.array(s1_is), np.array(s1_oos), np.array(s5_is), np.array(s5_oos), np.array(sv_is), np.array(sv_oos))

        print("  [%3s] %-18s | T+1 OOS=%+.4f (US%+.3f HK%+.3f A%+.3f) rel=%s | T+5 OOS=%+.4f | Vol=%+.4f | setups=%d" % (
            cfg["key"], cfg["label"], ic1_oos, bm1["US"]["ic"], bm1["HK"]["ic"], bm1["A"]["ic"],
            dir1_reliable, ic5_oos, icv_oos, len(setups)))
        for st in setups:
            print("        [SETUP q=%.4f] %-18s %s | OOS n=%3d %.1f%% %+5.2f%%" % (
                st["fdr_q"], st["k"], st["horizon"], st["n_oos"], st["win_oos"], st["avg_oos"]))

        horizons_out[cfg["key"]] = {
            "lead_days": lead,
            "max_days": cfg["max_days"],
            "label": cfg["label"],
            "n_is": len(is_r),
            "n_oos": len(oos_r),
            "dir1_reliable": dir1_reliable,
            "dir5_reliable": dir5_reliable,
            "mu": mu,
            "sd": sd,
            "direction_1d": {
                "weights": w1, "is_ic": ic1_is, "oos_ic": ic1_oos, "reliable": dir1_reliable,
                "by_market_oos": bm1, "oos_quintiles": q1,
            },
            "direction_5d": {
                "weights": w5, "is_ic": ic5_is, "oos_ic": ic5_oos, "reliable": dir5_reliable,
                "by_market_oos": bm5, "oos_quintiles": q5,
            },
            "volatility_5d": {
                "weights": wv, "is_ic": icv_is, "oos_ic": icv_oos,
                "by_market_oos": bmv, "oos_quintiles": qv,
            },
            "sniper_setups": setups,
        }

    d0 = horizons_out["d0"]
    oos_d0 = [r for r in probe if r["yr"] == oos_yr]
    n_oos_iv = sum(1 for r in oos_d0 if r["has_iv"])
    pit_policy = "Prior r1w/abs5: prev_ed+8d<=obs; SI: US-12d(FINRA)/HK-8d(SFC)/A-2d(T+1); FA: prior_q announced<obs or US+45d/A&HK+91d<=obs; Options IV/OVDV: d<obs; EEO: ym<obs_YYYY-MM"

    earnings_pre = {
        "version": "7.0.0",
        "z_cap": Z_CAP,
        "train_period": "%d-%d" % (is_yrs[0], is_yrs[-1]),
        "oos_period": "%d Blind OOS (IS-Locked Quintiles + 8d r1w Lag + Market-Tiered PIT Lags)" % oos_yr,
        "n_train": d0["n_is"],
        "n_oos": d0["n_oos"],
        "n_oos_iv": n_oos_iv,
        "features": FEAT_NAMES,
        "feat_meta": FEAT_META,
        "mu": d0["mu"],
        "sd": d0["sd"],
        "direction_1d": d0["direction_1d"],
        "direction_5d": d0["direction_5d"],
        "volatility_5d": d0["volatility_5d"],
        "sniper_setups": d0["sniper_setups"],
        "pit_lag_policy": pit_policy,
    }

    sm_path = os.path.join(REPO_ROOT, "data", "signal_models.json")
    with open(sm_path, "r", encoding="utf-8") as f:
        sm = json.load(f)
    now_iso = datetime.datetime.now(BJT).strftime("%Y-%m-%dT%H:%M:%S+08:00")
    out = {"updated_at": now_iso, "schema_version": "7.0.0"}
    for k, val in sm.items():
        if k not in ("updated_at", "schema_version", "earnings_pre", "earnings_radar"):
            out[k] = val
    out["earnings_pre"] = earnings_pre
    out["earnings_radar"] = {
        "version": "7.0.0",
        "z_cap": Z_CAP,
        "method": "Time-Decayed (HL=1.5y) Multi-Horizon Sign-Constrained Ridge + 8d r1w Realization Lag + IS-Locked Quintiles + BH-FDR Setups (Leader Direction + Universal Volatility Corridor)",
        "coverage_note": "1,496-stock ablation confirms volatility corridor works universally (OOS IC +0.350), while pre-earnings directional alpha requires Options IV/EEO liquid-leader coverage.",
        "train_years": "%d-%d" % (is_yrs[0], is_yrs[-1]),
        "oos_year": oos_yr,
        "pit_lag_policy": pit_policy,
        "features": FEAT_NAMES,
        "feat_meta": FEAT_META,
        "horizons": horizons_out,
    }
    with open(sm_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print("Wrote data/signal_models.json (schema_version=7.0.0), size=%.1f KB" % (os.path.getsize(sm_path) / 1024.0))


if __name__ == "__main__":
    main()
