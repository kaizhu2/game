(function () {
  'use strict';

  var FAMOUS = [
    'AAPL','MSFT','NVDA','AMZN','GOOGL','META','TSLA','AVGO','LLY','JPM','V','MA','COST','WMT','NFLX','AMD','ORCL','CRM','ADBE','INTC','QCOM','ASML','MU','DIS','NKE','KO','PEP','XOM','UNH','BRK-B',
    '00700','09988','03690','01810','00941','00388','00005','01299','00883','01088','02318','00981','01211','00300','09618','09999','02020','00939',
    '600519.SH','300750.SZ','002594.SZ','601318.SH','600036.SH','000858.SZ','000333.SZ','600900.SH','601899.SH','601012.SH','600276.SH','002415.SZ'
  ];
  var MAX_TRIES = 6;
  var state = { pool: [], byCode: {}, meta: null, prices: null, nDates: 0, target: null, guesses: [], done: false };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmt(v, d) { return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(d === undefined ? 1 : d); }
  function fmtSgn(v) { return (v === null || v === undefined || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function pickRound() {
    if (!state.pool.length) return;
    state.target = state.pool[Math.floor(Math.random() * state.pool.length)];
    state.guesses = [];
    state.done = false;
    document.getElementById('guessInp').value = '';
    document.getElementById('guessInp').disabled = false;
    document.getElementById('coachBox').style.display = 'none';
    render();
  }

  function submitGuess(code) {
    if (state.done || !state.target) return;
    var g = state.byCode[code];
    if (!g) return;
    if (state.guesses.some(function (x) { return x.c === g.c; })) return;
    state.guesses.push(g);
    if (g.c === state.target.c) {
      finish(true);
    } else if (state.guesses.length >= MAX_TRIES) {
      finish(false);
    } else {
      render();
    }
  }

  function finish(win) {
    state.done = true;
    document.getElementById('guessInp').disabled = true;
    var t = state.target;
    var tries = state.guesses.length;
    var score = win ? Math.max(0.6, 1 - (tries - 1) * 0.08) : 0.1;
    var eloRes = WBGame.recordResult({ gameId: 'wordle', win: win, score: score, pnl: win ? (7 - tries) * 10 : -15 });

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? ('🕵️ 破案成功！第 ' + tries + ' 步锁定真相：') : '❌ 悬案未破！正确答案：') + t.sn + ' (' + t.c + ')',
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      desCode: t.c,
      summary: '<b>' + t.sn + ' (' + t.c + ')</b> 属于 ' + t.m + ' 市场「' + (t.s || '综合') + '」板块，市值约 $' + fmt(t.mc, 0) + 'B，5Y 累计涨跌 <b>' + fmtSgn(t.r5y) + '</b>，期间最大回撤 ' + fmt(t.mdd, 1) + '%。',
      logic: [
        '<b>建立明星股“肌肉记忆”</b>：顶级买方研究员听到一个行业 + ROE (' + fmt(t.roe, 1) + '%) + 毛利率 (' + fmt(t.gm, 1) + '%) + 估值中枢 (' + fmt(t.pe, 1) + 'x)，就能在 3 秒内缩圈到 2–3 家龙头。',
        '<b>股性拆解</b>：5Y 最大回撤 ' + fmt(t.mdd, 1) + '% 反映了该标的的真实波动与容错率，决定它在组合中适合作为底仓还是弹性卫星仓。'
      ],
      indicators: [
        '<b>紫色 MA20 趋势线</b>：展现该明星股过去 5 年的主要牛熊波段切换节点。',
        '<b>橙色 5Y 均价中枢线</b>：直观对照当前股价处于 5 年长期趋势的相对位置。'
      ]
    });

    render();
  }

  function render() {
    var t = state.target;
    if (!t) return;
    var dark = isDark(), ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var unlocked = state.done ? 6 : Math.min(6, 3 + state.guesses.length);

    document.getElementById('roundTitle').textContent = state.done
      ? ('案件揭晓：' + t.sn + ' (' + t.c + ') · 5Y 真实走势与核心画像')
      : ('财务破案：已解锁 ' + unlocked + ' / 6 条线索 · 剩余 ' + (MAX_TRIES - state.guesses.length) + ' 次猜测机会');

    var allClues = [
      { l: '线索 1 · 市场与行业', v: t.m + ' · ' + (t.s || '综合'), s: '核心所属板块' },
      { l: '线索 2 · 5Y 最大回撤', v: fmt(t.mdd, 1) + '%', s: '5Y 股价弹性特征' },
      { l: '线索 3 · ROE 与估值', v: 'ROE ' + fmt(t.roe, 1) + '%', s: 'P/E ' + fmt(t.pe, 1) + 'x · P/B ' + fmt(t.pb, 1) + 'x' },
      { l: '线索 4 · 盈利与成长', v: '毛利率 ' + fmt(t.gm, 1) + '%', s: '营收增速 ' + fmtSgn(t.rev_g) },
      { l: '线索 5 · 市值与股息', v: '$' + fmt(t.mc, 0) + 'B 市值', s: '股息率 ' + fmt(t.dy, 2) + '% · FCF Yield ' + fmt(t.fcf_y, 1) + '%' },
      { l: '线索 6 · 5Y 涨幅与首字', v: '5Y ' + fmtSgn(t.r5y), s: '代码前缀: ' + t.c.slice(0, 2) + '***' }
    ];
    document.getElementById('clueGrid').innerHTML = allClues.map(function (c, i) {
      if (i >= unlocked) return '<div class="clue" style="opacity:.45"><div class="kl">' + c.l + '</div><div class="kv">🔒 猜错解锁</div><div class="ks">尚未解锁</div></div>';
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    document.getElementById('guessLog').innerHTML = state.guesses.map(function (g, i) {
      var ok = g.c === t.c;
      var sameM = g.m === t.m ? '✓市场' : '✗市场';
      var sameS = g.s === t.s ? '✓行业' : '✗行业';
      return '<span style="padding:4px 10px;border-radius:7px;font-size:12px;font-weight:700;background:' + (ok ? 'rgba(18,135,74,.14);color:#12874a' : 'rgba(200,50,43,.10);color:#c8322b') + '">#' + (i + 1) + ' ' + g.c + ' ' + g.sn + ' (' + sameM + ' · ' + sameS + ')</span>';
    }).join('');

    var ch = getChart('chartWordle');
    if (ch) {
      if (state.done && t.norm5y) {
        var meanPx = t.norm5y.reduce(function (a, b) { return a + b; }, 0) / t.norm5y.length;
        ch.setOption({
          backgroundColor: 'transparent',
          legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
          tooltip: { trigger: 'axis' },
          grid: { left: 48, right: 20, top: 38, bottom: 28 },
          xAxis: { type: 'category', data: t.dates5y, axisLabel: { color: ink, fontSize: 10.5 } },
          yAxis: { type: 'value', scale: true, name: '5Y起点=100', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
          series: [
            { name: t.c + ' 5Y 走势', type: 'line', data: t.norm5y, showSymbol: false, lineStyle: { width: 2.6, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' },
              markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#d97706' }, data: [{ yAxis: +meanPx.toFixed(1), label: { formatter: '5Y 均价中枢', color: '#d97706', fontSize: 10 } }] } },
            { name: 'MA20 趋势线', type: 'line', data: WBCoach.sma(t.norm5y, 20), showSymbol: false, lineStyle: { width: 1.8, type: 'dashed', color: '#6366f1' }, itemStyle: { color: '#6366f1' } }
          ]
        }, true);
      } else {
        // Before reveal: show 6-dim financial fingerprint radar!
        ch.setOption({
          backgroundColor: 'transparent',
          radar: {
            radius: '68%',
            indicator: [
              { name: 'P/E 分位', max: 100 }, { name: 'P/B 分位', max: 100 }, { name: 'ROE 分位', max: 100 },
              { name: '毛利率分位', max: 100 }, { name: '增速分位', max: 100 }, { name: '股息率分位', max: 100 }
            ],
            axisName: { color: ink, fontSize: 11 }, splitLine: { lineStyle: { color: split } }, axisLine: { lineStyle: { color: split } }
          },
          series: [{ type: 'radar', data: [{ value: t.pct6, name: '神秘明星股财务指纹', lineStyle: { width: 2.5, color: '#6366f1' }, itemStyle: { color: '#6366f1' }, areaStyle: { color: 'rgba(99,102,241,0.22)' } }] }]
        }, true);
      }
    }

    document.getElementById('btnGiveUp').disabled = state.done;
    document.getElementById('btnNext').style.display = state.done ? 'inline-block' : 'none';
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.wordle || { rounds: 0, wins: 0, eloDelta: 0 };
    var kpis = [
      { l: '明星股题库', v: state.pool.length + ' 只', s: '三地核心蓝筹龙头' },
      { l: '破案局数', v: g.rounds + ' 局', s: '破案率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站 ELO ' + acc.elo, col: g.eloDelta >= 0 ? '#12874a' : '#c8322b' },
      { l: '当前段位', v: WBGame.getTier(acc.elo).icon + ' ' + WBGame.getTier(acc.elo).name, s: '连胜 ' + acc.streak + ' 场' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function bindEvents() {
    var inp = document.getElementById('guessInp');
    var dd = document.getElementById('guessDd');
    inp.oninput = function () {
      var q = inp.value.trim().toLowerCase();
      if (!q) { dd.style.display = 'none'; return; }
      var hits = state.pool.filter(function (x) {
        return x.c.toLowerCase().indexOf(q) !== -1 || x.sn.toLowerCase().indexOf(q) !== -1;
      }).slice(0, 10);
      if (!hits.length) { dd.style.display = 'none'; return; }
      dd.innerHTML = hits.map(function (x) {
        return '<div class="dd-item" data-c="' + x.c + '" style="display:flex;gap:8px;padding:6px 9px;border-radius:6px;cursor:pointer;font-size:12px"><b style="color:var(--blue);min-width:74px">' + x.c + '</b><span>' + x.sn + '</span><span style="margin-left:auto;color:var(--ink3)">' + x.m + ' · ' + (x.s || '') + '</span></div>';
      }).join('');
      dd.style.display = 'block';
      dd.querySelectorAll('.dd-item').forEach(function (it) {
        it.onclick = function () { dd.style.display = 'none'; inp.value = ''; submitGuess(it.getAttribute('data-c')); };
      });
    };
    document.addEventListener('click', function (e) { if (e.target !== inp && !dd.contains(e.target)) dd.style.display = 'none'; });
    document.getElementById('btnGiveUp').onclick = function () { finish(false); };
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', render);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBGame.fetchToolsJSON('rv/data/rv_snapshot.json'),
      WBGame.fetchToolsJSON('hs/data/hs_meta.json'),
      WBGame.fetchToolsBin('hs/data/hs_prices.bin')
    ]).then(function (res) {
      var rv = res[0];
      state.meta = res[1];
      state.prices = new Float32Array(res[2]);
      state.nDates = state.meta.dates.length;
      var hsIdx = {};
      state.meta.items.forEach(function (it) { hsIdx[it.c] = it.i; });
      var famSet = {};
      FAMOUS.forEach(function (c) { famSet[c] = true; });

      var raw = (rv.items || []).filter(function (x) { return famSet[x.c]; });
      var cols = ['pe', 'pb', 'roe', 'gm', 'rev_g', 'dy'];
      var sorted6 = cols.map(function (k) {
        return raw.map(function (x) { return k === 'pe' ? (x.pe_ntm || x.pe_ttm) : x[k]; }).filter(function (v) { return typeof v === 'number' && isFinite(v); }).sort(function (a, b) { return a - b; });
      });
      function pct(arr, v) {
        if (v === null || v === undefined || !isFinite(v) || !arr.length) return 50;
        var idx = arr.findIndex(function (x) { return x >= v; });
        return idx < 0 ? 100 : Math.round(idx / arr.length * 100);
      }

      raw.forEach(function (x) {
        var pe = x.pe_ntm || x.pe_ttm || null;
        var hi = hsIdx[x.c], norm5y = null, dates5y = null, mdd = -30, r5y = 0;
        if (hi !== undefined) {
          var off = hi * state.nDates, pxs = [], dts = [];
          for (var j = 0; j < state.nDates; j++) {
            var v = state.prices[off + j];
            if (v > 0 && isFinite(v)) { pxs.push(v); dts.push(state.meta.dates[j].slice(2)); }
          }
          if (pxs.length > 20) {
            norm5y = pxs.map(function (v) { return +(v / pxs[0] * 100).toFixed(2); });
            dates5y = dts;
            r5y = (pxs[pxs.length - 1] / pxs[0] - 1) * 100;
            var pk = pxs[0]; mdd = 0;
            pxs.forEach(function (v) { if (v > pk) pk = v; var dd = (v / pk - 1) * 100; if (dd < mdd) mdd = dd; });
          }
        }
        var rec = {
          c: x.c, m: x.m, s: x.s, mc: x.mc, pe: pe, pb: x.pb, roe: x.roe, gm: x.gm, rev_g: x.rev_g, dy: x.dy, fcf_y: x.fcf_y,
          sn: (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(x.n) : x.n,
          mdd: mdd, r5y: r5y, norm5y: norm5y, dates5y: dates5y,
          pct6: [pct(sorted6[0], pe), pct(sorted6[1], x.pb), pct(sorted6[2], x.roe), pct(sorted6[3], x.gm), pct(sorted6[4], x.rev_g), pct(sorted6[5], x.dy)]
        };
        state.pool.push(rec);
        state.byCode[rec.c] = rec;
      });
      document.getElementById('asof').textContent = state.pool.length + ' 只三地明星蓝筹档案';
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
