#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WorkBuddy Game — Cross-Stock 5-Year Historical Analogue Binary Index Builder (v3.0).

Reads all ~1,496 stocks from data/daily_5y_shards/ and compiles 3 compact per-market
binary indices (analogue_A.bin, analogue_HK.bin, analogue_US.bin + analogue_meta.json)
for <20ms browser-side cross-stock Top-20 weighted analogue matching in game/radar/.

v3.0 institutional upgrades (strict PIT OOS benchmark verified vs v2.0 across US/HK/A):
  1. Magnitude-Preserving RBF/Euclidean State Encoding:
     - v2.0 unit-normalized `state8` (`z / ||z||`), destroying magnitude (+2% bias matched
       +20% overextension at 100% cosine!).
     - v3.0 stores quantized z-scores `clip(round(z * 36), -127, 127)` in the exact same
       8 x int8 bytes (0.028 sigma precision over [-3.5, +3.5]), enabling true RBF kernel
       `exp(-||z_q - z_c||^2 / (2 * 3.0^2))` + path correlation `0.35 * 0.5*(pCorr+1) + 0.65 * rbf`.
  2. Strict IS-Locked Standardization (`dt <= 2025-06-27`):
     - Eliminates v2.0 full-sample `mu`/`sd` look-ahead bias.
  3. Macro-Date Diversity Cap (<= 2 matches per 14-calendar-day window):
     - Prevents 15/20 matches crowding into a single historical macro event week.
  4. Embedded Strict-PIT OOS Benchmark Stats:
     - Computes and stores verified OOS IC, MAE, Hit-Rate, and Q5-Q1 spread per market
       inside `analogue_meta.json` so `radar/` discloses real empirical reliability.

Binary record layout (52 bytes, little-endian `<HH20b8b20b`):
  - stock_idx : uint16
  - date_idx  : uint16
  - path20    : 20 x int8 (zero-mean unit-norm 20D close path * 127)
  - state8    :  8 x int8 (IS-standardized z-score * 36, clipped to [-126, +126])
  - fwd20     : 20 x int8 (T+1..T+20 excess % return vs market * 2, i.e. 0.5% steps)
"""

import datetime
import json
import math
import os
import struct
import time

import numpy as np

GAME_REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARD_DIR = os.path.join(GAME_REPO, "data", "daily_5y_shards")
INDEX_PATH = os.path.join(SHARD_DIR, "index.json")
META_OUT = os.path.join(SHARD_DIR, "analogue_meta.json")
UNIVERSE_PATH = os.path.normpath(os.path.join(GAME_REPO, "..", "workbuddy", "shared", "universe.json"))
DAILY_INDEX_PATH = os.path.join(GAME_REPO, "data", "daily_index.json")

BJT = datetime.timezone(datetime.timedelta(hours=8))
REC_FMT = "<HH20b8b20b"
REC_SIZE = struct.calcsize(REC_FMT)  # 52 bytes
STEP_DAYS = 8
IS_CUT = "2025-06-27"
Z_QUANT = 36.0
RBF_SIGMA = 3.0
PATH_WEIGHT = 0.35
DATE_WINDOW_DAYS = 14
MAX_PER_DATE_WIN = 2


def now_bjt_str():
    return datetime.datetime.now(BJT).strftime("%Y-%m-%d %H:%M")


def rankdata_avg(a):
    a = np.asarray(a, dtype=float)
    order = np.argsort(a, kind="mergesort")
    sa = a[order]
    r = np.empty(len(a), dtype=float)
    i = 0
    while i < len(a):
        j = i
        while j + 1 < len(a) and sa[j + 1] == sa[i]:
            j += 1
        r[order[i:j + 1]] = 0.5 * (i + j) + 1.0
        i = j + 1
    return r


def spearman(x, y):
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    m = np.isfinite(x) & np.isfinite(y)
    if np.sum(m) < 20:
        return 0.0
    x, y = x[m], y[m]
    if float(np.std(x)) < 1e-12 or float(np.std(y)) < 1e-12:
        return 0.0
    rx, ry = rankdata_avg(x), rankdata_avg(y)
    rx -= rx.mean()
    ry -= ry.mean()
    return float(np.sum(rx * ry) / math.sqrt(float(np.sum(rx * rx) * np.sum(ry * ry))))


def load_name_map():
    names = {}
    if os.path.exists(DAILY_INDEX_PATH):
        try:
            di = json.loads(open(DAILY_INDEX_PATH, "r", encoding="utf-8").read())
            for it in di.get("items", []):
                if it.get("c") and it.get("n"):
                    names[str(it["c"])] = str(it["n"])
        except Exception:
            pass
    if os.path.exists(UNIVERSE_PATH):
        try:
            u = json.loads(open(UNIVERSE_PATH, "r", encoding="utf-8").read())
            for k in ("a", "hk", "us"):
                for it in u.get(k, []):
                    c = str(it.get("code", "")).strip()
                    n = str(it.get("name", "")).strip()
                    if c and n and c not in names:
                        names[c] = n
        except Exception:
            pass
    return names


def sma_np(arr, w):
    n = len(arr)
    out = np.full(n, np.nan, dtype=float)
    if n < w:
        return out
    cs = np.cumsum(np.insert(arr, 0, 0.0))
    out[w - 1:] = (cs[w:] - cs[:-w]) / float(w)
    return out


def ema_np(arr, p):
    n = len(arr)
    out = np.empty(n, dtype=float)
    if n == 0:
        return out
    k = 2.0 / (p + 1.0)
    out[0] = arr[0]
    for i in range(1, n):
        out[i] = arr[i] * k + out[i - 1] * (1.0 - k)
    return out


def rsi14_np(c):
    n = len(c)
    out = np.full(n, 50.0, dtype=float)
    if n < 16:
        return out
    diff = np.diff(c)
    up = np.where(diff > 0, diff, 0.0)
    dn = np.where(diff < 0, -diff, 0.0)
    au = float(np.mean(up[:14]))
    ad = float(np.mean(dn[:14]))
    out[14] = 100.0 if ad < 1e-12 else (100.0 - 100.0 / (1.0 + au / ad))
    for i in range(15, n):
        au = (au * 13.0 + up[i - 1]) / 14.0
        ad = (ad * 13.0 + dn[i - 1]) / 14.0
        out[i] = 100.0 if ad < 1e-12 else (100.0 - 100.0 / (1.0 + au / ad))
    return out


def compute_market_fwd20_means(stocks_dict):
    sum_by_dt = {}
    cnt_by_dt = {}
    for code, rec in stocks_dict.items():
        d = rec.get("d") or []
        c = np.asarray(rec.get("c") or [], dtype=float)
        v = np.asarray(rec.get("v") or [], dtype=float)
        n = len(c)
        if n < 90:
            continue
        dr = np.zeros(n, dtype=float)
        dr[1:] = np.where(c[:-1] > 0, c[1:] / c[:-1] - 1.0, 0.0)
        bad_jump = (dr > 1.5) | (dr < -0.65)
        for i in range(20, n - 20):
            px = c[i]
            if not (px >= 1.0 and v[i] > 0) or np.any(bad_jump[i + 1:i + 21]):
                continue
            fwd = (c[i + 1:i + 21] / px - 1.0) * 100.0
            if not np.all(np.isfinite(fwd)):
                continue
            fwd_c = np.clip(fwd, -60.0, 120.0)
            dt = d[i]
            if dt not in sum_by_dt:
                sum_by_dt[dt] = fwd_c.copy()
                cnt_by_dt[dt] = 1
            else:
                sum_by_dt[dt] += fwd_c
                cnt_by_dt[dt] += 1
    return {dt: s_arr / float(cnt_by_dt[dt]) for dt, s_arr in sum_by_dt.items() if cnt_by_dt[dt] >= 15}


def compute_oos_benchmark(packed):
    """Run strict-PIT OOS benchmark on quantized int8 records (exact match to browser math)."""
    oos_idx = [i for i, x in enumerate(packed) if x[1] > IS_CUT]
    if len(oos_idx) < 100:
        return {"ic": 0.0, "mae": 0.0, "hit": 50.0, "q5_q1": 0.0, "n_queries": 0}
    rng = np.random.RandomState(42)
    q_idx = rng.choice(oos_idx, size=min(1000, len(oos_idx)), replace=False)

    P = np.vstack([x[2] for x in packed]).astype(np.float32) / 127.0
    Z = np.vstack([x[3] for x in packed]).astype(np.float32) / float(Z_QUANT)
    Z2 = np.sum(Z * Z, axis=1)
    ords = np.array([datetime.date(int(x[1][:4]), int(x[1][5:7]), int(x[1][8:10])).toordinal() for x in packed], dtype=np.int32)
    sids = np.array([x[0] for x in packed], dtype=np.int32)
    y_ex = np.array([float(x[4][19]) * 0.5 for x in packed], dtype=np.float32)

    Pq = P[q_idx]
    Zq = Z[q_idx]
    Zq2 = Z2[q_idx]
    p_dot = Pq.dot(P.T)
    d2 = np.maximum(0.0, Zq2[:, None] + Z2[None, :] - 2.0 * Zq.dot(Z.T))
    sim = PATH_WEIGHT * (0.5 * (p_dot + 1.0)) + (1.0 - PATH_WEIGHT) * np.exp(-d2 / (2.0 * RBF_SIGMA * RBF_SIGMA))
    valid = ords[None, :] <= (ords[q_idx][:, None] - 35)
    sim = np.where(valid, sim, -9.0)

    k_cand = min(220, sim.shape[1])
    part = np.argpartition(-sim, k_cand - 1, axis=1)[:, :k_cand]
    preds, trues = [], []
    for qi_pos in range(len(q_idx)):
        idxs = part[qi_pos]
        vals = sim[qi_pos, idxs]
        ord_k = np.argsort(-vals)
        used_s = set()
        win_cnt = {}
        w_sum = 0.0
        y_sum = 0.0
        n_pick = 0
        for j in ord_k:
            sv = float(vals[j])
            if sv < -5.0:
                break
            ci = int(idxs[j])
            sid = int(sids[ci])
            if sid in used_s:
                continue
            wb = int(ords[ci]) // DATE_WINDOW_DAYS
            if win_cnt.get(wb, 0) >= MAX_PER_DATE_WIN:
                continue
            win_cnt[wb] = win_cnt.get(wb, 0) + 1
            used_s.add(sid)
            w = max(0.01, sv)
            w_sum += w
            y_sum += w * float(y_ex[ci])
            n_pick += 1
            if n_pick >= 20:
                break
        if n_pick >= 5:
            preds.append(y_sum / w_sum)
            trues.append(float(y_ex[q_idx[qi_pos]]))
    preds, trues = np.array(preds), np.array(trues)
    q20, q80 = np.percentile(preds, [20, 80])
    return {
        "ic": round(spearman(preds, trues), 4),
        "mae": round(float(np.mean(np.abs(preds - trues))), 2),
        "hit": round(float(np.mean((preds > 0) == (trues > 0)) * 100.0), 1),
        "q5_q1": round(float(np.mean(trues[preds >= q80]) - np.mean(trues[preds <= q20])), 2),
        "n_queries": int(len(preds)),
    }


def extract_market_records(mkt, stocks_dict, name_map):
    mkt_fwd20 = compute_market_fwd20_means(stocks_dict)
    stocks_list = []
    raw_cands = []

    for code in sorted(stocks_dict.keys()):
        rec = stocks_dict[code]
        d = rec.get("d") or []
        c = np.asarray(rec.get("c") or [], dtype=float)
        h = np.asarray(rec.get("h") or [], dtype=float)
        v = np.asarray(rec.get("v") or [], dtype=float)
        n = len(c)
        if n < 100:
            continue
        s_idx = len(stocks_list)
        stocks_list.append([code, name_map.get(code, code)])

        ma20 = sma_np(c, 20)
        ma60 = sma_np(c, 60)
        rsi = rsi14_np(c)
        dif = ema_np(c, 12) - ema_np(c, 26)
        dea = ema_np(dif, 9)
        hist = (dif - dea) * 2.0

        dr = np.zeros(n, dtype=float)
        dr[1:] = np.where(c[:-1] > 0, c[1:] / c[:-1] - 1.0, 0.0)
        bad_bar = (dr > 1.5) | (dr < -0.65) | (c < 1.0) | (v <= 0)

        for i in range(65, n - 20, STEP_DAYS):
            if bad_bar[i] or np.any(bad_bar[i - 19:i + 1]):
                continue
            if np.any((dr[i + 1:i + 21] > 1.5) | (dr[i + 1:i + 21] < -0.65)):
                continue
            px = c[i]
            if not (px >= 1.0 and math.isfinite(ma60[i]) and ma60[i] > 0 and math.isfinite(ma20[i]) and ma20[i] > 0):
                continue
            base = c[i - 19]
            if not (base > 0):
                continue
            p_vec = c[i - 19:i + 1] / base - 1.0
            p_vec = p_vec - np.mean(p_vec)
            p_norm = float(np.linalg.norm(p_vec))
            if p_norm < 1e-6:
                continue
            p_u = np.clip(np.round((p_vec / p_norm) * 127.0), -127, 127).astype(np.int8)

            bias20 = (px / ma20[i] - 1.0) * 100.0
            bias60 = (px / ma60[i] - 1.0) * 100.0
            b_sd = float(np.std(c[i - 19:i + 1]))
            b_up = ma20[i] + 2.0 * b_sd
            b_dn = ma20[i] - 2.0 * b_sd
            pct_b = (px - b_dn) / (b_up - b_dn) if (b_up > b_dn) else 0.5
            m_h = max(-6.0, min(6.0, float(hist[i]) / px * 100.0))
            r_v = float(rsi[i])
            v20 = float(np.sum(v[i - 19:i + 1]))
            v5 = float(np.sum(v[i - 4:i + 1]))
            vol_r = math.log(max(0.2, min(4.0, (v5 / 5.0) / (v20 / 20.0) if v20 > 0 else 1.0)))
            c_prev = c[i - 20:i]
            c_cur = c[i - 19:i + 1]
            rets20 = np.where(c_prev > 0, c_cur / c_prev - 1.0, 0.0)
            rv20 = math.sqrt(float(np.mean(rets20 * rets20))) * 100.0
            hi250 = float(np.max(h[max(0, i - 249):i + 1]))
            hi_prox = px / hi250 if hi250 > 0 else 0.85

            st8 = np.array([bias20, bias60, r_v, pct_b, m_h, rv20, vol_r, hi_prox], dtype=float)
            if not np.all(np.isfinite(st8)):
                continue

            fwd_pct = (c[i + 1:i + 21] / px - 1.0) * 100.0
            if not np.all(np.isfinite(fwd_pct)):
                continue
            dt = d[i]
            mkt_curve = mkt_fwd20.get(dt)
            fwd_ex = (fwd_pct - mkt_curve) if (mkt_curve is not None) else fwd_pct
            fwd_i8 = np.clip(np.round(fwd_ex * 2.0), -127, 127).astype(np.int8)
            raw_cands.append((s_idx, dt, p_u, st8, fwd_i8))

    if not raw_cands:
        return stocks_list, [], [0.0] * 8, [1.0] * 8, {}

    # STRICT IS-LOCKED standardization (dt <= IS_CUT) so historical replay has zero standardization leak!
    mat = np.vstack([x[3] for x in raw_cands])
    is_mask = np.array([x[1] <= IS_CUT for x in raw_cands], dtype=bool)
    mat_is = mat[is_mask] if int(np.sum(is_mask)) >= 500 else mat
    lo_q = np.percentile(mat_is, 1, axis=0)
    hi_q = np.percentile(mat_is, 99, axis=0)
    mat_c = np.clip(mat_is, lo_q, hi_q)
    mu = np.mean(mat_c, axis=0)
    sd = np.maximum(1e-6, np.std(mat_c, axis=0))

    # v3.0 MAGNITUDE-PRESERVING quantized z-score encoding (int8: z * 36 over [-3.5, +3.5])
    z = np.clip((mat - mu) / sd, -3.5, 3.5)
    st_i8 = np.clip(np.round(z * Z_QUANT), -127, 127).astype(np.int8)

    packed = [(s_idx, dt, p_u, st_i8[k], fwd_i8) for k, (s_idx, dt, p_u, _, fwd_i8) in enumerate(raw_cands)]
    bench = compute_oos_benchmark(packed)
    return stocks_list, packed, [round(float(x), 5) for x in mu], [round(float(x), 5) for x in sd], bench


def main():
    t0 = time.time()
    if not os.path.exists(INDEX_PATH):
        print("[SKIP] %s not found." % INDEX_PATH)
        return
    idx = json.loads(open(INDEX_PATH, "r", encoding="utf-8").read())
    by_code = idx.get("by_code") or {}
    if not by_code:
        print("[SKIP] index.json empty.")
        return

    name_map = load_name_map()
    by_mkt = {"A": {}, "HK": {}, "US": {}}
    loaded_shards = {}
    for code, sh_fn in by_code.items():
        if sh_fn not in loaded_shards:
            p = os.path.join(SHARD_DIR, sh_fn)
            loaded_shards[sh_fn] = json.loads(open(p, "r", encoding="utf-8").read()).get("stocks", {}) if os.path.exists(p) else {}
        mk = sh_fn.split("_")[0].upper()
        if mk in by_mkt and code in loaded_shards[sh_fn]:
            by_mkt[mk][code] = loaded_shards[sh_fn][code]

    all_dates_set = set()
    mkt_results = {}
    for mk in ("A", "HK", "US"):
        stocks_list, packed, mu, sd, bench = extract_market_records(mk, by_mkt[mk], name_map)
        mkt_results[mk] = (stocks_list, packed, mu, sd, bench)
        for item in packed:
            all_dates_set.add(item[1])

    all_dates = sorted(all_dates_set)
    date_to_idx = {d: i for i, d in enumerate(all_dates)}

    meta = {
        "updated_at": now_bjt_str(),
        "schema_version": "3.0.0",
        "fwd_mode": "excess",
        "state_mode": "rbf_z36",
        "z_quant": Z_QUANT,
        "rbf_sigma": RBF_SIGMA,
        "path_weight": PATH_WEIGHT,
        "date_window_days": DATE_WINDOW_DAYS,
        "max_per_date_win": MAX_PER_DATE_WIN,
        "is_cutoff": IS_CUT,
        "rec_bytes": REC_SIZE,
        "step_days": STEP_DAYS,
        "fwd_scale": 0.5,
        "dates": all_dates,
        "markets": {},
    }

    for mk in ("A", "HK", "US"):
        stocks_list, packed, mu, sd, bench = mkt_results[mk]
        bin_name = "analogue_%s.bin" % mk
        bin_path = os.path.join(SHARD_DIR, bin_name)
        tmp_path = bin_path + ".tmp"
        buf = bytearray(len(packed) * REC_SIZE)
        off = 0
        for s_idx, dt, p_u, st_u, fwd_u in packed:
            struct.pack_into(
                REC_FMT, buf, off,
                s_idx, date_to_idx[dt],
                *(p_u.tolist() + st_u.tolist() + fwd_u.tolist())
            )
            off += REC_SIZE
        with open(tmp_path, "wb") as f:
            f.write(buf)
        os.replace(tmp_path, bin_path)
        assert os.path.getsize(bin_path) == len(packed) * REC_SIZE, "Binary size mismatch!"
        meta["markets"][mk] = {
            "bin": bin_name,
            "n_records": len(packed),
            "n_stocks": len(stocks_list),
            "mu": mu,
            "sd": sd,
            "oos_benchmark": bench,
            "stocks": stocks_list,
        }
        print("  [%s] %d stocks, %d recs -> %s (%.2f MB) | OOS IC=%+.4f MAE=%.2f%% Hit=%.1f%% Q5-Q1=%+.2f%%" % (
            mk, len(stocks_list), len(packed), bin_name, os.path.getsize(bin_path) / 1e6,
            bench.get("ic", 0), bench.get("mae", 0), bench.get("hit", 50), bench.get("q5_q1", 0)))

    tmp_meta = META_OUT + ".tmp"
    with open(tmp_meta, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp_meta, META_OUT)
    print("DONE v3.0 in %.1fs -> %s (%.1f KB)" % (time.time() - t0, META_OUT, os.path.getsize(META_OUT) / 1e3))


if __name__ == "__main__":
    main()
