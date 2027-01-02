import shutil
#!/usr/bin/env python3
"""WorkBuddy Game — 12-Gate Site Parity, Scientific Teaching, Data Integrity & CI Governance Auditor.
Compatible with Python 3.6 - 3.12.
"""
import glob
import json
import os
import re
import subprocess
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
for _p in (REPO_ROOT, SCRIPTS_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from l1_governance import MODULE_SPECS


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
            failures.append("Gate1(%s): expected 1 <header>, found %d" % (rel, len(headers)))
            continue
        hd = headers[0]
        if 'class="hd"' not in hd or 'href="../index.html"' not in hd or "<nav" not in hd:
            failures.append("Gate1(%s): missing .hd, ../index.html logo, or <nav>" % rel)

    # Gate 2: Required unified assets & dark-mode CSS order
    required = ["common.css", "shared/unified-ui.css", "colorscheme.css", "theme-dark.css", "theme.js", "colorscheme.js", "shared/l1-governance.js", "shared/game-account.js", "shared/game-coach.js"]
    for p in subpages:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        for asset in required:
            if asset not in t:
                failures.append("Gate2(%s): missing '%s'" % (rel, asset))
        idx_dark = t.find("theme-dark.css")
        if idx_dark != -1:
            for m in re.finditer(r'href="([^"]*game-core\.css[^"]*)"', t):
                if m.start() > idx_dark:
                    failures.append("Gate2(%s): game-core.css appears AFTER theme-dark.css" % rel)

    # Gate 2b: Inline <script> syntax check across ALL HTML pages
    for hp in html_files:
        rel_h = os.path.relpath(hp, REPO_ROOT)
        ht = read_text(hp)
        for bi, m in enumerate(re.finditer(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", ht, re.I)):
            code = m.group(1).strip()
            if not code:
                continue
            proc2b = subprocess.Popen(["node", "-e", "new Function(process.argv[1])", code], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            out2b, err2b = proc2b.communicate()
            if proc2b.returncode != 0:
                msg2b = (err2b.decode("utf-8", "replace") or out2b.decode("utf-8", "replace")).strip().splitlines()[0]
                failures.append("Gate2b(%s inline#%d): %s" % (rel_h, bi, msg2b))

    # Gate 3: ECharts pages must load shared/unified-echarts.js
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        if "echarts.min.js" in t and "unified-echarts.js" not in t:
            failures.append("Gate3(%s): loads echarts.min.js without unified-echarts.js" % rel)

    # Gate 4: Zero ellipsis truncation in game CSS
    for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.css"), recursive=True):
        rel = os.path.relpath(p, REPO_ROOT).replace("\\", "/")
        if rel in ("common.css", "theme-dark.css", "colorscheme.css", "shared/unified-ui.css"):
            continue
        if re.search(r"text-overflow\s*:\s*ellipsis", read_text(p)):
            failures.append("Gate4(%s): found text-overflow: ellipsis" % rel)

    # Gate 5: Zero WBFetch.json misuse
    for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.js"), recursive=True) + html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        if "unified-fetch.js" in rel or "echarts.min.js" in rel:
            continue
        if re.search(r"WBFetch\.json\s*\(", read_text(p)):
            failures.append("Gate5(%s): uses WBFetch.json()" % rel)

    # Gate 6: Homepage cards registered in L1 governance & updates.json
    idx_t = read_text(os.path.join(REPO_ROOT, "index.html"))
    card_ids = re.findall(r'<a[^>]+class="[^"]*\bcard\b[^"]*"[^>]+data-id="([^"]+)"', idx_t)
    gov_json = json.loads(read_text(os.path.join(REPO_ROOT, "shared", "l1-governance.json")))
    upd_json = json.loads(read_text(os.path.join(REPO_ROOT, "updates.json")))
    for cid in card_ids:
        if cid not in MODULE_SPECS or cid not in gov_json.get("health", {}) or cid not in upd_json.get("items", {}):
            failures.append("Gate6: card '%s' missing from governance/updates" % cid)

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
                failures.append("Gate7(%s): broken local %s='%s'" % (rel, attr, val))

    # Gate 8: JS syntax check (Py 3.6 - 3.12 safe)
    js_files = [p for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.js"), recursive=True) if "vendor" not in p]
    for p in js_files:
        proc = subprocess.Popen(["node", "--check", p], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        _, err = proc.communicate()
        if proc.returncode != 0:
            failures.append("Gate8(%s): %s" % (os.path.relpath(p, REPO_ROOT), err.decode("utf-8", "replace").strip()[:160]))

    # Gate 9: Non-empty HTML + strict JSON (0 NaN/Inf + updated_at first key)
    for p in html_files:
        if os.path.getsize(p) < 1000:
            failures.append("Gate9(%s): HTML < 1000B" % os.path.relpath(p, REPO_ROOT))
    for jf in sorted(glob.glob(os.path.join(REPO_ROOT, "data", "*.json"))):
        raw = read_text(jf)
        if re.search(r'(?<!")\b(NaN|Infinity|-Infinity)\b(?!")', raw):
            failures.append("Gate9(%s): contains NaN/Infinity" % os.path.relpath(jf, REPO_ROOT))
        d = json.loads(raw)
        if next(iter(d.keys()), None) != "updated_at":
            failures.append("Gate9(%s): updated_at is not first key" % os.path.relpath(jf, REPO_ROOT))

    # Gate 10: Every scripts/build_*.py must be wired into .github/workflows/*.yml
    wf_all = "\n".join(read_text(w) for w in glob.glob(os.path.join(REPO_ROOT, ".github", "workflows", "*.yml")))
    for bs in sorted(glob.glob(os.path.join(REPO_ROOT, "scripts", "build_*.py"))):
        if os.path.basename(bs) not in wf_all:
            failures.append("Gate10: %s not wired into any CI workflow" % os.path.basename(bs))

    # Gate 11: Performance & Scientific Coach Hygiene (no Cache-Control no-store meta; every game passes explicit empirical card)
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        if "no-store" in read_text(p):
            failures.append("Gate11(%s): contains Cache-Control no-store meta" % rel)
    for cid in card_ids:
        app_p = os.path.join(REPO_ROOT, cid, "app.js")
        if os.path.exists(app_p):
            at = read_text(app_p)
            if "renderCoach(" in at and "empirical:" not in at:
                failures.append("Gate11(%s/app.js): renderCoach() missing explicit empirical benchmark" % cid)

    # Gate 12: Data-Accuracy, Anti-Truncation, Chart-Height & HTTP/JSON Build Hygiene
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        if re.search(r"text-overflow\s*:\s*ellipsis", t):
            failures.append("Gate12(%s): inline text-overflow:ellipsis found" % rel)
        if re.search(r"height\s*:\s*(4[6-9]\d|[5-9]\d\d)px", t):
            failures.append("Gate12(%s): overly tall hardcoded chart height >=460px" % rel)
    for mk in ("A", "HK", "US"):
        dp = os.path.join(REPO_ROOT, "data", "daily_%s.json" % mk)
        if os.path.exists(dp):
            dd = json.loads(read_text(dp))
            for code, st in (dd.get("stocks") or {}).items():
                cs, vs = st.get("c") or [], st.get("v") or []
                run = 0
                for i in range(1, len(cs)):
                    if cs[i] == cs[i - 1] and (i >= len(vs) or vs[i] is None or vs[i] <= 0):
                        run += 1
                        if run >= 5:
                            failures.append("Gate12(daily_%s:%s): >=5d suspended zero-volume flat run" % (mk, code))
                            break
                    else:
                        run = 0
    for bs in sorted(glob.glob(os.path.join(REPO_ROOT, "scripts", "build_*.py"))):
        bt = read_text(bs)
        bn = os.path.basename(bs)
        if "json.dump(" in bt and "allow_nan=False" not in bt:
            failures.append("Gate12(%s): json.dump missing allow_nan=False" % bn)
        if "finance.yahoo.com" in bt and "gzip" not in bt:
            failures.append("Gate12(%s): Yahoo fetch missing Accept-Encoding: gzip" % bn)


    # Gate 13: Node.js E2E Chart Render & Zero-Console-Error Gate (catches ReferenceErrors swallowed by try/catch)
    if shutil.which("node"):
        e2e_js = r"""
const fs = require('fs'), vm = require('vm'), path = require('path');
function runPage(dir, qs) {
  const errs = [], charts = [], els = {};
  function mkEl(id) {
    if (!els[id]) els[id] = {
      id, innerHTML: '', textContent: '', value: '', style: {}, className: '', disabled: false,
      dataset: {}, clientWidth: 900, clientHeight: 400, offsetWidth: 900, offsetHeight: 400,
      classList: { add(){}, remove(){}, toggle(){}, contains(){ return false; } },
      addEventListener(){}, removeEventListener(){}, getAttribute(){ return ''; }, setAttribute(){},
      querySelector(){ return mkEl(id + '_q'); }, querySelectorAll(){ return []; },
      appendChild(){}, removeChild(){}, getBoundingClientRect(){ return { width: 900, height: 400, top: 0, left: 0 }; }
    };
    return els[id];
  }
  const sb = {
    console: { log(){}, warn(){}, error: (...a) => errs.push(a.join(' ')) },
    Math, Date, JSON, Array, Object, Number, String, Boolean, RegExp, Error, Promise, URLSearchParams,
    isFinite, isNaN, parseFloat, parseInt, encodeURIComponent, decodeURIComponent,
    setTimeout: (fn) => { try { fn(); } catch(e) { errs.push(e.message); } return 1; },
    clearTimeout: () => {}, requestAnimationFrame: (fn) => { try { fn(); } catch(e) { errs.push(e.message); } },
    localStorage: { _m: {}, getItem(k){ return this._m[k] || null; }, setItem(k,v){ this._m[k] = String(v); } },
    location: { search: qs || '', hash: '', pathname: '/' + dir + '/index.html', href: 'https://kaizhu2.github.io/game/' + dir + '/' + (qs || '') },
    navigator: { userAgent: 'node' },
    document: {
      readyState: 'complete', documentElement: { getAttribute(){ return 'light'; }, setAttribute(){}, style: {} },
      body: mkEl('body'), head: mkEl('head'), getElementById: mkEl, getElementsByTagName: () => [],
      querySelector: (s) => mkEl('qs_' + s), querySelectorAll: () => [], createElement: (t) => mkEl('el_' + t),
      addEventListener: (ev, fn) => { if (ev === 'DOMContentLoaded') fn(); }
    },
    echarts: {
      _inst: {}, getInstanceByDom(el){ return this._inst[el.id] || null; },
      init(el){
        const inst = { _el: el, _d: false, setOption(opt){ charts.push({ id: el.id, s: opt && opt.series ? opt.series.length : 0 }); },
          resize(){}, dispose(){ this._d = true; }, isDisposed(){ return this._d; }, on(){} };
        this._inst[el.id] = inst; return inst;
      }
    },
    fetch: (url) => {
      const clean = String(url).split('?')[0].replace(/^\.\.\//, '').replace(/^\.\//, '');
      const fp = fs.existsSync(clean) ? clean : path.join(dir, clean);
      if (fs.existsSync(fp)) {
        const txt = fs.readFileSync(fp, 'utf8');
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(txt)), text: () => Promise.resolve(txt) });
      }
      return Promise.reject(new Error('404 ' + url));
    },
    ResizeObserver: class { observe(){} disconnect(){} }, MutationObserver: class { observe(){} disconnect(){} },
  };
  sb.window = sb; sb.window.addEventListener = () => {};
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map(m => m[1]);
  const ctx = vm.createContext(sb);
  for (const sc of scripts) {
    if (sc.includes('echarts.min.js')) continue;
    const clean = sc.split('?')[0];
    const fp = clean.startsWith('../') ? clean.slice(3) : path.join(dir, clean);
    vm.runInContext(fs.readFileSync(fp, 'utf8'), ctx, { filename: fp });
  }
  return new Promise(r => setTimeout(() => r({ dir, qs, charts, errs }), 220));
}
(async () => {
  const cases = [['radar','?code=NVDA'],['radar','?code=00700'],['radar','?code=600519.SH'],['intraday',''],['quiz','']];
  for (const [d, q] of cases) {
    const r = await runPage(d, q);
    if (r.errs.length || r.charts.length < 2 || r.charts.some(c => c.s <= 0)) {
      console.error('FAIL', d, q, JSON.stringify(r));
      process.exit(1);
    }
  }
})();
"""
        p13 = subprocess.Popen(["node", "-e", e2e_js], cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out13, err13 = p13.communicate(timeout=30)
        if p13.returncode != 0:
            msg13 = (err13.decode("utf-8", "replace").strip() or out13.decode("utf-8", "replace").strip())[:240]
            failures.append("Gate13(E2E chart render): %s" % msg13)

    if failures:
        print("GAME AUDIT FAILED (%d issues):" % len(failures))
        for f in failures:
            print("  -", f)
        sys.exit(1)
    print("ALL 13 GAME PARITY & SCIENTIFIC COACH GATES PASSED (%d HTML pages, %d game cards, %d JS files)." % (len(html_files), len(card_ids), len(js_files)))


if __name__ == "__main__":
    main()
