(function () {
  'use strict';

  var WIN = 120, FWD = 60;
  var state = { items: [], stocks: {}, rvMap: {}, mkt: 'ALL', round: null, revealed: false, hist: [] };

  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmtSgn(v) { return (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function pickRound() {
    var pool = state.items.filter(function (it) {
      var st = state.stocks[it.c];
      return st && st.c.length >= WIN + FWD + 65 && (state.mkt === 'ALL' || it.m === state.mkt);
    });
    if (!pool.length) return;
    var it = pool[Math.floor(Math.random() * pool.length)];
    var st = state.stocks[it.c];
    var s = 60 + Math.floor(Math.random() * Math.max(1, st.c.length - WIN - FWD - 65));
    var base = st.c[s];
    var ohlcAll = [], closeAll = [], volAll = [], dtAll = [];
    for (var j = 0; j < WIN + FWD; j++) {
      var k = s + j;
      var o = +(st.o[k] / base * 100).toFixed(2);
      var c = +(st.c[k] / base * 100).toFixed(2);
      var l = +(st.l[k] / base * 100).toFixed(2);
      var h = +(st.h[k] / base * 100).toFixed(2);
      ohlcAll.push([o, c, l, h]);
      closeAll.push(c);
      volAll.push(st.v[k]);
      dtAll.push(st.d[k]);
    }
    var preC = closeAll.slice(0, WIN);
    var pT0 = closeAll[WIN - 1], pEnd = closeAll[WIN + FWD - 1];
    var peak = Math.max.apply(null, preC), trough = Math.min.apply(null, preC);
    var r6m = (pT0 / closeAll[0] - 1) * 100;
    var dd = (pT0 / peak - 1) * 100;
    var rsi14 = WBCoach.rsi(preC, 14);
    var vr = WBCoach.volRatio(volAll, WIN - 1);
    var rv = state.rvMap[it.c] || {};
    var ma5 = WBCoach.sma(closeAll, 5);
    var ma20 = WBCoach.sma(closeAll, 20);
    var ma60 = WBCoach.sma(closeAll, 60);
    var bb = WBCoach.bollinger(closeAll, 20, 2);

    state.round = {
      it: it, dt0: dtAll[0], dtT0: dtAll[WIN - 1], dtEnd: dtAll[WIN + FWD - 1],
      dtAll: dtAll, ohlcAll: ohlcAll, closeAll: closeAll, volAll: volAll,
      ma5: ma5, ma20: ma20, ma60: ma60, bb: bb,
      r6m: r6m, dd: dd, rsi14: rsi14, vr: vr, pe: rv.pe_ntm || rv.pe_ttm || null,
      resLvl: +peak.toFixed(2), supLvl: +trough.toFixed(2),
      fwd3m: (pEnd / pT0 - 1) * 100
    };
    state.revealed = false;
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var ud = upDown();
    var nIdx = state.hist.length + (state.revealed ? 0 : 1);
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('第 ' + nIdx + ' 题揭晓：' + r.it.n + ' (' + r.it.c + ') · ' + r.dt0 + ' ~ ' + r.dtEnd + '（日 K 蜡烛图）')
      : ('第 ' + nIdx + ' 题 · 匿名 120 交易日（~6M）真实日 K 蜡烛图，判断未来 60 交易日（3M）方向');

    var clues = [
      { l: '所属市场', v: r.it.m, s: '代码与日期已隐藏' },
      { l: '所属行业', v: r.it.s || '综合', s: '行业属性线索' },
      { l: '前期 120D 涨跌', v: fmtSgn(r.r6m), s: r.r6m > 15 ? '多头趋势行情' : (r.r6m < -15 ? '空头下跌通道' : '箱体震荡整理'), col: r.r6m >= 0 ? ud.up : ud.dn },
      { l: '距 120D 高点回撤', v: r.dd.toFixed(1) + '%', s: '相对前期阻力距离' },
      { l: '14D RSI / 5D量比', v: (r.rsi14 !== null ? r.rsi14.toFixed(1) : '—') + ' / ' + (r.vr !== null ? r.vr.toFixed(2) + 'x' : '—'), s: r.rsi14 > 70 ? '短线超买区' : (r.rsi14 < 30 ? '短线超卖区' : '中性动量与量能') },
      { l: '参考 P/E 估值', v: r.pe ? r.pe.toFixed(1) + 'x' : '—', s: '日度复权蜡烛图 + 成交量' }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var visN = state.revealed ? WIN + FWD : WIN;
    var xLbls = [];
    for (var i = 0; i < WIN + FWD; i++) {
      xLbls.push(state.revealed ? r.dtAll[i].slice(2) : (i < WIN ? ('D' + (i + 1)) : ('+' + (i - WIN + 1) + 'D')));
    }
    var ohlcVis = r.ohlcAll.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var volVis = r.volAll.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null));

    var overlays = [
      { name: 'MA5', data: r.ma5.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null)), color: '#f59e0b', width: 1.2 },
      { name: 'MA20 生命线', data: r.ma20.slice(0, visN).concat(state.revealed ? [] : new Array(FWD).fill(null)), color: '#6366f1', width: 1.6 }
    ];
    var markLines = [
      { xAxis: WIN - 1, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.6 }, label: { formatter: '决策点 T0', color: '#3b82f6', fontSize: 10.5 } }
    ];
    if (state.revealed) {
      overlays.push({ name: 'MA60 季线', data: r.ma60, color: '#0ea5e9', width: 1.8, type: 'dashed' });
      overlays.push({ name: '布林上轨(+2σ)', data: r.bb.up, color: '#94a3b8', width: 1, type: 'dotted' });
      overlays.push({ name: '布林下轨(-2σ)', data: r.bb.dn, color: '#94a3b8', width: 1, type: 'dotted' });
      markLines.push({ yAxis: r.resLvl, lineStyle: { type: 'dotted', color: '#c8322b', width: 1.2 }, label: { formatter: '120D 阻力 ' + r.resLvl, color: '#c8322b', fontSize: 10 } });
      markLines.push({ yAxis: r.supLvl, lineStyle: { type: 'dotted', color: '#12874a', width: 1.2 }, label: { formatter: '120D 支撑 ' + r.supLvl, color: '#12874a', fontSize: 10 } });
    }

    var ch = getChart('chartBlind');
    if (ch) {
      ch.setOption(WBCoach.buildCandleOption({
        dates: xLbls, ohlc: ohlcVis, vols: volVis,
        overlays: overlays, markLines: markLines,
        yName: 'D1=100', zoomStart: state.revealed ? 0 : 10
      }), true);
    }

    document.getElementById('btnLong').disabled = state.revealed;
    document.getElementById('btnFlat').disabled = state.revealed;
    document.getElementById('btnShort').disabled = state.revealed;
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
    if (!state.revealed) document.getElementById('coachBox').style.display = 'none';
  }

  function submitChoice(dir) {
    if (state.revealed || !state.round) return;
    var r = state.round;
    state.revealed = true;
    var pnl = dir === 1 ? r.fwd3m : (dir === -1 ? -r.fwd3m : 0);
    var dirTxt = dir === 1 ? '做多' : (dir === -1 ? '做空' : '观望');
    var win = dir === 0 ? (Math.abs(r.fwd3m) < 6) : (pnl > 0);
    var score = dir === 0 ? (Math.abs(r.fwd3m) < 6 ? 0.65 : 0.4) : (pnl > 8 ? 1 : (pnl > 0 ? 0.8 : (pnl > -8 ? 0.2 : 0)));
    var eloRes = WBGame.recordResult({ gameId: 'quiz', win: win, score: score, pnl: pnl });
    state.hist.push({ c: r.it.c, n: r.it.n, dtT0: r.dtT0, dirTxt: dirTxt, fwd3m: r.fwd3m, pnl: pnl });

    var t0C = r.closeAll[WIN - 1], ma20T0 = r.ma20[WIN - 1], ma60T0 = r.ma60[WIN - 1];
    var above20 = ma20T0 !== null && t0C >= ma20T0;
    var bullStack = ma20T0 !== null && ma60T0 !== null && ma20T0 >= ma60T0;

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 判断精准！' : '❌ 方向偏离！') + ' ' + r.it.n + ' (' + r.it.c + ') 未来 60 交易日 ' + fmtSgn(r.fwd3m) + '（' + dirTxt + ' 盈亏 ' + fmtSgn(pnl) + '）',
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.it.c,
      summary: '该标的为 ' + r.it.m + '「' + r.it.s + '」板块的 <b>' + r.it.n + '</b>，决策日 ' + r.dtT0 + ' 至 ' + r.dtEnd + ' 录得真实涨跌 <b>' + fmtSgn(r.fwd3m) + '</b>。',
      logic: [
        '<b>日线均线结构</b>：T0 收盘位于 MA20 生命线' + (above20 ? '上方' : '下方') + '，MA20 与 MA60 季线呈' + (bullStack ? '多头排列（顺势做多胜率高）' : '空头排列（反抽承压）') + '。',
        '<b>量价与蜡烛形态</b>：决策点 5D/20D 均量比为 <b>' + (r.vr || '—') + 'x</b>，结合底部成交量柱检验关键阳线/阴线是否伴随真实资金放量。',
        '<b>阻力与盈亏比</b>：前 120D 高点阻力 ' + r.resLvl + ' 与低点支撑 ' + r.supLvl + ' 决定了入场后的止损距离与目标空间。'
      ],
      indicators: [
        '<b>日 K 蜡烛图 + 下方成交量柱</b>：支持鼠标滚轮放大细看跳空缺口、长下影锤子线与吞没形态。',
        '<b>紫线 MA20 / 蓝虚线 MA60</b>：中短期趋势分水岭，均线多头发散往往对应主升浪。',
        '<b>灰色布林带 ±2σ + 14D RSI (' + (r.rsi14 || '—') + ')</b>：识别日线级超买/超卖与缩口变盘。'
      ]
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var tier = WBGame.getTier(acc.elo);
    var g = acc.byGame.quiz || { rounds: 0, wins: 0, eloDelta: 0 };
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var kpis = [
      { l: '当前段位', v: tier.icon + ' ' + tier.name, s: '全站 ELO ' + acc.elo, col: tier.color },
      { l: '蒙眼日 K 局数', v: g.rounds + ' 局', s: '本项胜率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(1) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站连胜 ' + acc.streak + ' 场', col: g.eloDelta >= 0 ? ud.up : ud.dn },
      { l: '全站综合胜率', v: acc.rounds ? (acc.wins / acc.rounds * 100).toFixed(1) + '%' : '—', s: acc.wins + ' 胜 / ' + acc.rounds + ' 局' },
      { l: '历史最高 ELO', v: String(acc.peakElo), s: '最佳连胜 ' + acc.bestStreak },
      { l: '日 K 题库规模', v: state.items.length + ' 股', s: '5Y 真实日频 OHLCV' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var chE = getChart('chartEq');
    if (chE) {
      chE.setOption({
        backgroundColor: 'transparent', tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 18, top: 18, bottom: 26 },
        xAxis: { type: 'category', data: acc.eloHist.map(function (_, i) { return i === 0 ? '初始' : '#' + i; }), axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [{ name: 'ELO 积分', type: 'line', data: acc.eloHist, smooth: 0.15, lineStyle: { width: 2.5, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, areaStyle: { color: 'rgba(43,95,138,0.12)' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 1200 }] } }]
      }, true);
    }

    var tbody = document.querySelector('#histTable tbody');
    if (tbody) {
      tbody.innerHTML = state.hist.slice().reverse().map(function (x, i) {
        return '<tr onclick="window.open(\'https://kaizhu2.github.io/tools/des/?code=' + encodeURIComponent(x.c) + '\',\'_blank\')">' +
          '<td>#' + (state.hist.length - i) + '</td><td><b>' + x.c + '</b> ' + x.n + '</td><td>' + x.dtT0 + '</td><td>' + x.dirTxt + '</td>' +
          '<td style="color:' + (x.fwd3m >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(x.fwd3m) + '</td>' +
          '<td style="color:' + (x.pnl >= 0 ? ud.up : ud.dn) + ';font-weight:700">' + fmtSgn(x.pnl) + '</td></tr>';
      }).join('');
    }
  }

  function bindEvents() {
    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.mkt = b.getAttribute('data-m');
        pickRound();
      };
    });
    document.getElementById('btnLong').onclick = function () { submitChoice(1); };
    document.getElementById('btnFlat').onclick = function () { submitChoice(0); };
    document.getElementById('btnShort').onclick = function () { submitChoice(-1); };
    document.getElementById('btnNext').onclick = pickRound;
    document.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (!state.revealed) {
        if (e.key === '1') submitChoice(1);
        else if (e.key === '2') submitChoice(0);
        else if (e.key === '3') submitChoice(-1);
      } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); pickRound(); }
    });
    window.addEventListener('desk-theme-change', function () { renderRound(); renderStats(); });
    window.addEventListener('desk-updown-change', function () { renderRound(); renderStats(); });
    window.addEventListener('wbgame-account-change', renderStats);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBGame.fetchAllDaily(),
      WBGame.fetchToolsJSON('rv/data/rv_snapshot.json').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      state.items = res[0].index.items || [];
      state.stocks = res[0].stocks || {};
      (res[1].items || []).forEach(function (x) { state.rvMap[x.c] = x; });
      document.getElementById('asof').textContent = '5Y 日 K 蜡烛图库 · ' + state.items.length + ' 股 (截至 ' + res[0].index.asof_date + ')';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '日频数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
