(function () {
  'use strict';

  var LS_KEY = 'wb_unlock_arena_v1';
  var state = {
    cases: [],
    mode: 'all',
    cur: null,
    revealed: false,
    userPos: null,
    stats: loadStats()
  };

  function loadStats() {
    try {
      var s = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (s && isFinite(s.userNav)) return s;
    } catch (e) {}
    return { rounds: 0, userNav: 100, aiNav: 100, userWins: 0, userTrades: 0, aiWins: 0, aiTrades: 0, streak: 0, seen: [] };
  }
  function saveStats() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state.stats)); } catch (e) {}
  }
  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function fmtSgn(v, d) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + Number(v).toFixed(d === undefined ? 1 : d) + '%';
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    var ch = echarts.getInstanceByDom(el) || echarts.init(el);
    if (window.WBCoach && WBCoach.registerChart) WBCoach.registerChart(ch);
    return ch;
  }
  function rankName(nav, rounds) {
    if (rounds < 3) return '解禁新手';
    if (nav >= 120) return '传奇狙击手';
    if (nav >= 110) return '港股机构 PM';
    if (nav >= 102) return '筹码猎手';
    return '排雷学徒';
  }

  function renderScoreBar() {
    var s = state.stats;
    var uRet = s.userNav - 100, aRet = s.aiNav - 100, alpha = uRet - aRet;
    var uWr = s.userTrades ? (100 * s.userWins / s.userTrades).toFixed(1) + '%' : '—';
    var aWr = s.aiTrades ? (100 * s.aiWins / s.aiTrades).toFixed(1) + '%' : '—';
    var ud = upDown();
    var cards = [
      { l: '玩家净值 · 段位', v: s.userNav.toFixed(1) + ' (' + fmtSgn(uRet, 1) + ')', s: '段位：' + rankName(s.userNav, s.rounds) + ' · 出手胜率 ' + uWr, col: uRet >= 0 ? ud.up : ud.dn },
      { l: 'v5.0 AI 教练净值', v: s.aiNav.toFixed(1) + ' (' + fmtSgn(aRet, 1) + ')', s: '十因子自动仓位 · 出手胜率 ' + aWr, col: aRet >= 0 ? ud.up : ud.dn },
      { l: '玩家 vs AI 超额', v: fmtSgn(alpha, 1), s: alpha >= 0 ? '领先 AI 教练' : '落后 AI 教练（可复盘十因子）', col: alpha >= 0 ? ud.up : ud.dn },
      { l: '已闯关局数 / 连胜', v: s.rounds + ' 局 · ' + s.streak + ' 连胜', s: '题库共 ' + state.cases.length + ' 宗真实港股 ≥10% 解禁', col: 'var(--ink)' }
    ];
    document.getElementById('scoreBar').innerHTML = cards.map(function (c) {
      return '<div class="sc-card"><div class="kl">' + c.l + '</div><div class="kv" style="color:' + c.col + '">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function pickNextCase() {
    var pool = state.cases.filter(function (c) {
      if (state.mode === 'sc') return c.grade === 'S' || c.grade === 'A' || c.grade === 'C';
      return true;
    });
    var unseen = pool.filter(function (c) { return state.stats.seen.indexOf(c.id) === -1; });
    if (!unseen.length) {
      state.stats.seen = [];
      unseen = pool;
    }
    var idx = Math.floor(Math.random() * unseen.length);
    state.cur = unseen[idx];
    state.revealed = false;
    state.userPos = null;
    document.getElementById('revealBox').classList.remove('open');
    document.querySelectorAll('#actRow button').forEach(function (b) { b.disabled = false; });
    renderRound();
  }

  function renderRound() {
    var c = state.cur;
    if (!c) return;
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('第 ' + state.stats.rounds + ' 局揭晓 · ' + c.name + ' (' + c.code + '.HK) · 解禁日 ' + c.unlockDate)
      : ('盲测第 ' + (state.stats.rounds + 1) + ' 局 · 匿名港股 ≥10% 解禁事件（隐藏代码与日期）');

    var isCs = (c.cat || '').indexOf('基石') !== -1;
    var clues = [
      { l: '解禁股东类型', v: isCs ? '6M 基石解禁' : (c.cat || '非基石解禁'), s: isCs ? '结构偏利好（机械到期抛压）' : '非基石/控股/Pre-IPO 需防持续阴跌' },
      { l: '名义 / 真实可售比例', v: c.headlinePct + '% / ' + c.sellablePct + '%', s: '已扣除未转内资股与不减持（零重复扣减）' },
      { l: 'CCASS 五维排雷', v: c.ccassVeto ? '⚠ 触发存仓/派发预警' : '✓ 五维排雷通过', s: c.ccassVeto ? '存在临期存货/托管新存/中资派发/散户接盘' : '未见异常大额存货或散户接盘' },
      { l: 'PIT 市值 & 破发度', v: (c.mcapPitYi != null ? c.mcapPitYi + '亿 HKD' : '—'), s: '较发行价 ' + fmtSgn(c.vsIpoPitPct, 1) + ' · 行业：' + c.sector },
      { l: '量价消化 & 日K分档', v: '已消化 ' + (c.actualDigestPct != null ? c.actualDigestPct + '%' : '—') + ' · Q' + c.v45.q, s: c.v45.label + ' (日波 ' + c.v45.rv20_d + '%)' },
      { l: '市场情绪 & IPO 热度', v: '相对恒指 ' + fmtSgn(c.relHsi20Pct, 1), s: '同周解禁 ' + (c.weekUnlockCount || 1) + ' 宗 · 认购 ' + (c.ipoSubX != null ? c.ipoSubX + 'x' : '—') + ' · 首日 ' + fmtSgn(c.ipoRet1Pct, 1) }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (x) {
      return '<div class="clue"><div class="cl">' + x.l + '</div><div class="cv">' + x.v + '</div><div class="cs">' + x.s + '</div></div>';
    }).join('');

    renderChart();
  }

  function renderChart() {
    var c = state.cur;
    if (!c) return;
    var ch = getChart('chartArena');
    if (!ch) return;
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var ink = dark ? '#cbd5e1' : '#334155', gridC = dark ? 'rgba(148,163,184,.14)' : 'rgba(15,23,42,.08)';
    var preN = c.preOhlc.length, postN = c.postOhlc.length;
    var xLbls = [], kPre = [], kPost = [], vData = [];
    for (var i = 0; i < preN; i++) {
      var rel = i - c.t0RelIdx;
      xLbls.push(i === preN - 1 ? 'B 决策点' : (rel === 0 ? 'T0 解禁' : (rel > 0 ? 'T+' + rel : 'T' + rel)));
      kPre.push(c.preOhlc[i]);
      kPost.push('-');
      vData.push({ value: c.preVol[i], itemStyle: { color: c.preOhlc[i][1] >= c.preOhlc[i][0] ? '#c8322b' : '#1f8a5f', opacity: 0.72 } });
    }
    if (state.revealed) {
      for (var j = 0; j < postN; j++) {
        xLbls.push('持+' + (j + 1) + 'D');
        kPre.push('-');
        kPost.push(c.postOhlc[j]);
        vData.push({ value: c.postVol[j], itemStyle: { color: c.postOhlc[j][1] >= c.postOhlc[j][0] ? '#c8322b' : '#1f8a5f', opacity: 0.55 } });
      }
    }
    var markLines = [
      { xAxis: c.t0RelIdx, lineStyle: { type: 'dashed', color: '#d97706', width: 2 }, label: { formatter: 'T0 解禁日', color: '#d97706', fontWeight: 800, fontSize: 10.5 } },
      { xAxis: preN - 1, lineStyle: { type: 'dotted', color: '#3b82f6', width: 1.8 }, label: { formatter: 'B 盲测决策点', color: '#3b82f6', fontWeight: 700, fontSize: 10 } }
    ];
    var markPoints = [];
    if (state.revealed && postN > 0) {
      var sIdx = Math.min(preN + postN - 1, preN + c.sellRelPostIdx);
      markPoints.push({ name: '卖出点', coord: [sIdx, c.sellPx], value: 'S 卖出\n' + fmtSgn(c.realizedRetPct, 1), symbolSize: 44, itemStyle: { color: '#2b5f8a' }, label: { fontSize: 9.5, fontWeight: 800 } });
    }
    var series = [
      {
        name: '解禁窗口日K (盲测可见)', type: 'candlestick', data: kPre,
        itemStyle: { color: '#c8322b', color0: '#1f8a5f', borderColor: '#c8322b', borderColor0: '#1f8a5f' },
        markLine: { symbol: 'none', data: markLines }
      },
      { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vData }
    ];
    if (state.revealed) {
      series.push({
        name: '事后30D真实走势 (揭晓)', type: 'candlestick', data: kPost,
        itemStyle: { color: '#d97706', color0: '#64748b', borderColor: '#d97706', borderColor0: '#64748b' },
        markPoint: { data: markPoints }
      });
    }
    ch.setOption({
      animation: false,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 2, left: 10, textStyle: { color: ink, fontSize: 11 } },
      grid: [
        { left: 54, right: 20, top: 38, height: '58%', containLabel: true },
        { left: 54, right: 20, top: '74%', height: '18%', containLabel: true }
      ],
      xAxis: [
        { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 10 }, axisLine: { lineStyle: { color: gridC } } },
        { type: 'category', gridIndex: 1, data: xLbls, axisLabel: { show: false }, axisLine: { lineStyle: { color: gridC } } }
      ],
      yAxis: [
        { scale: true, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: gridC } } },
        { gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false } }
      ],
      series: series
    }, true);
  }

  function submitChoice(posPct, grade) {
    if (state.revealed || !state.cur) return;
    var c = state.cur;
    state.revealed = true;
    state.userPos = posPct;
    document.querySelectorAll('#actRow button').forEach(function (b) { b.disabled = true; });

    var ret = Number(c.realizedRetPct || 0);
    var uPnl = (posPct / 100) * ret;
    var aPnl = (c.posWeightPct / 100) * ret;

    var s = state.stats;
    s.rounds += 1;
    s.userNav = +(s.userNav * (1 + uPnl / 100)).toFixed(2);
    s.aiNav = +(s.aiNav * (1 + aPnl / 100)).toFixed(2);
    if (posPct > 0) { s.userTrades += 1; if (ret > 0) s.userWins += 1; }
    if (c.posWeightPct > 0) { s.aiTrades += 1; if (ret > 0) s.aiWins += 1; }
    var beatRound = (uPnl >= aPnl) && ((posPct > 0 && ret > 0) || (posPct === 0 && ret <= 0));
    s.streak = beatRound ? (s.streak + 1) : 0;
    if (s.seen.indexOf(c.id) === -1) s.seen.push(c.id);
    saveStats();

    renderScoreBar();
    renderRound();

    var ud = upDown();
    var rCol = ret >= 0 ? ud.up : ud.dn;
    var box = document.getElementById('revealBox');
    box.innerHTML =
      '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">' +
        '<div><b style="font-size:15px">🎯 真身揭晓：' + c.name + ' (' + c.code + '.HK)</b> <span class="tag-sm">解禁日 ' + c.unlockDate + '</span> <span class="tag-sm">' + c.exitReason + '</span></div>' +
        '<div style="font-size:15px;font-weight:800;color:' + rCol + '">实盘持有收益：' + fmtSgn(ret, 2) + '</div>' +
      '</div>' +
      '<div class="pk-grid">' +
        '<div class="pk-card"><div style="font-size:11.5px;color:var(--ink3);font-weight:700">你的决策（' + grade + ' 级 · ' + posPct + '% 仓位）</div><div style="font-size:18px;font-weight:800;margin-top:4px;color:' + (uPnl >= 0 ? ud.up : ud.dn) + '">本局组合贡献 ' + fmtSgn(uPnl, 2) + '</div></div>' +
        '<div class="pk-card"><div style="font-size:11.5px;color:var(--ink3);font-weight:700">v5.0 十因子 AI 教练（' + c.v5Score + '分 · ' + c.grade + '级 · ' + c.posWeightPct + '% 仓位）</div><div style="font-size:18px;font-weight:800;margin-top:4px;color:' + (aPnl >= 0 ? ud.up : ud.dn) + '">本局组合贡献 ' + fmtSgn(aPnl, 2) + '</div></div>' +
      '</div>' +
      '<div style="font-size:12px;font-weight:800;color:var(--blue)">v5.0 AI 教练十因子拆解（基础分 40 → 综合 ' + c.v5Score + ' / 100）：</div>' +
      '<div class="factor-grid">' + (c.factors || []).map(function (f) {
        var cls = f.pts > 0 ? 'f-pos' : (f.pts < 0 ? 'f-neg' : 'f-neu');
        return '<div class="f-item"><span><b>' + f.name + '</b> · ' + f.val + '</span><span class="' + cls + '">' + (f.pts > 0 ? '+' + f.pts : f.pts) + '</span></div>';
      }).join('') + '</div>' +
      '<div style="margin-top:12px;text-align:right"><button id="btnNextRound" class="pill on" type="button" style="height:36px;padding:0 18px;font-weight:800">下一局盲测 →</button></div>';
    box.classList.add('open');
    document.getElementById('btnNextRound').onclick = pickNextCase;
  }

  function init() {
    document.querySelectorAll('#actRow button').forEach(function (b) {
      b.onclick = function () { submitChoice(parseInt(b.getAttribute('data-pos'), 10), b.getAttribute('data-grade')); };
    });
    document.querySelectorAll('#modeBar button[data-mode]').forEach(function (b) {
      b.onclick = function () {
        state.mode = b.getAttribute('data-mode');
        document.querySelectorAll('#modeBar button[data-mode]').forEach(function (x) { x.classList.toggle('on', x === b); });
        pickNextCase();
      };
    });
    document.getElementById('btnReset').onclick = function () {
      state.stats = { rounds: 0, userNav: 100, aiNav: 100, userWins: 0, userTrades: 0, aiWins: 0, aiTrades: 0, streak: 0, seen: [] };
      saveStats();
      renderScoreBar();
    };
    window.addEventListener('desk-theme-change', renderChart);
    window.addEventListener('wb-theme-change', renderChart);
    window.addEventListener('desk-updown-change', function () { renderScoreBar(); renderChart(); });
    window.addEventListener('wb-color-change', function () { renderScoreBar(); renderChart(); });

    WBFetch.fetchJSON(['../data/unlock_arena_cases.json', './data/unlock_arena_cases.json'], { timeoutMs: 20000 })
      .then(function (d) {
        state.cases = (d && d.cases) || [];
        document.getElementById('asof').textContent = '更新 ' + (d.updated_at || '') + ' · ' + state.cases.length + ' 宗真题';
        renderScoreBar();
        pickNextCase();
      })
      .catch(function (err) {
        document.getElementById('clueGrid').innerHTML = '<div class="clue"><div class="cl">加载失败</div><div class="cs">' + (err && err.message ? err.message : String(err)) + '</div></div>';
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
