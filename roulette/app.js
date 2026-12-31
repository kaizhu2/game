(function () {
  'use strict';

  var state = { events: [], round: null, revealed: false, sellNewsCnt: 0 };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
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

  function pickRound() {
    if (!state.events.length) return;
    state.round = state.events[Math.floor(Math.random() * state.events.length)];
    state.revealed = false;
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('财报揭晓：' + r.n + ' (' + r.c + ') ' + r.p + ' · 财报周真实涨跌 ' + fmtSgn(r.r1w))
      : ('匿名财报前夕 [' + r.m + ' · ' + (r.s || '综合') + '] · 下注财报公布后 5 个交易日反应');

    var imp1w = r.iv * Math.sqrt(5 / 252) * 0.8;
    var clues = [
      { l: '财报前 1 周抢跑', v: fmtSgn(r.pre1w), s: r.pre1w > 4 ? '⚠ 资金已提前抢跑' : (r.pre1w < -4 ? '财报前情绪偏悲观' : '财报前走势平稳'), col: r.pre1w >= 0 ? ud.up : ud.dn },
      { l: '前 2 周路径位置', v: fmtSgn(-r.path[0]), s: 'T-2W 至公告前累计涨跌' },
      { l: '期权隐含周振幅', v: '±' + imp1w.toFixed(1) + '%', s: '30D IV ' + r.iv.toFixed(0) + '% (5Y分位 ' + r.iv_p5y.toFixed(0) + '%)' },
      { l: '空头拥挤度 SI%', v: r.si !== null ? r.si.toFixed(1) + '%' : '—', s: r.si > 8 ? '高空头易触发逼空' : '空头水平温和' },
      { l: '当季 EPS 同比', v: state.revealed ? fmtSgn(r.yoy) : '🔒 揭晓后公布', s: state.revealed ? ('SUE 惊喜度 ' + (r.sue !== null ? r.sue.toFixed(2) : '—')) : '下注前未知业绩结果' },
      { l: '历史财报均幅', v: '±' + r.histAvg.toFixed(1) + '%', s: '该股历次财报平均波动' }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    // path: [T-2W, T-1W, T0(0), T+1W, T+2W, T+3W, T+4W]
    var xLbls = ['T-2W', 'T-1W', 'T0 财报日', 'T+1W', 'T+2W', 'T+3W', 'T+4W'];
    var prePath = r.path.slice(0, 3).concat([null, null, null, null]);
    var fwdPath = [null, null, 0].concat(r.path.slice(3));

    var series = [{
      name: '财报前走势 (%)', type: 'line', data: prePath, symbolSize: 7,
      lineStyle: { width: 2.8, color: dark ? '#f8fafc' : '#0f172a' }, itemStyle: { color: dark ? '#f8fafc' : '#0f172a' },
      markLine: {
        silent: true, symbol: 'none',
        data: [
          { xAxis: 2, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.6 }, label: { formatter: '财报公告日 T0', color: '#3b82f6', fontSize: 10.5 } },
          { yAxis: +imp1w.toFixed(2), lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '+隐含 ' + imp1w.toFixed(1) + '%', color: '#d97706', fontSize: 10 } },
          { yAxis: -imp1w.toFixed(2), lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '-隐含 ' + imp1w.toFixed(1) + '%', color: '#d97706', fontSize: 10 } }
        ]
      }
    }];
    if (state.revealed) {
      var fCol = r.r1w >= 0 ? ud.up : ud.dn;
      series.push({ name: '财报后真实漂移 (1W ' + fmtSgn(r.r1w) + ')', type: 'line', data: fwdPath, symbolSize: 8, lineStyle: { width: 3.2, color: fCol }, itemStyle: { color: fCol }, areaStyle: { color: r.r1w >= 0 ? 'rgba(18,135,74,0.12)' : 'rgba(200,50,43,0.12)' } });
    }

    var ch = getChart('chartRoul');
    if (ch) {
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 24, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 11 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        series: series
      }, true);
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
    var truth = r.r1w > 3 ? 'UP' : (r.r1w < -3 ? 'DN' : 'MID');
    var win = bet === truth;
    var sellNews = (r.yoy > 10 && r.r1w < -3);
    if (sellNews) state.sellNewsCnt++;
    var score = win ? 1 : ((bet === 'MID' && Math.abs(r.r1w) < 6) ? 0.5 : 0.1);
    var eloRes = WBGame.recordResult({ gameId: 'roulette', win: win, score: score, pnl: bet === 'UP' ? r.r1w : (bet === 'DN' ? -r.r1w : 0) });

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 精准预判财报反应！' : '❌ 踩中财报反直觉陷阱！') + ' ' + r.n + ' (' + r.c + ') 财报周 ' + fmtSgn(r.r1w),
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      desCode: r.c,
      summary: r.n + ' 于 ' + r.d + ' 发布 ' + r.p + ' 财报，EPS 同比 ' + fmtSgn(r.yoy) + '，但财报周股价录得 <b>' + fmtSgn(r.r1w) + '</b>，后续 1M 漂移 ' + fmtSgn(r.r1m) + '。' + (sellNews ? '这是典型的「业绩正增长但利好出尽见光死」案例！' : ''),
      logic: [
        '<b>预期差 &gt; 绝对增速</b>：财报涨跌取决于「实际 vs 隐含预期」，而非同比正负；若财报前 1 周已大幅抢跑（本次 ' + fmtSgn(r.pre1w) + '），利好大概率已提前计价。',
        '<b>隐波陷阱（IV Crush）</b>：当前 30D IV 分位为 ' + r.iv_p5y.toFixed(0) + '%，高 IV 时单边赌财报极易遭遇波动率塌缩，需结合橙色 ±隐含振幅通道评估盈亏比。',
        '<b>顺势吃 PEAD 漂移</b>：专业买方往往不在公告前赌方向，而是等 T0 跳空后顺着盈利超预期方向吃 T+1W 至 T+4W 的盈余漂移（本次 1M ' + fmtSgn(r.r1m) + '）。'
      ],
      indicators: [
        '<b>蓝色 T0 竖线</b>：财报公告分界线，对比 T-2W 抢跑幅度与 T+1W 实际反应。',
        '<b>橙色 ±隐含振幅走廊</b>：期权市场定价的 1 周盈亏平衡带，突破走廊才代表真正超预期冲击。',
        '<b>T+1W → T+4W 延续线</b>：验证机构资金是否在财报后持续调仓（PEAD 效应）。'
      ]
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.roulette || { rounds: 0, wins: 0, eloDelta: 0 };
    var kpis = [
      { l: '真实财报事件池', v: state.events.length + ' 宗', s: '含完整 T-2W~T+4W 路径' },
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
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('desk-updown-change', renderRound);
    window.addEventListener('wbgame-account-change', renderStats);

    Promise.all([
      WBGame.fetchToolsJSON('ovdv/data/ovdv_snapshot.json'),
      WBGame.fetchToolsJSON('ern/data/ern_US.json'),
      WBGame.fetchToolsJSON('ern/data/ern_HK.json'),
      WBGame.fetchToolsJSON('si/data/si_snapshot.json').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      var ov = res[0], eUS = res[1], eHK = res[2], siMap = {};
      (res[3].items || []).forEach(function (x) { siMap[x.c] = x.si_pct; });
      var ernMap = {};
      Object.keys(eUS).forEach(function (k) { ernMap[k] = eUS[k]; });
      Object.keys(eHK).forEach(function (k) { ernMap[k] = eHK[k]; });

      var evs = [];
      (ov.items || []).forEach(function (it) {
        var rows = (ernMap[it.c] || []).filter(function (r) {
          return r && typeof r.r1w === 'number' && Array.isArray(r.path) && r.path.length === 7 && r.path.every(function (v) { return typeof v === 'number' && isFinite(v); });
        });
        if (rows.length < 4 || !it.iv) return;
        var histAvg = rows.reduce(function (a, b) { return a + Math.abs(b.r1w); }, 0) / rows.length;
        var nm = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n;
        rows.slice(-4).forEach(function (r) {
          evs.push({
            c: it.c, n: nm, m: it.m, s: it.s, iv: it.iv, iv_p5y: it.iv_p5y || 50,
            si: siMap[it.c] !== undefined ? siMap[it.c] : null,
            histAvg: histAvg, p: r.p, d: r.d, r1w: r.r1w, r1m: r.r1m, pre1w: r.pre1w || 0, yoy: r.yoy, sue: r.sue, path: r.path
          });
        });
      });
      state.events = evs;
      document.getElementById('asof').textContent = evs.length + ' 宗真实财报样本';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
