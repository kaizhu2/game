#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WorkBuddy Game — Cross-Stock 5-Year Historical Analogue Binary Index Builder (v2.0).

Reads all ~1,496 stocks from data/daily_5y_shards/ and compiles 3 compact per-market
binary indices (analogue_A.bin, analogue_HK.bin, analogue_US.bin + analogue_meta.json)
for <20ms browser-side cross-stock Top-20 weighted analogue matching in game/radar/.

v2.0 upgrade (verified by 11,340-query strict PIT OOS benchmark):
  - fwd20 stores market-neutral EXCESS cumulative return (stock T+1..T+20 minus same-market
    equal-weight T+1..T+20 mean on that date), reducing OOS forecast MAE by ~17% by removing
    historical bull/bear market beta distortion.
  - 3-gate data hygiene: px >= 1.0, volume > 0, split-seam guard (+150% / -65% 1D jump).

Binary record layout (52 bytes, little-endian `<HH20b8b20b`):
  - stock_idx : uint16 (index into meta.markets[mk].stocks = [[code, name], ...])
  - date_idx  : uint16 (index into meta.dates = ["YYYY-MM-DD", ...])
  - path20    : 20 x int8 (zero-mean unit-norm 20D close path * 127)
  - state8    :  8 x int8 (market-standardized unit-norm 8D tech state * 127)
  - fwd20     : 20 x int8 (T+1..T+20 excess % return vs market * 2, i.e. 0.5% steps, [-63.5%, +63.5%])
"""

import datetime
import json
import math
import os
import struct
import time
from zoneinfo import ZoneInfo

import numpy as np

GAME_REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARD_DIR = os.path.join(GAME_REPO, "data", "daily_5y_shards")
INDEX_PATH = os.path.join(SHARD_DIR, "index.json")
META_OUT = os.path.join(SHARD_DIR, "analogue_meta.json")
UNIVERSE_PATH = os.path.normpath(os.path.join(GAME_REPO, "..", "workbuddy", "shared", "universe.json"))
DAILY_INDEX_PATH = os.path.join(GAME_REPO, "data", "daily_index.json")

REC_FMT = "<HH20b8b20b"
REC_SIZE = struct.calcsize(REC_FMT)  # 52 bytes
STEP_DAYS = 8


def now_bjt_str() -> str:
    return datetime.datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d %H:%M")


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
    out[w - 1 :] = (cs[w:] - cs[:-w]) / w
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


def compute_market_fwd20_means(stocks_dict: dict) -> dict:
    """Compute per-date equal-weight T+1..T+20 cumulative return curve (%) for market beta neutralization."""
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
            if not (px >= 1.0 and v[i] > 0) or np.any(bad_jump[i + 1 : i + 21]):
                continue
            fwd = (c[i + 1 : i + 21] / px - 1.0) * 100.0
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
    out = {}
    for dt, s_arr in sum_by_dt.items():
        cnt = cnt_by_dt[dt]
        if cnt >= 15:
            out[dt] = s_arr / float(cnt)
    return out


def extract_market_records(mkt: str, stocks_dict: dict, name_map: dict):
    mkt_fwd20 = compute_market_fwd20_means(stocks_dict)
    stocks_list = []
    raw_cands = []  # (stock_idx, date_str, path20_i8, state8_f64, fwd20_i8)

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
            if bad_bar[i] or np.any(bad_bar[i - 19 : i + 1]):
                continue
            if np.any((dr[i + 1 : i + 21] > 1.5) | (dr[i + 1 : i + 21] < -0.65)):
                continue
            px = c[i]
            if not (px >= 1.0 and math.isfinite(ma60[i]) and ma60[i] > 0 and math.isfinite(ma20[i]) and ma20[i] > 0):
                continue
            # 20D normalized price path
            base = c[i - 19]
            if not (base > 0):
                continue
            p_vec = c[i - 19 : i + 1] / base - 1.0
            p_vec = p_vec - np.mean(p_vec)
            p_norm = float(np.linalg.norm(p_vec))
            if p_norm < 1e-6:
                continue
            p_u = np.clip(np.round((p_vec / p_norm) * 127.0), -127, 127).astype(np.int8)

            # 8D technical state (matches radar/app.js stateVec exactly!)
            bias20 = (px / ma20[i] - 1.0) * 100.0
            bias60 = (px / ma60[i] - 1.0) * 100.0
            b_sd = float(np.std(c[i - 19 : i + 1]))
            b_up = ma20[i] + 2.0 * b_sd
            b_dn = ma20[i] - 2.0 * b_sd
            pct_b = (px - b_dn) / (b_up - b_dn) if (b_up > b_dn) else 0.5
            m_h = max(-6.0, min(6.0, float(hist[i]) / px * 100.0))
            r_v = float(rsi[i])
            v20 = float(np.sum(v[i - 19 : i + 1]))
            v5 = float(np.sum(v[i - 4 : i + 1]))
            vol_r = math.log(max(0.2, min(4.0, (v5 / 5.0) / (v20 / 20.0) if v20 > 0 else 1.0)))
            c_prev = c[i - 20 : i]
            c_cur = c[i - 19 : i + 1]
            rets20 = np.where(c_prev > 0, c_cur / c_prev - 1.0, 0.0)
            rv20 = math.sqrt(float(np.mean(rets20 * rets20))) * 100.0
            hi250 = float(np.max(h[max(0, i - 249) : i + 1]))
            hi_prox = px / hi250 if hi250 > 0 else 0.85

            st8 = np.array([bias20, bias60, r_v, pct_b, m_h, rv20, vol_r, hi_prox], dtype=float)
            if not np.all(np.isfinite(st8)):
                continue

            # Forward T+1..T+20 market-neutral EXCESS cumulative % return quantized in 0.5% steps
            fwd_pct = (c[i + 1 : i + 21] / px - 1.0) * 100.0
            if not np.all(np.isfinite(fwd_pct)):
                continue
            dt = d[i]
            mkt_curve = mkt_fwd20.get(dt)
            if mkt_curve is not None:
                fwd_ex = fwd_pct - mkt_curve
            else:
                fwd_ex = fwd_pct
            fwd_i8 = np.clip(np.round(fwd_ex * 2.0), -127, 127).astype(np.int8)
            raw_cands.append((s_idx, dt, p_u, st8, fwd_i8))

    if not raw_cands:
        return stocks_list, [], [0.0] * 8, [1.0] * 8

    # Compute robust market-level mu/sd (clipping 1%..99% extremes so outliers don't distort)
    mat = np.vstack([x[3] for x in raw_cands])
    lo_q = np.percentile(mat, 1, axis=0)
    hi_q = np.percentile(mat, 99, axis=0)
    mat_c = np.clip(mat, lo_q, hi_q)
    mu = np.mean(mat_c, axis=0)
    sd = np.maximum(1e-6, np.std(mat_c, axis=0))

    # Standardize to unit vector * 127
    z = np.clip((mat - mu) / sd, -3.5, 3.5)
    norms = np.maximum(1e-6, np.linalg.norm(z, axis=1, keepdims=True))
    st_i8 = np.clip(np.round((z / norms) * 127.0), -127, 127).astype(np.int8)

    packed = []
    for k, (s_idx, dt, p_u, _, fwd_i8) in enumerate(raw_cands):
        packed.append((s_idx, dt, p_u, st_i8[k], fwd_i8))
    return stocks_list, packed, [round(float(x), 5) for x in mu], [round(float(x), 5) for x in sd]


def main():
    t0 = time.time()
    if not os.path.exists(INDEX_PATH):
        print(f"[SKIP] {INDEX_PATH} not found.")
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

    # Collect all unique dates across all markets
    all_dates_set = set()
    mkt_results = {}
    for mk in ("A", "HK", "US"):
        stocks_list, packed, mu, sd = extract_market_records(mk, by_mkt[mk], name_map)
        mkt_results[mk] = (stocks_list, packed, mu, sd)
        for item in packed:
            all_dates_set.add(item[1])

    all_dates = sorted(all_dates_set)
    date_to_idx = {d: i for i, d in enumerate(all_dates)}

    meta = {
        "updated_at": now_bjt_str(),
        "schema_version": "2.0.0",
        "fwd_mode": "excess",
        "rec_bytes": REC_SIZE,
        "step_days": STEP_DAYS,
        "fwd_scale": 0.5,
        "dates": all_dates,
        "markets": {},
    }

    for mk in ("A", "HK", "US"):
        stocks_list, packed, mu, sd = mkt_results[mk]
        bin_name = f"analogue_{mk}.bin"
        bin_path = os.path.join(SHARD_DIR, bin_name)
        tmp_path = bin_path + ".tmp"
        buf = bytearray(len(packed) * REC_SIZE)
        off = 0
        for s_idx, dt, p_u, st_u, fwd_u in packed:
            struct.pack_into(
                REC_FMT, buf, off,
                s_idx, date_to_idx[dt],
                *p_u.tolist(), *st_u.tolist(), *fwd_u.tolist()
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
            "stocks": stocks_list,
        }
        print(f"  [{mk}] {len(stocks_list)} stocks, {len(packed):,} records -> {bin_name} ({os.path.getsize(bin_path)/1e6:.2f} MB)")

    tmp_meta = META_OUT + ".tmp"
    with open(tmp_meta, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp_meta, META_OUT)
    print(f"DONE in {time.time()-t0:.1f}s -> {META_OUT} ({os.path.getsize(META_OUT)/1e3:.1f} KB)")


if __name__ == "__main__":
    main()
