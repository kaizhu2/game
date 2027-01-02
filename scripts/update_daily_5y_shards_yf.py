#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WorkBuddy Game — Yahoo Finance v8 Incremental Updater for 5-Year Daily OHLCV Shards.

Designed to keep the 1,501-stock BBG 5Y daily OHLCV shards (data/daily_5y_shards/)
continuously up-to-date WITHOUT requiring a Bloomberg Terminal:
  1. Fetches `range=1mo&interval=1d` total-return adjusted OHLCV (indicators.adjclose)
     concurrently across all indexed tickers via Yahoo Finance v8 (gzip + backoff).
  2. Anchors `scale = existing_c[overlap] / yf_c[overlap]` on the latest overlapping date.
     - If all overlapping dates agree within <=0.5%, appends only new dates (> last_dt)
       scaled cleanly, preserving 100% of the Bloomberg 5Y historical base.
     - If any overlapping date drifts >0.5% (new split or cash/special dividend),
       auto-escalates ONLY that ticker to a full `range=5y` Yahoo total-return refresh.
  3. Applies institutional hygiene: zero-volume suspended flat filter, full-prefix
     pre-IPO 0.005 purge, 4x single-bar cliff guard, HKEX ticker-reuse gate,
     and strict RFC 8259 JSON (allow_nan=False) with atomic .tmp -> os.replace.
  4. If data/daily_5y_shards/index.json does not exist yet, exits cleanly (code 0)
     so CI workflows remain green prior to initial BBG 5Y seeding.

Usage:
  python3 scripts/update_daily_5y_shards_yf.py
  python3 scripts/update_daily_5y_shards_yf.py --workers 16 --dry-run --limit 5
"""

import argparse
import concurrent.futures
import datetime
import gzip
import json
import math
import os
import time
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

GAME_REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARD_DIR = os.path.join(GAME_REPO, "data", "daily_5y_shards")
INDEX_PATH = os.path.join(SHARD_DIR, "index.json")

UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
HKEX_TICKER_REUSE_START = {"00300": "2024-09-17"}
MAX_BARS = 1320


def now_bjt_str() -> str:
    return datetime.datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y-%m-%d %H:%M")


def shard_to_mkt(shard_fn: str) -> str:
    prefix = shard_fn.split("_")[0].upper()
    return prefix if prefix in ("A", "HK", "US") else "US"


def code_to_yf(mkt: str, code: str) -> str:
    c = str(code).strip()
    if mkt == "A":
        if c.endswith(".SH"):
            return c[:-3] + ".SS"
        if c.endswith(".SZ") or c.endswith(".SS"):
            return c
        return (c + ".SS") if c.startswith(("6", "9")) else (c + ".SZ")
    if mkt == "HK":
        num = int(c) if c.isdigit() else int(c.lstrip("0") or "0")
        return f"{num:04d}.HK"
    return c.replace(".", "-")


def fetch_yf_ohlcv(ysym: str, mkt: str, code: str, rng: str = "1mo"):
    """Fetch total-return adjusted daily OHLCV from Yahoo Finance v8."""
    tz = ZoneInfo("America/New_York") if mkt == "US" else ZoneInfo("Asia/Shanghai")
    reuse_cut = HKEX_TICKER_REUSE_START.get(code) if mkt == "HK" else None
    enc = urllib.parse.quote(ysym, safe="")
    hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]

    raw_json = None
    for attempt in range(3):
        host = hosts[attempt % len(hosts)]
        url = f"https://{host}/v8/finance/chart/{enc}?range={rng}&interval=1d&includeAdjustedClose=true"
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
        try:
            with urllib.request.urlopen(req, timeout=12) as resp:
                data = resp.read()
                if resp.headers.get("Content-Encoding", "").lower() == "gzip":
                    data = gzip.decompress(data)
                raw_json = json.loads(data.decode("utf-8", errors="ignore"))
                break
        except Exception:
            if attempt < 2:
                time.sleep(0.6 * (attempt + 1))

    if not raw_json:
        return None
    res_list = (raw_json.get("chart") or {}).get("result") or []
    if not res_list:
        return None
    res = res_list[0]
    ts = res.get("timestamp") or []
    ind = res.get("indicators") or {}
    q = (ind.get("quote") or [{}])[0]
    adj_list = (ind.get("adjclose") or [{}])[0].get("adjclose")
    op_a, hi_a, lo_a, cl_a, vl_a = q.get("open") or [], q.get("high") or [], q.get("low") or [], q.get("close") or [], q.get("volume") or []

    # Deduplicate by local exchange trading date
    by_dt = {}
    for i, t in enumerate(ts):
        if i >= len(cl_a) or cl_a[i] is None:
            continue
        raw_c = float(cl_a[i])
        if not (math.isfinite(raw_c) and raw_c > 0):
            continue
        adj_c = float(adj_list[i]) if (adj_list and i < len(adj_list) and adj_list[i] is not None and math.isfinite(float(adj_list[i])) and float(adj_list[i]) > 0) else raw_c
        fac = adj_c / raw_c if raw_c > 0 else 1.0
        dt = datetime.datetime.fromtimestamp(int(t), tz=tz).strftime("%Y-%m-%d")
        if reuse_cut and dt < reuse_cut:
            continue
        op = float(op_a[i]) * fac if (i < len(op_a) and op_a[i] is not None and math.isfinite(float(op_a[i])) and float(op_a[i]) > 0) else adj_c
        hi = float(hi_a[i]) * fac if (i < len(hi_a) and hi_a[i] is not None and math.isfinite(float(hi_a[i])) and float(hi_a[i]) > 0) else max(op, adj_c)
        lo = float(lo_a[i]) * fac if (i < len(lo_a) and lo_a[i] is not None and math.isfinite(float(lo_a[i])) and float(lo_a[i]) > 0) else min(op, adj_c)
        vl = float(vl_a[i]) if (i < len(vl_a) and vl_a[i] is not None and math.isfinite(float(vl_a[i])) and float(vl_a[i]) >= 0) else 0.0
        by_dt[dt] = (op, max(hi, op, adj_c), min(lo, op, adj_c), adj_c, vl)

    if not by_dt:
        return None

    dates = sorted(by_dt.keys())
    # Full-prefix pre-IPO 0.005 placeholder purge
    cut_prefix = 0
    for i in range(1, len(dates)):
        p0 = by_dt[dates[i - 1]][3]
        p1 = by_dt[dates[i]][3]
        if p0 < 0.05 and p1 > p0 * 50.0:
            cut_prefix = i
    if cut_prefix > 0:
        dates = dates[cut_prefix:]

    d_out, o_out, h_out, l_out, c_out, v_out = [], [], [], [], [], []
    prev_c = None
    for dt in dates:
        op, hi, lo, cl, vl = by_dt[dt]
        if prev_c is not None and abs(cl - prev_c) < 1e-9 and vl <= 0:
            continue
        if prev_c is not None and prev_c > 0:
            r = cl / prev_c
            if r >= 4.0 or r <= 0.25:
                continue
        nd = 2 if cl >= 100 else 3
        d_out.append(dt)
        o_out.append(round(op, nd))
        h_out.append(round(hi, nd))
        l_out.append(round(lo, nd))
        c_out.append(round(cl, nd))
        v_out.append(int(round(vl)))
        prev_c = cl

    if not c_out:
        return None
    return {"d": d_out, "o": o_out, "h": h_out, "l": l_out, "c": c_out, "v": v_out}


def update_one_stock(mkt: str, code: str, old_rec: dict):
    ysym = code_to_yf(mkt, code)
    inc = fetch_yf_ohlcv(ysym, mkt, code, rng="1mo")
    if not inc or not inc["d"]:
        return code, old_rec, "keep_err"

    if not old_rec or not old_rec.get("d"):
        full = fetch_yf_ohlcv(ysym, mkt, code, rng="5y")
        return code, (full or inc), ("full_new" if full else "inc_new")

    old_d = old_rec["d"]
    old_map = {old_d[i]: old_rec["c"][i] for i in range(len(old_d))}
    overlaps = [(i, dt) for i, dt in enumerate(inc["d"]) if dt in old_map and old_map[dt] > 0 and inc["c"][i] > 0]

    # Check relative drift across all overlapping dates after anchoring latest overlap
    drifted = False
    scale = 1.0
    if overlaps:
        last_i, last_dt = overlaps[-1]
        scale = old_map[last_dt] / inc["c"][last_i]
        if not (0.15 < scale < 6.0):
            drifted = True
        else:
            for oi, odt in overlaps:
                rel = abs((inc["c"][oi] * scale) / old_map[odt] - 1.0)
                if rel > 0.005:
                    drifted = True
                    break

    if drifted:
        full = fetch_yf_ohlcv(ysym, mkt, code, rng="5y")
        if full and len(full["c"]) >= 60:
            return code, full, "escalated_5y"
        return code, old_rec, "keep_drift_err"

    last_old_dt = old_d[-1]
    added = 0
    d_n = list(old_rec["d"])
    o_n = list(old_rec["o"])
    h_n = list(old_rec["h"])
    l_n = list(old_rec["l"])
    c_n = list(old_rec["c"])
    v_n = list(old_rec["v"])
    for i, dt in enumerate(inc["d"]):
        if dt > last_old_dt:
            cl = inc["c"][i] * scale
            if c_n and c_n[-1] > 0:
                r = cl / c_n[-1]
                if r >= 4.0 or r <= 0.25:
                    continue
            nd = 2 if cl >= 100 else 3
            d_n.append(dt)
            o_n.append(round(inc["o"][i] * scale, nd))
            h_n.append(round(inc["h"][i] * scale, nd))
            l_n.append(round(inc["l"][i] * scale, nd))
            c_n.append(round(cl, nd))
            v_n.append(inc["v"][i])
            added += 1

    if added == 0:
        return code, old_rec, "up_to_date"
    if len(d_n) > MAX_BARS:
        sl = len(d_n) - MAX_BARS
        d_n, o_n, h_n, l_n, c_n, v_n = d_n[sl:], o_n[sl:], h_n[sl:], l_n[sl:], c_n[sl:], v_n[sl:]
    return code, {"d": d_n, "o": o_n, "h": h_n, "l": l_n, "c": c_n, "v": v_n}, f"appended_{added}"


def atomic_write_json(path: str, obj: dict):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(tmp, path)


def main():
    ap = argparse.ArgumentParser(description="Incrementally update BBG 5Y daily OHLCV shards via Yahoo Finance v8.")
    ap.add_argument("--workers", type=int, default=16, help="Concurrent Yahoo fetch workers (default: 16)")
    ap.add_argument("--limit", type=int, default=0, help="Limit total stocks for quick test (0 = all)")
    ap.add_argument("--dry-run", action="store_true", help="Fetch & validate without writing shard files")
    args = ap.parse_args()

    if not os.path.exists(INDEX_PATH):
        print(f"[SKIP] {INDEX_PATH} not found yet — run scripts/fetch_bbg_5y_daily_shards.py once on Bloomberg PC to seed 5Y shards.")
        return

    idx = json.loads(open(INDEX_PATH, "r", encoding="utf-8").read())
    by_code = idx.get("by_code") or {}
    if not by_code:
        print("[SKIP] index.json has no stocks.")
        return

    # Load all shard JSONs
    shards_data = {}
    tasks = []
    for code, sh_fn in sorted(by_code.items()):
        if sh_fn not in shards_data:
            p = os.path.join(SHARD_DIR, sh_fn)
            if os.path.exists(p):
                shards_data[sh_fn] = json.loads(open(p, "r", encoding="utf-8").read())
            else:
                shards_data[sh_fn] = {"updated_at": now_bjt_str(), "shard": sh_fn, "stocks": {}}
        mkt = shard_to_mkt(sh_fn)
        rec = shards_data[sh_fn].get("stocks", {}).get(code)
        tasks.append((sh_fn, mkt, code, rec))

    if args.limit > 0:
        tasks = tasks[: args.limit]

    print(f"Updating {len(tasks)} stocks across {len(shards_data)} shards via Yahoo Finance v8 (workers={args.workers})...")
    stats = {"appended": 0, "up_to_date": 0, "escalated_5y": 0, "keep_err": 0}
    dirty_shards = set()

    def _work(t):
        sh_fn, mkt, code, rec = t
        c, new_rec, status = update_one_stock(mkt, code, rec)
        return sh_fn, c, new_rec, status

    t0 = time.time()
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        for sh_fn, code, new_rec, status in ex.map(_work, tasks):
            if status.startswith("appended_"):
                stats["appended"] += 1
                shards_data[sh_fn]["stocks"][code] = new_rec
                dirty_shards.add(sh_fn)
            elif status == "escalated_5y":
                stats["escalated_5y"] += 1
                shards_data[sh_fn]["stocks"][code] = new_rec
                dirty_shards.add(sh_fn)
            elif status == "up_to_date":
                stats["up_to_date"] += 1
            else:
                stats["keep_err"] += 1

    elapsed = time.time() - t0
    print(f"Done in {elapsed:.1f}s | appended={stats['appended']}, escalated_5y={stats['escalated_5y']}, up_to_date={stats['up_to_date']}, kept_on_err={stats['keep_err']}")

    if args.dry_run:
        print("Dry-run: no files written.")
        return

    ts = now_bjt_str()
    for sh_fn in sorted(dirty_shards):
        sd = shards_data[sh_fn]
        out = {
            "updated_at": ts,
            "source": "Bloomberg 5Y Base + Yahoo Finance v8 Incremental (Total-Return Adjusted)",
            "shard": sh_fn,
            "count": len(sd.get("stocks", {})),
            "stocks": sd.get("stocks", {}),
        }
        atomic_write_json(os.path.join(SHARD_DIR, sh_fn), out)

    if dirty_shards:
        idx_out = {
            "updated_at": ts,
            "source": "Bloomberg 5Y Base + Yahoo Finance v8 Incremental Shards",
            "total_stocks": len(by_code),
            "num_shards": len(shards_data),
            "by_code": by_code,
        }
        atomic_write_json(INDEX_PATH, idx_out)
        print(f"Written {len(dirty_shards)} updated shards + index.json (updated_at={ts}).")


if __name__ == "__main__":
    main()
