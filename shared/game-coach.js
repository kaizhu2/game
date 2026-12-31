(function () {
  'use strict';

  function sma(arr, n) {
    return arr.map(function (_, i) {
      if (i < n - 1) return null;
      var s = 0, cnt = 0;
      for (var j = i - n + 1; j <= i; j++) {
        if (arr[j] !== null && arr[j] !== undefined && isFinite(arr[j])) { s += arr[j]; cnt++; }
      }
      return cnt === n ? +(s / n).toFixed(2) : null;
    });
  }

  function bollinger(arr, n, mult) {
    n = n || 20;
    mult = mult || 2;
    var mid = [], up = [], dn = [];
    for (var i = 0; i < arr.length; i++) {
      if (i < n - 1) { mid.push(null); up.push(null); dn.push(null); continue; }
      var slice = [];
      for (var j = i - n + 1; j <= i; j++) {
        if (arr[j] !== null && isFinite(arr[j])) slice.push(arr[j]);
      }
      if (slice.length < n) { mid.push(null); up.push(null); dn.push(null); continue; }
      var m = slice.reduce(function (a, b) { return a + b; }, 0) / n;
      var sd = Math.sqrt(slice.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / n);
      mid.push(+m.toFixed(2));
      up.push(+(m + mult * sd).toFixed(2));
      dn.push(+(m - mult * sd).toFixed(2));
    }
    return { mid: mid, up: up, dn: dn };
  }

  function rsi(arr, period) {
    period = period || 14;
    if (arr.length <= period) return null;
    var gains = 0, losses = 0;
    for (var i = arr.length - period; i < arr.length; i++) {
      var d = arr[i] - arr[i - 1];
      if (d > 0) gains += d; else losses -= d;
    }
    if (losses < 1e-9) return 100;
    var rs = (gains / period) / (losses / period);
    return +(100 - 100 / (1 + rs)).toFixed(1);
  }

  function volRatio(vols, endIdx) {
    if (!vols || endIdx < 20) return null;
    var s5 = 0, s20 = 0;
    for (var i = endIdx - 4; i <= endIdx; i++) s5 += (vols[i] || 0);
    for (var j = endIdx - 19; j <= endIdx; j++) s20 += (vols[j] || 0);
    var m20 = s20 / 20;
    return m20 > 0 ? +((s5 / 5) / m20).toFixed(2) : null;
  }

  // Build institutional 2-panel Daily Candlestick + Volume + Auxiliary Indicators ECharts option
  // ECharts candlestick data order: [open, close, low, high]
  function buildCandleOption(cfg) {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    var up = mode === 'cn' ? '#c8322b' : '#12874a';
    var dn = mode === 'cn' ? '#1f8a5f' : '#c8362b';
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';

    var dates = cfg.dates || [];
    var ohlc = cfg.ohlc || []; // array of [o, c, l, h] or null
    var vols = cfg.vols || [];
    var volData = vols.map(function (v, i) {
      var bar = ohlc[i];
      if (!bar || v === null || v === undefined) return { value: null };
      var isUp = bar[1] >= bar[0];
      return { value: v, itemStyle: { color: isUp ? up : dn, opacity: 0.55 } };
    });

    var series = [
      {
        name: cfg.candleName || '日 K 线',
        type: 'candlestick',
        data: ohlc,
        xAxisIndex: 0,
        yAxisIndex: 0,
        itemStyle: { color: up, color0: dn, borderColor: up, borderColor0: dn },
        markLine: cfg.markLines && cfg.markLines.length ? { silent: true, symbol: 'none', data: cfg.markLines } : undefined,
        markPoint: cfg.markPoints && cfg.markPoints.length ? { symbolSize: 34, label: { fontSize: 10 }, data: cfg.markPoints } : undefined
      },
      {
        name: '成交量',
        type: 'bar',
        data: volData,
        xAxisIndex: 1,
        yAxisIndex: 1,
        barMaxWidth: 8
      }
    ];

    (cfg.overlays || []).forEach(function (ov) {
      series.push({
        name: ov.name,
        type: 'line',
        data: ov.data,
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        smooth: 0.08,
        lineStyle: { width: ov.width || 1.5, type: ov.type || 'solid', color: ov.color },
        itemStyle: { color: ov.color }
      });
    });

    return {
      backgroundColor: 'transparent',
      legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 11 } },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        formatter: function (ps) {
          if (!ps || !ps.length) return '';
          var idx = ps[0].dataIndex;
          var dt = dates[idx] || '';
          var b = ohlc[idx];
          if (!b) return '<b>' + dt + '</b>';
          var chg = b[0] > 0 ? ((b[1] / b[0] - 1) * 100) : 0;
          var lines = ['<b>' + dt + '</b>',
            '开 ' + b[0].toFixed(2) + ' · 高 ' + b[3].toFixed(2) + ' · 低 ' + b[2].toFixed(2) + ' · 收 <b>' + b[1].toFixed(2) + '</b> (' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%)'];
          if (vols[idx] !== null && vols[idx] !== undefined) {
            lines.push('成交量: ' + Number(vols[idx]).toLocaleString());
          }
          ps.forEach(function (p) {
            if (p.seriesType === 'line' && p.value !== null && p.value !== undefined) {
              lines.push(p.seriesName + ': ' + Number(p.value).toFixed(2));
            }
          });
          return lines.join('<br/>');
        }
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 52, right: 20, top: 36, height: '58%' },
        { left: 52, right: 20, top: '74%', height: '16%' }
      ],
      xAxis: [
        { type: 'category', data: dates, gridIndex: 0, boundaryGap: true, axisLine: { lineStyle: { color: split } }, axisLabel: { show: false } },
        { type: 'category', data: dates, gridIndex: 1, boundaryGap: true, axisLine: { lineStyle: { color: split } }, axisLabel: { color: ink, fontSize: 10 } }
      ],
      yAxis: [
        { type: 'value', scale: true, gridIndex: 0, name: cfg.yName || '归一价', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', scale: true, gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false } }
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1], start: cfg.zoomStart || 0, end: 100 },
        { type: 'slider', xAxisIndex: [0, 1], height: 14, bottom: 2, start: cfg.zoomStart || 0, end: 100, borderColor: split, textStyle: { color: ink, fontSize: 9 } }
      ],
      series: series
    };
  }

  function renderCoach(containerId, cfg) {
    var el = document.getElementById(containerId);
    if (!el) return;
    el.style.display = 'block';
    var cls = cfg.win ? 'coach-card win' : 'coach-card loss';
    var eloCls = cfg.eloDelta >= 0 ? 'coach-elo up' : 'coach-elo dn';
    var eloTxt = 'ELO ' + (cfg.eloDelta >= 0 ? '+' : '') + cfg.eloDelta + ' → ' + cfg.eloNow + ' (' + cfg.tierName + ')';
    var linkHtml = cfg.desCode ? '<a class="coach-link" href="https://kaizhu2.github.io/tools/des/?code=' + encodeURIComponent(cfg.desCode) + '" target="_blank">去 DES 看完整研报 →</a>' : '';

    var logicHtml = Array.isArray(cfg.logic)
      ? '<ul>' + cfg.logic.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>'
      : '<p>' + cfg.logic + '</p>';
    var indHtml = Array.isArray(cfg.indicators)
      ? '<ul>' + cfg.indicators.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>'
      : '<p>' + cfg.indicators + '</p>';

    el.className = cls;
    el.innerHTML =
      '<div class="coach-top">' +
        '<span class="coach-verdict">' + cfg.verdict + '</span>' +
        '<span class="' + eloCls + '">' + eloTxt + '</span>' +
        linkHtml +
      '</div>' +
      '<div class="coach-grid">' +
        '<div class="coach-box"><h4>🎯 本局真相与复盘结论</h4><p>' + cfg.summary + '</p></div>' +
        '<div class="coach-box"><h4>🧠 专业买方分析逻辑</h4>' + logicHtml + '</div>' +
        '<div class="coach-box"><h4>📐 图表辅助线与核心指标</h4>' + indHtml + '</div>' +
      '</div>';
  }

  window.WBCoach = {
    sma: sma,
    bollinger: bollinger,
    rsi: rsi,
    volRatio: volRatio,
    buildCandleOption: buildCandleOption,
    renderCoach: renderCoach
  };
})();
