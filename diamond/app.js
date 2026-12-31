(function () {
  'use strict';

  var RUN = 52;
  var state = { meta: null, prices: null, nDates: 0, pool: [], round: null, step: 8, exited: false, exitStep: null, metrics: { bullHold: 60, bearCut: 60, shockCalm: 60, trendFollow: 60, rrCtrl: 60 } };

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

  function buildPool() {
    var D = state.nDates, out = [];
    state.meta.items.forEach(function (it) {
      if (it.m === 'IDX') return;
      var off = it.i * D;
      for (var s = 20; s < D - RUN - 2; s += 20) {
        var p0 = state.prices[off + s], p1 = state.prices[off + s + RUN - 1];
        if (!(p0 > 0 && p1 > 0)) continue;
        var ok = true;
        for (var j = 0; j < RUN; j++) { if (!(state.prices[off + s + j] > 0)) { ok = false; break; } }
        if (!ok) continue;
        var tot = (p1 / p0 - 1) * 100;
        if (tot >= 75 || tot <= -42) {
          out.push({ it: it, s: s, tot: tot, kind: tot >= 75 ? 'BULL' : 'BEAR' });
          break;
        }
      }
    });
    state.pool = out;
  }

  function pickRound() {
    if (!state.pool.length) return;
    var p = state.pool[Math.floor(Math.random() * state.pool.length)];
    var D = state.nDates, off = p.it.i * D;
    var arr = [];
    for (var j = 0; j < RUN; j++) arr.push(state.prices[off + p.s + j]);
    var norm = arr.map(function (v) { return +(v / arr[0] * 100).toFixed(2); });
    var ma20 = WBCoach.sma(norm, 20);
    state.round = { it: p.it, s: p.s, kind: p.kind, tot: p.tot, norm: norm, ma20: ma20, dt0: state.meta.dates[p.s], dtEnd: state.meta.dates[p.s + RUN - 1] };
    state.step = 8;
    state.exited = false;
    state.exitStep = null;
    document.getElementById('coachBox').style.display = 'none';
    render();
  }

  function advance() {
    if (!state.round || state.exited) return;
    state.step = Math.min(RUN - 1, state.step + 4);
    if (state.step >= RUN - 1) finish(false);
    else render();
  }

  function exitNow() {
    if (!state.round || state.exited) return;
    state.exitStep = state.step;
    finish(true);
  }

  function finish(didExit) {
    state.exited = true;
    var r = state.round;
    var myRoi = (didExit ? r.norm[state.exitStep] : r.norm[RUN - 1]) - 100;
    var fullRoi = r.tot;
    var isBull = r.kind === 'BULL';
    var win = isBull ? (myRoi >= fullRoi * 0.55) : (myRoi > fullRoi + 15 || myRoi > -18);

    // Update behavioral radar
    if (isBull) {
      state.metrics.bullHold = Math.max(15, Math.min(98, state.metrics.bullHold + (didExit ? -12 : +14)));
      state.metrics.shockCalm = Math.max(15, Math.min(98, state.metrics.shockCalm + (didExit ? -8 : +10)));
    } else {
      state.metrics.bearCut = Math.max(15, Math.min(98, state.metrics.bearCut + (didExit && myRoi > -25 ? +15 : -14)));
      state.metrics.rrCtrl = Math.max(15, Math.min(98, state.metrics.rrCtrl + (didExit ? +10 : -12)));
    }
    state.metrics.trendFollow = Math.round((state.metrics.bullHold + state.metrics.bearCut) / 2);

    var score = win ? 0.92 : 0.15;
    var eloRes = WBGame.recordResult({ gameId: 'diamond', win: win, score: score, pnl: myRoi });

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '💎 克服了处置效应！' : '🧠 触发处置效应警示！') + ' 你的结算收益 ' + fmtSgn(myRoi) + ' vs 持有全程 ' + fmtSgn(fullRoi),
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      desCode: r.it.c,
      summary: '这是一只真实<b>' + (isBull ? '大牛股（全年 ' + fmtSgn(fullRoi) + '）' : '大熊股（全年 ' + fmtSgn(fullRoi) + '）') + '</b>：<b>' + r.it.sn + ' (' + r.it.c + ')</b>（' + r.dt0 + ' ~ ' + r.dtEnd + '）。' + (didExit ? ('你在第 ' + (state.exitStep + 1) + ' 周选择离场，锁定 ' + fmtSgn(myRoi) + '。') : ('你坚持钻石手拿满全年，收获 ' + fmtSgn(myRoi) + '。')),
      logic: [
        '<b>处置效应铁律（截断亏损，让利润奔跑）</b>：' + (isBull ? '大牛股中途必然出现 10%–20% 级别的洗盘回撤，只要未有效跌破紫色 MA20 生命线，就不应因害怕浮盈回吐而过早卖飞。' : '大熊股在跌破 MA20 后会出现多次诱多反抽，一旦亏损触及 -15%~-20% 纪律线或均线空头排列，必须果断止损。'),
        '<b>锚定成本心理误区</b>：市场不在乎你的买入成本 100；决定去留的唯一标准是当前趋势斜率与基本面是否破坏。'
      ],
      indicators: [
        '<b>紫色 MA20 趋势生命线</b>：最直观的持仓/离场过滤器——线上死拿、线下止损。',
        '<b>橙色成本基准线 (100)</b>：标出你在浮盈与浮亏切换时的心理承压区间。'
      ]
    });

    render();
  }

  function render() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var curPx = r.norm[state.step];
    var curPnl = curPx - 100;
    var wkChg = state.step > 0 ? ((r.norm[state.step] / r.norm[state.step - 1] - 1) * 100) : 0;

    document.getElementById('roundTitle').textContent = state.exited
      ? ('测试揭晓：' + r.it.sn + ' (' + r.it.c + ') · 全年 ' + fmtSgn(r.tot))
      : ('第 ' + (state.step + 1) + ' / ' + RUN + ' 周 · 匿名标的 [' + r.it.m + ' · ' + (r.it.s || '综合') + ']');

    var alertMsg = state.exited
      ? ('已结束 · 真实全程表现：' + fmtSgn(r.tot))
      : (wkChg <= -6 ? ('⚠ 突发警报：本周单周大跌 ' + wkChg.toFixed(1) + '%！你是扛住洗盘，还是马上止损？') : (curPnl >= 25 ? ('💰 浮盈已达 ' + fmtSgn(curPnl) + '！要落袋为安，还是继续拿大牛股？') : (curPnl <= -18 ? ('🩸 当前浮亏 ' + fmtSgn(curPnl) + '！继续死扛还是认赔止损？') : '当前走势推进中，决定继续持有或提前离场')));
    document.getElementById('alertBar').textContent = alertMsg;

    var kpis = [
      { l: '当前持仓浮盈亏', v: fmtSgn(curPnl), s: '成本 100 → 现价 ' + curPx.toFixed(1), col: curPnl >= 0 ? ud.up : ud.dn },
      { l: '最新单周涨跌', v: fmtSgn(wkChg), s: '周度情绪冲击', col: wkChg >= 0 ? ud.up : ud.dn },
      { l: '推进进度', v: (state.step + 1) + ' / ' + RUN + ' 周', s: '满 52 周自动结算' },
      { l: '全站 ELO 段位', v: WBGame.getTier(WBGame.loadAccount().elo).icon + ' ' + WBGame.loadAccount().elo, s: WBGame.getTier(WBGame.loadAccount().elo).name }
    ];
    document.getElementById('liveKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var visLen = state.exited ? RUN : state.step + 1;
    var xL = [];
    for (var i = 0; i < RUN; i++) xL.push(state.exited ? state.meta.dates[r.s + i].slice(2) : ('W' + (i + 1)));
    var lineData = r.norm.slice(0, visLen).concat(state.exited ? [] : new Array(RUN - visLen).fill(null));
    var maData = r.ma20.slice(0, visLen).concat(state.exited ? [] : new Array(RUN - visLen).fill(null));

    var ch = getChart('chartDia');
    if (ch) {
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 20, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xL, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: '买入成本=100', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [
          {
            name: '股价净值', type: 'line', data: lineData, showSymbol: false,
            lineStyle: { width: 2.8, color: curPnl >= 0 ? ud.up : ud.dn }, itemStyle: { color: curPnl >= 0 ? ud.up : ud.dn },
            markLine: {
              silent: true, symbol: 'none',
              data: [{ yAxis: 100, lineStyle: { type: 'dashed', color: '#d97706' }, label: { formatter: '买入成本 100', color: '#d97706', fontSize: 10 } }]
                .concat(state.exitStep !== null ? [{ xAxis: state.exitStep, lineStyle: { type: 'dashed', color: '#c8322b', width: 1.8 }, label: { formatter: '你的离场点', color: '#c8322b', fontSize: 10.5 } }] : [])
            }
          },
          { name: 'MA20 趋势生命线', type: 'line', data: maData, showSymbol: false, lineStyle: { width: 1.8, type: 'dashed', color: '#6366f1' }, itemStyle: { color: '#6366f1' } }
        ]
      }, true);
    }

    var chR = getChart('chartRadar');
    if (chR) {
      var m = state.metrics;
      chR.setOption({
        backgroundColor: 'transparent',
        radar: {
          radius: '66%',
          indicator: [
            { name: '拿牛股耐力', max: 100 },
            { name: '止损果断度', max: 100 },
            { name: '抗震荡定力', max: 100 },
            { name: '趋势顺从度', max: 100 },
            { name: '盈亏比控制', max: 100 }
          ],
          axisName: { color: ink, fontSize: 11 }, splitLine: { lineStyle: { color: split } }, axisLine: { lineStyle: { color: split } }
        },
        series: [{ type: 'radar', data: [{ value: [m.bullHold, m.bearCut, m.shockCalm, m.trendFollow, m.rrCtrl], name: '交易心理防线', lineStyle: { width: 2.5, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, areaStyle: { color: 'rgba(43,95,138,0.2)' } }] }]
      }, true);
    }

    document.getElementById('btnHold').disabled = state.exited;
    document.getElementById('btnExit').disabled = state.exited;
    document.getElementById('btnNext').style.display = state.exited ? 'inline-block' : 'none';
  }

  function init() {
    document.getElementById('btnHold').onclick = advance;
    document.getElementById('btnExit').onclick = exitNow;
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', render);
    window.addEventListener('desk-updown-change', render);

    Promise.all([
      WBGame.fetchToolsJSON('hs/data/hs_meta.json'),
      WBGame.fetchToolsBin('hs/data/hs_prices.bin')
    ]).then(function (res) {
      state.meta = res[0];
      state.prices = new Float32Array(res[1]);
      state.nDates = state.meta.dates.length;
      state.meta.items.forEach(function (it) { it.sn = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n; });
      buildPool();
      document.getElementById('asof').textContent = state.pool.length + ' 只极压大牛/大熊股库';
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
