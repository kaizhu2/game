(function () {
  'use strict';

  var FAC_NAMES = {
    growth: '高成长', size: '小盘股', liquidity: '高流动性', momentum: '强动量',
    revisions: '预期上修', multifactor: '多因子综合', fcf_yield: '高自由现金流',
    quality: '高质量 ROE', low_vol: '低波动防御', value: '低估值价值',
    short_int: '低空头拥挤', dividends: '高股息红利', surprise: '业绩超预期'
  };
  var FAC_CLUSTER = {
    growth: '进攻成长', momentum: '进攻成长', revisions: '基本面催化', surprise: '基本面催化',
    quality: '质量现金流', fcf_yield: '质量现金流', multifactor: '均衡综合',
    value: '价值防御', dividends: '价值防御', low_vol: '价值防御',
    size: '弹性筹码', liquidity: '弹性筹码', short_int: '弹性筹码'
  };
  var PRE = 13, FWD = 13;
  var state = { data: {}, mkt: 'US', round: null, picked: [], revealed: false };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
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
  function fmtSgn(v) { return (v >= 0 ? '+' : '') + v.toFixed(2) + '%'; }

  function getWeights(n) {
    if (n === 1) return [1.0];
    if (n === 2) return [0.5, 0.5];
    return [0.5, 0.3, 0.2];
  }

  function pickRound() {
    var d = state.data[state.mkt];
    if (!d) return;
    var dates = d.dates;
    var facs = d.sectors.ALL.factors;
    var keys = Object.keys(facs).filter(function (k) { return facs[k] && Array.isArray(facs[k].nav_q) && facs[k].nav_q[0] && facs[k].nav_q[0].length === dates.length; });
    var t0 = PRE + 5 + Math.floor(Math.random() * Math.max(1, dates.length - PRE - FWD - 10));
    var ewNav = facs[keys[0]].nav_ew;
    var ewPre = (ewNav[t0] / ewNav[t0 - PRE] - 1) * 100;
    var ewFwd = (ewNav[t0 + FWD] / ewNav[t0] - 1) * 100;

    var fList = keys.map(function (k) {
      var q1 = facs[k].nav_q[0];
      var preR = (q1[t0] / q1[t0 - PRE] - 1) * 100;
      var fwdR = (q1[t0 + FWD] / q1[t0] - 1) * 100;
      return {
        k: k, name: FAC_NAMES[k] || k,
        cluster: FAC_CLUSTER[k] || '均衡',
        preTot: preR, preAct: preR - ewPre,
        fwdTot: fwdR, fwdAct: fwdR - ewFwd,
        q1: q1
      };
    });
    fList.sort(function (a, b) { return b.preAct - a.preAct; });
    state.round = { mkt: state.mkt, t0: t0, dates: dates, dtT0: dates[t0], dtEnd: dates[t0 + FWD], ewNav: ewNav, ewPre: ewPre, ewFwd: ewFwd, fList: fList };
    state.picked = [];
    state.revealed = false;
    document.getElementById('chartRes').style.display = 'none';
    document.getElementById('coachBox').style.display = 'none';
    render();
  }

  function toggleFac(k) {
    if (state.revealed) return;
    var i = state.picked.indexOf(k);
    if (i >= 0) state.picked.splice(i, 1);
    else if (state.picked.length < 3) state.picked.push(k);
    renderPicker();
  }

  function renderPicker() {
    var r = state.round;
    if (!r) return;
    var ws = getWeights(state.picked.length);
    document.getElementById('facPicker').innerHTML = r.fList.map(function (f) {
      var idx = state.picked.indexOf(f.k);
      var on = idx >= 0;
      var wTxt = on ? (' (' + Math.round(ws[idx] * 100) + '%)') : '';
      return '<button type="button" class="pill' + (on ? ' on' : '') + '" data-k="' + f.k + '">' + f.name + wTxt + '</button>';
    }).join('');
    document.getElementById('facPicker').querySelectorAll('.pill').forEach(function (b) {
      b.onclick = function () { toggleFac(b.getAttribute('data-k')); };
    });
    document.getElementById('allocSummary').textContent = state.picked.length
      ? ('已选 ' + state.picked.length + '/3：' + state.picked.map(function (k, i) { return (FAC_NAMES[k] || k) + ' ' + Math.round(ws[i] * 100) + '%'; }).join(' + '))
      : '请选择 1–3 个风格因子';
    document.getElementById('btnConfirm').disabled = state.revealed || state.picked.length === 0;
  }

  function submitDraft() {
    if (state.revealed || !state.round || !state.picked.length) return;
    state.revealed = true;
    var r = state.round;
    var ws = getWeights(state.picked.length);
    var mapF = {};
    r.fList.forEach(function (f) { mapF[f.k] = f; });

    var myCurve = [100], ewCurve = [100], bestF = r.fList.slice().sort(function (a, b) { return b.fwdTot - a.fwdTot; })[0];
    var bestCurve = [100];
    for (var s = 1; s <= FWD; s++) {
      var pVal = 0;
      state.picked.forEach(function (k, i) {
        var q1 = mapF[k].q1;
        pVal += ws[i] * (q1[r.t0 + s] / q1[r.t0] * 100);
      });
      myCurve.push(+pVal.toFixed(2));
      ewCurve.push(+(r.ewNav[r.t0 + s] / r.ewNav[r.t0] * 100).toFixed(2));
      bestCurve.push(+(bestF.q1[r.t0 + s] / bestF.q1[r.t0] * 100).toFixed(2));
    }
    var myTot = myCurve[FWD] - 100;
    var alpha = myTot - r.ewFwd;
    var win = alpha > 0;
    var score = alpha > 3 ? 1 : (alpha > 0 ? 0.78 : (alpha > -2 ? 0.35 : 0.1));

    var clusters = {};
    state.picked.forEach(function (k) { clusters[FAC_CLUSTER[k] || '均衡'] = true; });
    var nClus = Object.keys(clusters).length;
    var diversified = state.picked.length >= 2 && nClus >= 2;

    var eloRes = WBGame.recordResult({
      gameId: 'draft', win: win, score: score, pnl: alpha,
      skills: ['fund_evt', 'risk'],
      processGood: win || diversified
    });

    var hotPre = r.fList[0], coldPre = r.fList[r.fList.length - 1];
    var reversed = hotPre.fwdAct < -1.5;

    state.lastResult = { myTot: myTot, myCurve: myCurve, ewCurve: ewCurve, bestF: bestF, bestCurve: bestCurve };
    document.getElementById('chartRes').style.display = 'block';
    renderResultChart();

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: (win ? '🏆 风格轮动跑赢基准！' : '📉 风格切换踩空！') + ' 你的组合 ' + fmtSgn(myTot) + ' vs 等权基准 ' + fmtSgn(r.ewFwd) + '（超额 ' + fmtSgn(alpha) + '）',
      eloDelta: eloRes.delta,
      eloNow: eloRes.elo,
      tierName: eloRes.tier.name,
      summary: '真实窗口为 ' + r.mkt + ' 市场 ' + r.dtT0 + ' → ' + r.dtEnd + '。当季冠军风格为 <b>' + bestF.name + '（总收益 ' + fmtSgn(bestF.fwdTot) + '，超额 ' + fmtSgn(bestF.fwdAct) + '）</b>。',
      logic: [
        '<b>拥挤反转 vs 风格延续</b>：前 3M 冠军「' + hotPre.name + '」（前期超额 ' + fmtSgn(hotPre.preAct) + '）下一季录得超额 <b>' + fmtSgn(hotPre.fwdAct) + '</b>（' + (reversed ? '发生典型高拥挤反转！' : '延续了风格动量') + '）；前 3M 垫底「' + coldPre.name + '」（' + fmtSgn(coldPre.preAct) + '）下一季超额 <b>' + fmtSgn(coldPre.fwdAct) + '</b>。',
        '<b>阵型分散度体检</b>：你的选秀覆盖了 <b>' + nClus + ' 个风格簇</b>（' + Object.keys(clusters).join(' + ') + '）——' + (diversified ? '跨风格哑铃搭配有效对冲了单一风格暴跌风险。' : '风格暴露较集中，一旦宏观利率/风险偏好切换极易大幅跑输基准。')
      ],
      indicators: [
        '<b>橙色实线 vs 蓝色等权基准</b>：直观检验组合是否贡献稳定正向风格 Alpha。',
        '<b>绿色点线（当季冠军因子）</b>：对照市场真实最强主线，积累宏观周期与风格切换体感。'
      ],
      empirical: WBCoach.EMPIRICAL.draft_factor,
      showBase60: false
    });

    renderPicker();
    renderStats();
    document.getElementById('btnNext').style.display = 'inline-block';
  }

  function renderResultChart() {
    var r = state.round, res = state.lastResult;
    if (!r || !res || !state.revealed) return;
    var dark = isDark(), ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var chR = getChart('chartRes');
    if (!chR) return;
    var xF = [];
    for (var i = 0; i <= FWD; i++) xF.push(r.dates[r.t0 + i].slice(2));
    chR.setOption({
      backgroundColor: 'transparent',
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      tooltip: { trigger: 'axis' },
      grid: { left: 50, right: 20, top: 38, bottom: 28 },
      xAxis: { type: 'category', data: xF, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', scale: true, name: 'T0=100', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
      series: [
        { name: '你的选秀组合 (' + fmtSgn(res.myTot) + ')', type: 'line', data: res.myCurve, showSymbol: false, lineStyle: { width: 3.2, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } },
        { name: '全市场等权基准 (' + fmtSgn(r.ewFwd) + ')', type: 'line', data: res.ewCurve, showSymbol: false, lineStyle: { width: 2.2, type: 'dashed', color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } },
        { name: '当季冠军: ' + res.bestF.name + ' (' + fmtSgn(res.bestF.fwdTot) + ')', type: 'line', data: res.bestCurve, showSymbol: false, lineStyle: { width: 1.8, type: 'dotted', color: '#12874a' }, itemStyle: { color: '#12874a' } }
      ]
    }, true);
  }

  function render() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    document.getElementById('roundTitle').textContent = state.revealed
      ? ('选秀揭晓：' + r.mkt + ' 市场 ' + r.dtT0 + ' → ' + r.dtEnd + ' 季度风格轮动结果')
      : ('匿名历史季度 [' + r.mkt + '] · 观察前 3 个月 13 风格超额分化，排兵布阵！');

    var chP = getChart('chartPre');
    if (chP) {
      chP.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 10, right: 48, top: 10, bottom: 24, containLabel: true },
        xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'category', data: r.fList.slice().reverse().map(function (f) { return f.name; }), axisLabel: { color: ink, fontSize: 11 } },
        series: [{
          name: '前 3M 超额收益', type: 'bar', barMaxWidth: 16,
          data: r.fList.slice().reverse().map(function (f) {
            return { value: +f.preAct.toFixed(2), itemStyle: { color: f.preAct >= 0 ? ud.up : ud.dn, borderRadius: 3 } };
          }),
          label: { show: true, position: 'right', fontSize: 10, color: ink, formatter: function (p) { return fmtSgn(p.value); } }
        }]
      }, true);
    }
    renderPicker();
    renderStats();
    if (state.revealed) renderResultChart();
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.draft || { rounds: 0, wins: 0, eloDelta: 0 };
    var kpis = [
      { l: '当前选秀市场', v: state.mkt, s: '13 大机构 PIT 风格因子' },
      { l: '选秀累计战绩', v: g.rounds + ' 季', s: '跑赢基准率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站 ELO ' + acc.elo, col: g.eloDelta >= 0 ? '#12874a' : '#c8322b' },
      { l: '当前段位', v: WBGame.getTier(acc.elo).icon + ' ' + WBGame.getTier(acc.elo).name, s: '连胜 ' + acc.streak + ' 场' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function loadMkt(m) {
    state.mkt = m;
    if (state.data[m]) { pickRound(); return; }
    WBGame.fetchToolsJSON('ftw/data/ftw_' + m + '.json').then(function (d) {
      state.data[m] = d;
      document.getElementById('asof').textContent = '真实 5Y PIT 因子 · 截至 ' + d.asof_date;
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  function init() {
    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        loadMkt(b.getAttribute('data-m'));
      };
    });
    document.getElementById('btnConfirm').onclick = submitDraft;
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', render);
    window.addEventListener('desk-updown-change', render);
    loadMkt('US');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
