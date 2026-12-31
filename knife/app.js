(function () {
  'use strict';

  var PRE = 180, FWD = 180;
  var state = { items: [], stocks: {}, rvMap: {}, siMap: {}, mkt: 'ALL', pool: [], round: null, revealed: false, survive: 0, caught: 0, trapBait: 0 };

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
    var out = [];
    state.items.forEach(function (it) {
      var st = state.stocks[it.c];
      if (!st || st.c.length < PRE + FWD + 10) return;
      for (var t0 = PRE; t0 < st.c.length - FWD - 2; t0 += 40) {
        var peak = 0;
        for (var j = t0 - PRE; j <= t0; j++) if (st.h[j] > peak) peak = st.h[j];
        var dd = (st.c[t0] / peak - 1) * 100;
        if (dd <= -40 && dd >= -90) {
          out.push({ it: it, t0: t0, dd: dd, peak: peak });
          break;
        }
      }
    });
    state.pool = out;
  }

  function pickRound() {
    var cands = state.pool.filter(function (x) { return state.mkt === 'ALL' || x.it.m === state.mkt; });
    if (!cands.length) return;
    var pick = cands[Math.floor(Math.random() * cands.length)];
    var st = state.stocks[pick.it.c], t0 = pick.t0, pk = pick.peak;
    var ohlcAll = [], closeAll = [], volAll = [], dtAll = [];
    for (var j = t0 - PRE; j <= t0 + FWD; j++) {
      ohlcAll.push([+(st.o[j] / pk * 100).toFixed(2), +(st.c[j] / pk * 100).toFixed(2), +(st.l[j] / pk * 100).toFixed(2), +(st.h[j] / pk * 100).toFixed(2)]);
      closeAll.push(+(st.c[j] / pk * 100).toFixed(2));
      volAll.push(st.v[j]);
      dtAll.push(st.d[j]);
    }
    var rv = state.rvMap[pick.it.c] || {};
    var si = state.siMap[pick.it.c] || {};
    var preC = closeAll.slice(0, PRE + 1);
    state.round = {
      it: pick.it, dd: pick.dd,
      dt0: dtAll[0], dtT0: dtAll[PRE], dtEnd: dtAll[PRE + FWD],
      dtAll: dtAll, ohlcAll: ohlcAll, closeAll: closeAll, volAll: volAll,
      ma20: WBCoach.sma(closeAll, 20), ma60: WBCoach.sma(closeAll, 60),
      rsi14: WBCoach.rsi(preC, 14), vr: WBCoach.volRatio(volAll, PRE),
      pe: rv.pe_ntm || rv.pe_ttm || null, pb: rv.pb, roe: rv.roe, fcf_y: rv.fcf_y, rev_g: rv.rev_g, si_pct: si.si_pct,
      fwd1y: (closeAll[PRE + FWD] / closeAll[PRE] - 1) * 100,
      t0Norm: closeAll[PRE]
    };
    state.revealed = false;
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('飞刀揭晓：' + r.it.n + ' (' + r.it.c + ') · 暴跌 ' + r.dd.toFixed(1) + '% 后 180 交易日 ' + fmtSgn(r.fwd1y))
      : ('日 K 暴跌 ' + r.dd.toFixed(1) + '%！判断这是「黄金坑」还是「价值陷阱」？');

    var clues = [
      { l: '高点最大回撤', v: r.dd.toFixed(1) + '%', s: r.it.m + ' · ' + r.it.s, col: '#c8322b' },
      { l: '参考 P/E / P/B', v: (r.pe ? r.pe.toFixed(1) + 'x' : '亏损/无PE'), s: 'P/B ' + (r.pb ? r.pb.toFixed(2) + 'x' : '—') },
      { l: 'ROE / FCF 现金流', v: (r.roe !== undefined && r.roe !== null ? r.roe.toFixed(1) + '%' : '—'), s: 'FCF Yield ' + (r.fcf_y !== undefined && r.fcf_y !== null ? r.fcf_y.toFixed(1) + '%' : '—') },
      { l: '营收增速 (基本面)', v: (r.rev_g !== undefined && r.rev_g !== null ? fmtSgn(r.rev_g) : '—'), s: r.rev_g < 0 ? '⚠ 营收负增长警惕陷阱' : '成长韧性校验' },
      { l: '14D RSI / 5D量比', v: (r.rsi14 !== null ? r.rsi14.toFixed(1) : '—') + ' / ' + (r.vr !== null ? r.vr.toFixed(2) + 'x' : '—'), s: r.vr > 1.5 ? '底部明显放量换手' : '量能尚未明显放大' },
      { l: '空头占比 (SI%)', v: (r.si_pct !== undefined && r.si_pct !== null ? r.si_pct.toFixed(1) + '%' : '—'), s: '180D 日 K 蜡烛图' }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var visN = state.revealed ? PRE + FWD + 1 : PRE + 1;
    var xLbls = r.dtAll.map(function (d, i) { return state.revealed ? d.slice(2) : (i <= PRE ? ('D' + (i + 1)) : ('+' + (i - PRE) + 'D')); });
    var ohlcVis = r.ohlcAll.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var volVis = r.volAll.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var overlays = [
      { name: 'MA20 反转线', data: r.ma20.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null)), color: '#6366f1', width: 1.6 }
    ];
    var markLines = [
      { xAxis: PRE, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.6 }, label: { formatter: '接飞刀点 T0', color: '#3b82f6', fontSize: 10.5 } },
      { yAxis: 100, lineStyle: { type: 'dotted', color: '#94a3b8' }, label: { formatter: '前高 100', fontSize: 10 } }
    ];
    if (state.revealed) {
      overlays.push({ name: 'MA60 季线', data: r.ma60, color: '#0ea5e9', width: 1.8, type: 'dashed' });
      markLines.push({ yAxis: r.t0Norm, lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '抄底成本 ' + r.t0Norm, color: '#d97706', fontSize: 10 } });
    }

    var ch = getChart('chartKnife');
    if (ch) {
      ch.setOption(WBCoach.buildCandleOption({
        dates: xLbls, ohlc: ohlcVis, vols: volVis,
        overlays: overlays, markLines: markLines,
        yName: '前高=100', zoomStart: state.revealed ? 0 : 15
      }), true);
    }

    document.getElementById('btnBuy').disabled = state.revealed;
    document.getElementById('btnSkip').disabled = state.revealed;
    document.getElementById('btnTrap').disabled = state.revealed;
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
    if (!state.revealed) document.getElementById('coachBox').style.display = 'none';
  }

  function submit(dir) {
    if (state.revealed || !state.round) return;
    var r = state.round;
    state.revealed = true;
    var pnl = dir === 1 ? r.fwd1y : (dir === -1 ? -r.fwd1y : 0);
    if (dir === 1) {
      state.caught++;
      if (r.fwd1y > 0) state.survive++;
      else if (r.pe && r.pe < 15) state.trapBait++;
    }
    var win = dir === 0 ? (Math.abs(r.fwd1y) < 12) : (pnl > 0);
    var score = dir === 0 ? 0.55 : (pnl > 20 ? 1 : (pnl > 0 ? 0.8 : (pnl > -15 ? 0.2 : 0)));
    var eloRes = WBGame.recordResult({ gameId: 'knife', win: win, score: score, pnl: pnl });

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 排雷/抄底成功！' : '🩸 空手接白刃受伤！') + ' ' + r.it.n + ' (' + r.it.c + ') 后续 180D ' + fmtSgn(r.fwd1y),
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.it.c,
      summary: '该案例为 <b>' + (r.fwd1y > 15 ? '真黄金坑（+180D ' + fmtSgn(r.fwd1y) + '）' : (r.fwd1y < -15 ? '价值陷阱（继续暴跌 ' + fmtSgn(r.fwd1y) + '）' : '底部横盘磨底')) + '</b>。暴跌段结束于 ' + r.dtT0 + '（回撤 ' + r.dd.toFixed(1) + '%）。',
      logic: [
        '<b>日 K 底部放量信号</b>：真底部通常伴随恐慌盘放量出清（量比 ' + (r.vr || '—') + 'x）以及长下影止跌阳线，且随后不再创收盘新低。',
        '<b>基本面排雷铁律</b>：低静态 PE 不等于安全，必须核验 FCF 现金流与营收增速是否止跌；若业绩持续下修，跌 40% 后仍可再腰斩。',
        '<b>右侧 MA20/MA60 金叉</b>：在日线重新站稳 MA20 并突破 MA60 前，稳健资金应控制试错仓位。'
      ],
      indicators: [
        '<b>日 K 蜡烛图 + 成交量柱</b>：细看 T0 附近是否出现「放量长下影 / 缩量二次探底不破前低」。',
        '<b>紫线 MA20 + 蓝虚线 MA60</b>：下跌趋势扭转的右侧确认信号。',
        '<b>橙色成本线 (' + r.t0Norm + ')</b>：衡量左侧抄底的水下煎熬期。'
      ]
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.knife || { rounds: 0, wins: 0, eloDelta: 0 };
    var survRate = state.caught ? (state.survive / state.caught * 100).toFixed(0) + '%' : '—';
    var kpis = [
      { l: '日 K 腰斩案例池', v: state.pool.length + ' 宗', s: '真实回撤 >40% 暴跌股' },
      { l: '接飞刀累计战绩', v: g.rounds + ' 局', s: '胜率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '空手接白刃存活率', v: survRate, s: '抄底 ' + state.caught + ' 次存活 ' + state.survive + ' 次', col: state.caught && state.survive / state.caught >= 0.5 ? '#12874a' : '#c8322b' },
      { l: '低 PE 陷阱中招', v: state.trapBait + ' 次', s: '全站 ELO ' + acc.elo }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function bindEvents() {
    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.mkt = b.getAttribute('data-m');
        pickRound();
      };
    });
    document.getElementById('btnBuy').onclick = function () { submit(1); };
    document.getElementById('btnSkip').onclick = function () { submit(0); };
    document.getElementById('btnTrap').onclick = function () { submit(-1); };
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('desk-updown-change', renderRound);
    window.addEventListener('wbgame-account-change', renderStats);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBGame.fetchAllDaily(),
      WBGame.fetchToolsJSON('rv/data/rv_snapshot.json').catch(function () { return { items: [] }; }),
      WBGame.fetchToolsJSON('si/data/si_snapshot.json').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      state.items = res[0].index.items || [];
      state.stocks = res[0].stocks || {};
      (res[1].items || []).forEach(function (x) { state.rvMap[x.c] = x; });
      (res[2].items || []).forEach(function (x) { state.siMap[x.c] = x; });
      buildPool();
      document.getElementById('asof').textContent = '已筛选 ' + state.pool.length + ' 宗日 K 腰斩案例';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
