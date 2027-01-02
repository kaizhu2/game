#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WorkBuddy Game — Windows Local Bloomberg (xbbg 1.9.0) 5-Year Daily OHLCV Sharded Builder.

Reads all ~1,501 A/HK/US stocks from workbuddy/shared/universe.json, pulls 5-year
total-return forward-adjusted daily OHLCV (CshAdjNormal + CshAdjAbnormal + CapChg)
via local Bloomberg Terminal (xbbg 1.9.0), applies 3-gate institutional hygiene,
and writes lightweight ~40-stock JSON shards into game/data/daily_5y_shards/ for
sub-150ms on-demand loading in game/radar/ Top-5 Historical Analogues.

Features:
  - Automatic batch checkpoint resume (--resume, enabled by default)
  - True incremental append mode (--incremental) with >0.5% split/dividend drift
    auto-escalation to full 5Y refresh for affected tickers only
  - Verified xbbg 1.9.0 tall-long + MultiIndex parser
  - 3-gate hygiene (zero-vol suspended bar filter, 4x cliff guard, HKEX ticker-reuse gate)
  - Strict RFC 8259 JSON (allow_nan=False) with atomic .tmp -> os.replace

Usage (Windows Bloomberg PC inside D:\\Github\\game):
  # First-time full 5Y pull (supports resume if interrupted):
  python scripts/fetch_bbg_5y_daily_shards.py

  # Fast daily/weekly incremental update (~15s):
  python scripts/fetch_bbg_5y_daily_shards.py --incremental

  # Dry-run universe & shard check (no Bloomberg connection required):
  python scripts/fetch_bbg_5y_daily_shards.py --dry-run
"""

import argparse
import datetime
import hashlib
import json
import math
import os
import sys
import time
import warnings

import pandas as pd

warnings.filterwarnings("ignore")

GAME_REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_UNIVERSE = os.path.normpath(os.path.join(GAME_REPO, "..", "workbuddy", "shared", "universe.json"))
OUT_DIR = os.path.join(GAME_REPO, "data", "daily_5y_shards")
CKPT_DIR = os.path.join(GAME_REPO, "data", "_ckpt_bbg_5y_daily")

NUM_SHARDS_PER_MKT = 12
FIELDS = ["PX_OPEN", "PX_HIGH", "PX_LOW", "PX_LAST", "PX_VOLUME"]
HKEX_TICKER_REUSE_START = {"00300": "2024-09-17"}


def now_bjt_str() -> str:
    tz_bjt = datetime.timezone(datetime.timedelta(hours=8))
    return datetime.datetime.now(tz_bjt).strftime("%Y-%m-%d %H:%M")


def shard_bucket(mkt: str, code: str) -> str:
    h = int(hashlib.md5(f"{mkt}:{code}".encode("utf-8")).hexdigest()[:8], 16)
    return f"{mkt}_{h % NUM_SHARDS_PER_MKT:02d}.json"


def code_to_bbg(mkt: str, code: str) -> str:
    c = str(code).strip()
    if mkt == "A":
        raw = c.split(".")[0]
        return f"{raw} CH Equity"
    if mkt == "HK":
        num = str(int(c)) if c.isdigit() else c.lstrip("0") or c
        return f"{num} HK Equity"
    # US: BRK.B / BRK-B -> BRK/B US Equity
    us = c.replace(".", "/").replace("-", "/")
    return f"{us} US Equity"


def load_universe(universe_path: str, markets_filter=None):
    if not os.path.exists(universe_path):
        raise FileNotFoundError(f"Universe file not found: {universe_path}")
    u = json.loads(open(universe_path, "r", encoding="utf-8").read())
    items = []
    seen = set()
    for mkt_key, mkt_code in [("a", "A"), ("hk", "HK"), ("us", "US")]:
        if markets_filter and mkt_code not in markets_filter:
            continue
        for rec in u.get(mkt_key, []):
            code = str(rec.get("code", "")).strip()
            if not code:
                continue
            key = (mkt_code, code)
            if key in seen:
                continue
            seen.add(key)
            items.append({
                "mkt": mkt_code,
                "code": code,
                "name": str(rec.get("name", "")).strip(),
                "bbg": code_to_bbg(mkt_code, code),
                "shard": shard_bucket(mkt_code, code),
            })
    return items


def init_xbbg():
    import xbbg
    from xbbg import blp
    try:
        blp.set_backend("pandas")
    except Exception:
        pass
    try:
        xbbg.configure(key_column="security")
    except Exception:
        pass
    return blp


def bdh_batch_to_long(blp, tickers, fields, start_dt, end_dt):
    """Verified xbbg 1.9.0 tall-long + MultiIndex fallback daily total-return bdh parser."""
    raw = blp.bdh(
        tickers=tickers,
        flds=fields,
        start_date=start_dt,
        end_date=end_dt,
        Per="D",
        CshAdjNormal=True,
        CshAdjAbnormal=True,
        CapChg=True,
    )
    if raw is None or len(raw) == 0:
        return pd.DataFrame(columns=["bbg_ticker", "date"] + fields)
    if not isinstance(raw, pd.DataFrame):
        raw = raw.to_pandas()

    if not isinstance(raw.columns, pd.MultiIndex):
        cols_lower = {str(c).lower(): c for c in raw.columns}
        if "date" in cols_lower:
            sub = raw.copy()
            sec_col = cols_lower.get("security") or cols_lower.get("ticker") or cols_lower.get("bbg_ticker")
            sub = sub.rename(columns={sec_col: "bbg_ticker"}) if sec_col else sub.assign(bbg_ticker=tickers[0])
            date_col = cols_lower["date"]
            if date_col != "date":
                sub = sub.rename(columns={date_col: "date"})
            sub["date"] = pd.to_datetime(sub["date"]).dt.strftime("%Y-%m-%d")
            if "field" in cols_lower and "value" in cols_lower:
                fld_col, val_col = cols_lower["field"], cols_lower["value"]
                sub[fld_col] = sub[fld_col].astype(str)
                piv = sub.pivot_table(index=["bbg_ticker", "date"], columns=fld_col, values=val_col, aggfunc="last").reset_index()
                piv.columns.name = None
                sub = piv
            cur_cols = {str(c).upper(): c for c in sub.columns}
            for f in fields:
                if f not in sub.columns:
                    if f.upper() in cur_cols:
                        sub = sub.rename(columns={cur_cols[f.upper()]: f})
                    else:
                        sub[f] = pd.NA
            return sub[["bbg_ticker", "date"] + fields].dropna(subset=["PX_LAST"])

    if isinstance(raw.columns, pd.MultiIndex):
        lvl0 = set(map(str, raw.columns.get_level_values(0)))
        if (lvl0 & set(fields)) and not (lvl0 & set(tickers)):
            raw = raw.swaplevel(0, 1, axis=1)
        rows = []
        idx_dates = pd.to_datetime(raw.index).strftime("%Y-%m-%d")
        for t in sorted(set(raw.columns.get_level_values(0))):
            sub = raw[t].copy()
            sub.insert(0, "date", idx_dates)
            sub.insert(0, "bbg_ticker", str(t))
            for f in fields:
                if f not in sub.columns:
                    sub[f] = pd.NA
            sub = sub[["bbg_ticker", "date"] + fields].dropna(subset=["PX_LAST"])
            if len(sub):
                rows.append(sub)
        return pd.concat(rows, ignore_index=True) if rows else pd.DataFrame(columns=["bbg_ticker", "date"] + fields)

    return pd.DataFrame(columns=["bbg_ticker", "date"] + fields)


def clean_ohlcv_df(df: pd.DataFrame, mkt: str, code: str):
    """Apply 3-gate hygiene & return compact {d, o, h, l, c, v} dict."""
    if df is None or len(df) == 0:
        return None
    df = df.sort_values("date").drop_duplicates(subset=["date"], keep="last")
    reuse_cut = HKEX_TICKER_REUSE_START.get(code) if mkt == "HK" else None

    d_out, o_out, h_out, l_out, c_out, v_out = [], [], [], [], [], []
    prev_c = None
    for row in df.itertuples(index=False):
        dt = str(row.date)[:10]
        if reuse_cut and dt < reuse_cut:
            continue
        cl = float(row.PX_LAST) if pd.notna(row.PX_LAST) else float("nan")
        if not (math.isfinite(cl) and cl > 0):
            continue
        vl = float(row.PX_VOLUME) if pd.notna(row.PX_VOLUME) else 0.0
        if not math.isfinite(vl) or vl < 0:
            vl = 0.0
        # Gate 2: Drop suspended forward-fill ghost bars (identical close + 0 volume)
        if prev_c is not None and abs(cl - prev_c) < 1e-9 and vl <= 0:
            continue
        # Gate 3: 4x single-bar cliff guard
        if prev_c is not None and prev_c > 0:
            ratio = cl / prev_c
            if ratio >= 4.0 or ratio <= 0.25:
                continue

        op = float(row.PX_OPEN) if pd.notna(row.PX_OPEN) and math.isfinite(float(row.PX_OPEN)) and float(row.PX_OPEN) > 0 else cl
        hi = float(row.PX_HIGH) if pd.notna(row.PX_HIGH) and math.isfinite(float(row.PX_HIGH)) and float(row.PX_HIGH) > 0 else max(op, cl)
        lo = float(row.PX_LOW) if pd.notna(row.PX_LOW) and math.isfinite(float(row.PX_LOW)) and float(row.PX_LOW) > 0 else min(op, cl)
        hi = max(hi, op, cl)
        lo = min(lo, op, cl)

        nd = 2 if cl >= 100 else 3
        d_out.append(dt)
        o_out.append(round(op, nd))
        h_out.append(round(hi, nd))
        l_out.append(round(lo, nd))
        c_out.append(round(cl, nd))
        v_out.append(int(round(vl)))
        prev_c = cl

    if len(c_out) < 30:
        return None
    return {"d": d_out, "o": o_out, "h": h_out, "l": l_out, "c": c_out, "v": v_out}


def atomic_write_json(path: str, obj: dict):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, path)


def load_existing_shards():
    shards = {}
    if not os.path.isdir(OUT_DIR):
        return shards
    for fn in os.listdir(OUT_DIR):
        if not fn.endswith(".json") or fn == "index.json":
            continue
        p = os.path.join(OUT_DIR, fn)
        try:
            data = json.loads(open(p, "r", encoding="utf-8").read())
            shards[fn] = data.get("stocks", {})
        except Exception:
            shards[fn] = {}
    return shards


def merge_incremental(old_rec: dict, inc_rec: dict):
    """Merge incremental bars into existing 5Y record; returns (merged_rec, drifted_bool)."""
    if not old_rec or not old_rec.get("d"):
        return inc_rec, False
    if not inc_rec or not inc_rec.get("d"):
        return old_rec, False
    old_map = {old_rec["d"][i]: old_rec["c"][i] for i in range(len(old_rec["d"]))}
    # Check overlapping dates for >0.5% corporate-action adjustment drift
    for i, dt in enumerate(inc_rec["d"]):
        if dt in old_map and old_map[dt] > 0:
            if abs(inc_rec["c"][i] / old_map[dt] - 1.0) > 0.005:
                return None, True

    by_d = {}
    for i in range(len(old_rec["d"])):
        by_d[old_rec["d"][i]] = (old_rec["o"][i], old_rec["h"][i], old_rec["l"][i], old_rec["c"][i], old_rec["v"][i])
    for i in range(len(inc_rec["d"])):
        by_d[inc_rec["d"][i]] = (inc_rec["o"][i], inc_rec["h"][i], inc_rec["l"][i], inc_rec["c"][i], inc_rec["v"][i])
    ks = sorted(by_d.keys())
    if len(ks) > 1320:
        ks = ks[-1320:]
    return {
        "d": ks,
        "o": [by_d[k][0] for k in ks],
        "h": [by_d[k][1] for k in ks],
        "l": [by_d[k][2] for k in ks],
        "c": [by_d[k][3] for k in ks],
        "v": [by_d[k][4] for k in ks],
    }, False


def fetch_batches(blp, items, start_dt, end_dt, batch_size, resume, sleep_sec, tag):
    os.makedirs(CKPT_DIR, exist_ok=True)
    frames = []
    n_batches = (len(items) + batch_size - 1) // batch_size
    for b_idx in range(n_batches):
        batch = items[b_idx * batch_size : (b_idx + 1) * batch_size]
        ckpt_path = os.path.join(CKPT_DIR, f"{tag}_b{b_idx:03d}.csv.gz")
        if resume and os.path.exists(ckpt_path):
            try:
                df_c = pd.read_csv(ckpt_path)
                frames.append(df_c)
                print(f"  [{tag}] batch {b_idx+1}/{n_batches}: resumed from ckpt ({len(df_c)} rows)")
                continue
            except Exception:
                pass
        tks = [x["bbg"] for x in batch]
        df_b = None
        for attempt in range(3):
            try:
                df_b = bdh_batch_to_long(blp, tks, FIELDS, start_dt, end_dt)
                break
            except Exception as e:
                print(f"  [{tag}] batch {b_idx+1}/{n_batches} retry {attempt+1}/3 err: {e}")
                time.sleep(2.0 * (attempt + 1))
        if df_b is None:
            df_b = pd.DataFrame(columns=["bbg_ticker", "date"] + FIELDS)
        df_b.to_csv(ckpt_path, index=False, compression="gzip")
        frames.append(df_b)
        print(f"  [{tag}] batch {b_idx+1}/{n_batches}: fetched {len(df_b)} rows ({len(tks)} tickers)")
        if sleep_sec > 0 and b_idx + 1 < n_batches:
            time.sleep(sleep_sec)
    return pd.concat(frames, ignore_index=True) if frames else pd.DataFrame(columns=["bbg_ticker", "date"] + FIELDS)


def main():
    ap = argparse.ArgumentParser(description="Fetch 5Y total-return daily OHLCV via local Bloomberg (xbbg) into lightweight radar shards.")
    ap.add_argument("--universe", default=DEFAULT_UNIVERSE, help="Path to workbuddy/shared/universe.json")
    ap.add_argument("--markets", default="A,HK,US", help="Comma-separated markets (default: A,HK,US)")
    ap.add_argument("--years", type=int, default=5, help="Lookback years for full pull (default: 5)")
    ap.add_argument("--batch-size", type=int, default=25, help="Tickers per bdh batch (default: 25)")
    ap.add_argument("--sleep", type=float, default=0.3, help="Pause between batches in seconds")
    ap.add_argument("--incremental", action="store_true", help="Fast incremental append (auto-refreshes drifted split/div tickers)")
    ap.add_argument("--inc-days", type=int, default=14, help="Calendar days to pull in incremental mode (default: 14)")
    ap.add_argument("--no-resume", action="store_true", help="Ignore existing checkpoints and re-fetch all batches")
    ap.add_argument("--dry-run", action="store_true", help="Verify universe mapping & shard plan without connecting to Bloomberg")
    args = ap.parse_args()

    mkts = [m.strip().upper() for m in args.markets.split(",") if m.strip()]
    items = load_universe(args.universe, mkts)
    today = datetime.date.today()
    full_start = (today - datetime.timedelta(days=365 * args.years + 15)).isoformat()
    inc_start = (today - datetime.timedelta(days=args.inc_days)).isoformat()
    end_dt = today.isoformat()

    print(f"Universe loaded: {len(items)} tickers across {mkts} from {args.universe}")
    by_sh = {}
    for it in items:
        by_sh.setdefault(it["shard"], []).append(it)
    print(f"Shard plan: {len(by_sh)} shards (~{len(items)//max(1,len(by_sh))} stocks/shard) -> {OUT_DIR}")

    if args.dry_run:
        for mk in mkts:
            samp = [x for x in items if x["mkt"] == mk][:3]
            print(f"  Sample {mk}: " + ", ".join(f"{x['code']} -> {x['bbg']} ({x['shard']})" for x in samp))
        print("Dry-run complete (no Bloomberg calls made).")
        return

    blp = init_xbbg()
    existing_shards = load_existing_shards()
    bbg_to_item = {it["bbg"]: it for it in items}
    shard_stocks = {fn: dict(existing_shards.get(fn, {})) for fn in by_sh}

    if args.incremental:
        need_full = [it for it in items if it["code"] not in shard_stocks.get(it["shard"], {})]
        need_inc = [it for it in items if it["code"] in shard_stocks.get(it["shard"], {})]
        print(f"Incremental mode: {len(need_inc)} existing ({inc_start}..{end_dt}), {len(need_full)} new full 5Y")

        if need_inc:
            df_inc = fetch_batches(blp, need_inc, inc_start, end_dt, max(40, args.batch_size), resume=False, sleep_sec=args.sleep, tag="inc")
            drifted = []
            for bbg_t, grp in df_inc.groupby("bbg_ticker"):
                it = bbg_to_item.get(str(bbg_t))
                if not it:
                    continue
                inc_rec = clean_ohlcv_df(grp, it["mkt"], it["code"])
                if not inc_rec:
                    continue
                old_rec = shard_stocks[it["shard"]].get(it["code"])
                merged, is_drift = merge_incremental(old_rec, inc_rec)
                if is_drift:
                    drifted.append(it)
                elif merged:
                    shard_stocks[it["shard"]][it["code"]] = merged
            if drifted:
                print(f"Detected {len(drifted)} tickers with >0.5% split/dividend drift -> auto-escalating to full 5Y refresh!")
                need_full.extend(drifted)

        if need_full:
            df_full = fetch_batches(blp, need_full, full_start, end_dt, args.batch_size, resume=(not args.no_resume), sleep_sec=args.sleep, tag="full_esc")
            for bbg_t, grp in df_full.groupby("bbg_ticker"):
                it = bbg_to_item.get(str(bbg_t))
                if not it:
                    continue
                rec = clean_ohlcv_df(grp, it["mkt"], it["code"])
                if rec:
                    shard_stocks[it["shard"]][it["code"]] = rec
    else:
        print(f"Full 5Y mode: {len(items)} tickers ({full_start}..{end_dt}), resume={not args.no_resume}")
        df_all = fetch_batches(blp, items, full_start, end_dt, args.batch_size, resume=(not args.no_resume), sleep_sec=args.sleep, tag="full5y")
        for bbg_t, grp in df_all.groupby("bbg_ticker"):
            it = bbg_to_item.get(str(bbg_t))
            if not it:
                continue
            rec = clean_ohlcv_df(grp, it["mkt"], it["code"])
            if rec:
                shard_stocks[it["shard"]][it["code"]] = rec

    # Write shards + index.json (updated_at as first top-level key!)
    os.makedirs(OUT_DIR, exist_ok=True)
    ts = now_bjt_str()
    code_to_shard = {}
    total_written = 0
    total_bytes = 0
    for fn in sorted(shard_stocks.keys()):
        st = shard_stocks[fn]
        if not st:
            continue
        out_path = os.path.join(OUT_DIR, fn)
        payload = {
            "updated_at": ts,
            "source": "Bloomberg 5Y Daily OHLCV (Total-Return Adjusted)",
            "shard": fn,
            "count": len(st),
            "stocks": st,
        }
        atomic_write_json(out_path, payload)
        total_bytes += os.path.getsize(out_path)
        for c in st.keys():
            code_to_shard[c] = fn
            total_written += 1

    index_payload = {
        "updated_at": ts,
        "source": "Bloomberg 5Y Daily OHLCV Shards (xbbg Total-Return Adjusted)",
        "total_stocks": total_written,
        "num_shards": len([k for k, v in shard_stocks.items() if v]),
        "by_code": code_to_shard,
    }
    atomic_write_json(os.path.join(OUT_DIR, "index.json"), index_payload)
    print(f"DONE: {total_written}/{len(items)} stocks written across {index_payload['num_shards']} shards ({total_bytes/1e6:.1f} MB total).")
    print(f"Index saved: {os.path.join(OUT_DIR, 'index.json')}")


if __name__ == "__main__":
    main()
