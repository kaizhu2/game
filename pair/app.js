(function () {
  'use strict';

  var PRE = 26, FWD = 26;
  var state = { meta: null, prices: null, pes: null, rvMap: {}, siMap: {}, bySector: {}, nDates: 0, round: null, revealed: false, fundPicks: 0, momPicks: 0 };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmt(v, d) { return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(d === undefined ? 1 : d); }
  function fmtSgn(v) { return (v === null || v === undefined || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function pickRound() {
    var secs = Object.keys(state.bySector).filter(function (k) { return state.bySector[k].length >= 4; });
    if (!secs.length) return;
    var D = state.nDates;
    for (var attempt = 0; attempt < 200; attempt++) {
      var sk = secs[Math.floor(Math.random() * secs.length)];
      var list = state.bySector[sk];
      var i1 = Math.floor(Math.random() * list.length);
      var i2 = Math.floor(Math.random() * list.length);
      if (i1 === i2) continue;
      var a = list[i1], b = list[i2];
      var t0 = 52 + Math.floor(Math.random() * Math.max(1, D - 52 - FWD - 5));
      var oa = a.i * D, ob = b.i * D;
      var pa = [], pb = [], ok = true;
      for (var j = t0 - PRE; j <= t0 + FWD; j++) {
        var va = state.prices[oa + j], vb = state.prices[ob + j];
        if (!(va > 0 && vb > 0)) { ok = false; break; }
        pa.push(va); pb.push(vb);
      }
      if (!ok) continue;
      var r12a = state.prices[oa + t0 - 52] > 0 ? (pa[PRE] / state.prices[oa + t0 - 52] - 1) * 100 : (pa[PRE] / pa[0] - 1) * 100;
      var r12b = state.prices[ob + t0 - 52] > 0 ? (pb[PRE] / state.prices[ob + t0 - 52] - 1) * 100 : (pb[PRE] / pb[0] - 1) * 100;
      var fwda = (pa[PRE + FWD] / pa[PRE] - 1) * 100;
      var fwdb = (pb[PRE + FWD] / pb[PRE] - 1) * 100;
      if (Math.abs(fwda - fwdb) < 4) continue; // Ensure clear winner

      var rva = state.rvMap[a.c] || {}, rvb = state.rvMap[b.c] || {};
      var sia = state.siMap[a.c] || {}, sib = state.siMap[b.c] || {};
      var pea = state.pes && state.pes[oa + t0] > 0 && state.pes[oa + t0] < 300 ? state.pes[oa + t0] : rva.pe_ttm;
      var peb = state.pes && state.pes[ob + t0] > 0 && state.pes[ob + t0] < 300 ? state.pes[ob + t0] : rvb.pe_ttm;

      state.round = {
        sec: a.s, mkt: a.m, t0: t0, dtT0: state.meta.dates[t0], dtEnd: state.meta.dates[t0 + FWD],
        A: { it: a, pa: pa, norm: pa.map(function (v) { return +(v / pa[PRE] * 100).toFixed(2); }), r12: r12a, fwd: fwda, pe: pea, roe: rva.roe, rev_g: rva.rev_g, pb: rva.pb, si: sia.si_pct },
        B: { it: b, pa: pb, norm: pb.map(function (v) { return +(v / pb[PRE] * 100).toFixed(2); }), r12: r12b, fwd: fwdb, pe: peb, roe: rvb.roe, rev_g: rvb.rev_g, pb: rvb.pb, si: sib.si_pct }
      };
      state.revealed = false;
      renderRound();
      return;
    }
  }

  function renderCard(label, obj, color) {
    var title = state.revealed ? (label + '：' + obj.it.sn + ' (' + obj.it.c + ')') : ('匿名标的 ' + label + '（' + obj.it.m + ' · ' + obj.it.s + '）');
    return '<div class="clue" style="padding:14px 16px;border-top:3px solid ' + color + '">' +
      '<div style="font-size:15px;font-weight:800;margin-bottom:10px;color:' + color + '">' + title + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">' +
        '<div><div class="kl">当时 P/E</div><div class="kv">' + (obj.pe ? fmt(obj.pe, 1) + 'x' : '—') + '</div></div>' +
        '<div><div class="kl">ROE</div><div class="kv">' + fmt(obj.roe, 1) + '%</div></div>' +
        '<div><div class="kl">营收增速</div><div class="kv">' + fmtSgn(obj.rev_g) + '</div></div>' +
        '<div><div class="kl">前期 12M 动量</div><div class="kv">' + fmtSgn(obj.r12) + '</div></div>' +
        '<div><div class="kl">市净率 P/B</div><div class="kv">' + fmt(obj.pb, 2) + 'x</div></div>' +
        '<div><div class="kl">空头占比 SI%</div><div class="kv">' + fmt(obj.si, 1) + '%</div></div>' +
      '</div></div>';
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var dark = isDark(), ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('擂台揭晓：' + r.A.it.sn + ' (' + fmtSgn(r.A.fwd) + ') vs ' + r.B.it.sn + ' (' + fmtSgn(r.B.fwd) + ')')
      : ('同行业对决 [' + r.mkt + ' · ' + r.sec + ']：未来 6 个月谁跑赢谁？');

    document.getElementById('battleCards').innerHTML = renderCard('A', r.A, '#12874a') + renderCard('B', r.B, '#2b5f8a');

    var xLbls = [];
    for (var i = 0; i <= PRE; i++) xLbls.push(state.revealed ? state.meta.dates[r.t0 - PRE + i].slice(2) : ('T-' + (PRE - i) + 'W'));
    for (var f = 1; f <= FWD; f++) xLbls.push(state.revealed ? state.meta.dates[r.t0 + f].slice(2) : ('T+' + f + 'W'));

    var endIdx = state.revealed ? PRE + FWD + 1 : PRE + 1;
    var dA = r.A.norm.slice(0, endIdx).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var dB = r.B.norm.slice(0, endIdx).concat(state.revealed ? [] : new Array(FWD).fill(null));
    var spread = [];
    for (var k = 0; k < endIdx; k++) spread.push(+(r.A.norm[k] - r.B.norm[k]).toFixed(2));
    if (!state.revealed) for (var z = 0; z < FWD; z++) spread.push(null);

    var series = [
      { name: state.revealed ? ('A: ' + r.A.it.c) : '标的 A (T0=100)', type: 'line', data: dA, showSymbol: false, lineStyle: { width: 2.6, color: '#12874a' }, itemStyle: { color: '#12874a' },
        markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#f59e0b', width: 1.5 }, data: [{ xAxis: PRE, label: { formatter: '盲选时点 T0', color: '#f59e0b', fontSize: 10.5 } }] } },
      { name: state.revealed ? ('B: ' + r.B.it.c) : '标的 B (T0=100)', type: 'line', data: dB, showSymbol: false, lineStyle: { width: 2.6, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } }
    ];
    if (state.revealed) {
      series.push({ name: 'A−B 相对超额 (%)', type: 'bar', yAxisIndex: 1, data: spread, barMaxWidth: 8, itemStyle: { color: 'rgba(169,129,47,0.32)' } });
    }

    var ch = getChart('chartPair');
    if (ch) {
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 48, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: [
          { type: 'value', scale: true, name: 'T0=100', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
          { type: 'value', name: 'A-B 差值', axisLabel: { color: ink, fontSize: 10, formatter: '{value}%' }, splitLine: { show: false } }
        ],
        series: series
      }, true);
    }

    document.getElementById('btnPickA').disabled = state.revealed;
    document.getElementById('btnPickB').disabled = state.revealed;
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
    if (!state.revealed) document.getElementById('coachBox').style.display = 'none';
  }

  function submit(pick) {
    if (state.revealed || !state.round) return;
    var r = state.round;
    state.revealed = true;
    var spread6m = r.A.fwd - r.B.fwd;
    var winner = spread6m >= 0 ? 'A' : 'B';
    var win = pick === winner;
    var pnl = pick === 'A' ? spread6m : -spread6m;

    var chosen = pick === 'A' ? r.A : r.B, other = pick === 'A' ? r.B : r.A;
    if ((chosen.r12 || 0) > (other.r12 || 0)) state.momPicks++;
    if ((chosen.roe || 0) > (other.roe || 0)) state.fundPicks++;

    var score = win ? (Math.abs(spread6m) > 15 ? 1 : 0.85) : 0.1;
    var eloRes = WBGame.recordResult({ gameId: 'pair', win: win, score: score, pnl: pnl });
    var winObj = winner === 'A' ? r.A : r.B, losObj = winner === 'A' ? r.B : r.A;
    var momWon = (winObj.r12 || 0) > (losObj.r12 || 0);
    var qualWon = (winObj.roe || 0) > (losObj.roe || 0);

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '✅ 慧眼识珠！' : '❌ 选错马匹！') + ' 胜者 ' + winner + ' (' + winObj.it.sn + ') 6M 跑赢 ' + fmtSgn(Math.abs(spread6m)),
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      desCode: winObj.it.c,
      summary: '在 ' + r.dtT0 + ' → ' + r.dtEnd + ' 期间，<b>' + r.A.it.sn + '</b> 录得 ' + fmtSgn(r.A.fwd) + '，<b>' + r.B.it.sn + '</b> 录得 ' + fmtSgn(r.B.fwd) + '，相对超额 <b>' + fmtSgn(spread6m) + '</b>。',
      logic: [
        '<b>本局主导因子</b>：胜者兼具 ' + (momWon ? '更强前期 12M 动量（动量延续生效）' : '更低前期涨幅（超跌均值回归生效）') + ' 与 ' + (qualWon ? '更高 ROE 盈利质量' : '更低估值弹性') + '。',
        '<b>配对交易核心（剔除行业 Beta）</b>：同行业二选一天然对冲了宏观与板块 Beta，决定 6M 胜负的核心是「ROE 质量差 + 盈利增速差 + 相对估值性价比」。',
        '<b>警惕动量拥挤反转</b>：当两只同业股前期 12M 动量差超过 40% 且高估一方增速放缓时，容易发生剧烈剪刀差收敛。'
      ],
      indicators: [
        '<b>金色柱状 A−B 相对超额</b>：直接可视化多 A 空 B 组合的净 Alpha 演进轨迹。',
        '<b>T0 橙色竖线</b>：观察 T0 之前的相对趋势是在延续（动量）还是拐头（反转）。',
        '<b>交叉指标组合</b>：优先关注 <code>ROE / PE</code>（盈利收益率）更高的标的。'
      ]
    });

    renderRound();
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.pair || { rounds: 0, wins: 0, eloDelta: 0 };
    var styleTxt = (state.fundPicks + state.momPicks) < 2 ? '待样本积累' : (state.fundPicks >= state.momPicks ? '基本面质量派' : '趋势动量派');
    var kpis = [
      { l: '擂台总场次', v: g.rounds + ' 场', s: '同行业配对胜率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站 ELO ' + acc.elo, col: g.eloDelta >= 0 ? '#12874a' : '#c8322b' },
      { l: '你的选股流派', v: styleTxt, s: '高ROE选择 ' + state.fundPicks + ' · 强动量选择 ' + state.momPicks },
      { l: '当前段位', v: WBGame.getTier(acc.elo).icon + ' ' + WBGame.getTier(acc.elo).name, s: '连胜 ' + acc.streak + ' 场' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function init() {
    document.getElementById('btnPickA').onclick = function () { submit('A'); };
    document.getElementById('btnPickB').onclick = function () { submit('B'); };
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', renderRound);
    window.addEventListener('wbgame-account-change', renderStats);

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
      (res[3].items || []).forEach(function (x) { state.rvMap[x.c] = x; });
      (res[4].items || []).forEach(function (x) { state.siMap[x.c] = x; });
      state.meta.items.forEach(function (it) {
        if (it.m === 'IDX' || !it.s) return;
        it.sn = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n;
        var k = it.m + '|' + it.s;
        (state.bySector[k] = state.bySector[k] || []).push(it);
      });
      document.getElementById('asof').textContent = Object.keys(state.bySector).length + ' 个同业分组 · 5Y 真行情';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
