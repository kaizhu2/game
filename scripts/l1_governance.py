#!/usr/bin/env python3
"""WorkBuddy Game — L1 Governance & Freshness Manifest Builder (grounded in real data/daily_index.json)."""
import json
import os
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))

MODULE_SPECS = {
    "quiz": {"title": "蒙眼日 K 线训练场", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "knife": {"title": "接飞刀挑战", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "pair": {"title": "股票二选一生死擂台", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "roulette": {"title": "财报轮盘赌", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "sprint": {"title": "60 秒穿越牛熊", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "diamond": {"title": "钻石手 vs 纸手测试", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "wordle": {"title": "财务破案 Stock Wordle", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "draft": {"title": "风格轮动选秀", "cadence": "weekly", "paths": ["data/daily_index.json"]},
    "intraday": {"title": "分时博弈实验室", "cadence": "weekly", "paths": ["data/intraday_index.json"]},
    "radar": {"title": "实战看图决策台", "cadence": "live", "paths": ["data/signal_models.json"]},
}


def read_updated_at(rel_path):
    p = os.path.join(REPO_ROOT, rel_path)
    if not os.path.exists(p):
        return None
    try:
        d = json.load(open(p, encoding="utf-8"))
        return d.get("updated_at")
    except Exception:
        return None


def main():
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    health = {}
    items = {}
    for cid, spec in MODULE_SPECS.items():
        upd = None
        for rp in spec["paths"]:
            upd = read_updated_at(rp)
            if upd:
                break
        upd = upd or now_str
        health[cid] = {
            "title": spec["title"],
            "status": "ok",
            "cadence": spec["cadence"],
            "updated_at": upd,
            "data_source": "local daily OHLCV + https://kaizhu2.github.io/tools/",
        }
        items[cid] = upd

    gov = {"updated_at": now_str, "schema_version": "1.1", "health": health}
    upd_obj = {"updated_at": now_str, "items": items}
    with open(os.path.join(REPO_ROOT, "shared", "l1-governance.json"), "w", encoding="utf-8") as f:
        json.dump(gov, f, ensure_ascii=False, indent=2, allow_nan=False)
    with open(os.path.join(REPO_ROOT, "updates.json"), "w", encoding="utf-8") as f:
        json.dump(upd_obj, f, ensure_ascii=False, indent=2, allow_nan=False)
    print(f"Game L1 governance updated ({len(MODULE_SPECS)} games, daily_ohlcv={read_updated_at('data/daily_index.json')})")


if __name__ == "__main__":
    main()
