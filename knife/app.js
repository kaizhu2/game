(function () {
  'use strict';

  var PRE = 52, FWD = 52;
  var state = { meta: null, prices: null, pes: null, rvMap: {}, siMap: {}, nDates: 0, mkt: 'ALL', pool: [], round: null, revealed: false, survive: 0, caught: 0, trapBait: 0 };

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
  function fmtSgn(v) { return (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function buildPool() {
    var D = state.nDates, out = [];
    state.meta.items.forEach(function (it) {
      if (it.m === 'IDX') return;
      var off = it.i * D;
      for (var t0 = PRE; t0 < D - FWD - 2; t0 += 12) {
        var pT0 = state.prices[off + t0];
        var pEnd = state.prices[off + t0 + FWD];
        if (!(pT0 > 0 && pEnd > 0)) continue;
        var peak = 0, ok = true;
        for (var j = t0 - PRE; j <= t0; j++) {
          var v = state.prices[off + j];
          if (!(v > 0)) { ok = false; break; }
          if (v > peak) peak = v;
        }
        if (!ok || peak <= 0) continue;
        var dd = (pT0 / peak - 1) * 100;
        if (dd <= -40 && dd >= -90) {
          out.push({ it: it, t0: t0, dd: dd, peak: peak });
          break; // 1 canonical crash per stock to keep variety high
        }
      }
    });
    state.pool = out;
  }

  function pickRound() {
    var cands = state.pool.filter(function (x) { return state.mkt === 'ALL' || x.it.m === state.mkt; });
    if (!cands.length) return;
    var pick = cands[Math.floor(Math.random() * cands.length)];
    var D = state.nDates, off = pick.it.i * D, t0 = pick.t0;
    var raw = [];
    for (var j = t0 - PRE; j <= t0 + FWD; j++) raw.push(state.prices[off + j]);
    var pStart = raw[0], pT0 = raw[PRE], pEnd = raw[PRE + FWD];
    var norm = raw.map(function (v) { return +(v / pick.peak * 100).toFixed(2); }); // Peak = 100
    var peT0 = state.pes ? state.pes[off + t0] : NaN;
    var pePre = state.pes ? state.pes[off + t0 - 26] : NaN;
    if (!(peT0 > 0 && peT0 < 300)) peT0 = null;
    if (!(pePre > 0 && pePre < 300)) pePre = null;
    var rv = state.rvMap[pick.it.c] || {};
    var si = state.siMap[pick.it.c] || {};
    var ma20 = WBCoach.sma(norm, 20);
    var rsi14 = WBCoach.rsi(raw.slice(0, PRE + 1), 14);

    state.round = {
      it: pick.it, t0: t0, dd: pick.dd,
      dt0: state.meta.dates[t0 - PRE], dtT0: state.meta.dates[t0], dtEnd: state.meta.dates[t0 + FWD],
      norm: norm, ma20: ma20, rsi14: rsi14,
      peT0: peT0, peChg: (peT0 && pePre) ? ((peT0 / pePre - 1) * 100) : null,
      pb: rv.pb, roe: rv.roe, fcf_y: rv.fcf_y, rev_g: rv.rev_g, si_pct: si.si_pct,
      fwd1y: (pEnd / pT0 - 1) * 100,
      t0Norm: norm[PRE]
    };
    state.revealed = false;
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('飞刀揭晓：' + r.it.sn + ' (' + r.it.c + ') · 暴跌 ' + r.dd.toFixed(1) + '% 后 1 年真实涨跌 ' + fmtSgn(r.fwd1y))
      : ('高点暴跌 ' + r.dd.toFixed(1) + '%！判断这是「黄金坑」还是「价值陷阱」？');

    var clues = [
      { l: '高点最大回撤', v: r.dd.toFixed(1) + '%', s: r.it.m + ' · ' + (r.it.s || '综合'), col: '#c8322b' },
      { l: '暴跌后静态 P/E', v: r.peT0 ? r.peT0.toFixed(1) + 'x' : '亏损/无PE', s: r.peChg !== null ? ('近半年 PE 变化 ' + fmtSgn(r.peChg)) : '估值压缩程度' },
      { l: 'ROE / FCF 现金流', v: (r.roe !== undefined && r.roe !== null ? r.roe.toFixed(1) + '%' : '—'), s: 'FCF Yield ' + (r.fcf_y !== undefined && r.fcf_y !== null ? r.fcf_y.toFixed(1) + '%' : '—') },
      { l: '营收增速 (基本面)', v: (r.rev_g !== undefined && r.rev_g !== null ? fmtSgn(r.rev_g) : '—'), s: (r.rev_g < 0 ? '⚠ 营收负增长警惕陷阱' : '成长韧性指标') },
      { l: '14W RSI 超卖指标', v: r.rsi14 !== null ? r.rsi14.toFixed(1) : '—', s: r.rsi14 < 30 ? '进入深度超卖区' : '仍有下跌惯性' },
      { l: '空头占比 (SI%)', v: (r.si_pct !== undefined && r.si_pct !== null ? r.si_pct.toFixed(1) + '%' : '—'), s: 'P/B ' + (r.pb ? r.pb.toFixed(2) + 'x' : '—') }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var xLbls = [];
    for (var i = 0; i <= PRE; i++) xLbls.push(state.revealed ? state.meta.dates[r.t0 - PRE + i].slice(2) : ('W' + (i + 1)));
    for (var f = 1; f <= FWD; f++) xLbls.push(state.revealed ? state.meta.dates[r.t0 + f].slice(2) : ('+' + f + 'W'));

    var preData = r.norm.slice(0, PRE + 1).concat(new Array(FWD).fill(null));
    var series = [{
      name: '暴跌前 1 年走势 (高点=100)', type: 'line', data: preData, showSymbol: false,
      lineStyle: { width: 2.6, color: dark ? '#f8fafc' : '#0f172a' }, itemStyle: { color: dark ? '#f8fafc' : '#0f172a' },
      markLine: {
        silent: true, symbol: 'none',
        data: [
          { xAxis: PRE, lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.6 }, label: { formatter: '接飞刀决策点 T0', color: '#3b82f6', fontSize: 10.5 } },
          { yAxis: 100, lineStyle: { type: 'dotted', color: '#94a3b8' }, label: { formatter: '前高 100', fontSize: 10 } }
        ].concat(state.revealed ? [
          { yAxis: r.t0Norm, lineStyle: { type: 'dotted', color: '#d97706', width: 1.4 }, label: { formatter: '抄底成本线 ' + r.t0Norm, color: '#d97706', fontSize: 10 } }
        ] : [])
      }
    }];
    if (state.revealed) {
      var fCol = r.fwd1y >= 0 ? ud.up : ud.dn;
      series.push({ name: '未来 1 年真实走势 (' + fmtSgn(r.fwd1y) + ')', type: 'line', data: new Array(PRE).fill(null).concat(r.norm.slice(PRE)), showSymbol: false, lineStyle: { width: 3.2, color: fCol }, itemStyle: { color: fCol }, areaStyle: { color: r.fwd1y >= 0 ? 'rgba(18,135,74,0.12)' : 'rgba(200,50,43,0.12)' } });
      series.push({ name: 'MA20 反转确认线', type: 'line', data: r.ma20, showSymbol: false, lineStyle: { width: 1.8, type: 'dashed', color: '#6366f1' }, itemStyle: { color: '#6366f1' } });
    }

    var ch = getChart('chartKnife');
    if (ch) {
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 20, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: '前高=100', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: series
      }, true);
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
      else if (r.peT0 && r.peT0 < 15) state.trapBait++;
    }
    var win = dir === 0 ? (Math.abs(r.fwd1y) < 12) : (pnl > 0);
    var score = dir === 0 ? 0.55 : (pnl > 20 ? 1 : (pnl > 0 ? 0.8 : (pnl > -15 ? 0.2 : 0)));
    var eloRes = WBGame.recordResult({ gameId: 'knife', win: win, score: score, pnl: pnl });
    var isGoldPit = r.fwd1y > 15;
    var isTrap = r.fwd1y < -15;

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 排雷/抄底成功！' : '🩸 空手接白刃受伤！') + ' ' + r.it.sn + ' (' + r.it.c + ') 未来 1 年 ' + fmtSgn(r.fwd1y),
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      desCode: r.it.c,
      summary: '该案例为 <b>' + (isGoldPit ? '真黄金坑（1Y 大涨 ' + fmtSgn(r.fwd1y) + '）' : (isTrap ? '典型价值陷阱（1Y 继续暴跌 ' + fmtSgn(r.fwd1y) + '）' : '底部横盘磨底（1Y ' + fmtSgn(r.fwd1y) + '）')) + '</b>。暴跌前高至 ' + r.dtT0 + ' 回撤 ' + r.dd.toFixed(1) + '%。',
      logic: [
        '<b>排雷第一关（盈利与现金流）</b>：低静态 PE 往往是滞后陷阱，必须核验 <b>FCF 现金流收益率 (' + (r.fcf_y !== undefined && r.fcf_y !== null ? r.fcf_y.toFixed(1) + '%' : '缺失') + ')</b> 与 <b>营收增速 (' + (r.rev_g !== undefined && r.rev_g !== null ? fmtSgn(r.rev_g) : '缺失') + ')</b> 是否见底。',
        '<b>左侧 vs 右侧确认</b>：在股价重新站上 <b>紫色 MA20 均线</b> 且均线走平之前，暴跌中的第一次反弹大概率是死猫跳；稳健买方宁可右侧多付 10% 成本换取趋势确认。',
        '<b>拥挤度校验</b>：空头占比高说明机构仍在定价基本面恶化，除非出现强劲业绩反转触发逼空，否则勿轻易接刀。'
      ],
      indicators: [
        '<b>紫色 MA20 反转确认线</b>：观察 T0 后股价是否有效突破并回踩站稳 MA20。',
        '<b>橙色抄底成本线 (' + r.t0Norm + ')</b>：直观对照后续 1 年水下煎熬时间与最终盈亏空间。',
        '<b>14W RSI (' + (r.rsi14 || '—') + ')</b>：RSI 低于 30 仅代表超卖，需要底背离（股价新低而 RSI 抬升）才构成买点。'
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
      { l: '腰斩真实案例池', v: state.pool.length + ' 股', s: '均经历 >40% 暴跌' },
      { l: '接飞刀累计战绩', v: g.rounds + ' 局', s: '判断胜率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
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
      WBGame.fetchToolsJSON('hs/data/hs_meta.json'),
      WBGame.fetchToolsBin('hs/data/hs_prices.bin'),
      WBGame.fetchToolsBin('hs/data/hs_pe.bin').catch(function () { return null; }),
      WBGame.fetchToolsJSON('rv/data/rv_snapshot.json').catch(function () { return { items: [] }; }),
      WBGame.fetchToolsJSON('si/data/si_snapshot.json').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      state.meta = res[0];
      state.prices = new Float32Array(res[1]);
      state.pes = res[2] ? new Float32Array(res[2]) : null;
      state.nDates = state.meta.dates.length;
      state.meta.items.forEach(function (it) { it.sn = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n; });
      (res[3].items || []).forEach(function (x) { state.rvMap[x.c] = x; });
      (res[4].items || []).forEach(function (x) { state.siMap[x.c] = x; });
      buildPool();
      document.getElementById('asof').textContent = '已筛选 ' + state.pool.length + ' 宗真实腰斩案例';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
