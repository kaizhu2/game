(function () {
  'use strict';

  var PRE = 180, MAX_FWD = 180;
  var state = { items: [], stocks: {}, rvMap: {}, siMap: {}, mkt: 'ALL', fwd: 60, pool: [], round: null, revealed: false, survive: 0, caught: 0, trapBait: 0, ind: { ma: true, boll: true, amt: true, macd: true, rsi: false } };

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
      if (!st || st.c.length < PRE + MAX_FWD + 10) return;
      for (var t0 = PRE; t0 < st.c.length - MAX_FWD - 2; t0 += 40) {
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
    var fwd = state.fwd;
    var hzLbl = fwd === 20 ? '1个月 (20D)' : (fwd === 60 ? '3个月 (60D)' : '9个月 (180D)');
    var cands = state.pool.filter(function (x) { return state.mkt === 'ALL' || x.it.m === state.mkt; });
    if (!cands.length) return;
    var pick = cands[Math.floor(Math.random() * cands.length)];
    var st = state.stocks[pick.it.c], t0 = pick.t0, pk = pick.peak;
    var ohlcAll = [], closeAll = [], volAll = [], amtAll = [], dtAll = [];
    for (var j = t0 - PRE; j <= t0 + fwd; j++) {
      ohlcAll.push([+(st.o[j] / pk * 100).toFixed(2), +(st.c[j] / pk * 100).toFixed(2), +(st.l[j] / pk * 100).toFixed(2), +(st.h[j] / pk * 100).toFixed(2)]);
      closeAll.push(+(st.c[j] / pk * 100).toFixed(2));
      volAll.push(st.v[j] || 0);
      amtAll.push(Math.round(st.c[j] * (st.v[j] || 0)));
      dtAll.push(st.d[j]);
    }
    var rv = state.rvMap[pick.it.c] || {};
    var si = state.siMap[pick.it.c] || {};
    var setup = WBCoach.analyzeSetup(ohlcAll, volAll, PRE, PRE + fwd, { market: pick.it.m, asOfDt: dtAll[PRE] });
    state.round = {
      it: pick.it, dd: pick.dd, fwd: fwd, hzLbl: hzLbl,
      dt0: dtAll[0], dtT0: dtAll[PRE], dtEnd: dtAll[PRE + fwd],
      dtAll: dtAll, ohlcAll: ohlcAll, closeAll: closeAll, volAll: volAll, amtAll: amtAll,
      setup: setup,
      peNow: rv.pe_ntm || rv.pe_ttm || null, roeNow: rv.roe, fcfNow: rv.fcf_y, siNow: si.si_pct,
      fwdRet: (closeAll[PRE + fwd] / closeAll[PRE] - 1) * 100,
      t0Norm: closeAll[PRE]
    };
    state.revealed = false;
    WBCoach.refreshHintDrawer('indBar', setup);
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var stp = r.setup;
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('飞刀揭晓：' + r.it.n + ' (' + r.it.c + ') · 暴跌 ' + r.dd.toFixed(1) + '% 后 ' + r.hzLbl + ' ' + fmtSgn(r.fwdRet))
      : ('日 K 暴跌 ' + r.dd.toFixed(1) + '%！纯 PIT 判断未来 ' + r.hzLbl + ' 是「黄金坑」还是「价值陷阱」？');

    // Strictly pure-PIT clues before decision (ZERO 2026 fundamental look-ahead leakage!)
    var clues = [
      { l: '高点最大回撤', v: r.dd.toFixed(1) + '%', s: r.it.m + ' · ' + r.it.s + '（零未来泄露）', col: '#c8322b' },
      { l: 'MA20 右侧站回状态', v: stp.above20 ? '✅ 已站回 MA20' : '⚠ 仍在 MA20 下方', s: 'MA20乖离 ' + (stp.bias20 !== null ? fmtSgn(stp.bias20) : '—') + ' · 实证站回中位高 +11.3pt', col: stp.above20 ? '#12874a' : '#d97706' },
      { l: 'Wilder RSI(14) / MACD', v: stp.rsi0 !== null ? stp.rsi0.toFixed(1) : '—', s: stp.macdCross + (stp.macdDiv.indexOf('疑似') >= 0 ? ' · ' + stp.macdDiv : '') },
      { l: 'BOLL %B / 20D年化波动', v: (stp.pctB !== null ? stp.pctB.toFixed(2) : '—') + ' / ' + (stp.rv20 !== null ? stp.rv20 + '%' : '—'), s: stp.bollLabel },
      { l: '5D量比 / 底部K线形态', v: stp.vr !== null ? stp.vr.toFixed(2) + 'x' : '—', s: stp.volLabel + ' · ' + stp.candlePat },
      { l: '14D ATR% / 止损参考', v: stp.atrPct !== null ? stp.atrPct + '%' : '—', s: '2×ATR 左侧风控位 ' + stp.stopLong }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var fwd = r.fwd;
    var visN = state.revealed ? PRE + fwd + 1 : PRE + 1;
    var xLbls = r.dtAll.map(function (d, i) { return state.revealed ? d.slice(2) : (i <= PRE ? ('D' + (i + 1)) : ('+' + (i - PRE) + 'D')); });
    var ohlcVis = r.ohlcAll.slice(0, visN).concat(state.revealed ? [] : new Array(fwd).fill('-'));
    var amtVis = r.amtAll.slice(0, visN).concat(state.revealed ? [] : new Array(fwd).fill(null));
    var markLines = [
      { xAxis: PRE, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.6 }, label: { formatter: '接飞刀点 T0', color: '#3b82f6', fontSize: 10.5 } },
      { yAxis: 100, lineStyle: { type: 'dotted', color: '#94a3b8' }, label: { formatter: '前高 100', fontSize: 10 } }
    ];
    var markPoints = [];
    if (state.revealed) {
      markLines.push({ yAxis: r.t0Norm, lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '抄底成本 ' + r.t0Norm, color: '#d97706', fontSize: 10 } });
      markLines.push({ yAxis: stp.stopLong, lineStyle: { type: 'dashed', color: '#c8322b', width: 1.2 }, label: { formatter: '2×ATR止损 ' + stp.stopLong, color: '#c8322b', fontSize: 9.5 } });
      if (stp.fwd) {
        markPoints.push({ name: 'MFE', coord: [stp.fwd.hiIdx, stp.fwd.hiVal], value: '高+' + stp.fwd.mfeLong + '%', itemStyle: { color: '#12874a' } });
        markPoints.push({ name: 'MAE', coord: [stp.fwd.loIdx, stp.fwd.loVal], value: '低' + stp.fwd.maeLong + '%', itemStyle: { color: '#c8322b' } });
      }
    }

    var ch = getChart('chartKnife');
    if (ch) {
      ch.setOption(WBCoach.buildCandleOption({
        dates: xLbls, ohlc: ohlcVis, amts: amtVis, ind: state.ind,
        markLines: markLines, markPoints: markPoints,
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
    var r = state.round, stp = r.setup, fwd = r.fwd, ret = r.fwdRet;
    state.revealed = true;
    var pnl = dir === 1 ? ret : (dir === -1 ? -ret : 0);
    if (dir === 1) {
      state.caught++;
      if (ret > 0) state.survive++;
      else if (!stp.above20) state.trapBait++;
    }
    var flatBand = fwd <= 25 ? 4 : (fwd <= 70 ? 8 : 12);
    var bigBand = fwd <= 25 ? 8 : (fwd <= 70 ? 15 : 20);
    var win = dir === 0 ? (Math.abs(ret) < flatBand) : (pnl > 0);
    var score = dir === 0 ? 0.55 : (pnl > bigBand ? 1 : (pnl > 0 ? 0.8 : (pnl > -bigBand ? 0.2 : 0)));
    var goodProc = (dir === 1 && (stp.above20 || (stp.pctB <= 0.1 && stp.rsi0 <= 32))) || (dir === -1 && !stp.above20) || (dir === 0 && !stp.above20);
    var eloRes = WBGame.recordResult({
      gameId: 'knife', win: win, score: score, pnl: pnl,
      skills: ['trend', 'vol_boll', 'volume', 'risk'],
      processGood: goodProc
    });

    var nowRef = (r.peNow ? ('当前最新快照参考（非 T0 历史）：PE ' + r.peNow.toFixed(1) + 'x' + (r.roeNow != null ? (' · ROE ' + r.roeNow.toFixed(1) + '%') : '')) : '');

    WBCoach.renderCoach('coachBox', {
      win: win,
      userDir: dir,
      setup: stp,
      horizonDays: fwd,
      verdict: (win ? '✅ 排雷/抄底成功！' : '🩸 空手接白刃受伤！') + ' ' + r.it.n + ' (' + r.it.c + ') 后续 ' + r.hzLbl + ' ' + fmtSgn(ret),
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.it.c,
      summary: '该案例为 <b>' + (ret > bigBand * 0.7 ? ('真黄金坑（+' + r.hzLbl + ' ' + fmtSgn(ret) + '）') : (ret < -bigBand * 0.7 ? ('价值陷阱（继续下探 ' + fmtSgn(ret) + '）') : ('底部横盘磨底（' + fmtSgn(ret) + '）'))) + '</b>。暴跌段截至 ' + r.dtT0 + '（回撤 ' + r.dd.toFixed(1) + '%）。' + (nowRef ? '<br/><span style="color:var(--ink3);font-size:11.5px">' + nowRef + '</span>' : ''),
      logic: [
        '<b>右侧 MA20 确认铁律</b>：T0 时点股价' + (stp.above20 ? '已重新站回 MA20 上方（符合右侧确认标准）' : '仍压在 MA20 下方（左侧硬接需忍受更大水下回撤）') + '。5Y 实证表明腰斩后站回 MA20 再介入，中长期中位收益显著高于水下硬接。',
        '<b>底部放量出清 vs 缩量阴跌</b>：T0 5D 量比 <b>' + (stp.vr !== null ? stp.vr + 'x' : '—') + '</b>，K 线形态为「' + stp.candlePat + '」。真底常见「恐慌放量长下影 + 二次探底缩量不破前低」。',
        '<b>止损与仓位纪律</b>：即便深度回撤后仍有相当概率继续下探，抄底试错必须依托 <b>2×ATR 止损位（' + stp.stopLong + '）</b>分批建仓，绝不一次满仓赌底。'
      ],
      empirical: WBCoach.getEmpirical('crash_right', fwd),
      showBase60: false
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.knife || { rounds: 0, wins: 0, eloDelta: 0 };
    var survRate = state.caught ? (state.survive / state.caught * 100).toFixed(0) + '%' : '—';
    var kpis = [
      { l: '日 K 腰斩案例池', v: state.pool.length + ' 宗', s: '真实回撤 >40% 纯 PIT 题库' },
      { l: '接飞刀累计战绩', v: g.rounds + ' 局', s: '胜率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '空手接白刃存活率', v: survRate, s: '抄底 ' + state.caught + ' 次存活 ' + state.survive + ' 次', col: state.caught && state.survive / state.caught >= 0.5 ? '#12874a' : '#c8322b' },
      { l: '水下硬接踩坑', v: state.trapBait + ' 次', s: 'MA20 下方左侧抄底失败 · ELO ' + acc.elo }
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
    document.querySelectorAll('#hzBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#hzBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.fwd = Number(b.getAttribute('data-h')) || 60;
        pickRound();
      };
    });
    document.getElementById('btnBuy').onclick = function () { submit(1); };
    document.getElementById('btnSkip').onclick = function () { submit(0); };
    document.getElementById('btnTrap').onclick = function () { submit(-1); };
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('desk-updown-change', renderRound);
    window.addEventListener('wbcoach-models-ready', function () {
      if (state.round && !state.revealed) {
        state.round.setup = WBCoach.analyzeSetup(state.round.ohlcAll, state.round.volAll, PRE, PRE + state.round.fwd, { market: state.round.it.m, asOfDt: state.round.dtT0 });
        WBCoach.refreshHintDrawer('indBar', state.round.setup);
      }
    });
    window.addEventListener('wbgame-account-change', renderStats);
  }

  function init() {
    bindEvents();
    WBCoach.mountIndicatorBar('indBar', state.ind, renderRound, {
      getSetup: function () { return state.round ? state.round.setup : null; }
    });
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
      document.getElementById('asof').textContent = '已筛选 ' + state.pool.length + ' 宗纯 PIT 日 K 腰斩案例';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
