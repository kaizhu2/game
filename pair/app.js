(function () {
  'use strict';

  var PRE = 120;
  var state = { items: [], stocks: {}, rvMap: {}, bySector: {}, fwd: 20, round: null, revealed: false, trendPicks: 0, revPicks: 0, ind: { ma: true, boll: true, amt: true, macd: true, rsi: false } };

  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    var ch = echarts.getInstanceByDom(el) || echarts.init(el);
    WBCoach.registerChart(ch);
    return ch;
  }
  function fmt(v, d) { return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(d === undefined ? 1 : d); }
  function fmtSgn(v) { return (v === null || v === undefined || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function alignDates(sa, sb) {
    var mapB = {};
    for (var i = 0; i < sb.d.length; i++) mapB[sb.d[i]] = i;
    var pairs = [];
    for (var j = 0; j < sa.d.length; j++) {
      var ib = mapB[sa.d[j]];
      if (ib !== undefined) pairs.push([sa.d[j], j, ib]);
    }
    return pairs;
  }

  function buildLeg(it, st, idxs, t0Idx, asOfDt) {
    var base = st.c[idxs[t0Idx]];
    var ohlc = [], closes = [], amts = [], vols = [];
    for (var j = 0; j < idxs.length; j++) {
      var k = idxs[j];
      ohlc.push([+(st.o[k] / base * 100).toFixed(2), +(st.c[k] / base * 100).toFixed(2), +(st.l[k] / base * 100).toFixed(2), +(st.h[k] / base * 100).toFixed(2)]);
      closes.push(+(st.c[k] / base * 100).toFixed(2));
      vols.push(st.v[k] || 0);
      amts.push(Math.round(st.c[k] * (st.v[k] || 0)));
    }
    var preC = closes.slice(0, t0Idx + 1);
    var setup = WBCoach.analyzeSetup(ohlc, vols, t0Idx, closes.length - 1, { market: it.m, asOfDt: asOfDt });
    var rv = state.rvMap[it.c] || {};
    var peak = Math.max.apply(null, preC), trough = Math.min.apply(null, preC);
    return {
      it: it, ohlc: ohlc, closes: closes, amts: amts,
      setup: setup,
      r6m: (closes[t0Idx] / closes[0] - 1) * 100,
      fwd: (closes[closes.length - 1] / closes[t0Idx] - 1) * 100,
      resLvl: +peak.toFixed(2), supLvl: +trough.toFixed(2),
      peNow: rv.pe_ntm || rv.pe_ttm || null, roeNow: rv.roe
    };
  }

  function pickRound() {
    var fwd = state.fwd;
    var minSpread = fwd <= 25 ? 2.5 : 4.5;
    var secs = Object.keys(state.bySector).filter(function (k) { return state.bySector[k].length >= 2; });
    if (!secs.length) return;
    for (var attempt = 0; attempt < 200; attempt++) {
      var sk = secs[Math.floor(Math.random() * secs.length)];
      var list = state.bySector[sk];
      var i1 = Math.floor(Math.random() * list.length);
      var i2 = Math.floor(Math.random() * list.length);
      if (i1 === i2) continue;
      var a = list[i1], b = list[i2];
      var pairs = alignDates(state.stocks[a.c], state.stocks[b.c]);
      if (pairs.length < PRE + fwd + 65) continue;
      var s = 40 + Math.floor(Math.random() * Math.max(1, pairs.length - PRE - fwd - 45));
      var slice = pairs.slice(s, s + PRE + fwd + 1);
      var dts = slice.map(function (p) { return p[0]; });
      var legA = buildLeg(a, state.stocks[a.c], slice.map(function (p) { return p[1]; }), PRE, dts[PRE]);
      var legB = buildLeg(b, state.stocks[b.c], slice.map(function (p) { return p[2]; }), PRE, dts[PRE]);
      if (Math.abs(legA.fwd - legB.fwd) < minSpread) continue;

      state.round = { sec: a.s, mkt: a.m, fwd: fwd, hzLbl: fwd === 20 ? '1个月 (20D)' : '3个月 (60D)', dts: dts, dtT0: dts[PRE], dtEnd: dts[PRE + fwd], A: legA, B: legB };
      state.revealed = false;
      renderRound();
      return;
    }
  }

  function renderCard(label, obj, color, hzLbl) {
    var stp = obj.setup;
    var title = state.revealed
      ? (label + '：' + obj.it.n + ' (' + obj.it.c + ') · 后 ' + hzLbl + ' ' + fmtSgn(obj.fwd))
      : ('匿名标的 ' + label + '（' + obj.it.m + ' · ' + obj.it.s + ' · 纯 PIT 技术卡）');
    return '<div class="clue" style="padding:13px 15px;border-top:3px solid ' + color + '">' +
      '<div style="font-size:14.5px;font-weight:800;margin-bottom:9px;color:' + color + '">' + title + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">' +
        '<div><div class="kl">前 120D 动量 / 乖离</div><div class="kv">' + fmtSgn(obj.r6m) + '</div><div class="ks">MA20乖离 ' + fmtSgn(stp.bias20) + '</div></div>' +
        '<div><div class="kl">趋势 / MACD</div><div class="kv" style="font-size:13.5px">' + stp.trendLabel + '</div><div class="ks">' + stp.macdCross + '</div></div>' +
        '<div><div class="kl">RSI14 / 量比 / 波动</div><div class="kv" style="font-size:14px">' + fmt(stp.rsi0, 1) + ' / ' + fmt(stp.vr, 2) + 'x</div><div class="ks">BOLL %B ' + fmt(stp.pctB, 2) + ' · RV20 ' + fmt(stp.rv20, 0) + '%</div></div>' +
      '</div></div>';
  }

  function renderLegChart(chartId, obj, dts, fwd) {
    var ch = getChart(chartId);
    if (!ch) return;
    var visN = state.revealed ? PRE + fwd + 1 : PRE + 1;
    var xLbls = dts.map(function (d, i) { return state.revealed ? d.slice(2) : (i <= PRE ? ('D' + (i + 1)) : ('+' + (i - PRE) + 'D')); });
    var ohlcVis = obj.ohlc.slice(0, visN).concat(state.revealed ? [] : new Array(fwd).fill('-'));
    var amtVis = obj.amts.slice(0, visN).concat(state.revealed ? [] : new Array(fwd).fill(null));
    var markLines = [
      { xAxis: PRE, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.5 }, label: { formatter: 'T0', color: '#3b82f6', fontSize: 10 } }
    ];
    if (state.revealed) {
      markLines.push({ yAxis: obj.resLvl, lineStyle: { type: 'dotted', color: '#c8322b', width: 1.1 }, label: { formatter: '前高 ' + obj.resLvl, color: '#c8322b', fontSize: 9.5 } });
      markLines.push({ yAxis: obj.supLvl, lineStyle: { type: 'dotted', color: '#12874a', width: 1.1 }, label: { formatter: '前低 ' + obj.supLvl, color: '#12874a', fontSize: 9.5 } });
    }
    ch.setOption(WBCoach.buildCandleOption({
      dates: xLbls, ohlc: ohlcVis, amts: amtVis, ind: state.ind,
      markLines: markLines, yName: 'T0=100', zoomStart: state.revealed ? 0 : 10
    }), true);
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('擂台揭晓：' + r.A.it.n + ' (' + fmtSgn(r.A.fwd) + ') vs ' + r.B.it.n + ' (' + fmtSgn(r.B.fwd) + ') · 相对超额 ' + fmtSgn(r.A.fwd - r.B.fwd))
      : ('同行业纯 PIT 日 K 对决 [' + r.mkt + ' · ' + r.sec + ']：对比两张日 K 蜡烛图与技术面强弱，盲选未来 ' + r.hzLbl + ' 胜者');
    document.getElementById('titleA').textContent = state.revealed ? ('标的 A：' + r.A.it.n + ' (' + r.A.it.c + ') · 后 ' + r.hzLbl + ' ' + fmtSgn(r.A.fwd)) : '标的 A · 120 交易日日 K 蜡烛图 + BOLL / 成交额 / MACD / RSI';
    document.getElementById('titleB').textContent = state.revealed ? ('标的 B：' + r.B.it.n + ' (' + r.B.it.c + ') · 后 ' + r.hzLbl + ' ' + fmtSgn(r.B.fwd)) : '标的 B · 120 交易日日 K 蜡烛图 + BOLL / 成交额 / MACD / RSI';

    document.getElementById('battleCards').innerHTML = renderCard('A', r.A, '#12874a', r.hzLbl) + renderCard('B', r.B, '#2b5f8a', r.hzLbl);
    renderLegChart('chartPairA', r.A, r.dts, r.fwd);
    renderLegChart('chartPairB', r.B, r.dts, r.fwd);

    document.getElementById('btnPickA').disabled = state.revealed;
    document.getElementById('btnPickB').disabled = state.revealed;
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
    if (!state.revealed) document.getElementById('coachBox').style.display = 'none';
  }

  function submit(pick) {
    if (state.revealed || !state.round) return;
    var r = state.round;
    state.revealed = true;
    var spread = r.A.fwd - r.B.fwd;
    var winner = spread >= 0 ? 'A' : 'B';
    var win = pick === winner;
    var pnl = pick === 'A' ? spread : -spread;
    var chosen = pick === 'A' ? r.A : r.B, other = pick === 'A' ? r.B : r.A;
    if (chosen.r6m >= other.r6m) state.trendPicks++;
    else state.revPicks++;

    var goodProc = chosen.setup.signalBias >= other.setup.signalBias - 0.15;
    var eloRes = WBGame.recordResult({
      gameId: 'pair', win: win, score: win ? (Math.abs(spread) > 15 ? 1 : 0.85) : 0.1, pnl: pnl,
      skills: ['trend', 'momentum', 'volume'],
      processGood: goodProc
    });
    var winObj = winner === 'A' ? r.A : r.B, losObj = winner === 'A' ? r.B : r.A;
    var ws = winObj.setup, ls = losObj.setup;

    WBCoach.renderCoach('coachBox', {
      win: win,
      setup: ws,
      horizonDays: r.fwd,
      verdict: (win ? '✅ 同业配对胜出！' : '❌ 选错领跑标的！') + ' 胜者 ' + winner + ' (' + winObj.it.n + ') 未来 ' + r.hzLbl + ' 跑赢 ' + fmtSgn(Math.abs(spread)),
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: winObj.it.c,
      summary: '在 ' + r.dtT0 + ' → ' + r.dtEnd + ' 期间，<b>' + r.A.it.n + '</b> 录得 ' + fmtSgn(r.A.fwd) + '，<b>' + r.B.it.n + '</b> 录得 ' + fmtSgn(r.B.fwd) + '，多空配对超额 <b>' + fmtSgn(spread) + '</b>。<br/><span style="color:var(--ink3);font-size:11.5px">注：为杜绝未来函数，决策前仅展示 T0 纯历史技术面；当前参考快照 ROE：' + r.A.it.n + ' ' + fmt(r.A.roeNow, 1) + '% vs ' + r.B.it.n + ' ' + fmt(r.B.roeNow, 1) + '%。</span>',
      logic: [
        '<b>同业相对趋势拆解</b>：胜者 ' + winObj.it.n + ' 在 T0 为「' + ws.trendLabel + ' / ' + ws.macdCross + '」（综合技术分 ' + ws.signalBias + '），败者 ' + losObj.it.n + ' 为「' + ls.trendLabel + ' / ' + ls.macdCross + '」（技术分 ' + ls.signalBias + '）。',
        '<b>波动率与超买超卖对比</b>：胜者 T0 Wilder RSI=' + fmt(ws.rsi0, 1) + '、BOLL %B=' + fmt(ws.pctB, 2) + '、MA20乖离 ' + fmtSgn(ws.bias20) + '；败者 RSI=' + fmt(ls.rsi0, 1) + '、%B=' + fmt(ls.pctB, 2) + '、乖离 ' + fmtSgn(ls.bias20) + '。',
        '<b>资金流向校验</b>：胜者 T0 量价表现为「' + ws.volLabel + '（5D量比 ' + fmt(ws.vr, 2) + 'x）」，配对交易中资金持续流入且回踩 MA20 不破的一方往往在 6M 内持续拉大剪刀差。'
      ],
      empirical: WBCoach.EMPIRICAL.pair_rel,
      showBase60: false
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.pair || { rounds: 0, wins: 0, eloDelta: 0 };
    var styleTxt = (state.trendPicks + state.revPicks) < 2 ? '待样本积累' : (state.trendPicks >= state.revPicks ? '顺势强者恒强派' : '低位均值回归派');
    var kpis = [
      { l: '日 K 擂台场次', v: g.rounds + ' 场', s: '同业配对胜率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站 ELO ' + acc.elo, col: g.eloDelta >= 0 ? '#12874a' : '#c8322b' },
      { l: '你的看图流派', v: styleTxt, s: '追强 ' + state.trendPicks + ' · 抄弱 ' + state.revPicks },
      { l: '当前段位', v: WBGame.getTier(acc.elo).icon + ' ' + WBGame.getTier(acc.elo).name, s: '连胜 ' + acc.streak + ' 场' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function init() {
    document.getElementById('btnPickA').onclick = function () { submit('A'); };
    document.getElementById('btnPickB').onclick = function () { submit('B'); };
    document.getElementById('btnNext').onclick = pickRound;
    document.querySelectorAll('#hzBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#hzBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.fwd = Number(b.getAttribute('data-h')) || 20;
        pickRound();
      };
    });
    WBCoach.mountIndicatorBar('indBar', state.ind, renderRound);
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('desk-updown-change', renderRound);
    window.addEventListener('wbgame-account-change', renderStats);

    Promise.all([
      WBGame.fetchAllDaily(),
      WBGame.fetchToolsJSON('rv/data/rv_snapshot.json').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      state.items = res[0].index.items || [];
      state.stocks = res[0].stocks || {};
      (res[1].items || []).forEach(function (x) { state.rvMap[x.c] = x; });
      state.items.forEach(function (it) {
        if (!it.s) return;
        var k = it.m + '|' + it.s;
        (state.bySector[k] = state.bySector[k] || []).push(it);
      });
      document.getElementById('asof').textContent = Object.keys(state.bySector).length + ' 个同业纯 PIT 日 K 分组';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
