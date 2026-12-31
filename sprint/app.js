(function () {
  'use strict';

  var PRE = 20, RUN = 52;
  var state = {
    meta: null, prices: null, nDates: 0,
    round: null, step: 0, timer: null, running: false, finished: false, speedMs: 1000,
    equity: 1000000, pos: 0, lev: 1, eqCurve: [], bhCurve: [], quantCurve: [], trades: []
  };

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

  function stopTimer() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    state.running = false;
    document.getElementById('btnStart').textContent = state.finished ? '▶ 再来一局' : '▶ 继续穿越';
  }

  function newRound() {
    stopTimer();
    if (!state.meta || !state.prices) return;
    var items = state.meta.items.filter(function (x) { return x.m !== 'IDX'; });
    var D = state.nDates;
    for (var attempt = 0; attempt < 200; attempt++) {
      var it = items[Math.floor(Math.random() * items.length)];
      var s = Math.floor(Math.random() * Math.max(1, D - PRE - RUN - 2));
      var off = it.i * D;
      var arr = [], ok = true;
      for (var j = 0; j < PRE + RUN; j++) {
        var v = state.prices[off + s + j];
        if (!(v > 0 && isFinite(v))) { ok = false; break; }
        arr.push(v);
      }
      if (!ok) continue;
      var pStart = arr[PRE];
      var norm = arr.map(function (v) { return +(v / pStart * 100).toFixed(2); });
      var ma10 = WBCoach.sma(norm, 10);
      var ma20 = WBCoach.sma(norm, 20);
      // Precompute Quant MA10>MA20 trend strategy
      var qNav = 100, qCurve = [100];
      for (var k = 1; k < RUN; k++) {
        var idx = PRE + k;
        var sig = (ma10[idx - 1] !== null && ma20[idx - 1] !== null && ma10[idx - 1] > ma20[idx - 1]) ? 1 : 0;
        var wr = arr[idx] / arr[idx - 1] - 1;
        qNav *= (1 + sig * wr);
        qCurve.push(+qNav.toFixed(2));
      }
      state.round = { it: it, s: s, arr: arr, norm: norm, ma10: ma10, ma20: ma20, qCurve: qCurve, dt0: state.meta.dates[s + PRE], dtEnd: state.meta.dates[s + PRE + RUN - 1] };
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
      return;
    }
  }

  function tick() {
    if (!state.round || state.finished) return;
    if (state.step >= RUN - 1) { finish(); return; }
    state.step += 1;
    var r = state.round;
    var idx = PRE + state.step;
    var wr = r.arr[idx] / r.arr[idx - 1] - 1;
    var effLev = state.pos * state.lev;
    state.equity = Math.max(10000, state.equity * (1 + effLev * wr));
    state.eqCurve.push(+(state.equity / 10000).toFixed(2));
    state.bhCurve.push(+(r.arr[idx] / r.arr[PRE] * 100).toFixed(2));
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
    var alpha = myRoi - bhRoi;
    var win = myRoi > bhRoi && myRoi > 0;
    var score = myRoi > bhRoi + 5 ? 1 : (myRoi >= bhRoi ? 0.75 : (myRoi > 0 ? 0.45 : 0.15));
    var eloRes = WBGame.recordResult({ gameId: 'sprint', win: win, score: score, pnl: myRoi });

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (alpha >= 0 ? '🏆 跑赢躺平 Buy & Hold！' : '💸 交了择时踏空/追高税！') + ' 你的收益 ' + fmtSgn(myRoi) + ' vs 躺平 ' + fmtSgn(bhRoi) + '（超额 ' + fmtSgn(alpha) + '）',
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      desCode: r.it.c,
      summary: '你刚刚穿越了 <b>' + r.it.sn + ' (' + r.it.c + ')</b> 在 ' + r.dt0 + ' ~ ' + r.dtEnd + ' 的 52 周行情。躺平收益 ' + fmtSgn(bhRoi) + '，均线趋势量化信号收益 <b>' + fmtSgn(qRoi) + '</b>，你的手动操作共调仓 ' + state.trades.length + ' 次，最终资产 ' + Math.round(state.equity).toLocaleString() + ' 元。',
      logic: [
        '<b>择时超额检验</b>：' + (alpha >= 0 ? '你在下跌段有效降仓并在主升段拿住了仓位，创造了真实正 Alpha。' : '频繁进出或逆势加杠杆导致收益落后于躺平持有，这是典型的“踏空税”。'),
        '<b>均线纪律参考</b>：图中紫色虚线为最简单的「MA10 &gt; MA20 满仓、死叉空仓」机械策略，它取得了 ' + fmtSgn(qRoi) + '，证明在趋势行情中遵守均线纪律远胜情绪化操作。',
        '<b>杠杆双刃剑</b>：2× 杠杆在震荡市会因波动损耗（Volatility Drag）加速净值缩水，仅适合右侧主升浪确认后轻度使用。'
      ],
      indicators: [
        '<b>橙色实线（你的净值） vs 蓝色虚线（躺平） vs 紫色虚线（量化均线）</b>：三线同屏量化择时价值。',
        '<b>图表 B/S 标记</b>：复盘你的每一次加减仓是踩在 MA20 突破点，还是情绪化追涨杀跌。'
      ]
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
    var sigOn = (r.ma10[idx] !== null && r.ma20[idx] !== null && r.ma10[idx] > r.ma20[idx]);

    document.getElementById('roundTitle').textContent = state.finished
      ? ('穿越完成：' + r.it.sn + ' (' + r.it.c + ') · ' + r.dt0 + ' ~ ' + r.dtEnd)
      : ('第 ' + (state.step + 1) + ' / ' + RUN + ' 周 · 匿名真实行情 [' + r.it.m + ' · ' + (r.it.s || '综合') + ']');

    var kpis = [
      { l: '当前总资产 (初始100万)', v: Math.round(state.equity).toLocaleString(), s: '累计收益 ' + fmtSgn(myRoi), col: myRoi >= 0 ? ud.up : ud.dn },
      { l: '当前仓位 × 杠杆', v: Math.round(state.pos * 100) + '% × ' + state.lev + 'x', s: '实际风险敞口 ' + Math.round(state.pos * state.lev * 100) + '%' },
      { l: '同期躺平 Buy&Hold', v: fmtSgn(bhRoi), s: '相对超额 ' + fmtSgn(myRoi - bhRoi), col: bhRoi >= 0 ? ud.up : ud.dn },
      { l: '实时量化均线信号', v: sigOn ? '🟢 多头趋势' : '🔴 观望空仓', s: 'MA10 vs MA20 实时状态' },
      { l: '剩余交易周数', v: (RUN - 1 - state.step) + ' 周', s: '已调仓 ' + state.trades.length + ' 次' },
      { l: '当前段位', v: WBGame.getTier(WBGame.loadAccount().elo).icon + ' ' + WBGame.getTier(WBGame.loadAccount().elo).name, s: 'ELO ' + WBGame.loadAccount().elo }
    ];
    document.getElementById('liveKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var ch = getChart('chartSprint');
    if (!ch) return;
    if (state.finished) {
      var xF = [];
      for (var i = 0; i < RUN; i++) xF.push(state.meta.dates[r.s + PRE + i].slice(2));
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 50, right: 20, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xF, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: '净值 (100起)', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [
          { name: '你的操作净值', type: 'line', data: state.eqCurve, showSymbol: false, lineStyle: { width: 3, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' },
            markPoint: { symbolSize: 32, label: { fontSize: 10 }, data: state.trades.slice(-12).map(function (t) { return { name: t.a, coord: [t.step, t.eq], value: t.a, itemStyle: { color: t.a === '买' ? '#12874a' : '#c8322b' } }; }) } },
          { name: '躺平 Buy & Hold', type: 'line', data: state.bhCurve, showSymbol: false, lineStyle: { width: 2.2, type: 'dashed', color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } },
          { name: '均线趋势量化 (MA10>MA20)', type: 'line', data: r.qCurve, showSymbol: false, lineStyle: { width: 2, type: 'dotted', color: '#6366f1' }, itemStyle: { color: '#6366f1' } }
        ]
      }, true);
    } else {
      var visLen = PRE + state.step + 1;
      var xL = [];
      for (var w = 0; w < visLen; w++) xL.push(w < PRE ? ('预热' + (w - PRE)) : ('W' + (w - PRE + 1)));
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 50, right: 20, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xL, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: '股价 (起点=100)', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [
          { name: '实时股价', type: 'line', data: r.norm.slice(0, visLen), showSymbol: false, lineStyle: { width: 2.8, color: dark ? '#f8fafc' : '#0f172a' }, itemStyle: { color: dark ? '#f8fafc' : '#0f172a' } },
          { name: 'MA10', type: 'line', data: r.ma10.slice(0, visLen), showSymbol: false, lineStyle: { width: 1.5, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } },
          { name: 'MA20', type: 'line', data: r.ma20.slice(0, visLen), showSymbol: false, lineStyle: { width: 1.5, type: 'dashed', color: '#6366f1' }, itemStyle: { color: '#6366f1' } }
        ]
      }, true);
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

  function bindEvents() {
    document.querySelectorAll('#spdBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#spdBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.speedMs = Number(b.getAttribute('data-ms'));
        if (state.running) { stopTimer(); state.running = true; state.timer = setInterval(tick, state.speedMs); document.getElementById('btnStart').textContent = '⏸ 暂停'; }
      };
    });
    document.getElementById('levToggle').onchange = function (e) { state.lev = e.target.checked ? 2 : 1; render(); };
    document.getElementById('btnStart').onclick = function () {
      if (state.finished) { newRound(); }
      if (state.running) { stopTimer(); }
      else { state.running = true; state.timer = setInterval(tick, state.speedMs); document.getElementById('btnStart').textContent = '⏸ 暂停'; }
    };
    document.getElementById('btnNew').onclick = newRound;
    document.getElementById('btnBuy').onclick = function () { setPos(state.pos + 0.5, '买'); };
    document.getElementById('btnTrim').onclick = function () { setPos(state.pos - 0.5, '卖'); };
    document.getElementById('btnFlat').onclick = function () { setPos(0, '清'); };
    window.addEventListener('desk-theme-change', render);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBGame.fetchToolsJSON('hs/data/hs_meta.json'),
      WBGame.fetchToolsBin('hs/data/hs_prices.bin')
    ]).then(function (res) {
      state.meta = res[0];
      state.prices = new Float32Array(res[1]);
      state.nDates = state.meta.dates.length;
      state.meta.items.forEach(function (it) { it.sn = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n; });
      document.getElementById('asof').textContent = '52 周极速资金沙盘 · 100 万起步';
      newRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
