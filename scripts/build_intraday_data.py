#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Build 60-Day Real 5-Minute Intraday OHLCV Shards & Live Empirical Microstructure Benchmarks
for WorkBuddy Game — 09 Intraday Tape Lab (intraday/).

Fetches 45 ultra-liquid US (20), HK (13), and A-share (12) leaders & ETFs via Yahoo Finance v8 API,
computes strictly Point-In-Time (PIT) U-shaped intraday volume profiles, rolling ADR%, and
real empirical win rates / mean returns across ~4,400+ intraday decision points.

Outputs (all with updated_at as first top-level key, zero NaN/Infinity):
  - data/intraday_index.json   (universe metadata, U-shaped volume curves, live empirical stats)
  - data/intraday_US.json      (sharded 5m sessions for US)
  - data/intraday_HK.json      (sharded 5m sessions for HK)
  - data/intraday_A.json       (sharded 5m sessions for A-shares)

Compatible with Python 3.6 - 3.12 (stdlib + optional numpy fallback).
"""
import gzip
import json
import math
import os
import statistics
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)", "Accept-Encoding": "gzip"}

UNIVERSE = [
    # US (20 flagship stocks & ETFs)
    ("NVDA", "NVDA", "英伟达", "US", "半导体"),
    ("AAPL", "AAPL", "苹果", "US", "科技硬件"),
    ("MSFT", "MSFT", "微软", "US", "软件云计算"),
    ("TSLA", "TSLA", "特斯拉", "US", "新能源车"),
    ("AMZN", "AMZN", "亚马逊", "US", "互联网零售"),
    ("META", "META", "Meta", "US", "互联网广告"),
    ("GOOGL", "GOOGL", "谷歌", "US", "互联网"),
    ("AMD", "AMD", "AMD", "US", "半导体"),
    ("AVGO", "AVGO", "博通", "US", "半导体"),
    ("NFLX", "NFLX", "奈飞", "US", "流媒体"),
    ("JPM", "JPM", "摩根大通", "US", "金融银行"),
    ("GS", "GS", "高盛", "US", "投资银行"),
    ("XOM", "XOM", "埃克森美孚", "US", "能源"),
    ("LLY", "LLY", "礼来", "US", "医药"),
    ("PLTR", "PLTR", "Palantir", "US", "AI软件"),
    ("COIN", "COIN", "Coinbase", "US", "加密金融"),
    ("SPY", "SPY", "标普500 ETF", "US", "宽基指数"),
    ("QQQ", "QQQ", "纳指100 ETF", "US", "科技指数"),
    ("SMH", "SMH", "半导体 ETF", "US", "行业ETF"),
    ("GLD", "GLD", "黄金 ETF", "US", "大宗商品"),
    # HK (13 flagship stocks & ETF)
    ("00700", "0700.HK", "腾讯控股", "HK", "互联网"),
    ("09988", "9988.HK", "阿里巴巴", "HK", "互联网电商"),
    ("03690", "3690.HK", "美团", "HK", "本地生活"),
    ("01810", "1810.HK", "小米集团", "HK", "消费电子"),
    ("01211", "1211.HK", "比亚迪股份", "HK", "新能源车"),
    ("00981", "0981.HK", "中芯国际", "HK", "半导体"),
    ("09888", "9888.HK", "百度集团", "HK", "互联网"),
    ("09618", "9618.HK", "京东集团", "HK", "电商物流"),
    ("00388", "0388.HK", "香港交易所", "HK", "金融"),
    ("00005", "0005.HK", "汇丰控股", "HK", "银行"),
    ("00941", "0941.HK", "中国移动", "HK", "通信"),
    ("00883", "0883.HK", "中国海洋石油", "HK", "能源"),
    ("02800", "2800.HK", "盈富基金", "HK", "宽基指数"),
    # A-share (12 flagship stocks & ETF)
    ("600519.SH", "600519.SS", "贵州茅台", "A", "白酒消费"),
    ("300750.SZ", "300750.SZ", "宁德时代", "A", "新能源电池"),
    ("601318.SH", "601318.SS", "中国平安", "A", "非银金融"),
    ("002594.SZ", "002594.SZ", "比亚迪", "A", "新能源车"),
    ("600036.SH", "600036.SS", "招商银行", "A", "银行"),
    ("000858.SZ", "000858.SZ", "五粮液", "A", "白酒消费"),
    ("601899.SH", "601899.SS", "紫金矿业", "A", "有色金属"),
    ("600276.SH", "600276.SS", "恒瑞医药", "A", "医药"),
    ("300059.SZ", "300059.SZ", "东方财富", "A", "金融科技"),
    ("002475.SZ", "002475.SZ", "立讯精密", "A", "消费电子"),
    ("601138.SH", "601138.SS", "工业富联", "A", "算力硬件"),
    ("510300.SH", "510300.SS", "沪深300 ETF", "A", "宽基指数"),
]

MAX_SESSIONS_PER_STOCK = 30


def r2(v):
    return round(float(v), 2) if (v is not None and math.isfinite(v)) else None


def r3(v):
    return round(float(v), 3) if (v is not None and math.isfinite(v)) else None


def med(arr):
    xs = sorted(v for v in arr if v is not None and math.isfinite(v))
    if not xs:
        return None
    n = len(xs)
    return xs[n // 2] if n % 2 == 1 else 0.5 * (xs[n // 2 - 1] + xs[n // 2])


def fetch_5m(args):
    item, rng = args
    code, ysym, name, mkt, sec = item
    url = "https://query1.finance.yahoo.com/v8/finance/chart/%s?interval=5m&range=%s&includePrePost=false" % (ysym, rng)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=18) as resp:
                raw = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip" or raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
                data = json.loads(raw.decode("utf-8"))
            res = data["chart"]["result"][0]
            meta = res["meta"]
            gmtoff = int(meta.get("gmtoffset", 0))
            ts = res.get("timestamp") or []
            q = res["indicators"]["quote"][0]
            os_, hs, ls, cs, vs = q["open"], q["high"], q["low"], q["close"], q["volume"]
            days = {}
            for i, t in enumerate(ts):
                o, h, l, c, v = os_[i], hs[i], ls[i], cs[i], vs[i]
                if o is None or h is None or l is None or c is None or c <= 0:
                    continue
                if not (math.isfinite(o) and math.isfinite(h) and math.isfinite(l) and math.isfinite(c)):
                    continue
                v = float(v or 0.0)
                if not math.isfinite(v) or v < 0:
                    v = 0.0
                dt_loc = datetime.fromtimestamp(t + gmtoff, timezone.utc)
                dstr = dt_loc.strftime("%Y-%m-%d")
                hm = dt_loc.strftime("%H:%M")
                days.setdefault(dstr, []).append((hm, float(o), float(h), float(l), float(c), v))
            min_bars = 65 if mkt == "US" else (52 if mkt == "HK" else 40)
            sessions = []
            prev_close = None
            for dstr in sorted(days.keys()):
                bars = days[dstr]
                if len(bars) >= min_bars and prev_close is not None and prev_close > 0:
                    sessions.append({"d": dstr, "pc": prev_close, "bars": bars})
                if bars:
                    prev_close = bars[-1][4]
            return item, sessions
        except Exception:
            time.sleep(0.5 * (attempt + 1))
    return item, []


def calc_rsi14(closes):
    n = len(closes)
    out = [None] * n
    if n <= 15:
        return out
    gains = [0.0] * n
    losses = [0.0] * n
    for i in range(1, n):
        d = closes[i] - closes[i - 1]
        if d > 0:
            gains[i] = d
        else:
            losses[i] = -d
    ag = sum(gains[1:15]) / 14.0
    al = sum(losses[1:15]) / 14.0
    out[14] = 100.0 if al == 0 else (100.0 - 100.0 / (1.0 + ag / al))
    for i in range(15, n):
        ag = (ag * 13.0 + gains[i]) / 14.0
        al = (al * 13.0 + losses[i]) / 14.0
        out[i] = 100.0 if al == 0 else (100.0 - 100.0 / (1.0 + ag / al))
    return out


def pack_stat(sub):
    n = len(sub)
    if n == 0:
        return {"n": 0, "win_c": 50.0, "avg_c": 0.0, "med_c": 0.0, "win_60": 50.0, "avg_60": 0.0}
    rc = [x["ret_close"] for x in sub]
    r6 = [x["ret_60m"] for x in sub]
    return {
        "n": n,
        "win_c": round(sum(1 for v in rc if v > 0) / float(n) * 100.0, 1),
        "avg_c": round(sum(rc) / float(n), 3),
        "med_c": round(med(rc), 3),
        "win_60": round(sum(1 for v in r6 if v > 0) / float(n) * 100.0, 1),
        "avg_60": round(sum(r6) / float(n), 3),
    }


def _stored_sess_to_raw(s_obj):
    ts, os_, hs, ls, cs, vs = s_obj["t"], s_obj["o"], s_obj["h"], s_obj["l"], s_obj["c"], s_obj["v"]
    bars = [(ts[i], float(os_[i]), float(hs[i]), float(ls[i]), float(cs[i]), float(vs[i])) for i in range(len(ts))]
    return {"d": s_obj["d"], "pc": float(s_obj["pc"]), "bars": bars}


def main():
    import sys
    force_full = "--full" in sys.argv
    t0 = time.time()
    data_dir = os.path.join(REPO_ROOT, "data")
    existing_shards = {"US": {}, "HK": {}, "A": {}}
    for mk in ("US", "HK", "A"):
        ep = os.path.join(data_dir, "intraday_%s.json" % mk)
        if os.path.isfile(ep):
            try:
                existing_shards[mk] = json.load(open(ep, "r", encoding="utf-8")).get("stocks", {})
            except Exception:
                existing_shards[mk] = {}

    tasks = []
    inc_cnt = 0
    for it in UNIVERSE:
        code, ysym, name, mkt, sec = it
        old_st = existing_shards.get(mkt, {}).get(code)
        has_enough = bool(old_st and len(old_st.get("sessions", [])) >= 24)
        rng = "15d" if (has_enough and not force_full) else "60d"
        if rng == "15d":
            inc_cnt += 1
        tasks.append((it, rng))

    print("Fetching 5m intraday OHLCV for %d flagship tickers (%d incremental 15d, %d full 60d)..." % (
        len(UNIVERSE), inc_cnt, len(UNIVERSE) - inc_cnt))
    fetched = []
    with ThreadPoolExecutor(max_workers=10) as ex:
        for item, new_sessions in ex.map(fetch_5m, tasks):
            code, ysym, name, mkt, sec = item
            old_st = existing_shards.get(mkt, {}).get(code)
            by_d = {}
            if old_st and old_st.get("sessions") and not force_full:
                for so in old_st["sessions"]:
                    by_d[so["d"]] = _stored_sess_to_raw(so)
            for ns in new_sessions:
                by_d[ns["d"]] = ns
            # Keep up to 60 rolling trading days chronologically (preserves history beyond Yahoo's 60D cap)
            merged = [by_d[d] for d in sorted(by_d.keys())[-60:]]
            fetched.append((item, merged))

    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    shards = {"US": {}, "HK": {}, "A": {}}
    profiles = {}
    index_items = []
    all_records = []
    max_date = ""
    min_date = "9999-99-99"
    total_sessions_scanned = 0
    total_sessions_stored = 0

    for item, sessions in fetched:
        code, ysym, name, mkt, sec = item
        if len(sessions) < 12:
            print("  SKIP %s (%s): only %d sessions" % (code, mkt, len(sessions)))
            continue
        total_sessions_scanned += len(sessions)
        hist_cum_vol = []
        hist_bar_vol = []
        hist_ranges = []
        enriched_sessions = []

        for sess in sessions:
            bars = sess["bars"]
            pc = sess["pc"]
            dstr = sess["d"]
            if dstr > max_date:
                max_date = dstr
            if dstr < min_date:
                min_date = dstr
            n = len(bars)
            o_arr = [b[1] for b in bars]
            h_arr = [b[2] for b in bars]
            l_arr = [b[3] for b in bars]
            c_arr = [b[4] for b in bars]
            v_arr = [b[5] for b in bars]

            cum_v = []
            vwap = []
            sd_vwap = []
            cv_sum = 0.0
            pv_sum = 0.0
            p2v_sum = 0.0
            for i in range(n):
                tp = (h_arr[i] + l_arr[i] + c_arr[i]) / 3.0
                v = v_arr[i]
                cv_sum += v
                pv_sum += tp * v
                p2v_sum += (tp * tp) * v
                cum_v.append(cv_sum)
                if cv_sum > 0:
                    vw = pv_sum / cv_sum
                    var = max(0.0, p2v_sum / cv_sum - vw * vw)
                else:
                    vw = tp
                    var = 0.0
                vwap.append(vw)
                sd_vwap.append(math.sqrt(var))

            rsi = calc_rsi14(c_arr)

            # Evaluate strictly PIT once >= 8 prior sessions exist
            if len(hist_cum_vol) >= 8:
                adr = med(hist_ranges[-20:]) or 2.0
                orb_hi = max(h_arr[:6])
                orb_lo = min(l_arr[:6])
                gap_pct = (o_arr[0] / pc - 1.0) * 100.0

                for frac in (0.38, 0.62):
                    t_idx = int(round(n * frac))
                    if t_idx < 15 or t_idx >= n - 10:
                        continue
                    px = c_arr[t_idx]
                    vw = vwap[t_idx]
                    sd = sd_vwap[t_idx]
                    vz = (px - vw) / sd if sd > 1e-6 else 0.0
                    vw_slope = (vwap[t_idx] / vwap[max(0, t_idx - 6)] - 1.0) * 100.0
                    prior_cv = [hv[min(t_idx, len(hv) - 1)] for hv in hist_cum_vol[-20:] if len(hv) > t_idx]
                    med_cv = med(prior_cv) or 0.0
                    rvol = (cum_v[t_idx] / med_cv) if med_cv > 0 else 1.0
                    path_len = sum(abs(c_arr[j] - c_arr[j - 1]) for j in range(1, t_idx + 1))
                    er = abs(px - o_arr[0]) / path_len if path_len > 1e-9 else 0.0
                    cur_hi = max(h_arr[:t_idx + 1])
                    cur_lo = min(l_arr[:t_idx + 1])
                    rng_adr = ((cur_hi - cur_lo) / pc * 100.0) / max(0.05, adr)
                    pos_rng = (px - cur_lo) / max(1e-9, cur_hi - cur_lo)
                    above_orb = px > orb_hi
                    below_orb = px < orb_lo
                    had_hi_brk = max(h_arr[6:t_idx]) > orb_hi if t_idx > 6 else False
                    had_lo_brk = min(l_arr[6:t_idx]) < orb_lo if t_idx > 6 else False
                    false_up_orb = had_hi_brk and (px < orb_hi)
                    false_dn_orb = had_lo_brk and (px > orb_lo)
                    ret_close = (c_arr[-1] / px - 1.0) * 100.0
                    ret_60m = (c_arr[min(n - 1, t_idx + 12)] / px - 1.0) * 100.0
                    all_records.append({
                        "mkt": mkt, "gap": gap_pct, "vz": vz, "vw_slope": vw_slope,
                        "rvol": rvol, "er": er, "rng_adr": rng_adr, "pos_rng": pos_rng,
                        "rsi": rsi[t_idx] if rsi[t_idx] is not None else 50.0,
                        "above_orb": above_orb, "below_orb": below_orb,
                        "false_up_orb": false_up_orb, "false_dn_orb": false_dn_orb,
                        "ret_close": ret_close, "ret_60m": ret_60m,
                    })

                # Save candidate session with its strictly-PIT baseline ADR & U-curve snapshot
                enriched_sessions.append({
                    "d": dstr,
                    "pc": round(pc, 4),
                    "adr": round(adr, 2),
                    "t": [b[0] for b in bars],
                    "o": [round(b[1], 3) for b in bars],
                    "h": [round(b[2], 3) for b in bars],
                    "l": [round(b[3], 3) for b in bars],
                    "c": [round(b[4], 3) for b in bars],
                    "v": [int(round(b[5])) for b in bars],
                })

            hist_cum_vol.append(cum_v)
            hist_bar_vol.append(v_arr)
            day_rng = (max(h_arr) - min(l_arr)) / pc * 100.0
            if day_rng > 0.05:
                hist_ranges.append(day_rng)

        if not enriched_sessions:
            continue

        # Preserve full rolling window (warm-up sessions from existing shards already have valid ADR/OHLCV; never shrink)
        if len(enriched_sessions) < MAX_SESSIONS_PER_STOCK and len(sessions) > len(enriched_sessions):
            warm = []
            for ws in sessions[:len(sessions) - len(enriched_sessions)]:
                wb = ws["bars"]
                warm.append({
                    "d": ws["d"], "pc": round(ws["pc"], 4), "adr": round(med(hist_ranges[-20:]) or 2.0, 2),
                    "t": [b[0] for b in wb], "o": [round(b[1], 3) for b in wb], "h": [round(b[2], 3) for b in wb],
                    "l": [round(b[3], 3) for b in wb], "c": [round(b[4], 3) for b in wb], "v": [int(round(b[5])) for b in wb],
                })
            enriched_sessions = warm + enriched_sessions
        kept = enriched_sessions[-MAX_SESSIONS_PER_STOCK:]
        total_sessions_stored += len(kept)

        # Compute stock's median U-shaped intraday volume profile (per-bar & cumulative)
        max_len = max(len(hv) for hv in hist_cum_vol)
        u_cum = []
        u_bar = []
        for idx_b in range(max_len):
            cv_vals = [hv[idx_b] for hv in hist_cum_vol if len(hv) > idx_b]
            bv_vals = [hv[idx_b] for hv in hist_bar_vol if len(hv) > idx_b]
            u_cum.append(int(round(med(cv_vals) or 0.0)))
            u_bar.append(int(round(med(bv_vals) or 0.0)))

        shards[mkt][code] = {
            "u_cum": u_cum,
            "u_bar": u_bar,
            "sessions": kept,
        }
        profiles[code] = {
            "u_cum": u_cum,
            "u_bar": u_bar,
            "adr": round(med(hist_ranges[-20:]) or 2.0, 2),
        }
        index_items.append({
            "c": code,
            "n": name,
            "m": mkt,
            "s": sec,
            "ns": len(kept),
            "adr": round(med(hist_ranges[-20:]) or 2.0, 2),
        })

    # Compute Live Empirical Microstructure Stats across ALL ~4,400+ strictly PIT samples
    empirical = {
        "total_samples": len(all_records),
        "total_sessions": total_sessions_scanned,
        "baseline": pack_stat(all_records),
        "by_mkt": {m: pack_stat([x for x in all_records if x["mkt"] == m]) for m in ("US", "HK", "A")},
        "setups": {
            "gap_crap": pack_stat([x for x in all_records if x["gap"] > 1.0 and x["vz"] < -0.3]),
            "gap_reclaim": pack_stat([x for x in all_records if x["gap"] < -1.0 and x["vz"] > 0.3]),
            "gap_go": pack_stat([x for x in all_records if x["gap"] > 1.0 and x["vz"] > 0 and x["above_orb"]]),
            "gap_dn_cont": pack_stat([x for x in all_records if x["gap"] < -1.0 and x["vz"] < 0 and x["below_orb"]]),
            "orb_trap_up": pack_stat([x for x in all_records if x["false_up_orb"] and x["vz"] < 0]),
            "orb_trap_dn": pack_stat([x for x in all_records if x["false_dn_orb"] and x["vz"] > 0]),
            "orb_brk_up": pack_stat([x for x in all_records if x["above_orb"] and x["vz"] > 0 and x["rvol"] > 1.2]),
            "orb_brk_dn": pack_stat([x for x in all_records if x["below_orb"] and x["vz"] < 0 and x["rvol"] > 1.2]),
            "ext_up": pack_stat([x for x in all_records if x["vz"] > 2.0 and x["rng_adr"] > 1.0]),
            "ext_dn": pack_stat([x for x in all_records if x["vz"] < -2.0 and x["rng_adr"] > 1.0]),
            "trend_up": pack_stat([x for x in all_records if x["er"] > 0.40 and x["pos_rng"] > 0.8 and x["vz"] > 0]),
            "trend_dn": pack_stat([x for x in all_records if x["er"] > 0.40 and x["pos_rng"] < 0.2 and x["vz"] < 0]),
            "rsi_hi_trend": pack_stat([x for x in all_records if x["rsi"] > 70 and x["er"] > 0.35]),
            "rsi_hi": pack_stat([x for x in all_records if x["rsi"] > 70]),
            "rsi_lo": pack_stat([x for x in all_records if x["rsi"] < 30]),
            "vwap_bull": pack_stat([x for x in all_records if x["vz"] > 0 and x["vw_slope"] > 0.05]),
            "vwap_bear": pack_stat([x for x in all_records if x["vz"] < 0 and x["vw_slope"] < -0.05]),
        },
    }

    data_dir = os.path.join(REPO_ROOT, "data")
    os.makedirs(data_dir, exist_ok=True)

    idx_payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": max_date,
        "start_date": min_date,
        "interval": "5m",
        "count": len(index_items),
        "sessions_stored": total_sessions_stored,
        "markets": {k: len(v) for k, v in shards.items()},
        "empirical": empirical,
        "items": index_items,
    }
    with open(os.path.join(data_dir, "intraday_index.json"), "w", encoding="utf-8") as f:
        json.dump(idx_payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    prof_payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": max_date,
        "profiles": profiles,
    }
    with open(os.path.join(data_dir, "intraday_profiles.json"), "w", encoding="utf-8") as f:
        json.dump(prof_payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in shards.items():
        shard_payload = {
            "updated_at": now_str,
            "market": mk,
            "interval": "5m",
            "stocks": data,
        }
        p = os.path.join(data_dir, "intraday_%s.json" % mk)
        with open(p, "w", encoding="utf-8") as f:
            json.dump(shard_payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print("Intraday 5m dataset built in %.1fs: %d stocks, %d sessions stored (%d scanned), %d PIT samples" % (
        time.time() - t0, len(index_items), total_sessions_stored, total_sessions_scanned, len(all_records)))
    for fn in ("intraday_index.json", "intraday_profiles.json", "intraday_US.json", "intraday_HK.json", "intraday_A.json"):
        fp = os.path.join(data_dir, fn)
        print("  %-22s %.1f KB" % (fn, os.path.getsize(fp) / 1024.0))
    print("  Baseline ToClose:", empirical["baseline"])
    print("  Gap-and-Crap    :", empirical["setups"]["gap_crap"])
    print("  Ext Down (<-2s) :", empirical["setups"]["ext_dn"])
    print("  RSI>70 Trend    :", empirical["setups"]["rsi_hi_trend"])


if __name__ == "__main__":
    main()
