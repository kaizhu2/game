(function () {
  'use strict';

  var PRE = 40, RUN = 100;
  var state = {
    items: [], stocks: {},
    round: null, step: 0, timer: null, running: false, finished: false, speedMs: 600,
    equity: 1000000, pos: 0, lev: 1, eqCurve: [], bhCurve: [], quantCurve: [], trades: [], ind: { ma: true, boll: true, amt: true, macd: true, rsi: false }
  };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    var ch = echarts.getInstanceByDom(el) || echarts.init(el);
    WBCoach.registerChart(ch);
    return ch;
  }
  function fmtSgn(v) { return (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }
  function calcMdd(curve) {
    var pk = curve[0] || 100, mdd = 0;
    for (var i = 1; i < curve.length; i++) {
      if (curve[i] > pk) pk = curve[i];
      var dd = (curve[i] / pk - 1) * 100;
      if (dd < mdd) mdd = dd;
    }
    return +mdd.toFixed(1);
  }

  function stopTimer() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    state.running = false;
    document.getElementById('btnStart').textContent = state.finished ? '▶ 再来一局' : '▶ 继续穿越';
  }

  function newRound() {
    stopTimer();
    var pool = state.items.filter(function (it) { return state.stocks[it.c] && state.stocks[it.c].c.length >= PRE + RUN + 30; });
    if (!pool.length) return;
    var it = pool[Math.floor(Math.random() * pool.length)];
    var st = state.stocks[it.c];
    var s = 20 + Math.floor(Math.random() * Math.max(1, st.c.length - PRE - RUN - 25));
    var base = st.c[s + PRE];
    var ohlc = [], closes = [], amts = [], vols = [], dts = [];
    for (var j = 0; j < PRE + RUN; j++) {
      var k = s + j;
      ohlc.push([+(st.o[k] / base * 100).toFixed(2), +(st.c[k] / base * 100).toFixed(2), +(st.l[k] / base * 100).toFixed(2), +(st.h[k] / base * 100).toFixed(2)]);
      closes.push(+(st.c[k] / base * 100).toFixed(2));
      vols.push(st.v[k] || 0);
      amts.push(Math.round(st.c[k] * (st.v[k] || 0)));
      dts.push(st.d[k]);
    }
    var ma5 = WBCoach.sma(closes, 5);
    var ma20 = WBCoach.sma(closes, 20);
    var qNav = 100, qCurve = [100];
    for (var t = 1; t < RUN; t++) {
      var idx = PRE + t;
      var sig = (ma5[idx - 1] !== null && ma20[idx - 1] !== null && ma5[idx - 1] > ma20[idx - 1]) ? 1 : 0;
      qNav *= (1 + sig * (closes[idx] / closes[idx - 1] - 1));
      qCurve.push(+qNav.toFixed(2));
    }
    state.round = { it: it, ohlc: ohlc, closes: closes, amts: amts, vols: vols, dts: dts, ma5: ma5, ma20: ma20, qCurve: qCurve, dt0: dts[PRE], dtEnd: dts[PRE + RUN - 1] };
    state.step = 0;
    state.finished = false;
    state.equity = 1000000;
    state.pos = 0;
    state.eqCurve = [100];
    state.bhCurve = [100];
    state.trades = [];
    document.getElementById('coachBox').style.display = 'none';
    document.getElementById('btnStart').textContent = '▶ 开始穿越';
    render();
  }

  function tick() {
    if (!state.round || state.finished) return;
    if (state.step >= RUN - 1) { finish(); return; }
    state.step += 1;
    var r = state.round, idx = PRE + state.step;
    var dr = r.closes[idx] / r.closes[idx - 1] - 1;
    state.equity = Math.max(10000, state.equity * (1 + state.pos * state.lev * dr));
    state.eqCurve.push(+(state.equity / 10000).toFixed(2));
    state.bhCurve.push(+r.closes[idx].toFixed(2));
    render();
    if (state.step >= RUN - 1) finish();
  }

  function finish() {
    stopTimer();
    state.finished = true;
    var r = state.round;
    var myRoi = state.eqCurve[state.eqCurve.length - 1] - 100;
    var bhRoi = state.bhCurve[state.bhCurve.length - 1] - 100;
    var qRoi = r.qCurve[r.qCurve.length - 1] - 100;
    var myMdd = calcMdd(state.eqCurve), bhMdd = calcMdd(state.bhCurve), qMdd = calcMdd(r.qCurve);
    var alpha = myRoi - bhRoi;
    var win = myRoi > bhRoi || (bhRoi < -8 && myRoi > bhRoi + 4);
    var score = myRoi > bhRoi + 5 ? 1 : (myRoi >= bhRoi ? 0.78 : (myMdd > bhMdd + 5 ? 0.55 : (myRoi > 0 ? 0.45 : 0.15)));
    var goodRisk = (myMdd >= bhMdd - 2) && (state.trades.length <= 16);
    var eloRes = WBGame.recordResult({
      gameId: 'sprint', win: win, score: score, pnl: myRoi,
      skills: ['trend', 'risk'],
      processGood: win || goodRisk
    });

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (alpha >= 0 ? '🏆 日线沙盘跑赢躺平！' : '💸 交了择时磨损/踏空税！') + ' 你的收益 ' + fmtSgn(myRoi) + ' vs 躺平 ' + fmtSgn(bhRoi) + '（超额 ' + fmtSgn(alpha) + '）',
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.it.c,
      setup: WBCoach.analyzeSetup(r.ohlc, r.vols, r.ohlc.length - 1, undefined, { market: r.it.m }),
      summary: '你穿越了 <b>' + r.it.n + ' (' + r.it.c + ')</b> 在 ' + r.dt0 + ' ~ ' + r.dtEnd + ' 的 100 个交易日日 K 行情。<b>你的净值 ' + fmtSgn(myRoi) + '（最大回撤 ' + myMdd + '%）</b> vs 躺平持有 ' + fmtSgn(bhRoi) + '（回撤 ' + bhMdd + '%） vs 机械均线 MA5&gt;MA20 <b>' + fmtSgn(qRoi) + '（回撤 ' + qMdd + '%）</b>，共调仓 ' + state.trades.length + ' 次。',
      logic: [
        '<b>收益与回撤双维评估</b>：' + (myMdd > bhMdd + 3 ? ('你把最大回撤压缩到了 ' + myMdd + '%（优于躺平 ' + bhMdd + '%），体现了右侧控仓的价值。') : ('你的回撤控制（' + myMdd + '%）未明显优于躺平（' + bhMdd + '%），建议在跌破 MA20 时更果断减仓。')),
        '<b>交易频率与震荡磨损</b>：你共调仓 <b>' + state.trades.length + ' 次</b>' + (state.trades.length > 12 ? '（偏高频：在无趋势横盘段反复进出极易产生左右挨打的「震荡磨损税」）' : '（节奏克制，避免了情绪化高频追涨杀跌）') + '。',
        '<b>机械均线的真实定位</b>：紫色虚线「MA5 &gt; MA20 满仓、死叉空仓」本局录得 ' + fmtSgn(qRoi) + '（回撤 ' + qMdd + '%）。5Y 实证显示均线择时并非为了每段牛市都跑赢躺平，而是换取更优的盈亏比（1.92x vs 1.76x）与熊市保命。'
      ],
      indicators: [
        '<b>橙色实线（你）vs 蓝色虚线（躺平）vs 紫色点线（MA5>MA20）</b>：同时比较终值收益与中途最大回撤深浅。',
        '<b>图表买卖点标记 (买/卖/清)</b>：复盘每一笔加减仓是顺应 MA20 趋势，还是在情绪波动中追高杀低。'
      ],
      empirical: WBCoach.EMPIRICAL.sprint_timing,
      showBase60: false
    });
    render();
  }

  function render() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var myRoi = state.eqCurve[state.eqCurve.length - 1] - 100;
    var bhRoi = state.bhCurve[state.bhCurve.length - 1] - 100;
    var idx = PRE + state.step;
    var sigOn = (r.ma5[idx] !== null && r.ma20[idx] !== null && r.ma5[idx] > r.ma20[idx]);

    document.getElementById('roundTitle').textContent = state.finished
      ? ('日线穿越完成：' + r.it.n + ' (' + r.it.c + ') · ' + r.dt0 + ' ~ ' + r.dtEnd)
      : ('第 ' + (state.step + 1) + ' / ' + RUN + ' 交易日 · 实时日 K 蜡烛图 [' + r.it.m + ' · ' + r.it.s + ']');

    var kpis = [
      { l: '当前总资产 (初始100万)', v: Math.round(state.equity).toLocaleString(), s: '累计收益 ' + fmtSgn(myRoi) + ' · 回撤 ' + calcMdd(state.eqCurve) + '%', col: myRoi >= 0 ? ud.up : ud.dn },
      { l: '仓位 × 杠杆', v: Math.round(state.pos * 100) + '% × ' + state.lev + 'x', s: '快捷键 B买 / S卖 / F清 / Space停' },
      { l: '同期躺平 Buy&Hold', v: fmtSgn(bhRoi), s: '相对超额 ' + fmtSgn(myRoi - bhRoi), col: bhRoi >= 0 ? ud.up : ud.dn },
      { l: '实时均线趋势状态', v: sigOn ? '🟢 MA5>MA20' : '🔴 MA5≤MA20', s: '客观趋势参考（非必胜信号）' },
      { l: '剩余交易日', v: (RUN - 1 - state.step) + ' 天', s: '已调仓 ' + state.trades.length + ' 次' },
      { l: '当前段位', v: WBGame.getTier(WBGame.loadAccount().elo).icon + ' ' + WBGame.loadAccount().elo, s: WBGame.getTier(WBGame.loadAccount().elo).name }
    ];
    document.getElementById('liveKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var ch = getChart('chartSprint');
    if (!ch) return;
    if (state.finished) {
      var xF = r.dts.slice(PRE).map(function (d) { return d.slice(2); });
      ch.setOption({
        backgroundColor: 'transparent', legend: { top: 0, textStyle: { color: ink, fontSize: 11 } }, tooltip: { trigger: 'axis' },
        grid: { left: 50, right: 20, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xF, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: '净值 (100起)', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [
          { name: '你的操作净值', type: 'line', data: state.eqCurve, showSymbol: false, lineStyle: { width: 3, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' },
            markPoint: { symbolSize: 30, label: { fontSize: 10 }, data: state.trades.slice(-14).map(function (t) { return { name: t.a, coord: [t.step, t.eq], value: t.a, itemStyle: { color: t.a === '买' ? '#12874a' : '#c8322b' } }; }) } },
          { name: '躺平 Buy & Hold', type: 'line', data: state.bhCurve, showSymbol: false, lineStyle: { width: 2.2, type: 'dashed', color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } },
          { name: '均线量化 (MA5>MA20)', type: 'line', data: r.qCurve, showSymbol: false, lineStyle: { width: 2, type: 'dotted', color: '#6366f1' }, itemStyle: { color: '#6366f1' } }
        ]
      }, true);
    } else {
      var visLen = PRE + state.step + 1;
      var xL = [];
      for (var w = 0; w < visLen; w++) xL.push(w < PRE ? ('预' + (w - PRE)) : ('D' + (w - PRE + 1)));
      ch.setOption(WBCoach.buildCandleOption({
        dates: xL, ohlc: r.ohlc.slice(0, visLen), amts: r.amts.slice(0, visLen), ind: state.ind,
        yName: '起点=100', zoomStart: Math.max(0, Math.round((visLen - 65) / visLen * 100))
      }), true);
    }
  }

  function setPos(nextPos, label) {
    if (!state.round || state.finished) return;
    var p = Math.max(0, Math.min(1, nextPos));
    if (p === state.pos) return;
    state.pos = p;
    state.trades.push({ step: state.step, a: label, eq: state.eqCurve[state.eqCurve.length - 1] });
    render();
  }

  function togglePlay() {
    if (state.finished) newRound();
    if (state.running) stopTimer();
    else { state.running = true; state.timer = setInterval(tick, state.speedMs); document.getElementById('btnStart').textContent = '⏸ 暂停'; }
  }

  function bindEvents() {
    document.querySelectorAll('#spdBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#spdBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.speedMs = Math.max(250, Number(b.getAttribute('data-ms')));
        if (state.running) { stopTimer(); state.running = true; state.timer = setInterval(tick, state.speedMs); document.getElementById('btnStart').textContent = '⏸ 暂停'; }
      };
    });
    document.getElementById('levToggle').onchange = function (e) { state.lev = e.target.checked ? 2 : 1; render(); };
    document.getElementById('btnStart').onclick = togglePlay;
    document.getElementById('btnNew').onclick = newRound;
    document.getElementById('btnBuy').onclick = function () { setPos(state.pos + 0.5, '买'); };
    document.getElementById('btnTrim').onclick = function () { setPos(state.pos - 0.5, '卖'); };
    document.getElementById('btnFlat').onclick = function () { setPos(0, '清'); };
    document.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      var k = e.key.toLowerCase();
      if (k === 'b') setPos(state.pos + 0.5, '买');
      else if (k === 's') setPos(state.pos - 0.5, '卖');
      else if (k === 'f') setPos(0, '清');
      else if (k === ' ') { e.preventDefault(); togglePlay(); }
    });
    window.addEventListener('desk-theme-change', render);
    window.addEventListener('desk-updown-change', render);
  }

  function init() {
    bindEvents();
    WBCoach.mountIndicatorBar('indBar', state.ind, render);
    WBGame.fetchAllDaily().then(function (res) {
      state.items = res.index.items || [];
      state.stocks = res.stocks || {};
      document.getElementById('asof').textContent = '100 交易日日 K 极速沙盘 · 100 万起步';
      newRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
