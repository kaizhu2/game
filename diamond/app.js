(function () {
  'use strict';

  var RUN = 200;
  var state = { items: [], stocks: {}, pool: [], round: null, step: 25, exited: false, exitStep: null, metrics: { bullHold: 60, bearCut: 60, shockCalm: 60, trendFollow: 60, rrCtrl: 60 }, ind: { ma: true, boll: true, amt: true, macd: true, rsi: false } };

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

  function buildPool() {
    var out = [];
    state.items.forEach(function (it) {
      var st = state.stocks[it.c];
      if (!st || st.c.length < RUN + 20) return;
      for (var s = 10; s < st.c.length - RUN - 2; s += 60) {
        var tot = (st.c[s + RUN - 1] / st.c[s] - 1) * 100;
        if (tot >= 60 || tot <= -35) {
          out.push({ it: it, s: s, tot: tot, kind: tot >= 60 ? 'BULL' : 'BEAR' });
          break;
        }
      }
    });
    state.pool = out;
  }

  function pickRound() {
    if (!state.pool.length) return;
    var p = state.pool[Math.floor(Math.random() * state.pool.length)];
    var st = state.stocks[p.it.c], base = st.c[p.s];
    var ohlc = [], closes = [], amts = [], vols = [], dts = [];
    for (var j = 0; j < RUN; j++) {
      var k = p.s + j;
      ohlc.push([+(st.o[k] / base * 100).toFixed(2), +(st.c[k] / base * 100).toFixed(2), +(st.l[k] / base * 100).toFixed(2), +(st.h[k] / base * 100).toFixed(2)]);
      closes.push(+(st.c[k] / base * 100).toFixed(2));
      vols.push(st.v[k] || 0);
      amts.push(Math.round(st.c[k] * (st.v[k] || 0)));
      dts.push(st.d[k]);
    }
    var ma20 = WBCoach.sma(closes, 20), ma60 = WBCoach.sma(closes, 60);
    // Compute objective MA60 3-day structural stop-loss benchmark
    var ruleExitIdx = null, belowCnt = 0;
    for (var t = 62; t < RUN; t++) {
      if (ma60[t] !== null && closes[t] < ma60[t]) belowCnt++;
      else belowCnt = 0;
      if (belowCnt >= 3) { ruleExitIdx = t; break; }
    }
    var ruleRoi = ruleExitIdx !== null ? (closes[ruleExitIdx] - 100) : p.tot;

    state.round = {
      it: p.it, kind: p.kind, tot: p.tot,
      ohlc: ohlc, closes: closes, amts: amts, vols: vols, dts: dts,
      ma20: ma20, ma60: ma60,
      ruleExitIdx: ruleExitIdx, ruleRoi: ruleRoi,
      dt0: dts[0], dtEnd: dts[RUN - 1]
    };
    state.step = 25;
    state.exited = false;
    state.exitStep = null;
    document.getElementById('coachBox').style.display = 'none';
    render();
  }

  function advance() {
    if (!state.round || state.exited) return;
    var r = state.round;
    var target = Math.min(RUN - 1, state.step + 10);
    for (var i = state.step + 1; i <= target; i++) {
      var dr = (r.closes[i] / r.closes[i - 1] - 1) * 100;
      if (dr <= -5.5) { target = i; break; }
    }
    state.step = target;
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
    var exitIdx = didExit ? state.exitStep : (RUN - 1);
    var myRoi = r.closes[exitIdx] - 100;
    var fullRoi = r.tot;
    var isBull = r.kind === 'BULL';
    var win = isBull ? (myRoi >= fullRoi * 0.55) : (myRoi > fullRoi + 15 || myRoi > -18);

    if (isBull) {
      state.metrics.bullHold = Math.max(15, Math.min(98, state.metrics.bullHold + (didExit ? -12 : +14)));
      state.metrics.shockCalm = Math.max(15, Math.min(98, state.metrics.shockCalm + (didExit ? -8 : +10)));
    } else {
      state.metrics.bearCut = Math.max(15, Math.min(98, state.metrics.bearCut + (didExit && myRoi > -25 ? +15 : -14)));
      state.metrics.rrCtrl = Math.max(15, Math.min(98, state.metrics.rrCtrl + (didExit ? +10 : -12)));
    }
    state.metrics.trendFollow = Math.round((state.metrics.bullHold + state.metrics.bearCut) / 2);

    var exitSetup = WBCoach.analyzeSetup(r.ohlc, r.vols, exitIdx, RUN - 1, { market: r.it.m, asOfDt: r.dts[exitIdx] });
    var eloRes = WBGame.recordResult({
      gameId: 'diamond', win: win, score: win ? 0.92 : 0.15, pnl: myRoi,
      skills: ['trend', 'risk'],
      processGood: win || (didExit && exitSetup && !exitSetup.above60)
    });

    var ruleTxt = r.ruleExitIdx !== null
      ? ('若按「连续 3 日有效跌破 MA60 季线机械止损」规则，将在 <b>D' + (r.ruleExitIdx + 1) + '</b> 离场，结算 <b>' + fmtSgn(r.ruleRoi) + '</b>。')
      : ('全程从未连续 3 日跌破 MA60 季线，结构止损规则拿满全程 <b>' + fmtSgn(fullRoi) + '</b>。');

    WBCoach.renderCoach('coachBox', {
      win: win,
      setup: exitSetup,
      verdict: (win ? '💎 克服了处置效应！' : '🧠 触发处置效应警示！') + ' 你的结算 ' + fmtSgn(myRoi) + ' vs 全程 ' + fmtSgn(fullRoi),
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.it.c,
      summary: '这是一只真实<b>' + (isBull ? '大牛股（200D ' + fmtSgn(fullRoi) + '）' : '大熊股（200D ' + fmtSgn(fullRoi) + '）') + '</b>：<b>' + r.it.n + ' (' + r.it.c + ')</b>（' + r.dt0 + ' ~ ' + r.dtEnd + '）。' + ruleTxt,
      logic: [
        '<b>洗盘 vs 破位的客观分界线</b>：' + (isBull ? '大牛股中途常有单日 -5% 以上恐慌阴线，但只要量能未见顶派发且未连续 3 日有效跌破蓝虚线 MA60，就属于趋势内健康洗盘。' : '大熊股跌破 MA60 后均线向下发散，任何缩量反抽受压于 MA20 都是减仓止损窗口，死扛只会放大损失。'),
        '<b>你的离场点结构诊断</b>：' + (didExit ? ('你在 D' + (exitIdx + 1) + ' 离场时，股价' + (exitSetup && exitSetup.above60 ? '仍在 MA60 之上（属于情绪化提前下车风险）' : '已跌破 MA60（符合结构风控离场）') + '。') : '你选择全程死拿到底，' + (isBull ? '吃满了主升复利！' : '未设结构止损线，硬扛了整个下跌周期！')),
        '<b>用机械规则替代情绪</b>：不要问「涨够了没有」或「什么时候回本」，只问「是否有效跌破 MA60 / 2×ATR 止损结构」。'
      ],
      empirical: WBCoach.EMPIRICAL.diamond_psych,
      showBase60: false
    });
    render();
  }

  function render() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var curPx = r.closes[state.step], curPnl = curPx - 100;
    var dayChg = state.step > 0 ? ((r.closes[state.step] / r.closes[state.step - 1] - 1) * 100) : 0;
    var curMa20 = r.ma20[state.step], curMa60 = r.ma60[state.step];
    var structHint = (curMa60 !== null) ? (curPx >= curMa60 ? '结构：MA60 季线上方' : '⚠ 已跌破 MA60 季线') : (curMa20 !== null ? (curPx >= curMa20 ? '结构：MA20 上方' : 'MA20 下方') : '日度结构跟踪');

    document.getElementById('roundTitle').textContent = state.exited
      ? ('测试揭晓：' + r.it.n + ' (' + r.it.c + ') · 200D 全程 ' + fmtSgn(r.tot))
      : ('第 ' + (state.step + 1) + ' / ' + RUN + ' 交易日 · 匿名日 K 极压测试 [' + r.it.m + ' · ' + r.it.s + ']');

    document.getElementById('alertBar').textContent = state.exited
      ? ('已结束 · 200 交易日全程真实涨跌：' + fmtSgn(r.tot) + ' · MA60 规则止损对照：' + fmtSgn(r.ruleRoi))
      : (dayChg <= -5 ? ('⚠ 突发长阴警报：今日单日暴跌 ' + dayChg.toFixed(1) + '%！（' + structHint + '）是洗盘，还是破位止损点？') : (curPnl >= 25 ? ('💰 浮盈已达 ' + fmtSgn(curPnl) + '（' + structHint + '）！落袋为安还是让利润奔跑？') : (curPnl <= -18 ? ('🩸 浮亏已达 ' + fmtSgn(curPnl) + '（' + structHint + '）！死扛还是执行结构止损？') : ('日 K 推进中 · ' + structHint + '（每次 +10 交易日，遇单日大跌自动触发警报）'))));

    var kpis = [
      { l: '当前持仓浮盈亏', v: fmtSgn(curPnl), s: '成本 100 → 现价 ' + curPx.toFixed(1), col: curPnl >= 0 ? ud.up : ud.dn },
      { l: '当日单日涨跌', v: fmtSgn(dayChg), s: structHint, col: dayChg >= 0 ? ud.up : ud.dn },
      { l: '推进进度', v: (state.step + 1) + ' / ' + RUN + ' 天', s: '满 200 交易日结算' },
      { l: '全站 ELO 段位', v: WBGame.getTier(WBGame.loadAccount().elo).icon + ' ' + WBGame.loadAccount().elo, s: WBGame.getTier(WBGame.loadAccount().elo).name }
    ];
    document.getElementById('liveKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var visLen = state.exited ? RUN : state.step + 1;
    var xL = r.dts.map(function (d, i) { return state.exited ? d.slice(2) : ('D' + (i + 1)); });
    var ohlcVis = r.ohlc.slice(0, visLen).concat(state.exited ? [] : new Array(RUN - visLen).fill('-'));
    var amtVis = r.amts.slice(0, visLen).concat(state.exited ? [] : new Array(RUN - visLen).fill(null));
    var markLines = [{ yAxis: 100, lineStyle: { type: 'dashed', color: '#d97706' }, label: { formatter: '买入成本 100', color: '#d97706', fontSize: 10 } }];
    if (state.exitStep !== null) {
      markLines.push({ xAxis: state.exitStep, lineStyle: { type: 'dashed', color: '#c8322b', width: 1.8 }, label: { formatter: '你的离场点', color: '#c8322b', fontSize: 10.5 } });
    }
    if (state.exited && r.ruleExitIdx !== null) {
      markLines.push({ xAxis: r.ruleExitIdx, lineStyle: { type: 'dotted', color: '#6366f1', width: 1.6 }, label: { formatter: 'MA60规则止损', color: '#6366f1', fontSize: 10 } });
    }

    var ch = getChart('chartDia');
    if (ch) {
      ch.setOption(WBCoach.buildCandleOption({
        dates: xL, ohlc: ohlcVis, amts: amtVis, ind: state.ind,
        markLines: markLines, yName: '成本=100'
      }), true);
    }

    var chR = getChart('chartRadar');
    if (chR) {
      var m = state.metrics;
      chR.setOption({
        backgroundColor: 'transparent',
        radar: {
          radius: '66%',
          indicator: [{ name: '拿牛股耐力', max: 100 }, { name: '止损果断度', max: 100 }, { name: '抗震荡定力', max: 100 }, { name: '趋势顺从度', max: 100 }, { name: '盈亏比控制', max: 100 }],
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
    document.getElementById('btnHold').textContent = '💎 钻石手 · 继续持有 (+10 交易日)';
    document.getElementById('btnHold').onclick = advance;
    document.getElementById('btnExit').onclick = exitNow;
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', render);
    window.addEventListener('desk-updown-change', render);
    window.addEventListener('wbcoach-models-ready', render);
    WBCoach.mountIndicatorBar('indBar', state.ind, render, {
      getSetup: function () { return state.round ? WBCoach.analyzeSetup(state.round.ohlc, state.round.vols, state.step, undefined, { market: state.round.it.m, asOfDt: state.round.dts[state.step] }) : null; }
    });

    WBGame.fetchAllDaily().then(function (res) {
      state.items = res.index.items || [];
      state.stocks = res.stocks || {};
      buildPool();
      document.getElementById('asof').textContent = state.pool.length + ' 只日 K 大牛/大熊极压库';
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
