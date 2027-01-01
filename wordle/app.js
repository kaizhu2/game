(function () {
  'use strict';

  var MAX_TRIES = 6;
  var state = { pool: [], byCode: {}, dailyStocks: {}, target: null, guesses: [], done: false, ind: { ma: true, boll: true, amt: true, macd: true, rsi: false } };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    var ch = echarts.getInstanceByDom(el) || echarts.init(el);
    WBCoach.registerChart(ch);
    return ch;
  }
  function fmt(v, d) { return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(d === undefined ? 1 : d); }
  function fmtSgn(v) { return (v === null || v === undefined || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }

  function pickRound() {
    if (!state.pool.length) return;
    state.target = state.pool[Math.floor(Math.random() * state.pool.length)];
    state.guesses = [];
    state.done = false;
    document.getElementById('guessInp').value = '';
    document.getElementById('guessInp').disabled = false;
    document.getElementById('coachBox').style.display = 'none';
    render();
  }

  function submitGuess(code) {
    if (state.done || !state.target) return;
    var g = state.byCode[code];
    if (!g || state.guesses.some(function (x) { return x.c === g.c; })) return;
    state.guesses.push(g);
    if (g.c === state.target.c) finish(true);
    else if (state.guesses.length >= MAX_TRIES) finish(false);
    else render();
  }

  function finish(win) {
    state.done = true;
    document.getElementById('guessInp').disabled = true;
    var t = state.target, tries = state.guesses.length;
    var score = win ? Math.max(0.6, 1 - (tries - 1) * 0.08) : 0.1;
    var eloRes = WBGame.recordResult({
      gameId: 'wordle', win: win, score: score, pnl: win ? (7 - tries) * 10 : -15,
      skills: ['fund_evt'],
      processGood: win
    });

    // Analyze latest 250D technical regime so player learns both fundamental fingerprint & current chart character!
    var st = state.dailyStocks[t.c];
    var setupNow = null;
    if (st && st.c.length >= 80) {
      var n = Math.min(250, st.c.length), s0 = st.c.length - n;
      var ohlc = [], vols = [];
      for (var j = s0; j < st.c.length; j++) {
        ohlc.push([st.o[j], st.c[j], st.l[j], st.h[j]]);
        vols.push(st.v[j] || 0);
      }
      setupNow = WBCoach.analyzeSetup(ohlc, vols, ohlc.length - 1, undefined, { market: t.m });
    }

    var moatDesc = (t.roe >= 20 && t.gm >= 50) ? '典型高 ROE + 高毛利宽护城河龙头'
      : (t.dy >= 4 ? '高股息现金牛 / 防御价值型标的'
      : (t.rev_g >= 20 ? '高营收增速成长扩张型龙头' : '周期/均衡型核心权重股'));

    WBCoach.renderCoach('coachBox', {
      win: win,
      setup: setupNow,
      verdict: (win ? ('🕵️ 破案成功！第 ' + tries + ' 步锁定真相：') : '❌ 悬案未破！正确答案：') + t.sn + ' (' + t.c + ')',
      eloDelta: eloRes.delta, eloNow: eloRes.elo, tierName: eloRes.tier.name, desCode: t.c,
      summary: '<b>' + t.sn + ' (' + t.c + ')</b> 属于 ' + t.m + '「' + t.s + '」板块，市值 $' + fmt(t.mc, 0) + 'B，5Y 累计涨跌 <b>' + fmtSgn(t.r5y) + '</b>，5Y 最大回撤 ' + fmt(t.mdd, 1) + '%（' + moatDesc + '）。',
      logic: [
        '<b>财务指纹拆解</b>：ROE ' + fmt(t.roe, 1) + '%、毛利率 ' + fmt(t.gm, 1) + '%、营收增速 ' + fmtSgn(t.rev_g) + '、P/E ' + fmt(t.pe, 1) + 'x、股息率 ' + fmt(t.dy, 2) + '%——结合行业属性可迅速定位其在三地龙头中的独特坐标。',
        '<b>近 250 日 K 线股性对照</b>：' + (setupNow ? ('当前最新日 K 处于「' + setupNow.trendLabel + ' / ' + setupNow.macdCross + '」，Wilder RSI=' + fmt(setupNow.rsi0, 1) + '，20D 年化波动率 ' + fmt(setupNow.rv20, 0) + '%。') : '对照下方真实日 K 与均线结构，建立基本面与图表股性的联动记忆。')
      ],
      empirical: WBCoach.EMPIRICAL.wordle_fp,
      showBase60: false
    });
    render();
  }

  function render() {
    var t = state.target;
    if (!t) return;
    var dark = isDark(), ink = dark ? '#cbd5e1' : '#334155', split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var unlocked = state.done ? 6 : Math.min(6, 3 + state.guesses.length);

    document.getElementById('roundTitle').textContent = state.done
      ? ('案件揭晓：' + t.sn + ' (' + t.c + ') · 近 250 交易日日 K 蜡烛图与实时指标诊断')
      : ('财务破案：已解锁 ' + unlocked + ' / 6 条线索 · 剩余 ' + (MAX_TRIES - state.guesses.length) + ' 次机会');

    var allClues = [
      { l: '线索 1 · 市场与行业', v: t.m + ' · ' + (t.s || '综合'), s: '核心所属板块' },
      { l: '线索 2 · 5Y 最大回撤', v: fmt(t.mdd, 1) + '%', s: '5Y 日线弹性特征' },
      { l: '线索 3 · ROE 与估值', v: 'ROE ' + fmt(t.roe, 1) + '%', s: 'P/E ' + fmt(t.pe, 1) + 'x · P/B ' + fmt(t.pb, 1) + 'x' },
      { l: '线索 4 · 盈利与成长', v: '毛利率 ' + fmt(t.gm, 1) + '%', s: '营收增速 ' + fmtSgn(t.rev_g) },
      { l: '线索 5 · 市值与股息', v: '$' + fmt(t.mc, 0) + 'B 市值', s: '股息率 ' + fmt(t.dy, 2) + '% · FCF ' + fmt(t.fcf_y, 1) + '%' },
      { l: '线索 6 · 5Y 涨幅与前缀', v: '5Y ' + fmtSgn(t.r5y), s: '代码前缀: ' + t.c.slice(0, 2) + '***' }
    ];
    document.getElementById('clueGrid').innerHTML = allClues.map(function (c, i) {
      if (i >= unlocked) return '<div class="clue" style="opacity:.45"><div class="kl">' + c.l + '</div><div class="kv">🔒 猜错解锁</div><div class="ks">尚未解锁</div></div>';
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    document.getElementById('guessLog').innerHTML = state.guesses.map(function (g, i) {
      var ok = g.c === t.c;
      return '<span style="padding:4px 10px;border-radius:7px;font-size:12px;font-weight:700;background:' + (ok ? 'rgba(18,135,74,.14);color:#12874a' : 'rgba(200,50,43,.10);color:#c8322b') + '">#' + (i + 1) + ' ' + g.c + ' ' + g.sn + ' (' + (g.m === t.m ? '✓市场' : '✗市场') + ' · ' + (g.s === t.s ? '✓行业' : '✗行业') + ')</span>';
    }).join('');

    var ch = getChart('chartWordle');
    if (ch) {
      var st = state.dailyStocks[t.c];
      if (state.done && st && st.c.length >= 60) {
        var n = Math.min(250, st.c.length), s0 = st.c.length - n;
        var dts = [], ohlc = [], amts = [];
        for (var j = s0; j < st.c.length; j++) {
          dts.push(st.d[j].slice(2));
          ohlc.push([st.o[j], st.c[j], st.l[j], st.h[j]]);
          amts.push(Math.round(st.c[j] * (st.v[j] || 0)));
        }
        ch.setOption(WBCoach.buildCandleOption({
          dates: dts, ohlc: ohlc, amts: amts, ind: state.ind,
          yName: '复权价', zoomStart: 20
        }), true);
      } else {
        ch.setOption({
          backgroundColor: 'transparent',
          radar: {
            radius: '68%',
            indicator: [{ name: 'P/E 分位', max: 100 }, { name: 'P/B 分位', max: 100 }, { name: 'ROE 分位', max: 100 }, { name: '毛利率分位', max: 100 }, { name: '增速分位', max: 100 }, { name: '股息率分位', max: 100 }],
            axisName: { color: ink, fontSize: 11 }, splitLine: { lineStyle: { color: split } }, axisLine: { lineStyle: { color: split } }
          },
          series: [{ type: 'radar', data: [{ value: t.pct6, name: '神秘明星股财务指纹', lineStyle: { width: 2.5, color: '#6366f1' }, itemStyle: { color: '#6366f1' }, areaStyle: { color: 'rgba(99,102,241,0.22)' } }] }]
        }, true);
      }
    }

    document.getElementById('btnGiveUp').disabled = state.done;
    document.getElementById('btnNext').style.display = state.done ? 'inline-block' : 'none';
    renderStats();
  }

  function renderStats() {
    var acc = WBGame.loadAccount();
    var g = acc.byGame.wordle || { rounds: 0, wins: 0, eloDelta: 0 };
    var kpis = [
      { l: '明星蓝筹题库', v: state.pool.length + ' 只', s: '三地核心龙头 + 日 K 复盘' },
      { l: '破案局数', v: g.rounds + ' 局', s: '破案率 ' + (g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—') },
      { l: '本项 ELO 贡献', v: (g.eloDelta >= 0 ? '+' : '') + g.eloDelta, s: '全站 ELO ' + acc.elo, col: g.eloDelta >= 0 ? '#12874a' : '#c8322b' },
      { l: '当前段位', v: WBGame.getTier(acc.elo).icon + ' ' + WBGame.getTier(acc.elo).name, s: '连胜 ' + acc.streak + ' 场' }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function bindEvents() {
    var inp = document.getElementById('guessInp'), dd = document.getElementById('guessDd');
    inp.oninput = function () {
      var q = inp.value.trim().toLowerCase();
      if (!q) { dd.style.display = 'none'; return; }
      var hits = state.pool.filter(function (x) { return x.c.toLowerCase().indexOf(q) !== -1 || x.sn.toLowerCase().indexOf(q) !== -1; }).slice(0, 10);
      if (!hits.length) { dd.style.display = 'none'; return; }
      dd.innerHTML = hits.map(function (x) {
        return '<div class="dd-item" data-c="' + x.c + '" style="display:flex;gap:8px;padding:6px 9px;border-radius:6px;cursor:pointer;font-size:12px"><b style="color:var(--blue);min-width:74px">' + x.c + '</b><span>' + x.sn + '</span><span style="margin-left:auto;color:var(--ink3)">' + x.m + ' · ' + (x.s || '') + '</span></div>';
      }).join('');
      dd.style.display = 'block';
      dd.querySelectorAll('.dd-item').forEach(function (it) {
        it.onclick = function () { dd.style.display = 'none'; inp.value = ''; submitGuess(it.getAttribute('data-c')); };
      });
    };
    document.addEventListener('click', function (e) { if (e.target !== inp && !dd.contains(e.target)) dd.style.display = 'none'; });
    document.getElementById('btnGiveUp').onclick = function () { finish(false); };
    document.getElementById('btnNext').onclick = pickRound;
    window.addEventListener('desk-theme-change', render);
    window.addEventListener('desk-updown-change', render);
  }

  function init() {
    bindEvents();
    WBCoach.mountIndicatorBar('indBar', state.ind, render);
    Promise.all([
      WBGame.fetchAllDaily(),
      WBGame.fetchToolsJSON('rv/data/rv_snapshot.json')
    ]).then(function (res) {
      var daily = res[0], rv = res[1], rvMap = {};
      state.dailyStocks = daily.stocks || {};
      (rv.items || []).forEach(function (x) { rvMap[x.c] = x; });
      var raw = (daily.index.items || []).filter(function (it) { return !!rvMap[it.c]; });
      var cols = ['pe', 'pb', 'roe', 'gm', 'rev_g', 'dy'];
      var sorted6 = cols.map(function (k) {
        return raw.map(function (it) { var x = rvMap[it.c]; return k === 'pe' ? (x.pe_ntm || x.pe_ttm) : x[k]; }).filter(function (v) { return typeof v === 'number' && isFinite(v); }).sort(function (a, b) { return a - b; });
      });
      function pct(arr, v) {
        if (v === null || v === undefined || !isFinite(v) || !arr.length) return 50;
        var idx = arr.findIndex(function (x) { return x >= v; });
        return idx < 0 ? 100 : Math.round(idx / arr.length * 100);
      }
      raw.forEach(function (it) {
        var x = rvMap[it.c], pe = x.pe_ntm || x.pe_ttm || null;
        var rec = {
          c: it.c, m: it.m, s: it.s, sn: it.n, mc: x.mc, pe: pe, pb: x.pb, roe: x.roe, gm: x.gm, rev_g: x.rev_g, dy: x.dy, fcf_y: x.fcf_y,
          mdd: it.mdd_5y, r5y: it.r5y,
          pct6: [pct(sorted6[0], pe), pct(sorted6[1], x.pb), pct(sorted6[2], x.roe), pct(sorted6[3], x.gm), pct(sorted6[4], x.rev_g), pct(sorted6[5], x.dy)]
        };
        state.pool.push(rec);
        state.byCode[rec.c] = rec;
      });
      document.getElementById('asof').textContent = state.pool.length + ' 只明星蓝筹 · 日 K 档案库';
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
