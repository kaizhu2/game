(function () {
  'use strict';

  var PRE = 120, FWD = 120;
  var state = { items: [], stocks: {}, rvMap: {}, siMap: {}, bySector: {}, round: null, revealed: false, fundPicks: 0, momPicks: 0, ind: { ma: true, boll: true, amt: true, macd: true } };

  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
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

  function buildLeg(it, st, idxs, t0Idx) {
    var base = st.c[idxs[t0Idx]]; // normalize T0 = 100
    var ohlc = [], closes = [], amts = [], vols = [];
    for (var j = 0; j < idxs.length; j++) {
      var k = idxs[j];
      ohlc.push([+(st.o[k] / base * 100).toFixed(2), +(st.c[k] / base * 100).toFixed(2), +(st.l[k] / base * 100).toFixed(2), +(st.h[k] / base * 100).toFixed(2)]);
      closes.push(+(st.c[k] / base * 100).toFixed(2));
      vols.push(st.v[k] || 0);
      amts.push(Math.round(st.c[k] * (st.v[k] || 0)));
    }
    var preC = closes.slice(0, t0Idx + 1);
    var r6m = (closes[t0Idx] / closes[0] - 1) * 100;
    var fwd6m = (closes[closes.length - 1] / closes[t0Idx] - 1) * 100;
    var ma20 = WBCoach.sma(preC, 20), ma60 = WBCoach.sma(preC, 60);
    var m = WBCoach.macd(preC, 12, 26, 9);
    var rsi14 = WBCoach.rsi(preC, 14);
    var vr = WBCoach.volRatio(vols, t0Idx);
    var rv = state.rvMap[it.c] || {}, si = state.siMap[it.c] || {};
    var peak = Math.max.apply(null, preC), trough = Math.min.apply(null, preC);
    return {
      it: it, ohlc: ohlc, closes: closes, amts: amts,
      r6m: r6m, fwd: fwd6m, rsi14: rsi14, vr: vr,
      bullTech: (ma20[t0Idx] && ma60[t0Idx] && closes[t0Idx] > ma20[t0Idx] && ma20[t0Idx] > ma60[t0Idx]),
      macdPos: (m.dif[t0Idx] !== null && m.dea[t0Idx] !== null && m.dif[t0Idx] > m.dea[t0Idx]),
      resLvl: +peak.toFixed(2), supLvl: +trough.toFixed(2),
      pe: rv.pe_ntm || rv.pe_ttm || null, pb: rv.pb, roe: rv.roe, rev_g: rv.rev_g, si: si.si_pct
    };
  }

  function pickRound() {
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
      if (pairs.length < PRE + FWD + 65) continue;
      var s = 40 + Math.floor(Math.random() * Math.max(1, pairs.length - PRE - FWD - 45));
      var slice = pairs.slice(s, s + PRE + FWD + 1);
      var dts = slice.map(function (p) { return p[0]; });
      var legA = buildLeg(a, state.stocks[a.c], slice.map(function (p) { return p[1]; }), PRE);
      var legB = buildLeg(b, state.stocks[b.c], slice.map(function (p) { return p[2]; }), PRE);
      if (Math.abs(legA.fwd - legB.fwd) < 5) continue;

      state.round = { sec: a.s, mkt: a.m, dts: dts, dtT0: dts[PRE], dtEnd: dts[PRE + FWD], A: legA, B: legB };
      state.revealed = false;
      renderRound();
      return;
    }
  }

  function renderCard(label, obj, color) {
    var title = state.revealed ? (label + '：' + obj.it.n + ' (' + obj.it.c + ') · 后 6M ' + fmtSgn(obj.fwd)) : ('匿名标的 ' + label + '（' + obj.it.m + ' · ' + obj.it.s + '）');
    return '<div class="clue" style="padding:13px 15px;border-top:3px solid ' + color + '">' +
      '<div style="font-size:14.5px;font-weight:800;margin-bottom:9px;color:' + color + '">' + title + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">' +
        '<div><div class="kl">P/E / P/B</div><div class="kv">' + (obj.pe ? fmt(obj.pe, 1) + 'x' : '—') + '</div><div class="ks">PB ' + fmt(obj.pb, 2) + 'x</div></div>' +
        '<div><div class="kl">ROE / 营收增速</div><div class="kv">' + fmt(obj.roe, 1) + '%</div><div class="ks">增速 ' + fmtSgn(obj.rev_g) + '</div></div>' +
        '<div><div class="kl">前 120D 动量</div><div class="kv">' + fmtSgn(obj.r6m) + '</div><div class="ks">RSI ' + fmt(obj.rsi14, 1) + ' · 量比 ' + fmt(obj.vr, 2) + 'x</div></div>' +
      '</div></div>';
  }

  function renderLegChart(chartId, obj, dts) {
    var ch = getChart(chartId);
    if (!ch) return;
    var visN = state.revealed ? PRE + FWD + 1 : PRE + 1;
    var xLbls = dts.map(function (d, i) { return state.revealed ? d.slice(2) : (i <= PRE ? ('D' + (i + 1)) : ('+' + (i - PRE) + 'D')); });
    var ohlcVis = obj.ohlc.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var amtVis = obj.amts.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));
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
      : ('同行业日 K 对决 [' + r.mkt + ' · ' + r.sec + ']：对比两张日 K 蜡烛图与基本面，盲选未来 6M 胜者');
    document.getElementById('titleA').textContent = state.revealed ? ('标的 A：' + r.A.it.n + ' (' + r.A.it.c + ') · 后续 6M ' + fmtSgn(r.A.fwd)) : '标的 A · 120 交易日日 K 蜡烛图 + BOLL / 成交额 / MACD';
    document.getElementById('titleB').textContent = state.revealed ? ('标的 B：' + r.B.it.n + ' (' + r.B.it.c + ') · 后续 6M ' + fmtSgn(r.B.fwd)) : '标的 B · 120 交易日日 K 蜡烛图 + BOLL / 成交额 / MACD';

    document.getElementById('battleCards').innerHTML = renderCard('A', r.A, '#12874a') + renderCard('B', r.B, '#2b5f8a');
    renderLegChart('chartPairA', r.A, r.dts);
    renderLegChart('chartPairB', r.B, r.dts);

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
    if (chosen.r6m > other.r6m) state.momPicks++;
    if ((chosen.roe || 0) > (other.roe || 0)) state.fundPicks++;

    var eloRes = WBGame.recordResult({ gameId: 'pair', win: win, score: win ? (Math.abs(spread) > 15 ? 1 : 0.85) : 0.1, pnl: pnl });
    var winObj = winner === 'A' ? r.A : r.B, losObj = winner === 'A' ? r.B : r.A;

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 同业配对胜出！' : '❌ 选错领跑标的！') + ' 胜者 ' + winner + ' (' + winObj.it.n + ') 6M 跑赢 ' + fmtSgn(Math.abs(spread)),
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: winObj.it.c,
      summary: '在 ' + r.dtT0 + ' → ' + r.dtEnd + ' 期间，<b>' + r.A.it.n + '</b> 录得 ' + fmtSgn(r.A.fwd) + '，<b>' + r.B.it.n + '</b> 录得 ' + fmtSgn(r.B.fwd) + '，多空配对超额 <b>' + fmtSgn(spread) + '</b>。',
      logic: [
        '<b>日线趋势强弱对比</b>：胜者 ' + winObj.it.n + ' 在 T0 时点日线' + (winObj.bullTech ? '呈 MA20>MA60 多头排列' : '处于超跌筑底结构') + '、MACD ' + (winObj.macdPos ? '金叉/红柱占优' : '处于低位钝化') + '，对比败者 ' + losObj.it.n + ' 的结构分化清晰。',
        '<b>基本面质量锚定</b>：同业配对天然剥离行业 Beta，长期胜负由 <b>ROE 差（' + fmt(winObj.roe, 1) + '% vs ' + fmt(losObj.roe, 1) + '%）</b>与 <b>相对估值性价比</b>决定。',
        '<b>量价背离过滤</b>：优先做多成交额温和放大、回踩 BOLL 中轨不破的一方，回避高位放量长上影滞涨的一方。'
      ],
      indicators: [
        '<b>左右同步日 K + MA20/MA60</b>：同屏对比哪一方站稳生命线且均线斜率更陡峭。',
        '<b>BOLL 上下轨 + MACD 动能柱</b>：识别一方处于主升浪发散、另一方已出现顶背离的剪刀差机会。',
        '<b>成交额柱状图</b>：确认机构主买资金正在向哪只同业龙头集中。'
      ],
      empirical: WBCoach.EMPIRICAL.pair_rel
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.pair || { rounds: 0, wins: 0, eloDelta: 0 };
    var styleTxt = (state.fundPicks + state.momPicks) < 2 ? '待样本积累' : (state.fundPicks >= state.momPicks ? '基本面质量派' : '趋势动量派');
    var kpis = [
      { l: '日 K 擂台场次', v: g.rounds + ' 场', s: '同业配对胜率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站 ELO ' + acc.elo, col: g.eloDelta >= 0 ? '#12874a' : '#c8322b' },
      { l: '你的选股流派', v: styleTxt, s: '质量选择 ' + state.fundPicks + ' · 动量选择 ' + state.momPicks },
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
    WBCoach.mountIndicatorBar('indBar', state.ind, renderRound);
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('desk-updown-change', renderRound);
    window.addEventListener('wbgame-account-change', renderStats);

    Promise.all([
      WBGame.fetchAllDaily(),
      WBGame.fetchToolsJSON('rv/data/rv_snapshot.json').catch(function () { return { items: [] }; }),
      WBGame.fetchToolsJSON('si/data/si_snapshot.json').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      state.items = res[0].index.items || [];
      state.stocks = res[0].stocks || {};
      (res[1].items || []).forEach(function (x) { state.rvMap[x.c] = x; });
      (res[2].items || []).forEach(function (x) { state.siMap[x.c] = x; });
      state.items.forEach(function (it) {
        if (!it.s) return;
        var k = it.m + '|' + it.s;
        (state.bySector[k] = state.bySector[k] || []).push(it);
      });
      document.getElementById('asof').textContent = Object.keys(state.bySector).length + ' 个同业日 K 分组 · 5Y 真实蜡烛图';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
