(function () {
  'use strict';

  var PRE = 60, FWD = 20;
  var state = { events: [], stocks: {}, ivMeta: null, ivArr: null, ivDates: [], eeoMap: { US: {}, HK: {}, A: {} }, ovdvMap: { US: {}, HK: {} }, siMap: { US: {}, HK: {}, A: {} }, faMap: { US: {}, HK: {}, A: {} }, round: null, revealed: false, sellNewsCnt: 0, ind: { ma: true, boll: true, amt: true, macd: true, rsi: false } };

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
      if (state.ivDates[j] < t0Dt) idx = j;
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


  function getPitEeo(mkt, code, t0Dt) {
    var rec = state.eeoMap[mkt] && state.eeoMap[mkt][code];
    if (!rec || !rec.ym || !t0Dt) return null;
    var ym0 = t0Dt.slice(0, 7), idx = -1;
    for (var i = 0; i < rec.ym.length; i++) {
      if (rec.ym[i] < ym0) idx = i;
      else break;
    }
    if (idx < 1) return null;
    function gv(k, j) { var a = rec[k]; return (a && j >= 0 && j < a.length && a[j] !== null && isFinite(a[j])) ? Number(a[j]) : null; }
    var tp0 = gv('tp', idx), tp1 = gv('tp', idx - 1), px0 = gv('px', idx);
    var buy0 = gv('buy', idx), sell0 = gv('sell', idx), pe0 = gv('pe', idx);
    return {
      tpUpside: (tp0 !== null && px0 > 0) ? ((tp0 / px0 - 1) * 100) : null,
      tpRev1m: (tp0 !== null && tp1 > 0) ? ((tp0 / tp1 - 1) * 100) : null,
      buyRat: (buy0 !== null && sell0 !== null) ? (buy0 / Math.max(1, buy0 + sell0)) : null,
      fwdPe: (pe0 !== null && pe0 > 0) ? pe0 : null
    };
  }

  function getPitOvdv(mkt, code, t0Dt) {
    var rec = state.ovdvMap[mkt] && state.ovdvMap[mkt][code];
    if (!rec || !rec.d || !t0Dt) return null;
    var idx = -1;
    for (var i = 0; i < rec.d.length; i++) {
      if (rec.d[i] < t0Dt) idx = i;
      else break;
    }
    if (idx < 1) return null;
    function gv(k, j) { var a = rec[k]; return (a && j >= 0 && j < a.length && a[j] !== null && isFinite(a[j])) ? Number(a[j]) : null; }
    var sk0 = gv('sk', idx), pcr0 = gv('pcr', idx), pcr1 = gv('pcr', idx - 1);
    return {
      optSk: sk0,
      optPcr: pcr0,
      optPcrChg1m: (pcr0 !== null && pcr1 !== null) ? (pcr0 - pcr1) : null
    };
  }


  function shiftDaysISO(iso, deltaDays) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().slice(0, 10);
  }
  function getPitSi(mkt, code, t0Dt) {
    var rec = state.siMap[mkt] && state.siMap[mkt][code];
    if (!rec || !rec.d || !t0Dt) return null;
    // Strict real-world disclosure lag: US FINRA -12d, HK SFC -8d, A-share T+1 -2d
    var lagDays = mkt === 'US' ? -12 : (mkt === 'HK' ? -8 : -2);
    var cutoff = shiftDaysISO(t0Dt, lagDays);
    var idx = -1;
    for (var i = 0; i < rec.d.length; i++) { if (rec.d[i] <= cutoff) idx = i; else break; }
    if (idx < 0) return null;
    function gv(k) { var a = rec[k]; return (a && idx < a.length && a[idx] !== null && isFinite(a[idx])) ? Number(a[idx]) : null; }
    return { siPct: gv('si'), rzPct: gv('rz') };
  }

  function qKey(s) {
    var m = String(s || '').replace(':', '-').split('-Q');
    return (m.length === 2 && !isNaN(m[0]) && !isNaN(m[1][0])) ? (Number(m[0]) * 10 + Number(m[1][0])) : 0;
  }

  function qEndPlusDaysISO(qk, lagDays) {
    var yr = Math.floor(qk / 10), q = qk % 10;
    var md = q === 1 ? '-03-31' : (q === 2 ? '-06-30' : (q === 3 ? '-09-30' : '-12-31'));
    return shiftDaysISO(yr + md, lagDays);
  }
  function getPitFa(mkt, code, curP, t0Dt, ernRows) {
    var rec = state.faMap[mkt] && state.faMap[mkt][code];
    var ck = qKey(curP);
    if (!rec || !rec.q || !ck || !t0Dt) return null;
    var qAnn = {};
    (ernRows || []).forEach(function (er) {
      var ek = er && er.p ? qKey(er.p) : 0;
      if (ek && er.d) qAnn[ek] = String(er.d).slice(0, 10);
    });
    var faLag = mkt === 'US' ? 45 : 91;
    var idx = -1;
    for (var i = 0; i < rec.q.length; i++) {
      var qk = qKey(rec.q[i]);
      if (qk < ck) {
        var ann = qAnn[qk];
        if ((ann && ann < t0Dt) || (!ann && qEndPlusDaysISO(qk, faLag) <= t0Dt)) idx = i;
      }
    }
    if (idx < 1) return null;
    var a = rec.roe;
    if (!a || a[idx] === null || a[idx - 1] === null || !isFinite(a[idx]) || !isFinite(a[idx - 1])) return null;
    return { roeChg: Number(a[idx]) - Number(a[idx - 1]) };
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
    var setup = WBCoach.analyzeSetup(ohlc, vols, PRE, PRE + FWD, { market: ev.m, asOfDt: dts[PRE] });
    var pitIv = getPitIv(ev.c, dts[PRE]);
    var pitEeo = getPitEeo(ev.m, ev.c, dts[PRE]);
    var pitOvdv = getPitOvdv(ev.m, ev.c, dts[PRE]);
    var pitSi = getPitSi(ev.m, ev.c, dts[PRE]);
    var pitFa = getPitFa(ev.m, ev.c, ev.p, dts[PRE], state.ernMap && state.ernMap[ev.c]);
    var ernOpts = {
      market: ev.m, histErnMove: ev.histErnMove, lagR1w: ev.lagR1w,
      iv30: pitIv ? pitIv.iv30 : null, ivChg4w: pitIv ? pitIv.ivChg4w : null, ivPct1y: pitIv ? pitIv.ivPct1y : null,
      tpUpside: pitEeo ? pitEeo.tpUpside : null, tpRev1m: pitEeo ? pitEeo.tpRev1m : null,
      buyRat: pitEeo ? pitEeo.buyRat : null, fwdPe: pitEeo ? pitEeo.fwdPe : null,
      optSk: pitOvdv ? pitOvdv.optSk : null, optPcr: pitOvdv ? pitOvdv.optPcr : null, optPcrChg1m: pitOvdv ? pitOvdv.optPcrChg1m : null,
      roeChg: pitFa ? pitFa.roeChg : null, siPct: pitSi ? pitSi.siPct : null, rzPct: pitSi ? pitSi.rzPct : null
    };
    var ernPre = WBCoach.evaluateEarningsPre ? WBCoach.evaluateEarningsPre(ohlc, vols, PRE, ernOpts) : null;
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
      setup: setup, ernPre: ernPre, pitIv: pitIv, pitEeo: pitEeo, pitOvdv: pitOvdv, ernOpts: ernOpts,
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
    if (!r.ernPre && WBCoach.evaluateEarningsPre) r.ernPre = WBCoach.evaluateEarningsPre(r.ohlc, r.vols, PRE, r.ernOpts);
    var ud = upDown(), stp = r.setup;
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('财报揭晓：' + r.n + ' (' + r.c + ') ' + r.p + ' · 公告后 5 日真实涨跌 ' + fmtSgn(r.r5dFwd))
      : ('匿名财报前夕 [' + r.m + ' · ' + (r.s || '综合') + '] · 纯 PIT 前 60D 日 K 与 ±1σ 波动走廊，下注公告后 5 日反应');

    var ep = r.ernPre;
    var optVal = (ep && ep.hasIv)
      ? ('IV30 ' + ep.iv30 + '% · VRP ' + (ep.vrp >= 0 ? '+' : '') + ep.vrp + '%')
      : ('RV5/20 ' + (ep ? ep.rv5_20 + 'x' : '—') + ' · ±' + r.pitBand5d.toFixed(1) + '%');
    var optSub = (ep && ep.hasIv)
      ? ('严格PIT期权：1Y分位 ' + (ep.ivPct1y !== null ? ep.ivPct1y + '%' : '—') + (ep.optSk !== null ? ' · 偏度Skew ' + (ep.optSk >= 0 ? '+' : '') + ep.optSk + '%' : '') + (ep.optPcr !== null ? ' · PCR ' + ep.optPcr : ''))
      : ('无期权市场自动以波动结构锚定 · 20D年化波动 ' + r.rv20.toFixed(0) + '%');
    var eeoVal = (ep && ep.hasEeo)
      ? ('目标价空间 ' + (ep.tpUpside !== null ? fmtSgn(ep.tpUpside) : '—') + ' · 1M上调 ' + (ep.tpRev1m !== null ? fmtSgn(ep.tpRev1m) : '—'))
      : '无月度一致预期覆盖';
    var eeoSub = (ep && ep.hasEeo)
      ? ('严格PIT上月末：买入占比 ' + (ep.buyRat !== null ? ep.buyRat + '%' : '—') + ' · 前瞻PE ' + (ep.fwdPe !== null ? ep.fwdPe + 'x' : '—') + (ep.roeChg !== null ? (' · 上季ROE环比 ' + (ep.roeChg >= 0 ? '+' : '') + ep.roeChg.toFixed(1) + 'pt') : '') + (ep.siPct !== null ? (' · 做空 ' + ep.siPct + '%') : '') + (ep.rzPct !== null ? (' · 融资 ' + ep.rzPct + '%') : '') + (ep.tpRev1m !== null && ep.tpRev1m >= 5 ? ' · ⚠ 临门抬目标价防见光死' : ''))
      : '按中性预期锚定处理';
    var clues = [
      { l: '财报前 60D / 5D 抢跑', v: fmtSgn(r.r3mPre) + ' / ' + fmtSgn(r.r1wPre), s: (r.r3mPre > 15 ? '⚠ 3M大幅抢跑透支预期' : (r.r3mPre < -15 ? '前期预期已充分下杀' : '前期走势温和')) + ' · 量比 ' + (stp.vr !== null ? stp.vr.toFixed(2) + 'x' : '—'), col: r.r3mPre >= 0 ? ud.up : ud.dn },
      { l: 'T0 期权隐波与曲面 (PIT)', v: optVal, s: optSub },
      { l: 'T0 卖方一致预期 (PIT月末)', v: eeoVal, s: eeoSub, col: (ep && ep.tpRev1m !== null && ep.tpRev1m >= 5) ? ud.dn : ((ep && ep.tpUpside !== null && ep.tpUpside >= 15) ? ud.up : '') },
      { l: 'Wilder RSI(14) / BOLL %B', v: (stp.rsi0 !== null ? stp.rsi0.toFixed(1) : '—') + ' / ' + (stp.pctB !== null ? stp.pctB.toFixed(2) : '—'), s: stp.bollLabel + ' · ' + stp.macdCross + ' · ' + stp.candlePat },
      { l: 'v7.0 五维严格PIT财报模型', v: ep ? ('波动 ' + ep.volLabel.slice(0, 2) + ' (±' + ep.avgAbs5d.toFixed(1) + '%) · T+1 ' + ep.dirLabel.slice(0, 2) + ' · T+5 ' + ep.dir5Label.slice(0, 2)) : '模型加载中…', s: ep ? ('≥8%大波动 ' + ep.big8Prob.toFixed(0) + '% · OOS波动 +' + ep.oosIcVol.toFixed(3) + ' / T+1 +' + ep.oosIc1d.toFixed(3) + ' / T+5 +' + ep.oosIc5d.toFixed(3) + '（IS锁分位+分级滞后）' + (ep.alert ? ' · ' + ep.alert.tag : '')) : '纯PIT量价+波动+期权+卖方预期模型', col: ep ? (ep.volQ >= 5 ? '#d97706' : (ep.dirTone === 'bull' ? ud.up : (ep.dirTone === 'bear' ? ud.dn : ''))) : '' },
      { l: '当季 EPS 同比 / 20D漂移', v: state.revealed ? fmtSgn(r.yoy) : '🔒 揭晓后公布', s: state.revealed ? ('绩后 20D PEAD 漂移 ' + fmtSgn(r.r20dFwd) + ' · T0 ±1σ走廊 ±' + r.pitBand5d.toFixed(1) + '%') : ('T0 1σ 5日波动走廊 ±' + r.pitBand5d.toFixed(1) + '%（下注前未知业绩）') }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var visN = state.revealed ? PRE + FWD + 1 : PRE + 1;
    var xLbls = r.dts.map(function (d, i) { return state.revealed ? d.slice(2) : (i < PRE ? ('T-' + (PRE - i) + 'D') : (i === PRE ? 'T0 财报日' : ('T+' + (i - PRE) + 'D'))); });
    var ohlcVis = r.ohlc.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill('-'));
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
        '<b>① 量价拥挤与波动脉冲（决定次日 T+1 胜率）</b>：财报前 60D 涨跌 ' + fmtSgn(r.r3mPre) + '、前 5 日 ' + fmtSgn(r.r1wPre) + '，短期波动脉冲 RV5/20=' + (r.ernPre ? r.ernPre.rv5_20 + 'x' : '—') + (r.ernPre && r.ernPre.hasIv ? ('，PIT 期权 IV30=' + r.ernPre.iv30 + '%、方差溢价 VRP=' + (r.ernPre.vrp >= 0 ? '+' : '') + r.ernPre.vrp + '%') : '') + '。v7.0 实证表明：绩前量能拥挤 + 短期波动/VRP 激增时（IS 锁定 Q1 组），2026 OOS 次日下跌胜率达 <b>61.9%</b>（均跌 -1.55%，vs Q5 均涨 +1.47%），最易触发「见光死」。',
        '<b>② 卖方一致预期与期权偏度（决定绩后 5 日修复还是杀估值）</b>：' + (r.ernPre && r.ernPre.hasEeo ? ('T0 上月末卖方目标价隐含空间 <b>' + (r.ernPre.tpUpside !== null ? fmtSgn(r.ernPre.tpUpside) : '—') + '</b>、绩前 1M 目标价变动 <b>' + (r.ernPre.tpRev1m !== null ? fmtSgn(r.ernPre.tpRev1m) : '—') + '</b>、买入占比 ' + (r.ernPre.buyRat !== null ? r.ernPre.buyRat + '%' : '—') + '、前瞻 PE ' + (r.ernPre.fwdPe !== null ? r.ernPre.fwdPe + 'x' : '—') + '。') : '本标的暂无月度一致预期覆盖。') + (r.ernPre && r.ernPre.optSk !== null ? (' 期权偏度 Skew=' + (r.ernPre.optSk >= 0 ? '+' : '') + r.ernPre.optSk + '%、PCR=' + (r.ernPre.optPcr || '—') + '。') : '') + '卖方临门突击抬目标价往往抬高预期门槛导致 5 日回吐；反之厚折价空间 + 高防守偏度 + ROE 改善更易出现正向修复。',
        '<b>③ v7.0 五维波动预警（含美45d/港A91d分级披露延迟 + 8日实现滞后） &amp; 公告后 PEAD 漂移</b>：' + (r.ernPre ? ('本局 T0 波动模型判定 <b>' + r.ernPre.volLabel + '</b>（预期 5D 均幅 ±' + r.ernPre.avgAbs5d.toFixed(1) + '%、≥8%大波动概率 ' + r.ernPre.big8Prob.toFixed(0) + '%，驱动：' + (r.ernPre.volDrivers || '均衡') + '），实际 5D 振幅 <b>' + Math.abs(r.r5dFwd).toFixed(1) + '%</b>；T+1 判定 <b>' + r.ernPre.dirLabel + '</b>，T+5 判定 <b>' + r.ernPre.dir5Label + '</b>。') : '') + ' 与其赌财报前未知开奖，机构更看重公告次日（跳空 ' + fmtSgn(r.gap1) + '、量比 ' + (r.vrPost1 || '—') + 'x）是否突破 ±' + r.pitBand5d + '% 波动走廊且 3 日不补缺，顺势跟踪后续 20D PEAD 漂移（本次 ' + fmtSgn(r.r20dFwd) + '）。'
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
      fetch('https://kaizhu2.github.io/tools/hvg/data/hvg_iv.bin').then(function (r) { return r.ok ? r.arrayBuffer() : null; }).catch(function () { return null; }),
      WBGame.fetchToolsJSON('eeo/data/eeo_US.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('eeo/data/eeo_HK.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('eeo/data/eeo_A.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('ovdv/data/ovdv_hist_US.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('ovdv/data/ovdv_hist_HK.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('si/data/si_hist_US.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('si/data/si_hist_HK.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('si/data/si_hist_A.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('fa/data/fa_US.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('fa/data/fa_HK.json').catch(function () { return {}; }),
      WBGame.fetchToolsJSON('fa/data/fa_A.json').catch(function () { return {}; })
    ]).then(function (res) {
      var daily = res[0], eUS = res[1], eHK = res[2], eA = res[3] || {};
      state.ivMeta = res[4] || null;
      state.ivDates = (res[5] && res[5].dates) ? res[5].dates : [];
      state.ivArr = res[6] ? new Float32Array(res[6]) : null;
      state.eeoMap = { US: res[7] || {}, HK: res[8] || {}, A: res[9] || {} };
      state.ovdvMap = { US: res[10] || {}, HK: res[11] || {} };
      state.siMap = { US: res[12] || {}, HK: res[13] || {}, A: res[14] || {} };
      state.faMap = { US: res[15] || {}, HK: res[16] || {}, A: res[17] || {} };
      state.stocks = daily.stocks || {};
      var ernMap = {};
      Object.keys(eUS).forEach(function (k) { ernMap[k] = eUS[k]; });
      Object.keys(eHK).forEach(function (k) { ernMap[k] = eHK[k]; });
      Object.keys(eA).forEach(function (k) { ernMap[k] = eA[k]; });

      state.ernMap = ernMap;
      var evs = [];
      (daily.index.items || []).forEach(function (it) {
        var st = state.stocks[it.c];
        var rows = ernMap[it.c];
        if (!st || !rows) return;
        var sorted = rows.filter(function (r) { return r && r.d; }).slice().sort(function (a, b) { return a.d < b.d ? -1 : (a.d > b.d ? 1 : 0); });
        var prevAbs5 = [], prevR1w = null;
        sorted.forEach(function (r) {
          var ed = String(r.d).slice(0, 10);
          var idx = findDateIdx(st.d, ed);
          var tm = String(r.t || r.tm || '').trim();
          var isAmc = (it.m === 'US' && tm >= '16:00') || ((it.m === 'HK' || it.m === 'A') && tm >= '15:00');
          var t0 = (st.d[idx] === ed && isAmc) ? idx : (idx - 1);
          if (t0 >= PRE + 10 && t0 + FWD < st.d.length - 1) {
            var histMean = prevAbs5.length ? (prevAbs5.slice(-4).reduce(function (a, b) { return a + b; }, 0) / Math.min(4, prevAbs5.length)) : null;
            evs.push({ c: it.c, n: it.n, m: it.m, s: it.s, t0: t0, d: ed, p: r.p, yoy: r.yoy, histErnMove: histMean, lagR1w: prevR1w });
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
