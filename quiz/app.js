(function () {
  'use strict';

  var WIN = 120;
  var state = { items: [], stocks: {}, mkt: 'ALL', fwd: 20, round: null, revealed: false, hist: [], ind: { ma: true, boll: true, amt: true, macd: true, rsi: false } };

  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    var ch = echarts.getInstanceByDom(el) || echarts.init(el);
    WBCoach.registerChart(ch);
    return ch;
  }
  function fmtSgn(v) { return (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function pickRound() {
    var fwd = state.fwd;
    var pool = state.items.filter(function (it) {
      var st = state.stocks[it.c];
      return st && st.c.length >= WIN + fwd + 65 && (state.mkt === 'ALL' || it.m === state.mkt);
    });
    if (!pool.length) return;
    var it = pool[Math.floor(Math.random() * pool.length)];
    var st = state.stocks[it.c];
    var s = 60 + Math.floor(Math.random() * Math.max(1, st.c.length - WIN - fwd - 65));
    var base = st.c[s];
    var ohlcAll = [], closeAll = [], volAll = [], amtAll = [], dtAll = [];
    for (var j = 0; j < WIN + fwd; j++) {
      var k = s + j;
      var o = +(st.o[k] / base * 100).toFixed(2);
      var c = +(st.c[k] / base * 100).toFixed(2);
      var l = +(st.l[k] / base * 100).toFixed(2);
      var h = +(st.h[k] / base * 100).toFixed(2);
      ohlcAll.push([o, c, l, h]);
      closeAll.push(c);
      volAll.push(st.v[k] || 0);
      amtAll.push(Math.round(st.c[k] * (st.v[k] || 0)));
      dtAll.push(st.d[k]);
    }
    var preC = closeAll.slice(0, WIN);
    var pT0 = closeAll[WIN - 1], pEnd = closeAll[WIN + fwd - 1];
    var peak = Math.max.apply(null, preC), trough = Math.min.apply(null, preC);
    var setup = WBCoach.analyzeSetup(ohlcAll, volAll, WIN - 1, WIN + fwd - 1, { market: it.m, asOfDt: dtAll[WIN - 1] });

    state.round = {
      it: it, fwd: fwd, hzLbl: fwd === 20 ? '1个月 (20D)' : '3个月 (60D)',
      dt0: dtAll[0], dtT0: dtAll[WIN - 1], dtEnd: dtAll[WIN + fwd - 1],
      dtAll: dtAll, ohlcAll: ohlcAll, closeAll: closeAll, volAll: volAll, amtAll: amtAll,
      setup: setup,
      r6m: (pT0 / closeAll[0] - 1) * 100,
      dd: (pT0 / peak - 1) * 100,
      resLvl: +peak.toFixed(2), supLvl: +trough.toFixed(2),
      fwdRet: (pEnd / pT0 - 1) * 100
    };
    state.revealed = false;
    WBCoach.refreshHintDrawer('indBar', setup);
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), stp = r.setup;
    var nIdx = state.hist.length + (state.revealed ? 0 : 1);
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('第 ' + nIdx + ' 题揭晓：' + r.it.n + ' (' + r.it.c + ') · ' + r.dt0 + ' ~ ' + r.dtEnd + '（未来 ' + r.hzLbl + '）')
      : ('第 ' + nIdx + ' 题 · 匿名 120D 纯 PIT 日 K 蜡烛图，判断未来 ' + r.hzLbl + ' 方向');

    var clues = [
      { l: '市场 / 行业', v: r.it.m + ' · ' + (r.it.s || '综合'), s: '代码与日期已隐藏（零未来泄露）' },
      { l: '前 120D 涨跌 / 回撤', v: fmtSgn(r.r6m), s: '距 120D 高点 ' + r.dd.toFixed(1) + '%', col: r.r6m >= 0 ? ud.up : ud.dn },
      { l: '均线结构 / MA20乖离', v: stp.trendLabel, s: 'MA20乖离 ' + (stp.bias20 !== null ? fmtSgn(stp.bias20) : '—') },
      { l: 'BOLL %B / 带宽分位', v: (stp.pctB !== null ? stp.pctB.toFixed(2) : '—') + (stp.bwPct !== null ? (' / ' + stp.bwPct + '%') : ''), s: stp.bollLabel },
      { l: 'Wilder RSI(14) / MACD', v: (stp.rsi0 !== null ? stp.rsi0.toFixed(1) : '—'), s: stp.macdCross + (stp.macdDiv.indexOf('疑似') >= 0 ? ' · ' + stp.macdDiv : '') },
      { l: '5D量比 / 14D ATR%', v: (stp.vr !== null ? stp.vr.toFixed(2) + 'x' : '—') + ' / ' + (stp.atrPct !== null ? stp.atrPct + '%' : '—'), s: stp.volLabel + ' · ' + stp.candlePat }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var fwd = r.fwd;
    var visN = state.revealed ? WIN + fwd : WIN;
    var xLbls = [];
    for (var i = 0; i < WIN + fwd; i++) {
      xLbls.push(state.revealed ? r.dtAll[i].slice(2) : (i < WIN ? ('D' + (i + 1)) : ('+' + (i - WIN + 1) + 'D')));
    }
    var ohlcVis = r.ohlcAll.slice(0, visN).concat(state.revealed ? [] : new Array(fwd).fill('-'));
    var amtVis = r.amtAll.slice(0, visN).concat(state.revealed ? [] : new Array(fwd).fill(null));

    var markLines = [
      { xAxis: WIN - 1, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.6 }, label: { formatter: '决策点 T0', color: '#3b82f6', fontSize: 10.5 } }
    ];
    var markPoints = [];
    if (state.revealed) {
      markLines.push({ yAxis: r.resLvl, lineStyle: { type: 'dotted', color: '#c8322b', width: 1.2 }, label: { formatter: '120D阻力 ' + r.resLvl, color: '#c8322b', fontSize: 9.5 } });
      markLines.push({ yAxis: r.supLvl, lineStyle: { type: 'dotted', color: '#12874a', width: 1.2 }, label: { formatter: '120D支撑 ' + r.supLvl, color: '#12874a', fontSize: 9.5 } });
      markLines.push({ yAxis: stp.stopLong, lineStyle: { type: 'dashed', color: '#d97706', width: 1.2 }, label: { formatter: '2×ATR止损 ' + stp.stopLong, color: '#d97706', fontSize: 9.5 } });
      if (stp.fwd) {
        markPoints.push({ name: 'MFE', coord: [stp.fwd.hiIdx, stp.fwd.hiVal], value: '高+' + stp.fwd.mfeLong + '%', itemStyle: { color: '#12874a' } });
        markPoints.push({ name: 'MAE', coord: [stp.fwd.loIdx, stp.fwd.loVal], value: '低' + stp.fwd.maeLong + '%', itemStyle: { color: '#c8322b' } });
      }
    }

    var ch = getChart('chartBlind');
    if (ch) {
      ch.setOption(WBCoach.buildCandleOption({
        dates: xLbls, ohlc: ohlcVis, amts: amtVis, ind: state.ind,
        markLines: markLines, markPoints: markPoints,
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
    var r = state.round, stp = r.setup, fwd = r.fwd;
    state.revealed = true;
    var ret = r.fwdRet;
    var pnl = dir === 1 ? ret : (dir === -1 ? -ret : 0);
    var dirTxt = dir === 1 ? '做多' : (dir === -1 ? '做空' : '观望');
    var flatBand = fwd <= 25 ? 3.5 : 6.0;
    var bigBand = fwd <= 25 ? 5.0 : 8.0;
    var win = dir === 0 ? (Math.abs(ret) < flatBand) : (pnl > 0);
    var score = dir === 0 ? (Math.abs(ret) < flatBand ? 0.65 : 0.4) : (pnl > bigBand ? 1 : (pnl > 0 ? 0.8 : (pnl > -bigBand ? 0.2 : 0)));
    var po = WBCoach.diagnoseProcessOutcome(dir, stp, win);
    var processGood = po.cls === 'po-good-good' || po.cls === 'po-good-bad';
    var eloRes = WBGame.recordResult({
      gameId: 'quiz', win: win, score: score, pnl: pnl,
      skills: ['trend', 'momentum', 'vol_boll', 'volume'],
      processGood: processGood
    });
    state.hist.push({ c: r.it.c, n: r.it.n, dtT0: r.dtT0, hz: fwd + 'D', dirTxt: dirTxt, fwdRet: ret, pnl: pnl });

    var logicList = [];
    logicList.push('<b>均线与乖离解剖</b>：T0 呈「' + stp.trendLabel + '」，MA20 乖离率 ' + (stp.bias20 !== null ? fmtSgn(stp.bias20) : '—') + '（' + (stp.bias20 > 9 ? '乖离过大，直接追高容易先承受回踩' : (stp.bias20 < -9 ? '负乖离偏深，存在向 MA20 回归动力' : '乖离处于健康可控区')) + '）。');
    logicList.push('<b>布林带与 Wilder RSI(14)</b>：T0 %B=' + (stp.pctB !== null ? stp.pctB.toFixed(2) : '—') + '（' + stp.bollLabel + '），Wilder RSI=' + (stp.rsi0 !== null ? stp.rsi0 : '—') + '，MACD 为「' + stp.macdCross + '」' + (stp.macdDiv.indexOf('疑似') >= 0 ? '，且触发 <b>' + stp.macdDiv + '</b>（注意背离仅作预警，须等跌破/站回 MA20 确认）' : '') + '。');
    logicList.push('<b>量价微结构与 ATR 风控</b>：T0 5D/20D 量比 <b>' + (stp.vr !== null ? stp.vr + 'x' : '—') + '</b>（' + stp.volLabel + '），K 线形态为「' + stp.candlePat + '」。按 14D ATR=' + (stp.atrPct || '—') + '% 测算，多头合理止损位为 <b>' + stp.stopLong + '</b>（潜在盈亏比 R/R=' + (stp.rrLong !== null ? stp.rrLong + 'x' : '突破区') + '）。');

    WBCoach.renderCoach('coachBox', {
      win: win,
      userDir: dir,
      setup: stp,
      horizonDays: fwd,
      verdict: (win ? '✅ 方向吻合！' : '❌ 走势反向！') + ' ' + r.it.n + ' (' + r.it.c + ') 未来 ' + r.hzLbl + ' ' + fmtSgn(ret) + '（' + dirTxt + ' 盈亏 ' + fmtSgn(pnl) + '）',
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: r.it.c,
      summary: '标的为 ' + r.it.m + '「' + r.it.s + '」板块 <b>' + r.it.n + '</b>，决策日 ' + r.dtT0 + ' → ' + r.dtEnd + '（' + r.hzLbl + '）真实涨跌 <b>' + fmtSgn(ret) + '</b>。图表已叠加 120D 阻力/支撑、橙色 2×ATR 止损参考线与后续高低极值点。',
      logic: logicList,
      empirical: WBCoach.getEmpirical(stp.empKey, fwd)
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
      { l: '纯 PIT 日 K 题库', v: state.items.length + ' 股', s: '5Y 真实日频 OHLCV' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var sd = document.getElementById('styleDiag');
    if (sd && state.hist.length >= 3) {
      var lCnt = state.hist.filter(function (x) { return x.dirTxt === '做多'; }).length;
      var sCnt = state.hist.filter(function (x) { return x.dirTxt === '做空'; }).length;
      sd.textContent = '近 ' + state.hist.length + ' 题偏好：做多 ' + lCnt + ' · 做空 ' + sCnt + ' · 观望 ' + (state.hist.length - lCnt - sCnt);
    }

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
          '<td>#' + (state.hist.length - i) + '</td><td><b>' + x.c + '</b> ' + x.n + '</td><td>' + x.dtT0 + '</td><td>' + x.hz + '</td><td>' + x.dirTxt + '</td>' +
          '<td style="color:' + (x.fwdRet >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(x.fwdRet) + '</td>' +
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
    document.querySelectorAll('#hzBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#hzBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.fwd = Number(b.getAttribute('data-h')) || 20;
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
    window.addEventListener('wbcoach-models-ready', function () {
      if (state.round && !state.revealed) {
        state.round.setup = WBCoach.analyzeSetup(state.round.ohlcAll, state.round.volAll, WIN - 1, WIN + state.round.fwd - 1, { market: state.round.it.m, asOfDt: state.round.dtT0 });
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
    WBGame.fetchAllDaily().then(function (res) {
      state.items = res.index.items || [];
      state.stocks = res.stocks || {};
      document.getElementById('asof').textContent = '5Y 日 K 蜡烛图库 · ' + state.items.length + ' 股 (截至 ' + res.index.asof_date + ')';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '日频数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
