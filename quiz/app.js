(function () {
  'use strict';

  var WIN = 26, FWD = 13;
  var state = { meta: null, prices: null, pes: null, nDates: 0, mkt: 'ALL', round: null, revealed: false, hist: [] };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmtSgn(v) { return (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function pickRound() {
    if (!state.meta || !state.prices) return;
    var items = state.meta.items.filter(function (it) {
      return it.m !== 'IDX' && (state.mkt === 'ALL' || it.m === state.mkt);
    });
    if (!items.length) return;
    var D = state.nDates;
    for (var attempt = 0; attempt < 250; attempt++) {
      var it = items[Math.floor(Math.random() * items.length)];
      var s = 20 + Math.floor(Math.random() * Math.max(1, D - WIN - FWD - 25));
      var off = it.i * D;
      var arr = [], ok = true;
      for (var j = 0; j < WIN + FWD; j++) {
        var v = state.prices[off + s + j];
        if (!(v > 0 && isFinite(v))) { ok = false; break; }
        arr.push(v);
      }
      if (!ok) continue;
      var pre = arr.slice(0, WIN);
      var p0 = pre[0], pT0 = pre[WIN - 1], pEnd = arr[WIN + FWD - 1];
      var r6m = (pT0 / p0 - 1) * 100;
      var peak = Math.max.apply(null, pre), trough = Math.min.apply(null, pre);
      var dd = (pT0 / peak - 1) * 100;
      var logR = [];
      for (var k = 1; k < pre.length; k++) logR.push(Math.log(pre[k] / pre[k - 1]));
      var meanR = logR.reduce(function (a, b) { return a + b; }, 0) / logR.length;
      var vol = Math.sqrt(logR.reduce(function (a, b) { return a + (b - meanR) * (b - meanR); }, 0) / Math.max(1, logR.length - 1)) * Math.sqrt(52) * 100;
      var curPE = state.pes ? state.pes[off + s + WIN - 1] : NaN;
      if (!(curPE > 0 && curPE < 300)) curPE = null;
      var normAll = arr.map(function (v) { return +(v / p0 * 100).toFixed(2); });
      var ma10 = WBCoach.sma(normAll, 10);
      var ma20 = WBCoach.sma(normAll, 20);
      var bb = WBCoach.bollinger(normAll, 20, 2);
      var rsi14 = WBCoach.rsi(pre, 14);
      state.round = {
        it: it, s: s, dt0: state.meta.dates[s], dtT0: state.meta.dates[s + WIN - 1], dtEnd: state.meta.dates[s + WIN + FWD - 1],
        r6m: r6m, dd: dd, vol: vol, curPE: curPE, rsi14: rsi14,
        resLvl: +(peak / p0 * 100).toFixed(2), supLvl: +(trough / p0 * 100).toFixed(2),
        fwd3m: (pEnd / pT0 - 1) * 100, normAll: normAll, ma10: ma10, ma20: ma20, bb: bb
      };
      state.revealed = false;
      renderRound();
      return;
    }
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var nIdx = state.hist.length + (state.revealed ? 0 : 1);

    document.getElementById('roundTitle').textContent = state.revealed
      ? ('第 ' + nIdx + ' 题揭晓：' + r.it.sn + ' (' + r.it.c + ') · ' + r.dt0 + ' ~ ' + r.dtEnd)
      : ('第 ' + nIdx + ' 题 · 匿名 26 周走势，判断未来 13 周（3M）方向');

    var clues = [
      { l: '所属市场', v: r.it.m, s: '代码与日期已隐藏' },
      { l: '所属行业', v: r.it.s || '综合', s: '行业属性线索' },
      { l: '前期 6M 涨跌', v: fmtSgn(r.r6m), s: r.r6m > 15 ? '强势多头趋势' : (r.r6m < -15 ? '深度下跌通道' : '区间震荡整理'), col: r.r6m >= 0 ? ud.up : ud.dn },
      { l: '距 6M 高点回撤', v: r.dd.toFixed(1) + '%', s: '相对阻力位距离' },
      { l: '14W RSI 强弱', v: r.rsi14 !== null ? r.rsi14.toFixed(1) : '—', s: r.rsi14 > 70 ? '短线超买区' : (r.rsi14 < 30 ? '短线超卖区' : '中性动量区') },
      { l: '当时 P/E 估值', v: r.curPE ? r.curPE.toFixed(1) + 'x' : '无 PE', s: '6M 波动率 ' + r.vol.toFixed(0) + '%' }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var xLbls = [];
    for (var i = 0; i < WIN; i++) xLbls.push(state.revealed ? state.meta.dates[r.s + i].slice(2) : ('W' + (i + 1)));
    for (var f = 0; f < FWD; f++) xLbls.push(state.revealed ? state.meta.dates[r.s + WIN + f].slice(2) : ('+W' + (f + 1)));

    var preData = r.normAll.slice(0, WIN).concat(new Array(FWD).fill(null));
    var ma10Data = r.ma10.slice(0, state.revealed ? WIN + FWD : WIN).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var series = [
      {
        name: '已知 26W 走势', type: 'line', data: preData, showSymbol: false,
        lineStyle: { width: 2.6, color: dark ? '#f8fafc' : '#0f172a' }, itemStyle: { color: dark ? '#f8fafc' : '#0f172a' },
        markLine: {
          silent: true, symbol: 'none',
          data: [{ xAxis: WIN - 1, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.5 }, label: { formatter: '决策点 T0', color: '#3b82f6', fontSize: 10.5 } }]
            .concat(state.revealed ? [
              { yAxis: r.resLvl, lineStyle: { type: 'dotted', color: '#c8322b', width: 1.2 }, label: { formatter: '26W 阻力 ' + r.resLvl, color: '#c8322b', fontSize: 10 } },
              { yAxis: r.supLvl, lineStyle: { type: 'dotted', color: '#12874a', width: 1.2 }, label: { formatter: '26W 支撑 ' + r.supLvl, color: '#12874a', fontSize: 10 } }
            ] : [])
        }
      },
      { name: 'MA10 短均线', type: 'line', data: ma10Data, showSymbol: false, lineStyle: { width: 1.4, type: 'dashed', color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } }
    ];

    if (state.revealed) {
      var fwdData = new Array(WIN - 1).fill(null).concat(r.normAll.slice(WIN - 1));
      var fCol = r.fwd3m >= 0 ? ud.up : ud.dn;
      series.push({ name: '真实后续 +13W (' + fmtSgn(r.fwd3m) + ')', type: 'line', data: fwdData, showSymbol: false, lineStyle: { width: 3.2, color: fCol }, itemStyle: { color: fCol }, areaStyle: { color: r.fwd3m >= 0 ? 'rgba(18,135,74,0.12)' : 'rgba(200,50,43,0.12)' } });
      series.push({ name: 'MA20 生命线', type: 'line', data: r.ma20, showSymbol: false, lineStyle: { width: 1.8, color: '#6366f1' }, itemStyle: { color: '#6366f1' } });
      series.push({ name: '布林上轨 (+2σ)', type: 'line', data: r.bb.up, showSymbol: false, lineStyle: { width: 1, type: 'dotted', color: '#94a3b8' }, itemStyle: { color: '#94a3b8' } });
      series.push({ name: '布林下轨 (-2σ)', type: 'line', data: r.bb.dn, showSymbol: false, lineStyle: { width: 1, type: 'dotted', color: '#94a3b8' }, itemStyle: { color: '#94a3b8' } });
    }

    var ch = getChart('chartBlind');
    if (ch) {
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 20, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: 'W1=100', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: series
      }, true);
    }

    document.getElementById('btnLong').disabled = state.revealed;
    document.getElementById('btnFlat').disabled = state.revealed;
    document.getElementById('btnShort').disabled = state.revealed;
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
    if (!state.revealed) document.getElementById('coachBox').style.display = 'none';
  }

  function submitChoice(dir) {
    if (state.revealed || !state.round) return;
    var r = state.round;
    state.revealed = true;
    var pnl = dir === 1 ? r.fwd3m : (dir === -1 ? -r.fwd3m : 0);
    var dirTxt = dir === 1 ? '做多' : (dir === -1 ? '做空' : '观望');
    var win = dir === 0 ? (Math.abs(r.fwd3m) < 6) : (pnl > 0);
    var score = dir === 0 ? (Math.abs(r.fwd3m) < 6 ? 0.65 : 0.4) : (pnl > 8 ? 1 : (pnl > 0 ? 0.8 : (pnl > -8 ? 0.2 : 0)));
    var eloRes = WBGame.recordResult({ gameId: 'quiz', win: win, score: score, pnl: pnl });

    state.hist.push({ c: r.it.c, n: r.it.sn, dtT0: r.dtT0, dirTxt: dirTxt, fwd3m: r.fwd3m, pnl: pnl, r6m: r.r6m, dir: dir });

    var t0Px = r.normAll[WIN - 1], ma20T0 = r.ma20[WIN - 1], ma10T0 = r.ma10[WIN - 1];
    var aboveMa20 = ma20T0 !== null && t0Px >= ma20T0;
    var golden = ma10T0 !== null && ma20T0 !== null && ma10T0 >= ma20T0;
    var bbPos = (r.bb.up[WIN - 1] && r.bb.dn[WIN - 1]) ? ((t0Px - r.bb.dn[WIN - 1]) / Math.max(0.1, r.bb.up[WIN - 1] - r.bb.dn[WIN - 1]) * 100) : 50;

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 判断精准！' : '❌ 方向偏离！') + ' ' + r.it.sn + ' (' + r.it.c + ') 后续 3M 真实涨跌 ' + fmtSgn(r.fwd3m) + '（本次 ' + dirTxt + ' 盈亏 ' + fmtSgn(pnl) + '）',
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      desCode: r.it.c,
      summary: '该标的为 ' + r.it.m + ' 市场「' + (r.it.s || '综合') + '」板块的 <b>' + r.it.sn + '</b>，决策点 ' + r.dtT0 + ' 之前 6M 涨跌 ' + fmtSgn(r.r6m) + '，随后 13 周至 ' + r.dtEnd + ' 录得 <b>' + fmtSgn(r.fwd3m) + '</b>。',
      logic: [
        '<b>趋势与均线定位</b>：T0 时点股价位于 MA20 生命线' + (aboveMa20 ? '上方（多头结构占优）' : '下方（空头压制明显）') + '，MA10 与 MA20 呈' + (golden ? '多头排列' : '空头排列') + '。',
        '<b>位置与赔率评估</b>：当前距 26W 高点回撤 ' + r.dd.toFixed(1) + '%，处于布林带 ' + bbPos.toFixed(0) + '% 分位；' + (bbPos > 85 ? '紧贴上轨需警惕均值回归或顺势突破真伪' : (bbPos < 15 ? '触及下轨需确认是否有基本面底或止跌放量' : '中轨附近看均线斜率延续性')) + '。',
        '<b>估值安全垫</b>：T0 静态 PE 为 ' + (r.curPE ? r.curPE.toFixed(1) + 'x' : '缺失') + '，高波标的（年化 ' + r.vol.toFixed(0) + '%）切忌在跌破 MA20 时逆势重仓接刀。'
      ],
      indicators: [
        '<b>紫色 MA20 生命线</b>：中线多空分水岭，股价站稳且斜率向上时顺势做多胜率更高。',
        '<b>灰色布林带 ±2σ</b>：衡量短期乖离极限，结合 <b>14W RSI (' + (r.rsi14 || '—') + ')</b> 识别超买/超卖拐点。',
        '<b>红/绿水平虚线</b>：26W 前高阻力 (' + r.resLvl + ') 与前低支撑 (' + r.supLvl + ')，用于界定止损与盈亏比。'
      ]
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var tier = WBGame.getTier(acc.elo);
    var g = acc.byGame.quiz || { rounds: 0, wins: 0, eloDelta: 0 };
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var wr = g.rounds ? (g.wins / g.rounds * 100).toFixed(1) + '%' : '—';
    var kpis = [
      { l: '当前段位', v: tier.icon + ' ' + tier.name, s: '全站 ELO ' + acc.elo, col: tier.color },
      { l: '蒙眼 K 线局数', v: g.rounds + ' 局', s: '本项胜率 ' + wr },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站连胜 ' + acc.streak + ' 场', col: g.eloDelta >= 0 ? ud.up : ud.dn },
      { l: '全站综合胜率', v: acc.rounds ? (acc.wins / acc.rounds * 100).toFixed(1) + '%' : '—', s: acc.wins + ' 胜 / ' + acc.rounds + ' 局' },
      { l: '历史最高 ELO', v: String(acc.peakElo), s: '最佳连胜纪录 ' + acc.bestStreak },
      { l: '本次会话作答', v: state.hist.length + ' 题', s: '题库 1,490 股 5Y 真行情' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var chE = getChart('chartEq');
    if (chE) {
      chE.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 18, top: 18, bottom: 26 },
        xAxis: { type: 'category', data: acc.eloHist.map(function (_, i) { return i === 0 ? '初始' : '#' + i; }), axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [{ name: 'ELO 积分', type: 'line', data: acc.eloHist, smooth: 0.15, lineStyle: { width: 2.5, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, areaStyle: { color: 'rgba(43,95,138,0.12)' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 1200 }] } }]
      }, true);
    }

    var tbody = document.querySelector('#histTable tbody');
    if (tbody) {
      tbody.innerHTML = state.hist.slice().reverse().map(function (x, i) {
        return '<tr onclick="window.open(\'https://kaizhu2.github.io/tools/des/?code=' + encodeURIComponent(x.c) + '\',\'_blank\')">' +
          '<td>#' + (state.hist.length - i) + '</td><td><b>' + x.c + '</b> ' + x.n + '</td><td>' + x.dtT0 + '</td><td>' + x.dirTxt + '</td>' +
          '<td style="color:' + (x.fwd3m >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(x.fwd3m) + '</td>' +
          '<td style="color:' + (x.pnl >= 0 ? ud.up : ud.dn) + ';font-weight:700">' + fmtSgn(x.pnl) + '</td></tr>';
      }).join('');
    }
  }

  function bindEvents() {
    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.mkt = b.getAttribute('data-m');
        pickRound();
      };
    });
    document.getElementById('btnLong').onclick = function () { submitChoice(1); };
    document.getElementById('btnFlat').onclick = function () { submitChoice(0); };
    document.getElementById('btnShort').onclick = function () { submitChoice(-1); };
    document.getElementById('btnNext').onclick = pickRound;
    document.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (!state.revealed) {
        if (e.key === '1') submitChoice(1);
        else if (e.key === '2') submitChoice(0);
        else if (e.key === '3') submitChoice(-1);
      } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); pickRound(); }
    });
    window.addEventListener('desk-theme-change', function () { renderRound(); renderStats(); });
    window.addEventListener('desk-updown-change', function () { renderRound(); renderStats(); });
    window.addEventListener('wbgame-account-change', renderStats);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBGame.fetchToolsJSON('hs/data/hs_meta.json'),
      WBGame.fetchToolsBin('hs/data/hs_prices.bin'),
      WBGame.fetchToolsBin('hs/data/hs_pe.bin').catch(function () { return null; })
    ]).then(function (res) {
      state.meta = res[0];
      state.prices = new Float32Array(res[1]);
      state.pes = res[2] ? new Float32Array(res[2]) : null;
      state.nDates = state.meta.dates.length;
      state.meta.items.forEach(function (it) { it.sn = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n; });
      document.getElementById('asof').textContent = '题库 ' + state.meta.items.length + ' 股 · 5Y 真行情';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
