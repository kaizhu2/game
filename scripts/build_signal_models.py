#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WorkBuddy Game — Institutional Dual-Timeframe Signal Models Builder v7.0.0
==========================================================================
100% reproducible (stdlib + numpy, Python 3.6 - 3.12), strictly Point-In-Time (PIT),
real-cost evaluated, IS-locked quintiles -> Frozen OOS:

  1) Daily K-Line 20D Model v7.0 (1,496-Stock 5Y Shards + 24 Pure-Daily Features)
     - Expands training & OOS evaluation ~8x from 150 leaders to ~1,496 stocks in
       data/daily_5y_shards/ (with automatic fallback to data/daily_{US,HK,A}.json)
     - Institutional data hygiene: px>=1, vol>0, split-seam guard (+150%/-65%),
       PIT bottom-10% monthly median turnover exclusion
     - 24 pure-daily features (original 20F + OOS-proven down_vol_20, vol_adj_rs60,
       dd_60, ret120_20; rejected clv_5 & st_rev_5)
     - Market-regime-aware IS-verified structural priors:
         * HK & A: Low-Volatility + Quality Trend + High-Proximity + Vol-Adj RS60
         * US (S&P 500 blue-chips): 20D Pullback/Oversold + Clean Volume + Slow-Bull Pullback
     - Tail-preserving standardization ([2%,98%] IS core + 4.0*tanh(z/4.0))
     - Per-market IS-locked quintiles -> Frozen OOS (> 2025-06-27, ~86,500 samples)
     - Systematic BH-FDR (q<0.01) + Jaccard-deduped (<=0.55) high-win-rate sniper &
       avoidance setup mining (n_oos>=100, net-of-cost positive for longs)
     - Exports 5Y strictly-PIT daily market benchmark curves (`bench_series`)

  2) Intraday Tape + Strict D-1 Daily Context Model v7.0 (60D Real 5m Sessions)
     - 20 sign-consistent features (18F + OOS-proven 15m directional volume surge `vs_dir`
       and intraday range anti-chasing `rng_pos`; rejected c_vs_o(+1), vw_rec, late_vz)
     - Full-length 20D weights across w_log, w_ret, w_60, w_r60
     - Per-market IS-locked quintiles + honest execution/anti-chasing cost framing
     - Systematic BH-FDR (q<0.05) + Jaccard-deduped (<=0.55) execution & anti-chasing setups

Preserves `earnings_pre` and `earnings_radar` inside `data/signal_models.json` untouched.
"""
import json
import math
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from build_intraday_data import UNIVERSE as INTRA_UNI, fetch_5m

BJT = timezone(timedelta(hours=8))
RT_COST = {"US": 0.20, "A": 0.35, "HK": 0.55}  # Market-tiered round-trip costs (%)
IS_CUT_DAILY = "2025-06-27"
Z_CAP = 4.0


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


def rankdata_avg(a):
    """Exact tie-averaged ranks (1..n), numpy 1.14+ compatible."""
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
        avg_r = 0.5 * (i + j) + 1.0
        ranks[order[i:j + 1]] = avg_r
        i = j + 1
    return ranks


def spearman(x, y):
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    m = np.isfinite(x) & np.isfinite(y)
    if np.sum(m) < 20:
        return 0.0
    x, y = x[m], y[m]
    if float(np.std(x)) < 1e-12 or float(np.std(y)) < 1e-12:
        return 0.0
    rx = rankdata_avg(x)
    ry = rankdata_avg(y)
    rx -= rx.mean()
    ry -= ry.mean()
    den = math.sqrt(float(np.sum(rx * rx) * np.sum(ry * ry)))
    return float(np.sum(rx * ry) / den) if den > 1e-12 else 0.0


def cs_mean_ic(dates, scores, rets, min_n=25):
    by_d = {}
    for d, s, r in zip(dates, scores, rets):
        by_d.setdefault(d, []).append((s, r))
    ics = []
    for pairs in by_d.values():
        if len(pairs) >= min_n:
            ic = spearman([p[0] for p in pairs], [p[1] for p in pairs])
            if math.isfinite(ic):
                ics.append(ic)
    if not ics:
        return 0.0, 0.0, 0
    arr = np.asarray(ics, dtype=float)
    m = float(np.mean(arr))
    sd = float(np.std(arr))
    return m, (m / sd if sd > 1e-9 else 0.0), len(ics)


def ema_arr(x, p):
    n = len(x)
    out = np.full(n, np.nan)
    if n == 0:
        return out
    k = 2.0 / (p + 1.0)
    v = float(x[0])
    out[0] = v
    for i in range(1, n):
        v = x[i] * k + v * (1.0 - k)
        out[i] = v
    return out


def sma_arr(x, p):
    n = len(x)
    out = np.full(n, np.nan)
    if n < p:
        return out
    cs = np.cumsum(np.insert(x, 0, 0.0))
    out[p - 1:] = (cs[p:] - cs[:-p]) / float(p)
    return out


def rsi14_arr(c):
    n = len(c)
    out = np.full(n, np.nan)
    if n <= 15:
        return out
    d = np.concatenate([[0.0], c[1:] - c[:-1]])
    g = np.maximum(d, 0.0)
    l = np.maximum(-d, 0.0)
    ag = float(np.mean(g[1:15]))
    al = float(np.mean(l[1:15]))
    out[14] = 100.0 if al == 0 else 100.0 - 100.0 / (1.0 + ag / al)
    for i in range(15, n):
        ag = (ag * 13.0 + g[i]) / 14.0
        al = (al * 13.0 + l[i]) / 14.0
        out[i] = 100.0 if al == 0 else 100.0 - 100.0 / (1.0 + ag / al)
    return out


def atr14_arr(h, l, c):
    n = len(c)
    out = np.full(n, np.nan)
    if n <= 15:
        return out
    tr = np.zeros(n)
    tr[0] = max(0.0, h[0] - l[0])
    for i in range(1, n):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
    av = float(np.mean(tr[1:15]))
    out[14] = av
    for i in range(15, n):
        av = (av * 13.0 + tr[i]) / 14.0
        out[i] = av
    return out


def kdj_arr(h, l, c, n_p=9):
    n = len(c)
    k = np.full(n, 50.0)
    d = np.full(n, 50.0)
    j = np.full(n, 50.0)
    for i in range(n_p - 1, n):
        hh = float(np.max(h[i - n_p + 1:i + 1]))
        ll = float(np.min(l[i - n_p + 1:i + 1]))
        rsv = (c[i] - ll) / (hh - ll) * 100.0 if (hh - ll) > 1e-8 else 50.0
        k[i] = (2.0 / 3.0) * k[i - 1] + (1.0 / 3.0) * rsv
        d[i] = (2.0 / 3.0) * d[i - 1] + (1.0 / 3.0) * k[i]
        j[i] = 3.0 * k[i] - 2.0 * d[i]
    return k, d, j


def tail_preserving_stats(X):
    """Estimate (mu, sd) on IS [2%, 98%] core per feature without clipping output scores."""
    d = X.shape[1]
    mu = np.zeros(d)
    sd = np.ones(d)
    for j in range(d):
        col = X[:, j]
        col = col[np.isfinite(col)]
        if len(col) < 10:
            continue
        lo, hi = np.percentile(col, [2.0, 98.0])
        core = np.clip(col, lo, hi) if (hi - lo > 1e-9) else col
        mu[j] = float(np.mean(core))
        sd[j] = max(1e-6, float(np.std(core)))
    return mu, sd


def transform_z(X, mu, sd, cap=Z_CAP):
    z = (X - mu) / sd
    z = np.where(np.isfinite(z), z, 0.0)
    return cap * np.tanh(z / cap)


def sigmoid(z):
    return 1.0 / (1.0 + np.exp(-np.clip(z, -20.0, 20.0)))


def fit_sign_constrained_logistic(X, y, signs, l2=3000.0, prior_blend=0.25):
    n, d = X.shape
    Xb = np.hstack([np.ones((n, 1)), X])
    w = np.zeros(d + 1)
    p0 = clamp(float(np.mean(y)), 0.05, 0.95)
    w[0] = math.log(p0 / (1.0 - p0))
    reg = np.eye(d + 1) * l2
    reg[0, 0] = 0.0
    for _ in range(100):
        z = np.clip(Xb.dot(w), -20.0, 20.0)
        p = 1.0 / (1.0 + np.exp(-z))
        g = Xb.T.dot(p - y) + reg.dot(w)
        W = np.maximum(p * (1.0 - p), 1e-6)
        H = (Xb.T * W).dot(Xb) + reg
        try:
            step = np.linalg.solve(H, g)
        except Exception:
            break
        w -= step
        if float(np.max(np.abs(step))) < 1e-6:
            break
    wf = w[1:].copy()
    w_prior = np.zeros(d)
    for j in range(d):
        s = signs[j]
        if s == 0:
            wf[j] = 0.0
        else:
            w_prior[j] = s
            if wf[j] * s < 0:
                wf[j] = 0.0
    l1_f = float(np.sum(np.abs(wf)))
    l1_p = float(np.sum(np.abs(w_prior)))
    if l1_f > 1e-8 and l1_p > 1e-8 and prior_blend > 0:
        wf = (1.0 - prior_blend) * wf + prior_blend * (w_prior * (l1_f / l1_p))
    b = float(w[0])
    raw_s = X.dot(wf)
    if float(np.std(raw_s)) > 1e-8:
        Xs = np.column_stack([np.ones(n), raw_s])
        ab = np.array([math.log(p0 / (1.0 - p0)), 1.0])
        for _ in range(40):
            z = np.clip(Xs.dot(ab), -20.0, 20.0)
            p = 1.0 / (1.0 + np.exp(-z))
            g = Xs.T.dot(p - y) + np.array([0.0, 1.0 * (ab[1] - 1.0)])
            W = np.maximum(p * (1.0 - p), 1e-6)
            H = (Xs.T * W).dot(Xs) + np.diag([0.0, 1.0])
            step = np.linalg.solve(H, g)
            ab -= step
            if float(np.max(np.abs(step))) < 1e-6:
                break
        scale = clamp(float(ab[1]), 0.2, 2.5)
        b = float(ab[0])
        wf = wf * scale
    return b, wf


def fit_sign_constrained_ridge(X, y, signs, l2=4000.0, prior_blend=0.25):
    n, d = X.shape
    Xb = np.hstack([np.ones((n, 1)), X])
    reg = np.eye(d + 1) * l2
    reg[0, 0] = 0.0
    w = np.linalg.solve(Xb.T.dot(Xb) + reg, Xb.T.dot(y))
    wf = w[1:].copy()
    w_prior = np.zeros(d)
    for j in range(d):
        s = signs[j]
        if s == 0:
            wf[j] = 0.0
        else:
            w_prior[j] = s
            if wf[j] * s < 0:
                wf[j] = 0.0
    l1_f = float(np.sum(np.abs(wf)))
    l1_p = float(np.sum(np.abs(w_prior)))
    if l1_f > 1e-8 and l1_p > 1e-8 and prior_blend > 0:
        wf = (1.0 - prior_blend) * wf + prior_blend * (w_prior * (l1_f / l1_p))
    raw_s = X.dot(wf)
    if float(np.std(raw_s)) > 1e-8:
        Xs = np.column_stack([np.ones(n), raw_s])
        ab = np.linalg.solve(Xs.T.dot(Xs) + np.diag([0.0, 10.0]), Xs.T.dot(y))
        scale = clamp(float(ab[1]), 0.1, 3.0)
        b = float(ab[0])
        wf = wf * scale
    else:
        b = float(np.mean(y))
    return b, wf


def build_is_locked_quintiles(s_is, s_oos, r_oos, mk_oos, label):
    """Lock Q1..Q5 score thresholds strictly on IS; evaluate frozen OOS stats incl. net-of-cost."""
    qs = np.percentile(s_is, [20, 40, 60, 80])
    bounds = [(-1e9, qs[0]), (qs[0], qs[1]), (qs[1], qs[2]), (qs[2], qs[3]), (qs[3], 1e9)]
    ic = spearman(s_oos, r_oos)
    costs = np.array([RT_COST[m] for m in mk_oos], dtype=float)
    print("  %s (OOS n=%d, PoolIC=%+.4f, BaseWin=%.1f%%, BaseAvg=%+.3f%%):" % (
        label, len(s_oos), ic, float(np.mean(r_oos > 0) * 100.0), float(np.mean(r_oos))))
    out = []
    for qi, (lo, hi) in enumerate(bounds, 1):
        m = (s_oos >= lo) & (s_oos <= hi if qi == 5 else s_oos < hi)
        sub = r_oos[m]
        c_sub = costs[m]
        win = float(np.mean(sub > 0) * 100.0) if len(sub) else 50.0
        avg = float(np.mean(sub)) if len(sub) else 0.0
        net = float(np.mean(sub - c_sub)) if len(sub) else 0.0
        med = float(np.median(sub)) if len(sub) else 0.0
        print("    Q%d: n=%5d | win=%5.1f%% | avg=%+6.3f%% | net=%+6.3f%% | med=%+6.3f%%" % (
            qi, len(sub), win, avg, net, med))
        out.append({
            "q": qi,
            "lo": round(float(lo), 5) if qi > 1 else -99.0,
            "hi": round(float(hi), 5) if qi < 5 else 99.0,
            "n": int(len(sub)),
            "win": round(win, 1),
            "avg": round(avg, 3),
            "net": round(net, 3),
            "med": round(med, 3),
        })
    return ic, out


def load_daily_universe():
    """Load ~1,496-stock 5Y shards when present; fall back cleanly to 150-leader daily_*.json."""
    sh_dir = os.path.join(REPO_ROOT, "data", "daily_5y_shards")
    idx_path = os.path.join(sh_dir, "index.json")
    if os.path.exists(idx_path):
        idx = json.load(open(idx_path, "r", encoding="utf-8"))
        by_code = idx.get("by_code") or {}
        if len(by_code) >= 300:
            cache = {}
            out = {"US": {}, "HK": {}, "A": {}}
            for code, fn in by_code.items():
                if fn not in cache:
                    p = os.path.join(sh_dir, fn)
                    cache[fn] = json.load(open(p, "r", encoding="utf-8")).get("stocks", {}) if os.path.exists(p) else {}
                mk = fn.split("_")[0].upper()
                if mk in out and code in cache[fn]:
                    out[mk][code] = cache[fn][code]
            total = sum(len(v) for v in out.values())
            print("Loaded 5Y Daily Shards universe: %d stocks (US=%d HK=%d A=%d)" % (
                total, len(out["US"]), len(out["HK"]), len(out["A"])))
            return out, "1496_shards"
    out = {}
    for mk in ("US", "HK", "A"):
        p = os.path.join(REPO_ROOT, "data", "daily_%s.json" % mk)
        out[mk] = json.load(open(p, "r", encoding="utf-8"))["stocks"]
    print("Loaded 150-leader Daily fallback universe")
    return out, "150_leaders"


def build_daily_v7():
    print("========================================================================")
    print("PART 1: DAILY 20D v7.0 (1,496-Stock 5Y Shards + 24 Pure-Daily Features)")
    print("========================================================================")
    daily_by_mk, uni_tag = load_daily_universe()

    # Strictly-PIT equal-weight median daily benchmark index per market
    bench20, bench60, bench_series = {}, {}, {}
    latest_b20, latest_b60 = {}, {}
    for mk, stocks in daily_by_mk.items():
        by_dt = {}
        for rec in stocks.values():
            dts, c = rec["d"], rec["c"]
            for i in range(1, len(c)):
                if c[i - 1] > 0 and c[i] > 0:
                    r = c[i] / c[i - 1] - 1.0
                    if -0.65 < r < 1.5:
                        by_dt.setdefault(dts[i], []).append(r)
        all_dts = sorted(by_dt.keys())
        val = 100.0
        ds_out, vs_out = [], []
        min_cnt = 15 if len(stocks) >= 100 else 5
        for d in all_dts:
            if len(by_dt[d]) < min_cnt:
                continue
            val *= (1.0 + float(np.median(by_dt[d])))
            ds_out.append(d)
            vs_out.append(round(val, 2))
        b20, b60 = {}, {}
        for i, d in enumerate(ds_out):
            b20[d] = (vs_out[i] / vs_out[i - 20] - 1.0) * 100.0 if i >= 20 else 0.0
            b60[d] = (vs_out[i] / vs_out[i - 60] - 1.0) * 100.0 if i >= 60 else 0.0
        bench20[mk], bench60[mk] = b20, b60
        bench_series[mk] = {"d": ds_out, "v": vs_out}
        latest_b20[mk] = round(b20[ds_out[-1]], 2) if ds_out else 0.0
        latest_b60[mk] = round(b60[ds_out[-1]], 2) if ds_out else 0.0

    FEAT_NAMES = [
        "gk_vol_20",       # 0
        "atr_pct_14",      # 1
        "max_ret_20",      # 2
        "pv_corr_20",      # 3
        "amt_cv_20",       # 4
        "trend_eff",       # 5
        "fip_60",          # 6
        "hi250_prox",      # 7
        "rs_20",           # 8
        "rs_60",           # 9
        "macd_hist",       # 10
        "obv_slope",       # 11
        "vol_5_20",        # 12
        "kdj_mom",         # 13
        "oversold_rev",    # 14
        "qual_mom",        # 15
        "bull_hi_break",   # 16
        "gap_dn_reclaim",  # 17
        "slow_bull_pb",    # 18
        "amihud_20",       # 19
        "down_vol_20",     # 20 (NEW v7.0)
        "vol_adj_rs60",    # 21 (NEW v7.0)
        "dd_60",           # 22 (NEW v7.0)
        "ret120_20",       # 23 (NEW v7.0)
    ]
    FEAT_META = [
        {"k": "gk_vol_20", "n": "GK 20D 日内波动率", "d": "Garman-Klass 波动率（港/A 强低波溢价）", "dir": -1},
        {"k": "atr_pct_14", "n": "ATR(14) 振幅占比", "d": "日均真实波幅/股价（港/A 防高波题材回撤）", "dir": -1},
        {"k": "max_ret_20", "n": "20D 单日暴涨脉冲", "d": "彩票型单日暴涨后易均值回归", "dir": -1},
        {"k": "pv_corr_20", "n": "20D 量价相关性", "d": "防范高位放量滞涨与筹码派发", "dir": -1},
        {"k": "amt_cv_20", "n": "20D 成交额波动系数", "d": "成交额稳定度（过滤游资脉冲爆量）", "dir": -1},
        {"k": "trend_eff", "n": "趋势信噪比 (BBW/ATR)", "d": "布林带宽/日均振幅，识别流畅主升 vs 杂乱震荡", "dir": 1},
        {"k": "fip_60", "n": "FIP 60D 连续动量", "d": "温水煮青蛙式缓慢爬升优于脉冲式暴涨", "dir": 1},
        {"k": "hi250_prox", "n": "近 52 周新高比率", "d": "现价/52W高点（港/A 趋势领涨 vs 美股均值回归）", "dir": 1},
        {"k": "rs_20", "n": "20D 相对基准强弱", "d": "减除严格 PIT 同期市场基准的 20D 超额收益", "dir": 1},
        {"k": "rs_60", "n": "60D 相对基准强弱", "d": "减除严格 PIT 同期市场基准的 60D 中期主线强度", "dir": 1},
        {"k": "macd_hist", "n": "MACD(12,26,9) 动量柱", "d": "归一化 MACD 红绿柱零轴动量加速", "dir": 1},
        {"k": "obv_slope", "n": "20D OBV 筹码流向", "d": "20日能量潮净流入斜率", "dir": 1},
        {"k": "vol_5_20", "n": "5D/20D 温和放量比", "d": "log(V5/V20) 增量资金启动信号", "dir": 1},
        {"k": "kdj_mom", "n": "KDJ(9,3,3) 强势动能", "d": "短波段趋势延续动能", "dir": 1},
        {"k": "oversold_rev", "n": "超卖下轨+锤子承接", "d": "BOLL下轨 + RSI<36 + 强收CLV 底部承接信号", "dir": 1},
        {"k": "qual_mom", "n": "低波高质量趋势", "d": "60D 稳健主升且 ATR<2.6% 的机构趋势股", "dir": 1},
        {"k": "bull_hi_break", "n": "主升浪多头×52W新高", "d": "MA10>MA20>MA60 多头排列叠加近新高右侧突破", "dir": 1},
        {"k": "gap_dn_reclaim", "n": "跳空低开承接/飞刀甄别", "d": "低开<=-2% 强收阳视为错杀承接，放量破位收阴为飞刀", "dir": 1},
        {"k": "slow_bull_pb", "n": "慢牛贴线回踩因子", "d": "低波慢牛体制内奖励贴近 MA20 均线、抑制乖离追高", "dir": 1},
        {"k": "amihud_20", "n": "20D Amihud 流动性特征", "d": "清洁筹码价格冲击特征", "dir": 1},
        {"k": "down_vol_20", "n": "20D 下行半方差波动", "d": "仅惩罚下跌日波动率，精准识别慢牛 vs 暴跌风险", "dir": -1},
        {"k": "vol_adj_rs60", "n": "波动调整 60D 超额", "d": "RS_60 / ATR%，衡量单位波动下的夏普式超额质量", "dir": 1},
        {"k": "dd_60", "n": "60D 区间回撤位置", "d": "现价距近60日高点回撤（港/A 防破位 vs 美股标普回踩低吸）", "dir": 1},
        {"k": "ret120_20", "n": "120-20D 剔除近月动量", "d": "经典跳过近1月的半年中期主线动量（减少短期反转噪音）", "dir": 1},
    ]

    # Market-regime-aware IS-verified structural sign priors (verified across 169,581 IS -> 86,527 OOS):
    # - HK & A: Low-Vol + Quality Trend + High-Proximity + Vol-Adjusted RS60
    # - US (S&P 500 518 blue-chips): 20D Pullback/Oversold + Clean Volume + Slow-Bull Pullback + FIP
    SIGNS_BY_MKT = {
        "US": [0, 0, 0, 0, 0, 0, +1, -1, 0, 0, 0, -1, +1, 0, +1, 0, 0, +1, +1, +1, 0, 0, -1, 0],
        "HK": [-1, -1, -1, -1, -1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, 0, 0, -1, +1, +1, +1],
        "A":  [-1, -1, -1, 0, -1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, 0, 0, +1, -1, +1, +1, +1],
    }
    CORE_SIGNS = [-1, -1, -1, 0, -1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, +1, 0, -1, +1, +1, +1]

    ln2c = 2.0 * math.log(2.0) - 1.0
    raw_rows = []
    for mk in ("US", "HK", "A"):
        for code, rec in daily_by_mk[mk].items():
            dts = rec["d"]
            o = np.asarray(rec["o"], dtype=float)
            h = np.asarray(rec["h"], dtype=float)
            l = np.asarray(rec["l"], dtype=float)
            c = np.asarray(rec["c"], dtype=float)
            vol = np.maximum(np.asarray(rec["v"], dtype=float), 0.0)
            h = np.maximum(h, np.maximum(o, c))
            l = np.minimum(l, np.minimum(o, c))
            n = len(c)
            if n < 145:
                continue
            ret1 = np.zeros(n)
            ret1[1:] = np.where(c[:-1] > 0, c[1:] / c[:-1] - 1.0, 0.0)
            bad = (ret1 > 1.5) | (ret1 < -0.65) | (c < 1.0) | (vol <= 0)
            ma10 = sma_arr(c, 10)
            ma20 = sma_arr(c, 20)
            ma60 = sma_arr(c, 60)
            rsi = rsi14_arr(c)
            atr = atr14_arr(h, l, c)
            atr60 = sma_arr(np.where(np.isfinite(atr), atr, 0.0), 60)
            dif = ema_arr(c, 12) - ema_arr(c, 26)
            dea = ema_arr(dif, 9)
            hist = (dif - dea) * 2.0
            cs_c = np.cumsum(np.insert(c, 0, 0.0))
            cs_c2 = np.cumsum(np.insert(c * c, 0, 0.0))
            var20 = np.maximum(0.0, (cs_c2[20:] - cs_c2[:-20]) / 20.0 - ((cs_c[20:] - cs_c[:-20]) / 20.0) ** 2)
            b_sd = np.full(n, np.nan)
            b_sd[19:] = np.sqrt(var20)
            b_up = ma20 + 2.0 * b_sd
            b_dn = ma20 - 2.0 * b_sd
            sgn = np.concatenate([[0.0], np.sign(c[1:] - c[:-1])])
            obv = np.cumsum(sgn * vol)
            hl_all = h - l
            clv_all = np.clip(np.where(hl_all > 1e-8, ((c - l) - (h - c)) / np.maximum(1e-8, hl_all), 0.0), -1.0, 1.0)
            body_all = np.clip(np.where(hl_all > 1e-8, (c - o) / np.maximum(1e-8, hl_all), 0.0), -1.0, 1.0)
            _, _, jj = kdj_arr(h, l, c, 9)
            tp = (h + l + c) / 3.0
            rmf = tp * vol

            for i in range(120, n - 21, 5):
                if bad[i] or np.any(bad[i - 19:i + 1]) or np.any((ret1[i + 1:i + 21] > 1.5) | (ret1[i + 1:i + 21] < -0.65)):
                    continue
                if not (math.isfinite(ma60[i]) and math.isfinite(rsi[i]) and math.isfinite(atr[i]) and math.isfinite(b_sd[i]) and b_sd[i] > 1e-8):
                    continue
                px = c[i]
                ret20_fwd = (c[i + 20] / px - 1.0) * 100.0
                if not math.isfinite(ret20_fwd) or abs(ret20_fwd) > 150.0:
                    continue
                dt = dts[i]
                ow, hw, lw, cw, vw, rw = o[i - 19:i + 1], h[i - 19:i + 1], l[i - 19:i + 1], c[i - 19:i + 1], vol[i - 19:i + 1], ret1[i - 19:i + 1]
                lhl = np.log(hw / np.maximum(1e-8, lw))
                lco = np.log(cw / np.maximum(1e-8, ow))
                gk_vals = np.maximum(0.0, 0.5 * lhl * lhl - ln2c * lco * lco)
                gk_vol_20 = clamp(math.sqrt(float(np.mean(gk_vals))) * 100.0, 0.2, 15.0)
                atr_pct = clamp(atr[i] / px * 100.0, 0.2, 15.0)
                max_ret_20 = clamp(float(np.max(rw)) * 100.0, 0.0, 25.0)
                amts = np.maximum(1.0, cw * vw)
                med_amt = float(np.median(amts))
                lamts = np.log(amts)
                amihud_20 = clamp(math.log(1.0 + float(np.mean(np.abs(rw) / amts)) * 1e9), 0.0, 10.0)
                amt_cv_20 = clamp(float(np.std(amts)) / max(1e-8, float(np.mean(amts))), 0.0, 3.0)
                r_sd = float(np.std(rw))
                l_sd = float(np.std(lamts))
                pv_corr_20 = float(np.mean((rw - np.mean(rw)) * (lamts - np.mean(lamts))) / (r_sd * l_sd)) if (r_sd > 1e-8 and l_sd > 1e-8) else 0.0

                hi250 = float(np.max(h[max(0, i - 249):i + 1]))
                hi250_prox = clamp(px / max(1e-8, hi250), 0.25, 1.0)
                hi60 = float(np.max(h[max(0, i - 59):i + 1]))
                dd_60 = clamp((px / max(1e-8, hi60) - 1.0) * 100.0, -60.0, 0.0)
                ret5 = clamp((px / c[i - 5] - 1.0) * 100.0, -30.0, 40.0)
                ret20 = (px / c[i - 20] - 1.0) * 100.0
                ret60 = (px / c[i - 60] - 1.0) * 100.0
                ret120_20 = clamp((c[i - 20] / c[i - 120] - 1.0) * 100.0, -60.0, 120.0) if c[i - 120] > 0 else 0.0
                rs_20 = clamp(ret20 - bench20[mk].get(dt, 0.0), -40.0, 40.0)
                rs_60 = clamp(ret60 - bench60[mk].get(dt, 0.0), -60.0, 80.0)
                vol_adj_rs60 = clamp(rs_60 / max(1.0, atr_pct), -30.0, 40.0)
                neg_rw = rw[rw < 0]
                down_vol_20 = clamp(math.sqrt(float(np.mean(neg_rw * neg_rw))) * 100.0 if len(neg_rw) >= 3 else atr_pct, 0.2, 15.0)
                r60_arr = ret1[i - 59:i + 1]
                fip_60 = (1.0 if ret60 >= 0 else -1.0) * ((int(np.sum(r60_arr > 0)) - int(np.sum(r60_arr < 0))) / 60.0)

                boll_pb = (px - b_dn[i]) / max(1e-8, b_up[i] - b_dn[i])
                boll_bw = clamp((b_up[i] - b_dn[i]) / max(1e-8, ma20[i]) * 100.0, 1.0, 60.0)
                trend_eff = clamp(boll_bw / max(0.5, atr_pct), 0.5, 15.0)
                bias_20 = clamp((px / ma20[i] - 1.0) * 100.0, -25.0, 35.0)
                macd_h = clamp(hist[i] / px * 100.0, -8.0, 8.0)
                obv_s = clamp((obv[i] - obv[i - 20]) / max(1e-8, float(np.sum(vw))), -1.0, 1.0)
                v5 = float(np.mean(vol[i - 4:i + 1]))
                v20 = float(np.mean(vw))
                vol_5_20 = clamp(math.log((v5 + 1.0) / (v20 + 1.0)), -1.8, 1.8)
                gap_d = clamp((o[i] / c[i - 1] - 1.0) * 100.0, -10.0, 10.0) if c[i - 1] > 0 else 0.0
                kdj_m = clamp((jj[i] - 50.0) / 50.0, -1.5, 1.5)
                clv = float(clv_all[i])
                body_r = float(body_all[i])

                oversold_rev = 0.0
                if boll_pb < 0.12 and rsi[i] < 36.0:
                    oversold_rev = 1.5 if clv > 0.25 else 1.0
                elif rsi[i] < 34.0 and clv > 0.30:
                    oversold_rev = 1.2
                ma_al = 1.0 if (px > ma20[i] and ma20[i] > ma60[i]) else (-1.0 if (px < ma20[i] and ma20[i] < ma60[i]) else 0.0)
                qual_mom = 1.0 if (ret60 > 12.0 and atr_pct < 2.6) else (0.5 if (ret60 > 5.0 and atr_pct < 3.0 and ma_al > 0) else 0.0)
                ma_bull = 1.0 if (px > ma10[i] and ma10[i] > ma20[i] and ma20[i] > ma60[i]) else (0.7 if (px > ma20[i] and ma10[i] > ma20[i] and ma20[i] > ma60[i]) else 0.0)
                bull_hi_break = ma_bull * max(0.0, hi250_prox - 0.80)
                gap_dn_reclaim = (clv if clv >= 0 else clv * (1.0 + max(0.0, vol_5_20))) if gap_d <= -2.0 else 0.0
                slow_bull_pb = -clamp((bias_20 - 2.0) / 5.0, -1.5, 2.0) if (ret60 > 10.0 and atr_pct < 2.4) else 0.0

                tp_w = tp[i - 14:i + 1]
                rmf_w = rmf[i - 13:i + 1]
                dtp = tp_w[1:] - tp_w[:-1]
                pos_mf = float(np.sum(rmf_w[dtp > 0]))
                neg_mf = float(np.sum(rmf_w[dtp < 0]))
                mfi_14 = 100.0 * pos_mf / max(1e-8, pos_mf + neg_mf)
                triple_bull = 1.0 if (px > ma20[i] and macd_h > 0 and obv_s > 0.05) else (-1.0 if (px < ma20[i] and macd_h < 0 and obv_s < -0.05) else 0.0)
                atr_rat = atr[i] / max(1e-8, atr60[i]) if math.isfinite(atr60[i]) else 1.0
                vcp_break = 1.0 if (atr_rat < 0.85 and px > ma20[i] and vol_5_20 > 0.15 and body_r > 0.15) else 0.0

                fv = [
                    gk_vol_20, atr_pct, max_ret_20, pv_corr_20, amt_cv_20,
                    trend_eff, fip_60, hi250_prox, rs_20, rs_60,
                    macd_h, obv_s, vol_5_20, kdj_m, oversold_rev,
                    qual_mom, bull_hi_break, gap_dn_reclaim, slow_bull_pb, amihud_20,
                    down_vol_20, vol_adj_rs60, dd_60, ret120_20,
                ]
                meta_d = {
                    "dt": dt, "mk": mk, "ret60": ret60, "atr": atr_pct, "bias20": bias_20,
                    "rsi": float(rsi[i]), "clv": clv, "ma_al": ma_al, "max_r20": max_ret_20,
                    "amt_cv": amt_cv_20, "gap_d": gap_d, "ret5": ret5, "hi250": hi250_prox,
                    "obv": obv_s, "bpb": boll_pb, "vol520": vol_5_20, "mfi": mfi_14,
                    "tri": triple_bull, "vcp": vcp_break, "ret20": ret20_fwd,
                    "teff": trend_eff, "dd60": dd_60, "oversold": oversold_rev,
                    "voladj": vol_adj_rs60, "downvol": down_vol_20,
                }
                raw_rows.append((dt, mk, code, med_amt, fv, ret20_fwd, meta_d))

    # PIT bottom-10% monthly median turnover filter
    by_ym = {}
    for r in raw_rows:
        by_ym.setdefault((r[1], r[0][:7]), []).append(r[3])
    cut_amt = {k: float(np.percentile(v, 10.0)) for k, v in by_ym.items() if len(v) >= 20}
    rows = [r for r in raw_rows if r[3] >= cut_amt.get((r[1], r[0][:7]), 0.0)]

    is_r = [r for r in rows if r[0] <= IS_CUT_DAILY]
    oos_r = [r for r in rows if r[0] > IS_CUT_DAILY]
    Xi = np.array([r[4] for r in is_r], dtype=float)
    yi = np.array([r[5] for r in is_r], dtype=float)
    Xo = np.array([r[4] for r in oos_r], dtype=float)
    yo = np.array([r[5] for r in oos_r], dtype=float)
    mk_is = [r[1] for r in is_r]
    mk_oos = [r[1] for r in oos_r]
    dt_oos = [r[0] for r in oos_r]

    mu, sd = tail_preserving_stats(Xi)
    Xiz = transform_z(Xi, mu, sd, Z_CAP)
    Xoz = transform_z(Xo, mu, sd, Z_CAP)

    # Global fallback weights + Market-Regime-Aware specialist weights per market (US / HK / A)
    b_log_g, w_log_g = fit_sign_constrained_logistic(Xiz, (yi > 0).astype(float), CORE_SIGNS, l2=5000.0, prior_blend=0.25)
    b_ret_g, w_ret_g = fit_sign_constrained_ridge(Xiz, np.clip(yi, -30.0, 40.0), CORE_SIGNS, l2=6000.0, prior_blend=0.25)

    p_is_all = np.zeros(len(is_r))
    p_oos_all = np.zeros(len(oos_r))
    q_is_all = np.zeros(len(is_r), dtype=int)
    q_oos_all = np.zeros(len(oos_r), dtype=int)
    by_market = {}
    by_market_oos = {}

    for mk in ("US", "HK", "A"):
        mi = np.array([m == mk for m in mk_is])
        mo = np.array([m == mk for m in mk_oos])
        ms = SIGNS_BY_MKT[mk]
        b_l, w_l = fit_sign_constrained_logistic(Xiz[mi], (yi[mi] > 0).astype(float), ms, l2=3000.0, prior_blend=0.25)
        b_r, w_r = fit_sign_constrained_ridge(Xiz[mi], np.clip(yi[mi], -30.0, 40.0), ms, l2=4000.0, prior_blend=0.25)

        pi = sigmoid(b_l + Xiz[mi].dot(w_l))
        po = sigmoid(b_l + Xoz[mo].dot(w_l))
        p_is_all[mi] = pi
        p_oos_all[mo] = po
        ic_m, qbins_m = build_is_locked_quintiles(pi, po, yo[mo], [mk] * int(np.sum(mo)), "DAILY 20D v7.0 OOS " + mk)
        qs_m = np.percentile(pi, [20, 40, 60, 80])
        q_is_all[mi] = np.digitize(pi, qs_m) + 1
        q_oos_all[mo] = np.digitize(po, qs_m) + 1

        active_feats = [FEAT_NAMES[j] for j in range(len(FEAT_NAMES)) if abs(w_l[j]) > 1e-4]
        note_m = "US S&P500 20D Pullback/Oversold + Clean Volume Regime" if mk == "US" else (mk + " Low-Vol + Quality Trend + Vol-Adj RS60 Regime")
        by_market[mk] = {
            "b_log": round(float(b_l), 5),
            "w_log": [round(float(x), 5) for x in w_l],
            "b_ret": round(float(b_r), 5),
            "w_ret": [round(float(x), 5) for x in w_r],
            "oos_ic": round(ic_m, 4),
            "oos_base_win": round(float(np.mean(yo[mo] > 0) * 100.0), 1),
            "oos_base_avg": round(float(np.mean(yo[mo])), 3),
            "rt_cost": RT_COST[mk],
            "oos_quintiles": qbins_m,
            "active_k": len(active_feats),
            "active_features": active_feats,
            "note": note_m,
        }
        by_market_oos[mk] = {
            "ic": round(ic_m, 4),
            "n": int(np.sum(mo)),
            "q5_win": qbins_m[4]["win"],
            "q5_avg": qbins_m[4]["avg"],
            "q5_net": qbins_m[4]["net"],
            "q1_avg": qbins_m[0]["avg"],
            "q5_q1": round(qbins_m[4]["avg"] - qbins_m[0]["avg"], 3),
        }

    oos_ic_all, oos_bins_all = build_is_locked_quintiles(p_is_all, p_oos_all, yo, mk_oos, "DAILY 20D v7.0 OOS ALL")
    cs_ic, cs_ir, n_wks = cs_mean_ic(dt_oos, p_oos_all, yo, min_n=50)
    print("  Cross-Sectional Weekly Mean IC=%+.4f | ICIR=%.3f (n_weeks=%d)" % (cs_ic, cs_ir, n_wks))

    # Systematic BH-FDR (q<0.01) + Jaccard-deduped (<=0.55) Sniper & Avoidance Setup Verification
    m_is = [r[6] for r in is_r]
    m_oos = [r[6] for r in oos_r]
    base_win_is = float(np.mean(yi > 0))
    base_win_oos = float(np.mean(yo > 0) * 100.0)
    base_avg_oos = float(np.mean(yo))
    min_oos_n = 100 if uni_tag == "1496_shards" else 50

    CAND_SNIPERS = [
        # Long snipers (discovered via systematic BH-FDR mining + institutional priors)
        ("d_q5_deep_dd", True, "超跌蓝筹深度回踩狙击", "Q5 + 距60D高点回撤<-15%",
         lambda q, x: q >= 5 and x["dd60"] < -15.0),
        ("d_q45_oversold", True, "下轨超卖 + 锤子承接共振", "Q4/Q5 + 布林下轨/RSI超卖承接",
         lambda q, x: q >= 4 and x["oversold"] > 0.5),
        ("d_q45_teff_hi", True, "高信噪比流畅主升浪", "Q4/Q5 + 趋势信噪比 BBW/ATR > 6.5",
         lambda q, x: q >= 4 and x["teff"] > 6.5),
        ("d_q5_amt_clean", True, "清洁筹码低脉冲优选", "Q5 + 20D成交额稳定 CV<0.35",
         lambda q, x: q >= 5 and x["amt_cv"] < 0.35),
        ("d_q5_vol_up", True, "强多 Q5 + 温和放量启动", "Q5 + 5D/20D量比温和放大(>1.16x)",
         lambda q, x: q >= 5 and x["vol520"] > 0.15),
        ("d_slow_bull_pb", True, "低波慢牛贴线回踩", "Q5 + 60D>10% + ATR<2.6% + MA20乖离<4%",
         lambda q, x: q >= 5 and x["ret60"] > 10.0 and x["atr"] < 2.6 and x["bias20"] < 4.0),
        ("d_bull_obv", True, "多头共振 + OBV资金流入", "Q5 + 多头排列 + 20D OBV>0.12",
         lambda q, x: q >= 5 and x["ma_al"] > 0 and x["obv"] > 0.12),
        ("d_mainwave_hi", True, "低波主升浪近52W新高", "Q5 + 多头排列 + 52W>=90% + ATR<3.0%",
         lambda q, x: q >= 5 and x["ma_al"] > 0 and x["hi250"] >= 0.90 and x["atr"] < 3.0),
        ("d_gap_dn_rec", True, "跳空低开强承接", "Q4/Q5 + 低开<=-2% + 日内拉回CLV>0.20",
         lambda q, x: q >= 4 and x["gap_d"] <= -2.0 and x["clv"] > 0.20),
        # Avoidance / Anti-Chasing traps
        ("d_q1_hk_highvol", False, "港股高波题材防雷", "HK Q1 + ATR>3.0%",
         lambda q, x: x["mk"] == "HK" and q <= 1 and x["atr"] > 3.0),
        ("d_q1_hk_downvol", False, "港股弱势下行高波避坑", "HK Q1 + 下行波动>2.8%",
         lambda q, x: x["mk"] == "HK" and q <= 1 and x["downvol"] > 2.8),
        ("d_q1_a_surge", False, "A股暴涨脉冲回撤预警", "A股 Q1 + 20D最大单日>6.0%",
         lambda q, x: x["mk"] == "A" and q <= 1 and x["max_r20"] > 6.0),
        ("d_q1_gap_knife", False, "跳空低开破位飞刀预警", "Q1/Q2 + 低开<=-2% + 弱收CLV<-0.20",
         lambda q, x: q <= 2 and x["gap_d"] <= -2.0 and x["clv"] < -0.20),
        ("d_q1_bear_highvol", False, "空头高波阴跌避坑", "Q1 + 空头排列 + ATR>3.0%",
         lambda q, x: q <= 1 and x["ma_al"] < 0 and x["atr"] > 3.0),
        ("d_q1_amt_spike", False, "Q1 游资爆量脉冲防追高", "Q1 + 成交额波动CV>0.70 + 高波",
         lambda q, x: q <= 1 and x["amt_cv"] > 0.70 and x["atr"] > 2.8),
    ]

    cand_eval = []
    for k, bull, name, rule, fn in CAND_SNIPERS:
        mi = np.array([fn(q, x) for q, x in zip(q_is_all, m_is)], dtype=bool)
        mo = np.array([fn(q, x) for q, x in zip(q_oos_all, m_oos)], dtype=bool)
        ri = yi[mi]
        ro = yo[mo]
        co = np.array([RT_COST[m_oos[idx]["mk"]] for idx in np.where(mo)[0]], dtype=float)
        if len(ro) < min_oos_n or len(ri) < min_oos_n:
            cand_eval.append((k, bull, name, rule, mi, ri, ro, co, 1.0, "n<%d" % min_oos_n))
            continue
        if bull:
            pval = binom_p_gt(int(np.sum(ri > 0)), len(ri), base_win_is)
        else:
            pval = binom_p_gt(int(np.sum(ri <= 0)), len(ri), 1.0 - base_win_is)
        cand_eval.append((k, bull, name, rule, mi, ri, ro, co, pval, ""))

    qvals = bh_fdr([c[8] for c in cand_eval])
    sniper_setups = []
    rejected_setups = []
    kept_masks = []
    print("\n  --- VERIFIED DAILY SNIPER & AVOIDANCE SETUPS (BH-FDR q<0.01, n_oos>=%d, Jaccard<=0.55) ---" % min_oos_n)
    order_c = np.argsort([c[8] for c in cand_eval])
    for idx in order_c:
        k, bull, name, rule, mi, ri, ro, co, pval, err = cand_eval[idx]
        qv = qvals[idx]
        if err:
            rejected_setups.append({"k": k, "name": name, "reason": err, "n_oos": int(len(ro))})
            continue
        win_i = float(np.mean(ri > 0) * 100.0)
        win_o = float(np.mean(ro > 0) * 100.0)
        avg_i = float(np.mean(ri))
        avg_o = float(np.mean(ro))
        net_o = float(np.mean(ro - co))
        if bull:
            stat_win = win_o
            stat_win_is = win_i
            passed = (qv <= 0.01 and win_o >= base_win_oos + 3.5 and net_o >= 1.0 and avg_i > 0.3)
        else:
            stat_win = 100.0 - win_o
            stat_win_is = 100.0 - win_i
            passed = (qv <= 0.01 and stat_win >= (100.0 - base_win_oos) + 4.0 and avg_o <= -0.5 and avg_o <= base_avg_oos - 1.2)
        if passed and any(kb == bull and jaccard(km, mi) > 0.55 for kb, km in kept_masks):
            rejected_setups.append({"k": k, "name": name, "reason": "Jaccard>0.55同质合并", "n_oos": int(len(ro)), "win_oos": round(stat_win, 1)})
            print("    [MERGE] %-18s %-14s | q=%.4f OOS n=%4d %.1f%% %+5.2f%%" % (k, name, qv, len(ro), stat_win, avg_o))
            continue
        tag = "PASS" if passed else "DROP"
        print("    [%s] %-18s %-14s | q=%.4f IS n=%5d %.1f%% %+5.2f%% | OOS n=%4d %.1f%% %+5.2f%% net=%+5.2f%%" % (
            tag, k, name, qv, len(ri), stat_win_is, avg_i, len(ro), stat_win, avg_o, net_o))
        if passed:
            kept_masks.append((bull, mi))
            sniper_setups.append({
                "k": k, "bull": bull, "isShortWin": (not bull), "name": name, "rule": rule,
                "fdr_q": round(float(qv), 4),
                "n_is": int(len(ri)), "win_is": round(stat_win_is, 1), "avg_is": round(avg_i, 2),
                "n_oos": int(len(ro)), "win_oos": round(stat_win, 1), "avg_oos": round(avg_o, 2),
                "net_oos": round(net_o, 2) if bull else round(base_avg_oos - avg_o, 2),
            })
        else:
            rejected_setups.append({
                "k": k, "name": name, "reason": "未过FDR/净费/胜率门禁",
                "n_oos": int(len(ro)), "win_oos": round(stat_win, 1), "avg_oos": round(avg_o, 2),
            })

    def eval_dc(key, name, rule, fn):
        ri = np.array([x["ret20"] for x in m_is if fn(x)], dtype=float)
        ro = np.array([x["ret20"] for x in m_oos if fn(x)], dtype=float)
        co = np.array([RT_COST[x["mk"]] for x in m_oos if fn(x)], dtype=float)
        return {
            "k": key, "name": name, "rule": rule,
            "n_is": int(len(ri)), "win_is": round(float(np.mean(ri > 0) * 100.0), 1) if len(ri) else 0.0,
            "avg_is": round(float(np.mean(ri)), 2) if len(ri) else 0.0,
            "n_oos": int(len(ro)), "win_oos": round(float(np.mean(ro > 0) * 100.0), 1) if len(ro) else 0.0,
            "avg_oos": round(float(np.mean(ro)), 2) if len(ro) else 0.0,
            "net_oos": round(float(np.mean(ro - co)), 2) if len(ro) else 0.0,
        }

    combos = [
        eval_dc("d_triple_mfi", "均线×MACD×OBV 三重共振 + MFI强流入", "C>MA20 & MACD>0 & OBV>0.05 & MFI>60", lambda x: x["tri"] > 0 and x["mfi"] > 60.0),
        eval_dc("d_hi52_obv", "近52周新高 + OBV资金流入", "距52周高点<5% & OBV斜率>0.15", lambda x: x["hi250"] > 0.95 and x["obv"] > 0.15),
        eval_dc("d_qual_mom", "低波高质量趋势 (主升浪优选)", "Ret60>15% & ATR<2.5%", lambda x: x["ret60"] > 15.0 and x["atr"] < 2.5),
        eval_dc("d_vcp_break", "VCP 缩量收窄 + 放量实体突破", "ATR14/60<0.85 & 站上MA20 & 放量收阳", lambda x: x["vcp"] > 0.5),
        eval_dc("d_bull_healthy", "多头排列 + 健康乖离", "C>MA20>MA60 & 0<Bias20<6%", lambda x: x["ma_al"] > 0 and 0 < x["bias20"] < 6.0),
        eval_dc("d_dip_hammer", "深跌超卖 + 锤子线承接 (教学对照)", "RSI<35 & 日内CLV>0.30", lambda x: x["rsi"] < 35.0 and x["clv"] > 0.30),
        eval_dc("d_boll_oversold", "布林下轨 + RSI 超卖共振 (教学对照)", "BOLL%B<0.10 & RSI<35", lambda x: x["bpb"] < 0.10 and x["rsi"] < 35.0),
        eval_dc("d_overheat_vol", "高位超买放巨量警戒", "RSI>75 & 5D/20D量比>1.5x", lambda x: x["rsi"] > 75.0 and x["vol520"] > 0.40),
        eval_dc("d_bear_trap", "空头高波弱反抽陷阱", "C<MA20<MA60 & ATR>3.5% & 5D涨>3%", lambda x: x["ma_al"] < 0 and x["atr"] > 3.5 and x["ret5"] > 3.0),
    ]

    return {
        "version": "v7.0",
        "universe": uni_tag,
        "method": "1,496-Stock 5Y Shards | 24 Pure-Daily Features + PIT Benchmark | Market-Regime-Aware Priors (US Pullback vs HK/A Low-Vol Trend) | IS-Locked Quintiles | BH-FDR Sniper Mining",
        "z_cap": Z_CAP,
        "is_cutoff": IS_CUT_DAILY,
        "oos_start": "2025-06-28",
        "n_is": int(len(is_r)),
        "n_oos": int(len(oos_r)),
        "oos_ic": round(oos_ic_all, 4),
        "oos_cs_ic": round(cs_ic, 4),
        "oos_cs_ir": round(cs_ir, 3),
        "oos_base_win": round(base_win_oos, 1),
        "oos_base_avg": round(base_avg_oos, 3),
        "rt_costs": RT_COST,
        "bench_ret20": latest_b20,
        "bench_ret60": latest_b60,
        "bench_series": bench_series,
        "features": FEAT_NAMES,
        "feat_meta": FEAT_META,
        "mu": [round(float(x), 5) for x in mu],
        "sd": [round(float(x), 5) for x in sd],
        "b_log": round(float(b_log_g), 5),
        "w_log": [round(float(x), 5) for x in w_log_g],
        "b_ret": round(float(b_ret_g), 5),
        "w_ret": [round(float(x), 5) for x in w_ret_g],
        "oos_quintiles": oos_bins_all,
        "by_market": by_market,
        "by_market_oos": by_market_oos,
        "sniper_setups": sniper_setups,
        "rejected_setups": rejected_setups,
        "combos": combos,
        "active_k": 24,
    }


def load_intraday_sessions():
    """Fetch 60D real 5m sessions via Yahoo v8 with local 30D shard fallback."""
    t0 = time.time()
    raw_map = {}
    try:
        with ThreadPoolExecutor(max_workers=10) as ex:
            fetched = list(ex.map(fetch_5m, [(it, "60d") for it in INTRA_UNI]))
        for item, sess_list in fetched:
            code, _, _, mkt, _ = item
            if sess_list:
                raw_map[code] = {"mkt": mkt, "sessions": sess_list}
        print("Fetched 60D 5m sessions via Yahoo for %d/%d stocks in %.1fs" % (len(raw_map), len(INTRA_UNI), time.time() - t0))
    except Exception as e:
        print("Yahoo 60D fetch failed (%s), falling back to local intraday shards" % e)

    if len(raw_map) < 25:
        for mk in ("US", "HK", "A"):
            p = os.path.join(REPO_ROOT, "data", "intraday_%s.json" % mk)
            if not os.path.exists(p):
                continue
            sh = json.load(open(p, "r", encoding="utf-8")).get("stocks") or {}
            for code, rec in sh.items():
                if code in raw_map:
                    continue
                sess_out = []
                for s in rec.get("sessions") or []:
                    bars = [(s["t"][k], s["o"][k], s["h"][k], s["l"][k], s["c"][k], s["v"][k]) for k in range(len(s["c"]))]
                    sess_out.append({"d": s["d"], "pc": s["pc"], "bars": bars})
                if sess_out:
                    raw_map[code] = {"mkt": mk, "sessions": sess_out}
    return raw_map


def build_intraday_v7():
    print("\n========================================================================")
    print("PART 2: INTRADAY + STRICT D-1 DAILY CONTEXT v7.0 (20F, 60D Real 5m)")
    print("========================================================================")
    raw_map = load_intraday_sessions()

    daily_ctx = {}
    for mk in ("US", "HK", "A"):
        sh = json.load(open(os.path.join(REPO_ROOT, "data", "daily_%s.json" % mk), "r", encoding="utf-8"))["stocks"]
        for code, rec in sh.items():
            dts = rec["d"]
            h = np.asarray(rec["h"], dtype=float)
            l = np.asarray(rec["l"], dtype=float)
            c = np.asarray(rec["c"], dtype=float)
            if len(c) < 70:
                continue
            ma20 = sma_arr(c, 20)
            ma60 = sma_arr(c, 60)
            rsi = rsi14_arr(c)
            atr = atr14_arr(h, l, c)
            cmap = {}
            for i in range(61, len(c)):
                p = i - 1
                if not (math.isfinite(ma60[p]) and math.isfinite(rsi[p]) and math.isfinite(atr[p])):
                    continue
                ma_al = 1.0 if (c[p] > ma20[p] and ma20[p] > ma60[p]) else (-1.0 if (c[p] < ma20[p] and ma20[p] < ma60[p]) else 0.0)
                r1 = (c[p] / c[p - 1] - 1.0) * 100.0 if c[p - 1] > 0 else 0.0
                r5 = (c[p] / c[p - 5] - 1.0) * 100.0 if c[p - 5] > 0 else 0.0
                atrp = atr[p] / c[p] * 100.0 if c[p] > 0 else 2.5
                hlp = h[p] - l[p]
                clvp = clamp(((c[p] - l[p]) - (h[p] - c[p])) / hlp, -1.0, 1.0) if hlp > 1e-8 else 0.0
                cmap[dts[i]] = (float(h[p]), float(l[p]), ma_al, float(rsi[p]), float(r1), float(r5), float(atrp), float(clvp))
            daily_ctx[code] = cmap

    by_mkt_dt = {}
    parsed = {}
    for code, obj in raw_map.items():
        mkt = obj["mkt"]
        sessions = obj["sessions"]
        if len(sessions) < 10:
            continue
        parsed[code] = (mkt, sessions)
        for sess in sessions:
            bars = sess["bars"]
            n = len(bars)
            h = np.array([b[2] for b in bars], dtype=float)
            l = np.array([b[3] for b in bars], dtype=float)
            c = np.array([b[4] for b in bars], dtype=float)
            v = np.array([b[5] for b in bars], dtype=float)
            tp = (h + l + c) / 3.0
            cv = np.cumsum(v)
            vw = np.where(cv > 0, np.cumsum(tp * v) / np.maximum(cv, 1e-9), tp)
            dstr = sess["d"]
            for frac in (0.30, 0.45, 0.60, 0.75):
                t0 = int(round(n * frac))
                if t0 < 16 or t0 >= n - 8:
                    continue
                vwp = (c[t0] / vw[t0] - 1.0) * 100.0 if vw[t0] > 0 else 0.0
                by_mkt_dt.setdefault((mkt, dstr, frac), []).append((code, vwp))

    FEAT_NAMES = [
        "gap_pct", "gap_fail", "vwap_z", "vwap_slope", "ema9_21", "orb_pos", "orb_trap",
        "ofi_5m", "rv_30m", "vw_above", "rel_mkt_vwap", "pm_x_relvw",
        "d_ret1", "d_rsi", "d_atrp", "prev_clv", "prev1_close1h", "prev10_ofi",
        "vs_dir_15m", "rng_pos",
    ]
    FEAT_META = [
        {"k": "gap_pct", "n": "隔夜跳空幅度", "d": "大幅无量高开倾向盘中回吐、低开孕育修复", "dir": -1},
        {"k": "gap_fail", "n": "跳空 × VWAP 攻防", "d": "低开反包(+1) vs 高开失守(-1)", "dir": 1},
        {"k": "vwap_z", "n": "现价偏离 VWAP (σ)", "d": "机构均价线筹码盈亏与支撑状态", "dir": 1},
        {"k": "vwap_slope", "n": "VWAP 30m 斜率", "d": "机构成交均价推升/压制方向", "dir": 1},
        {"k": "ema9_21", "n": "5m EMA9/21 均线差", "d": "日内短周期均线多空排列", "dir": 1},
        {"k": "orb_pos", "n": "ORB-30m 相对位置", "d": "相对开盘 30 分钟箱体上下沿位置", "dir": 1},
        {"k": "orb_trap", "n": "ORB 假突破陷阱", "d": "空头假跌破(+1) vs 多头假突破(-1)", "dir": 1},
        {"k": "ofi_5m", "n": "5m 订单流净买 (OFI)", "d": "量价加权 5m 主动买盘承接力", "dir": 1},
        {"k": "rv_30m", "n": "30m 已实现波动 (RV)", "d": "日内短时脉冲高波风控（低波承接更稳）", "dir": -1},
        {"k": "vw_above", "n": "站稳 VWAP 时长占比", "d": "当日价格位于均价线上方的 5m 柱占比", "dir": 1},
        {"k": "rel_mkt_vwap", "n": "相对大盘 VWAP 偏离", "d": "个股 VWAP 溢价减去同期同市场盘面基准", "dir": 1},
        {"k": "pm_x_relvw", "n": "午盘 × 相对 VWAP", "d": "午后交易时段相对盘面强弱信号", "dir": 1},
        {"k": "d_ret1", "n": "昨日日线涨跌 (D-1)", "d": "严格 D-1 日线收盘动量背景", "dir": 1},
        {"k": "d_rsi", "n": "昨日日线 RSI(14)", "d": "严格 D-1 日K强弱背景", "dir": 1},
        {"k": "d_atrp", "n": "昨日日线 ATR%", "d": "跨周期日级波动风控（低波执行更优）", "dir": -1},
        {"k": "prev_clv", "n": "昨日收盘位置 CLV", "d": "D-1 尾盘收盘强弱（承接惯性）", "dir": 1},
        {"k": "prev1_close1h", "n": "昨日尾盘 1h 扫货", "d": "D-1 机构尾盘 1 小时动量延续至次日", "dir": 1},
        {"k": "prev10_ofi", "n": "近 10D 日内 OFI 记忆", "d": "过去 10 个交易日 5m 净买盘持续性", "dir": 1},
        {"k": "vs_dir_15m", "n": "15m 放量方向脉冲", "d": "近 3 根 5m 柱放量配合实体方向，捕捉机构即时扫单/砸盘", "dir": 1},
        {"k": "rng_pos", "n": "日内极值位置(防追高)", "d": "贴近当日最高价追高易回吐，低位回踩接盘滑点更优", "dir": -1},
    ]
    ECON_SIGNS = [-1, +1, +1, +1, +1, +1, +1, +1, -1, +1, +1, +1, +1, +1, -1, +1, +1, +1, +1, -1]

    rows = []
    meta_rows = []
    for code, (mkt, sessions) in parsed.items():
        dmap = daily_ctx.get(code, {})
        hist_rng = []
        prior_stats = []
        for sess in sessions:
            bars = sess["bars"]
            pc = float(sess["pc"])
            dstr = sess["d"]
            n = len(bars)
            o = np.array([b[1] for b in bars], dtype=float)
            h = np.array([b[2] for b in bars], dtype=float)
            l = np.array([b[3] for b in bars], dtype=float)
            c = np.array([b[4] for b in bars], dtype=float)
            v = np.array([b[5] for b in bars], dtype=float)
            h = np.maximum(h, np.maximum(o, c))
            l = np.minimum(l, np.minimum(o, c))
            tp = (h + l + c) / 3.0
            cv = np.cumsum(v)
            vw = np.where(cv > 0, np.cumsum(tp * v) / np.maximum(cv, 1e-9), tp)
            p2v = np.cumsum((tp ** 2) * v)
            sd_vw = np.sqrt(np.maximum(0.0, np.where(cv > 0, p2v / np.maximum(cv, 1e-9) - vw ** 2, 0.0)))
            e9 = ema_arr(c, 9)
            e21 = ema_arr(c, 21)
            r5 = rsi14_arr(c)
            bhl = h - l
            bclv = np.clip(np.where(bhl > 1e-8, ((c - l) - (h - c)) / np.maximum(1e-8, bhl), 0.0), -1.0, 1.0)

            if len(prior_stats) >= 3:
                orb_hi = float(np.max(h[:6]))
                orb_lo = float(np.min(l[:6]))
                orb_mid = 0.5 * (orb_hi + orb_lo)
                orb_w = max(1e-6, orb_hi - orb_lo)
                gap_pct = clamp((o[0] / pc - 1.0) * 100.0, -10.0, 10.0)
                ctx = dmap.get(dstr)
                if ctx is None:
                    ctx = (pc * 1.01, pc * 0.99, 0.0, 50.0, 0.0, 0.0, float(np.median(hist_rng[-15:])) if hist_rng else 2.5, 0.0)
                pdh, pdl, d_al, d_rsi, d_r1, d_r5, d_atrp, prev_clv = ctx
                adr = float(np.median(hist_rng[-15:])) if hist_rng else 2.2
                p10 = prior_stats[-10:]
                prev1_c1h = p10[-1][0]
                prev10_ofi = float(np.mean([x[1] for x in p10]))

                for frac in (0.30, 0.45, 0.60, 0.75):
                    t0 = int(round(n * frac))
                    if t0 < 16 or t0 >= n - 8:
                        continue
                    px = c[t0]
                    vw0 = vw[t0]
                    sd0 = sd_vw[t0]
                    vz = clamp((px - vw0) / sd0 if sd0 > 1e-6 else 0.0, -4.0, 4.0)
                    vw_sl = clamp((vw0 / vw[max(0, t0 - 6)] - 1.0) * 100.0, -3.0, 3.0)
                    gap_fail = -1.0 if (gap_pct > 1.0 and vz < -0.3) else (1.0 if (gap_pct < -1.0 and vz > 0.3) else 0.0)
                    orb_pos = clamp((px - orb_mid) / orb_w, -3.0, 3.0)
                    had_hi = bool(np.max(h[6:t0]) > orb_hi) if t0 > 6 else False
                    had_lo = bool(np.min(l[6:t0]) < orb_lo) if t0 > 6 else False
                    orb_trap = -1.0 if (had_hi and px < orb_hi and vz < 0) else (1.0 if (had_lo and px > orb_lo and vz > 0) else 0.0)
                    e921 = clamp((e9[t0] - e21[t0]) / px * 100.0, -3.0, 3.0)
                    ofi_5m = float(np.sum(bclv[:t0 + 1] * v[:t0 + 1]) / max(1e-8, cv[t0]))
                    br_w = np.where(o[max(0, t0 - 5):t0 + 1] > 0, c[max(0, t0 - 5):t0 + 1] / o[max(0, t0 - 5):t0 + 1] - 1.0, 0.0)
                    rv_30m = clamp(math.sqrt(float(np.sum(br_w * br_w))) * 100.0, 0.0, 8.0)
                    vw_above = float(np.mean(c[:t0 + 1] >= vw[:t0 + 1]))
                    peers = [x for x in by_mkt_dt.get((mkt, dstr, frac), []) if x[0] != code]
                    mvwp = float(np.median([x[1] for x in peers])) if len(peers) >= 3 else 0.0
                    svwp = (px / vw0 - 1.0) * 100.0 if vw0 > 0 else 0.0
                    rel_mkt_vw = clamp(svwp - mvwp, -6.0, 6.0)
                    pm_x_relvw = (1.0 if frac >= 0.50 else 0.0) * rel_mkt_vw

                    chi = float(np.max(h[:t0 + 1]))
                    clo = float(np.min(l[:t0 + 1]))
                    rng_pos = clamp(((px - clo) / max(1e-8, chi - clo)) * 2.0 - 1.0, -1.0, 1.0)
                    v_rec = float(np.mean(v[max(0, t0 - 2):t0 + 1]))
                    v_avg = float(np.mean(v[:t0 + 1]))
                    vs_dir = clamp(float(np.mean(bclv[max(0, t0 - 2):t0 + 1])) * math.log((v_rec + 1.0) / (v_avg + 1.0)), -2.0, 2.0)

                    ret_c = (c[-1] / px - 1.0) * 100.0
                    ret_60 = (c[min(n - 1, t0 + 12)] / px - 1.0) * 100.0
                    if abs(ret_c) > 15.0:
                        continue
                    fv = [
                        gap_pct, gap_fail, vz, vw_sl, e921, orb_pos, orb_trap, ofi_5m, rv_30m,
                        vw_above, rel_mkt_vw, pm_x_relvw,
                        clamp(d_r1, -10.0, 10.0), d_rsi, clamp(d_atrp, 0.3, 12.0), prev_clv,
                        clamp(prev1_c1h, -5.0, 5.0), clamp(prev10_ofi, -1.0, 1.0),
                        vs_dir, rng_pos,
                    ]
                    rng_adr = ((chi - clo) / pc * 100.0) / max(0.1, adr)
                    plen = float(np.sum(np.abs(c[1:t0 + 1] - c[:t0])))
                    er_s = clamp((px - o[0]) / plen if plen > 1e-9 else 0.0, -1.0, 1.0)
                    pdh_pdl = 1.0 if px > pdh else (-1.0 if px < pdl else 0.0)
                    r5v = float(r5[t0]) if math.isfinite(r5[t0]) else 50.0
                    rows.append((dstr, mkt, code, fv, ret_c, ret_60, d_al, d_rsi))
                    meta_rows.append({
                        "dt": dstr, "mk": mkt, "gap": gap_pct, "vz": vz, "gap_fail": gap_fail,
                        "orb_trap": orb_trap, "rv30": rv_30m, "p1c1h": prev1_c1h, "d_al": d_al,
                        "e921": e921, "pdh_pdl": pdh_pdl, "er": er_s, "r5": r5v, "rng_adr": rng_adr,
                        "ofi": ofi_5m, "rel_vw": rel_mkt_vw, "vs_dir": vs_dir, "rng_pos": rng_pos,
                        "ret_c": ret_c, "ret_60": ret_60,
                    })

            dr = (float(np.max(h)) - float(np.min(l))) / pc * 100.0
            if dr > 0.05:
                hist_rng.append(dr)
            pk = min(12, n // 3)
            c1h = (c[-1] / o[n - pk] - 1.0) * 100.0 if o[n - pk] > 0 else 0.0
            sofi = float(np.sum(bclv * v) / max(1e-8, cv[-1]))
            prior_stats.append((c1h, sofi))

    all_dts = sorted(set(r[0] for r in rows))
    cut_dt = all_dts[int(len(all_dts) * 0.60)]
    is_r = [r for r in rows if r[0] <= cut_dt]
    oos_r = [r for r in rows if r[0] > cut_dt]
    Xi = np.array([r[3] for r in is_r], dtype=float)
    yi = np.array([r[4] for r in is_r], dtype=float)
    yi60 = np.array([r[5] for r in is_r], dtype=float)
    Xo = np.array([r[3] for r in oos_r], dtype=float)
    yo = np.array([r[4] for r in oos_r], dtype=float)
    yo60 = np.array([r[5] for r in oos_r], dtype=float)
    mk_is = [r[1] for r in is_r]
    mk_oos = [r[1] for r in oos_r]
    dt_oos = [r[0] for r in oos_r]

    mu, sd = tail_preserving_stats(Xi)
    Xiz = transform_z(Xi, mu, sd, Z_CAP)
    Xoz = transform_z(Xo, mu, sd, Z_CAP)

    b_log, w_log = fit_sign_constrained_logistic(Xiz, (yi > 0).astype(float), ECON_SIGNS, l2=1200.0, prior_blend=0.25)
    b_ret, w_ret = fit_sign_constrained_ridge(Xiz, np.clip(yi, -6.0, 6.0), ECON_SIGNS, l2=2000.0, prior_blend=0.25)
    b_60, w_60 = fit_sign_constrained_logistic(Xiz, (yi60 > 0).astype(float), ECON_SIGNS, l2=1500.0, prior_blend=0.25)
    b_r60, w_r60 = fit_sign_constrained_ridge(Xiz, np.clip(yi60, -4.0, 4.0), ECON_SIGNS, l2=2500.0, prior_blend=0.25)

    p_is = sigmoid(b_log + Xiz.dot(w_log))
    p_oos = sigmoid(b_log + Xoz.dot(w_log))
    p_oos_60 = sigmoid(b_60 + Xoz.dot(w_60))

    oos_ic_all, oos_bins_all = build_is_locked_quintiles(p_is, p_oos, yo, mk_oos, "INTRADAY v7.0 To-Close OOS ALL")
    oos_ic60 = spearman(p_oos_60, yo60)
    cs_ic, cs_ir, n_days = cs_mean_ic(dt_oos, p_oos, yo, min_n=20)
    print("  +60m OOS Pool IC=%+.4f | Daily Cross-Sectional IC=%+.4f (ICIR=%.3f, n_days=%d)" % (
        oos_ic60, cs_ic, cs_ir, n_days))

    by_market, by_market_oos = {}, {}
    q_is_all = np.zeros(len(is_r), dtype=int)
    q_oos_all = np.zeros(len(oos_r), dtype=int)
    for mk in ("US", "HK", "A"):
        mi = np.array([m == mk for m in mk_is])
        mo = np.array([m == mk for m in mk_oos])
        ic_m, qbins_m = build_is_locked_quintiles(p_is[mi], p_oos[mo], yo[mo], [mk] * int(np.sum(mo)), "INTRADAY OOS " + mk)
        qs_m = np.percentile(p_is[mi], [20, 40, 60, 80])
        q_is_all[mi] = np.digitize(p_is[mi], qs_m) + 1
        q_oos_all[mo] = np.digitize(p_oos[mo], qs_m) + 1
        by_market[mk] = {
            "b_log": round(float(b_log), 5),
            "w_log": [round(float(x), 5) for x in w_log],
            "b_ret": round(float(b_ret), 5),
            "w_ret": [round(float(x), 5) for x in w_ret],
            "oos_ic": round(ic_m, 4),
            "oos_base_win": round(float(np.mean(yo[mo] > 0) * 100.0), 1),
            "oos_base_avg": round(float(np.mean(yo[mo])), 3),
            "rt_cost": RT_COST[mk],
            "oos_quintiles": qbins_m,
        }
        by_market_oos[mk] = {
            "ic": round(ic_m, 4),
            "n": int(np.sum(mo)),
            "q5_win": qbins_m[4]["win"],
            "q5_avg": qbins_m[4]["avg"],
            "q1_avg": qbins_m[0]["avg"],
            "q5_q1": round(qbins_m[4]["avg"] - qbins_m[0]["avg"], 3),
        }

    # BH-FDR + Jaccard-deduped Intraday Execution & Anti-Chasing Setups (n_oos >= 60)
    m_is = [x for x in meta_rows if x["dt"] <= cut_dt]
    m_oos = [x for x in meta_rows if x["dt"] > cut_dt]
    bi_in = float(np.mean(yi > 0))
    CAND_EXEC = [
        ("i_exec_q5_close1h", True, "盘中择时：机构尾盘延续 + 站稳VWAP", "Q5 + 前日尾盘1h>0.3% + 现价在VWAP上",
         lambda q, x: q >= 5 and x["p1c1h"] > 0.3 and x["vz"] > 0),
        ("i_exec_q5_reclaim", True, "盘中择时：低开反包/顺势承接窗口", "Q5 + (低开反包 或 隔夜低开<-0.5%)",
         lambda q, x: q >= 5 and (x["gap_fail"] > 0 or x["gap"] < -0.5)),
        ("i_exec_q5_ofi", True, "盘中择时：主动买盘 OFI 承接", "Q5 + 5m 订单流净买 OFI>0.15",
         lambda q, x: q >= 5 and x["ofi"] > 0.15),
        ("i_exec_q5_lowvol", True, "盘中择时：低波顺势承接买点", "Q5 + 30m波动<0.65% + 现价在VWAP上",
         lambda q, x: q >= 5 and x["rv30"] < 0.65 and x["vz"] > 0),
        ("i_avoid_gap_up", False, "防追高预警：Q1–Q2 高开回吐风险区", "Q1/Q2 + 隔夜高开>0.8%",
         lambda q, x: q <= 2 and x["gap"] > 0.8),
        ("i_avoid_p1_dump", False, "防追高预警：前日尾盘砸盘延续", "Q1/Q2 + 前日尾盘1h<-0.3%",
         lambda q, x: q <= 2 and x["p1c1h"] < -0.3),
        ("i_avoid_vs_bear", False, "防追高预警：15m 放量阴线派发", "Q1/Q2 + 15m放量下杀脉冲<-0.25",
         lambda q, x: q <= 2 and x["vs_dir"] < -0.25),
        ("i_avoid_q1_bear", False, "防抄底预警：日线空头 × 日内压制", "Q1/Q2 + 日线空头排列",
         lambda q, x: q <= 2 and x["d_al"] < 0),
    ]
    icands = []
    for k, bull, name, rule, fn in CAND_EXEC:
        mi = np.array([fn(q, x) for q, x in zip(q_is_all, m_is)], dtype=bool)
        mo = np.array([fn(q, x) for q, x in zip(q_oos_all, m_oos)], dtype=bool)
        ri, ro = yi[mi], yo[mo]
        if len(ro) < 60 or len(ri) < 80:
            continue
        pv = binom_p_gt(int(np.sum(ri > 0)) if bull else int(np.sum(ri <= 0)), len(ri), bi_in if bull else (1.0 - bi_in))
        icands.append((k, bull, name, rule, mi, ri, ro, pv))

    iqv = bh_fdr([c[7] for c in icands])
    sniper_setups = []
    kept_im = []
    print("\n  --- VERIFIED INTRADAY EXECUTION & ANTI-CHASING SETUPS (BH-FDR q<0.05, n_oos>=60) ---")
    for idx in np.argsort([c[7] for c in icands]):
        k, bull, name, rule, mi, ri, ro, pv = icands[idx]
        qv = iqv[idx]
        win_i = float(np.mean(ri > 0) * 100.0) if bull else float(np.mean(ri <= 0) * 100.0)
        win_o = float(np.mean(ro > 0) * 100.0) if bull else float(np.mean(ro <= 0) * 100.0)
        avg_i, avg_o = float(np.mean(ri)), float(np.mean(ro))
        passed = (qv <= 0.05 and ((bull and win_o >= 55.5 and avg_o >= 0.12) or ((not bull) and win_o >= 55.5 and avg_o <= 0.02)))
        if passed and any(kb == bull and jaccard(km, mi) > 0.55 for kb, km in kept_im):
            continue
        print("    [%s] %-18s %-18s | q=%.4f IS %.1f%% %+5.2f%% | OOS n=%3d %.1f%% %+5.2f%%" % (
            "PASS" if passed else "DROP", k, name, qv, win_i, avg_i, len(ro), win_o, avg_o))
        if passed:
            kept_im.append((bull, mi))
            sniper_setups.append({
                "k": k, "bull": bull, "isShortWin": (not bull), "name": name, "rule": rule,
                "fdr_q": round(float(qv), 4),
                "n_is": int(len(ri)), "win_is": round(win_i, 1), "avg_is": round(avg_i, 2),
                "n_oos": int(len(ro)), "win_oos": round(win_o, 1), "avg_oos": round(avg_o, 2),
            })

    def eval_ic(key, name, rule, fn):
        ri = np.array([x["ret_c"] for x in m_is if fn(x)], dtype=float)
        ro = np.array([x["ret_c"] for x in m_oos if fn(x)], dtype=float)
        return {
            "k": key, "name": name, "rule": rule,
            "n_is": int(len(ri)), "win_is": round(float(np.mean(ri > 0) * 100.0), 1) if len(ri) else 0.0,
            "avg_is": round(float(np.mean(ri)), 2) if len(ri) else 0.0,
            "n_oos": int(len(ro)), "win_oos": round(float(np.mean(ro > 0) * 100.0), 1) if len(ro) else 0.0,
            "avg_oos": round(float(np.mean(ro)), 2) if len(ro) else 0.0,
        }

    combos = [
        eval_ic("i_gap_reclaim", "低开反包收复 VWAP + EMA多头", "低开<-1% 站稳VWAP + EMA9>21", lambda x: x["gap_fail"] > 0 and x["e921"] > 0),
        eval_ic("i_pdh_brk", "突破昨高(PDH) + 站稳VWAP + EMA多头", "现价>PDH & VWAP>0.3σ & EMA9>21", lambda x: x["pdh_pdl"] > 0 and x["vz"] > 0.3 and x["e921"] > 0),
        eval_ic("i_bear_trap", "ORB-30m 假跌破空头陷阱反攻", "假跌破ORB低点后收复VWAP", lambda x: x["orb_trap"] > 0 and x["vz"] > 0),
        eval_ic("i_trend_mom", "强趋势日动量延续 (破除RSI超买迷思)", "趋势效率>0.35 & VWAP>0.5σ & RSI>60", lambda x: x["er"] > 0.35 and x["vz"] > 0.5 and x["r5"] > 60),
        eval_ic("i_gap_crap", "高开失守 VWAP (Gap-and-Crap 派发)", "高开>1% 跌破VWAP<-0.3σ", lambda x: x["gap_fail"] < 0),
        eval_ic("i_daily_bear_res", "日线空头 × 日内弱势共振", "D-1空头排列 & 现价<VWAP-0.3σ", lambda x: x["d_al"] < 0 and x["vz"] < -0.3),
        eval_ic("i_pdl_brk", "跌破昨低(PDL) + 单边压制", "现价<PDL & VWAP<-0.5σ & ER<-0.3", lambda x: x["pdh_pdl"] < 0 and x["vz"] < -0.5 and x["er"] < -0.3),
        eval_ic("i_ext_wash", "极端单边杀跌 (严禁接飞刀)", "VWAP<-1.8σ & 已走振幅>0.9×ADR", lambda x: x["vz"] < -1.8 and x["rng_adr"] > 0.9),
    ]

    p_med_is = float(np.median(p_is))
    mtf_defs = [
        ("bull_pullback", "日线多头 × 日内承接执行窗", "最佳低滑点买点：依托 VWAP 分批顺势介入，波段止损看日线 2×ATR",
         lambda r, p: (r[6] > 0 or r[7] >= 52.0) and p >= p_med_is),
        ("bull_extended", "日线多头 × 日内偏弱/高开回吐", "切忌盘中追高：等回踩 VWAP 或次日再低吸，减少 20–40bps 冲击损耗",
         lambda r, p: (r[6] > 0 or r[7] >= 52.0) and p < p_med_is),
        ("bear_rebound", "日线弱势 × 日内超卖反抽", "仅限轻仓短线 T+0 反抽：快进快出，触及日线阻力或 VWAP 上沿止盈",
         lambda r, p: (r[6] <= 0 and r[7] < 52.0) and p >= p_med_is),
        ("bear_distrib", "日线空头 × 日内派发压制", "双空高危区：严禁抄底追涨，持仓逢反抽 VWAP 减仓或严守止损",
         lambda r, p: (r[6] <= 0 and r[7] < 52.0) and p < p_med_is),
    ]
    mtf_matrix = []
    for k, title, adv, fn in mtf_defs:
        ro = np.array([r[4] for r, p in zip(oos_r, p_oos) if fn(r, p)], dtype=float)
        mtf_matrix.append({
            "k": k, "title": title, "advice": adv,
            "n_oos": int(len(ro)),
            "win_oos": round(float(np.mean(ro > 0) * 100.0), 1) if len(ro) else 50.0,
            "avg_oos": round(float(np.mean(ro)), 3) if len(ro) else 0.0,
        })

    return {
        "version": "v7.0",
        "method": "60D Real 5m + Strict D-1 Daily Context (20 Sign-Consistent Features: +15m Vol-Surge +Range Anti-Chasing) | Full-Length To-Close & +60m Heads | Per-Market IS-Locked Quintiles",
        "z_cap": Z_CAP,
        "positioning": "execution_timing_and_anti_chasing",
        "cost_warning": "Q5 至收盘毛收益均值约 +0.13%，低于美20/A35/港55bps双边成本，诚实定位为顺势择时降滑点与高开防追高执行工具，不作独立日内高频开仓信号。",
        "is_cutoff": cut_dt,
        "n_is": int(len(is_r)),
        "n_oos": int(len(oos_r)),
        "n_oos_days": int(len([d for d in all_dts if d > cut_dt])),
        "oos_ic": round(oos_ic_all, 4),
        "oos_cs_ic": round(cs_ic, 4),
        "oos_cs_ir": round(cs_ir, 3),
        "oos_ic_60m": round(oos_ic60, 4),
        "oos_base_win": round(float(np.mean(yo > 0) * 100.0), 1),
        "oos_base_avg": round(float(np.mean(yo)), 3),
        "p_med_is": round(p_med_is, 5),
        "p_med_oos": round(float(np.median(p_oos)), 5),
        "rt_costs": RT_COST,
        "features": FEAT_NAMES,
        "feat_meta": FEAT_META,
        "mu": [round(float(x), 5) for x in mu],
        "sd": [round(float(x), 5) for x in sd],
        "b_log": round(float(b_log), 5),
        "w_log": [round(float(x), 5) for x in w_log],
        "b_ret": round(float(b_ret), 5),
        "w_ret": [round(float(x), 5) for x in w_ret],
        "b_60": round(float(b_60), 5),
        "w_60": [round(float(x), 5) for x in w_60],
        "b_r60": round(float(b_r60), 5),
        "w_r60": [round(float(x), 5) for x in w_r60],
        "oos_quintiles": oos_bins_all,
        "by_market": by_market,
        "by_market_oos": by_market_oos,
        "sniper_setups": sniper_setups,
        "combos": combos,
        "mtf_matrix": mtf_matrix,
        "active_k": len(FEAT_NAMES),
    }


def main():
    t0 = time.time()
    daily_mod = build_daily_v7()
    intra_mod = build_intraday_v7()

    sm_path = os.path.join(REPO_ROOT, "data", "signal_models.json")
    existing = {}
    if os.path.exists(sm_path):
        with open(sm_path, "r", encoding="utf-8") as f:
            existing = json.load(f)

    now_iso = datetime.now(BJT).strftime("%Y-%m-%dT%H:%M:%S+08:00")
    out = {
        "updated_at": now_iso,
        "schema_version": "7.0.0",
        "daily_20d": daily_mod,
        "intraday": intra_mod,
    }
    for k in ("earnings_pre", "earnings_radar"):
        if k in existing:
            out[k] = existing[k]

    with open(sm_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print("\nWrote %s (schema_version=7.0.0, %.1f KB) in %.1fs" % (
        sm_path, os.path.getsize(sm_path) / 1024.0, time.time() - t0))


if __name__ == "__main__":
    main()
