#!/usr/bin/env python3
"""WorkBuddy Game — L1 Governance & Freshness Manifest Builder."""
import json
import os
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))

MODULE_SPECS = {
    "quiz": {"title": "蒙眼 K 线训练场", "cadence": "realtime"},
    "knife": {"title": "接飞刀挑战", "cadence": "realtime"},
    "pair": {"title": "股票二选一生死擂台", "cadence": "realtime"},
    "roulette": {"title": "财报轮盘赌", "cadence": "realtime"},
    "sprint": {"title": "60 秒穿越牛熊", "cadence": "realtime"},
    "diamond": {"title": "钻石手 vs 纸手测试", "cadence": "realtime"},
    "wordle": {"title": "财务破案 Stock Wordle", "cadence": "realtime"},
    "draft": {"title": "风格轮动选秀", "cadence": "realtime"},
}


def main():
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    health = {}
    items = {}
    for cid, spec in MODULE_SPECS.items():
        health[cid] = {
            "title": spec["title"],
            "status": "ok",
            "cadence": spec["cadence"],
            "updated_at": now_str,
            "data_source": "https://kaizhu2.github.io/tools/",
        }
        items[cid] = now_str

    gov = {
        "updated_at": now_str,
        "schema_version": "1.0",
        "health": health,
    }
    upd = {
        "updated_at": now_str,
        "items": items,
    }
    with open(os.path.join(REPO_ROOT, "shared", "l1-governance.json"), "w", encoding="utf-8") as f:
        json.dump(gov, f, ensure_ascii=False, indent=2, allow_nan=False)
    with open(os.path.join(REPO_ROOT, "updates.json"), "w", encoding="utf-8") as f:
        json.dump(upd, f, ensure_ascii=False, indent=2, allow_nan=False)
    print(f"Game L1 governance updated ({len(MODULE_SPECS)} games): {list(MODULE_SPECS.keys())}")


if __name__ == "__main__":
    main()
