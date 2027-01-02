(function () {
  'use strict';

  var WL_KEY = 'wbgame_radar_watchlist_v1';
  var DEFAULT_WL = ['NVDA', 'AAPL', 'TSLA', '00700', '09988', '01810', '600519.SH', '300750.SZ', '002594.SZ'];
  var US_NYSE = { JPM:1, GS:1, MS:1, XOM:1, CVX:1, LLY:1, V:1, MA:1, WMT:1, KO:1, UNH:1, DIS:1, NKE:1, BA:1, CAT:1, GE:1, UBER:1, ORCL:1, CRM:1, NOW:1, PFE:1, VST:1, DG:1, EL:1, SPY:1, GLD:1, 'BRK.B':1, 'BRK-B':1, BABA:1, TSM:1 };
  var TICKER_CACHE = {};
  var CACHE_TTL_MS = 180000; // 3-min instant watchlist switch cache
  var reqSeq = 0;

  var state = {
    models: null,
    dailyIndex: null,
    intraProfiles: {},
    localDailyShards: {},
    localIntraShards: {},
    mktIntraCache: {},
    liveBenchDaily: {},
    liveBenchPromises: {},
    watchlist: loadWatchlist(),
    sym: null,
    quote: null,
    dailyBars: null,
    liveIntraSess: null,
    analogueOpen: false,
    analogueScope: 'cross',
    analogueExpanded: false,
    lastAnalogues: null,
    analogueMeta: null,
    analogueBins: {},
    longDailyCache: {},
    bbg5yIndex: undefined,
    bbg5yShards: {},
    intraSess: null,
    intraSessions: null,
    dailyScrubIdx: null,
    showDailyVerify: true,
    scrubIdx: null,
    showVerify: true,
    dailyPrefs: { ma: true, boll: true, macd: true, rsi: true, stop: true },
    intraView: 'tape',
    intraPrefs: { vwap: true, orb: true, rsi: true },
    lastDailyEval: null,
    lastIntraEval: null,
    ernCycles: [],
    ernCycleIdx: -1,
    ernLeadOffset: 0,
    ernShowVerify: true,
    ernSymCode: null
  };

  function loadWatchlist() {
    try {
      var raw = JSON.parse(localStorage.getItem(WL_KEY) || 'null');
      if (Array.isArray(raw) && raw.length) return raw;
    } catch (e) {}
    return DEFAULT_WL.slice();
  }
  function saveWatchlist() {
    try { localStorage.setItem(WL_KEY, JSON.stringify(state.watchlist)); } catch (e) {}
  }

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function upDownColors() {
    var cs = (window.WB && typeof WB.updownMode === 'function')
      ? WB.updownMode()
      : (document.documentElement.getAttribute('data-updown') || document.documentElement.getAttribute('data-color-mode') || localStorage.getItem('desk_updown') || 'hk');
    return cs === 'cn' ? { up: '#e11d48', dn: '#12874a' } : { up: '#12874a', dn: '#e11d48' };
  }
  // ECharts options use CN-canonical colors; unified-echarts.js auto-swaps symmetrically once for HK mode
  function chartUpDown() { return { up: '#e11d48', dn: '#10b981' }; }
  function localKdjSeries(highs, lows, closes, period) {
    var p = period || 9, n = closes.length;
    var k = new Array(n).fill(50), d = new Array(n).fill(50), j = new Array(n).fill(50);
    for (var i = p - 1; i < n; i++) {
      var hh = -Infinity, ll = Infinity;
      for (var m = i - p + 1; m <= i; m++) {
        if (highs[m] > hh) hh = highs[m];
        if (lows[m] < ll) ll = lows[m];
      }
      var rsv = (hh - ll) > 1e-8 ? ((closes[i] - ll) / (hh - ll) * 100) : 50;
      k[i] = (2 / 3) * k[i - 1] + (1 / 3) * rsv;
      d[i] = (2 / 3) * d[i - 1] + (1 / 3) * k[i];
      j[i] = 3 * k[i] - 2 * d[i];
    }
    return { k: k, d: d, j: j };
  }
  function fmtSgn(v, dec, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + Number(v).toFixed(dec) + (suf || '');
  }
  function fmtVol(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    var a = Math.abs(v);
    if (a >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return String(Math.round(v));
  }
  function sigmoid(z) { return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z)))); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function zTanh(val, mu, sd, cap) {
    if (!isFinite(val)) return 0;
    var c = cap || 4.0;
    var z = (val - mu) / Math.max(1e-6, sd);
    return c * Math.tanh(z / c);
  }
  function getEffectiveBenchSeries(mod, mkt) {
    if (state.liveBenchDaily && state.liveBenchDaily[mkt]) return state.liveBenchDaily[mkt];
    return mod && mod.bench_series && mod.bench_series[mkt] ? mod.bench_series[mkt] : null;
  }
  function getPitBenchRet(mod, mkt, dt, lagDays) {
    var bs = getEffectiveBenchSeries(mod, mkt);
    if (bs && Array.isArray(bs.d) && Array.isArray(bs.v) && bs.d.length > lagDays && dt) {
      var dts = bs.d, vals = bs.v;
      var lo = 0, hi = dts.length - 1, idx = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (dts[mid] <= dt) { idx = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      if (idx >= lagDays && vals[idx - lagDays] > 0) {
        return (vals[idx] / vals[idx - lagDays] - 1) * 100;
      }
    }
    var fb = lagDays <= 25 ? mod && mod.bench_ret20 : mod && mod.bench_ret60;
    return (fb && isFinite(fb[mkt])) ? fb[mkt] : 0;
  }
  function getPitBenchSpanRet(mod, mkt, dtStart, dtEnd) {
    var bs = getEffectiveBenchSeries(mod, mkt);
    if (!bs || !Array.isArray(bs.d) || !Array.isArray(bs.v) || !dtStart || !dtEnd) return null;
    var dts = bs.d, vals = bs.v;
    function findLe(target) {
      var lo = 0, hi = dts.length - 1, idx = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (dts[mid] <= target) { idx = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return idx;
    }
    var i0 = findLe(dtStart), i1 = findLe(dtEnd);
    if (i0 >= 0 && i1 > i0 && vals[i0] > 0 && vals[i1] > 0) {
      return (vals[i1] / vals[i0] - 1) * 100;
    }
    return null;
  }
  // Convert Eastmoney Beijing Time (UTC+8) US 5m bar timestamp to exact US Eastern Time (DST-aware)
  function isUsDstDate(y, m, d) {
    if (m < 3 || m > 11) return false;
    if (m > 3 && m < 11) return true;
    var dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    var prevSun = d - dow;
    return m === 3 ? (prevSun >= 8) : (prevSun < 1);
  }
  function bjtToUsEt(dstr, hm) {
    var dp = String(dstr || '').split('-'), tp = String(hm || '09:30').split(':');
    var y = parseInt(dp[0], 10), mo = parseInt(dp[1], 10), da = parseInt(dp[2], 10);
    var hh = parseInt(tp[0], 10), mm = parseInt(tp[1], 10);
    if (!isFinite(y) || !isFinite(hh)) return { d: dstr, hm: hm };
    var offsetH = isUsDstDate(y, mo, da) ? 12 : 13;
    var dt = new Date(Date.UTC(y, mo - 1, da, hh, mm) - offsetH * 3600000);
    return {
      d: dt.toISOString().slice(0, 10),
      hm: String(dt.getUTCHours()).padStart(2, '0') + ':' + String(dt.getUTCMinutes()).padStart(2, '0')
    };
  }
  function ensureLiveDailyBench(mkt) {
    var mod = state.models && state.models.daily_20d;
    var base = mod && mod.bench_series && mod.bench_series[mkt];
    if (!base || !Array.isArray(base.d) || !base.d.length) return Promise.resolve(null);
    if (state.liveBenchDaily[mkt]) return Promise.resolve(state.liveBenchDaily[mkt]);
    if (state.liveBenchPromises[mkt]) return state.liveBenchPromises[mkt];
    var bSym = mkt === 'HK' ? buildSymObj('02800', 'HK', '盈富基金', '宽基指数')
      : (mkt === 'A' ? buildSymObj('510300.SH', 'A', '沪深300ETF', '宽基指数') : buildSymObj('SPY', 'US', '标普500ETF', '宽基指数'));
    state.liveBenchPromises[mkt] = fetchLiveDaily(bSym).then(function (liveB) {
      if (!liveB || !liveB.d || !liveB.c || liveB.c.length < 30) return base;
      var lastBaseD = base.d[base.d.length - 1], lastBaseV = base.v[base.v.length - 1];
      var ovIdx = -1;
      for (var k = liveB.d.length - 1; k >= 0; k--) {
        if (liveB.d[k] <= lastBaseD && liveB.c[k] > 0) { ovIdx = k; break; }
      }
      if (ovIdx < 0 || ovIdx >= liveB.d.length - 1) {
        state.liveBenchDaily[mkt] = { d: base.d.slice(), v: base.v.slice(), extended: false, lastDt: lastBaseD };
        return state.liveBenchDaily[mkt];
      }
      var scale = lastBaseV / liveB.c[ovIdx];
      var ds = base.d.slice(), vs = base.v.slice();
      for (var j = ovIdx + 1; j < liveB.d.length; j++) {
        if (liveB.d[j] > lastBaseD && liveB.c[j] > 0) {
          ds.push(liveB.d[j]);
          vs.push(+(liveB.c[j] * scale).toFixed(2));
        }
      }
      state.liveBenchDaily[mkt] = { d: ds, v: vs, extended: ds.length > base.d.length, lastDt: ds[ds.length - 1], liveSym: bSym.code };
      return state.liveBenchDaily[mkt];
    }).catch(function () { return base; });
    return state.liveBenchPromises[mkt];
  }

  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    var inst = echarts.getInstanceByDom(el) || echarts.init(el);
    if (window.WBCoach && WBCoach.registerChart) WBCoach.registerChart(inst);
    return inst;
  }

  /* ==================== 1. SYMBOL PARSER (ALL A / HK / US) ==================== */
  function parseSymbol(raw) {
    var q = String(raw || '').trim().toUpperCase();
    if (!q) return null;

    // Match against 150-leader index first (exact code or Chinese/English name)
    if (state.dailyIndex && state.dailyIndex.items) {
      var items = state.dailyIndex.items;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var bare = it.c.replace(/\.(SH|SZ|HK)$/i, '');
        var hkTrim = it.m === 'HK' ? bare.replace(/^0+/, '') : bare;
        if (q === it.c.toUpperCase() || q === bare.toUpperCase() || (it.m === 'HK' && q.replace(/\.HK$/, '').replace(/^0+/, '') === hkTrim) || q === it.n.toUpperCase()) {
          return buildSymObj(it.c, it.m, it.n, it.s);
        }
      }
      // Partial name match
      for (var j = 0; j < items.length; j++) {
        if (items[j].n.toUpperCase().indexOf(q) !== -1) {
          return buildSymObj(items[j].c, items[j].m, items[j].n, items[j].s);
        }
      }
    }

    // Rule-based arbitrary ticker parsing
    var mA = q.match(/^(\d{6})(?:\.(SH|SZ|SS))?$/);
    if (mA) {
      var num = mA[1];
      var suf = mA[2] ? (mA[2] === 'SS' ? 'SH' : mA[2]) : ((num[0] === '6' || num[0] === '5' || num[0] === '9') ? 'SH' : 'SZ');
      return buildSymObj(num + '.' + suf, 'A', num + '.' + suf, 'A股');
    }
    var mHK = q.match(/^(\d{1,5})(?:\.HK)?$/);
    if (mHK) {
      var hk5 = mHK[1].padStart(5, '0');
      return buildSymObj(hk5, 'HK', hk5 + '.HK', '港股');
    }
    var usClean = q.replace(/\.US$/, '').replace(/\//g, '.');
    if (/^[A-Z][A-Z0-9.\-]{0,6}$/.test(usClean)) {
      return buildSymObj(usClean, 'US', usClean, '美股');
    }
    return null;
  }

  function buildSymObj(code, mkt, name, sec) {
    var txCands = [], emCands = [];
    if (mkt === 'A') {
      var bare = code.slice(0, 6);
      var isSh = code.endsWith('.SH') || bare[0] === '6' || bare[0] === '5';
      txCands = [(isSh ? 'sh' : 'sz') + bare];
      emCands = [(isSh ? '1.' : '0.') + bare];
    } else if (mkt === 'HK') {
      var hk5 = code.replace(/\.HK$/i, '').padStart(5, '0');
      txCands = ['hk' + hk5];
      emCands = ['116.' + hk5];
    } else {
      var uDot = code.replace(/-/g, '.');
      if (US_NYSE[uDot] || US_NYSE[code]) {
        txCands = ['us' + uDot + '.N', 'us' + uDot + '.OQ', 'us' + uDot + '.AM'];
        emCands = ['106.' + uDot, '105.' + uDot, '107.' + uDot];
      } else {
        txCands = ['us' + uDot + '.OQ', 'us' + uDot + '.N', 'us' + uDot + '.AM'];
        emCands = ['105.' + uDot, '106.' + uDot, '107.' + uDot];
      }
    }
    var qtCands = mkt === 'US' ? ['us' + code.replace(/-/g, '.'), 'us' + code.replace(/\./g, '_')] : txCands.slice();
    return { code: code, mkt: mkt, name: name || code, sec: sec || '', txCands: txCands, qtCands: qtCands, emCands: emCands };
  }

  // Parallel race: resolves with the FIRST truthy value, or null if all reject/return null
  function raceFirstValid(promises) {
    return new Promise(function (resolve) {
      if (!promises || !promises.length) { resolve(null); return; }
      var done = false;
      var rem = promises.length;
      promises.forEach(function (p) {
        Promise.resolve(p).then(function (val) {
          rem -= 1;
          if (!done && val) { done = true; resolve(val); }
          else if (!done && rem <= 0) { done = true; resolve(null); }
        }, function () {
          rem -= 1;
          if (!done && rem <= 0) { done = true; resolve(null); }
        });
      });
    });
  }

  /* ==================== 2. LIVE BROWSER DATA FETCHERS (ZERO BACKEND) ==================== */
  function fetchTencentQuoteJSONP(txCodes) {
    return new Promise(function (resolve) {
      var cbId = 'txq_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
      var sc = document.createElement('script');
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; try { sc.remove(); } catch (e) {} resolve(null); }
      }, 4500);
      sc.charset = 'gbk';
      sc.src = 'https://qt.gtimg.cn/q=' + txCodes.join(',') + '&_=' + Date.now();
      sc.onload = function () {
        if (done) return;
        done = true; clearTimeout(timer);
        var found = null;
        for (var i = 0; i < txCodes.length; i++) {
          var key = 'v_' + txCodes[i];
          var raw = window[key];
          if (typeof raw === 'string' && raw.length > 20) {
            var p = raw.split('~');
            var px = parseFloat(p[3]);
            var pc = parseFloat(p[4]);
            var op = parseFloat(p[5]);
            if (isFinite(px) && px > 0 && isFinite(pc) && pc > 0) {
              found = {
                tx: txCodes[i],
                name: p[1] || '',
                px: px, pc: pc, open: isFinite(op) && op > 0 ? op : px,
                high: parseFloat(p[33]) || px,
                low: parseFloat(p[34]) || px,
                vol: (parseFloat(p[6]) || 0) * (/^(sh|sz)/.test(txCodes[i]) ? 100 : 1),
                chgPct: parseFloat(p[32]) || ((px / pc - 1) * 100),
                time: p[30] || ''
              };
              break;
            }
          }
        }
        try { sc.remove(); } catch (e) {}
        resolve(found);
      };
      sc.onerror = function () {
        if (done) return;
        done = true; clearTimeout(timer);
        try { sc.remove(); } catch (e) {}
        resolve(null);
      };
      document.head.appendChild(sc);
    });
  }

  function fetchWithTimeout(url, ms) {
    return new Promise(function (resolve, reject) {
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var t = setTimeout(function () { if (ctrl) ctrl.abort(); reject(new Error('timeout')); }, ms || 6000);
      fetch(url, ctrl ? { signal: ctrl.signal } : {})
        .then(function (r) { clearTimeout(t); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(resolve)
        .catch(function (e) { clearTimeout(t); reject(e); });
    });
  }

  // Daily K-line (260D qfq): Parallel Tencent fqkline -> Parallel Eastmoney kline -> Local shard fallback
  function fetchLiveDaily(sym) {
    function oneTx(tx) {
      var url = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + encodeURIComponent(tx) + ',day,,,260,qfq';
      return fetchWithTimeout(url, 2600).then(function (j) {
        var box = j && j.data && j.data[tx];
        var arr = box && (box.qfqday || box.day);
        if (!Array.isArray(arr) || arr.length < 30) return null;
        var d = [], o = [], h = [], l = [], c = [], v = [];
        for (var i = 0; i < arr.length; i++) {
          var r = arr[i];
          var op = parseFloat(r[1]), cl = parseFloat(r[2]), hi = parseFloat(r[3]), lo = parseFloat(r[4]), vl = (parseFloat(r[5]) || 0) * (/^(sh|sz)/.test(tx) ? 100 : 1);
          if (!isFinite(cl) || cl <= 0) continue;
          if (!isFinite(op) || op <= 0) op = cl;
          if (!isFinite(hi) || hi <= 0) hi = Math.max(op, cl);
          if (!isFinite(lo) || lo <= 0) lo = Math.min(op, cl);
          d.push(String(r[0]).slice(0, 10));
          o.push(op); c.push(cl); h.push(hi); l.push(lo); v.push(vl);
        }
        return c.length >= 30 ? { d: d, o: o, h: h, l: l, c: c, v: v, source: '腾讯实盘日K (前复权)', tx: tx } : null;
      }).catch(function () { return null; });
    }

    function oneEm(em) {
      var url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + encodeURIComponent(em) +
        '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58&klt=101&fqt=1&end=20500101&lmt=260';
      return fetchWithTimeout(url, 2600).then(function (j) {
        var kl = j && j.data && j.data.klines;
        if (!Array.isArray(kl) || kl.length < 30) return null;
        var d = [], o = [], h = [], l = [], c = [], v = [];
        for (var i = 0; i < kl.length; i++) {
          var p = kl[i].split(',');
          var op = parseFloat(p[1]), cl = parseFloat(p[2]), hi = parseFloat(p[3]), lo = parseFloat(p[4]), vl = parseFloat(p[5]) || 0;
          if (!isFinite(cl) || cl <= 0) continue;
          if (!isFinite(op) || op <= 0) op = cl;
          if (!isFinite(hi) || hi <= 0) hi = Math.max(op, cl);
          if (!isFinite(lo) || lo <= 0) lo = Math.min(op, cl);
          d.push(p[0]); o.push(op); c.push(cl); h.push(hi); l.push(lo); v.push(vl);
        }
        return c.length >= 30 ? { d: d, o: o, h: h, l: l, c: c, v: v, source: '东财实盘日K (前复权)', em: em, name: j.data.name } : null;
      }).catch(function () { return null; });
    }

    function tryLocal() {
      var mk = sym.mkt;
      var p = state.localDailyShards[mk]
        ? Promise.resolve(state.localDailyShards[mk])
        : WBFetch.fetchJSON('../data/daily_' + mk + '.json').then(function (x) {
            state.localDailyShards[mk] = x.stocks || {};
            return state.localDailyShards[mk];
          }).catch(function () { return {}; });
      return p.then(function (sh) {
        var rec = sh[sym.code] || sh[sym.code.replace(/\./g, '-')];
        if (!rec || !rec.c || rec.c.length < 30) return null;
        var n = rec.c.length, st = Math.max(0, n - 260);
        return {
          d: rec.d.slice(st), o: rec.o.slice(st), h: rec.h.slice(st),
          l: rec.l.slice(st), c: rec.c.slice(st), v: rec.v.slice(st),
          source: '本地 5Y 日K缓存 (离线兜底)'
        };
      });
    }

    // Try primary Tencent first (single fast call), if miss race remaining Tx + Em in parallel, then local fallback
    return oneTx(sym.txCands[0]).then(function (r) {
      if (r) return r;
      var rest = sym.txCands.slice(1).map(oneTx).concat(sym.emCands.slice(0, 2).map(oneEm));
      return raceFirstValid(rest);
    }).then(function (r) { return r || tryLocal(); });
  }

  // Resample 1-minute cumulative or bar series into clean 5-minute OHLCV bars
  function resample1mTo5m(mins) {
    // mins: array of { hm: '09:30', o, h, l, c, v }
    var buckets = [];
    var cur = null;
    for (var i = 0; i < mins.length; i++) {
      var m = mins[i];
      var parts = m.hm.split(':');
      var hh = parseInt(parts[0], 10), mm = parseInt(parts[1], 10);
      if (!isFinite(hh) || !isFinite(mm)) continue;
      var bm = Math.floor(mm / 5) * 5;
      var key = String(hh).padStart(2, '0') + ':' + String(bm).padStart(2, '0');
      if (!cur || cur.t !== key) {
        cur = { t: key, o: m.o, h: m.h, l: m.l, c: m.c, v: m.v };
        buckets.push(cur);
      } else {
        if (m.h > cur.h) cur.h = m.h;
        if (m.l < cur.l) cur.l = m.l;
        cur.c = m.c;
        cur.v += m.v;
      }
    }
    return {
      t: buckets.map(function (b) { return b.t; }),
      o: buckets.map(function (b) { return +b.o.toFixed(3); }),
      h: buckets.map(function (b) { return +b.h.toFixed(3); }),
      l: buckets.map(function (b) { return +b.l.toFixed(3); }),
      c: buckets.map(function (b) { return +b.c.toFixed(3); }),
      v: buckets.map(function (b) { return Math.round(b.v); })
    };
  }

  function fetchLocalIntraFallback(sym) {
    var mk = sym.mkt;
    if (state.localIntraShards[mk]) return Promise.resolve(state.localIntraShards[mk][sym.code] || null);
    return WBFetch.fetchJSON('../data/intraday_' + mk + '.json').then(function (x) {
      state.localIntraShards[mk] = x.stocks || {};
      return state.localIntraShards[mk][sym.code] || null;
    }).catch(function () { return null; });
  }

  function mergeMultiDaySessions(sources) {
    var byDate = {};
    (sources || []).forEach(function (arr) {
      if (!Array.isArray(arr)) return;
      arr.forEach(function (s) {
        if (!s || !s.d || !s.c || s.c.length < 15) return;
        byDate[s.d] = s;
      });
    });
    var keys = Object.keys(byDate).sort();
    if (keys.length > 20) keys = keys.slice(keys.length - 20);
    return keys.map(function (k) { return byDate[k]; });
  }

  // Live 10-Day Intraday 5m Tape across ALL A/HK/US tickers:
  //   1) Eastmoney klt=5 (10-16 trading days native 5m, A/HK/US)
  //   2) Tencent mkline m5 (11 trading days native 5m, A-share, CORS:*)
  //   3) Tencent day/query (A/HK) & dayus/query (US) (5 trading days 1m->5m with exact prec, CORS:*)
  function fetchLiveMultiDayIntraday(sym) {
    if (!sym) return Promise.resolve(null);
    var isUs = sym.mkt === 'US', isA = sym.mkt === 'A';

    function fetchEm10d5m() {
      if (!sym.emCands || !sym.emCands.length) return Promise.resolve([]);
      function oneEm(em) {
        var lmt = isUs ? 850 : (isA ? 550 : 750);
        var url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=5&fqt=1&end=20500101&lmt=' + lmt + '&secid=' + encodeURIComponent(em);
        return fetchWithTimeout(url, 3200).then(function (j) {
          var kl = j && j.data && j.data.klines;
          if (!Array.isArray(kl) || kl.length < 40) return null;
          var byDay = {}, dayOrder = [];
          for (var i = 0; i < kl.length; i++) {
            var p = String(kl[i]).split(',');
            if (p.length < 6) continue;
            var dtParts = p[0].split(' ');
            var dstr = dtParts[0], hm = (dtParts[1] || '09:30').slice(0, 5);
            if (isA && hm > '15:00') continue;
            var sessDay = dstr;
            if (isUs) {
              // Convert Eastmoney BJT timestamps (21:30..04:55) strictly into US Eastern Time (09:30..16:00)
              var conv = bjtToUsEt(dstr, hm);
              sessDay = conv.d;
              hm = conv.hm;
              if (hm < '09:30' || hm > '16:05') continue;
            }
            var op = parseFloat(p[1]), cl = parseFloat(p[2]), hi = parseFloat(p[3]), lo = parseFloat(p[4]);
            var vl = (parseFloat(p[5]) || 0) * (isA ? 100 : 1);
            if (!isFinite(cl) || cl <= 0) continue;
            if (!isFinite(op) || op <= 0) op = cl;
            if (!isFinite(hi) || hi <= 0) hi = Math.max(op, cl);
            if (!isFinite(lo) || lo <= 0) lo = Math.min(op, cl);
            if (!byDay[sessDay]) { byDay[sessDay] = { d: sessDay, t: [], o: [], h: [], l: [], c: [], v: [], source: '东财近10日实盘5m分时' }; dayOrder.push(sessDay); }
            var b = byDay[sessDay];
            b.t.push(hm); b.o.push(op); b.h.push(hi); b.l.push(lo); b.c.push(cl); b.v.push(vl);
          }
          var out = [];
          for (var k = 0; k < dayOrder.length; k++) {
            var s = byDay[dayOrder[k]];
            if (s && s.c.length >= 20) out.push(s);
          }
          return out.length >= 2 ? out : null;
        }).catch(function () { return null; });
      }
      return oneEm(sym.emCands[0]).then(function (r) {
        if (r || sym.emCands.length <= 1) return r || [];
        return raceFirstValid(sym.emCands.slice(1, 3).map(oneEm)).then(function (r2) { return r2 || []; });
      });
    }

    function fetchTx10d5mA() {
      if (!isA || !sym.txCands || !sym.txCands.length) return Promise.resolve([]);
      var tx = sym.txCands[0];
      var url = 'https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=' + encodeURIComponent(tx) + ',m5,,520';
      return fetchWithTimeout(url, 3200).then(function (j) {
        var box = j && j.data && j.data[tx];
        var arr = box && box.m5;
        if (!Array.isArray(arr) || arr.length < 40) return [];
        var byDay = {}, dayOrder = [];
        for (var i = 0; i < arr.length; i++) {
          var r = arr[i];
          var ts = String(r[0] || '');
          if (ts.length < 12) continue;
          var dstr = ts.slice(0, 4) + '-' + ts.slice(4, 6) + '-' + ts.slice(6, 8);
          var hm = ts.slice(8, 10) + ':' + ts.slice(10, 12);
          if (hm > '15:00') continue;
          var op = parseFloat(r[1]), cl = parseFloat(r[2]), hi = parseFloat(r[3]), lo = parseFloat(r[4]);
          var vl = (parseFloat(r[5]) || 0) * 100;
          if (!isFinite(cl) || cl <= 0) continue;
          if (!isFinite(op) || op <= 0) op = cl;
          if (!isFinite(hi) || hi <= 0) hi = Math.max(op, cl);
          if (!isFinite(lo) || lo <= 0) lo = Math.min(op, cl);
          if (!byDay[dstr]) { byDay[dstr] = { d: dstr, t: [], o: [], h: [], l: [], c: [], v: [], source: '腾讯近10日实盘5m分时' }; dayOrder.push(dstr); }
          var b = byDay[dstr];
          b.t.push(hm); b.o.push(op); b.h.push(hi); b.l.push(lo); b.c.push(cl); b.v.push(vl);
        }
        var out = [];
        for (var k = 0; k < dayOrder.length; k++) {
          var s = byDay[dayOrder[k]];
          if (s && s.c.length >= 20) out.push(s);
        }
        return out;
      }).catch(function () { return []; });
    }

    function fetchTx5dMin() {
      if (!sym.txCands || !sym.txCands.length) return Promise.resolve([]);
      function oneTx(tx) {
        var ep = isUs ? 'dayus/query' : 'day/query';
        var url = 'https://web.ifzq.gtimg.cn/appstock/app/' + ep + '?code=' + encodeURIComponent(tx);
        return fetchWithTimeout(url, 3200).then(function (j) {
          var box = j && j.data && j.data[tx];
          var arr = box && box.data;
          if (!Array.isArray(arr) || !arr.length) return null;
          var out = [];
          for (var dIdx = arr.length - 1; dIdx >= 0; dIdx--) {
            var dayObj = arr[dIdx];
            if (!dayObj || !dayObj.date || !Array.isArray(dayObj.data) || dayObj.data.length < 20) continue;
            var dtRaw = String(dayObj.date);
            var dstr = dtRaw.length === 8 ? (dtRaw.slice(0, 4) + '-' + dtRaw.slice(4, 6) + '-' + dtRaw.slice(6, 8)) : dtRaw;
            var prec = parseFloat(dayObj.prec);
            var mins = [], prevCumV = 0;
            for (var i = 0; i < dayObj.data.length; i++) {
              var p = String(dayObj.data[i]).trim().split(/\s+/);
              if (p.length < 3 || p[0].length !== 4) continue;
              if (isA && p[0] > '1500') continue;
              var px = parseFloat(p[1]);
              var cumV = (parseFloat(p[2]) || 0) * (isA ? 100 : 1);
              if (!isFinite(px) || px <= 0) continue;
              var dv = Math.max(0, cumV - prevCumV);
              prevCumV = cumV;
              mins.push({ hm: p[0].slice(0, 2) + ':' + p[0].slice(2, 4), o: px, h: px, l: px, c: px, v: dv });
            }
            if (mins.length < 20) continue;
            var r5 = resample1mTo5m(mins);
            if (r5.c.length >= 15) {
              out.push({
                d: dstr, pc: (isFinite(prec) && prec > 0) ? prec : null,
                t: r5.t, o: r5.o, h: r5.h, l: r5.l, c: r5.c, v: r5.v,
                source: '腾讯近5日实盘分时 (1m→5m)'
              });
            }
          }
          return out.length >= 2 ? out : null;
        }).catch(function () { return null; });
      }
      return oneTx(sym.txCands[0]).then(function (r) {
        if (r || sym.txCands.length <= 1) return r || [];
        return raceFirstValid(sym.txCands.slice(1).map(oneTx)).then(function (r2) { return r2 || []; });
      });
    }

    return Promise.all([fetchEm10d5m(), fetchTx10d5mA(), fetchTx5dMin()]).then(function (arr) {
      var merged = mergeMultiDaySessions([arr[0], arr[1], arr[2]]);
      return merged.length >= 2 ? { sessions: merged, source: '实盘近' + merged.length + '日 5m 分钟流' } : null;
    });
  }

  // Real-time Intraday Minute Tape (100% Tencent CORS:* across ALL 3 markets — ZERO Eastmoney ERR_EMPTY_RESPONSE!):
  //   A/HK: https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=<tx>
  //   US  : https://web.ifzq.gtimg.cn/appstock/app/UsMinute/query?code=<tx>
  //   Fallback: local ../data/intraday_{US,HK,A}.json (only if Tencent returns empty)
  function fetchLiveIntraday(sym) {
    function parseTxMin(tx, isUs) {
      var ep = isUs ? 'UsMinute/query' : 'minute/query';
      var url = 'https://web.ifzq.gtimg.cn/appstock/app/' + ep + '?code=' + encodeURIComponent(tx);
      return fetchWithTimeout(url, 3200).then(function (j) {
        var box = j && j.data && j.data[tx];
        var arr = box && box.data && box.data.data;
        if (!Array.isArray(arr) || arr.length < 15) return null;
        var dtRaw = (box.data && box.data.date) || '';
        var dstr = dtRaw.length === 8 ? (dtRaw.slice(0, 4) + '-' + dtRaw.slice(4, 6) + '-' + dtRaw.slice(6, 8)) : '';
        var pc = box.qt && box.qt[tx] ? parseFloat(box.qt[tx][4]) : null;
        var nm = box.qt && box.qt[tx] ? box.qt[tx][1] : '';
        var mins = [];
        var prevCumV = 0;
        for (var i = 0; i < arr.length; i++) {
          var p = String(arr[i]).trim().split(/\s+/);
          if (p.length < 3 || p[0].length !== 4) continue;
          if (sym.mkt === 'A' && p[0] > '1500') continue;
          var px = parseFloat(p[1]);
          var cumV = (parseFloat(p[2]) || 0) * (sym.mkt === 'A' ? 100 : 1);
          if (!isFinite(px) || px <= 0) continue;
          var dv = Math.max(0, cumV - prevCumV);
          prevCumV = cumV;
          mins.push({ hm: p[0].slice(0, 2) + ':' + p[0].slice(2, 4), o: px, h: px, l: px, c: px, v: dv });
        }
        if (mins.length < 15) return null;
        var res = resample1mTo5m(mins);
        return { d: dstr, pc: isFinite(pc) && pc > 0 ? pc : null, name: nm, t: res.t, o: res.o, h: res.h, l: res.l, c: res.c, v: res.v, source: '腾讯实时分时 (1m→5m)' };
      }).catch(function () { return null; });
    }

    var isUs = sym.mkt === 'US';
    var liveP = parseTxMin(sym.txCands[0], isUs).then(function (r) {
      if (r || sym.txCands.length <= 1) return r;
      return raceFirstValid(sym.txCands.slice(1).map(function (tx) { return parseTxMin(tx, isUs); }));
    });

    return liveP.then(function (sess) {
      if (sess) return sess;
      return fetchLocalIntraFallback(sym).then(function (loc) {
        if (!loc || !loc.sessions || !loc.sessions.length) return null;
        var ls = loc.sessions[loc.sessions.length - 1];
        return {
          d: ls.d, pc: ls.pc, adr: ls.adr,
          t: ls.t.slice(), o: ls.o.slice(), h: ls.h.slice(), l: ls.l.slice(), c: ls.c.slice(), v: ls.v.slice(),
          source: '本地 5m 题库最近交易日 (兜底)'
        };
      });
    });
  }

  function enrichIntraSession(sess, sym, dailyBars) {
    if (!sess) return null;
    if ((!sess.pc || !isFinite(sess.pc)) && dailyBars && dailyBars.c.length >= 2) {
      var nD = dailyBars.c.length;
      var dIdx = sess.d ? dailyBars.d.indexOf(sess.d) : -1;
      if (dIdx > 0) sess.pc = dailyBars.c[dIdx - 1];
      else {
        var lastD = dailyBars.d[nD - 1];
        sess.pc = (sess.d && lastD === sess.d) ? dailyBars.c[nD - 2] : dailyBars.c[nD - 1];
      }
    }
    if (!sess.pc || !isFinite(sess.pc)) sess.pc = sess.o[0];

    var prof = state.intraProfiles && state.intraProfiles[sym.code];
    if (!sess.adr && dailyBars && dailyBars.c.length >= 21) {
      // Strictly PIT ADR: use ONLY daily bars strictly prior to sess.d (zero future bars in 5-day hybrid replay!)
      var endIdx = dailyBars.c.length;
      if (sess.d) {
        var cutI = dailyBars.d.length - 1;
        while (cutI >= 0 && dailyBars.d[cutI] >= sess.d) cutI--;
        if (cutI >= 20) endIdx = cutI + 1;
      }
      var rngs = [];
      for (var k = Math.max(1, endIdx - 21); k < endIdx; k++) {
        var prevC = dailyBars.c[k - 1];
        if (prevC > 0) rngs.push((dailyBars.h[k] - dailyBars.l[k]) / prevC * 100);
      }
      rngs.sort(function (a, b) { return a - b; });
      if (rngs.length) sess.adr = +rngs[Math.floor(rngs.length / 2)].toFixed(2);
    }
    if (!sess.adr && prof && prof.adr) sess.adr = prof.adr;
    if (!sess.adr) sess.adr = 2.2;

    if (prof && prof.u_bar && prof.u_bar.length) {
      sess.u_bar = prof.u_bar;
      sess.u_cum = prof.u_cum;
    } else if (!sess.u_bar) {
      var mLen = sess.v.length;
      var avgV = sess.v.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, mLen);
      var ub = [], uc = [], cs = 0;
      for (var u = 0; u < mLen; u++) {
        var frac = mLen > 1 ? u / (mLen - 1) : 0.5;
        var w = 0.65 + 1.40 * Math.pow(2 * frac - 1, 2);
        var bv = Math.round(avgV * w);
        cs += bv;
        ub.push(bv);
        uc.push(cs);
      }
      sess.u_bar = ub;
      sess.u_cum = uc;
    }
    return sess;
  }

  /* ==================== 3. TRAINED MODEL SCORING ENGINES ==================== */
  function assignTierFromBins(prob, bins) {
    if (!bins || bins.length < 5) {
      if (prob >= 0.58) return { q: 5, label: '强多 (Q5)', cls: 'tier-q5', dir: 1, bin: null };
      if (prob >= 0.53) return { q: 4, label: '偏多 (Q4)', cls: 'tier-q4', dir: 1, bin: null };
      if (prob <= 0.42) return { q: 1, label: '强空 (Q1)', cls: 'tier-q1', dir: -1, bin: null };
      if (prob <= 0.47) return { q: 2, label: '偏空 (Q2)', cls: 'tier-q2', dir: -1, bin: null };
      return { q: 3, label: '中性观望 (Q3)', cls: 'tier-q3', dir: 0, bin: null };
    }
    var q = 3, bObj = bins[2];
    for (var i = 0; i < bins.length; i++) {
      if (prob >= bins[i].lo && (i === bins.length - 1 || prob < bins[i].hi)) {
        q = bins[i].q;
        bObj = bins[i];
        break;
      }
    }
    if (prob < bins[0].lo) { q = 1; bObj = bins[0]; }
    if (prob >= bins[bins.length - 1].lo) { q = 5; bObj = bins[bins.length - 1]; }
    var map = {
      5: { label: '强多信号 (Q5)', cls: 'tier-q5', dir: 1 },
      4: { label: '偏多信号 (Q4)', cls: 'tier-q4', dir: 1 },
      3: { label: '中性观望 (Q3)', cls: 'tier-q3', dir: 0 },
      2: { label: '偏空警示 (Q2)', cls: 'tier-q2', dir: -1 },
      1: { label: '强空回避 (Q1)', cls: 'tier-q1', dir: -1 }
    };
    return Object.assign({ q: q, bin: bObj }, map[q]);
  }

  // Evaluate Daily 20D v6.0 Model (100% Pure Daily OHLCV + Strictly-PIT Daily Market Benchmark -> Zero Train-Serve Skew)
  function evaluateDaily20D(bars) {
    var mod = state.models && state.models.daily_20d;
    if (!mod || !bars || bars.c.length < 65) return null;
    var n = bars.c.length, i = n - 1;
    var o = bars.o.slice(), h = bars.h.slice(), l = bars.l.slice(), c = bars.c.slice(), v = bars.v.slice();
    for (var sIdx = 0; sIdx < n; sIdx++) {
      var opS = o[sIdx], clS = c[sIdx];
      h[sIdx] = Math.max(h[sIdx], opS, clS);
      l[sIdx] = Math.min(l[sIdx], opS, clS);
      v[sIdx] = Math.max(0, v[sIdx] || 0);
    }
    var ma5 = WBCoach.sma(c, 5);
    var ma10 = WBCoach.sma(c, 10);
    var ma20 = WBCoach.sma(c, 20);
    var ma60 = WBCoach.sma(c, 60);
    var boll = WBCoach.bollinger(c, 20, 2);
    var rsi = WBCoach.rsiSeries(c, 14);
    var macd = WBCoach.macd(c);
    var atrOhlc = c.map(function (_, idx) { return [o[idx], c[idx], l[idx], h[idx]]; });
    var atr = WBCoach.atrSeries(atrOhlc, 14);
    var obv = WBCoach.obvSeries(c, v);

    var px = c[i], m10 = ma10[i], m20 = ma20[i], m60 = ma60[i];
    var bUp = boll.up[i], bDn = boll.dn[i];
    var rsiV = rsi[i] !== null ? rsi[i] : 50;
    var atrV = atr[i] || (px * 0.025);
    var atrPct = clamp(atrV / px * 100, 0.2, 15.0);
    var curDt = bars.d[i] || '';

    var maAlign = (px > m20 && m20 > m60) ? 1 : ((px < m20 && m20 < m60) ? -1 : 0);
    var bias20 = m20 > 0 ? clamp((px / m20 - 1) * 100, -25, 35) : 0;
    var bollPb = (bUp > bDn) ? (px - bDn) / (bUp - bDn) : 0.5;
    var bollBw = m20 > 0 ? clamp((bUp - bDn) / m20 * 100, 1.0, 60.0) : 10;
    var macdH = clamp((macd.hist[i] || 0) / px * 100, -8, 8);
    var ret5 = c[i - 5] > 0 ? clamp((px / c[i - 5] - 1) * 100, -30, 40) : 0;
    var ret20 = (i >= 20 && c[i - 20] > 0) ? ((px / c[i - 20] - 1) * 100) : 0;
    var ret60 = c[i - 60] > 0 ? (px / c[i - 60] - 1) * 100 : 0;

    var v5 = 0, v20 = 0;
    for (var k = i - 4; k <= i; k++) v5 += v[k];
    for (var k2 = i - 19; k2 <= i; k2++) v20 += v[k2];
    var volRatioRaw = (v20 > 0) ? (v5 / 5) / (v20 / 20) : 1;
    var vol5_20 = clamp(Math.log(((v5 / 5) + 1.0) / ((v20 / 20) + 1.0)), -1.8, 1.8);
    var obvS = v20 > 0 ? clamp((obv[i] - obv[i - 20]) / v20, -1, 1) : 0;

    var hl = h[i] - l[i];
    var clv = hl > 1e-8 ? clamp(((px - l[i]) - (h[i] - px)) / hl, -1, 1) : 0;
    var bodyR = hl > 1e-8 ? clamp((px - o[i]) / hl, -1, 1) : 0;
    var gapD = c[i - 1] > 0 ? clamp((o[i] / c[i - 1] - 1) * 100, -10, 10) : 0;

    var hi250 = -Infinity;
    for (var w = Math.max(0, i - 249); w <= i; w++) if (h[w] > hi250) hi250 = h[w];
    var hi250Prox = hi250 > 0 ? clamp(px / hi250, 0.25, 1.0) : 0.85;

    var atr60Slice = atr.slice(Math.max(0, i - 59), i + 1).filter(function (x) { return x !== null && isFinite(x); });
    var atr60Avg = atr60Slice.length ? (atr60Slice.reduce(function (a, b) { return a + b; }, 0) / atr60Slice.length) : atrV;
    var atrRat = atr60Avg > 1e-8 ? (atrV / atr60Avg) : 1.0;
    var vcpBreak = (atrRat < 0.85 && px > m20 && vol5_20 > 0.15 && bodyR > 0.15) ? 1.0 : 0.0;
    var kdj = (window.WBCoach && typeof WBCoach.kdjSeries === 'function') ? WBCoach.kdjSeries(h, l, c, 9) : localKdjSeries(h, l, c, 9);
    var kdjJ = kdj.j[i] !== undefined ? kdj.j[i] : 50;
    var kdjMom = clamp((kdjJ - 50) / 50, -1.5, 1.5);
    var tripleBull = (px > m20 && macdH > 0 && obvS > 0.05) ? 1.0 : ((px < m20 && macdH < 0 && obvS < -0.05) ? -1.0 : 0.0);
    var trendEff = clamp(bollBw / Math.max(0.5, atrPct), 0.5, 15.0);

    var posMf = 0, negMf = 0;
    for (var km = Math.max(1, i - 13); km <= i; km++) {
      var tpCur = (h[km] + l[km] + c[km]) / 3, tpPrv = (h[km - 1] + l[km - 1] + c[km - 1]) / 3;
      if (tpCur > tpPrv) posMf += tpCur * v[km];
      else if (tpCur < tpPrv) negMf += tpCur * v[km];
    }
    var mfi14 = (posMf + negMf) > 1e-8 ? (100 * posMf / (posMf + negMf)) : 50;

    // Strictly-PIT Historical Market Benchmark for RS_20 / RS_60 (exact on EVERY time-slider date!)
    var mkKey = (state.sym && state.sym.mkt) || 'US';
    var bench20 = getPitBenchRet(mod, mkKey, curDt, 20);
    var bench60 = getPitBenchRet(mod, mkKey, curDt, 60);
    var rs20 = clamp(ret20 - bench20, -40, 40);
    var rs60 = clamp(ret60 - bench60, -60, 80);

    var upD60 = 0, dnD60 = 0;
    for (var kf = Math.max(1, i - 59); kf <= i; kf++) {
      if (c[kf - 1] > 0) {
        if (c[kf] > c[kf - 1]) upD60++;
        else if (c[kf] < c[kf - 1]) dnD60++;
      }
    }
    var fip60 = (ret60 >= 0 ? 1 : -1) * ((upD60 - dnD60) / 60.0);

    var gkSum = 0, gkCnt = 0, maxRet20 = 0, amiSum = 0;
    var aArr = [], rArr = [], laArr = [], negSq = 0, negCnt = 0;
    var ln2c = 2 * Math.LN2 - 1;
    for (var kg = Math.max(1, i - 19); kg <= i; kg++) {
      if (o[kg] > 0 && l[kg] > 0 && h[kg] >= l[kg] && c[kg] > 0) {
        var lhl = Math.log(h[kg] / l[kg]);
        var lco = Math.log(c[kg] / o[kg]);
        gkSum += Math.max(0, 0.5 * lhl * lhl - ln2c * lco * lco);
        gkCnt++;
      }
      var dr1 = c[kg - 1] > 0 ? (c[kg] / c[kg - 1] - 1) : 0;
      if (dr1 * 100 > maxRet20) maxRet20 = dr1 * 100;
      if (dr1 < 0) { negSq += dr1 * dr1; negCnt++; }
      var ak = Math.max(1, c[kg] * v[kg]);
      aArr.push(ak); laArr.push(Math.log(ak)); rArr.push(dr1);
      amiSum += Math.abs(dr1) / ak;
    }
    var gkVol20 = clamp(gkCnt > 0 ? (Math.sqrt(gkSum / gkCnt) * 100) : atrPct, 0.2, 15.0);
    var downVol20 = clamp(negCnt >= 3 ? (Math.sqrt(negSq / negCnt) * 100) : atrPct, 0.2, 15.0);
    var hi60 = -Infinity;
    for (var w60 = Math.max(0, i - 59); w60 <= i; w60++) if (h[w60] > hi60) hi60 = h[w60];
    var dd60 = hi60 > 0 ? clamp((px / hi60 - 1) * 100, -60, 0) : 0;
    var volAdjRs60 = clamp(rs60 / Math.max(1.0, atrPct), -30, 40);
    var ret120_20 = (i >= 120 && c[i - 120] > 0) ? clamp((c[i - 20] / c[i - 120] - 1) * 100, -60, 120) : 0;
    maxRet20 = clamp(maxRet20, 0, 25.0);
    var amihud20 = clamp(Math.log(1 + (amiSum / 20.0) * 1e9), 0, 10.0);
    var aMean = aArr.length ? (aArr.reduce(function (x, y) { return x + y; }, 0) / aArr.length) : 1;
    var aVar = aArr.length ? (aArr.reduce(function (x, y) { return x + (y - aMean) * (y - aMean); }, 0) / aArr.length) : 0;
    var amtCv20 = clamp(aMean > 0 ? (Math.sqrt(aVar) / aMean) : 0.4, 0, 3.0);
    var rMean = rArr.length ? (rArr.reduce(function (x, y) { return x + y; }, 0) / rArr.length) : 0;
    var laMean = laArr.length ? (laArr.reduce(function (x, y) { return x + y; }, 0) / laArr.length) : 0;
    var covRL = 0, varR = 0, varLA = 0;
    for (var kp = 0; kp < rArr.length; kp++) {
      var drp = rArr[kp] - rMean, dlap = laArr[kp] - laMean;
      covRL += drp * dlap; varR += drp * drp; varLA += dlap * dlap;
    }
    var pvCorr20 = (varR > 1e-12 && varLA > 1e-12) ? (covRL / Math.sqrt(varR * varLA)) : 0;

    var oversoldRev = 0.0;
    if (bollPb < 0.12 && rsiV < 36) oversoldRev = clv > 0.25 ? 1.5 : 1.0;
    else if (rsiV < 34 && clv > 0.30) oversoldRev = 1.2;
    var qualMom = (ret60 > 12 && atrPct < 2.6) ? 1.0 : ((ret60 > 5 && atrPct < 3.0 && maAlign > 0) ? 0.5 : 0.0);
    var maBull = (px > m10 && m10 > m20 && m20 > m60) ? 1.0 : ((px > m20 && m10 > m20 && m20 > m60) ? 0.7 : 0.0);
    var bullHiBreak = maBull * Math.max(0.0, hi250Prox - 0.80);
    var gapDnReclaim = gapD <= -2.0 ? (clv >= 0 ? clv : (clv * (1.0 + Math.max(0.0, vol5_20)))) : 0.0;
    var isSlowBull = (ret60 > 10.0 && atrPct < 2.4);
    var slowBullPb = isSlowBull ? -clamp((bias20 - 2.0) / 5.0, -1.5, 2.0) : 0.0;

    // Exact v7.0 24-feature vector matching scripts/build_signal_models.py
    var rawVec = [
      gkVol20, atrPct, maxRet20, pvCorr20, amtCv20,
      trendEff, fip60, hi250Prox, rs20, rs60,
      macdH, obvS, vol5_20, kdjMom, oversoldRev,
      qualMom, bullHiBreak, gapDnReclaim, slowBullPb, amihud20,
      downVol20, volAdjRs60, dd60, ret120_20
    ];
    var rawFmt = [
      gkVol20.toFixed(2) + '%',
      atrPct.toFixed(2) + '%',
      fmtSgn(maxRet20, 1, '%'),
      fmtSgn(pvCorr20, 2, ''),
      amtCv20.toFixed(2),
      trendEff.toFixed(2),
      fmtSgn(fip60, 2, ''),
      (hi250Prox * 100).toFixed(1) + '%',
      fmtSgn(rs20, 1, '%'),
      fmtSgn(rs60, 1, '%'),
      fmtSgn(macdH, 2, '%'),
      fmtSgn(obvS * 100, 0, '%'),
      volRatioRaw.toFixed(2) + 'x',
      'J=' + kdjJ.toFixed(1),
      oversoldRev > 0 ? ('共振(' + oversoldRev.toFixed(1) + ')') : '未触发',
      qualMom >= 1 ? '触发(1.0)' : (qualMom > 0 ? '温和(0.5)' : '未触发'),
      bullHiBreak > 0 ? ('主升 ' + (hi250Prox * 100).toFixed(0) + '%') : '非主升',
      gapD <= -2.0 ? ('低开 ' + gapD.toFixed(1) + '% · CLV ' + fmtSgn(clv, 2, '')) : '无跳空',
      isSlowBull ? ('慢牛乖离 ' + fmtSgn(bias20, 1, '%')) : '非慢牛',
      amihud20.toFixed(2),
      downVol20.toFixed(2) + '%',
      fmtSgn(volAdjRs60, 1, ''),
      dd60.toFixed(1) + '%',
      fmtSgn(ret120_20, 1, '%')
    ];

    var bmD = (mod.by_market && mod.by_market[mkKey]) ? mod.by_market[mkKey] : mod;
    var wLogD = bmD.w_log || mod.w_log;
    var wRetD = bmD.w_ret || mod.w_ret;
    var zLog = (bmD.b_log !== undefined) ? bmD.b_log : mod.b_log;
    var expRet = (bmD.b_ret !== undefined) ? bmD.b_ret : mod.b_ret;
    var zCap = mod.z_cap || 4.0;
    var contribs = [];
    var nF = Math.min(mod.features.length, rawVec.length, mod.mu.length, mod.sd.length, wLogD.length);
    for (var j = 0; j < nF; j++) {
      var rvj = isFinite(rawVec[j]) ? rawVec[j] : mod.mu[j];
      var z = zTanh(rvj, mod.mu[j], mod.sd[j], zCap);
      var cLog = (wLogD[j] || 0) * z;
      var cRet = (wRetD[j] || 0) * z;
      zLog += cLog;
      expRet += cRet;
      if (Math.abs(wLogD[j] || 0) > 1e-5) {
        contribs.push({
          k: mod.features[j],
          name: (mod.feat_meta[j] && mod.feat_meta[j].n) || mod.features[j],
          desc: (mod.feat_meta[j] && mod.feat_meta[j].d) || '',
          isIntra: false,
          raw: rawFmt[j],
          cLog: cLog,
          cRet: cRet
        });
      }
    }
    contribs.sort(function (a, b) { return Math.abs(b.cLog) - Math.abs(a.cLog); });

    var rawProb = sigmoid(zLog);
    var qBins = (bmD.oos_quintiles && bmD.oos_quintiles.length >= 5) ? bmD.oos_quintiles : mod.oos_quintiles;
    var tier = assignTierFromBins(rawProb, qBins);
    var calProb = tier.bin ? (0.45 * rawProb * 100 + 0.55 * tier.bin.win) : (rawProb * 100);
    var calRet = tier.bin ? (0.45 * expRet + 0.55 * tier.bin.avg) : expRet;
    var rtCost = (bmD.rt_cost !== undefined) ? bmD.rt_cost : ((mod.rt_costs && mod.rt_costs[mkKey]) || 0.35);
    var netRet = calRet - rtCost;

    // Data-driven BH-FDR (q<0.01) + Jaccard-deduped IS->OOS verified sniper / avoidance setups (ZERO hardcoded stats!)
    var hitCombos = [];
    var sniperMap = {};
    (mod.sniper_setups || []).forEach(function (s) { sniperMap[s.k] = s; });
    function pushSniper(key) {
      if (sniperMap[key]) hitCombos.push(Object.assign({ sniper: true }, sniperMap[key]));
    }
    if (tier.q >= 5 && dd60 < -15.0) pushSniper('d_q5_deep_dd');
    if (tier.q >= 4 && oversoldRev > 0.5) pushSniper('d_q45_oversold');
    if (tier.q >= 4 && trendEff > 6.5) pushSniper('d_q45_teff_hi');
    if (tier.q >= 5 && amtCv20 < 0.35) pushSniper('d_q5_amt_clean');
    if (tier.q >= 5 && vol5_20 > 0.15) pushSniper('d_q5_vol_up');
    if (tier.q >= 5 && ret60 > 10.0 && atrPct < 2.6 && bias20 < 4.0) pushSniper('d_slow_bull_pb');
    if (tier.q >= 5 && maAlign > 0 && obvS > 0.12) pushSniper('d_bull_obv');
    if (tier.q >= 5 && maAlign > 0 && hi250Prox >= 0.90 && atrPct < 3.0) pushSniper('d_mainwave_hi');
    if (tier.q >= 4 && gapD <= -2.0 && clv > 0.20) pushSniper('d_gap_dn_rec');
    if (mkKey === 'HK' && tier.q <= 1 && atrPct > 3.0) pushSniper('d_q1_hk_highvol');
    if (mkKey === 'HK' && tier.q <= 1 && downVol20 > 2.8) pushSniper('d_q1_hk_downvol');
    if (tier.q <= 1 && amtCv20 > 0.70 && atrPct > 2.8) pushSniper('d_q1_amt_spike');
    if (tier.q <= 1 && maAlign < 0 && atrPct > 3.0) pushSniper('d_q1_bear_highvol');
    if (mkKey === 'A' && tier.q <= 1 && maxRet20 > 6.0) pushSniper('d_q1_a_surge');
    if (tier.q <= 2 && gapD <= -2.0 && clv < -0.20) pushSniper('d_q1_gap_knife');

    var comboMap = {};
    (mod.combos || []).forEach(function (x) { comboMap[x.k] = x; });
    if (hi250Prox >= 0.90 && vol5_20 > 0.25 && clv < -0.10) {
      hitCombos.push({ bull: false, isRegimeGuard: true, name: '⚠️ 高位放量上影分歧', rule: '52W>=90% + 放量 + 收弱', desc: '可能为空中加油或派发见顶，建议收紧止损' });
    }
    if (bollBw < 12.0 && Math.abs(ret20) < 4.0) {
      hitCombos.push({ bull: false, isRegimeGuard: true, name: '⚪ 窄幅横盘·低信噪比观望', rule: 'BBW<12% + |20D|<4%', desc: '纯量价超额空间有限，等待放量变盘' });
    } else if (px > m20 && m20 < m60 && ret5 >= 3.0) {
      hitCombos.push({ bull: false, isRegimeGuard: true, name: '🟡 底部切换灰区·慎追高', rule: '站上MA20 + MA20<MA60 + 5D>=3%', desc: '真反转与下跌中继易混淆，等均线确认' });
    }
    if (tripleBull > 0 && mfi14 > 60 && comboMap.d_triple_mfi) hitCombos.push(Object.assign({ bull: true }, comboMap.d_triple_mfi));
    if (vcpBreak > 0.5 && comboMap.d_vcp_break) hitCombos.push(Object.assign({ bull: true }, comboMap.d_vcp_break));
    if (ret60 > 15 && atrPct < 2.5 && comboMap.d_qual_mom) hitCombos.push(Object.assign({ bull: true }, comboMap.d_qual_mom));
    if (rsiV < 35 && clv > 0.30 && comboMap.d_dip_hammer) hitCombos.push(Object.assign({ bull: true }, comboMap.d_dip_hammer));
    if (bollPb < 0.10 && rsiV < 35 && comboMap.d_boll_oversold) hitCombos.push(Object.assign({ bull: true }, comboMap.d_boll_oversold));
    if (maAlign > 0 && bias20 > 0 && bias20 < 6 && comboMap.d_bull_healthy) hitCombos.push(Object.assign({ bull: true }, comboMap.d_bull_healthy));
    if (hi250Prox > 0.95 && obvS > 0.15 && comboMap.d_hi52_obv) hitCombos.push(Object.assign({ bull: true }, comboMap.d_hi52_obv));
    if (rsiV > 75 && vol5_20 > 0.40 && comboMap.d_overheat_vol) hitCombos.push(Object.assign({ bull: false }, comboMap.d_overheat_vol));
    if (maAlign < 0 && atrPct > 3.5 && ret5 > 3 && comboMap.d_bear_trap) hitCombos.push(Object.assign({ bull: false }, comboMap.d_bear_trap));

    return {
      px: px, ma5: ma5, ma20: ma20, ma60: ma60, boll: boll, rsi: rsi, macd: macd, atr: atrV, atrPct: atrPct,
      maAlign: maAlign, bias20: bias20, bollPb: bollPb, rsiV: rsiV, hi250: hi250,
      stopLong: +Math.max(0.01, px - 2 * atrV).toFixed(3),
      targetLong: +(px + 3 * atrV).toFixed(3),
      stopShort: +(px + 2 * atrV).toFixed(3),
      rawProb: rawProb, calProb: calProb, expRet: calRet, netRet: netRet, rtCost: rtCost,
      mktKey: mkKey, mktBaseWin: bmD.oos_base_win || mod.oos_base_win, mktOosIc: bmD.oos_ic || mod.oos_ic,
      tier: tier, contribs: contribs, hitCombos: hitCombos,
      // Export D-1 daily context for Intraday Fusion Model (note: bars already sliced to D-1 by getStrictD1DailyCtx, so i = D-1!)
      ctxForIntraday: {
        pdh: h[i],
        pdl: l[i],
        dMaAlign: maAlign,
        dRsi: rsiV,
        dRet1: n >= 2 && c[n - 2] > 0 ? ((c[i] / c[n - 2] - 1) * 100) : 0,
        dRet5: ret5,
        dAtrPct: atrPct,
        prevClv: clv
      }
    };
  }

  // Strictly PIT D-1 daily context for Intraday Fusion Model (never leaks today's live fused bar, exact D-1 PDH/PDL!)
  function getStrictD1DailyCtx(dailyBars, sessDate) {
    if (!dailyBars || !dailyBars.d || dailyBars.d.length < 66) return null;
    var n = dailyBars.d.length;
    var d1Idx = n - 1;
    if (sessDate) {
      while (d1Idx >= 0 && dailyBars.d[d1Idx] >= sessDate) d1Idx--;
    } else {
      d1Idx = n - 2;
    }
    if (d1Idx < 65) return null;
    var sub = (d1Idx < n - 1) ? sliceDailyBars(dailyBars, d1Idx) : dailyBars;
    var ev = evaluateDaily20D(sub);
    return ev ? ev.ctxForIntraday : null;
  }

  // Strictly PIT market-benchmark 5m VWAP premium & 30m momentum at bar <= lim (unwraps localIntraShards.sessions properly!)
  function computeMktIntradayBench(mkt, sess, lim) {
    var curT = (sess && sess.t && sess.t[lim]) ? sess.t[lim] : '';
    var sessD = (sess && sess.d) ? sess.d : '';
    function evalSessAt(ms) {
      if (!ms || !ms.c || ms.c.length < 10) return null;
      var k = Math.min(lim, ms.c.length - 1);
      if (curT && ms.t) {
        var matched = -1;
        for (var j = 0; j < ms.t.length; j++) { if (ms.t[j] <= curT) matched = j; else break; }
        if (matched >= 6) k = matched;
      }
      var cv = 0, pv = 0;
      for (var i = 0; i <= k; i++) {
        var tp = (ms.h[i] + ms.l[i] + ms.c[i]) / 3;
        var vi = Math.max(0, ms.v[i] || 0);
        cv += vi; pv += tp * vi;
      }
      var vwM = cv > 0 ? (pv / cv) : ms.c[k];
      var vwPrem = vwM > 0 ? ((ms.c[k] / vwM - 1) * 100) : 0;
      var k30 = Math.max(0, k - 6);
      var m30 = ms.c[k30] > 0 ? ((ms.c[k] / ms.c[k30] - 1) * 100) : 0;
      return { vwPrem: vwPrem, m30: m30 };
    }
    var liveBench = state.mktIntraCache && state.mktIntraCache[mkt];
    if (liveBench && (!sessD || liveBench.d === sessD)) {
      var res = evalSessAt(liveBench);
      if (res) return res;
    }
    var shard = state.localIntraShards && state.localIntraShards[mkt];
    if (shard && sessD) {
      var vps = [], m30s = [];
      Object.keys(shard).forEach(function (cd) {
        if (state.sym && cd === state.sym.code) return;
        var entry = shard[cd];
        var arr = Array.isArray(entry) ? entry : (entry && Array.isArray(entry.sessions) ? entry.sessions : null);
        if (!arr) return;
        var hit = arr.find(function (s2) { return s2 && s2.d === sessD; });
        var r2 = hit ? evalSessAt(hit) : null;
        if (r2 && isFinite(r2.vwPrem) && isFinite(r2.m30)) { vps.push(r2.vwPrem); m30s.push(r2.m30); }
      });
      if (vps.length >= 3) {
        vps.sort(function (a, b) { return a - b; });
        m30s.sort(function (a, b) { return a - b; });
        var mid = Math.floor(vps.length / 2);
        return { vwPrem: vps[mid], m30: m30s[mid] };
      }
    }
    return null;
  }

  function ensureLiveMktBench(mkt) {
    if (state.mktIntraCache[mkt]) return Promise.resolve(state.mktIntraCache[mkt]);
    var benchSym = mkt === 'HK' ? buildSymObj('02800', 'HK', '盈富基金', '宽基指数')
      : (mkt === 'A' ? buildSymObj('510300.SH', 'A', '沪深300 ETF', '宽基指数') : buildSymObj('SPY', 'US', '标普500 ETF', '宽基指数'));
    return fetchLiveIntraday(benchSym).then(function (s) {
      if (s && s.c && s.c.length >= 10) state.mktIntraCache[mkt] = s;
      return state.mktIntraCache[mkt] || null;
    }).catch(function () { return null; });
  }

  // Evaluate Intraday + Strict D-1 Daily Context v6.0 Model strictly at bar t0 (zero future vw leak, zero NaN w_60!)
  function evaluateIntradayFusion(sess, t0, dailyCtx) {
    var mod = state.models && state.models.intraday;
    if (!mod || !sess || sess.c.length < 15) return null;
    var n = sess.c.length;
    var lim = clamp(t0, Math.min(14, n - 1), n - 1);
    var o = sess.o, h = sess.h, l = sess.l, c = sess.c, v = sess.v;
    var pc = sess.pc;

    var vwap = new Array(n).fill(null), sd = new Array(n).fill(null);
    var up1 = new Array(n).fill(null), dn1 = new Array(n).fill(null);
    var up2 = new Array(n).fill(null), dn2 = new Array(n).fill(null);
    var cv = 0, pv = 0, p2v = 0, cumV = new Array(n).fill(0);
    for (var i = 0; i < n; i++) {
      var tp = (h[i] + l[i] + c[i]) / 3;
      var vi = Math.max(0, v[i] || 0);
      cv += vi; pv += tp * vi; p2v += tp * tp * vi;
      cumV[i] = cv;
      var vwBar = cv > 0 ? pv / cv : tp;
      var sBar = Math.sqrt(cv > 0 ? Math.max(0, p2v / cv - vwBar * vwBar) : 0);
      vwap[i] = +vwBar.toFixed(3);
      sd[i] = sBar;
      up1[i] = +(vwBar + sBar).toFixed(3); dn1[i] = +(vwBar - sBar).toFixed(3);
      up2[i] = +(vwBar + 2 * sBar).toFixed(3); dn2[i] = +(vwBar - 2 * sBar).toFixed(3);
    }

    var e9 = WBCoach.ema(c, 9);
    var e21 = WBCoach.ema(c, 21);
    var rsi5 = WBCoach.rsiSeries(c, 14);
    var atr5Ohlc = c.map(function (_, idx) { return [o[idx], c[idx], l[idx], h[idx]]; });
    var atr5 = WBCoach.atrSeries(atr5Ohlc, 14);

    // Compute strictly PIT features at lim using vw0 (NEVER end-of-day vwBar!)
    var px = c[lim], vw0 = vwap[lim], sd0 = sd[lim] || 0;
    var vz = clamp(sd0 > 1e-6 ? (px - vw0) / sd0 : 0, -4, 4);
    var vwPrev = vwap[Math.max(0, lim - 6)] || vw0;
    var vwSlope = clamp(vwPrev > 0 ? (vw0 / vwPrev - 1) * 100 : 0, -3, 3);
    var gapPct = clamp(pc > 0 ? (o[0] / pc - 1) * 100 : 0, -10, 10);
    var gapFail = (gapPct > 1.0 && vz < -0.3) ? -1 : ((gapPct < -1.0 && vz > 0.3) ? 1 : 0);

    var orbBars = Math.min(6, lim + 1);
    var orbHi = -Infinity, orbLo = Infinity;
    for (var k = 0; k < orbBars; k++) {
      if (h[k] > orbHi) orbHi = h[k];
      if (l[k] < orbLo) orbLo = l[k];
    }
    var orbMid = 0.5 * (orbHi + orbLo);
    var orbPos = clamp((px - orbMid) / Math.max(1e-6, orbHi - orbLo), -3, 3);
    var hadHi = false, hadLo = false;
    for (var k2 = 6; k2 < lim; k2++) {
      if (h[k2] > orbHi) hadHi = true;
      if (l[k2] < orbLo) hadLo = true;
    }
    var orbTrap = (hadHi && px < orbHi && vz < 0) ? -1 : ((hadLo && px > orbLo && vz > 0) ? 1 : 0);

    var e921 = clamp(px > 0 ? ((e9[lim] - e21[lim]) / px * 100) : 0, -3, 3);
    var r5v = rsi5[lim] !== null ? rsi5[lim] : 50;

    var plen = 0;
    for (var m = 1; m <= lim; m++) plen += Math.abs(c[m] - c[m - 1]);
    var erSigned = plen > 1e-9 ? clamp((px - o[0]) / plen, -1, 1) : 0;
    var chi = -Infinity, clo = Infinity;
    for (var m2 = 0; m2 <= lim; m2++) { if (h[m2] > chi) chi = h[m2]; if (l[m2] < clo) clo = l[m2]; }
    var rngAdr = ((chi - clo) / pc * 100) / Math.max(0.1, sess.adr || 2.2);
    var medCv = (sess.u_cum && sess.u_cum[Math.min(lim, sess.u_cum.length - 1)]) || 0;
    var rvol = medCv > 0 ? cumV[lim] / medCv : 1.0;

    var ctx = dailyCtx || { pdh: pc * 1.01, pdl: pc * 0.99, dMaAlign: 0, dRsi: 50, dRet1: 0, dRet5: 0, dAtrPct: 2.5, prevClv: 0 };
    var pdhPdl = px > ctx.pdh ? 1 : (px < ctx.pdl ? -1 : 0);
    var dR1 = clamp(ctx.dRet1, -10, 10);
    var dRsi = ctx.dRsi;
    var dAtrp = (ctx && isFinite(ctx.dAtrPct)) ? clamp(ctx.dAtrPct, 0.3, 12.0) : 2.5;
    var prevClv = (ctx && isFinite(ctx.prevClv)) ? clamp(ctx.prevClv, -1, 1) : 0;

    var ofiNum = 0, vwAboveCnt = 0;
    for (var ko = 0; ko <= lim; ko++) {
      var bhl = h[ko] - l[ko];
      var bclv = bhl > 1e-8 ? clamp(((c[ko] - l[ko]) - (h[ko] - c[ko])) / bhl, -1, 1) : 0;
      ofiNum += bclv * Math.max(0, v[ko] || 0);
      if (c[ko] >= vwap[ko]) vwAboveCnt++;
    }
    var ofi5m = cumV[lim] > 0 ? (ofiNum / cumV[lim]) : 0;
    var vwAbove = vwAboveCnt / (lim + 1);

    var rvSum = 0;
    for (var kr = Math.max(0, lim - 5); kr <= lim; kr++) {
      var br = o[kr] > 0 ? (c[kr] / o[kr] - 1) : 0;
      rvSum += br * br;
    }
    var rv30m = clamp(Math.sqrt(rvSum) * 100, 0, 8.0);
    var vwapPrem = vw0 > 0 ? ((px / vw0 - 1) * 100) : 0;

    var p1Close1h = (mod.mu && isFinite(mod.mu[16])) ? mod.mu[16] : 0;
    var p10Ofi = (mod.mu && isFinite(mod.mu[17])) ? mod.mu[17] : 0;
    var hasP10 = false;
    var priorList = (state.intraSessions && state.intraSessions.length > 1)
      ? state.intraSessions.filter(function (s2) { return s2 && s2.d && sess.d && s2.d < sess.d && s2.c && s2.c.length >= 20; }).slice(-10)
      : [];
    if (priorList.length >= 1) {
      hasP10 = true;
      var sOfi = 0;
      priorList.forEach(function (ps, pi) {
        var pn = ps.c.length, pk = Math.min(12, Math.floor(pn / 3));
        var c1r = ps.o[pn - pk] > 0 ? ((ps.c[pn - 1] / ps.o[pn - pk] - 1) * 100) : 0;
        var pcv = 0, pof = 0;
        for (var pj = 0; pj < pn; pj++) {
          var pvj = Math.max(0, ps.v[pj] || 0);
          pcv += pvj;
          var phl = ps.h[pj] - ps.l[pj];
          var pclv = phl > 1e-8 ? clamp(((ps.c[pj] - ps.l[pj]) - (ps.h[pj] - ps.c[pj])) / phl, -1, 1) : 0;
          pof += pclv * pvj;
        }
        if (pi === priorList.length - 1) p1Close1h = clamp(c1r, -5, 5);
        sOfi += pcv > 0 ? (pof / pcv) : 0;
      });
      p10Ofi = clamp(sOfi / priorList.length, -1, 1);
    }

    var mkIKey = (state.sym && state.sym.mkt) || 'US';
    var mktBench = computeMktIntradayBench(mkIKey, sess, lim);
    var relMktVw = mktBench ? clamp(vwapPrem - mktBench.vwPrem, -6, 6) : (isFinite(mod.mu[10]) ? mod.mu[10] : 0);
    var isPm = lim >= Math.floor(n * 0.5) ? 1.0 : 0.0;
    var pmRelVw = mktBench ? (isPm * relMktVw) : (isFinite(mod.mu[11]) ? mod.mu[11] : 0);

    // v7.0 new intraday microstructure features: 15m directional volume surge & intraday range anti-chasing
    var rngPos = clamp(((px - clo) / Math.max(1e-8, chi - clo)) * 2.0 - 1.0, -1, 1);
    var vRecSum = 0, clvRecSum = 0, recCnt = 0;
    for (var kv = Math.max(0, lim - 2); kv <= lim; kv++) {
      vRecSum += Math.max(0, v[kv] || 0);
      var rhl = h[kv] - l[kv];
      clvRecSum += rhl > 1e-8 ? clamp(((c[kv] - l[kv]) - (h[kv] - c[kv])) / rhl, -1, 1) : 0;
      recCnt++;
    }
    var vAvgNow = cumV[lim] / Math.max(1, lim + 1);
    var vsDir15m = clamp((clvRecSum / Math.max(1, recCnt)) * Math.log(((vRecSum / Math.max(1, recCnt)) + 1.0) / (vAvgNow + 1.0)), -2, 2);

    // Exact v7.0 20-feature vector matching scripts/build_signal_models.py
    var rawVec = [
      gapPct, gapFail, vz, vwSlope, e921, orbPos, orbTrap, ofi5m, rv30m,
      vwAbove, relMktVw, pmRelVw,
      dR1, dRsi, dAtrp, prevClv, p1Close1h, p10Ofi,
      vsDir15m, rngPos
    ];
    var rawFmt = [
      fmtSgn(gapPct, 2, '%'),
      gapFail > 0 ? '低开反包' : (gapFail < 0 ? '高开失守' : '正常'),
      fmtSgn(vz, 2, 'σ'),
      fmtSgn(vwSlope, 2, '%'),
      fmtSgn(e921, 2, '%'),
      fmtSgn(orbPos, 2, ''),
      orbTrap > 0 ? '空头陷阱↑' : (orbTrap < 0 ? '多头陷阱↓' : '无陷阱'),
      fmtSgn(ofi5m, 2, ''),
      rv30m.toFixed(2) + '%',
      Math.round(vwAbove * 100) + '%',
      mktBench ? fmtSgn(relMktVw, 2, '%') : '无同日基准(中性)',
      mktBench ? fmtSgn(pmRelVw, 2, '%') : '无同日基准(中性)',
      fmtSgn(dR1, 2, '%'),
      dRsi.toFixed(1),
      dAtrp.toFixed(2) + '%',
      fmtSgn(prevClv, 2, ''),
      hasP10 ? fmtSgn(p1Close1h, 2, '%') : '无前日5m(中性)',
      hasP10 ? fmtSgn(p10Ofi, 2, '') : '无近10D5m(中性)',
      fmtSgn(vsDir15m, 2, ''),
      Math.round((rngPos + 1) * 50) + '%位'
    ];

    var bmI = (mod.by_market && mod.by_market[mkIKey]) ? mod.by_market[mkIKey] : mod;
    var wLogI = bmI.w_log || mod.w_log;
    var wRetI = bmI.w_ret || mod.w_ret;
    var w60I = mod.w_60 || wLogI;
    var wR60I = mod.w_r60 || wRetI;
    var zLog = (bmI.b_log !== undefined) ? bmI.b_log : mod.b_log;
    var expC = (bmI.b_ret !== undefined) ? bmI.b_ret : mod.b_ret;
    var z60 = (mod.b_60 !== undefined) ? mod.b_60 : zLog;
    var exp60 = (mod.b_r60 !== undefined) ? mod.b_r60 : expC;
    var zCap = mod.z_cap || 4.0;
    var contribs = [];
    var nF = Math.min(mod.features.length, rawVec.length, mod.mu.length, mod.sd.length, wLogI.length);
    for (var j = 0; j < nF; j++) {
      var rvj = isFinite(rawVec[j]) ? rawVec[j] : mod.mu[j];
      var z = zTanh(rvj, mod.mu[j], mod.sd[j], zCap);
      var cLog = (wLogI[j] || 0) * z;
      zLog += cLog;
      expC += (wRetI[j] || 0) * z;
      z60 += (w60I[j] || 0) * z;
      exp60 += (wR60I[j] || 0) * z;
      contribs.push({
        k: mod.features[j],
        name: (mod.feat_meta[j] && mod.feat_meta[j].n) || mod.features[j],
        isDaily: mod.features[j].indexOf('d_') === 0 || mod.features[j] === 'prev_clv' || mod.features[j].indexOf('prev') === 0,
        raw: rawFmt[j],
        cLog: cLog
      });
    }
    contribs.sort(function (a, b) { return Math.abs(b.cLog) - Math.abs(a.cLog); });

    var rawProbC = sigmoid(zLog);
    var rawProb60 = sigmoid(z60);
    var qBinsI = (bmI.oos_quintiles && bmI.oos_quintiles.length >= 5) ? bmI.oos_quintiles : mod.oos_quintiles;
    var tier = assignTierFromBins(rawProbC, qBinsI);
    var calProbC = tier.bin ? (0.45 * rawProbC * 100 + 0.55 * tier.bin.win) : (rawProbC * 100);
    var calExpC = tier.bin ? (0.45 * expC + 0.55 * tier.bin.avg) : expC;
    var calProb60 = 0.55 * rawProb60 * 100 + 0.45 * (bmI.oos_base_win || mod.oos_base_win || 50.0);

    // Data-driven BH-FDR verified Intraday Execution / Anti-Chasing Setups (ZERO hardcoded stats!)
    var hitCombos = [];
    var execMap = {};
    (mod.sniper_setups || []).forEach(function (s) { execMap[s.k] = s; });
    function pushExec(key) {
      if (execMap[key]) hitCombos.push(Object.assign({ sniper: true }, execMap[key]));
    }
    if (tier.q >= 5 && hasP10 && p1Close1h > 0.3 && vz > 0) pushExec('i_exec_q5_close1h');
    if (tier.q >= 5 && (gapFail > 0 || gapPct < -0.5)) pushExec('i_exec_q5_reclaim');
    if (tier.q >= 5 && ofi5m > 0.15) pushExec('i_exec_q5_ofi');
    if (tier.q >= 5 && rv30m < 0.65 && vz > 0) pushExec('i_exec_q5_lowvol');
    if (tier.q <= 2 && gapPct > 0.8) pushExec('i_avoid_gap_up');
    if (tier.q <= 2 && hasP10 && p1Close1h < -0.3) pushExec('i_avoid_p1_dump');
    if (tier.q <= 2 && vsDir15m < -0.25) pushExec('i_avoid_vs_bear');
    if (tier.q <= 2 && ctx.dMaAlign < 0) pushExec('i_avoid_q1_bear');

    var cmap = {};
    (mod.combos || []).forEach(function (x) { cmap[x.k] = x; });
    if (gapFail > 0 && e921 > 0 && cmap.i_gap_reclaim) hitCombos.push(Object.assign({ bull: true }, cmap.i_gap_reclaim));
    if (pdhPdl > 0 && vz > 0.3 && e921 > 0 && cmap.i_pdh_brk) hitCombos.push(Object.assign({ bull: true }, cmap.i_pdh_brk));
    if (orbTrap > 0 && vz > 0 && cmap.i_bear_trap) hitCombos.push(Object.assign({ bull: true }, cmap.i_bear_trap));
    if (erSigned > 0.35 && vz > 0.5 && r5v > 60 && cmap.i_trend_mom) hitCombos.push(Object.assign({ bull: true }, cmap.i_trend_mom));
    if (gapFail < 0 && cmap.i_gap_crap) hitCombos.push(Object.assign({ bull: false }, cmap.i_gap_crap));
    if (ctx.dMaAlign < 0 && vz < -0.3 && cmap.i_daily_bear_res) hitCombos.push(Object.assign({ bull: false }, cmap.i_daily_bear_res));
    if (pdhPdl < 0 && vz < -0.5 && erSigned < -0.3 && cmap.i_pdl_brk) hitCombos.push(Object.assign({ bull: false }, cmap.i_pdl_brk));
    if (vz < -1.8 && rngAdr > 0.9 && cmap.i_ext_wash) hitCombos.push(Object.assign({ bull: false }, cmap.i_ext_wash));

    var atr5v = atr5[lim] || (px * 0.004);
    var actualToClose = (lim < n - 1) ? ((c[n - 1] / px - 1) * 100) : null;
    var actual60m = (lim < n - 1) ? ((c[Math.min(n - 1, lim + 12)] / px - 1) * 100) : null;
    var pMedCut = mod.p_med_is || mod.p_med_oos || 0.44;

    return {
      lim: lim, px: px, vw: vw0, vz: vz, vwSlope: vwSlope, gapPct: gapPct,
      orbHi: orbHi, orbLo: orbLo, rvol: rvol, erSigned: erSigned, rngAdr: rngAdr,
      pdh: ctx.pdh, pdl: ctx.pdl, atr5: atr5v,
      stopLong: +(px - 1.5 * atr5v).toFixed(3),
      stopShort: +(px + 1.5 * atr5v).toFixed(3),
      series: { vwap: vwap, up1: up1, dn1: dn1, up2: up2, dn2: dn2, e9: e9, e21: e21, rsi5: rsi5 },
      rawProbC: rawProbC, calProbC: calProbC, calExpC: calExpC,
      calProb60: calProb60, exp60: exp60,
      ofi5m: ofi5m, rv30m: rv30m, vwAbove: vwAbove, vwapPrem: vwapPrem,
      mktKey: mkIKey, mktOosIc: bmI.oos_ic || mod.oos_ic, hasMktBench: !!mktBench,
      mtfKey: (ctx.dMaAlign > 0 || ctx.dRsi >= 52) ? (rawProbC >= pMedCut ? 'bull_pullback' : 'bull_extended') : (rawProbC >= pMedCut ? 'bear_rebound' : 'bear_distrib'),
      tier: tier, contribs: contribs, hitCombos: hitCombos,
      actualToClose: actualToClose, actual60m: actual60m
    };
  }

  /* ==================== 4. RENDERING: CHARTS + SIGNAL PANELS ==================== */
  function renderWatchlist() {
    var curCode = state.sym ? state.sym.code : '';
    document.getElementById('wlRow').innerHTML =
      '<span class="ctrl-lbl">快捷自选：</span>' +
      state.watchlist.map(function (c) {
        var it = state.dailyIndex && state.dailyIndex.items && state.dailyIndex.items.find(function (x) { return x.c === c; });
        var lbl = it ? (c + ' ' + it.n.slice(0, 4)) : c;
        return '<button type="button" class="wl-chip' + (c === curCode ? ' on' : '') + '" data-wl="' + c + '">' + lbl + '</button>';
      }).join('');
    document.querySelectorAll('#wlRow .wl-chip').forEach(function (b) {
      b.onclick = function () { loadTicker(b.getAttribute('data-wl')); };
    });
    var starBtn = document.getElementById('btnStar');
    var inWl = curCode && state.watchlist.indexOf(curCode) !== -1;
    starBtn.textContent = inWl ? '★ 已收藏' : '☆ 收藏自选';
    starBtn.classList.toggle('on', !!inWl);
  }

  function renderResonanceBanner() {
    var sym = state.sym, q = state.quote, dE = state.lastDailyEval, iE = state.lastIntraEval;
    if (!sym) return;
    var ud = upDownColors();
    var isDailyHist = !!(dE && dE.isHist && state.dailyBars && isFinite(dE.lim));
    var isHybridHist = !!(isDailyHist && dE.hasMatchedIntra && iE && state.intraSess && state.intraSess.d === dE.t0Date);
    var px, pc, chgPct, srcTxt;
    var isIntraHist = !isDailyHist && !!(iE && state.intraSess && isFinite(iE.lim) && iE.lim < state.intraSess.t.length - 1);
    if (isHybridHist) {
      px = iE.px;
      pc = (state.intraSess.pc > 0) ? state.intraSess.pc : ((dE.lim > 0 && state.dailyBars.c[dE.lim - 1] > 0) ? state.dailyBars.c[dE.lim - 1] : px);
      chgPct = pc > 0 ? ((px / pc - 1) * 100) : 0;
      srcTxt = '⏪ 历史日K+日内混合回放 · ' + dE.t0Date + ' ' + (state.intraSess.t[iE.lim] || '') + '（近5日分时已同步）';
    } else if (isDailyHist) {
      var limH = dE.lim;
      px = state.dailyBars.c[limH];
      pc = (limH > 0 && state.dailyBars.c[limH - 1] > 0) ? state.dailyBars.c[limH - 1] : px;
      chgPct = pc > 0 ? ((px / pc - 1) * 100) : 0;
      srcTxt = '⏪ 历史日K回放 · 截点 ' + (dE.t0Date || '') + '（超出近5日混合窗口，已屏蔽今日日内）';
    } else if (isIntraHist) {
      px = iE.px;
      pc = (state.intraSess && state.intraSess.pc > 0) ? state.intraSess.pc : px;
      chgPct = pc > 0 ? ((px / pc - 1) * 100) : 0;
      srcTxt = '⏪ 盘中分时回放 · 截点 ' + (state.intraSess.t[iE.lim] || '') + '（已屏蔽后续实盘价）';
    } else {
      px = (q && q.px) || (iE && iE.px) || (dE && dE.px);
      pc = (q && q.pc) || (state.intraSess && state.intraSess.pc) || (state.dailyBars && state.dailyBars.c.length >= 2 ? state.dailyBars.c[state.dailyBars.c.length - 2] : px);
      chgPct = (q && isFinite(q.chgPct)) ? q.chgPct : (pc > 0 ? ((px / pc - 1) * 100) : 0);
      srcTxt = (q ? '实盘报价 · ' : '') + (state.intraSess ? state.intraSess.source : (state.dailyBars ? state.dailyBars.source : ''));
    }

    document.getElementById('qName').textContent = (q && q.name ? q.name : sym.name) + ' (' + sym.code + ' · ' + sym.mkt + ')';
    document.getElementById('qPx').textContent = px ? px.toFixed(px >= 100 ? 2 : 3) : '—';
    var chgEl = document.getElementById('qChg');
    chgEl.textContent = fmtSgn(chgPct, 2, '%');
    chgEl.style.color = chgPct >= 0 ? ud.up : ud.dn;
    document.getElementById('qSrc').textContent = srcTxt;

    var dDir = dE ? dE.tier.dir : 0;
    var iDir = iE ? iE.tier.dir : 0;
    var ban = document.getElementById('resBanner');
    var tag = document.getElementById('resTag');
    var adv = document.getElementById('resAdvice');

    var bCls = 'neut', tTxt = '⏸ 多周期中性观望', aTxt = '';
    if (isDailyHist && !isHybridHist) {
      var topTag = (dE.hitCombos && dE.hitCombos.length) ? (' · 触发「' + dE.hitCombos[0].name + '」') : '';
      if (dDir > 0) {
        bCls = 'bull'; tTxt = '📈 历史日K回放：' + dE.tier.label + '（纯日线 20D v7.0 评估）';
        aTxt = '<b>截点 ' + dE.t0Date + ' 纯日K状态（零未来泄露）</b>：日 K 20D 胜率 <b>' + dE.calProb.toFixed(1) + '%</b>（期望 ' + fmtSgn(dE.expRet, 2, '%') + '，扣成本净期望 ' + fmtSgn(dE.netRet, 2, '%') + '）' + topTag + '。波段防守 2×ATR <b>' + dE.stopLong.toFixed(2) + '</b>，3×ATR 目标 <b>' + dE.targetLong.toFixed(2) + '</b>。';
      } else if (dDir < 0) {
        bCls = 'bear'; tTxt = '📉 历史日K回放：' + dE.tier.label + '（纯日线 20D v7.0 评估）';
        aTxt = '<b>截点 ' + dE.t0Date + ' 纯日K状态（零未来泄露）</b>：日 K 20D 胜率仅 <b>' + dE.calProb.toFixed(1) + '%</b>（期望 ' + fmtSgn(dE.expRet, 2, '%') + '）' + topTag + '。历史时点结构偏弱，宜严控仓位或回避追高。';
      } else {
        bCls = 'neut'; tTxt = '⏸ 历史日K回放：' + dE.tier.label + '（纯日线 20D v7.0 评估）';
        aTxt = '<b>截点 ' + dE.t0Date + ' 纯日K状态（零未来泄露）</b>：日 K 20D 胜率 <b>' + dE.calProb.toFixed(1) + '%</b>（期望 ' + fmtSgn(dE.expRet, 2, '%') + '）' + topTag + '。处于中性分档，等待更明确方向共振或沿 2×ATR（<b>' + dE.stopLong.toFixed(2) + '</b>）持仓观察。';
      }
    } else if (dDir > 0 && iDir > 0) {
      bCls = 'bull'; tTxt = '🔥 黄金买点共振（日K 20D 多 × 日内承接执行窗）';
      aTxt = '<b>顺大势 + 好买点</b>：日 K 20D 胜率 <b>' + dE.calProb.toFixed(1) + '%</b>（扣成本净期望 ' + fmtSgn(dE.netRet, 2, '%') + '），日内执行模型处于顺势承接区（至收盘胜率 <b>' + iE.calProbC.toFixed(1) + '%</b>）。策略建议：围绕 VWAP（' + iE.vw.toFixed(2) + '）分批顺势介入降低滑点，日内防守 <b>' + iE.stopLong.toFixed(2) + '</b>，波段防守 2×ATR <b>' + dE.stopLong.toFixed(2) + '</b>。';
    } else if (dDir < 0 && iDir < 0) {
      bCls = 'bear'; tTxt = '❄️ 双空高危共振（日K 20D 弱 × 日内派发/高开回吐）';
      aTxt = '<b>高危共振警示</b>：日 K 20D 结构偏弱（<b>' + dE.calProb.toFixed(1) + '%</b>），且日内处于高开回落或派发压制区（收涨概率仅 <b>' + iE.calProbC.toFixed(1) + '%</b>）。严禁抄底追涨，持仓宜逢反抽 VWAP（' + iE.vw.toFixed(2) + '）减仓或严守止损。';
    } else if (dDir > 0 && iDir < 0) {
      bCls = 'div'; tTxt = '⚖️ 日强但日内买点不佳（勿追高 · 等回踩）';
      aTxt = '中期 20D 结构占优（胜率 <b>' + dE.calProb.toFixed(1) + '%</b>），但当前日内处于高开回吐或偏弱压制区（至收盘胜率仅 <b>' + iE.calProbC.toFixed(1) + '%</b>，v7.0 实证盘中盲目追高滑点损耗显著）。<b>买方执行纪律</b>：切忌盘中追高，耐心等回踩 VWAP（' + iE.vw.toFixed(2) + '）或次日再低吸。';
    } else if (dDir < 0 && iDir > 0) {
      bCls = 'div'; tTxt = '⚖️ 日弱但日内超卖修复（仅轻仓短线反抽）';
      aTxt = '日内具备超卖均值回归弹性（至收盘胜率 <b>' + iE.calProbC.toFixed(1) + '%</b>），但日 K 20D 中期结构仍弱（<b>' + dE.calProb.toFixed(1) + '%</b>）。定性为<b>短线 T+0/日内反抽博弈</b>，不宜重仓恋战过夜，触及日线阻力或 VWAP 上沿即止盈。';
    } else if (dDir > 0 && iDir === 0) {
      bCls = 'bull'; tTxt = '📈 日K中期偏多 · 日内中性整固（顺势低吸）';
      aTxt = '<b>日线趋势占优</b>：日 K 20D 胜率 <b>' + dE.calProb.toFixed(1) + '%</b>（' + dE.tier.label + '），日内分时处于中性区间（<b>' + (iE ? iE.calProbC.toFixed(1) + '%' : '—') + '</b>）。策略建议：以日线趋势为主导，可在 VWAP（' + (iE ? iE.vw.toFixed(2) : dE.px.toFixed(2)) + '）附近分批顺势布局，波段防守 2×ATR <b>' + dE.stopLong.toFixed(2) + '</b>。';
    } else if (dDir < 0 && iDir === 0) {
      bCls = 'bear'; tTxt = '📉 日K中期偏弱 · 日内中性（谨慎防守）';
      aTxt = '日 K 20D 结构偏弱（<b>' + dE.calProb.toFixed(1) + '%</b>，' + dE.tier.label + '），日内分时中性（<b>' + (iE ? iE.calProbC.toFixed(1) + '%' : '—') + '</b>）。建议以防守为主，不主动开多，反弹遇阻优先减仓。';
    } else if (dDir === 0 && iDir > 0) {
      bCls = 'div'; tTxt = '⚡ 日K中性 · 日内短线偏多（轻仓快进快出）';
      aTxt = '日 K 20D 处于中性区间（<b>' + (dE ? dE.calProb.toFixed(1) + '%' : '—') + '</b>），但日内微观资金占优（至收盘胜率 <b>' + iE.calProbC.toFixed(1) + '%</b>）。适合轻仓日内 T+0 博弈，不建议放大波段仓位。';
    } else if (dDir === 0 && iDir < 0) {
      bCls = 'div'; tTxt = '⚠️ 日K中性 · 日内偏弱承压（暂缓介入）';
      aTxt = '日 K 20D 中性（<b>' + (dE ? dE.calProb.toFixed(1) + '%' : '—') + '</b>），但日内处于派发或弱势压制（至收盘胜率仅 <b>' + iE.calProbC.toFixed(1) + '%</b>）。建议暂缓介入，待盘中企稳重回 VWAP 上方再评估。';
    } else {
      bCls = 'neut'; tTxt = '⏸ 多周期中性震荡（无显著统计优势）';
      aTxt = '日 K 20D（<b>' + (dE ? dE.calProb.toFixed(1) + '%' : '—') + '</b>）与日内分时（<b>' + (iE ? iE.calProbC.toFixed(1) + '%' : '—') + '</b>）均处于中性区间。严格 OOS 纪律建议：<b>空仓观望或维持原仓</b>，等待有效突破 ORB-30m / 昨高昨低或日线出现超卖共振/主升突破再出手。';
    }
    ban.className = 'res-banner ' + bCls;
    tag.className = 'res-tag ' + bCls;
    tag.textContent = isHybridHist ? ('⏪ [' + dE.t0Date + ' 混合回放] ' + tTxt) : tTxt;
    adv.innerHTML = aTxt;
    renderDataFreshnessBar();
  }

  function renderDataFreshnessBar() {
    var el = document.getElementById('dataFreshBar');
    if (!el || !state.sym) return;
    var mk = state.sym.mkt || 'US';
    var dm = state.models && state.models.daily_20d;
    var dLast = (state.dailyBars && state.dailyBars.d && state.dailyBars.d.length) ? state.dailyBars.d[state.dailyBars.d.length - 1] : '—';
    var bs = getEffectiveBenchSeries(dm, mk);
    var bLast = (bs && bs.d && bs.d.length) ? bs.d[bs.d.length - 1] : '—';
    var bTag = (state.liveBenchDaily[mk] && state.liveBenchDaily[mk].extended) ? (bLast + ' (实时' + state.liveBenchDaily[mk].liveSym + '续接)') : bLast;
    var iLast = state.intraSess ? ((state.intraSess.d || '') + ' ' + (state.intraSess.t[state.intraSess.t.length - 1] || '')) : '—';
    var aLast = (state.analogueMeta && state.analogueMeta.dates && state.analogueMeta.dates.length) ? state.analogueMeta.dates[state.analogueMeta.dates.length - 1] : '5Y BBG/YF v3.0';
    el.innerHTML =
      '<span style="font-weight:700;color:var(--ink2)">🕒 数据对齐核验：</span>' +
      '<span>日K截至 <b>' + dLast + '</b></span> · ' +
      '<span>' + mk + ' 基准截至 <b>' + bTag + '</b></span> · ' +
      '<span>分时 <b>' + iLast + '</b></span> · ' +
      '<span>模型 <b>v' + (state.models && state.models.schema_version || '7.0.0') + '</b></span> · ' +
      '<span>相似库截至 <b>' + aLast + '</b></span>';
  }

  function sliceDailyBars(bars, endIdx) {
    if (!bars) return null;
    var k = clamp(endIdx, 0, bars.c.length - 1) + 1;
    return {
      source: bars.source, name: bars.name,
      d: bars.d.slice(0, k), o: bars.o.slice(0, k), h: bars.h.slice(0, k),
      l: bars.l.slice(0, k), c: bars.c.slice(0, k), v: bars.v.slice(0, k)
    };
  }

  function renderDailyChart() {
    var bars = state.dailyBars, dE = state.lastDailyEval;
    if (!bars || !dE) return;
    var ch = getChart('chartDaily');
    if (!ch) return;
    var n = bars.c.length;
    var lim = clamp(state.dailyScrubIdx === null ? (n - 1) : state.dailyScrubIdx, Math.min(65, n - 1), n - 1);
    var isHist = lim < n - 1;
    var fwdEnd = isHist ? Math.min(n - 1, lim + 20) : lim;
    var drawTo = (isHist && state.showDailyVerify) ? fwdEnd : lim;
    var st = Math.max(0, lim - 119);
    var dts = bars.d.slice(st, drawTo + 1), o = bars.o.slice(st, drawTo + 1), h = bars.h.slice(st, drawTo + 1), l = bars.l.slice(st, drawTo + 1), c = bars.c.slice(st, drawTo + 1), v = bars.v.slice(st, drawTo + 1);
    var padN = Math.max(0, drawTo - lim);
    var anaRes = (state.analogueOpen && state.lastAnalogues && state.lastAnalogues.top5 && state.lastAnalogues.top5.length && state.lastAnalogues.t0Date === bars.d[lim]) ? state.lastAnalogues : null;
    var extraProj = anaRes ? Math.max(0, 20 - padN) : 0;
    if (extraProj > 0) {
      for (var ep = 1; ep <= extraProj; ep++) dts.push('T+' + (padN + ep));
    }
    var totalPad = padN + extraProj;
    function padNull(arr) {
      var sl = arr.slice(st);
      if (totalPad > 0) sl = sl.concat(new Array(totalPad).fill(null));
      return sl;
    }
    var m5 = padNull(dE.ma5), m20 = padNull(dE.ma20), m60 = padNull(dE.ma60);
    var bUp = padNull(dE.boll.up), bDn = padNull(dE.boll.dn);
    var dif = padNull(dE.macd.dif), dea = padNull(dE.macd.dea), hist = padNull(dE.macd.hist);
    var rsi = padNull(dE.rsi);
    var limRel = lim - st;

    var dark = isDark(), ud = chartUpDown();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var pr = state.dailyPrefs;

    var ohlc = c.map(function (_, k) { return [o[k], c[k], l[k], h[k]]; });
    var vBars = v.map(function (val, k) { return { value: val, itemStyle: { color: c[k] >= o[k] ? ud.up : ud.dn, opacity: 0.72, borderRadius: [2, 2, 0, 0] } }; });
    if (extraProj > 0) {
      for (var ep2 = 0; ep2 < extraProj; ep2++) { ohlc.push('-'); vBars.push(null); }
    }

    var panels = ['main', 'vol'];
    if (pr.macd) panels.push('macd');
    if (pr.rsi) panels.push('rsi');
    var grids = [], xAxes = [], yAxes = [], xAll = [];
    if (panels.length === 4) {
      grids = [
        { left: 56, right: 20, top: 30, height: '46%' },
        { left: 56, right: 20, top: '54%', height: '12%' },
        { left: 56, right: 20, top: '70%', height: '11%' },
        { left: 56, right: 20, top: '85%', height: '11%' }
      ];
    } else if (panels.length === 3) {
      grids = [
        { left: 56, right: 20, top: 30, height: '55%' },
        { left: 56, right: 20, top: '64%', height: '14%' },
        { left: 56, right: 20, top: '82%', height: '14%' }
      ];
    } else {
      grids = [
        { left: 56, right: 20, top: 30, height: '67%' },
        { left: 56, right: 20, top: '76%', height: '19%' }
      ];
    }
    panels.forEach(function (pn, idx) {
      xAll.push(idx);
      xAxes.push({ type: 'category', gridIndex: idx, data: dts, axisLabel: { show: idx === panels.length - 1, color: ink, fontSize: 10 }, axisLine: { lineStyle: { color: split } } });
      if (pn === 'main') yAxes.push({ type: 'value', gridIndex: idx, scale: true, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } });
      else if (pn === 'vol') yAxes.push({ type: 'value', gridIndex: idx, splitNumber: 2, axisLabel: { color: ink, fontSize: 9.5, formatter: fmtVol }, splitLine: { lineStyle: { color: split } } });
      else if (pn === 'macd') yAxes.push({ type: 'value', gridIndex: idx, splitNumber: 2, axisLabel: { color: ink, fontSize: 9.5 }, splitLine: { lineStyle: { color: split } } });
      else yAxes.push({ type: 'value', gridIndex: idx, min: 0, max: 100, interval: 35, axisLabel: { color: ink, fontSize: 9.5 }, splitLine: { lineStyle: { color: split } } });
    });

    var ml = [];
    if (pr.stop) {
      ml.push({ yAxis: dE.stopLong, lineStyle: { type: 'dashed', color: '#dc2626', width: 1.2 }, label: { show: true, position: 'insideEndBottom', formatter: '2×ATR止损 ' + dE.stopLong.toFixed(2), color: '#dc2626', fontSize: 10 } });
      ml.push({ yAxis: dE.targetLong, lineStyle: { type: 'dotted', color: '#12874a', width: 1.1 }, label: { show: true, position: 'insideEndTop', formatter: '3×ATR目标 ' + dE.targetLong.toFixed(2), color: '#12874a', fontSize: 10 } });
    }
    var maD = [];
    if (isHist) {
      ml.push({ xAxis: limRel, lineStyle: { type: 'dashed', color: '#2b5f8a', width: 1.5 }, label: { show: true, position: 'insideStartTop', formatter: 'T0 ' + bars.d[lim], color: '#2b5f8a', fontSize: 10, fontWeight: 700 } });
      if (state.showDailyVerify && drawTo > lim) {
        var fwdR = dE.actualFwdRet || 0;
        maD.push([{ xAxis: limRel, itemStyle: { color: fwdR >= 0 ? 'rgba(18,135,74,0.08)' : 'rgba(200,50,43,0.08)' } }, { xAxis: dts.length - 1 }]);
      }
    }

    var series = [
      { name: '日K', type: 'candlestick', xAxisIndex: 0, yAxisIndex: 0, data: ohlc, itemStyle: { color: ud.up, color0: ud.dn, borderColor: ud.up, borderColor0: ud.dn, borderWidth: 1.1 }, markLine: ml.length ? { silent: true, symbol: 'none', data: ml } : undefined, markArea: maD.length ? { silent: true, data: maD } : undefined },
      { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vBars, barMaxWidth: 10 }
    ];
    if (pr.ma) {
      series.push({ name: 'MA5', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: m5, showSymbol: false, lineStyle: { width: 1.3, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } });
      series.push({ name: 'MA20', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: m20, showSymbol: false, lineStyle: { width: 1.8, color: '#6366f1' }, itemStyle: { color: '#6366f1' } });
      series.push({ name: 'MA60', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: m60, showSymbol: false, lineStyle: { width: 1.5, type: 'dashed', color: '#0284c7' }, itemStyle: { color: '#0284c7' } });
    }
    if (pr.boll) {
      series.push({ name: 'BOLL上轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: bUp, showSymbol: false, lineStyle: { width: 1.1, type: 'dashed', color: '#06b6d4', opacity: 0.78 }, itemStyle: { color: '#06b6d4' } });
      series.push({ name: 'BOLL下轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: bDn, showSymbol: false, lineStyle: { width: 1.1, type: 'dashed', color: '#06b6d4', opacity: 0.78 }, itemStyle: { color: '#06b6d4' } });
    }
    if (pr.macd) {
      var mi = panels.indexOf('macd');
      series.push({ name: 'DIF', type: 'line', xAxisIndex: mi, yAxisIndex: mi, data: dif, showSymbol: false, lineStyle: { width: 1.3, color: '#3b82f6' }, itemStyle: { color: '#3b82f6' } });
      series.push({ name: 'DEA', type: 'line', xAxisIndex: mi, yAxisIndex: mi, data: dea, showSymbol: false, lineStyle: { width: 1.3, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } });
      series.push({ name: 'MACD柱', type: 'bar', xAxisIndex: mi, yAxisIndex: mi, data: hist.map(function (x) { return { value: x, itemStyle: { color: (x || 0) >= 0 ? ud.up : ud.dn, opacity: 0.74, borderRadius: [1.5, 1.5, 0, 0] } }; }) });
    }
    if (pr.rsi) {
      var ri = panels.indexOf('rsi');
      series.push({
        name: 'RSI(14)', type: 'line', xAxisIndex: ri, yAxisIndex: ri, data: rsi, showSymbol: false, lineStyle: { width: 1.5, color: '#8b5cf6' }, itemStyle: { color: '#8b5cf6' },
        areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(139,92,246,0.16)' }, { offset: 1, color: 'rgba(139,92,246,0.01)' }] } },
        markLine: { silent: true, symbol: 'none', label: { show: false }, data: [{ yAxis: 70, lineStyle: { type: 'dashed', color: 'rgba(225,29,72,0.55)', width: 1 } }, { yAxis: 30, lineStyle: { type: 'dashed', color: 'rgba(16,185,129,0.55)', width: 1 } }] }
      });
    }
    // Project Top-5 Historical Analogues + Mean Forecast directly to the right of T0 on Daily K-Line!
    if (anaRes) {
      var anaPal = ['#f59e0b', '#10b981', '#a855f7', '#ec4899', '#06b6d4'];
      var px0 = bars.c[lim];
      var ndP = px0 >= 100 ? 2 : 3;
      if (!isHist) {
        ml.push({ xAxis: limRel, lineStyle: { type: 'dashed', color: '#2563eb', width: 1.5 }, label: { show: true, position: 'insideStartTop', formatter: 'T0 ' + bars.d[lim] + ' · 未来20D延展', color: '#2563eb', fontSize: 10, fontWeight: 700 } });
        maD.push([{ xAxis: limRel, itemStyle: { color: 'rgba(37,99,235,0.055)' } }, { xAxis: Math.min(dts.length - 1, limRel + 20) }]);
        series[0].markLine = { silent: true, symbol: 'none', data: ml };
        series[0].markArea = { silent: true, data: maD };
      }
      var avgProj = new Array(dts.length).fill(null);
      avgProj[limRel] = +px0.toFixed(ndP);
      anaRes.top5.forEach(function (it, idxA) {
        var lineData = new Array(dts.length).fill(null);
        lineData[limRel] = +px0.toFixed(ndP);
        for (var fk = 0; fk < 20 && (limRel + 1 + fk) < dts.length; fk++) {
          var rPct = it.fwd20[fk];
          lineData[limRel + 1 + fk] = +(px0 * (1 + rPct / 100)).toFixed(ndP);
        }
        series.push({
          name: '#' + (idxA + 1) + ' ' + it.code + ' ' + it.date.slice(2),
          type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: lineData, showSymbol: false, smooth: 0.15,
          lineStyle: { width: 1.6, color: anaPal[idxA % anaPal.length], opacity: 0.78 },
          itemStyle: { color: anaPal[idxA % anaPal.length] },
          z: 7
        });
      });
      var wCurve = (anaRes.wAvg20 && anaRes.wAvg20.length === 20) ? anaRes.wAvg20 : null;
      for (var ak = 0; ak < 20 && (limRel + 1 + ak) < dts.length; ak++) {
        var avgR;
        if (wCurve) {
          avgR = wCurve[ak];
        } else {
          var smR = 0;
          for (var k5 = 0; k5 < anaRes.top5.length; k5++) smR += anaRes.top5[k5].fwd20[ak];
          avgR = smR / anaRes.top5.length;
        }
        avgProj[limRel + 1 + ak] = +(px0 * (1 + avgR / 100)).toFixed(ndP);
      }
      var nPool = (anaRes.top20 && anaRes.top20.length) ? anaRes.top20.length : anaRes.top5.length;
      var avgName = 'Top-' + nPool + (anaRes.isExcess ? '加权超额推演' : '加权均值推演');
      series.push({
        name: avgName,
        type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: avgProj, showSymbol: false, smooth: 0.15,
        lineStyle: { width: 2.8, type: 'dashed', color: dark ? '#f8fafc' : '#0f172a' },
        itemStyle: { color: dark ? '#f8fafc' : '#0f172a' },
        z: 9
      });
    }

    ch.setOption({
      backgroundColor: 'transparent',
      animationDuration: 240,
      legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 10.5 } },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: grids, xAxis: xAxes, yAxis: yAxes,
      dataZoom: [{ type: 'inside', xAxisIndex: xAll, start: 25, end: 100 }],
      series: series
    }, true);

    document.getElementById('dailyTitle').textContent = isHist ? ('一、历史日 K 回放（T0 截点 ' + bars.d[lim] + (state.showDailyVerify && drawTo > lim ? (' · 对照至 ' + bars.d[drawTo]) : '') + ' · ' + bars.source + '）') : ('一、实时日 K 线走势（截至 ' + bars.d[lim] + ' · ' + bars.source + '）');
  }

  function renderFactorBarsHtml(contribs, maxItems) {
    var list = contribs.slice(0, maxItems || 8);
    var ud = upDownColors();
    var maxAbs = Math.max(0.05, Math.max.apply(null, list.map(function (x) { return Math.abs(x.cLog); })));
    return list.map(function (x) {
      var pct = Math.min(48, Math.round(Math.abs(x.cLog) / maxAbs * 48));
      var pos = x.cLog >= 0;
      var col = pos ? ud.up : ud.dn;
      var style = pos ? ('left:50%;width:' + pct + '%;background:' + col) : ('left:' + (50 - pct) + '%;width:' + pct + '%;background:' + col);
      var tag = x.isDaily ? '<span style="font-size:9.5px;color:var(--purple);font-weight:700">[日线]</span> '
        : (x.isIntra ? '<span style="font-size:9.5px;color:#0284c7;font-weight:700">[日内]</span> ' : '');
      var cleanName = String(x.name || '').replace(/【[^】]+】/g, '');
      return '<div class="fc-row">' +
        '<span class="fc-name" title="' + (x.name || '') + (x.desc ? (' — ' + x.desc) : '') + '">' + tag + cleanName + '</span>' +
        '<div class="fc-bar-wrap"><i class="fc-mid"></i><div class="fc-fill" style="' + style + '"></div></div>' +
        '<span class="fc-val" style="color:' + col + '">' + x.raw + '</span>' +
      '</div>';
    }).join('');
  }

  function renderDailySignalPanel() {
    var dE = state.lastDailyEval, mod = state.models && state.models.daily_20d;
    var el = document.getElementById('dailySignalPanel');
    if (!dE || !mod) { el.innerHTML = '日 K 数据不足（需至少 65 个交易日）'; return; }
    var b = dE.tier.bin, ud = upDownColors();
    var combosHtml = dE.hitCombos.length
      ? dE.hitCombos.map(function (c) {
          if (c.isRegimeGuard) {
            return '<div class="combo-chip hit-bear">' +
              '<span><b>' + c.name + '</b>' + (c.rule ? ('（' + c.rule + '）') : '') + '</span>' +
              '<span style="font-weight:700">' + (c.desc || '体制风控提示') + '</span>' +
            '</div>';
          }
          var cls = c.sniper ? (c.bull ? 'sniper-bull' : 'sniper-bear') : (c.bull ? 'hit-bull' : 'hit-bear');
          var lblW = c.isShortWin ? 'OOS防追高/下跌胜率 ' : 'OOS实证胜率 ';
          var ico = c.sniper ? (c.bull ? '🎯 ' : '🚨 ') : (c.bull ? '🟢 ' : '🔴 ');
          var netTxt = isFinite(c.net_oos) ? (c.bull ? (' · 扣费净益 ' + fmtSgn(c.net_oos, 2, '%')) : (' · 相对避损 ' + fmtSgn(c.net_oos, 2, '%'))) : '';
          var statTxt = isFinite(c.win_oos)
            ? (lblW + c.win_oos + '% · 均益 ' + fmtSgn(c.avg_oos, 2, '%') + netTxt + (c.n_oos ? (' (n=' + c.n_oos + ')') : ''))
            : (c.desc || '');
          return '<div class="combo-chip ' + cls + '">' +
            '<span><b>' + ico + c.name + '</b>' + (c.rule ? ('（' + c.rule + '）') : '') + '</span>' +
            '<span style="font-weight:800">' + statTxt + '</span>' +
          '</div>';
        }).join('')
      : '<div class="combo-chip">当前未命中极端规则标签，以 v7.0 纯日线 1,496 股 24F 市场体制专精模型（IS锁定分市场分位，OOS IC ' + fmtSgn(mod.oos_ic, 4, '') + '）校准概率为准。</div>';

    var ma20Last = dE.ma20[dE.ma20.length - 1];
    var bUpLast = dE.boll.up[dE.boll.up.length - 1];
    var bDnLast = dE.boll.dn[dE.boll.dn.length - 1];

    var verifyBanner = '';
    if (dE.isHist && state.showDailyVerify && dE.actualFwdRet !== null && dE.actualFwdDays > 0) {
      var vCol = dE.actualFwdRet >= 0 ? ud.up : ud.dn;
      var hitTxt = dE.tier.dir === 0 ? '⏸ 中性观望（无方向押注）' : (((dE.tier.dir > 0 && dE.actualFwdRet > 0) || (dE.tier.dir < 0 && dE.actualFwdRet < 0)) ? '✅ 方向一致' : '⚠️ 方向偏离');
      var exTxt = (dE.actualExcessFwdRet !== null && isFinite(dE.actualExcessFwdRet))
        ? (' · 同期' + dE.mktKey + '基准 ' + fmtSgn(dE.actualBenchFwdRet, 2, '%') + ' → 真实超额Alpha <b style="color:' + (dE.actualExcessFwdRet >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(dE.actualExcessFwdRet, 2, '%') + '</b>')
        : '';
      verifyBanner = '<div class="combo-chip ' + (dE.actualFwdRet >= 0 ? 'hit-bull' : 'hit-bear') + '" style="margin-bottom:8px">' +
        '<span><b>🔎 事后真实走势对照</b>（T0 ' + dE.t0Date + ' → T+' + dE.actualFwdDays + 'D ' + dE.fwdDate + '）</span>' +
        '<span style="font-weight:800;color:' + vCol + '">绝对涨跌 ' + fmtSgn(dE.actualFwdRet, 2, '%') + exTxt + ' · ' + hitTxt + '</span>' +
      '</div>';
    }
    el.innerHTML =
      verifyBanner +
      '<div class="sig-top">' +
        '<span class="tier-badge ' + dE.tier.cls + '">日K 未来 20D [' + dE.mktKey + ']：' + dE.tier.label + '</span>' +
        dE.hitCombos.filter(function (c) { return c.sniper; }).map(function (c) {
          return '<span class="sniper-badge ' + (c.bull ? 'bull' : 'bear') + '">' + (c.bull ? '🎯 ' : '🚨 ') + c.name + ' · OOS ' + c.win_oos + '% (n=' + c.n_oos + ')</span>';
        }).join('') +
        '<div class="prob-kpis">' +
          '<div class="pk"><div class="pkl">校准 20D 上涨概率</div><div class="pkv" style="color:' + (dE.calProb >= 52 ? ud.up : (dE.calProb <= 47 ? ud.dn : 'var(--ink)')) + '">' + dE.calProb.toFixed(1) + '%</div></div>' +
          '<div class="pk"><div class="pkl">20D 期望 / 扣费净益</div><div class="pkv">' + fmtSgn(dE.expRet, 2, '%') + ' <span style="font-size:11px;color:var(--ink3)">(净' + fmtSgn(dE.netRet, 2, '%') + ')</span></div></div>' +
          '<div class="pk"><div class="pkl">同市场同档 OOS 胜率</div><div class="pkv">' + (b ? (b.win + '% (n=' + b.n + ')') : '—') + '</div></div>' +
          '<div class="pk"><div class="pkl">' + dE.mktKey + ' OOS 基准 / 成本</div><div class="pkv" style="color:var(--ink3)">' + dE.mktBaseWin + '% · ' + (dE.rtCost * 100).toFixed(0) + 'bps</div></div>' +
        '</div>' +
      '</div>' +
      '<div class="sig-grid">' +
        '<div class="sig-box">' +
          '<h4><span>📐 日 K 20D v7.0 纯日线 24F 归因（右侧=看多 / 左侧=风控压制）</span><span style="font-size:10.5px;color:var(--ink3);font-weight:500">' + dE.mktKey + ' IC ' + fmtSgn(dE.mktOosIc, 4, '') + ' · 全池 ' + fmtSgn(mod.oos_ic, 4, '') + '</span></h4>' +
          renderFactorBarsHtml(dE.contribs, 8) +
        '</div>' +
        '<div class="sig-box">' +
          '<h4><span>🎯 命中经典日 K 组合 &amp; 20D 风控交易计划</span></h4>' +
          combosHtml +
          '<div class="plan-grid">' +
            '<div class="plan-cell"><div class="pl">2×ATR(14) 止损参考</div><div class="pv" style="color:#c8322b">' + dE.stopLong.toFixed(2) + '</div><div class="ps">日波动 ATR=' + dE.atrPct.toFixed(2) + '%</div></div>' +
            '<div class="plan-cell"><div class="pl">3×ATR(14) 1.5R 目标</div><div class="pv" style="color:#12874a">' + dE.targetLong.toFixed(2) + '</div><div class="ps">盈亏比 1.5 : 1</div></div>' +
            '<div class="plan-cell"><div class="pl">关键支撑 (MA20 / 下轨)</div><div class="pv">' + (ma20Last ? ma20Last.toFixed(2) : '—') + ' / ' + (bDnLast ? bDnLast.toFixed(2) : '—') + '</div><div class="ps">MA20乖离 ' + fmtSgn(dE.bias20, 1, '%') + '</div></div>' +
            '<div class="plan-cell"><div class="pl">关键阻力 / 1/ATR% 建议仓位</div><div class="pv">' + (bUpLast ? bUpLast.toFixed(2) : '—') + ' · ' + Math.round(clamp(12 / Math.max(1.2, dE.atrPct), 2, 10)) + '%仓</div><div class="ps">反波动配仓 · RSI(14)=' + dE.rsiV.toFixed(1) + '</div></div>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function renderIntradayChart() {
    var sess = state.intraSess, iE = state.lastIntraEval;
    if (!sess || !iE) return;
    var ch = getChart('chartIntraday');
    if (!ch) return;

    var n = sess.t.length;
    var lim = iE.lim;
    var drawTo = (lim < n - 1 && state.showVerify) ? (n - 1) : lim;
    var pc = sess.pc;
    var dark = isDark(), ud = chartUpDown();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var pr = state.intraPrefs;
    var s = iE.series;

    var linePx = new Array(n).fill(null), ohlc = new Array(n).fill('-'), vBars = new Array(n).fill(null);
    var vwap = new Array(n).fill(null), up1 = new Array(n).fill(null), dn1 = new Array(n).fill(null), up2 = new Array(n).fill(null), dn2 = new Array(n).fill(null), rsi = new Array(n).fill(null);
    var minP = pc, maxP = pc;
    for (var i = 0; i <= drawTo; i++) {
      linePx[i] = sess.c[i];
      ohlc[i] = [sess.o[i], sess.c[i], sess.l[i], sess.h[i]];
      vBars[i] = { value: sess.v[i], itemStyle: { color: sess.c[i] >= sess.o[i] ? ud.up : ud.dn, opacity: i > lim ? 0.42 : 0.85 } };
      vwap[i] = s.vwap[i]; up1[i] = s.up1[i]; dn1[i] = s.dn1[i]; up2[i] = s.up2[i]; dn2[i] = s.dn2[i]; rsi[i] = s.rsi5[i];
      if (sess.l[i] < minP) minP = sess.l[i];
      if (sess.h[i] > maxP) maxP = sess.h[i];
      if (pr.vwap && s.up2[i] !== null) {
        if (s.up2[i] > maxP) maxP = s.up2[i];
        if (s.dn2[i] < minP) minP = s.dn2[i];
      }
    }
    var pad = Math.max((maxP - minP) * 0.08, pc * 0.0025);
    var yMin = +(minP - pad).toFixed(3), yMax = +(maxP + pad).toFixed(3);
    var pctMin = +((yMin / pc - 1) * 100).toFixed(2), pctMax = +((yMax / pc - 1) * 100).toFixed(2);

    var showRsi = pr.rsi;
    var grids = showRsi
      ? [{ left: 58, right: 56, top: 32, height: '52%' }, { left: 58, right: 56, top: '64%', height: '15%' }, { left: 58, right: 56, top: '83%', height: '13%' }]
      : [{ left: 58, right: 56, top: 32, height: '65%' }, { left: 58, right: 56, top: '75%', height: '20%' }];

    var xAxes = [
      { type: 'category', gridIndex: 0, data: sess.t, boundaryGap: state.intraView === 'candle', axisLabel: { show: false }, axisLine: { lineStyle: { color: split } } },
      { type: 'category', gridIndex: 1, data: sess.t, boundaryGap: state.intraView === 'candle', axisLabel: { show: !showRsi, color: ink, fontSize: 10 }, axisLine: { lineStyle: { color: split } } }
    ];
    if (showRsi) xAxes.push({ type: 'category', gridIndex: 2, data: sess.t, boundaryGap: state.intraView === 'candle', axisLabel: { color: ink, fontSize: 10 }, axisLine: { lineStyle: { color: split } } });

    var yAxes = [
      { type: 'value', gridIndex: 0, min: yMin, max: yMax, axisLabel: { color: ink, fontSize: 10.5, formatter: function (x) { return Number(x).toFixed(pc >= 100 ? 1 : 2); } }, splitLine: { lineStyle: { color: split } } },
      { type: 'value', gridIndex: 0, position: 'right', min: pctMin, max: pctMax, axisLabel: { color: ink, fontSize: 10, formatter: function (x) { return (x >= 0 ? '+' : '') + Number(x).toFixed(1) + '%'; } }, splitLine: { show: false } },
      { type: 'value', gridIndex: 1, splitNumber: 2, axisLabel: { color: ink, fontSize: 9.5, formatter: fmtVol }, splitLine: { lineStyle: { color: split } } }
    ];
    if (showRsi) yAxes.push({ type: 'value', gridIndex: 2, min: 0, max: 100, interval: 35, axisLabel: { color: ink, fontSize: 9.5 }, splitLine: { lineStyle: { color: split } } });

    var ml = [
      { yAxis: pc, lineStyle: { type: 'dashed', color: dark ? '#64748b' : '#94a3b8', width: 1.1 }, label: { show: true, position: 'insideStartTop', formatter: '昨收 0.00%', color: ink, fontSize: 10 } }
    ];
    if (lim < n - 1) {
      ml.push({ xAxis: lim, lineStyle: { type: 'dashed', color: '#2563eb', width: 1.5 }, label: { show: true, position: 'insideEndTop', formatter: '回放点 ' + sess.t[lim], color: '#2563eb', fontWeight: 'bold', fontSize: 10 } });
    }
    if (pr.orb) {
      ml.push({ yAxis: iE.orbHi, lineStyle: { type: 'dotted', color: '#0d9488', width: 1.2 }, label: { show: true, position: 'insideEndTop', formatter: 'ORB高 ' + iE.orbHi.toFixed(2), color: '#0d9488', fontSize: 9.5 } });
      ml.push({ yAxis: iE.orbLo, lineStyle: { type: 'dotted', color: '#0d9488', width: 1.2 }, label: { show: true, position: 'insideEndBottom', formatter: 'ORB低 ' + iE.orbLo.toFixed(2), color: '#0d9488', fontSize: 9.5 } });
    }

    var ma = [];
    if (lim < n - 1 && state.showVerify) {
      ma.push([{ xAxis: lim, itemStyle: { color: (iE.actualToClose || 0) >= 0 ? 'rgba(18,135,74,0.08)' : 'rgba(200,50,43,0.08)' } }, { xAxis: n - 1 }]);
    }

    var series = [];
    if (state.intraView === 'candle') {
      series.push({
        name: '5m K线', type: 'candlestick', xAxisIndex: 0, yAxisIndex: 0, data: ohlc,
        itemStyle: { color: ud.up, color0: ud.dn, borderColor: ud.up, borderColor0: ud.dn },
        markLine: { silent: true, symbol: 'none', data: ml },
        markArea: ma.length ? { silent: true, data: ma } : undefined
      });
    } else {
      series.push({
        name: '分时现价', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: linePx, showSymbol: false,
        lineStyle: { width: 2.2, color: dark ? '#60a5fa' : '#2563eb' },
        areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(37,99,235,0.16)' }, { offset: 1, color: 'rgba(37,99,235,0.01)' }] } },
        markLine: { silent: true, symbol: 'none', data: ml },
        markArea: ma.length ? { silent: true, data: ma } : undefined
      });
    }
    if (pr.vwap) {
      series.push({ name: 'VWAP 均价', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: vwap, showSymbol: false, lineStyle: { width: 2.0, color: '#f59e0b' } });
      series.push({ name: 'VWAP ±1σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: up1, showSymbol: false, lineStyle: { width: 1.0, type: 'dashed', color: 'rgba(139,92,246,0.55)' } });
      series.push({ name: 'VWAP -1σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: dn1, showSymbol: false, lineStyle: { width: 1.0, type: 'dashed', color: 'rgba(139,92,246,0.55)' } });
      series.push({ name: 'VWAP ±2σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: up2, showSymbol: false, lineStyle: { width: 1.0, type: 'dotted', color: 'rgba(225,29,72,0.50)' } });
      series.push({ name: 'VWAP -2σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: dn2, showSymbol: false, lineStyle: { width: 1.0, type: 'dotted', color: 'rgba(225,29,72,0.50)' } });
    }
    series.push({ name: '5m 成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 2, data: vBars, barMaxWidth: 8 });
    series.push({ name: 'U型中位量', type: 'line', xAxisIndex: 1, yAxisIndex: 2, data: (sess.u_bar || []).slice(0, n), showSymbol: false, smooth: true, lineStyle: { width: 1.3, type: 'dashed', color: '#d97706' } });
    if (showRsi) {
      series.push({
        name: '5m RSI(14)', type: 'line', xAxisIndex: 2, yAxisIndex: 3, data: rsi, showSymbol: false, lineStyle: { width: 1.5, color: '#7c3aed' },
        markLine: { silent: true, symbol: 'none', label: { show: false }, data: [{ yAxis: 70, lineStyle: { type: 'dashed', color: '#dc2626', width: 1 } }, { yAxis: 30, lineStyle: { type: 'dashed', color: '#059669', width: 1 } }] }
      });
    }

    var leg = [state.intraView === 'candle' ? '5m K线' : '分时现价'];
    if (pr.vwap) leg.push('VWAP 均价', 'VWAP ±1σ', 'VWAP ±2σ');
    leg.push('5m 成交量', 'U型中位量');
    if (showRsi) leg.push('5m RSI(14)');

    ch.setOption({
      backgroundColor: 'transparent',
      animationDuration: 220,
      legend: { top: 0, type: 'scroll', data: leg, textStyle: { color: ink, fontSize: 10.5 } },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: grids, xAxis: xAxes, yAxis: yAxes,
      series: series
    }, true);

    document.getElementById('intraTitle').textContent = '二、实时日内分时走势（' + (sess.d || '最新交易日') + ' · 截点 ' + sess.t[lim] + ' · ' + sess.source + '）';
  }

  function renderIntradaySignalPanel() {
    var iE = state.lastIntraEval, mod = state.models && state.models.intraday;
    var el = document.getElementById('intraSignalPanel');
    if (!iE || !mod) { el.innerHTML = '暂未获取到该标的日内分时数据。'; return; }
    var b = iE.tier.bin, ud = upDownColors();
    var verifyBanner = '';
    if (iE.actualToClose !== null) {
      var hit = (iE.tier.dir > 0 && iE.actualToClose > 0) || (iE.tier.dir < 0 && iE.actualToClose < 0) || (iE.tier.dir === 0 && Math.abs(iE.actualToClose) <= 0.25);
      verifyBanner = '<div class="po-banner ' + (hit ? 'po-good-good' : 'po-good-bad') + '" style="margin-bottom:10px">' +
        '<b>⏱ 盘中回放验证（截点 ' + state.intraSess.t[iE.lim] + ' → 收盘）</b>' +
        '<span>模型当时给出 <b>' + iE.tier.label + '</b>（收涨概率 ' + iE.calProbC.toFixed(1) + '%），事后真实走势：至收盘 <b>' + fmtSgn(iE.actualToClose, 2, '%') + '</b>，+60m <b>' + fmtSgn(iE.actual60m, 2, '%') + '</b>。</span>' +
      '</div>';
    }

    var combosHtml = iE.hitCombos.length
      ? iE.hitCombos.map(function (c) {
          var cls = c.sniper ? (c.bull ? 'sniper-bull' : 'sniper-bear') : (c.bull ? 'hit-bull' : 'hit-bear');
          var lblW = c.isShortWin ? 'OOS防追高/回落 ' : 'OOS收涨 ';
          var ico = c.sniper ? (c.bull ? '⚡ ' : '🛡️ ') : (c.bull ? '🟢 ' : '🔴 ');
          return '<div class="combo-chip ' + cls + '">' +
            '<span><b>' + ico + c.name + '</b>（' + c.rule + '）</span>' +
            '<span style="font-weight:800">' + lblW + c.win_oos + '% · 毛收益 ' + fmtSgn(c.avg_oos, 2, '%') + ' (n=' + c.n_oos + ')</span>' +
          '</div>';
        }).join('')
      : '<div class="combo-chip">当前未命中极端盘中执行/防追高标签，以 v7.0 20维日内+严格D-1日线融合执行模型（OOS IC ' + fmtSgn(mod.oos_ic, 4, '') + '）校准概率为准。</div>';

    var mtfHtml = '';
    if (Array.isArray(mod.mtf_matrix) && mod.mtf_matrix.length) {
      mtfHtml = '<div class="sig-box" style="margin-top:10px">' +
        '<h4><span>🧭 日K × 日内双周期四象限共振矩阵（OOS 实证）</span><span style="font-size:10.5px;color:var(--ink3);font-weight:500">当前高亮为实时命中象限</span></h4>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px">' +
        mod.mtf_matrix.map(function (q) {
          var act = q.k === iE.mtfKey;
          var bd = act ? 'border:1.5px solid #2563eb;background:rgba(37,99,235,0.08);' : 'border:1px solid var(--line);';
          var wc = q.win_oos >= 54 ? '#12874a' : (q.win_oos <= 45 ? '#c8322b' : 'var(--ink)');
          return '<div style="padding:8px 10px;border-radius:8px;' + bd + '">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:700">' +
              '<span>' + (act ? '📍 ' : '') + q.title + '</span>' +
              '<span style="color:' + wc + '">' + q.win_oos + '%</span>' +
            '</div>' +
            '<div style="font-size:10.5px;color:var(--ink3);margin:2px 0 4px">OOS 均收益 ' + fmtSgn(q.avg_oos, 3, '%') + ' · n=' + q.n_oos + '</div>' +
            '<div style="font-size:11px;line-height:1.4;color:var(--ink2)">' + q.advice + '</div>' +
          '</div>';
        }).join('') +
        '</div></div>';
    }
    var regimeTxt = Math.abs(iE.erSigned) >= 0.38 ? (iE.erSigned > 0 ? '单边多头趋势日（顺势）' : '单边空头杀跌日（勿抄底）') : '多空拉锯震荡日（看VWAP/ORB边界）';

    var sciNote = '<div style="font-size:11px;color:var(--ink3);background:var(--panel2);border:1px solid var(--line);border-radius:8px;padding:6px 10px;margin-bottom:8px;line-height:1.5">' +
      '🔬 <b>机构科学定位声明（v7.0 20F 实证 + 真实交易成本约束）</b>：日内 20 维融合模型（新增 15m 放量方向脉冲 + 日内极值防追高）在 60D 真实 5m 盲测（n=' + mod.n_oos + '，' + (mod.n_oos_days || 23) + ' 个交易日）上 OOS IC=' + fmtSgn(mod.oos_ic, 4, '') + '（+60m IC ' + fmtSgn(mod.oos_ic_60m || 0, 4, '') + ' · US ' + fmtSgn(mod.by_market_oos && mod.by_market_oos.US ? mod.by_market_oos.US.ic : 0, 3, '') + ' / HK ' + fmtSgn(mod.by_market_oos && mod.by_market_oos.HK ? mod.by_market_oos.HK.ic : 0, 3, '') + ' / A ' + fmtSgn(mod.by_market_oos && mod.by_market_oos.A ? mod.by_market_oos.A.ic : 0, 3, '') + ' 三地全正且 Q1–Q5 严格单调），<b>但 Q5 至收盘毛收益均值仅约 +0.13%，低于美 20 / A 35 / 港 55bps 双边成本</b>——因此本模块诚实定位为<b>顺势择时降滑点 &amp; 高开防追高执行工具</b>（可节省 15–40bps 盘中冲击成本），不作独立日内高频开仓信号。' +
      '</div>';
    el.innerHTML =
      sciNote +
      verifyBanner +
      '<div class="sig-top">' +
        '<span class="tier-badge ' + iE.tier.cls + '">日内执行状态 [' + iE.mktKey + ']：' + iE.tier.label + '</span>' +
        iE.hitCombos.filter(function (c) { return c.sniper; }).map(function (c) {
          return '<span class="sniper-badge ' + (c.bull ? 'bull' : 'bear') + '">' + (c.bull ? '⚡ ' : '🛡️ ') + c.name + ' · OOS ' + c.win_oos + '% (n=' + c.n_oos + ')</span>';
        }).join('') +
        '<div class="prob-kpis">' +
          '<div class="pk"><div class="pkl">至收盘收涨概率</div><div class="pkv" style="color:' + (iE.calProbC >= 52 ? ud.up : (iE.calProbC <= 45 ? ud.dn : 'var(--ink)')) + '">' + iE.calProbC.toFixed(1) + '%</div></div>' +
          '<div class="pk"><div class="pkl">至收盘毛期望</div><div class="pkv">' + fmtSgn(iE.calExpC, 2, '%') + '</div></div>' +
          '<div class="pk"><div class="pkl">未来 60m 涨概率</div><div class="pkv">' + iE.calProb60.toFixed(1) + '%</div></div>' +
          '<div class="pk"><div class="pkl">' + iE.mktKey + ' 同档 OOS 胜率</div><div class="pkv">' + (b ? (b.win + '% (n=' + b.n + ')') : '—') + '</div></div>' +
        '</div>' +
      '</div>' +
      '<div class="sig-grid">' +
        '<div class="sig-box">' +
          '<h4><span>📐 日内 × 严格 D-1 日线归因（20维全长度，零前视）</span><span style="font-size:10.5px;color:var(--ink3);font-weight:500">' + iE.mktKey + ' IC ' + fmtSgn(iE.mktOosIc, 4, '') + ' · 全池 ' + fmtSgn(mod.oos_ic, 4, '') + '</span></h4>' +
          renderFactorBarsHtml(iE.contribs, 9) +
        '</div>' +
        '<div class="sig-box">' +
          '<h4><span>🎯 命中日内经典组合 &amp; 盘中风控执行位</span></h4>' +
          combosHtml +
          '<div class="plan-grid">' +
            '<div class="plan-cell"><div class="pl">VWAP 机构生命线</div><div class="pv" style="color:#d97706">' + iE.vw.toFixed(2) + '</div><div class="ps">当前偏离 ' + fmtSgn(iE.vz, 2, 'σ') + ' · 量比 ' + iE.rvol.toFixed(2) + 'x</div></div>' +
            '<div class="plan-cell"><div class="pl">1.5×ATR(5m) 日内止损</div><div class="pv" style="color:#c8322b">' + (iE.tier.dir < 0 ? iE.stopShort.toFixed(2) : iE.stopLong.toFixed(2)) + '</div><div class="ps">' + regimeTxt + '</div></div>' +
            '<div class="plan-cell"><div class="pl">ORB-30m 高 / 低</div><div class="pv">' + iE.orbHi.toFixed(2) + ' / ' + iE.orbLo.toFixed(2) + '</div><div class="ps">已走振幅 ' + iE.rngAdr.toFixed(2) + '×ADR</div></div>' +
            '<div class="plan-cell"><div class="pl">昨日高 / 低 (PDH / PDL)</div><div class="pv">' + iE.pdh.toFixed(2) + ' / ' + iE.pdl.toFixed(2) + '</div><div class="ps">隔夜跳空 ' + fmtSgn(iE.gapPct, 2, '%') + '</div></div>' +
          '</div>' +
        '</div>' +
      '</div>' + mtfHtml;
  }

  function renderMethodManual() {
    var dm = state.models && state.models.daily_20d;
    var im = state.models && state.models.intraday;
    var em = state.models && state.models.earnings_radar;
    if (!dm || !im) return;

    function qTbl(bins, showNet) {
      return '<table><thead><tr><th>IS锁定分位</th><th>OOS 样本</th><th>真实收涨胜率</th><th>OOS 均益</th>' + (showNet ? '<th>扣成本净益</th>' : '') + '<th>OOS 中位</th></tr></thead><tbody>' +
        bins.map(function (b) {
          return '<tr><td><b>Q' + b.q + '</b></td><td>' + b.n + '</td><td style="font-weight:700">' + b.win + '%</td><td>' + fmtSgn(b.avg, 3, '%') + '</td>' + (showNet ? ('<td style="font-weight:700">' + fmtSgn(b.net, 3, '%') + '</td>') : '') + '<td>' + fmtSgn(b.med, 3, '%') + '</td></tr>';
        }).join('') + '</tbody></table>';
    }
    function cTbl(combos) {
      return '<table><thead><tr><th>规则/场景标签</th><th>触发条件</th><th>IS 胜率/均益</th><th>OOS 胜率/均益</th></tr></thead><tbody>' +
        combos.map(function (c) {
          return '<tr><td><b>' + c.name + '</b></td><td style="font-size:11px;color:var(--ink3)">' + c.rule + '</td><td>' + c.win_is + '% / ' + fmtSgn(c.avg_is, 2, '%') + ' (n=' + c.n_is + ')</td><td style="font-weight:700">' + c.win_oos + '% / ' + fmtSgn(c.avg_oos, 2, '%') + ' (n=' + c.n_oos + ')</td></tr>';
        }).join('') + '</tbody></table>';
    }

    var bmD = dm.by_market_oos || {};
    var bmI = im.by_market_oos || {};
    var rejHtml = '';
    if (Array.isArray(dm.rejected_setups) && dm.rejected_setups.length) {
      rejHtml = '<p style="font-size:11px;color:var(--ink3);margin:8px 0 0">🧹 <b>诚实淘汰/合并的伪高胜率或同质规则</b>：' +
        dm.rejected_setups.map(function (r) { return r.name + '（' + r.reason + (isFinite(r.win_oos) ? (', OOS ' + r.win_oos + '%') : '') + '）'; }).join('；') + '。</p>';
    }
    var ernSetupList = [];
    if (em && em.horizons) {
      ['d0', 'd5'].forEach(function (hk) {
        var hs = em.horizons[hk];
        if (hs && Array.isArray(hs.sniper_setups)) {
          hs.sniper_setups.forEach(function (s) { ernSetupList.push(Object.assign({ name: '[' + hk.toUpperCase() + ' ' + s.horizon + '] ' + s.name }, s)); });
        }
      });
    }
    var ernHtml = '';
    if (em && em.horizons) {
      var hKeys = ['d0', 'd5', 'd15', 'd30'];
      ernHtml = '<div style="margin-top:14px"><h4 style="margin:0 0 6px;color:var(--blue)">三、滚动多提前期财报模型 v7.0（训练 ' + (em.train_years || '2022-2025') + ' → 盲测 ' + (em.oos_year || 2026) + ' · 8d 严格 r1w 延迟 + IS锁分位 + BH-FDR 组合）</h4>' +
        '<p style="font-size:12px;color:var(--ink2);margin:0 0 8px">严格执行披露与实现延迟（前季 r1w 须满 8 天；SI 美-12d/港-8d/A-2d；FA 真实公告日优先或美+45d/港A+91d；期权 d&lt;obs；卖方上月末）。1,496 股消融证实：<b>波动走廊全市场普适（OOS IC +0.350）</b>，而财报方向 Alpha 依赖期权隐波/卖方覆盖的流动性龙头；D-23+ 远期方向无优势，诚实降级为仅看波动走廊。</p>' +
        '<div class="tbl-wrap"><table><thead><tr><th>提前期窗口</th><th>OOS n</th><th>T+1 OOS IC</th><th>T+5 OOS IC</th><th>波动 OOS IC</th><th>方向定位</th></tr></thead><tbody>' +
        hKeys.map(function (hk) {
          var h = em.horizons[hk];
          if (!h) return '';
          var rel = h.dir1_reliable !== false ? '✅ 方向+波动双可用' : '⚪ 仅参考波动走廊';
          return '<tr><td><b>' + h.label + '</b></td><td>' + h.n_oos + '</td><td style="font-weight:700">' + fmtSgn(h.direction_1d.oos_ic, 4, '') + '</td><td>' + fmtSgn(h.direction_5d.oos_ic, 4, '') + '</td><td style="font-weight:700">' + fmtSgn(h.volatility_5d.oos_ic, 4, '') + '</td><td>' + rel + '</td></tr>';
        }).join('') +
        '</tbody></table></div>' + (ernSetupList.length ? ('<div class="tbl-wrap" style="margin-top:8px">' + cTbl(ernSetupList) + '</div>') : '') + '</div>';
    }

    document.getElementById('methodBody').innerHTML =
      '<div class="grid-2">' +
        '<div><h4 style="margin:0 0 6px;color:var(--blue)">一、日 K 未来 20D 纯日线模型 v7.0（1,496 股 · OOS &gt; ' + dm.is_cutoff + ' · n=' + dm.n_oos + ' · IC=' + fmtSgn(dm.oos_ic, 4, '') + '）</h4>' +
          '<p style="font-size:12px;color:var(--ink2);margin:0 0 8px">扩容至 1,496 股 5Y 分片（IS ' + dm.n_is.toLocaleString() + ' / OOS ' + dm.n_oos.toLocaleString() + '，24 维纯日线 + 实时续接 PIT 基准）。按市场体制分别锁定 IS 先验（美股标普回踩/超卖体制 IC ' + fmtSgn(bmD.US ? bmD.US.ic : 0, 3, '') + ' / Q5 净 ' + fmtSgn(bmD.US ? bmD.US.q5_net : 0, 2, '%') + '；港股低波趋势 IC ' + fmtSgn(bmD.HK ? bmD.HK.ic : 0, 3, '') + ' / Q5 净 ' + fmtSgn(bmD.HK ? bmD.HK.q5_net : 0, 2, '%') + '；A 股低波趋势 IC ' + fmtSgn(bmD.A ? bmD.A.ic : 0, 3, '') + ' / Q5 净 ' + fmtSgn(bmD.A ? bmD.A.q5_net : 0, 2, '%') + '），周度横截面均值 IC ' + fmtSgn(dm.oos_cs_ic || 0, 4, '') + '（ICIR ' + (dm.oos_cs_ir || 0) + '）。全部狙击/避坑标签通过 BH-FDR (q&lt;0.01) + Jaccard≤0.55 去重 + 真实双边成本门禁。</p>' +
          '<div class="tbl-wrap">' + qTbl(dm.oos_quintiles, true) + '</div>' +
          '<div class="tbl-wrap" style="margin-top:10px">' + cTbl((dm.sniper_setups || []).concat(dm.combos || [])) + '</div>' + rejHtml +
        '</div>' +
        '<div><h4 style="margin:0 0 6px;color:var(--blue)">二、日内 5m × 严格 D-1 日线执行模型 v7.0（20F · OOS &gt; ' + im.is_cutoff + ' · n=' + im.n_oos + ' · IC=' + fmtSgn(im.oos_ic, 4, '') + '）</h4>' +
          '<p style="font-size:12px;color:var(--ink2);margin:0 0 8px">20 维符号一致日内+日线背景模型（新增 15m 放量方向脉冲 + 日内极值防追高，+60m IC ' + fmtSgn(im.oos_ic_60m || 0, 4, '') + '，日度截面 IC ' + fmtSgn(im.oos_cs_ic || 0, 4, '') + '）：美股 IC ' + fmtSgn(bmI.US ? bmI.US.ic : 0, 3, '') + '、港股 ' + fmtSgn(bmI.HK ? bmI.HK.ic : 0, 3, '') + '、A 股 ' + fmtSgn(bmI.A ? bmI.A.ic : 0, 3, '') + '，Q1–Q5 胜率与毛收益双 5/5 严格单调。因 Q5 毛收益（+0.13%）低于双边成本，诚实定位为<b>顺势择时降滑点与防追高执行工具</b>。</p>' +
          '<div class="tbl-wrap">' + qTbl(im.oos_quintiles, true) + '</div>' +
          '<div class="tbl-wrap" style="margin-top:10px">' + cTbl((im.sniper_setups || []).concat(im.combos || [])) + '</div>' +
        '</div>' +
      '</div>' + ernHtml;
  }

  function renderDailyT0Checkup(subBars, dE) {
    var body = document.getElementById('dailyT0CheckupBody');
    var titleEl = document.getElementById('t0CheckupTitle');
    if (!body) return;
    if (!subBars || !subBars.c || subBars.c.length < 65 || !window.WBCoach || typeof WBCoach.analyzeSetup !== 'function') {
      body.innerHTML = '日 K 数据不足（需至少 65 个交易日）或体检引擎加载中。';
      return;
    }
    var n = subBars.c.length;
    var ohlc = new Array(n);
    for (var i = 0; i < n; i++) ohlc[i] = [subBars.o[i], subBars.c[i], subBars.l[i], subBars.h[i]];
    var mk = (state.sym && state.sym.mkt) || 'US';
    var dtLbl = (dE && dE.t0Date) ? dE.t0Date : subBars.d[n - 1];
    var effBench = getEffectiveBenchSeries(state.models && state.models.daily_20d, mk);
    // FIX: pass opts as 5th argument (4th is fwdEndIdx=null), with exact asOfDt & live-extended benchSeries for 100% Panel 1 parity!
    var setup = WBCoach.analyzeSetup(ohlc, subBars.v, n - 1, null, { market: mk, asOfDt: dtLbl, benchSeries: effBench });
    if (titleEl) {
      titleEl.textContent = '📐 当前 T0 全维盘面体检（截点 ' + dtLbl + ' · 严格零未来泄露 · 与主面板同源校验）';
    }
    if (setup && typeof WBCoach.renderSetupTableHtml === 'function') {
      body.innerHTML = WBCoach.renderSetupTableHtml(setup);
    } else {
      body.innerHTML = '暂无法生成 T0 盘面体检表。';
    }
  }

  function fetchLongHistoryForAnalogues(sym, curDailyBars) {
    if (!sym) return Promise.resolve(curDailyBars);
    var cacheKey = sym.mkt + ':' + sym.code;
    if (state.longDailyCache[cacheKey]) return Promise.resolve(state.longDailyCache[cacheKey]);

    function mergeBars(baseB, newerB) {
      if (!baseB || !baseB.c || !baseB.c.length) return newerB;
      if (!newerB || !newerB.c || !newerB.c.length) return baseB;
      var byD = {};
      for (var i = 0; i < baseB.d.length; i++) byD[baseB.d[i]] = [baseB.o[i], baseB.h[i], baseB.l[i], baseB.c[i], baseB.v[i]];
      for (var j = 0; j < newerB.d.length; j++) byD[newerB.d[j]] = [newerB.o[j], newerB.h[j], newerB.l[j], newerB.c[j], newerB.v[j]];
      var ks = Object.keys(byD).sort();
      var d = [], o = [], h = [], l = [], c = [], v = [];
      for (var k = 0; k < ks.length; k++) {
        var r = byD[ks[k]];
        d.push(ks[k]); o.push(r[0]); h.push(r[1]); l.push(r[2]); c.push(r[3]); v.push(r[4]);
      }
      return { d: d, o: o, h: h, l: l, c: c, v: v, source: baseB.source || newerB.source };
    }

    function mergeScaledTail(bbgBase, liveTail) {
      if (!bbgBase || !bbgBase.c || !bbgBase.c.length) return liveTail;
      if (!liveTail || !liveTail.c || !liveTail.c.length) return bbgBase;
      var lastBbgD = bbgBase.d[bbgBase.d.length - 1];
      var lastBbgC = bbgBase.c[bbgBase.c.length - 1];
      // Compute adjustment scale on latest overlapping trading date
      var scale = 1.0;
      for (var oi = liveTail.d.length - 1; oi >= 0; oi--) {
        if (liveTail.d[oi] === lastBbgD && liveTail.c[oi] > 0 && lastBbgC > 0) {
          var r = lastBbgC / liveTail.c[oi];
          if (r > 0.15 && r < 6.0) scale = r;
          break;
        }
      }
      var d = bbgBase.d.slice(), o = bbgBase.o.slice(), h = bbgBase.h.slice(), l = bbgBase.l.slice(), c = bbgBase.c.slice(), v = bbgBase.v.slice();
      for (var j = 0; j < liveTail.d.length; j++) {
        if (liveTail.d[j] > lastBbgD && liveTail.c[j] > 0) {
          d.push(liveTail.d[j]);
          o.push(liveTail.o[j] * scale);
          h.push(liveTail.h[j] * scale);
          l.push(liveTail.l[j] * scale);
          c.push(liveTail.c[j] * scale);
          v.push(liveTail.v[j]);
        }
      }
      return { d: d, o: o, h: h, l: l, c: c, v: v, source: bbgBase.source };
    }

    // Priority 1: Local BBG 5Y Daily OHLCV Shards (all ~1,501 universe stocks, on-demand ~40-stock shard!)
    var pBbgIdx = (state.bbg5yIndex !== undefined)
      ? Promise.resolve(state.bbg5yIndex)
      : WBFetch.fetchJSON('../data/daily_5y_shards/index.json').then(function (x) {
          state.bbg5yIndex = (x && x.by_code) ? x.by_code : null;
          return state.bbg5yIndex;
        }).catch(function () {
          state.bbg5yIndex = null;
          return null;
        });

    var pBbgRec = pBbgIdx.then(function (byCode) {
      if (!byCode) return null;
      var shFn = byCode[sym.code] || byCode[sym.code.replace(/\./g, '-')] || byCode[sym.code.replace(/-/g, '.')];
      if (!shFn) return null;
      var pSh = state.bbg5yShards[shFn]
        ? Promise.resolve(state.bbg5yShards[shFn])
        : WBFetch.fetchJSON('../data/daily_5y_shards/' + shFn).then(function (x) {
            state.bbg5yShards[shFn] = (x && x.stocks) ? x.stocks : {};
            return state.bbg5yShards[shFn];
          }).catch(function () { return {}; });
      return pSh.then(function (st) {
        return st[sym.code] || st[sym.code.replace(/\./g, '-')] || st[sym.code.replace(/-/g, '.')] || null;
      });
    });

    var mk = sym.mkt;
    return pBbgRec.then(function (bbgRec) {
      if (bbgRec && bbgRec.c && bbgRec.c.length >= 120) {
        var mergedBbg = mergeScaledTail({ d: bbgRec.d, o: bbgRec.o, h: bbgRec.h, l: bbgRec.l, c: bbgRec.c, v: bbgRec.v, source: '本地 BBG 5年分片 (' + bbgRec.c.length + '日)' }, curDailyBars);
        state.longDailyCache[cacheKey] = mergedBbg;
        return mergedBbg;
      }
      // Priority 2: Local 150-stock 5Y shard
      var pLocal = state.localDailyShards[mk]
        ? Promise.resolve(state.localDailyShards[mk])
        : WBFetch.fetchJSON('../data/daily_' + mk + '.json').then(function (x) {
            state.localDailyShards[mk] = x.stocks || {};
            return state.localDailyShards[mk];
          }).catch(function () { return {}; });
      return pLocal.then(function (sh) {
        var rec = sh[sym.code] || sh[sym.code.replace(/\./g, '-')];
        if (rec && rec.c && rec.c.length >= 400) {
          var merged5y = mergeScaledTail({ d: rec.d, o: rec.o, h: rec.h, l: rec.l, c: rec.c, v: rec.v, source: '5年龙头历史库 (' + rec.c.length + '日)' }, curDailyBars);
          state.longDailyCache[cacheKey] = merged5y;
          return merged5y;
        }
        return null;
      });
    }).then(function (hit) {
      if (hit) return hit;
      if (!sym.txCands || !sym.txCands.length) return curDailyBars;
      var tx = sym.txCands[0];
      var url = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + encodeURIComponent(tx) + ',day,,,1000,qfq';
      return fetchWithTimeout(url, 3800).then(function (j) {
        var box = j && j.data && j.data[tx];
        var arr = box && (box.qfqday || box.day);
        if (!Array.isArray(arr) || arr.length < 150) return curDailyBars;
        var d = [], o = [], h = [], l = [], c = [], v = [];
        for (var i = 0; i < arr.length; i++) {
          var r = arr[i];
          var op = parseFloat(r[1]), cl = parseFloat(r[2]), hi = parseFloat(r[3]), lo = parseFloat(r[4]), vl = (parseFloat(r[5]) || 0) * (/^(sh|sz)/.test(tx) ? 100 : 1);
          if (!isFinite(cl) || cl <= 0) continue;
          if (!isFinite(op) || op <= 0) op = cl;
          if (!isFinite(hi) || hi <= 0) hi = Math.max(op, cl);
          if (!isFinite(lo) || lo <= 0) lo = Math.min(op, cl);
          d.push(String(r[0]).slice(0, 10)); o.push(op); c.push(cl); h.push(hi); l.push(lo); v.push(vl);
        }
        var mergedLive = mergeBars({ d: d, o: o, h: h, l: l, c: c, v: v, source: '腾讯近' + c.length + '日前复权历史' }, curDailyBars);
        state.longDailyCache[cacheKey] = mergedLive;
        return mergedLive;
      }).catch(function () { return curDailyBars; });
    });
  }

  function computeCurrentAnalogueQuery(bars, t0) {
    if (!bars || !bars.c || t0 < 65) return null;
    var c = bars.c, h = bars.h, v = bars.v;
    var ma20 = WBCoach.sma(c, 20), ma60 = WBCoach.sma(c, 60);
    var boll = WBCoach.bollinger(c, 20, 2), macd = WBCoach.macd(c, 12, 26, 9), rsi = WBCoach.rsiSeries(c, 14);
    var px = c[t0], base = c[t0 - 19];
    if (!px || !base || !isFinite(ma60[t0]) || !isFinite(ma20[t0])) return null;
    var pVec = new Array(20), pSum = 0;
    for (var k = 0; k < 20; k++) { pVec[k] = c[t0 - 19 + k] / base - 1; pSum += pVec[k]; }
    var pMean = pSum / 20, pSq = 0;
    for (var k2 = 0; k2 < 20; k2++) { pVec[k2] -= pMean; pSq += pVec[k2] * pVec[k2]; }
    var pNorm = Math.sqrt(pSq);
    if (pNorm < 1e-6) return null;
    for (var k3 = 0; k3 < 20; k3++) pVec[k3] /= pNorm;

    var bias20 = (px / ma20[t0] - 1) * 100;
    var bias60 = (px / ma60[t0] - 1) * 100;
    var bUp = boll.up[t0], bDn = boll.dn[t0];
    var pctB = (bUp > bDn) ? ((px - bDn) / (bUp - bDn)) : 0.5;
    var mH = clamp((macd.hist[t0] || 0) / px * 100, -6, 6);
    var rV = isFinite(rsi[t0]) ? rsi[t0] : 50;
    var v5 = 0, v20 = 0, rSq = 0;
    for (var j = t0 - 19; j <= t0; j++) {
      v20 += (v[j] || 0);
      if (j >= t0 - 4) v5 += (v[j] || 0);
      if (j > 0 && c[j - 1] > 0) { var rr = c[j] / c[j - 1] - 1; rSq += rr * rr; }
    }
    var volR = Math.log(clamp(v20 > 0 ? ((v5 / 5) / (v20 / 20)) : 1, 0.2, 4.0));
    var rv20 = Math.sqrt(rSq / 20) * 100;
    var hi250 = px;
    for (var w = Math.max(0, t0 - 249); w <= t0; w++) if (h[w] > hi250) hi250 = h[w];
    var hiProx = hi250 > 0 ? (px / hi250) : 0.85;
    return { path20: pVec, state8: [bias20, bias60, rV, pctB, mH, rv20, volR, hiProx] };
  }

  function loadCrossStockAnalogueBin(mkt) {
    if (state.analogueMeta && state.analogueBins[mkt]) {
      return Promise.resolve({ meta: state.analogueMeta, buf: state.analogueBins[mkt] });
    }
    var pMeta = state.analogueMeta
      ? Promise.resolve(state.analogueMeta)
      : WBFetch.fetchJSON('../data/daily_5y_shards/analogue_meta.json?v=30').then(function (m) { state.analogueMeta = m; renderDataFreshnessBar(); return m; }).catch(function () { return null; });
    return pMeta.then(function (meta) {
      if (!meta || !meta.markets || !meta.markets[mkt]) return null;
      if (state.analogueBins[mkt]) return { meta: meta, buf: state.analogueBins[mkt] };
      var binUrl = '../data/daily_5y_shards/' + meta.markets[mkt].bin + '?v=30';
      return fetch(binUrl).then(function (r) { return r.ok ? r.arrayBuffer() : null; }).then(function (ab) {
        if (!ab) return null;
        state.analogueBins[mkt] = ab;
        return { meta: meta, buf: ab };
      }).catch(function () { return null; });
    });
  }

  function findTop5CrossStockAnalogues(mkt, curBars, targetDt, meta, buf) {
    if (!curBars || !meta || !buf || !meta.markets || !meta.markets[mkt]) return null;
    var t0 = -1;
    for (var ti = curBars.d.length - 1; ti >= 0; ti--) { if (curBars.d[ti] <= targetDt) { t0 = ti; break; } }
    if (t0 < 65) return null;
    var q = computeCurrentAnalogueQuery(curBars, t0);
    if (!q) return null;

    var mInfo = meta.markets[mkt];
    var mu = mInfo.mu, sd = mInfo.sd, stocks = mInfo.stocks, dates = meta.dates;
    var isRbf = (meta.state_mode === 'rbf_z36');
    var zQuant = meta.z_quant || 36.0;
    var invZQuant = 1 / zQuant;
    var sigma = meta.rbf_sigma || 3.0;
    var inv2Sig2 = 1 / (2 * sigma * sigma);
    var wP = isRbf ? (meta.path_weight || 0.35) : 0.55;
    var wS = 1 - wP;
    var winDays = meta.date_window_days || 14;
    var maxPerWin = meta.max_per_date_win || 2;

    var stZ = new Array(8), stU = new Array(8), sq = 0;
    for (var m = 0; m < 8; m++) {
      var z = clamp((q.state8[m] - mu[m]) / Math.max(1e-6, sd[m]), -3.5, 3.5);
      stZ[m] = z; stU[m] = z; sq += z * z;
    }
    var nm = Math.sqrt(sq) || 1;
    for (var m2 = 0; m2 < 8; m2++) stU[m2] /= nm;

    // Strict PIT date cutoff: candDate <= targetDt - 35 calendar days (ensures full 20 trading-day forward realized prior to T0!)
    var cutDate = shiftISO(targetDt, -35);
    var recSize = meta.rec_bytes || 52;
    var nRec = Math.floor(buf.byteLength / recSize);
    var dv = new DataView(buf);
    var i8 = new Int8Array(buf);
    var pQ = q.path20;
    var inv127 = 1 / 127;

    // Maintain Top-220 candidates during single linear scan (<20ms for 75k records) to ensure 20 distinct stocks + date diversity
    var best = [];
    var minSim = -2;
    for (var r = 0; r < nRec; r++) {
      var off = r * recSize;
      var dIdx = dv.getUint16(off + 2, true);
      var dtStr = dates[dIdx];
      if (!dtStr || dtStr > cutDate) continue;
      var dotP = 0;
      for (var kp = 0; kp < 20; kp++) dotP += pQ[kp] * i8[off + 4 + kp];
      var pCorr = dotP * inv127;
      var sScore = 0, sim = 0;
      if (isRbf) {
        var d2 = 0;
        for (var ks = 0; ks < 8; ks++) {
          var dz = stZ[ks] - i8[off + 24 + ks] * invZQuant;
          d2 += dz * dz;
        }
        sScore = Math.exp(-d2 * inv2Sig2);
        sim = wP * (0.5 * (pCorr + 1)) + wS * sScore;
      } else {
        var dotS = 0;
        for (var ks2 = 0; ks2 < 8; ks2++) dotS += stU[ks2] * i8[off + 24 + ks2];
        sScore = dotS * inv127;
        sim = wP * pCorr + wS * sScore;
      }
      if (best.length < 220 || sim > minSim) {
        best.push({ r: r, off: off, sIdx: dv.getUint16(off, true), date: dtStr, sim: sim, pCorr: pCorr, sCos: sScore });
        if (best.length > 260) {
          best.sort(function (a, b) { return b.sim - a.sim; });
          best.length = 220;
          minSim = best[219].sim;
        }
      }
    }
    best.sort(function (a, b) { return b.sim - a.sim; });

    // Pick Top-20 distinct stocks WITH ±14-day macro-date diversity cap (prevents 15/20 crowding into 1 macro event week!)
    var top20 = [], usedStock = {}, winCnt = {};
    for (var bi = 0; bi < best.length && top20.length < 20; bi++) {
      var cand = best[bi];
      if (usedStock[cand.sIdx]) continue;
      var dayOrd = Math.floor(Date.parse(cand.date + 'T00:00:00Z') / 86400000);
      var wBucket = Math.floor(dayOrd / winDays);
      if ((winCnt[wBucket] || 0) >= maxPerWin) continue;
      winCnt[wBucket] = (winCnt[wBucket] || 0) + 1;
      usedStock[cand.sIdx] = true;
      var stPair = stocks[cand.sIdx] || ['?', '?'];
      var fwd20 = [];
      for (var fk = 0; fk < 20; fk++) fwd20.push(+(i8[cand.off + 32 + fk] * (meta.fwd_scale || 0.5)).toFixed(2));
      top20.push({
        code: stPair[0],
        name: stPair[1],
        date: cand.date,
        sim: cand.sim,
        simPct: +(clamp(cand.sim, 0, 0.999) * 100).toFixed(1),
        pathPct: +(clamp(cand.pCorr, -1, 1) * 100).toFixed(0),
        statePct: +(clamp(cand.sCos, 0, 1) * 100).toFixed(0),
        fwd20: fwd20,
        ret5: fwd20[4],
        ret10: fwd20[9],
        ret20: fwd20[19]
      });
    }
    var wStat = computeWeightedAnalogueStats(top20);
    var isExcess = (meta.fwd_mode === 'excess');
    return {
      t0Date: curBars.d[t0],
      scope: 'cross',
      isExcess: isExcess,
      oosBench: mInfo.oos_benchmark || null,
      poolDesc: mkt + ' 全市场 ' + mInfo.n_stocks + ' 股 v3.0 索引（' + nRec.toLocaleString() + ' 盘面 · RBF保留幅度 + ±' + winDays + '日去重≤' + maxPerWin + '只 · 严格PIT截止 ' + cutDate + '）',
      top5: top20.slice(0, 5),
      top20: top20,
      wAvg20: wStat.wAvg20,
      stats20: wStat
    };
  }

  function computeWeightedAnalogueStats(list) {
    var wAvg20 = [];
    if (!list || !list.length) return { wAvg20: wAvg20, aSim: 0, a5: 0, a10: 0, a20: 0, w5: 0, w10: 0, w20: 0 };
    var wSum = 0, simSum = 0, s5 = 0, s10 = 0, s20 = 0, p5 = 0, p10 = 0, p20 = 0;
    for (var k = 0; k < 20; k++) wAvg20.push(0);
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var w = Math.max(0.01, isFinite(it.sim) ? it.sim : 0.5);
      wSum += w;
      simSum += (it.simPct || 0);
      s5 += w * it.ret5; s10 += w * it.ret10; s20 += w * it.ret20;
      if (it.ret5 > 0) p5 += w;
      if (it.ret10 > 0) p10 += w;
      if (it.ret20 > 0) p20 += w;
      for (var fk = 0; fk < 20; fk++) wAvg20[fk] += w * (it.fwd20[fk] || 0);
    }
    for (var m = 0; m < 20; m++) wAvg20[m] = +(wAvg20[m] / wSum).toFixed(2);
    return {
      wAvg20: wAvg20,
      aSim: simSum / list.length,
      a5: s5 / wSum, a10: s10 / wSum, a20: s20 / wSum,
      w5: p5 / wSum * 100, w10: p10 / wSum * 100, w20: p20 / wSum * 100
    };
  }

  function findTop5SelfAnalogues(longBars, targetDt, sym) {
    if (!longBars || !longBars.c || longBars.c.length < 110) return null;
    var d = longBars.d, c = longBars.c, h = longBars.h, v = longBars.v, n = c.length;
    var t0 = -1;
    for (var ti = n - 1; ti >= 0; ti--) { if (d[ti] <= targetDt) { t0 = ti; break; } }
    if (t0 < 95) return null;

    var ma20 = WBCoach.sma(c, 20), ma60 = WBCoach.sma(c, 60);
    var boll = WBCoach.bollinger(c, 20, 2), macd = WBCoach.macd(c, 12, 26, 9), rsi = WBCoach.rsiSeries(c, 14);
    function stateVec(idx) {
      var px = c[idx];
      if (!px || !isFinite(ma60[idx]) || !isFinite(ma20[idx])) return null;
      var bias20 = (px / ma20[idx] - 1) * 100, bias60 = (px / ma60[idx] - 1) * 100;
      var bUp = boll.up[idx], bDn = boll.dn[idx];
      var pctB = (bUp > bDn) ? ((px - bDn) / (bUp - bDn)) : 0.5;
      var mH = clamp((macd.hist[idx] || 0) / px * 100, -6, 6);
      var rV = isFinite(rsi[idx]) ? rsi[idx] : 50;
      var v5 = 0, v20 = 0, rSq = 0;
      for (var k = idx - 19; k <= idx; k++) {
        v20 += (v[k] || 0); if (k >= idx - 4) v5 += (v[k] || 0);
        if (k > 0 && c[k - 1] > 0) { var rr = c[k] / c[k - 1] - 1; rSq += rr * rr; }
      }
      var volR = Math.log(clamp(v20 > 0 ? ((v5 / 5) / (v20 / 20)) : 1, 0.2, 4.0));
      var rv20 = Math.sqrt(rSq / 20) * 100;
      var hi250 = px;
      for (var w = Math.max(0, idx - 249); w <= idx; w++) if (h[w] > hi250) hi250 = h[w];
      return [bias20, bias60, rV, pctB, mH, rv20, volR, hi250 > 0 ? (px / hi250) : 0.85];
    }
    function normPath20(idx) {
      var base = c[idx - 19]; if (!base || base <= 0) return null;
      var arr = new Array(20), sum = 0;
      for (var k = 0; k < 20; k++) { arr[k] = c[idx - 19 + k] / base - 1; sum += arr[k]; }
      var mean = sum / 20, sq = 0;
      for (var k2 = 0; k2 < 20; k2++) { arr[k2] -= mean; sq += arr[k2] * arr[k2]; }
      var norm = Math.sqrt(sq); if (norm < 1e-6) return null;
      for (var k3 = 0; k3 < 20; k3++) arr[k3] /= norm;
      return arr;
    }
    var allStates = new Array(t0 + 1), sums = [0,0,0,0,0,0,0,0], sqs = [0,0,0,0,0,0,0,0], cnt = 0;
    for (var ii = 65; ii <= t0; ii++) {
      var sv = stateVec(ii); allStates[ii] = sv;
      if (sv) { cnt++; for (var m = 0; m < 8; m++) { sums[m] += sv[m]; sqs[m] += sv[m] * sv[m]; } }
    }
    if (cnt < 30 || !allStates[t0]) return null;
    var muS = [], sdS = [];
    for (var m2 = 0; m2 < 8; m2++) { var mu = sums[m2] / cnt; muS.push(mu); sdS.push(Math.sqrt(Math.max(1e-6, sqs[m2] / cnt - mu * mu))); }
    function stdZ(sv) {
      var u = new Array(8);
      for (var m = 0; m < 8; m++) u[m] = clamp((sv[m] - muS[m]) / sdS[m], -3.5, 3.5);
      return u;
    }
    var curPath = normPath20(t0), curStateZ = stdZ(allStates[t0]);
    if (!curPath) return null;
    var cands = [];
    for (var j = 65; j <= t0 - 25; j++) {
      var svJ = allStates[j], pJ = normPath20(j);
      if (!svJ || !pJ) continue;
      var dotP = 0; for (var kp = 0; kp < 20; kp++) dotP += curPath[kp] * pJ[kp];
      var zJ = stdZ(svJ), d2 = 0; for (var ks = 0; ks < 8; ks++) { var dz = curStateZ[ks] - zJ[ks]; d2 += dz * dz; }
      var rbfS = Math.exp(-d2 / (2 * 3.0 * 3.0));
      cands.push({ idx: j, sim: 0.35 * (0.5 * (dotP + 1)) + 0.65 * rbfS, pathCorr: dotP, stateCos: rbfS });
    }
    cands.sort(function (a, b) { return b.sim - a.sim; });
    var dmMod = state.models && state.models.daily_20d;
    var mkSelf = (sym && sym.mkt) || 'US';
    var hasBenchSelf = !!(getEffectiveBenchSeries(dmMod, mkSelf));
    var top20 = [];
    for (var ci = 0; ci < cands.length && top20.length < 20; ci++) {
      var cand = cands[ci], tooClose = false;
      for (var ti2 = 0; ti2 < top20.length; ti2++) if (Math.abs(cand.idx - top20[ti2].idx) < 15) { tooClose = true; break; }
      if (tooClose) continue;
      var idx = cand.idx, px0 = c[idx], dt0 = d[idx], fwd20 = [];
      for (var fk = 1; fk <= 20; fk++) {
        var rawR = px0 > 0 ? ((c[idx + fk] / px0 - 1) * 100) : 0;
        var bR = hasBenchSelf ? getPitBenchSpanRet(dmMod, mkSelf, dt0, d[idx + fk]) : null;
        fwd20.push(+(bR !== null ? (rawR - bR) : rawR).toFixed(2));
      }
      top20.push({
        idx: idx, code: sym.code, name: sym.name || sym.code, date: dt0,
        sim: cand.sim, simPct: +(clamp(cand.sim, 0, 0.999) * 100).toFixed(1),
        pathPct: +(clamp(cand.pathCorr, -1, 1) * 100).toFixed(0), statePct: +(clamp(cand.stateCos, 0, 1) * 100).toFixed(0),
        fwd20: fwd20, ret5: fwd20[4], ret10: fwd20[9], ret20: fwd20[19]
      });
    }
    var wStat = computeWeightedAnalogueStats(top20);
    return {
      t0Date: d[t0],
      scope: 'self',
      isExcess: hasBenchSelf,
      poolDesc: '本股 ' + (longBars.source || ('历史' + n + '日')) + '（RBF保留幅度 · Top-' + top20.length + ' ' + (hasBenchSelf ? '去大盘Beta超额Alpha' : '绝对收益') + ' · 严格PIT截止 T0 前25日）',
      top5: top20.slice(0, 5),
      top20: top20,
      wAvg20: wStat.wAvg20,
      stats20: wStat
    };
  }

  function renderAnaloguesPanel() {
    var panel = document.getElementById('analoguePanel');
    if (!panel || !state.analogueOpen || !state.sym || !state.dailyBars || !state.lastDailyEval) return;
    var targetDt = state.lastDailyEval.t0Date || state.dailyBars.d[state.dailyBars.d.length - 1];
    var metaEl = document.getElementById('anaMeta');
    var kpiEl = document.getElementById('anaKpis');
    var tblEl = document.getElementById('anaTableWrap');
    var bCross = document.getElementById('btnAnaScopeCross');
    var bSelf = document.getElementById('btnAnaScopeSelf');
    if (bCross) bCross.classList.toggle('on', state.analogueScope === 'cross');
    if (bSelf) bSelf.classList.toggle('on', state.analogueScope === 'self');
    if (metaEl) metaEl.textContent = state.analogueScope === 'cross' ? '正在扫描同市场 5 年全池盘面…' : '正在扫描本股 5 年历史盘面…';

    var myCode = state.sym.code, myMkt = state.sym.mkt || 'US', myScope = state.analogueScope;
    var pRes = (myScope === 'cross')
      ? loadCrossStockAnalogueBin(myMkt).then(function (pack) {
          if (pack) return findTop5CrossStockAnalogues(myMkt, state.dailyBars, targetDt, pack.meta, pack.buf);
          return fetchLongHistoryForAnalogues(state.sym, state.dailyBars).then(function (lb) { return findTop5SelfAnalogues(lb, targetDt, state.sym); });
        })
      : fetchLongHistoryForAnalogues(state.sym, state.dailyBars).then(function (lb) { return findTop5SelfAnalogues(lb, targetDt, state.sym); });

    pRes.then(function (res) {
      if (!state.sym || state.sym.code !== myCode || !state.analogueOpen || state.analogueScope !== myScope) return;
      state.lastAnalogues = res;
      renderDailyChart(); // Immediately project Top-5 + Mean trajectory onto the right side of Daily K-line!
      if (!res || !res.top5.length) {
        if (metaEl) metaEl.textContent = '历史样本不足（需至少 95 个交易日）';
        if (kpiEl) kpiEl.innerHTML = '';
        if (tblEl) tblEl.innerHTML = '<div style="font-size:12px;color:var(--ink3)">当前标的可用历史长度不足以匹配 5 个独立相似盘面。</div>';
        return;
      }
      var top20 = (res.top20 && res.top20.length) ? res.top20 : res.top5;
      var top5 = res.top5, ud = upDownColors();
      var st20 = res.stats20 || computeWeightedAnalogueStats(top20);
      var a5 = st20.a5, a10 = st20.a10, a20 = st20.a20;
      var w5 = st20.w5, w10 = st20.w10, w20 = st20.w20;
      var aSim = st20.aSim;
      var nAna = top20.length;
      var retTag = res.isExcess ? '超额' : '均值';
      var colTag = res.isExcess ? '(超额)' : '';
      if (metaEl) metaEl.textContent = res.poolDesc;
      var benchNoteHtml = '';
      if (res.oosBench && res.oosBench.n_queries > 0) {
        var ob = res.oosBench;
        benchNoteHtml = '<div style="font-size:11px;color:var(--ink3);background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:6px 10px;margin-bottom:8px;line-height:1.5">' +
          '📊 <b>相似盘面 v3.0 样本外实证（' + myMkt + ' ' + ob.n_queries + ' 次盲测）</b>：OOS IC <b>' + fmtSgn(ob.ic, 4, '') + '</b> · MAE <b>' + ob.mae + '%</b> · 方向胜率 <b>' + ob.hit + '%</b> · Q5−Q1 超额差 <b>' + fmtSgn(ob.q5_q1, 2, '%') + '</b>。' +
          '上方 K 线虚线延展为<b>去除大盘 Beta 后的超额 Alpha 路径</b>（供历史形态直观与波动区间参考；核心方向决策仍以日K v7.0 参数模型为主）。</div>';
      } else if (res.isExcess) {
        benchNoteHtml = '<div style="font-size:11px;color:var(--ink3);background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:6px 10px;margin-bottom:8px">ℹ 上方 K 线虚线延展为<b>扣除同期市场基准后的超额 Alpha 路径</b>（与历史回放对照栏中的「真实超额Alpha」同口径）。</div>';
      }
      if (kpiEl) {
        kpiEl.innerHTML =
          '<div class="ana-kpi"><div class="k">Top-' + nAna + ' 均相似度</div><div class="v" style="color:var(--blue)">' + aSim.toFixed(1) + '%</div></div>' +
          '<div class="ana-kpi"><div class="k">Top-' + nAna + ' T+5 胜率 / ' + retTag + '</div><div class="v" style="color:' + (a5 >= 0 ? ud.up : ud.dn) + '">' + w5.toFixed(0) + '% · ' + fmtSgn(a5, 2, '%') + '</div></div>' +
          '<div class="ana-kpi"><div class="k">Top-' + nAna + ' T+10 胜率 / ' + retTag + '</div><div class="v" style="color:' + (a10 >= 0 ? ud.up : ud.dn) + '">' + w10.toFixed(0) + '% · ' + fmtSgn(a10, 2, '%') + '</div></div>' +
          '<div class="ana-kpi"><div class="k">Top-' + nAna + ' T+20 胜率 / ' + retTag + '</div><div class="v" style="color:' + (a20 >= 0 ? ud.up : ud.dn) + '">' + w20.toFixed(0) + '% · ' + fmtSgn(a20, 2, '%') + '</div></div>';
      }
      var palette = ['#f59e0b', '#10b981', '#a855f7', '#ec4899', '#06b6d4'];
      function drawAnaTable() {
        if (!tblEl) return;
        var rows = state.analogueExpanded ? top20 : top5;
        var toggleHtml = (top20.length > 5)
          ? '<div style="margin-top:8px;text-align:center"><button type="button" id="btnAnaToggle20" class="btn-sm" style="font-size:11.5px;padding:4px 12px">' + (state.analogueExpanded ? ('收起至 Top-5 典型盘面') : ('展开全部 Top-' + top20.length + ' 独立相似股明细')) + '</button></div>'
          : '';
        tblEl.innerHTML = benchNoteHtml +
          '<table class="ana-tbl"><thead><tr>' +
          '<th>排名 &amp; 相似标的</th><th>历史截点 T0</th><th>综合相似度</th><th>路径 / 指标</th><th>后续 T+5' + colTag + '</th><th>后续 T+10' + colTag + '</th><th>后续 T+20' + colTag + '</th>' +
          '</tr></thead><tbody>' +
          rows.map(function (it, idx) {
            var c5 = it.ret5 >= 0 ? ud.up : ud.dn, c10 = it.ret10 >= 0 ? ud.up : ud.dn, c20 = it.ret20 >= 0 ? ud.up : ud.dn;
            var nmTxt = (it.name && it.name !== it.code) ? (' ' + it.name) : '';
            var dotHtml = idx < 5
              ? '<span class="ana-dot" style="background:' + palette[idx % palette.length] + '"></span>'
              : '<span class="ana-dot" style="background:var(--ink3);opacity:0.45"></span>';
            return '<tr>' +
              '<td>' + dotHtml + '<b>#' + (idx + 1) + ' ' + it.code + '</b><span style="color:var(--ink2)">' + nmTxt + '</span></td>' +
              '<td><b>' + it.date + '</b></td>' +
              '<td><b style="color:var(--blue)">' + it.simPct + '%</b></td>' +
              '<td style="color:var(--ink2)">路径 ' + it.pathPct + '% · 指标 ' + it.statePct + '%</td>' +
              '<td style="color:' + c5 + ';font-weight:700">' + fmtSgn(it.ret5, 2, '%') + '</td>' +
              '<td style="color:' + c10 + ';font-weight:700">' + fmtSgn(it.ret10, 2, '%') + '</td>' +
              '<td style="color:' + c20 + ';font-weight:700">' + fmtSgn(it.ret20, 2, '%') + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table>' + toggleHtml;
        var tBtn = document.getElementById('btnAnaToggle20');
        if (tBtn) tBtn.onclick = function () { state.analogueExpanded = !state.analogueExpanded; drawAnaTable(); };
      }
      drawAnaTable();
    });
  }

  function updateDailyScrubAndRedraw() {
    var bars = state.dailyBars;
    if (!bars || bars.c.length < 65) {
      state.lastDailyEval = null;
      document.getElementById('dailySignalPanel').innerHTML = '日 K 数据不足（需至少 65 个交易日）';
      return;
    }
    var n = bars.c.length;
    var minIdx = Math.min(65, n - 1);
    var lim = clamp(state.dailyScrubIdx === null ? (n - 1) : state.dailyScrubIdx, minIdx, n - 1);
    state.dailyScrubIdx = lim;
    var rng = document.getElementById('dailyScrubRange');
    if (rng) { rng.min = minIdx; rng.max = n - 1; rng.value = lim; }
    var lbl = document.getElementById('dailyScrubLabel');
    if (lbl) lbl.textContent = (lim === n - 1) ? ('最新 ' + bars.d[lim]) : ('回放 ' + bars.d[lim] + ' / ' + bars.d[n - 1]);

    var isHist = lim < n - 1;
    var daysBack = (n - 1) - lim;
    var targetDt = bars.d[lim];
    var subBars = isHist ? sliceDailyBars(bars, lim) : bars;

    // Past-5-Day Hybrid Daily-K + Intraday Replay: match exact targetDt session from 10D intraday pool!
    var matchedSess = null;
    if (!isHist) {
      matchedSess = state.liveIntraSess || state.intraSess;
    } else if (daysBack <= 5) {
      if (state.liveIntraSess && state.liveIntraSess.d === targetDt) matchedSess = state.liveIntraSess;
      else if (Array.isArray(state.intraSessions)) {
        for (var si = state.intraSessions.length - 1; si >= 0; si--) {
          if (state.intraSessions[si] && state.intraSessions[si].d === targetDt) {
            matchedSess = state.intraSessions[si];
            break;
          }
        }
      }
    }

    var switchedIntra = false;
    var matchedIntraEval = null;
    if (matchedSess) {
      matchedSess = enrichIntraSession(matchedSess, state.sym, bars);
      if (state.intraSess !== matchedSess) {
        state.intraSess = matchedSess;
        state.scrubIdx = matchedSess.t.length - 1;
        switchedIntra = true;
      }
      var iLim = clamp(state.scrubIdx === null ? (matchedSess.t.length - 1) : state.scrubIdx, Math.min(14, matchedSess.t.length - 1), matchedSess.t.length - 1);
      var dCtxM = getStrictD1DailyCtx(bars, matchedSess.d);
      matchedIntraEval = evaluateIntradayFusion(matchedSess, iLim, dCtxM);
      state.lastIntraEval = matchedIntraEval;
    } else if (isHist && state.liveIntraSess && state.intraSess !== state.liveIntraSess) {
      // Reset Module 2 cleanly back to live session when scrubbing beyond the 5-day hybrid window
      state.intraSess = state.liveIntraSess;
      state.scrubIdx = state.liveIntraSess.t.length - 1;
      switchedIntra = true;
      var dCtxR = getStrictD1DailyCtx(bars, state.liveIntraSess.d);
      state.lastIntraEval = evaluateIntradayFusion(state.liveIntraSess, state.scrubIdx, dCtxR);
    }

    var dE = evaluateDaily20D(subBars);
    if (dE) {
      dE.lim = lim;
      dE.isHist = isHist;
      dE.t0Date = targetDt;
      dE.hasMatchedIntra = !!(matchedSess && matchedIntraEval);
      if (isHist) {
        var fwdEnd = Math.min(n - 1, lim + 20);
        dE.actualFwdDays = fwdEnd - lim;
        dE.fwdDate = bars.d[fwdEnd];
        dE.actualFwdRet = bars.c[lim] > 0 ? ((bars.c[fwdEnd] / bars.c[lim] - 1) * 100) : null;
        var bFwd = getPitBenchSpanRet(state.models && state.models.daily_20d, dE.mktKey, targetDt, dE.fwdDate);
        dE.actualBenchFwdRet = bFwd;
        dE.actualExcessFwdRet = (dE.actualFwdRet !== null && bFwd !== null) ? (dE.actualFwdRet - bFwd) : null;
      } else {
        dE.actualFwdDays = 0;
        dE.fwdDate = targetDt;
        dE.actualFwdRet = null;
        dE.actualBenchFwdRet = null;
        dE.actualExcessFwdRet = null;
      }
    }
    state.lastDailyEval = dE;
    if (dE) {
      renderDailyChart();
      renderDailySignalPanel();
      renderDailyT0Checkup(subBars, dE);
      if (state.analogueOpen) renderAnaloguesPanel();
    }
    var activeIntra = state.intraSess;
    if (activeIntra && (switchedIntra || (matchedSess && isHist))) {
      var nI = activeIntra.t.length;
      var iLim2 = clamp(state.scrubIdx === null ? (nI - 1) : state.scrubIdx, Math.min(14, nI - 1), nI - 1);
      var rngI = document.getElementById('scrubRange');
      if (rngI) { rngI.min = Math.min(14, nI - 1); rngI.max = nI - 1; rngI.value = iLim2; }
      var lblI = document.getElementById('scrubLabel');
      var showHistPrefix = !!(matchedSess && isHist);
      if (lblI) lblI.textContent = (showHistPrefix ? (activeIntra.d + ' ') : '') + ((iLim2 === nI - 1) ? ('最新 ' + activeIntra.t[iLim2]) : ('回放 ' + activeIntra.t[iLim2] + ' / ' + activeIntra.t[nI - 1]));
      renderIntradayChart();
      renderIntradaySignalPanel();
    }
    renderResonanceBanner();
  }

  function updateScrubAndRedraw() {
    var sess = state.intraSess;
    if (!sess) return;
    var n = sess.t.length;
    var lim = clamp(state.scrubIdx === null ? (n - 1) : state.scrubIdx, Math.min(14, n - 1), n - 1);
    state.scrubIdx = lim;
    var rng = document.getElementById('scrubRange');
    rng.min = Math.min(14, n - 1);
    rng.max = n - 1;
    rng.value = lim;
    var isHistDay = !!(state.lastDailyEval && state.lastDailyEval.isHist && state.lastDailyEval.t0Date === sess.d);
    document.getElementById('scrubLabel').textContent = (isHistDay ? (sess.d + ' ') : '') + ((lim === n - 1) ? ('最新 ' + sess.t[lim]) : ('回放 ' + sess.t[lim] + ' / ' + sess.t[n - 1]));

    var dCtx = getStrictD1DailyCtx(state.dailyBars, sess.d);
    state.lastIntraEval = evaluateIntradayFusion(sess, lim, dCtx);
    renderResonanceBanner();
    renderIntradayChart();
    renderIntradaySignalPanel();
  }

  function mergeQuoteIntoDaily(dBars, q) {
    if (!dBars || !q || !(q.px > 0) || !dBars.c || !dBars.c.length) return;
    var dm = String(q.time || '').match(/(\d{4})[-\/]?(\d{2})[-\/]?(\d{2})/);
    var qDate = dm ? (dm[1] + '-' + dm[2] + '-' + dm[3]) : '';
    var li = dBars.c.length - 1;
    var lastD = dBars.d[li];
    var refPrev = (qDate && qDate > lastD) ? dBars.c[li] : (li > 0 ? dBars.c[li - 1] : dBars.c[li]);
    var scale = 1.0;
    if (refPrev > 0 && q.pc > 0 && Math.abs(q.pc / refPrev - 1) > 0.08) {
      var ratio = refPrev / q.pc;
      if (ratio > 0.15 && ratio < 6.0) scale = ratio;
      else return; // Skip incompatible adjustment/split scale instead of injecting fake cliff
    } else if (refPrev > 0 && Math.abs(q.px / refPrev - 1) > 0.38) {
      return;
    }
    var qPx = q.px * scale, qOp = (q.open || q.px) * scale, qHi = Math.max(q.high || q.px, q.px, q.open || q.px) * scale, qLo = Math.min(q.low > 0 ? q.low : q.px, q.px, q.open || q.px) * scale;
    if (qDate && qDate > lastD) {
      dBars.d.push(qDate);
      dBars.o.push(qOp);
      dBars.h.push(qHi);
      dBars.l.push(qLo);
      dBars.c.push(qPx);
      dBars.v.push(q.vol || dBars.v[li]);
    } else if (qDate && qDate === lastD) {
      dBars.c[li] = qPx;
      if (qHi > dBars.h[li]) dBars.h[li] = qHi;
      if (qLo > 0 && qLo < dBars.l[li]) dBars.l[li] = qLo;
    }
  }

  function loadTicker(rawQuery, forceRefresh) {
    var sym = parseSymbol(rawQuery);
    if (!sym) {
      document.getElementById('resAdvice').textContent = '无法识别代码「' + rawQuery + '」，请输入标准 A/港/美股代码（如 NVDA、00700、600519）或龙头中文名。';
      return;
    }
    var mySeq = ++reqSeq;
    state.sym = sym;
    document.getElementById('tickerInput').value = sym.code;
    renderWatchlist();

    try {
      var u = new URL(window.location.href);
      u.searchParams.set('code', sym.code);
      window.history.replaceState(null, '', u.toString());
    } catch (e) {}

    // Instant <25ms watchlist switching from 3-min memory cache
    var cached = !forceRefresh && TICKER_CACHE[sym.code];
    if (cached && (Date.now() - cached.ts) < CACHE_TTL_MS) {
      state.quote = cached.quote;
      if (cached.name) sym.name = cached.name;
      state.dailyBars = cached.dailyBars;
      state.liveIntraSess = cached.liveIntraSess || cached.intraSess;
      state.intraSess = state.liveIntraSess;
      state.intraSessions = cached.intraSessions || null;
      state.dailyScrubIdx = state.dailyBars ? (state.dailyBars.c.length - 1) : null;
      state.scrubIdx = state.intraSess ? (state.intraSess.t.length - 1) : null;
      if (state.dailyBars) { updateDailyScrubAndRedraw(); renderEarningsSection(); }
      if (state.intraSess) updateScrubAndRedraw();
      else { state.lastIntraEval = null; renderResonanceBanner(); }
      return;
    }

    document.getElementById('qName').textContent = '正在并行拉取 ' + sym.name + ' (' + sym.code + ') 实时行情…';
    state.quote = null; state.dailyBars = null; state.lastAnalogues = null; state.liveIntraSess = null; state.intraSess = null; state.intraSessions = null; state.lastDailyEval = null; state.lastIntraEval = null;

    // Launch ALL 4 streams 100% IN PARALLEL (incl. local 60D 5m history for v4.1 Past-10D memory!)
    var pQuote = fetchTencentQuoteJSONP(sym.qtCands || sym.txCands);
    var pDaily = fetchLiveDaily(sym);
    var pIntra = fetchLiveIntraday(sym);
    var pHistIntra = Promise.all([fetchLocalIntraFallback(sym), fetchLiveMultiDayIntraday(sym)]).then(function (pair) { var merged = mergeMultiDaySessions([pair[0] && pair[0].sessions, pair[1] && pair[1].sessions]); return merged.length ? { sessions: merged } : null; });

    // Progressive Render 1: Paint Daily K-Line + 20D Model the instant Daily arrives (~250ms!)
    Promise.all([pDaily, pQuote]).then(function (arr) {
      if (mySeq !== reqSeq) return;
      try {
        var dBars = arr[0], q = arr[1];
        state.quote = q;
        if (q && q.name) sym.name = q.name;
        else if (dBars && dBars.name) sym.name = dBars.name;
        mergeQuoteIntoDaily(dBars, q);
        state.dailyBars = dBars;
        state.dailyScrubIdx = dBars ? (dBars.c.length - 1) : null;
        if (dBars) {
          updateDailyScrubAndRedraw();
          renderEarningsSection();
          ensureLiveDailyBench(sym.mkt).then(function (bD) { if (mySeq === reqSeq && bD && bD.extended && state.dailyBars) updateDailyScrubAndRedraw(); });
          ensureLiveMktBench(sym.mkt).then(function (b) { if (mySeq === reqSeq && b && state.intraSess) updateScrubAndRedraw(); });
        } else {
          state.lastDailyEval = null;
          document.getElementById('dailySignalPanel').innerHTML = '未能拉取到该标的日 K 数据，请检查代码是否正确。';
          renderResonanceBanner();
        }
      } catch (err) {
        console.error('[Radar] Daily render error:', err);
        document.getElementById('dailySignalPanel').innerHTML = '日 K 渲染异常：' + (err && err.message ? err.message : String(err));
        try { renderResonanceBanner(); } catch (e2) {}
      }
    }).catch(function (err) {
      if (mySeq !== reqSeq) return;
      console.error('[Radar] Daily fetch error:', err);
      document.getElementById('dailySignalPanel').innerHTML = '日 K 拉取异常，请点击「刷新」重试。';
      try { renderResonanceBanner(); } catch (e2) {}
    });

    // Progressive Render 2: Paint Intraday Tape + Fusion Model the instant Intraday arrives!
    Promise.all([pIntra, pDaily, pHistIntra]).then(function (arr) {
      if (mySeq !== reqSeq) return;
      try {
        var sess = enrichIntraSession(arr[0], sym, arr[1]);
        if (sess && sess.name && !state.quote) sym.name = sess.name;
        state.liveIntraSess = sess;
        state.intraSess = sess;
        var mergedSess = mergeMultiDaySessions([(arr[2] && arr[2].sessions) || [], sess ? [sess] : []]);
        state.intraSessions = mergedSess.length ? mergedSess : null;
        state.scrubIdx = sess ? (sess.t.length - 1) : null;
        if (sess) {
          updateScrubAndRedraw();
        } else {
          state.lastIntraEval = null;
          document.getElementById('intraSignalPanel').innerHTML = '暂未获取到该标的日内分时数据（可能为休市或非交易标的）。';
          renderResonanceBanner();
        }
        TICKER_CACHE[sym.code] = {
          ts: Date.now(), name: sym.name,
          quote: state.quote, dailyBars: state.dailyBars, liveIntraSess: state.liveIntraSess, intraSess: state.intraSess, intraSessions: state.intraSessions
        };
      } catch (err) {
        console.error('[Radar] Intraday render error:', err);
        document.getElementById('intraSignalPanel').innerHTML = '日内分时渲染异常：' + (err && err.message ? err.message : String(err));
        try { renderResonanceBanner(); } catch (e2) {}
      }
    }).catch(function (err) {
      if (mySeq !== reqSeq) return;
      console.error('[Radar] Intraday fetch error:', err);
      document.getElementById('intraSignalPanel').innerHTML = '日内分时拉取异常，请点击「刷新」重试。';
      try { renderResonanceBanner(); } catch (e2) {}
    });
  }


  // ====== CHART 3: REAL-TIME NEXT-QUARTER EARNINGS FORECAST (v4.9.1 5-PILLAR STRICT PIT) ======
  var ERN_CACHE = { ern: {}, eeo: {}, si: {}, fa: {}, ovdv: {}, ivMeta: null, ivDates: [], ivArr: null, ivPromise: null };

  function shiftISO(iso, deltaDays) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().slice(0, 10);
  }
  function addBizDays(iso, nBiz) {
    var d = new Date(iso + 'T00:00:00Z'), added = 0;
    while (added < nBiz) {
      d.setUTCDate(d.getUTCDate() + 1);
      var wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6) added++;
    }
    return d.toISOString().slice(0, 10);
  }
  function qKeyStr(s) {
    var m = String(s || '').replace(':', '-').split('-Q');
    return (m.length === 2 && !isNaN(m[0]) && !isNaN(m[1][0])) ? (Number(m[0]) * 10 + Number(m[1][0])) : 0;
  }
  function qEndPlusDays(qk, lagDays) {
    var yr = Math.floor(qk / 10), q = qk % 10;
    var md = q === 1 ? '-03-31' : (q === 2 ? '-06-30' : (q === 3 ? '-09-30' : '-12-31'));
    return shiftISO(yr + md, lagDays);
  }
  function ensureMarketErnData(mkt) {
    var mk = (mkt === 'US' || mkt === 'HK' || mkt === 'A') ? mkt : 'US';
    var base = 'https://kaizhu2.github.io/tools/';
    function getJ(rel, store, key) {
      if (store[key]) return Promise.resolve(store[key]);
      return WBFetch.fetchJSON(base + rel).then(function (d) { store[key] = d || {}; return store[key]; }).catch(function () { store[key] = {}; return {}; });
    }
    if (!ERN_CACHE.ivPromise) {
      ERN_CACHE.ivPromise = Promise.all([
        WBFetch.fetchJSON(base + 'hvg/data/hvg_iv_meta.json').catch(function () { return null; }),
        WBFetch.fetchJSON(base + 'hs/data/hs_meta.json').catch(function () { return null; }),
        (typeof fetch === 'function' ? fetch(base + 'hvg/data/hvg_iv.bin').then(function (r) { return r.ok ? r.arrayBuffer() : null; }).catch(function () { return null; }) : Promise.resolve(null))
      ]).then(function (arr) {
        ERN_CACHE.ivMeta = arr[0] || null;
        ERN_CACHE.ivDates = (arr[1] && arr[1].dates) ? arr[1].dates : [];
        ERN_CACHE.ivArr = arr[2] ? new Float32Array(arr[2]) : null;
      });
    }
    var ps = [
      getJ('ern/data/ern_' + mk + '.json', ERN_CACHE.ern, mk),
      getJ('eeo/data/eeo_' + mk + '.json', ERN_CACHE.eeo, mk),
      getJ('si/data/si_hist_' + mk + '.json', ERN_CACHE.si, mk),
      getJ('fa/data/fa_' + mk + '.json', ERN_CACHE.fa, mk),
      mk !== 'A' ? getJ('ovdv/data/ovdv_hist_' + mk + '.json', ERN_CACHE.ovdv, mk) : Promise.resolve({}),
      ERN_CACHE.ivPromise
    ];
    return Promise.all(ps);
  }

  function estimateNextEarningsDate(ernRows, lastDt) {
    if (!ernRows || !ernRows.length) {
      return { date: addBizDays(lastDt, 32), label: '预估下季财报窗口', isEst: true, nextPeriod: '下季财报', recent: [] };
    }
    var sorted = ernRows.filter(function (r) { return r && r.d; }).slice().sort(function (a, b) { return a.d < b.d ? -1 : (a.d > b.d ? 1 : 0); });
    // If there is already a scheduled future date > lastDt
    for (var i = 0; i < sorted.length; i++) {
      if (sorted[i].d > lastDt) {
        return { date: sorted[i].d, label: (sorted[i].p || '下季财报') + ' 预定日', isEst: false, nextPeriod: sorted[i].p || '下季财报', recent: sorted.filter(function (x) { return x.d <= lastDt; }).slice(-4) };
      }
    }
    var past = sorted.filter(function (x) { return x.d <= lastDt; });
    var latest = past[past.length - 1];
    var latestQ = latest ? qKeyStr(latest.p) : 0;
    var nextQ = latestQ ? ((latestQ % 10 === 4) ? ((Math.floor(latestQ / 10) + 1) * 10 + 1) : (latestQ + 1)) : 0;
    var nextPeriod = nextQ ? (Math.floor(nextQ / 10) + ':Q' + (nextQ % 10)) : '下季财报';
    // Match same fiscal quarter 1 year prior (+365d)
    var estDt = null;
    if (nextQ) {
      var prevYrQ = nextQ - 10;
      for (var j = past.length - 1; j >= 0; j--) {
        if (qKeyStr(past[j].p) === prevYrQ) {
          estDt = shiftISO(past[j].d, 365);
          break;
        }
      }
    }
    if (!estDt && latest) estDt = shiftISO(latest.d, 91);
    while (estDt && estDt <= lastDt) estDt = shiftISO(estDt, 91);
    // Roll weekend to Monday
    if (estDt) {
      var wd = new Date(estDt + 'T00:00:00Z').getUTCDay();
      if (wd === 6) estDt = shiftISO(estDt, 2);
      else if (wd === 0) estDt = shiftISO(estDt, 1);
    }
    return { date: estDt || addBizDays(lastDt, 32), label: nextPeriod + ' 预计发布日', isEst: true, nextPeriod: nextPeriod, recent: past.slice(-4) };
  }

  function buildRadarErnOpts(sym, dBars, ernRows, asOfDt, targetErnDate) {
    var mk = sym.mkt || 'US', code = sym.code;
    var lastDt = asOfDt || dBars.d[dBars.d.length - 1];
    var cutErn = (targetErnDate && targetErnDate < lastDt) ? targetErnDate : lastDt;
    // 1. Historical realized |5D| earnings move (STRICT 8-calendar-day realization lag so T+5 r1w has ACTUALLY finished before asOfDt!)
    var cutR1w = shiftISO(cutErn, -8);
    var pastErns = (ernRows || []).filter(function (r) { return r && r.d && r.d <= cutR1w && (!targetErnDate || r.d < targetErnDate) && r.r1w !== null && r.r1w !== undefined && isFinite(r.r1w); }).sort(function (a, b) { return a.d < b.d ? -1 : 1; });
    var recent4 = pastErns.slice(-4);
    var histErnMove = recent4.length ? (recent4.reduce(function (s, r) { return s + Math.abs(Number(r.r1w)); }, 0) / recent4.length) : null;
    var lagR1w = recent4.length ? Number(recent4[recent4.length - 1].r1w) : null;

    // 2. PIT Options IV30 (strict d < lastDt)
    var iv30 = null, ivChg4w = null, ivPct1y = null;
    var ivRec = ERN_CACHE.ivMeta && ERN_CACHE.ivMeta.by_code && ERN_CACHE.ivMeta.by_code[code];
    if (ivRec && ERN_CACHE.ivArr && ERN_CACHE.ivDates.length) {
      var nD = ERN_CACHE.ivMeta.n_dates || ERN_CACHE.ivDates.length, off = ivRec.i * nD, ii = -1;
      for (var j = 0; j < ERN_CACHE.ivDates.length; j++) { if (ERN_CACHE.ivDates[j] < lastDt) ii = j; else break; }
      var cur = ii;
      while (cur >= Math.max(0, ii - 2) && !(isFinite(ERN_CACHE.ivArr[off + cur]) && ERN_CACHE.ivArr[off + cur] > 0)) cur--;
      if (cur >= Math.max(0, ii - 2) && isFinite(ERN_CACHE.ivArr[off + cur]) && ERN_CACHE.ivArr[off + cur] > 0) {
        iv30 = ERN_CACHE.ivArr[off + cur];
        if (cur >= 4 && isFinite(ERN_CACHE.ivArr[off + cur - 4]) && ERN_CACHE.ivArr[off + cur - 4] > 0) ivChg4w = iv30 - ERN_CACHE.ivArr[off + cur - 4];
        var w52 = [];
        for (var k = Math.max(0, cur - 51); k <= cur; k++) { var vx = ERN_CACHE.ivArr[off + k]; if (isFinite(vx) && vx > 0) w52.push(vx); }
        if (w52.length >= 12) ivPct1y = w52.filter(function (x) { return x <= iv30; }).length / w52.length * 100;
      }
    }

    // 3. PIT EEO Consensus (strict ym < lastDt[:7])
    var tpUpside = null, tpRev1m = null, buyRat = null, fwdPe = null;
    var eRec = ERN_CACHE.eeo[mk] && ERN_CACHE.eeo[mk][code];
    if (eRec && eRec.ym) {
      var ym0 = lastDt.slice(0, 7), ei = -1;
      for (var ie = 0; ie < eRec.ym.length; ie++) { if (eRec.ym[ie] < ym0) ei = ie; else break; }
      if (ei >= 1) {
        var ge = function (k, jj) { var a = eRec[k]; return (a && jj >= 0 && jj < a.length && a[jj] !== null && isFinite(a[jj])) ? Number(a[jj]) : null; };
        var tp0 = ge('tp', ei), tp1 = ge('tp', ei - 1), px0 = ge('px', ei), b0 = ge('buy', ei), s0 = ge('sell', ei), pe0 = ge('pe', ei);
        if (tp0 !== null && px0 > 0) tpUpside = (tp0 / px0 - 1) * 100;
        if (tp0 !== null && tp1 > 0) tpRev1m = (tp0 / tp1 - 1) * 100;
        if (b0 !== null && s0 !== null) buyRat = b0 / Math.max(1, b0 + s0);
        if (pe0 !== null && pe0 > 0) fwdPe = pe0;
      }
    }

    // 4. PIT OVDV 5Y Skew/PCR (strict d < lastDt)
    var optSk = null, optPcr = null, optPcrChg1m = null;
    var oRec = ERN_CACHE.ovdv[mk] && ERN_CACHE.ovdv[mk][code];
    if (oRec && oRec.d) {
      var oi = -1;
      for (var io = 0; io < oRec.d.length; io++) { if (oRec.d[io] < lastDt) oi = io; else break; }
      if (oi >= 1) {
        var go = function (k, jj) { var a = oRec[k]; return (a && jj >= 0 && jj < a.length && a[jj] !== null && isFinite(a[jj])) ? Number(a[jj]) : null; };
        optSk = go('sk', oi); optPcr = go('pcr', oi);
        var p1 = go('pcr', oi - 1);
        if (optPcr !== null && p1 !== null) optPcrChg1m = optPcr - p1;
      }
    }

    // 5. PIT SI (strict real-world disclosure lag: US -12d, HK -8d, A -2d)
    var siPct = null, rzPct = null;
    var sRec = ERN_CACHE.si[mk] && ERN_CACHE.si[mk][code];
    if (sRec && sRec.d) {
      var lagD = mk === 'US' ? -12 : (mk === 'HK' ? -8 : -2);
      var cut = shiftISO(lastDt, lagD), sii = -1;
      for (var is = 0; is < sRec.d.length; is++) { if (sRec.d[is] <= cut) sii = is; else break; }
      if (sii >= 0) {
        if (sRec.si && sRec.si[sii] !== null && isFinite(sRec.si[sii])) siPct = Number(sRec.si[sii]);
        if (sRec.rz && sRec.rz[sii] !== null && isFinite(sRec.rz[sii])) rzPct = Number(sRec.rz[sii]);
      }
    }

    // 6. PIT FA ROE QoQ (strict: prior quarter announced < lastDt, or fallback US +45d / A&HK +91d <= lastDt)
    var roeChg = null;
    var fRec = ERN_CACHE.fa[mk] && ERN_CACHE.fa[mk][code];
    if (fRec && fRec.q && fRec.roe) {
      var qAnnMap = {};
      (ernRows || []).forEach(function (er) {
        var ek = er && er.p ? qKeyStr(er.p) : 0;
        if (ek && er.d) qAnnMap[ek] = String(er.d).slice(0, 10);
      });
      var faLag = mk === 'US' ? 45 : 91;
      var fi = -1;
      for (var iq = 0; iq < fRec.q.length; iq++) {
        var qk = qKeyStr(fRec.q[iq]);
        if (!qk) continue;
        var annDt = qAnnMap[qk];
        var okPit = annDt ? (annDt < lastDt) : (qEndPlusDays(qk, faLag) <= lastDt);
        if (okPit) fi = iq;
      }
      if (fi >= 1 && fRec.roe[fi] !== null && fRec.roe[fi - 1] !== null && isFinite(fRec.roe[fi]) && isFinite(fRec.roe[fi - 1])) {
        roeChg = Number(fRec.roe[fi]) - Number(fRec.roe[fi - 1]);
      }
    }

    return {
      market: mk, histErnMove: histErnMove, lagR1w: lagR1w,
      iv30: iv30, ivChg4w: ivChg4w, ivPct1y: ivPct1y,
      tpUpside: tpUpside, tpRev1m: tpRev1m, buyRat: buyRat, fwdPe: fwdPe,
      optSk: optSk, optPcr: optPcr, optPcrChg1m: optPcrChg1m,
      roeChg: roeChg, siPct: siPct, rzPct: rzPct
    };
  }

  function findBarIdxGte(dts, target) {
    var lo = 0, hi = dts.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (dts[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function buildErnCycles(ernRows, db, nextInfo, mkt) {
    var dts = db.d || [], n = dts.length;
    var out = [];
    if (n >= 70 && Array.isArray(ernRows)) {
      var sorted = ernRows.filter(function (r) { return r && r.d; }).slice().sort(function (a, b) { return a.d < b.d ? -1 : 1; });
      sorted.forEach(function (r) {
        var ed = String(r.d).slice(0, 10);
        if (ed > dts[n - 2] || ed < dts[66]) return;
        var eIdx = findBarIdxGte(dts, ed);
        var tm = String(r.t || r.tm || '').trim();
        var isAmc = (mkt === 'US' && tm >= '16:00') || ((mkt === 'HK' || mkt === 'A') && tm >= '15:00');
        var preD0Idx = (dts[eIdx] === ed && isAmc) ? eIdx : (eIdx - 1);
        if (preD0Idx >= 65 && preD0Idx <= n - 2) {
          out.push({
            isLive: false,
            date: ed,
            period: r.p || ed,
            label: (r.p || ed) + ' 历史财报' + (isAmc ? ' (盘后)' : ''),
            ernIdx: eIdx,
            preD0Idx: preD0Idx,
            isAmc: isAmc,
            row: r
          });
        }
      });
    }
    out.push({
      isLive: true,
      date: nextInfo.date,
      period: nextInfo.nextPeriod,
      label: nextInfo.label,
      ernIdx: -1,
      preD0Idx: -1,
      isAmc: false,
      row: null
    });
    return out;
  }

  function renderEarningsSection() {
    var dBars = state.dailyBars, sym = state.sym;
    var panel = document.getElementById('ernSignalPanel');
    var cdEl = document.getElementById('ernCountdown');
    var titleEl = document.getElementById('ernTitle');
    if (!panel || !dBars || !sym || !dBars.c || dBars.c.length < 65) return;

    var mySymCode = sym.code;
    ensureMarketErnData(sym.mkt).then(function () {
      if (!state.sym || state.sym.code !== mySymCode || !state.dailyBars) return;
      var db = state.dailyBars;
      var nAll = db.c.length;
      var ohlcAll = db.c.map(function (cl, i) { return [db.o[i], cl, db.l[i], db.h[i]]; });
      var liveLastDt = db.d[nAll - 1];
      var ernRows = (ERN_CACHE.ern[sym.mkt] && ERN_CACHE.ern[sym.mkt][sym.code]) || [];
      var nextInfo = estimateNextEarningsDate(ernRows, liveLastDt);
      var cycles = buildErnCycles(ernRows, db, nextInfo, sym.mkt);
      state.ernCycles = cycles;
      if (state.ernSymCode !== mySymCode || state.ernCycleIdx < 0 || state.ernCycleIdx >= cycles.length) {
        state.ernSymCode = mySymCode;
        state.ernCycleIdx = cycles.length - 1;
        state.ernLeadOffset = 0;
      }

      var cyc = cycles[state.ernCycleIdx];
      var d0Idx = cyc.isLive ? (nAll - 1) : Math.max(65, cyc.preD0Idx);
      var maxBack = Math.min(22, Math.max(0, d0Idx - 65));
      var leadOff = clamp(state.ernLeadOffset || 0, -maxBack, 0);
      state.ernLeadOffset = leadOff;
      var asOfIdx = d0Idx + leadOff;
      var asOfDt = db.d[asOfIdx], asOfPx = db.c[asOfIdx];

      // Update cycle & scrubber UI controls
      var prevBtn = document.getElementById('btnErnPrev');
      var nextBtn = document.getElementById('btnErnNext');
      var cycLbl = document.getElementById('ernCycleLabel');
      var rng = document.getElementById('ernScrubRange');
      var scLbl = document.getElementById('ernScrubLabel');
      if (prevBtn) prevBtn.disabled = (state.ernCycleIdx <= 0);
      if (nextBtn) nextBtn.disabled = (state.ernCycleIdx >= cycles.length - 1);
      if (cycLbl) {
        cycLbl.textContent = cyc.isLive
          ? ('下季实盘 · ' + cyc.period + ' (' + (state.ernCycleIdx + 1) + '/' + cycles.length + ')')
          : ('历史回溯 · ' + cyc.period + ' (' + (state.ernCycleIdx + 1) + '/' + cycles.length + ')');
      }
      if (rng) { rng.min = String(-maxBack); rng.max = '0'; rng.value = String(leadOff); }
      var bizDiff = cyc.isLive
        ? Math.max(0, Math.round(Math.max(1, (new Date(cyc.date + 'T00:00:00Z') - new Date(asOfDt + 'T00:00:00Z')) / 86400000) * 5 / 7))
        : Math.max(0, d0Idx - asOfIdx);
      var dDiff = Math.max(1, Math.round((new Date(cyc.date + 'T00:00:00Z') - new Date(asOfDt + 'T00:00:00Z')) / 86400000));
      if (scLbl) {
        scLbl.textContent = (leadOff === 0 ? (cyc.isLive ? '最新 ' : 'D-0 ') : ('D' + leadOff + ' ')) + asOfDt;
      }

      // STRICTLY PIT: physically slice OHLC & volume to [0..asOfIdx] so zero future bars can ever leak!
      var ohlcPit = ohlcAll.slice(0, asOfIdx + 1);
      var volPit = db.v.slice(0, asOfIdx + 1);
      var ernOpts = buildRadarErnOpts(sym, db, ernRows, asOfDt, cyc.date);
      ernOpts.horizonDays = bizDiff;
      var ev = (window.WBCoach && WBCoach.evaluateEarningsPre) ? WBCoach.evaluateEarningsPre(ohlcPit, volPit, asOfIdx, ernOpts) : null;
      if (!ev) {
        panel.innerHTML = '财报模型尚未就绪，请稍后刷新。';
        return;
      }

      if (cdEl) {
        cdEl.textContent = cyc.isLive
          ? (cyc.label + '：' + cyc.date + '（截点 ' + asOfDt + ' · 约 ' + dDiff + ' 天后）')
          : ('历史周期：' + cyc.period + ' (' + cyc.date + ') · 预测截点 ' + asOfDt + ' (D' + (leadOff === 0 ? '-0' : leadOff) + ')');
      }
      if (titleEl) {
        titleEl.textContent = '三、' + sym.name + ' (' + sym.code + ') ' + (cyc.isLive ? '下季财报实时预判' : ('历史财报回溯 [' + cyc.period + ']')) + '（日 K + 财报前1月滑块 · 零未来泄露）';
      }

      // Build Chart 3: Candlestick K-line up to asOfIdx + Projection/Cone + optional actual post-asOfDt verification line
      var ud = upDownColors();
      var col1 = ev.win1d >= 52 ? ud.up : (ev.win1d <= 46 ? ud.dn : '#3b82f6');
      var col5 = ev.win5d >= 52 ? ud.up : (ev.win5d <= 46 ? ud.dn : '#3b82f6');
      var p1Px = +(asOfPx * (1 + ev.avg1d / 100)).toFixed(2);
      var p5Px = +(asOfPx * (1 + ev.avg5d / 100)).toFixed(2);
      var hi1Px = +(asOfPx * (1 + ev.avgAbs1d / 100)).toFixed(2);
      var lo1Px = +(asOfPx * (1 - ev.avgAbs1d / 100)).toFixed(2);
      var hi5Px = +(asOfPx * (1 + ev.avgAbs5d / 100)).toFixed(2);
      var lo5Px = +(asOfPx * (1 - ev.avgAbs5d / 100)).toFixed(2);

      var winStart = Math.max(0, d0Idx - 48);
      var xLbls = [], kData = [], actualLine = [], projMid = [], coneHi = [], coneLo = [];
      var ernXIdx = -1, t1XIdx = -1, t5XIdx = -1, asOfXIdx = asOfIdx - winStart;
      var verifyHtml = '';

      if (!cyc.isLive) {
        var winEnd = Math.min(nAll - 1, d0Idx + 6);
        for (var i = winStart; i <= winEnd; i++) {
          var lbl = db.d[i].slice(5);
          if (i === d0Idx) lbl = '📅 ' + lbl;
          xLbls.push(lbl);
          if (i <= asOfIdx) {
            kData.push(ohlcAll[i]);
            actualLine.push(i === asOfIdx ? db.c[i] : null);
          } else {
            kData.push('-');
            actualLine.push(state.ernShowVerify ? db.c[i] : null);
          }
          projMid.push(null); coneHi.push(null); coneLo.push(null);
        }
        ernXIdx = d0Idx - winStart;
        t1XIdx = Math.min(xLbls.length - 1, ernXIdx + 1);
        t5XIdx = Math.min(xLbls.length - 1, ernXIdx + 5);
        // Anchor projection cone off asOfPx (purely known at prediction cut-off asOfDt!)
        projMid[asOfXIdx] = asOfPx;
        projMid[ernXIdx] = asOfPx;
        projMid[t1XIdx] = p1Px;
        projMid[t5XIdx] = p5Px;
        coneHi[ernXIdx] = asOfPx; coneLo[ernXIdx] = asOfPx;
        coneHi[t1XIdx] = hi1Px; coneLo[t1XIdx] = lo1Px;
        coneHi[t5XIdx] = hi5Px; coneLo[t5XIdx] = lo5Px;

        // Exact AMC/BMO post-earnings accuracy verification (T+1 = d0Idx+1, T+5 = d0Idx+5 from D-0 pre-earnings close)
        var baseErnPx = db.c[d0Idx];
        var real1Idx = Math.min(nAll - 1, d0Idx + 1);
        var real5Idx = Math.min(nAll - 1, d0Idx + 5);
        var real1Ret = (baseErnPx > 0 && isFinite(db.c[real1Idx])) ? ((db.c[real1Idx] / baseErnPx - 1) * 100) : null;
        var real5Ret = (baseErnPx > 0 && isFinite(db.c[real5Idx])) ? ((db.c[real5Idx] / baseErnPx - 1) * 100) : null;
        var dirRel = ev.dir1Reliable !== false;
        var hit1 = (real1Ret !== null) && ((ev.win1d >= 50 && real1Ret >= 0) || (ev.win1d < 50 && real1Ret < 0));
        var hit5 = (real5Ret !== null) && ((ev.win5d >= 50 && real5Ret >= 0) || (ev.win5d < 50 && real5Ret < 0));
        var inCone = (real5Ret !== null) && (Math.abs(real5Ret) <= ev.avgAbs5d * 1.15);
        if (real1Ret !== null && real5Ret !== null) {
          var vTag1 = dirRel ? (hit1 ? '✓ 方向命中' : '✗ 方向偏差') : '⚪ 远期仅验波动';
          var vTag5 = (ev.dir5Reliable !== false) ? (hit5 ? '✓ 命中' : '✗ 偏差') : '⚪ 仅验波动';
          verifyHtml = '<div class="combo-chip ' + (!dirRel ? '' : (hit1 ? 'sniper-bull' : 'sniper-bear')) + '">' +
            '<span><b>历史回溯实证（预测日 ' + asOfDt + ' → 绩前收盘 ' + db.d[d0Idx] + (cyc.isAmc ? ' 盘后发报' : ' 盘前发报') + '）</b> · 真实 T+1: <b style="color:' + (real1Ret >= 0 ? ud.up : ud.dn) + '">' + (real1Ret >= 0 ? '+' : '') + real1Ret.toFixed(2) + '%</b> (' + vTag1 + ') · 真实 T+5: <b style="color:' + (real5Ret >= 0 ? ud.up : ud.dn) + '">' + (real5Ret >= 0 ? '+' : '') + real5Ret.toFixed(2) + '%</b> (' + vTag5 + ')</span>' +
            '<span style="font-weight:800">' + (inCone ? '✓ 落入 ±' + ev.avgAbs5d.toFixed(1) + '% 波动走廊' : '⚠ 超出波动走廊') + '</span></div>';
        }
      } else {
        for (var j = winStart; j <= nAll - 1; j++) {
          xLbls.push(db.d[j].slice(5));
          if (j <= asOfIdx) {
            kData.push(ohlcAll[j]);
            actualLine.push(j === asOfIdx ? db.c[j] : null);
          } else {
            kData.push('-');
            actualLine.push(state.ernShowVerify ? db.c[j] : null);
          }
          projMid.push(null); coneHi.push(null); coneLo.push(null);
        }
        var gapSlots = Math.min(8, Math.max(2, Math.round(bizDiff / 3)));
        for (var g = 1; g < gapSlots; g++) {
          xLbls.push(''); kData.push('-'); actualLine.push(null); projMid.push(null); coneHi.push(null); coneLo.push(null);
        }
        ernXIdx = xLbls.length;
        xLbls.push('📅 ' + cyc.date.slice(5)); kData.push('-'); actualLine.push(null); projMid.push(asOfPx); coneHi.push(asOfPx); coneLo.push(asOfPx);
        t1XIdx = xLbls.length;
        xLbls.push('绩后 T+1'); kData.push('-'); actualLine.push(null); projMid.push(p1Px); coneHi.push(hi1Px); coneLo.push(lo1Px);
        t5XIdx = xLbls.length;
        xLbls.push('绩后 T+5'); kData.push('-'); actualLine.push(null); projMid.push(p5Px); coneHi.push(hi5Px); coneLo.push(lo5Px);
        projMid[asOfXIdx] = asOfPx;
      }

      var ch = getChart('chartEarnings');
      if (ch) {
        var dark = document.documentElement.getAttribute('data-theme') === 'dark';
        var ink = dark ? '#cbd5e1' : '#334155', gridC = dark ? 'rgba(148,163,184,.14)' : 'rgba(15,23,42,.08)';
        var mLines = [
          {
            xAxis: ernXIdx,
            lineStyle: { type: 'dashed', color: '#d97706', width: 2.2 },
            label: { show: true, position: 'insideEndTop', formatter: (cyc.isLive ? '预计财报 ' : '财报日 ') + cyc.date, color: '#d97706', fontWeight: 800, fontSize: 10.5 }
          }
        ];
        if (leadOff < 0 || !cyc.isLive) {
          mLines.push({
            xAxis: asOfXIdx,
            lineStyle: { type: 'dotted', color: '#3b82f6', width: 1.8 },
            label: { show: true, position: 'insideStartTop', formatter: '预测截点 ' + asOfDt, color: '#3b82f6', fontWeight: 700, fontSize: 10 }
          });
        }
        var series = [
          {
            name: '财报周期日K (PIT截点前)', type: 'candlestick', data: kData,
            itemStyle: { color: chartUpDown().up, color0: chartUpDown().dn, borderColor: chartUpDown().up, borderColor0: chartUpDown().dn },
            markLine: { silent: false, symbol: 'none', data: mLines }
          },
          {
            name: '绩后期望路径(T+1/T+5)', type: 'line', data: projMid, connectNulls: true,
            symbol: 'circle', symbolSize: 7,
            lineStyle: { type: 'dashed', width: 2, color: col1 },
            itemStyle: { color: col1 },
            markPoint: {
              symbol: 'pin', symbolSize: 42,
              data: [
                { name: 'T+1', coord: [t1XIdx, p1Px], value: 'T+1\n' + ev.win1d.toFixed(0) + '%涨', itemStyle: { color: col1 }, label: { fontSize: 9.5, fontWeight: 800 } },
                { name: 'T+5', coord: [t5XIdx, p5Px], value: 'T+5\n' + ev.win5d.toFixed(0) + '%涨', itemStyle: { color: col5 }, label: { fontSize: 9.5, fontWeight: 800 } }
              ]
            }
          },
          { name: '预期波动上沿', type: 'line', data: coneHi, connectNulls: true, symbol: 'none', lineStyle: { type: 'dotted', width: 1.5, color: '#d97706' } },
          { name: '预期波动下沿', type: 'line', data: coneLo, connectNulls: true, symbol: 'none', lineStyle: { type: 'dotted', width: 1.5, color: '#d97706' } }
        ];
        if (state.ernShowVerify && (!cyc.isLive || leadOff < 0)) {
          series.push({
            name: '事后真实走势(验证)', type: 'line', data: actualLine, connectNulls: true, showSymbol: false,
            lineStyle: { width: 2.2, color: '#94a3b8' }
          });
        }
        ch.setOption({
          animation: false,
          tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
          legend: { top: 4, left: 10, type: 'scroll', textStyle: { color: ink, fontSize: 11 } },
          grid: { left: 58, right: 28, top: 44, bottom: 38, containLabel: true },
          xAxis: { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 10.5 }, axisLine: { lineStyle: { color: gridC } } },
          yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: gridC } } },
          series: series
        }, true);
      }

      // Render Panel 3 (strictly prior 4 quarters before cyc.date + verification banner)
      var tierCls = 'tier-q' + ev.dirQ;
      var sgn = function (v) { return (v === null || v === undefined || !isFinite(v)) ? '—' : ((v >= 0 ? '+' : '') + v.toFixed(2) + '%'); };
      var priorCut = shiftISO(asOfDt, -8);
      var prior4 = ernRows.filter(function (r) { return r && r.d && r.d < cyc.date && r.d <= priorCut; }).sort(function (a, b) { return a.d < b.d ? -1 : 1; }).slice(-4);
      var recentHtml = prior4.length
        ? prior4.slice().reverse().map(function (rr) {
            var r1w = (rr.r1w !== null && rr.r1w !== undefined && isFinite(rr.r1w)) ? Number(rr.r1w) : null;
            var rc = r1w === null ? 'var(--ink2)' : (r1w >= 0 ? ud.up : ud.dn);
            return '<div class="combo-chip"><span><b>' + (rr.p || rr.d) + '</b> (' + rr.d + ') · EPS同比 ' + (rr.yoy !== null && rr.yoy !== undefined ? ((rr.yoy >= 0 ? '+' : '') + Number(rr.yoy).toFixed(1) + '%') : '—') + '</span><span style="font-weight:800;color:' + rc + '">绩后1W ' + (r1w !== null ? ((r1w >= 0 ? '+' : '') + r1w.toFixed(1) + '%') : '—') + '</span></div>';
          }).join('')
        : '<div class="combo-chip"><span>暂无该截点前已完整兑现（满8天）的历史季报记录，模型已按严格 PIT 量价 + 波动结构打分。</span></div>';

      var dir1Ok = ev.dir1Reliable !== false;
      var dir5Ok = ev.dir5Reliable !== false;
      var farNote = !dir1Ok ? '<div class="combo-chip"><span><b>ℹ 远期窗口诚实降级 (' + (ev.horizonLabel || 'D-23+') + ')</b> · 距财报超过 3 周，2026 OOS 方向 IC 接近 0（无显著方向预测优势），当前<b>仅提供 ±' + ev.avgAbs5d.toFixed(1) + '% 波动走廊参考（Vol OOS IC +' + ev.oosIcVol.toFixed(3) + '）</b>，临近考前 2 周将自动激活方向模型。</span></div>' : '';
      var covNote = (dir1Ok && !ev.hasIv && !ev.hasEeo)
        ? '<div class="combo-chip"><span><b>ℹ 非覆盖标的诚实提示</b> · 该标的暂无期权隐波（IV）与卖方一致预期（EEO）覆盖；1,496 股消融证实无覆盖标的的财报方向 Alpha 较弱，建议<b>以 ±' + ev.avgAbs5d.toFixed(1) + '% 波动走廊（全市场 OOS IC +0.350）为主参考</b>。</span></div>'
        : '';
      var ernSetupsHtml = (Array.isArray(ev.hitSetups) && ev.hitSetups.length)
        ? ev.hitSetups.map(function (st) {
            return '<div class="combo-chip ' + (st.bull ? 'sniper-bull' : 'sniper-bear') + '">' +
              '<span><b>' + (st.bull ? '🎯 ' : '🚨 ') + st.name + '</b>（' + st.rule + '）</span>' +
              '<span style="font-weight:800">' + st.horizon + ' OOS ' + (st.isShortWin ? '下跌 ' : '胜率 ') + st.win_oos + '% · 均益 ' + fmtSgn(st.avg_oos, 2, '%') + ' (n=' + st.n_oos + ')</span>' +
            '</div>';
          }).join('')
        : '';
      var alertHtml = verifyHtml + farNote + covNote + ernSetupsHtml + (ev.alert && !ernSetupsHtml
        ? '<div class="combo-chip ' + (ev.alert.tone === 'bull' ? 'sniper-bull' : 'sniper-bear') + '"><span style="font-weight:800">' + ev.alert.tag + '</span><span>' + ev.alert.desc + '</span></div>'
        : (!ernSetupsHtml ? '<div class="combo-chip"><span><b>当前财报前形态常规</b> · 未触发极端拥挤/暴动雷区标签</span><span>可结合波动走廊与仓位纪律管理风险</span></div>' : ''));

      panel.innerHTML =
        '<div class="sig-top">' +
          '<span class="tier-badge ' + (dir1Ok ? tierCls : 'tier-q3') + '">v7.0 滚动模型 [' + (ev.horizonLabel || 'D-0') + '] · ' + (dir1Ok ? ('T+1 ' + ev.dirLabel) : '远期方向中性(仅看波动)') + '</span>' +
          '<span class="tier-badge tier-q' + (6 - ev.volQ) + '">波动 ' + ev.volLabel + '</span>' +
          '<div class="prob-kpis">' +
            '<div class="pk"><div class="pkl">绩后 T+1 上涨概率</div><div class="pkv" style="color:' + (dir1Ok ? col1 : 'var(--ink3)') + '">' + (dir1Ok ? (ev.win1d.toFixed(1) + '% <span style="font-size:11px;font-weight:600">(' + sgn(ev.avg1d) + ')</span>') : '远期无优势') + '</div></div>' +
            '<div class="pk"><div class="pkl">绩后 T+5 上涨概率</div><div class="pkv" style="color:' + (dir5Ok ? col5 : 'var(--ink3)') + '">' + (dir5Ok ? (ev.win5d.toFixed(1) + '% <span style="font-size:11px;font-weight:600">(' + sgn(ev.avg5d) + ')</span>') : '远期无优势') + '</div></div>' +
            '<div class="pk"><div class="pkl">预期 5D 波动幅度</div><div class="pkv" style="color:#d97706">±' + ev.avgAbs5d.toFixed(1) + '% <span style="font-size:11px;font-weight:600">(≥8%概率 ' + ev.big8Prob.toFixed(0) + '%)</span></div></div>' +
            '<div class="pk"><div class="pkl">' + (cyc.isLive ? '预计业绩发布日' : '历史业绩发布日') + '</div><div class="pkv">' + cyc.date + '</div></div>' +
          '</div>' +
        '</div>' +
        '<div class="sig-grid">' +
          '<div class="sig-box"><h4><span>五维严格 PIT 因子体检（截点 ' + asOfDt + ' · 零未来泄露）</span><span style="font-weight:600;color:var(--ink3)">OOS: T+1 ' + (ev.oosIc1d >= 0 ? '+' : '') + ev.oosIc1d.toFixed(3) + ' / 波动 +' + ev.oosIcVol.toFixed(3) + '</span></h4>' +
            '<div class="plan-grid">' +
              '<div class="plan-cell"><div class="pl">期权隐波与曲面 (d &lt; ' + asOfDt + ')</div><div class="pv">' + (ev.hasIv ? ('IV30 ' + ev.iv30 + '% · VRP ' + (ev.vrp >= 0 ? '+' : '') + ev.vrp + '%') : ('RV5/20 ' + ev.rv5_20 + 'x')) + '</div><div class="ps">' + (ev.hasIv ? ('1Y分位 ' + (ev.ivPct1y !== null ? ev.ivPct1y + '%' : '—') + (ev.optSk !== null ? ' · Skew ' + ev.optSk + '%' : '') + (ev.optPcr !== null ? ' · PCR ' + ev.optPcr : '')) : '无期权市场自动以波动期限结构锚定') + '</div></div>' +
              '<div class="plan-cell"><div class="pl">卖方一致预期 (PIT上月末)</div><div class="pv">' + (ev.hasEeo ? ('目标价空间 ' + (ev.tpUpside !== null ? ((ev.tpUpside >= 0 ? '+' : '') + ev.tpUpside + '%') : '—')) : '无月度覆盖') + '</div><div class="ps">' + (ev.hasEeo ? ('1M目标价 ' + (ev.tpRev1m !== null ? ((ev.tpRev1m >= 0 ? '+' : '') + ev.tpRev1m + '%') : '—') + ' · 买入 ' + (ev.buyRat !== null ? ev.buyRat + '%' : '—') + ' · PE ' + (ev.fwdPe !== null ? ev.fwdPe + 'x' : '—')) : '按中性预期锚定') + '</div></div>' +
              '<div class="plan-cell"><div class="pl">基本面与做空/两融 (含披露延迟)</div><div class="pv">ROE环比 ' + (ev.roeChg !== null ? ((ev.roeChg >= 0 ? '+' : '') + ev.roeChg + 'pt') : '—') + '</div><div class="ps">' + (ev.siPct !== null ? ('做空占比 ' + ev.siPct + '% (滞后' + (sym.mkt === 'US' ? '12d' : '8d') + ')') : (ev.rzPct !== null ? ('A股融资 ' + ev.rzPct + '% (T+1)') : '无做空/融资覆盖')) + '</div></div>' +
              '<div class="plan-cell"><div class="pl">核心驱动因子</div><div class="pv" style="font-size:12px">T+1: ' + (ev.dirDrivers || '均衡') + '</div><div class="ps">波动: ' + (ev.volDrivers || '均衡') + '</div></div>' +
            '</div>' +
          '</div>' +
          '<div class="sig-box"><h4><span>实证验证 &amp; 截点前 4 季真实反应</span><span style="font-weight:600;color:var(--ink3)">' + cyc.period + '</span></h4>' +
            alertHtml + recentHtml +
          '</div>' +
        '</div>';
    }).catch(function () {
      if (panel) panel.innerHTML = '财报扩展数据加载超时，请点击「刷新实盘」重试。';
    });
  }

  function bindEvents() {
    var inp = document.getElementById('tickerInput');
    var drop = document.getElementById('acDrop');

    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q || !state.dailyIndex) { drop.classList.remove('open'); return; }
      var hits = state.dailyIndex.items.filter(function (x) {
        return x.c.toUpperCase().indexOf(q) !== -1 || x.n.toUpperCase().indexOf(q) !== -1 || (x.s && x.s.indexOf(q) !== -1);
      }).slice(0, 12);
      if (!hits.length) {
        drop.innerHTML = '<div class="ac-item" data-pick="' + q + '"><span class="ac-code">' + q + '</span><span>按回车直接实时查询全市场代码</span><span class="ac-mkt">LIVE</span></div>';
      } else {
        drop.innerHTML = hits.map(function (x) {
          return '<div class="ac-item" data-pick="' + x.c + '"><span class="ac-code">' + x.c + '</span><span style="flex:1">' + x.n + '</span><span class="ac-mkt">' + x.m + ' · ' + x.s + '</span></div>';
        }).join('');
      }
      drop.querySelectorAll('.ac-item').forEach(function (el) {
        el.onclick = function () {
          drop.classList.remove('open');
          loadTicker(el.getAttribute('data-pick'));
        };
      });
      drop.classList.add('open');
    });

    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { drop.classList.remove('open'); loadTicker(inp.value); }
    });
    document.addEventListener('click', function (e) { if (!e.target.closest('.search-box')) drop.classList.remove('open'); });
    document.getElementById('btnGo').onclick = function () { drop.classList.remove('open'); loadTicker(inp.value); };
    document.getElementById('btnRefresh').onclick = function () { if (state.sym) loadTicker(state.sym.code, true); };
    document.getElementById('btnStar').onclick = function () {
      if (!state.sym) return;
      var c = state.sym.code;
      var idx = state.watchlist.indexOf(c);
      if (idx === -1) state.watchlist.unshift(c);
      else if (state.watchlist.length > 1) state.watchlist.splice(idx, 1);
      state.watchlist = state.watchlist.slice(0, 14);
      saveWatchlist();
      renderWatchlist();
    };

    document.querySelectorAll('#dailyIndBar button[data-dind]').forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-dind');
        state.dailyPrefs[k] = !state.dailyPrefs[k];
        b.classList.toggle('on', state.dailyPrefs[k]);
        renderDailyChart();
      };
    });
    document.querySelectorAll('#intraModeBar button[data-iv]').forEach(function (b) {
      b.onclick = function () {
        state.intraView = b.getAttribute('data-iv');
        document.querySelectorAll('#intraModeBar button[data-iv]').forEach(function (x) { x.classList.toggle('on', x === b); });
        renderIntradayChart();
      };
    });
    document.querySelectorAll('#intraModeBar button[data-iind]').forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-iind');
        state.intraPrefs[k] = !state.intraPrefs[k];
        b.classList.toggle('on', state.intraPrefs[k]);
        renderIntradayChart();
      };
    });

    var dRng = document.getElementById('dailyScrubRange');
    if (dRng) {
      dRng.addEventListener('input', function (e) {
        state.dailyScrubIdx = parseInt(e.target.value, 10);
        updateDailyScrubAndRedraw();
      });
    }
    var dChk = document.getElementById('chkDailyVerify');
    if (dChk) {
      dChk.addEventListener('change', function (e) {
        state.showDailyVerify = !!e.target.checked;
        if (state.dailyBars) { renderDailyChart(); renderDailySignalPanel(); }
      });
    }
    var btnAna = document.getElementById('btnAnalogues');
    var btnAnaClose = document.getElementById('btnCloseAnalogues');
    var anaPanel = document.getElementById('analoguePanel');
    if (btnAna && anaPanel) {
      btnAna.onclick = function () {
        state.analogueOpen = !state.analogueOpen;
        anaPanel.classList.toggle('open', state.analogueOpen);
        btnAna.classList.toggle('on', state.analogueOpen);
        if (state.analogueOpen) renderAnaloguesPanel();
        else { state.lastAnalogues = null; renderDailyChart(); }
      };
    }
    if (btnAnaClose && anaPanel && btnAna) {
      btnAnaClose.onclick = function () {
        state.analogueOpen = false;
        state.lastAnalogues = null;
        anaPanel.classList.remove('open');
        btnAna.classList.remove('on');
        renderDailyChart();
      };
    }
    var btnScopeCross = document.getElementById('btnAnaScopeCross');
    var btnScopeSelf = document.getElementById('btnAnaScopeSelf');
    if (btnScopeCross) btnScopeCross.onclick = function () { state.analogueScope = 'cross'; renderAnaloguesPanel(); };
    if (btnScopeSelf) btnScopeSelf.onclick = function () { state.analogueScope = 'self'; renderAnaloguesPanel(); };
    var dNow = document.getElementById('btnDailyScrubNow');
    if (dNow) {
      dNow.onclick = function () {
        if (!state.dailyBars) return;
        state.dailyScrubIdx = state.dailyBars.c.length - 1;
        updateDailyScrubAndRedraw();
      };
    }

    document.getElementById('scrubRange').addEventListener('input', function (e) {
      state.scrubIdx = parseInt(e.target.value, 10);
      updateScrubAndRedraw();
    });
    document.getElementById('chkVerify').addEventListener('change', function (e) {
      state.showVerify = !!e.target.checked;
      renderIntradayChart();
    });
    document.getElementById('btnScrubNow').onclick = function () {
      if (!state.intraSess) return;
      state.scrubIdx = state.intraSess.t.length - 1;
      updateScrubAndRedraw();
    };

    var ePrev = document.getElementById('btnErnPrev');
    if (ePrev) ePrev.onclick = function () {
      if (state.ernCycleIdx > 0) { state.ernCycleIdx -= 1; state.ernLeadOffset = 0; renderEarningsSection(); }
    };
    var eNext = document.getElementById('btnErnNext');
    if (eNext) eNext.onclick = function () {
      if (state.ernCycleIdx < state.ernCycles.length - 1) { state.ernCycleIdx += 1; state.ernLeadOffset = 0; renderEarningsSection(); }
    };
    var eRng = document.getElementById('ernScrubRange');
    if (eRng) eRng.addEventListener('input', function (e) {
      state.ernLeadOffset = parseInt(e.target.value, 10) || 0;
      renderEarningsSection();
    });
    var eChk = document.getElementById('chkErnVerify');
    if (eChk) eChk.addEventListener('change', function (e) {
      state.ernShowVerify = !!e.target.checked;
      renderEarningsSection();
    });
    var eLive = document.getElementById('btnErnLive');
    if (eLive) eLive.onclick = function () {
      if (state.ernCycles.length) { state.ernCycleIdx = state.ernCycles.length - 1; state.ernLeadOffset = 0; renderEarningsSection(); }
    };

    var onTheme = function () { renderDailyChart(); renderIntradayChart(); renderEarningsSection(); if (state.analogueOpen) renderAnaloguesPanel(); };
    var onColor = function () { renderResonanceBanner(); renderDailyChart(); renderIntradayChart(); renderDailySignalPanel(); renderIntradaySignalPanel(); renderEarningsSection(); if (state.analogueOpen) renderAnaloguesPanel(); };
    window.addEventListener('desk-theme-change', onTheme);
    window.addEventListener('wb-theme-change', onTheme);
    window.addEventListener('desk-updown-change', onColor);
    window.addEventListener('wb-color-change', onColor);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBFetch.fetchJSON('../data/signal_models.json?v=70'),
      WBFetch.fetchJSON('../data/daily_index.json'),
      WBFetch.fetchJSON('../data/intraday_profiles.json').catch(function () { return {}; })
    ]).then(function (arr) {
      state.models = arr[0];
      state.dailyIndex = arr[1];
      state.intraProfiles = (arr[2] && arr[2].profiles) || {};
      document.getElementById('asof').textContent = '模型更新 ' + (state.models.updated_at || '') + ' · 实盘直连';
      renderWatchlist();
      renderMethodManual();

      var params = new URLSearchParams(window.location.search);
      var req = params.get('code') || params.get('q') || params.get('t') || params.get('symbol') || params.get('ticker') || 'NVDA';
      loadTicker(req);
    }).catch(function (err) {
      document.getElementById('resAdvice').textContent = '模型初始化失败：' + (err && err.message || err);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
