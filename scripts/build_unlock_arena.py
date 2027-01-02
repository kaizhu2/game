#!/usr/bin/env python3
"""
WorkBuddy Game — HK Unlock Dip Blind-Test Arena Dataset Builder (unlock-arena)
Extracts strictly-PIT completed >=10% HK unlock blind-test cases from sibling
../workbuddy/hk-unlock-dip/data/{unlock_dip_data,kline_bundle}.json into
game/data/unlock_arena_cases.json. Preserves existing dataset cleanly in CI
when ../workbuddy/ is not present.
"""
import datetime
import json
import os

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WB_DATA_DIR = os.path.join(os.path.dirname(REPO_ROOT), "workbuddy", "hk-unlock-dip", "data")
OUT_PATH = os.path.join(REPO_ROOT, "data", "unlock_arena_cases.json")
BJT = datetime.timezone(datetime.timedelta(hours=8))


def find_idx(dts, target):
    lo, hi = 0, len(dts) - 1
    while lo < hi:
        mid = (lo + hi) >> 1
        if dts[mid] < target:
            lo = mid + 1
        else:
            hi = mid
    return lo


def main():
    now_str = datetime.datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    ud_p = os.path.join(WB_DATA_DIR, "unlock_dip_data.json")
    kl_p = os.path.join(WB_DATA_DIR, "kline_bundle.json")

    if not (os.path.exists(ud_p) and os.path.exists(kl_p)):
        if os.path.exists(OUT_PATH):
            obj = json.load(open(OUT_PATH, encoding="utf-8"))
            out = {"updated_at": now_str}
            for k, v in obj.items():
                if k != "updated_at":
                    out[k] = v
            with open(OUT_PATH, "w", encoding="utf-8") as f:
                json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            print(f"Preserved existing unlock_arena_cases.json ({out.get('n_cases', 0)} cases), refreshed updated_at={now_str}")
            return
        raise FileNotFoundError("Missing sibling workbuddy hk-unlock-dip data and no cached unlock_arena_cases.json")

    ud = json.load(open(ud_p, encoding="utf-8"))
    kl_map = (json.load(open(kl_p, encoding="utf-8")) or {}).get("stocks") or {}

    cases = []
    for it in (ud.get("items") or []):
        if it.get("phase") != "completed" or it.get("realizedRetPct") is None:
            continue
        code = it["code"]
        kl = kl_map.get(code)
        if not kl or not kl.get("d"):
            continue
        dts = kl["d"]
        b_date = str(it.get("buyDate") or "")[:10]
        s_date = str(it.get("sellDate") or "")[:10]
        u_date = str(it.get("unlockDate") or "")[:10]
        if len(b_date) != 10 or len(s_date) != 10:
            continue
        b_idx = find_idx(dts, b_date)
        s_idx = find_idx(dts, s_date)
        t0_idx = find_idx(dts, u_date)
        if dts[b_idx] != b_date or b_idx < 25 or s_idx <= b_idx:
            continue

        pre_start = max(0, b_idx - 48)
        post_end = min(len(dts) - 1, s_idx + 4)
        pre_ohlc = [[round(kl["o"][i], 3), round(kl["c"][i], 3), round(kl["l"][i], 3), round(kl["h"][i], 3)] for i in range(pre_start, b_idx + 1)]
        pre_vol = [int(kl["v"][i]) for i in range(pre_start, b_idx + 1)]
        post_ohlc = [[round(kl["o"][i], 3), round(kl["c"][i], 3), round(kl["l"][i], 3), round(kl["h"][i], 3)] for i in range(b_idx + 1, post_end + 1)]
        post_vol = [int(kl["v"][i]) for i in range(b_idx + 1, post_end + 1)]

        cases.append({
            "id": f"{code}_{u_date}",
            "code": code,
            "name": it.get("name") or code,
            "sector": it.get("sector") or "其他",
            "unlockDate": u_date,
            "buyDate": it.get("buyDate"),
            "sellDate": s_date,
            "cat": it.get("cat") or "",
            "headlinePct": it.get("headlinePct"),
            "sellablePct": it.get("sellablePct"),
            "mcapPitYi": it.get("mcapPitYi"),
            "vsIpoPitPct": it.get("vsIpoPitPct"),
            "actualDigestPct": it.get("actualDigestPct"),
            "relHsi20Pct": it.get("relHsi20Pct"),
            "weekUnlockCount": it.get("weekUnlockCount"),
            "ipoSubX": it.get("ipoSubX"),
            "ipoRet1Pct": it.get("ipoRet1Pct"),
            "ccassVeto": bool(it.get("ccassVeto")),
            "ccassStatus": it.get("ccassStatus") or "",
            "v45": {"q": it["v45"]["q"], "label": it["v45"]["label"], "rv20_d": it["v45"]["rv20_d"], "rsi14": it["v45"]["rsi14"]},
            "v5Score": it.get("v5Score"),
            "grade": it.get("grade"),
            "posWeightPct": it.get("posWeightPct"),
            "factors": it.get("factors") or [],
            "buyPx": it.get("buyPx"),
            "sellPx": it.get("sellPx"),
            "exitReason": it.get("exitReason") or "",
            "realizedRetPct": it.get("realizedRetPct"),
            "t0RelIdx": max(0, t0_idx - pre_start),
            "sellRelPostIdx": max(0, s_idx - (b_idx + 1)),
            "preOhlc": pre_ohlc,
            "preVol": pre_vol,
            "postOhlc": post_ohlc,
            "postVol": post_vol,
        })

    out = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "n_cases": len(cases),
        "grade_counts": {g: sum(1 for c in cases if c["grade"] == g) for g in ("S", "A", "B", "C")},
        "cases": cases,
    }
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"Built unlock_arena_cases.json: {len(cases)} blind-test cases ({out['grade_counts']}), size={os.path.getsize(OUT_PATH)/1024:.1f}KB")


if __name__ == "__main__":
    main()
