#!/usr/bin/env python3
"""
WorkBuddy Game — 5Y Real Daily OHLCV Candlestick Dataset Builder.
Fetches total-return adjusted daily OHLCV (Yahoo Finance v8 with gzip + adjclose scaling)
for ~150 liquid US / HK / A-share flagship & high-beta stocks used by all candlestick games
(quiz, knife, sprint, diamond, wordle).

Enforces WorkBuddy Financial Data Fetching standards:
- Accept-Encoding: gzip on Yahoo Finance v8
- OHLC scaled by adjclose / close for split/dividend continuity
- HKEX ticker-reuse listing-date gate (00300 Midea >= 2024-09-17)
- Pre-IPO <=0.01 placeholder purge & >=4.0x / <=0.25x cliff rejection
- Strict RFC 8259 JSON (allow_nan=False) & updated_at as first top-level key
"""
import concurrent.futures
import gzip
import json
import math
import os
import time
import urllib.request
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(REPO_ROOT, "data")
BJT = timezone(timedelta(hours=8))
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"

HKEX_TICKER_REUSE_START = {"00300": "2024-09-17"}

# Curated 150-stock tri-market universe (60 US + 45 HK + 45 A-share):
# Mix of iconic blue chips, high-beta growth, cyclicals, and notable bull/bear/crash cases
UNIVERSE = [
    # --- US (60) ---
    ("AAPL", "US", "Apple Inc.", "信息技术"),
    ("MSFT", "US", "Microsoft", "信息技术"),
    ("NVDA", "US", "NVIDIA", "信息技术"),
    ("AMZN", "US", "Amazon", "可选消费"),
    ("GOOGL", "US", "Alphabet", "通讯服务"),
    ("META", "US", "Meta Platforms", "通讯服务"),
    ("TSLA", "US", "Tesla", "可选消费"),
    ("AVGO", "US", "Broadcom", "信息技术"),
    ("LLY", "US", "Eli Lilly", "医疗保健"),
    ("JPM", "US", "JPMorgan Chase", "金融"),
    ("V", "US", "Visa", "金融"),
    ("MA", "US", "Mastercard", "金融"),
    ("COST", "US", "Costco", "必需消费"),
    ("WMT", "US", "Walmart", "必需消费"),
    ("NFLX", "US", "Netflix", "通讯服务"),
    ("AMD", "US", "AMD", "信息技术"),
    ("ORCL", "US", "Oracle", "信息技术"),
    ("CRM", "US", "Salesforce", "信息技术"),
    ("ADBE", "US", "Adobe", "信息技术"),
    ("INTC", "US", "Intel", "信息技术"),
    ("QCOM", "US", "Qualcomm", "信息技术"),
    ("ASML", "US", "ASML", "信息技术"),
    ("MU", "US", "Micron", "信息技术"),
    ("DIS", "US", "Walt Disney", "通讯服务"),
    ("NKE", "US", "Nike", "可选消费"),
    ("KO", "US", "Coca-Cola", "必需消费"),
    ("PEP", "US", "PepsiCo", "必需消费"),
    ("XOM", "US", "Exxon Mobil", "能源"),
    ("UNH", "US", "UnitedHealth", "医疗保健"),
    ("BRK-B", "US", "Berkshire Hathaway", "金融"),
    ("PLTR", "US", "Palantir", "信息技术"),
    ("COIN", "US", "Coinbase", "金融"),
    ("SMCI", "US", "Super Micro", "信息技术"),
    ("PYPL", "US", "PayPal", "金融"),
    ("MRNA", "US", "Moderna", "医疗保健"),
    ("BA", "US", "Boeing", "工业"),
    ("SBUX", "US", "Starbucks", "可选消费"),
    ("PFE", "US", "Pfizer", "医疗保健"),
    ("CVX", "US", "Chevron", "能源"),
    ("GS", "US", "Goldman Sachs", "金融"),
    ("MS", "US", "Morgan Stanley", "金融"),
    ("CAT", "US", "Caterpillar", "工业"),
    ("GE", "US", "GE Aerospace", "工业"),
    ("UBER", "US", "Uber", "工业"),
    ("ABNB", "US", "Airbnb", "可选消费"),
    ("CRWD", "US", "CrowdStrike", "信息技术"),
    ("PANW", "US", "Palo Alto", "信息技术"),
    ("NOW", "US", "ServiceNow", "信息技术"),
    ("AMAT", "US", "Applied Materials", "信息技术"),
    ("LRCX", "US", "Lam Research", "信息技术"),
    ("KLAC", "US", "KLA Corp", "信息技术"),
    ("TXN", "US", "Texas Instruments", "信息技术"),
    ("CEG", "US", "Constellation Energy", "公用事业"),
    ("VST", "US", "Vistra Corp", "公用事业"),
    ("AXON", "US", "Axon Enterprise", "工业"),
    ("APP", "US", "AppLovin", "信息技术"),
    ("MSTR", "US", "Strategy (MSTR)", "信息技术"),
    ("ENPH", "US", "Enphase Energy", "信息技术"),
    ("DG", "US", "Dollar General", "必需消费"),
    ("EL", "US", "Estee Lauder", "必需消费"),

    # --- HK (45) ---
    ("00700", "HK", "腾讯控股", "通讯服务"),
    ("09988", "HK", "阿里巴巴-W", "可选消费"),
    ("03690", "HK", "美团-W", "可选消费"),
    ("01810", "HK", "小米集团-W", "信息技术"),
    ("00941", "HK", "中国移动", "通讯服务"),
    ("00388", "HK", "香港交易所", "金融"),
    ("00005", "HK", "汇丰控股", "金融"),
    ("01299", "HK", "友邦保险", "金融"),
    ("00883", "HK", "中国海洋石油", "能源"),
    ("01088", "HK", "中国神华", "能源"),
    ("02318", "HK", "中国平安", "金融"),
    ("00981", "HK", "中芯国际", "信息技术"),
    ("01211", "HK", "比亚迪股份", "可选消费"),
    ("00300", "HK", "美的集团", "可选消费"),
    ("09618", "HK", "京东集团-SW", "可选消费"),
    ("09999", "HK", "网易-S", "通讯服务"),
    ("02020", "HK", "安踏体育", "可选消费"),
    ("00939", "HK", "建设银行", "金融"),
    ("01398", "HK", "工商银行", "金融"),
    ("03968", "HK", "招商银行", "金融"),
    ("09888", "HK", "百度集团-SW", "通讯服务"),
    ("01024", "HK", "快手-W", "通讯服务"),
    ("09626", "HK", "哔哩哔哩-W", "通讯服务"),
    ("02015", "HK", "理想汽车-W", "可选消费"),
    ("09868", "HK", "小鹏汽车-W", "可选消费"),
    ("09866", "HK", "蔚来-SW", "可选消费"),
    ("00175", "HK", "吉利汽车", "可选消费"),
    ("02331", "HK", "李宁", "可选消费"),
    ("06862", "HK", "海底捞", "可选消费"),
    ("09992", "HK", "泡泡玛特", "可选消费"),
    ("02269", "HK", "药明生物", "医疗保健"),
    ("02359", "HK", "药明康德", "医疗保健"),
    ("06160", "HK", "百济神州", "医疗保健"),
    ("01801", "HK", "信达生物", "医疗保健"),
    ("02899", "HK", "紫金矿业", "原材料"),
    ("00857", "HK", "中国石油股份", "能源"),
    ("00386", "HK", "中国石油化工", "能源"),
    ("00968", "HK", "信义光能", "信息技术"),
    ("02382", "HK", "舜宇光学科技", "信息技术"),
    ("00992", "HK", "联想集团", "信息技术"),
    ("00268", "HK", "金蝶国际", "信息技术"),
    ("06060", "HK", "众安在线", "金融"),
    ("01109", "HK", "华润置地", "房地产"),
    ("00688", "HK", "中国海外发展", "房地产"),
    ("09961", "HK", "携程集团-S", "可选消费"),

    # --- A-Share (45) ---
    ("600519.SH", "A", "贵州茅台", "必需消费"),
    ("300750.SZ", "A", "宁德时代", "工业"),
    ("002594.SZ", "A", "比亚迪", "可选消费"),
    ("601318.SH", "A", "中国平安", "金融"),
    ("600036.SH", "A", "招商银行", "金融"),
    ("000858.SZ", "A", "五粮液", "必需消费"),
    ("000333.SZ", "A", "美的集团", "可选消费"),
    ("600900.SH", "A", "长江电力", "公用事业"),
    ("601899.SH", "A", "紫金矿业", "原材料"),
    ("601012.SH", "A", "隆基绿能", "工业"),
    ("600276.SH", "A", "恒瑞医药", "医疗保健"),
    ("002415.SZ", "A", "海康威视", "信息技术"),
    ("601138.SH", "A", "工业富联", "信息技术"),
    ("300308.SZ", "A", "中际旭创", "信息技术"),
    ("300502.SZ", "A", "新易盛", "信息技术"),
    ("688981.SH", "A", "中芯国际", "信息技术"),
    ("688256.SH", "A", "寒武纪-U", "信息技术"),
    ("688041.SH", "A", "海光信息", "信息技术"),
    ("002371.SZ", "A", "北方华创", "信息技术"),
    ("688012.SH", "A", "中微公司", "信息技术"),
    ("002475.SZ", "A", "立讯精密", "信息技术"),
    ("600030.SH", "A", "中信证券", "金融"),
    ("300059.SZ", "A", "东方财富", "金融"),
    ("601088.SH", "A", "中国神华", "能源"),
    ("600938.SH", "A", "中国海油", "能源"),
    ("601857.SH", "A", "中国石油", "能源"),
    ("600941.SH", "A", "中国移动", "通讯服务"),
    ("600309.SH", "A", "万华化学", "原材料"),
    ("000568.SZ", "A", "泸州老窖", "必需消费"),
    ("600809.SH", "A", "山西汾酒", "必需消费"),
    ("603288.SH", "A", "海天味业", "必需消费"),
    ("601888.SH", "A", "中国中免", "可选消费"),
    ("300760.SZ", "A", "迈瑞医疗", "医疗保健"),
    ("603259.SH", "A", "药明康德", "医疗保健"),
    ("300015.SZ", "A", "爱尔眼科", "医疗保健"),
    ("002714.SZ", "A", "牧原股份", "必需消费"),
    ("600031.SH", "A", "三一重工", "工业"),
    ("300274.SZ", "A", "阳光电源", "工业"),
    ("002460.SZ", "A", "赣锋锂业", "原材料"),
    ("002466.SZ", "A", "天齐锂业", "原材料"),
    ("000002.SZ", "A", "万科A", "房地产"),
    ("600048.SH", "A", "保利发展", "房地产"),
    ("601919.SH", "A", "中远海控", "工业"),
    ("600887.SH", "A", "伊利股份", "必需消费"),
    ("000651.SZ", "A", "格力电器", "可选消费"),
]


def to_yahoo(code, mkt):
    if mkt == "US":
        return code
    if mkt == "HK":
        return f"{int(code):04d}.HK"
    if code.endswith(".SH"):
        return code[:-3] + ".SS"
    return code


def _fetch_yahoo_bars(code, mkt, rng):
    yf = to_yahoo(code, mkt)
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{yf}?range={rng}&interval=1d"
    min_dt = HKEX_TICKER_REUSE_START.get(code)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=14) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip" or raw[:2] == b"\x1f\x8b":
                    raw = gzip.decompress(raw)
            d = json.loads(raw.decode("utf-8"))
            res = (d.get("chart") or {}).get("result")
            if not res:
                return None
            r0 = res[0]
            ts = r0.get("timestamp") or []
            q = (r0.get("indicators") or {}).get("quote", [{}])[0]
            adj_arr = ((r0.get("indicators") or {}).get("adjclose") or [{}])[0].get("adjclose") or []
            opens, highs, lows, closes, vols = q.get("open") or [], q.get("high") or [], q.get("low") or [], q.get("close") or [], q.get("volume") or []

            seen = set()
            bars = []
            for i, t in enumerate(ts):
                c = closes[i] if i < len(closes) else None
                o = opens[i] if i < len(opens) else c
                h = highs[i] if i < len(highs) else c
                l = lows[i] if i < len(lows) else c
                v = vols[i] if i < len(vols) else 0
                ac = adj_arr[i] if i < len(adj_arr) else c
                if c is None or ac is None or not (math.isfinite(c) and math.isfinite(ac) and c > 0 and ac > 0):
                    continue
                if o is None or h is None or l is None or not (math.isfinite(o) and math.isfinite(h) and math.isfinite(l)):
                    o = h = l = c
                dt = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d")
                if min_dt and dt < min_dt:
                    continue
                if dt in seen:
                    continue
                seen.add(dt)
                fac = ac / c
                ao = round(o * fac, 3)
                ah = round(h * fac, 3)
                al = round(l * fac, 3)
                ac_r = round(ac, 3)
                ah = max(ah, ao, ac_r)
                al = min(al, ao, ac_r)
                if al <= 0.01:
                    continue
                vol_i = int(v) if (v is not None and math.isfinite(v) and v >= 0) else 0
                bars.append((dt, ao, ah, al, ac_r, vol_i))
            return bars
        except Exception:
            time.sleep(0.5 * (attempt + 1))
    return None


def _clean_and_pack(code, mkt, name, sec, raw_bars):
    # Sort chronologically, deduplicate by date, apply 3-gate hygiene (PX>=1.0, suspended flat filter, 4x cliff guard)
    by_dt = {}
    for b in raw_bars:
        by_dt[b[0]] = b
    bars = [by_dt[d] for d in sorted(by_dt.keys())]
    clean = []
    for b in bars:
        if b[4] < 1.0:
            continue
        if clean:
            if b[4] == clean[-1][4] and b[5] <= 0:
                continue
            ratio = b[4] / clean[-1][4]
            if ratio >= 4.0 or ratio <= 0.25:
                continue
        clean.append(b)
    if len(clean) < 200:
        return None
    # Keep rolling ~5Y window (max 1,350 trading days)
    clean = clean[-1350:]
    cs = [b[4] for b in clean]
    pk = cs[0]
    mdd = 0.0
    for x in cs:
        if x > pk:
            pk = x
        dd = (x / pk - 1.0) * 100.0
        if dd < mdd:
            mdd = dd
    r5y = (cs[-1] / cs[0] - 1.0) * 100.0
    return {
        "meta": {
            "c": code, "m": mkt, "n": name, "s": sec,
            "n_bars": len(clean), "first_dt": clean[0][0], "last_dt": clean[-1][0],
            "mdd_5y": round(mdd, 1), "r5y": round(r5y, 1),
            "has_crash40": mdd <= -40.0
        },
        "series": {
            "d": [b[0] for b in clean],
            "o": [b[1] for b in clean],
            "h": [b[2] for b in clean],
            "l": [b[3] for b in clean],
            "c": [b[4] for b in clean],
            "v": [b[5] for b in clean],
        }
    }


def _series_to_bars(ser):
    ds, os_, hs, ls, cs, vs = ser["d"], ser["o"], ser["h"], ser["l"], ser["c"], ser["v"]
    return [(ds[i], os_[i], hs[i], ls[i], cs[i], vs[i]) for i in range(len(ds))]


def fetch_one_incremental(args):
    item, existing_ser, force_full = args
    code, mkt, name, sec = item
    if existing_ser and len(existing_ser.get("d", [])) >= 200 and not force_full:
        old_bars = _series_to_bars(existing_ser)
        old_map = {b[0]: b[4] for b in old_bars}
        inc_bars = _fetch_yahoo_bars(code, mkt, "1mo")
        if inc_bars:
            # Check for dividend/split adjclose drift on overlapping dates (>0.5% triggers full 5Y refresh)
            drifted = False
            for b in inc_bars:
                if b[0] in old_map and old_map[b[0]] > 0:
                    if abs(b[4] / old_map[b[0]] - 1.0) > 0.005:
                        drifted = True
                        break
            if not drifted:
                new_added = sum(1 for b in inc_bars if b[0] not in old_map)
                packed = _clean_and_pack(code, mkt, name, sec, old_bars + inc_bars)
                if packed:
                    return packed, ("inc", new_added)
            else:
                full_bars = _fetch_yahoo_bars(code, mkt, "5y")
                if full_bars:
                    packed = _clean_and_pack(code, mkt, name, sec, full_bars)
                    if packed:
                        return packed, ("adj_full", max(0, len(packed["series"]["d"]) - len(old_bars)))
        # Fetch failed -> safely retain existing verified series
        packed = _clean_and_pack(code, mkt, name, sec, old_bars)
        if packed:
            return packed, ("retained", 0)
        return None, ("failed", 0)

    # Full 5Y fetch (initial or --full)
    full_bars = _fetch_yahoo_bars(code, mkt, "5y")
    if full_bars:
        packed = _clean_and_pack(code, mkt, name, sec, full_bars)
        if packed:
            return packed, ("full", len(packed["series"]["d"]))
    if existing_ser and len(existing_ser.get("d", [])) >= 200:
        packed = _clean_and_pack(code, mkt, name, sec, _series_to_bars(existing_ser))
        if packed:
            return packed, ("retained", 0)
    return None, ("failed", 0)


def main():
    import sys
    force_full = "--full" in sys.argv
    os.makedirs(OUT_DIR, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    # Load existing shards for incremental merge & failure fallback
    existing = {"US": {}, "HK": {}, "A": {}}
    for mk in ("US", "HK", "A"):
        p = os.path.join(OUT_DIR, f"daily_{mk}.json")
        if os.path.isfile(p):
            try:
                existing[mk] = json.load(open(p, "r", encoding="utf-8")).get("stocks", {})
            except Exception:
                existing[mk] = {}

    tasks = [(it, existing.get(it[1], {}).get(it[0]), force_full) for it in UNIVERSE]
    results = []
    stats = {"inc": 0, "adj_full": 0, "full": 0, "retained": 0, "failed": 0, "new_bars": 0}
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        for res, (mode, added) in ex.map(fetch_one_incremental, tasks):
            stats[mode] = stats.get(mode, 0) + 1
            stats["new_bars"] += added
            if res:
                results.append(res)

    shards = {"US": {}, "HK": {}, "A": {}}
    metas = []
    for r in results:
        m = r["meta"]
        metas.append(m)
        shards[m["m"]][m["c"]] = r["series"]

    asof = max((m["last_dt"] for m in metas), default="")
    counts = {k: len(v) for k, v in shards.items()}
    idx_obj = {
        "updated_at": now_str,
        "schema_version": "1.1",
        "asof_date": asof,
        "n_stocks": len(metas),
        "counts": counts,
        "items": metas,
    }
    with open(os.path.join(OUT_DIR, "daily_index.json"), "w", encoding="utf-8") as f:
        json.dump(idx_obj, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in shards.items():
        obj = {"updated_at": now_str, "market": mk, "asof_date": asof, "stocks": data}
        outp = os.path.join(OUT_DIR, f"daily_{mk}.json")
        with open(outp, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        print(f"  wrote data/daily_{mk}.json ({len(data)} stocks, {os.path.getsize(outp):,} bytes)")

    print(f"DONE: {len(metas)}/{len(UNIVERSE)} stocks built, asof={asof}, counts={counts}, incremental_stats={stats}")


if __name__ == "__main__":
    main()
