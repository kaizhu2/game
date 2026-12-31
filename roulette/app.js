(function () {
  'use strict';

  var PRE = 60, FWD = 20;
  var state = { events: [], stocks: {}, round: null, revealed: false, sellNewsCnt: 0, ind: { ma: true, boll: true, amt: true, macd: true } };

  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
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

  function pickRound() {
    if (!state.events.length) return;
    var ev = state.events[Math.floor(Math.random() * state.events.length)];
    var st = state.stocks[ev.c];
    var t0 = ev.t0;
    var base = st.c[t0]; // Normalize T0 = 100
    var ohlc = [], closes = [], amts = [], vols = [], dts = [];
    for (var j = t0 - PRE; j <= t0 + FWD; j++) {
      ohlc.push([+(st.o[j] / base * 100).toFixed(2), +(st.c[j] / base * 100).toFixed(2), +(st.l[j] / base * 100).toFixed(2), +(st.h[j] / base * 100).toFixed(2)]);
      closes.push(+(st.c[j] / base * 100).toFixed(2));
      vols.push(st.v[j] || 0);
      amts.push(Math.round(st.c[j] * (st.v[j] || 0)));
      dts.push(st.d[j]);
    }
    var preC = closes.slice(0, PRE + 1);
    var r3mPre = (closes[PRE] / closes[0] - 1) * 100;
    var r5dFwd = (closes[PRE + 5] / closes[PRE] - 1) * 100;
    var r20dFwd = (closes[PRE + FWD] / closes[PRE] - 1) * 100;
    var imp1w = ev.iv * Math.sqrt(5 / 252) * 0.8;

    state.round = Object.assign({}, ev, {
      dts: dts, ohlc: ohlc, closes: closes, amts: amts,
      r3mPre: r3mPre, r5dFwd: r5dFwd, r20dFwd: r20dFwd, imp1w: imp1w,
      rsi14: WBCoach.rsi(preC, 14), vr: WBCoach.volRatio(vols, PRE)
    });
    state.revealed = false;
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var ud = upDown();
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('财报揭晓：' + r.n + ' (' + r.c + ') ' + r.p + ' · 财报后 5 日真实涨跌 ' + fmtSgn(r.r5dFwd))
      : ('匿名财报前夕 [' + r.m + ' · ' + (r.s || '综合') + '] · 观察前 60 日 K 线与期权隐含振幅，下注公告后 5 日反应');

    var clues = [
      { l: '财报前 60D (3M) 涨跌', v: fmtSgn(r.r3mPre), s: r.r3mPre > 15 ? '⚠ 提前大幅抢跑' : (r.r3mPre < -15 ? '预期已显著下杀' : '前期走势平稳'), col: r.r3mPre >= 0 ? ud.up : ud.dn },
      { l: '财报前 1 周抢跑', v: fmtSgn(r.pre1w), s: r.pre1w > 4 ? '短线博弈资金拥挤' : '短线筹码温和' },
      { l: '期权隐含周振幅', v: '±' + r.imp1w.toFixed(1) + '%', s: '30D IV ' + r.iv.toFixed(0) + '% (5Y分位 ' + r.iv_p5y.toFixed(0) + '%)' },
      { l: '14D RSI / 5D量比', v: (r.rsi14 !== null ? r.rsi14.toFixed(1) : '—') + ' / ' + (r.vr !== null ? r.vr.toFixed(2) + 'x' : '—'), s: '财报前量价动量状态' },
      { l: '空头拥挤度 SI%', v: r.si !== null ? r.si.toFixed(1) + '%' : '—', s: r.si > 8 ? '高空头易触发逼空' : '空头水平温和' },
      { l: '当季 EPS 同比', v: state.revealed ? fmtSgn(r.yoy) : '🔒 揭晓后公布', s: state.revealed ? ('财报后 20D 漂移 ' + fmtSgn(r.r20dFwd)) : '下注前未知业绩结果' }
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
      { yAxis: +(100 + r.imp1w).toFixed(2), lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '+隐含 ' + (100 + r.imp1w).toFixed(1), color: '#d97706', fontSize: 10 } },
      { yAxis: +(100 - r.imp1w).toFixed(2), lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '-隐含 ' + (100 - r.imp1w).toFixed(1), color: '#d97706', fontSize: 10 } }
    ];

    var ch = getChart('chartRoul');
    if (ch) {
      ch.setOption(WBCoach.buildCandleOption({
        dates: xLbls, ohlc: ohlcVis, amts: amtVis, ind: state.ind,
        markLines: markLines, yName: 'T0=100', zoomStart: state.revealed ? 15 : 20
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
    var r = state.round;
    state.revealed = true;
    var truth = r.r5dFwd > 3 ? 'UP' : (r.r5dFwd < -3 ? 'DN' : 'MID');
    var win = bet === truth;
    var sellNews = (r.yoy > 10 && r.r5dFwd < -3);
    if (sellNews) state.sellNewsCnt++;
    var score = win ? 1 : ((bet === 'MID' && Math.abs(r.r5dFwd) < 6) ? 0.5 : 0.1);
    var eloRes = WBGame.recordResult({ gameId: 'roulette', win: win, score: score, pnl: bet === 'UP' ? r.r5dFwd : (bet === 'DN' ? -r.r5dFwd : 0) });

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 精准预判财报反应！' : '❌ 踩中财报反直觉陷阱！') + ' ' + r.n + ' (' + r.c + ') 公告后 5D ' + fmtSgn(r.r5dFwd),
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.c,
      summary: r.n + ' 于 ' + r.d + ' 发布 ' + r.p + ' 财报，EPS 同比 ' + fmtSgn(r.yoy) + '，公告后 5 交易日录得 <b>' + fmtSgn(r.r5dFwd) + '</b>，后续 20D 漂移 <b>' + fmtSgn(r.r20dFwd) + '</b>。' + (sellNews ? '这是典型的「业绩正增长但利好出尽见光死」！' : ''),
      logic: [
        '<b>预期差 &gt; 绝对业绩</b>：前 3M 已涨跌 ' + fmtSgn(r.r3mPre) + '、前 1W 抢跑 ' + fmtSgn(r.pre1w) + '；当财报前日 K 已紧贴 BOLL 上轨且 MACD 顶背离时，业绩只要不够惊艳就极易遭遇兑现砸盘。',
        '<b>放量跳空缺口确认（PEAD）</b>：观察 T0 之后日 K 是否出现放巨量（成交额 2 倍以上）的跳空缺口且 3 日不回补，这是机构大资金重新定价的最强信号。',
        '<b>期权定价锚</b>：橙色 ±隐含振幅走廊代表期权市场定价的波动边界，价格突破该走廊才说明业绩真正超出了市场一致性预期。'
      ],
      indicators: [
        '<b>日 K 跳空缺口 + 成交额柱</b>：分辨“真业绩重估（巨量不补缺）”与“假冲高见光死（放量长上影）”。',
        '<b>BOLL 上下轨 + MACD</b>：定位财报前股价是否已提前超买透支。',
        '<b>橙色 ±隐含振幅走廊</b>：期权交易台定价的 5 日盈亏平衡带。'
      ],
      empirical: WBCoach.EMPIRICAL.ern_pead
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.roulette || { rounds: 0, wins: 0, eloDelta: 0 };
    var kpis = [
      { l: '日 K 财报事件池', v: state.events.length + ' 宗', s: '精确对齐公告日日 K' },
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
    WBCoach.mountIndicatorBar('indBar', state.ind, renderRound);
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('desk-updown-change', renderRound);
    window.addEventListener('wbgame-account-change', renderStats);

    Promise.all([
      WBGame.fetchAllDaily(),
      WBGame.fetchToolsJSON('ovdv/data/ovdv_snapshot.json'),
      WBGame.fetchToolsJSON('ern/data/ern_US.json'),
      WBGame.fetchToolsJSON('ern/data/ern_HK.json'),
      WBGame.fetchToolsJSON('si/data/si_snapshot.json').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      var daily = res[0], ov = res[1], eUS = res[2], eHK = res[3], siMap = {};
      state.stocks = daily.stocks || {};
      (res[4].items || []).forEach(function (x) { siMap[x.c] = x.si_pct; });
      var ernMap = {};
      Object.keys(eUS).forEach(function (k) { ernMap[k] = eUS[k]; });
      Object.keys(eHK).forEach(function (k) { ernMap[k] = eHK[k]; });
      var ovMap = {};
      (ov.items || []).forEach(function (x) { ovMap[x.c] = x; });

      var evs = [];
      (daily.index.items || []).forEach(function (it) {
        var st = state.stocks[it.c];
        var rows = ernMap[it.c];
        var ovi = ovMap[it.c];
        if (!st || !rows || !ovi || !ovi.iv) return;
        rows.forEach(function (r) {
          if (!r || !r.d) return;
          var t0 = findDateIdx(st.d, r.d);
          if (t0 >= PRE + 10 && t0 + FWD < st.d.length - 1) {
            evs.push({
              c: it.c, n: it.n, m: it.m, s: it.s, t0: t0, d: r.d, p: r.p,
              iv: ovi.iv, iv_p5y: ovi.iv_p5y || 50,
              si: siMap[it.c] !== undefined ? siMap[it.c] : null,
              pre1w: r.pre1w || 0, yoy: r.yoy
            });
          }
        });
      });
      state.events = evs;
      document.getElementById('asof').textContent = evs.length + ' 宗对齐日 K 的真实财报样本';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
