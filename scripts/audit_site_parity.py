#!/usr/bin/env python3
"""WorkBuddy Game — 10-Gate Site Parity, Data Integrity & CI Governance Auditor."""
import glob
import json
import os
import re
import subprocess
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO_ROOT)
from scripts.l1_governance import MODULE_SPECS


def read_text(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def main():
    failures = []
    html_files = sorted(glob.glob(os.path.join(REPO_ROOT, "**", "*.html"), recursive=True))
    subpages = [p for p in html_files if os.path.relpath(p, REPO_ROOT) != "index.html"]

    # Gate 1: Unified subpage header & nav
    for p in subpages:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        headers = re.findall(r"<header\b[^>]*>.*?</header>", t, re.S)
        if len(headers) != 1:
            failures.append(f"Gate1({rel}): expected 1 <header>, found {len(headers)}")
            continue
        hd = headers[0]
        if 'class="hd"' not in hd or 'href="../index.html"' not in hd or "<nav" not in hd:
            failures.append(f"Gate1({rel}): missing .hd, ../index.html logo, or <nav>")

    # Gate 2: Required unified assets & dark-mode CSS order
    required = ["common.css", "shared/unified-ui.css", "colorscheme.css", "theme-dark.css", "theme.js", "colorscheme.js", "shared/l1-governance.js", "shared/game-account.js", "shared/game-coach.js"]
    for p in subpages:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        for asset in required:
            if asset not in t:
                failures.append(f"Gate2({rel}): missing '{asset}'")
        idx_dark = t.find("theme-dark.css")
        if idx_dark != -1:
            for m in re.finditer(r'href="([^"]*game-core\.css[^"]*)"', t):
                if m.start() > idx_dark:
                    failures.append(f"Gate2({rel}): game-core.css appears AFTER theme-dark.css")

    # Gate 3: ECharts pages must load shared/unified-echarts.js
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        if "echarts.min.js" in t and "unified-echarts.js" not in t:
            failures.append(f"Gate3({rel}): loads echarts.min.js without unified-echarts.js")

    # Gate 4: Zero ellipsis truncation in game CSS
    for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.css"), recursive=True):
        rel = os.path.relpath(p, REPO_ROOT)
        if rel in ("common.css", "theme-dark.css", "colorscheme.css", "shared/unified-ui.css"):
            continue
        if re.search(r"text-overflow\s*:\s*ellipsis", read_text(p)):
            failures.append(f"Gate4({rel}): found text-overflow: ellipsis")

    # Gate 5: Zero WBFetch.json misuse
    for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.js"), recursive=True) + html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        if "unified-fetch.js" in rel or "echarts.min.js" in rel:
            continue
        if re.search(r"WBFetch\.json\s*\(", read_text(p)):
            failures.append(f"Gate5({rel}): uses WBFetch.json()")

    # Gate 6: Homepage cards registered in L1 governance & updates.json
    idx_t = read_text(os.path.join(REPO_ROOT, "index.html"))
    card_ids = re.findall(r'<a[^>]+class="[^"]*\bcard\b[^"]*"[^>]+data-id="([^"]+)"', idx_t)
    gov_json = json.loads(read_text(os.path.join(REPO_ROOT, "shared", "l1-governance.json")))
    upd_json = json.loads(read_text(os.path.join(REPO_ROOT, "updates.json")))
    for cid in card_ids:
        if cid not in MODULE_SPECS or cid not in gov_json.get("health", {}) or cid not in upd_json.get("items", {}):
            failures.append(f"Gate6: card '{cid}' missing from governance/updates")

    # Gate 7: Zero broken local links
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        base_dir = os.path.dirname(p)
        for attr, val in re.findall(r'\b(href|src)="([^"]+)"', read_text(p)):
            if val.startswith(("http://", "https://", "#", "mailto:", "javascript:", "data:")):
                continue
            clean = val.split("?")[0].split("#")[0]
            if not clean:
                continue
            target = os.path.normpath(os.path.join(base_dir, clean))
            if os.path.isdir(target):
                target = os.path.join(target, "index.html")
            if not os.path.exists(target):
                failures.append(f"Gate7({rel}): broken local {attr}='{val}'")

    # Gate 8: JS syntax check
    js_files = [p for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.js"), recursive=True) if "vendor" not in p]
    for p in js_files:
        res = subprocess.run(["node", "--check", p], capture_output=True, text=True)
        if res.returncode != 0:
            failures.append(f"Gate8({os.path.relpath(p, REPO_ROOT)}): {res.stderr.strip()[:160]}")

    # Gate 9: Non-empty HTML + strict JSON (0 NaN/Inf + updated_at first key)
    for p in html_files:
        if os.path.getsize(p) < 1000:
            failures.append(f"Gate9({os.path.relpath(p, REPO_ROOT)}): HTML < 1000B")
    for jf in sorted(glob.glob(os.path.join(REPO_ROOT, "data", "*.json"))):
        raw = read_text(jf)
        if re.search(r'(?<!")\b(NaN|Infinity|-Infinity)\b(?!")', raw):
            failures.append(f"Gate9({os.path.relpath(jf, REPO_ROOT)}): contains NaN/Infinity")
        d = json.loads(raw)
        if next(iter(d.keys()), None) != "updated_at":
            failures.append(f"Gate9({os.path.relpath(jf, REPO_ROOT)}): updated_at is not first key")

    # Gate 10: Every scripts/build_*.py must be wired into .github/workflows/*.yml
    wf_all = "\n".join(read_text(w) for w in glob.glob(os.path.join(REPO_ROOT, ".github", "workflows", "*.yml")))
    for bs in sorted(glob.glob(os.path.join(REPO_ROOT, "scripts", "build_*.py"))):
        if os.path.basename(bs) not in wf_all:
            failures.append(f"Gate10: {os.path.basename(bs)} not wired into any CI workflow")

    if failures:
        print(f"GAME AUDIT FAILED ({len(failures)} issues):")
        for f in failures:
            print("  -", f)
        sys.exit(1)
    print(f"ALL 10 GAME PARITY GATES PASSED ({len(html_files)} HTML pages, {len(card_ids)} game cards, {len(js_files)} JS files).")


if __name__ == "__main__":
    main()
