(function () {
  'use strict';

  var PRE = 60, FWD = 20;
  var state = { events: [], stocks: {}, ivMeta: null, ivArr: null, ivDates: [], round: null, revealed: false, sellNewsCnt: 0, ind: { ma: true, boll: true, amt: true, macd: true, rsi: false } };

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
  function fmtSgn(v) { return (v === null || v === undefined || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function findDateIdx(dates, targetDt) {
    var lo = 0, hi = dates.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (dates[mid] < targetDt) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }


  function getPitIv(code, t0Dt) {
    if (!state.ivMeta || !state.ivArr || !state.ivDates.length || !t0Dt) return null;
    var rec = state.ivMeta.by_code && state.ivMeta.by_code[code];
    if (!rec) return null;
    var nD = state.ivMeta.n_dates || state.ivDates.length;
    var off = rec.i * nD;
    var idx = -1;
    for (var j = 0; j < state.ivDates.length; j++) {
      if (state.ivDates[j] <= t0Dt) idx = j;
      else break;
    }
    if (idx < 0) return null;
    var cur = idx;
    while (cur >= Math.max(0, idx - 2) && !(isFinite(state.ivArr[off + cur]) && state.ivArr[off + cur] > 0)) cur--;
    if (cur < Math.max(0, idx - 2) || !(isFinite(state.ivArr[off + cur]) && state.ivArr[off + cur] > 0)) return null;
    var iv0 = state.ivArr[off + cur];
    var iv4 = (cur >= 4 && isFinite(state.ivArr[off + cur - 4]) && state.ivArr[off + cur - 4] > 0) ? (iv0 - state.ivArr[off + cur - 4]) : null;
    var w52 = [];
    for (var k = Math.max(0, cur - 51); k <= cur; k++) {
      var val = state.ivArr[off + k];
      if (isFinite(val) && val > 0) w52.push(val);
    }
    var pct = w52.length >= 12 ? (w52.filter(function (x) { return x <= iv0; }).length / w52.length * 100) : null;
    return { iv30: iv0, ivChg4w: iv4, ivPct1y: pct };
  }

  function pickRound() {
    if (!state.events.length) return;
    var ev = state.events[Math.floor(Math.random() * state.events.length)];
    var st = state.stocks[ev.c];
    var t0 = ev.t0;
    var base = st.c[t0];
    var ohlc = [], closes = [], amts = [], vols = [], dts = [];
    for (var j = t0 - PRE; j <= t0 + FWD; j++) {
      ohlc.push([+(st.o[j] / base * 100).toFixed(2), +(st.c[j] / base * 100).toFixed(2), +(st.l[j] / base * 100).toFixed(2), +(st.h[j] / base * 100).toFixed(2)]);
      closes.push(+(st.c[j] / base * 100).toFixed(2));
      vols.push(st.v[j] || 0);
      amts.push(Math.round(st.c[j] * (st.v[j] || 0)));
      dts.push(st.d[j]);
    }
    var setup = WBCoach.analyzeSetup(ohlc, vols, PRE, PRE + FWD, { market: ev.m });
    var pitIv = getPitIv(ev.c, dts[PRE]);
    var ernPre = WBCoach.evaluateEarningsPre ? WBCoach.evaluateEarningsPre(ohlc, vols, PRE, { market: ev.m, histErnMove: ev.histErnMove, lagR1w: ev.lagR1w, iv30: pitIv ? pitIv.iv30 : null, ivChg4w: pitIv ? pitIv.ivChg4w : null, ivPct1y: pitIv ? pitIv.ivPct1y : null }) : null;
    var r3mPre = (closes[PRE] / closes[0] - 1) * 100;
    var r1wPre = (closes[PRE] / closes[Math.max(0, PRE - 5)] - 1) * 100;
    var r5dFwd = (closes[PRE + 5] / closes[PRE] - 1) * 100;
    var r20dFwd = (closes[PRE + FWD] / closes[PRE] - 1) * 100;
    // Strictly PIT pre-earnings 20D realized volatility -> 5-day 1-sigma corridor (zero 2026 live IV leakage!)
    var rv20 = (setup && setup.rv20) ? setup.rv20 : 35;
    var pitBand5d = +(rv20 * Math.sqrt(5 / 252)).toFixed(1);
    // Detect post-earnings day-1 gap & volume surge for PEAD teaching
    var gap1 = ohlc[PRE + 1] ? +((ohlc[PRE + 1][0] / closes[PRE] - 1) * 100).toFixed(1) : 0;
    var vrPost1 = WBCoach.volRatio(vols, PRE + 1);

    state.round = Object.assign({}, ev, {
      dts: dts, ohlc: ohlc, closes: closes, amts: amts, vols: vols,
      setup: setup, ernPre: ernPre, pitIv: pitIv,
      r3mPre: r3mPre, r1wPre: r1wPre, r5dFwd: r5dFwd, r20dFwd: r20dFwd,
      rv20: rv20, pitBand5d: pitBand5d, gap1: gap1, vrPost1: vrPost1
    });
    state.revealed = false;
    WBCoach.refreshHintDrawer('indBar', setup);
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    if (!r.ernPre && WBCoach.evaluateEarningsPre) r.ernPre = WBCoach.evaluateEarningsPre(r.ohlc, r.vols, PRE, { market: r.m, histErnMove: r.histErnMove, lagR1w: r.lagR1w, iv30: r.pitIv ? r.pitIv.iv30 : null, ivChg4w: r.pitIv ? r.pitIv.ivChg4w : null, ivPct1y: r.pitIv ? r.pitIv.ivPct1y : null });
    var ud = upDown(), stp = r.setup;
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('财报揭晓：' + r.n + ' (' + r.c + ') ' + r.p + ' · 公告后 5 日真实涨跌 ' + fmtSgn(r.r5dFwd))
      : ('匿名财报前夕 [' + r.m + ' · ' + (r.s || '综合') + '] · 纯 PIT 前 60D 日 K 与 ±1σ 波动走廊，下注公告后 5 日反应');

    var clues = [
      { l: '财报前 60D (3M) 涨跌', v: fmtSgn(r.r3mPre), s: r.r3mPre > 15 ? '⚠ 提前大幅抢跑' : (r.r3mPre < -15 ? '预期已显著下杀' : '前期走势平稳'), col: r.r3mPre >= 0 ? ud.up : ud.dn },
      { l: '财报前 5 日抢跑', v: fmtSgn(r.r1wPre), s: r.r1wPre > 4 ? '⚠ 短线博弈拥挤（45.1% 见光死）' : '短线筹码温和' },
      { l: 'T0 历史 1σ 5日波动走廊', v: '±' + r.pitBand5d.toFixed(1) + '%', s: '严格 PIT 20D年化波动 ' + r.rv20.toFixed(0) + '%（零未来IV泄露）' },
      { l: 'Wilder RSI(14) / BOLL %B', v: (stp.rsi0 !== null ? stp.rsi0.toFixed(1) : '—') + ' / ' + (stp.pctB !== null ? stp.pctB.toFixed(2) : '—'), s: stp.bollLabel + ' · ' + stp.macdCross },
      { l: '5D量比 / 财报前形态', v: stp.vr !== null ? stp.vr.toFixed(2) + 'x' : '—', s: stp.volLabel + ' · ' + stp.candlePat },
      { l: 'v4.7 绩前量价+波动+期权IV模型', v: r.ernPre ? ('波动 ' + r.ernPre.volLabel.slice(0, 2) + ' (±' + r.ernPre.avgAbs5d.toFixed(1) + '%) · 方向 ' + r.ernPre.dirLabel.slice(0, 2)) : '模型加载中…', s: r.ernPre ? ((r.ernPre.hasIv ? ('PIT期权IV30 ' + r.ernPre.iv30 + '% (VRP ' + (r.ernPre.vrp >= 0 ? '+' : '') + r.ernPre.vrp + '%) · ') : ('RV5/20 ' + r.ernPre.rv5_20 + 'x · ')) + '≥8%大波动 ' + r.ernPre.big8Prob.toFixed(0) + '% · OOS波动IC +0.383 / T+1方向IC +0.116' + (r.ernPre.alert ? ' · ' + r.ernPre.alert.tag : '')) : '纯 PIT 量价+波动+期权IV模型', col: r.ernPre ? (r.ernPre.volQ >= 5 ? '#d97706' : (r.ernPre.dirTone === 'bull' ? ud.up : (r.ernPre.dirTone === 'bear' ? ud.dn : ''))) : '' },
      { l: '当季 EPS 同比 / 20D漂移', v: state.revealed ? fmtSgn(r.yoy) : '🔒 揭晓后公布', s: state.revealed ? ('绩后 20D PEAD 漂移 ' + fmtSgn(r.r20dFwd)) : '下注前未知业绩结果' }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var visN = state.revealed ? PRE + FWD + 1 : PRE + 1;
    var xLbls = r.dts.map(function (d, i) { return state.revealed ? d.slice(2) : (i < PRE ? ('T-' + (PRE - i) + 'D') : (i === PRE ? 'T0 财报日' : ('T+' + (i - PRE) + 'D'))); });
    var ohlcVis = r.ohlc.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var amtVis = r.amts.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var markLines = [
      { xAxis: PRE, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.6 }, label: { formatter: '财报公告日 T0', color: '#3b82f6', fontSize: 10.5 } },
      { yAxis: +(100 + r.pitBand5d).toFixed(2), lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '+1σ ' + (100 + r.pitBand5d).toFixed(1), color: '#d97706', fontSize: 10 } },
      { yAxis: +(100 - r.pitBand5d).toFixed(2), lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '-1σ ' + (100 - r.pitBand5d).toFixed(1), color: '#d97706', fontSize: 10 } }
    ];
    var markPoints = [];
    if (state.revealed && r.ohlc[PRE + 1]) {
      markPoints.push({
        name: 'T+1反应', coord: [PRE + 1, r.ohlc[PRE + 1][1]],
        value: '缺口' + fmtSgn(r.gap1),
        itemStyle: { color: r.r5dFwd >= 0 ? '#12874a' : '#c8322b' }
      });
    }

    var ch = getChart('chartRoul');
    if (ch) {
      ch.setOption(WBCoach.buildCandleOption({
        dates: xLbls, ohlc: ohlcVis, amts: amtVis, ind: state.ind,
        markLines: markLines, markPoints: markPoints, yName: 'T0=100', zoomStart: state.revealed ? 15 : 20
      }), true);
    }

    document.getElementById('btnUp').disabled = state.revealed;
    document.getElementById('btnMid').disabled = state.revealed;
    document.getElementById('btnDn').disabled = state.revealed;
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
    if (!state.revealed) document.getElementById('coachBox').style.display = 'none';
  }

  function submit(bet) {
    if (state.revealed || !state.round) return;
    var r = state.round, stp = r.setup;
    state.revealed = true;
    var truth = r.r5dFwd > 3 ? 'UP' : (r.r5dFwd < -3 ? 'DN' : 'MID');
    var win = bet === truth;
    var sellNews = (r.yoy > 10 && r.r5dFwd < -3);
    if (sellNews) state.sellNewsCnt++;
    var score = win ? 1 : ((bet === 'MID' && Math.abs(r.r5dFwd) < 6) ? 0.5 : 0.1);
    var dirMap = bet === 'UP' ? 1 : (bet === 'DN' ? -1 : 0);
    var eloRes = WBGame.recordResult({
      gameId: 'roulette', win: win, score: score,
      pnl: bet === 'UP' ? r.r5dFwd : (bet === 'DN' ? -r.r5dFwd : 0),
      skills: ['fund_evt', 'vol_boll', 'volume'],
      processGood: win || (bet === 'MID' && Math.abs(r.r5dFwd) <= r.pitBand5d)
    });

    var brokeBand = Math.abs(r.r5dFwd) > r.pitBand5d;
    WBCoach.renderCoach('coachBox', {
      win: win,
      userDir: dirMap,
      setup: stp,
      verdict: (win ? '✅ 精准预判财报反应！' : '❌ 踩中财报反直觉陷阱！') + ' ' + r.n + ' (' + r.c + ') 公告后 5D ' + fmtSgn(r.r5dFwd),
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.c,
      summary: r.n + ' 于 ' + r.d + ' 发布 ' + r.p + ' 财报，EPS 同比 ' + fmtSgn(r.yoy) + '，次日开盘跳空 <b>' + fmtSgn(r.gap1) + '</b>，公告后 5D 涨跌 <b>' + fmtSgn(r.r5dFwd) + '</b>（' + (brokeBand ? '突破' : '落在') + ' T0 ±' + r.pitBand5d + '% 历史波动走廊内），后续 20D 漂移 <b>' + fmtSgn(r.r20dFwd) + '</b>。' + (sellNews ? '这是典型的「业绩正增长但利好出尽见光死」！' : ''),
      logic: [
        '<b>预期差 &gt; 绝对业绩</b>：财报前 60D 已涨跌 ' + fmtSgn(r.r3mPre) + '、前 5 日抢跑 ' + fmtSgn(r.r1wPre) + '（BOLL %B=' + (stp.pctB !== null ? stp.pctB.toFixed(2) : '—') + '、Wilder RSI=' + (stp.rsi0 || '—') + '）。提前大涨透支预期时，业绩只要不够惊艳就极易触发兑现砸盘。',
        '<b>公告后 PEAD 盈余漂移识别</b>：与其赌财报前未知开奖（接近抛硬币），机构更看重公告日 T+1 是否出现「放量跳空缺口（本次次日跳空 ' + fmtSgn(r.gap1) + '，5D量比 ' + (r.vrPost1 || '—') + 'x）且 3 日不补缺」，顺势赚后续 20D 漂移（本次 20D ' + fmtSgn(r.r20dFwd) + '）。',
        '<b>±1σ 波动走廊边界</b>：橙色虚线基于财报前严格 PIT 20D 实现波动率（' + r.rv20 + '%）推算，避免引入未来隐含波动率；只有真实波动突破走廊才构成机构级重定价事件。' + (r.ernPre ? ('<br><b>v4.7 业绩前量价+波动+期权IV模型实证</b>：本局 T0 波动模型判定 <b>' + r.ernPre.volLabel + '</b>（预期5日均幅 ±' + r.ernPre.avgAbs5d.toFixed(1) + '%、≥8%大波动概率 ' + r.ernPre.big8Prob.toFixed(0) + '%，驱动：' + (r.ernPre.volDrivers || '均衡') + '），实际 5D 波动 <b>' + Math.abs(r.r5dFwd).toFixed(1) + '%</b>；T+1 方向模型判定 <b>' + r.ernPre.dirLabel + '</b>（OOS 胜率 ' + r.ernPre.win1d.toFixed(1) + '%，驱动：' + (r.ernPre.dirDrivers || '均衡') + '）。') : '')
      ],
      empirical: WBCoach.EMPIRICAL.ern_pead,
      showBase60: false
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.roulette || { rounds: 0, wins: 0, eloDelta: 0 };
    var kpis = [
      { l: '日 K 财报事件池', v: state.events.length + ' 宗', s: '严格 PIT 公告日日 K 对齐' },
      { l: '轮盘累计战绩', v: g.rounds + ' 局', s: '命中率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站 ELO ' + acc.elo, col: g.eloDelta >= 0 ? '#12874a' : '#c8322b' },
      { l: '遭遇「见光死」', v: state.sellNewsCnt + ' 次', s: '业绩涨但股价大跌案例' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function init() {
    document.getElementById('btnUp').onclick = function () { submit('UP'); };
    document.getElementById('btnMid').onclick = function () { submit('MID'); };
    document.getElementById('btnDn').onclick = function () { submit('DN'); };
    document.getElementById('btnNext').onclick = pickRound;
    WBCoach.mountIndicatorBar('indBar', state.ind, renderRound, {
      getSetup: function () { return state.round ? state.round.setup : null; }
    });
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('wbcoach-models-ready', renderRound);
    window.addEventListener('desk-updown-change', renderRound);
    window.addEventListener('wbgame-account-change', renderStats);

    Promise.all([
      WBGame.fetchAllDaily(),
      WBGame.fetchToolsJSON('ern/data/ern_US.json'),
      WBGame.fetchToolsJSON('ern/data/ern_HK.json'),
      WBGame.fetchToolsJSON('ern/data/ern_A.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('hvg/data/hvg_iv_meta.json').catch(function () { return null; }),
      WBGame.fetchToolsJSON('hs/data/hs_meta.json').catch(function () { return null; }),
      fetch('https://kaizhu2.github.io/tools/hvg/data/hvg_iv.bin').then(function (r) { return r.ok ? r.arrayBuffer() : null; }).catch(function () { return null; })
    ]).then(function (res) {
      var daily = res[0], eUS = res[1], eHK = res[2], eA = res[3] || {};
      state.ivMeta = res[4] || null;
      state.ivDates = (res[5] && res[5].dates) ? res[5].dates : [];
      state.ivArr = res[6] ? new Float32Array(res[6]) : null;
      state.stocks = daily.stocks || {};
      var ernMap = {};
      Object.keys(eUS).forEach(function (k) { ernMap[k] = eUS[k]; });
      Object.keys(eHK).forEach(function (k) { ernMap[k] = eHK[k]; });
      Object.keys(eA).forEach(function (k) { ernMap[k] = eA[k]; });

      var evs = [];
      (daily.index.items || []).forEach(function (it) {
        var st = state.stocks[it.c];
        var rows = ernMap[it.c];
        if (!st || !rows) return;
        var sorted = rows.filter(function (r) { return r && r.d; }).slice().sort(function (a, b) { return a.d < b.d ? -1 : (a.d > b.d ? 1 : 0); });
        var prevAbs5 = [], prevR1w = null;
        sorted.forEach(function (r) {
          var t0 = findDateIdx(st.d, r.d);
          if (t0 >= PRE + 10 && t0 + FWD < st.d.length - 1) {
            var histMean = prevAbs5.length ? (prevAbs5.slice(-4).reduce(function (a, b) { return a + b; }, 0) / Math.min(4, prevAbs5.length)) : null;
            evs.push({ c: it.c, n: it.n, m: it.m, s: it.s, t0: t0, d: r.d, p: r.p, yoy: r.yoy, histErnMove: histMean, lagR1w: prevR1w });
            if (st.c[t0] > 0) prevAbs5.push(Math.abs((st.c[t0 + 5] / st.c[t0] - 1) * 100));
          if (r.r1w !== null && r.r1w !== undefined && isFinite(r.r1w)) prevR1w = r.r1w;
          }
        });
      });
      state.events = evs;
      document.getElementById('asof').textContent = evs.length + ' 宗纯 PIT 财报日 K 样本';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
