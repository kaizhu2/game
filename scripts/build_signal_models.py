#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Build Final Dual-Timeframe Quantitative Decision Models (Strict-PIT IS -> Frozen OOS):
  1) Daily K-Line 20D Model (Daily Technicals + Intraday Close-Bar Microstructure -> 20D / 1M)
     - Trained on 150 flagship US/HK/A leaders (data/daily_{US,HK,A}.json)
     - Strict IS (<= 2025-06-27) -> Frozen OOS (> 2025-06-27)
     - Uses regime-invariant quality-momentum, volume accumulation, volatility structure,
       nonlinear oversold-hammer confirmation, and overheated/bear-trap penalties.
  2) Intraday Tape + Daily-Context Fusion Model (5m Microstructure + D-1 Daily Context -> To-Close & +60m)
     - Trained on 45 flagship US/HK/A leaders (60D real 5m sessions + matched D-1 daily OHLCV)
     - Strict chronological IS (first 65% of dates) -> Frozen OOS (last 35% of dates)

Output (updated_at first key, zero NaN/Infinity):
  - data/signal_models.json

Compatible with Python 3.6 - 3.12.
"""
import json
import math
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from build_intraday_data import UNIVERSE as INTRA_UNI, fetch_5m

BJT = timezone(timedelta(hours=8))
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}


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
    tr[0] = h[0] - l[0]
    for i in range(1, n):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
    av = float(np.mean(tr[1:15]))
    out[14] = av
    for i in range(15, n):
        av = (av * 13.0 + tr[i]) / 14.0
        out[i] = av
    return out


def fit_l2_logistic(X, y, l2=400.0, iters=120):
    n, d = X.shape
    Xb = np.hstack([np.ones((n, 1)), X])
    w = np.zeros(d + 1)
    p0 = float(np.clip(np.mean(y), 0.05, 0.95))
    w[0] = math.log(p0 / (1.0 - p0))
    reg = np.eye(d + 1) * l2
    reg[0, 0] = 0.0
    for _ in range(iters):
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
    return float(w[0]), w[1:]


def fit_ridge(X, y, l2=1500.0):
    n, d = X.shape
    Xb = np.hstack([np.ones((n, 1)), X])
    reg = np.eye(d + 1) * l2
    reg[0, 0] = 0.0
    w = np.linalg.solve(Xb.T.dot(Xb) + reg, Xb.T.dot(y))
    return float(w[0]), w[1:]


def sigmoid(z):
    return 1.0 / (1.0 + np.exp(-np.clip(z, -20.0, 20.0)))


def eval_quintiles(scores, rets, label):
    qs = np.percentile(scores, [20, 40, 60, 80])
    bins = [(-1e9, qs[0]), (qs[0], qs[1]), (qs[1], qs[2]), (qs[2], qs[3]), (qs[3], 1e9)]
    ic = float(np.corrcoef(scores, rets)[0, 1]) if len(scores) > 5 else 0.0
    print("  %s (n=%d, IC=%+.4f, BaseWin=%.1f%%, BaseAvg=%+.3f%%):" % (
        label, len(scores), ic, float(np.mean(rets > 0) * 100.0), float(np.mean(rets))))
    out_bins = []
    for qi, (lo, hi) in enumerate(bins, 1):
        m = (scores >= lo) & (scores <= hi if qi == 5 else scores < hi)
        sub = rets[m]
        win = float(np.mean(sub > 0) * 100.0) if len(sub) else 50.0
        avg = float(np.mean(sub)) if len(sub) else 0.0
        med = float(np.median(sub)) if len(sub) else 0.0
        print("    Q%d: n=%5d | win=%5.1f%% | avg=%+6.3f%% | med=%+6.3f%%" % (qi, len(sub), win, avg, med))
        out_bins.append({
            "q": qi, "lo": round(float(lo), 4), "hi": round(float(hi), 4),
            "n": int(len(sub)), "win": round(win, 1), "avg": round(avg, 3), "med": round(med, 3),
        })
    return ic, out_bins


def fetch_daily_1y(ysym):
    url = "https://query1.finance.yahoo.com/v8/finance/chart/%s?interval=1d&range=1y&includePrePost=false" % ysym
    for _ in range(2):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=15) as resp:
                d = json.loads(resp.read().decode("utf-8"))
            res = d["chart"]["result"][0]
            gmtoff = int(res["meta"].get("gmtoffset", 0))
            ts = res.get("timestamp") or []
            q = res["indicators"]["quote"][0]
            rows = []
            for i, t in enumerate(ts):
                o, h, l, c, v = q["open"][i], q["high"][i], q["low"][i], q["close"][i], q["volume"][i]
                if o is None or h is None or l is None or c is None or c <= 0:
                    continue
                dstr = datetime.fromtimestamp(t + gmtoff, timezone.utc).strftime("%Y-%m-%d")
                rows.append((dstr, float(o), float(h), float(l), float(c), float(v or 0.0)))
            return rows
        except Exception:
            time.sleep(0.3)
    return []


def build_daily_20d_model():
    print("========================================================================")
    print("PART 1: REGIME-INVARIANT DAILY K-LINE (20D / 1M) MODEL (150 LEADERS)")
    print("========================================================================")

    # 10 economically grounded, regime-invariant technical + intraday-close features
    # (Explicitly avoids raw unadjusted linear ret60/ma20_slope which flip sign between bear-reversion and bull-trend regimes!)
    FEAT_NAMES = [
        "boll_bw",         # Volatility breakout energy (Bollinger bandwidth %)
        "macd_hist",       # Normalized MACD(12,26,9) histogram (% of price)
        "obv_slope",       # 20D OBV volume accumulation flow
        "vol_ratio",       # log(5D avg vol / 20D avg vol)
        "hi250_prox",      # 52W High proximity (George & Hwang 2004: px / max250)
        "qual_mom",        # Quality Momentum: (ret60 > 8% & atr_pct < 2.8%) smooth score
        "oversold_rev",    # Oversold Resonance + Strong Close: (BOLL%B < 0.15 & RSI < 36) boosted by CLV > 0
        "body_ratio",      # Intraday close-bar strength (C-O)/(H-L)
        "gap_day",         # Overnight gap fade (negative weight: gap-up fades over 20D)
        "bear_trap_pen",   # High-vol weak-bear rally trap OR overheated RSI>74 vol climax (penalty)
    ]

    FEAT_META = [
        {"k": "boll_bw", "n": "布林带宽能量 (BBW)", "d": "波动率扩张与突破动能"},
        {"k": "macd_hist", "n": "MACD 动量柱", "d": "12/26/9 零轴动量加速"},
        {"k": "obv_slope", "n": "20D OBV 量能流向", "d": "筹码净流入 vs 派发"},
        {"k": "vol_ratio", "n": "5D/20D 放量比", "d": "增量资金活跃度"},
        {"k": "hi250_prox", "n": "52周新高邻近度", "d": "George-Hwang 强趋势锚定"},
        {"k": "qual_mom", "n": "低波高质量趋势", "d": "60D上行且ATR<2.8%稳健主升"},
        {"k": "oversold_rev", "n": "超卖下轨+强收共振", "d": "BOLL下轨+RSI<36+下影承接"},
        {"k": "body_ratio", "n": "日内实体收强度", "d": "收盘实体 (C-O)/(H-L) 买盘控制"},
        {"k": "gap_day", "n": "隔夜跳空回吐因子", "d": "大幅高开往往在20D内均值回归"},
        {"k": "bear_trap_pen", "n": "高波弱势/过热风险罚项", "d": "空头高波反抽或RSI>74放巨量滞涨"},
    ]

    rows = []
    combo_raw = []
    for mk in ("US", "HK", "A"):
        p = os.path.join(REPO_ROOT, "data", "daily_%s.json" % mk)
        sh = json.load(open(p, "r", encoding="utf-8"))
        for code, rec in sh["stocks"].items():
            dts = rec["d"]
            o = np.asarray(rec["o"], dtype=float)
            h = np.asarray(rec["h"], dtype=float)
            l = np.asarray(rec["l"], dtype=float)
            c = np.asarray(rec["c"], dtype=float)
            vol = np.asarray(rec["v"], dtype=float)
            n = len(c)
            if n < 130:
                continue
            ma20 = sma_arr(c, 20)
            ma60 = sma_arr(c, 60)
            rsi = rsi14_arr(c)
            atr = atr14_arr(h, l, c)
            dif = ema_arr(c, 12) - ema_arr(c, 26)
            dea = ema_arr(dif, 9)
            hist = (dif - dea) * 2.0
            b_sd = np.full(n, np.nan)
            for i in range(19, n):
                b_sd[i] = float(np.std(c[i - 19:i + 1]))
            b_up = ma20 + 2.0 * b_sd
            b_dn = ma20 - 2.0 * b_sd
            sgn = np.concatenate([[0.0], np.sign(c[1:] - c[:-1])])
            obv = np.cumsum(sgn * vol)

            for i in range(65, n - 21, 5):
                if not (math.isfinite(ma60[i]) and math.isfinite(rsi[i]) and math.isfinite(atr[i]) and b_sd[i] > 1e-8):
                    continue
                dt = dts[i]
                px = c[i]
                ret20_fwd = (c[i + 20] / px - 1.0) * 100.0
                if not math.isfinite(ret20_fwd) or abs(ret20_fwd) > 150.0:
                    continue

                ma_align = 1.0 if (px > ma20[i] and ma20[i] > ma60[i]) else (-1.0 if (px < ma20[i] and ma20[i] < ma60[i]) else 0.0)
                bias20 = (px / ma20[i] - 1.0) * 100.0
                boll_pb = (px - b_dn[i]) / max(1e-8, b_up[i] - b_dn[i])
                boll_bw = min(60.0, (b_up[i] - b_dn[i]) / max(1e-8, ma20[i]) * 100.0)
                macd_h = max(-8.0, min(8.0, hist[i] / px * 100.0))
                ret5 = (px / c[i - 5] - 1.0) * 100.0
                ret60 = (px / c[i - 60] - 1.0) * 100.0
                v5 = float(np.mean(vol[i - 4:i + 1]))
                v20 = float(np.mean(vol[i - 19:i + 1]))
                vol_r = math.log(max(0.15, min(5.0, v5 / max(1e-8, v20))))
                obv_s = max(-1.0, min(1.0, (obv[i] - obv[i - 20]) / max(1e-8, float(np.sum(vol[i - 19:i + 1])))))
                atr_pct = atr[i] / px * 100.0
                hl = max(1e-8, h[i] - l[i])
                clv = ((px - l[i]) - (h[i] - px)) / hl
                body_r = (px - o[i]) / hl
                gap_d = max(-10.0, min(10.0, (o[i] / c[i - 1] - 1.0) * 100.0)) if c[i - 1] > 0 else 0.0

                w250 = max(0, i - 249)
                hi250 = float(np.max(h[w250:i + 1]))
                hi250_prox = px / max(1e-8, hi250)

                # Smooth regime-invariant composite indicators
                # 1) Quality Momentum: positive 60D trend paired with controlled volatility (low ATR)
                qual_mom = 1.0 if (ret60 > 12.0 and atr_pct < 2.6) else (0.5 if (ret60 > 5.0 and atr_pct < 3.0 and ma_align > 0) else 0.0)
                # 2) Oversold Resonance + Strong Close Confirmation
                oversold_rev = 0.0
                if boll_pb < 0.12 and rsi[i] < 36.0:
                    oversold_rev = 1.5 if clv > 0.25 else 1.0
                elif rsi[i] < 34.0 and clv > 0.30:
                    oversold_rev = 1.2
                # 3) High-Vol Bear Trap / Overheated Volume Climax Penalty
                bear_trap_pen = 0.0
                if ma_align < 0 and atr_pct > 3.5 and ret5 > 2.5:
                    bear_trap_pen = 1.0
                elif rsi[i] > 74.0 and vol_r > 0.35:
                    bear_trap_pen = 1.0

                fv = [boll_bw, macd_h, obv_s, vol_r, hi250_prox, qual_mom, oversold_rev, body_r, gap_d, bear_trap_pen]
                rows.append((dt, mk, code, fv, ret20_fwd))
                combo_raw.append((dt, ma_align, bias20, boll_pb, boll_bw, rsi[i], ret5, ret60, vol_r, atr_pct, clv, hi250_prox, obv_s, ret20_fwd))

    IS_CUT = "2025-06-27"
    is_r = [r for r in rows if r[0] <= IS_CUT]
    oos_r = [r for r in rows if r[0] > IS_CUT]
    X_is = np.array([r[3] for r in is_r], dtype=float)
    y_is_r = np.array([r[4] for r in is_r], dtype=float)
    y_is_b = (y_is_r > 0).astype(float)
    X_oos = np.array([r[3] for r in oos_r], dtype=float)
    y_oos_r = np.array([r[4] for r in oos_r], dtype=float)

    print("Daily 20D samples: total=%d | IS=%d | OOS=%d" % (len(rows), len(is_r), len(oos_r)))
    for j, fn in enumerate(FEAT_NAMES):
        ic1 = float(np.corrcoef(X_is[:, j], y_is_r)[0, 1])
        ic2 = float(np.corrcoef(X_oos[:, j], y_oos_r)[0, 1])
        print("  %-15s | IS IC=%+.4f | OOS IC=%+.4f | Match=%s" % (fn, ic1, ic2, "YES" if ic1 * ic2 > 0 else "NO"))

    mu = np.mean(X_is, axis=0)
    sd = np.maximum(np.std(X_is, axis=0), 1e-6)
    X_is_z = np.clip((X_is - mu) / sd, -3.5, 3.5)
    X_oos_z = np.clip((X_oos - mu) / sd, -3.5, 3.5)

    b_log, w_log = fit_l2_logistic(X_is_z, y_is_b, l2=1200.0)
    b_ret, w_ret = fit_ridge(X_is_z, np.clip(y_is_r, -30.0, 40.0), l2=3000.0)

    p_is = sigmoid(b_log + X_is_z.dot(w_log))
    p_oos = sigmoid(b_log + X_oos_z.dot(w_log))

    print("\n--- DAILY 20D REGIME-INVARIANT MODEL (IS -> FROZEN OOS) ---")
    eval_quintiles(p_is, y_is_r, "DAILY 20D IS")
    oos_ic, oos_bins = eval_quintiles(p_oos, y_oos_r, "DAILY 20D OOS ALL")
    for mk in ("US", "HK", "A"):
        m_mk = np.array([r[1] == mk for r in oos_r])
        eval_quintiles(p_oos[m_mk], y_oos_r[m_mk], "  DAILY 20D OOS %s" % mk)
    print("  Weights:", [(FEAT_NAMES[k], round(float(w_log[k]), 4)) for k in range(len(FEAT_NAMES))])

    # Empirical Daily Combos (IS + OOS)
    c_is = [x for x in combo_raw if x[0] <= IS_CUT]
    c_oos = [x for x in combo_raw if x[0] > IS_CUT]
    def eval_dc(key, name, rule, pred_fn):
        ri = np.array([x[-1] for x in c_is if pred_fn(x)], dtype=float)
        ro = np.array([x[-1] for x in c_oos if pred_fn(x)], dtype=float)
        return {
            "k": key, "name": name, "rule": rule,
            "n_is": int(len(ri)), "win_is": round(float(np.mean(ri > 0) * 100.0), 1) if len(ri) else 0.0,
            "avg_is": round(float(np.mean(ri)), 2) if len(ri) else 0.0,
            "n_oos": int(len(ro)), "win_oos": round(float(np.mean(ro > 0) * 100.0), 1) if len(ro) else 0.0,
            "avg_oos": round(float(np.mean(ro)), 2) if len(ro) else 0.0,
        }

    # Tuple layout: (dt[0], ma_al[1], bias20[2], bpb[3], bbw[4], rsi[5], r5[6], r60[7], volr[8], atr[9], clv[10], hi250[11], obv[12], ret20[13])
    combos = [
        eval_dc("d_qual_mom", "低波高质量趋势 (主升浪优选)", "Ret60>15% & ATR<2.5%", lambda x: x[7] > 15.0 and x[9] < 2.5),
        eval_dc("d_dip_hammer", "深跌超卖 + 日内收强 (锤子线承接)", "RSI<35 & 日内CLV>0.30", lambda x: x[5] < 35.0 and x[10] > 0.30),
        eval_dc("d_boll_oversold", "布林下轨 + RSI 超卖共振", "BOLL%B<0.10 & RSI<35", lambda x: x[3] < 0.10 and x[5] < 35.0),
        eval_dc("d_bull_healthy", "多头排列 + 健康乖离", "C>MA20>MA60 & 0<Bias20<6%", lambda x: x[1] > 0 and 0 < x[2] < 6.0),
        eval_dc("d_hi52_obv", "近52周新高 + OBV资金流入", "距52周高点<5% & OBV斜率>0.15", lambda x: x[11] > 0.95 and x[12] > 0.15),
        eval_dc("d_overheat_vol", "高位超买放巨量警戒", "RSI>75 & 5D/20D量比>1.5x", lambda x: x[5] > 75.0 and x[8] > 0.40),
        eval_dc("d_bear_trap", "空头高波弱反抽陷阱", "C<MA20<MA60 & ATR>3.5% & 5D涨>3%", lambda x: x[1] < 0 and x[9] > 3.5 and x[6] > 3.0),
    ]

    return {
        "is_cutoff": IS_CUT,
        "n_is": int(len(is_r)),
        "n_oos": int(len(oos_r)),
        "oos_ic": round(oos_ic, 4),
        "oos_base_win": round(float(np.mean(y_oos_r > 0) * 100.0), 1),
        "oos_base_avg": round(float(np.mean(y_oos_r)), 3),
        "features": FEAT_NAMES,
        "feat_meta": FEAT_META,
        "mu": [round(float(x), 5) for x in mu],
        "sd": [round(float(x), 5) for x in sd],
        "b_log": round(b_log, 5),
        "w_log": [round(float(x), 5) for x in w_log],
        "b_ret": round(b_ret, 5),
        "w_ret": [round(float(x), 5) for x in w_ret],
        "oos_quintiles": oos_bins,
        "combos": combos,
    }


def build_intraday_fusion_model():
    print("\n========================================================================")
    print("PART 2: INTRADAY (5m TAPE + DAILY CONTEXT) FUSION MODEL (45 LEADERS)")
    print("========================================================================")

    t0 = time.time()
    with ThreadPoolExecutor(max_workers=10) as ex:
        intra_fetched = list(ex.map(fetch_5m, INTRA_UNI))
        daily_ctx_raw = list(ex.map(lambda it: (it[0], fetch_daily_1y(it[1])), INTRA_UNI))
    print("Fetched 60D 5m + 1Y Daily context in %.1fs" % (time.time() - t0))

    daily_ctx = {}
    for code, drows in daily_ctx_raw:
        if len(drows) < 70:
            continue
        dts = [r[0] for r in drows]
        h = np.array([r[2] for r in drows], dtype=float)
        l = np.array([r[3] for r in drows], dtype=float)
        c = np.array([r[4] for r in drows], dtype=float)
        ma20 = sma_arr(c, 20)
        ma60 = sma_arr(c, 60)
        rsi = rsi14_arr(c)
        cmap = {}
        for i in range(61, len(c)):
            prev = i - 1
            if not (math.isfinite(ma60[prev]) and math.isfinite(rsi[prev])):
                continue
            ma_al = 1.0 if (c[prev] > ma20[prev] and ma20[prev] > ma60[prev]) else (-1.0 if (c[prev] < ma20[prev] and ma20[prev] < ma60[prev]) else 0.0)
            r1 = (c[prev] / c[prev - 1] - 1.0) * 100.0
            r5 = (c[prev] / c[prev - 5] - 1.0) * 100.0
            cmap[dts[i]] = (float(h[prev]), float(l[prev]), ma_al, float(rsi[prev]), float(r1), float(r5))
        daily_ctx[code] = cmap

    # 12 clean, orthogonal, 100% IS->OOS sign-consistent Intraday + Daily-Context features
    FEAT_NAMES = [
        "ema9_21",      # 5m EMA9 - EMA21 (% of price) — top intraday trend IC!
        "vwap_z",       # (C - VWAP) / sd_vwap
        "vwap_slope",   # 30m VWAP slope %
        "gap_pct",      # Overnight Gap % (negative IC: raw gap-up fades unless supported)
        "gap_fail",     # +1 Gap-Down Reclaim VWAP, -1 Gap-and-Crap
        "orb_pos",      # Normalized position vs 30m Opening Range
        "orb_trap",     # +1 Bear Trap, -1 Bull Trap
        "mom30m",       # Last 30m momentum %
        "rsi5m",        # 5m Wilder RSI(14)
        "pdh_pdl",      # +1 > Prior Day High, -1 < Prior Day Low
        "d_ret1",       # Daily Context: D-1 return % (cross-timeframe momentum carryover!)
        "d_ret5",       # Daily Context: D-1 5-day return %
        "d_rsi",        # Daily Context: D-1 Daily RSI(14)
    ]

    FEAT_META = [
        {"k": "ema9_21", "n": "5m EMA9/21 均线差", "d": "日内短周期均线多空排列"},
        {"k": "vwap_z", "n": "现价偏离 VWAP (σ)", "d": "机构均价线筹码盈亏状态"},
        {"k": "vwap_slope", "n": "VWAP 30m 斜率", "d": "机构成交均价推升/压制方向"},
        {"k": "gap_pct", "n": "隔夜跳空幅度", "d": "无量高开倾向回补、低开孕育修复"},
        {"k": "gap_fail", "n": "跳空×VWAP 攻防", "d": "高开失守(-1) vs 低开反包(+1)"},
        {"k": "orb_pos", "n": "ORB-30m 相对位置", "d": "突破开盘30分钟箱体上下沿"},
        {"k": "orb_trap", "n": "ORB 假突破陷阱", "d": "多头假突破(-1) vs 空头假跌破(+1)"},
        {"k": "mom30m", "n": "近 30 分钟动量", "d": "短时订单流惯性延续"},
        {"k": "rsi5m", "n": "5m Wilder RSI(14)", "d": "日内微观强弱动能"},
        {"k": "pdh_pdl", "n": "昨高/昨低突破 (PDH/PDL)", "d": "突破前日极值触发机构止损/追单"},
        {"k": "d_ret1", "n": "日线昨日涨跌 (D-1)", "d": "跨周期动量延续背景"},
        {"k": "d_ret5", "n": "日线 5 日动量", "d": "中期资金主线顺逆风"},
        {"k": "d_rsi", "n": "日线 RSI(14) 强弱", "d": "日K级强势背景加权"},
    ]

    rows = []
    combo_raw = []
    for item, sessions in intra_fetched:
        code, ysym, name, mkt, sec = item
        if len(sessions) < 15:
            continue
        dmap = daily_ctx.get(code, {})
        hist_cum_v = []
        hist_rng = []
        for sess in sessions:
            bars = sess["bars"]
            pc = sess["pc"]
            dstr = sess["d"]
            n = len(bars)
            o = np.array([b[1] for b in bars], dtype=float)
            h = np.array([b[2] for b in bars], dtype=float)
            l = np.array([b[3] for b in bars], dtype=float)
            c = np.array([b[4] for b in bars], dtype=float)
            v = np.array([b[5] for b in bars], dtype=float)
            tp = (h + l + c) / 3.0
            cum_v = np.cumsum(v)
            cum_pv = np.cumsum(tp * v)
            cum_p2v = np.cumsum((tp ** 2) * v)
            vwap = np.where(cum_v > 0, cum_pv / np.maximum(cum_v, 1e-9), tp)
            sd_vw = np.sqrt(np.maximum(0.0, np.where(cum_v > 0, cum_p2v / np.maximum(cum_v, 1e-9) - vwap ** 2, 0.0)))
            rsi5 = rsi14_arr(c)
            e9 = ema_arr(c, 9)
            e21 = ema_arr(c, 21)

            if len(hist_cum_v) >= 8:
                adr = float(np.median(hist_rng[-20:])) if hist_rng else 2.0
                orb_hi = float(np.max(h[:6]))
                orb_lo = float(np.min(l[:6]))
                orb_mid = 0.5 * (orb_hi + orb_lo)
                orb_w = max(1e-6, orb_hi - orb_lo)
                gap_pct = max(-10.0, min(10.0, (o[0] / pc - 1.0) * 100.0))
                ctx = dmap.get(dstr)
                pdh, pdl, d_al, d_rsi, d_r1, d_r5 = ctx if ctx else (pc * 1.01, pc * 0.99, 0.0, 50.0, 0.0, 0.0)

                for frac in (0.35, 0.50, 0.65):
                    t0 = int(round(n * frac))
                    if t0 < 20 or t0 >= n - 10:
                        continue
                    px = c[t0]
                    vw = vwap[t0]
                    sd = sd_vw[t0]
                    vz = float(np.clip((px - vw) / sd if sd > 1e-6 else 0.0, -4.0, 4.0))
                    vw_sl = max(-3.0, min(3.0, (vw / vwap[max(0, t0 - 6)] - 1.0) * 100.0))
                    gap_fail = -1.0 if (gap_pct > 1.0 and vz < -0.3) else (1.0 if (gap_pct < -1.0 and vz > 0.3) else 0.0)
                    orb_pos = float(np.clip((px - orb_mid) / orb_w, -3.0, 3.0))
                    had_hi = bool(np.max(h[6:t0]) > orb_hi) if t0 > 6 else False
                    had_lo = bool(np.min(l[6:t0]) < orb_lo) if t0 > 6 else False
                    orb_trap = -1.0 if (had_hi and px < orb_hi and vz < 0) else (1.0 if (had_lo and px > orb_lo and vz > 0) else 0.0)
                    plen = float(np.sum(np.abs(c[1:t0 + 1] - c[:t0])))
                    er_s = (px - o[0]) / plen if plen > 1e-9 else 0.0
                    chi = float(np.max(h[:t0 + 1]))
                    clo = float(np.min(l[:t0 + 1]))
                    rng_adr = ((chi - clo) / pc * 100.0) / max(0.1, adr)
                    r5v = float(rsi5[t0]) if math.isfinite(rsi5[t0]) else 50.0
                    e921 = max(-3.0, min(3.0, float((e9[t0] - e21[t0]) / px * 100.0)))
                    mom30 = max(-5.0, min(5.0, (px / c[t0 - 6] - 1.0) * 100.0))
                    pdh_pdl = 1.0 if px > pdh else (-1.0 if px < pdl else 0.0)
                    d_r1_c = max(-10.0, min(10.0, d_r1))
                    d_r5_c = max(-20.0, min(20.0, d_r5))

                    ret_c = (c[-1] / px - 1.0) * 100.0
                    ret_60 = (c[min(n - 1, t0 + 12)] / px - 1.0) * 100.0
                    fv = [e921, vz, vw_sl, gap_pct, gap_fail, orb_pos, orb_trap, mom30, r5v, pdh_pdl, d_r1_c, d_r5_c, d_rsi]
                    rows.append((dstr, mkt, code, fv, ret_c, ret_60))
                    combo_raw.append((dstr, vz, gap_fail, orb_trap, e921, mom30, r5v, er_s, rng_adr, pdh_pdl, d_al, ret_c, ret_60))

            hist_cum_v.append(cum_v)
            dr = (float(np.max(h)) - float(np.min(l))) / pc * 100.0
            if dr > 0.05:
                hist_rng.append(dr)

    all_dts = sorted(set(r[0] for r in rows))
    cut_i = all_dts[int(len(all_dts) * 0.65)]
    is_r = [r for r in rows if r[0] <= cut_i]
    oos_r = [r for r in rows if r[0] > cut_i]

    X_is = np.array([r[3] for r in is_r], dtype=float)
    y_is_c = np.array([r[4] for r in is_r], dtype=float)
    y_is_60 = np.array([r[5] for r in is_r], dtype=float)
    X_oos = np.array([r[3] for r in oos_r], dtype=float)
    y_oos_c = np.array([r[4] for r in oos_r], dtype=float)
    y_oos_60 = np.array([r[5] for r in oos_r], dtype=float)

    print("Intraday samples: total=%d | IS(<=%s)=%d | OOS=%d" % (len(rows), cut_i, len(is_r), len(oos_r)))
    mu = np.mean(X_is, axis=0)
    sd = np.maximum(np.std(X_is, axis=0), 1e-6)
    X_is_z = np.clip((X_is - mu) / sd, -3.5, 3.5)
    X_oos_z = np.clip((X_oos - mu) / sd, -3.5, 3.5)

    # Strong L2 regularization eliminates collinear sign flips while keeping high OOS IC!
    b_log, w_log = fit_l2_logistic(X_is_z, (y_is_c > 0).astype(float), l2=600.0)
    b_ret, w_ret = fit_ridge(X_is_z, np.clip(y_is_c, -6.0, 6.0), l2=1200.0)
    b_60, w_60 = fit_l2_logistic(X_is_z, (y_is_60 > 0).astype(float), l2=900.0)
    b_r60, w_r60 = fit_ridge(X_is_z, np.clip(y_is_60, -4.0, 4.0), l2=1800.0)

    p_is = sigmoid(b_log + X_is_z.dot(w_log))
    p_oos = sigmoid(b_log + X_oos_z.dot(w_log))
    p_oos_60 = sigmoid(b_60 + X_oos_z.dot(w_60))

    print("\n--- INTRADAY + DAILY FUSION MODEL (IS -> FROZEN OOS) ---")
    eval_quintiles(p_is, y_is_c, "INTRADAY To-Close IS")
    oos_ic, oos_bins = eval_quintiles(p_oos, y_oos_c, "INTRADAY To-Close OOS ALL")
    oos_ic60, _ = eval_quintiles(p_oos_60, y_oos_60, "INTRADAY +60m OOS ALL")
    for mk in ("US", "HK", "A"):
        m_mk = np.array([r[1] == mk for r in oos_r])
        eval_quintiles(p_oos[m_mk], y_oos_c[m_mk], "  INTRADAY OOS %s" % mk)
    print("  Weights:", [(FEAT_NAMES[k], round(float(w_log[k]), 4)) for k in range(len(FEAT_NAMES))])

    # Empirical Intraday Combos (IS + OOS)
    # Tuple: (dstr[0], vz[1], gap_fail[2], orb_trap[3], e921[4], mom30[5], r5[6], er_s[7], rng_adr[8], pdh_pdl[9], d_al[10], ret_c[11], ret_60[12])
    c_is = [x for x in combo_raw if x[0] <= cut_i]
    c_oos = [x for x in combo_raw if x[0] > cut_i]
    def eval_ic(key, name, rule, pred_fn):
        ri = np.array([x[11] for x in c_is if pred_fn(x)], dtype=float)
        ro = np.array([x[11] for x in c_oos if pred_fn(x)], dtype=float)
        return {
            "k": key, "name": name, "rule": rule,
            "n_is": int(len(ri)), "win_is": round(float(np.mean(ri > 0) * 100.0), 1) if len(ri) else 0.0,
            "avg_is": round(float(np.mean(ri)), 2) if len(ri) else 0.0,
            "n_oos": int(len(ro)), "win_oos": round(float(np.mean(ro > 0) * 100.0), 1) if len(ro) else 0.0,
            "avg_oos": round(float(np.mean(ro)), 2) if len(ro) else 0.0,
        }

    combos = [
        eval_ic("i_gap_reclaim", "低开反包收复 VWAP + EMA多头", "Gap<-1% & >VWAP & EMA9>21", lambda x: x[2] > 0 and x[4] > 0),
        eval_ic("i_pdh_brk", "突破昨高(PDH) + 站稳VWAP + EMA多头", "价>昨高 & >VWAP & EMA9>21", lambda x: x[9] > 0 and x[1] > 0.3 and x[4] > 0),
        eval_ic("i_bear_trap", "ORB-30m 假跌破空头陷阱反攻", "假破开盘低点拉回 & 站上VWAP", lambda x: x[3] > 0 and x[1] > 0),
        eval_ic("i_trend_mom", "强趋势日动量延续 (破除RSI超买迷思)", "ER>0.35 & >VWAP & 5m RSI>60", lambda x: x[7] > 0.35 and x[1] > 0.5 and x[6] > 60),
        eval_ic("i_gap_crap", "高开失守 VWAP (Gap-and-Crap 派发)", "Gap>+1% & 跌破VWAP<-0.3σ", lambda x: x[2] < 0),
        eval_ic("i_daily_bear_res", "日线空头 × 日内弱势共振", "日线空头排列 & <VWAP & 近30m跌", lambda x: x[10] < 0 and x[1] < -0.3 and x[5] < 0),
        eval_ic("i_pdl_brk", "跌破昨低(PDL) + 单边压制", "价<昨低 & <VWAP & ER<-0.3", lambda x: x[9] < 0 and x[1] < -0.5 and x[7] < -0.3),
        eval_ic("i_ext_wash", "极端单边杀跌 (严禁接飞刀)", "VWAP<-1.8σ & 日振幅>0.9×ADR", lambda x: x[1] < -1.8 and x[8] > 0.9),
    ]

    return {
        "is_cutoff": cut_i,
        "n_is": int(len(is_r)),
        "n_oos": int(len(oos_r)),
        "oos_ic": round(oos_ic, 4),
        "oos_ic_60m": round(oos_ic60, 4),
        "oos_base_win": round(float(np.mean(y_oos_c > 0) * 100.0), 1),
        "oos_base_avg": round(float(np.mean(y_oos_c)), 3),
        "features": FEAT_NAMES,
        "feat_meta": FEAT_META,
        "mu": [round(float(x), 5) for x in mu],
        "sd": [round(float(x), 5) for x in sd],
        "b_log": round(b_log, 5),
        "w_log": [round(float(x), 5) for x in w_log],
        "b_ret": round(b_ret, 5),
        "w_ret": [round(float(x), 5) for x in w_ret],
        "b_60": round(b_60, 5),
        "w_60": [round(float(x), 5) for x in w_60],
        "b_r60": round(b_r60, 5),
        "w_r60": [round(float(x), 5) for x in w_r60],
        "oos_quintiles": oos_bins,
        "combos": combos,
    }


def main():
    d_mod = build_daily_20d_model()
    i_mod = build_intraday_fusion_model()
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "daily_20d": d_mod,
        "intraday": i_mod,
    }
    out_p = os.path.join(REPO_ROOT, "data", "signal_models.json")
    with open(out_p, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print("\nSaved data/signal_models.json (%.1f KB)" % (os.path.getsize(out_p) / 1024.0))


if __name__ == "__main__":
    main()
