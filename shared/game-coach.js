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

  function ema(arr, n) {
    var k = 2 / (n + 1), out = [], prev = null;
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      if (v === null || v === undefined || !isFinite(v)) { out.push(null); continue; }
      prev = (prev === null) ? v : (v * k + prev * (1 - k));
      out.push(+prev.toFixed(4));
    }
    return out;
  }

  function macd(arr, fast, slow, sig) {
    fast = fast || 12; slow = slow || 26; sig = sig || 9;
    var eF = ema(arr, fast), eS = ema(arr, slow);
    var dif = arr.map(function (_, i) {
      return (eF[i] !== null && eS[i] !== null) ? +(eF[i] - eS[i]).toFixed(3) : null;
    });
    var dea = ema(dif, sig);
    var hist = dif.map(function (v, i) {
      return (v !== null && dea[i] !== null) ? +((v - dea[i]) * 2).toFixed(3) : null;
    });
    return { dif: dif, dea: dea, hist: hist };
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

  function fmtAmt(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return Math.round(v).toLocaleString();
  }

  // Interactive indicator toggle bar (MA / BOLL / 成交额 / MACD)
  function mountIndicatorBar(containerId, prefs, onChange) {
    var el = document.getElementById(containerId);
    if (!el) return;
    var items = [
      { k: 'ma', label: 'MA 均线 (5/20/60)' },
      { k: 'boll', label: 'BOLL 布林带 (20,2σ)' },
      { k: 'amt', label: '成交额' },
      { k: 'macd', label: 'MACD (12,26,9)' }
    ];
    el.innerHTML = '<span class="ctrl-lbl" style="margin-right:4px">同期技术指标</span>' + items.map(function (it) {
      return '<button type="button" class="pill sm' + (prefs[it.k] ? ' on' : '') + '" data-ind="' + it.k + '">' + it.label + '</button>';
    }).join('');
    el.querySelectorAll('button[data-ind]').forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-ind');
        prefs[k] = !prefs[k];
        b.classList.toggle('on', !!prefs[k]);
        if (onChange) onChange(prefs);
      };
    });
  }

  // Pro 3-panel Daily Candlestick + Turnover (成交额) + MACD ECharts option
  // Strictly replaces any null/invalid candle with ['-', '-', '-', '-'] so ECharts 5.5 never crashes!
  function buildCandleOption(cfg) {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    var up = mode === 'cn' ? '#c8322b' : '#12874a';
    var dn = mode === 'cn' ? '#1f8a5f' : '#c8362b';
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';

    var prefs = cfg.ind || { ma: true, boll: true, amt: true, macd: true };
    var dates = cfg.dates || [];
    var rawOhlc = cfg.ohlc || [];
    var safeOhlc = rawOhlc.map(function (b) {
      return (Array.isArray(b) && b.length === 4 && isFinite(b[0]) && isFinite(b[1]) && isFinite(b[2]) && isFinite(b[3]))
        ? b
        : ['-', '-', '-', '-'];
    });
    var closes = safeOhlc.map(function (b) { return b[1] === '-' ? null : b[1]; });
    var amts = cfg.amts || cfg.vols || [];

    var showAmt = !!prefs.amt;
    var showMacd = !!prefs.macd;
    var grids = [], xAxes = [], yAxes = [], xIdxAll = [0];

    if (showAmt && showMacd) {
      grids = [
        { left: 54, right: 20, top: 34, height: '48%' },
        { left: 54, right: 20, top: '60%', height: '13%' },
        { left: 54, right: 20, top: '76%', height: '15%' }
      ];
      xIdxAll = [0, 1, 2];
    } else if (showAmt || showMacd) {
      grids = [
        { left: 54, right: 20, top: 34, height: '60%' },
        { left: 54, right: 20, top: '72%', height: '18%' }
      ];
      xIdxAll = [0, 1];
    } else {
      grids = [{ left: 54, right: 20, top: 34, height: '78%' }];
      xIdxAll = [0];
    }

    var nG = grids.length;
    for (var gi = 0; gi < nG; gi++) {
      xAxes.push({
        type: 'category', data: dates, gridIndex: gi, boundaryGap: true,
        axisLine: { lineStyle: { color: split } },
        axisLabel: gi === nG - 1 ? { color: ink, fontSize: 10 } : { show: false }
      });
    }
    yAxes.push({ type: 'value', scale: true, gridIndex: 0, name: cfg.yName || '归一价', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } });

    var series = [{
      name: cfg.candleName || '日 K 线',
      type: 'candlestick',
      data: safeOhlc,
      xAxisIndex: 0,
      yAxisIndex: 0,
      itemStyle: { color: up, color0: dn, borderColor: up, borderColor0: dn },
      markLine: cfg.markLines && cfg.markLines.length ? { silent: true, symbol: 'none', data: cfg.markLines } : undefined,
      markPoint: cfg.markPoints && cfg.markPoints.length ? { symbolSize: 34, label: { fontSize: 10 }, data: cfg.markPoints } : undefined
    }];

    // Main-panel overlays: MA + BOLL + custom overlays
    if (prefs.ma) {
      series.push({ name: 'MA5', type: 'line', data: sma(closes, 5), xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.2, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } });
      series.push({ name: 'MA20', type: 'line', data: sma(closes, 20), xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.6, color: '#6366f1' }, itemStyle: { color: '#6366f1' } });
      series.push({ name: 'MA60', type: 'line', data: sma(closes, 60), xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.6, type: 'dashed', color: '#0ea5e9' }, itemStyle: { color: '#0ea5e9' } });
    }
    if (prefs.boll) {
      var bb = bollinger(closes, 20, 2);
      series.push({ name: 'BOLL上轨', type: 'line', data: bb.up, xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.1, type: 'dotted', color: '#e11d48' }, itemStyle: { color: '#e11d48' } });
      series.push({ name: 'BOLL下轨', type: 'line', data: bb.dn, xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.1, type: 'dotted', color: '#10b981' }, itemStyle: { color: '#10b981' } });
    }
    (cfg.overlays || []).forEach(function (ov) {
      series.push({
        name: ov.name, type: 'line', data: ov.data, xAxisIndex: 0, yAxisIndex: 0, showSymbol: false,
        lineStyle: { width: ov.width || 1.5, type: ov.type || 'solid', color: ov.color }, itemStyle: { color: ov.color }
      });
    });

    var curG = 1;
    if (showAmt) {
      yAxes.push({ type: 'value', scale: true, gridIndex: curG, splitNumber: 2, name: '成交额', nameTextStyle: { fontSize: 9.5, color: ink }, axisLabel: { show: false }, splitLine: { show: false } });
      series.push({
        name: '成交额', type: 'bar', xAxisIndex: curG, yAxisIndex: curG, barMaxWidth: 7,
        data: amts.map(function (v, i) {
          var b = safeOhlc[i];
          if (b[0] === '-' || v === null || v === undefined || !isFinite(v)) return null;
          return { value: v, itemStyle: { color: b[1] >= b[0] ? up : dn, opacity: 0.55 } };
        })
      });
      curG++;
    }
    if (showMacd) {
      var m = macd(closes, 12, 26, 9);
      yAxes.push({ type: 'value', scale: true, gridIndex: curG, splitNumber: 2, name: 'MACD', nameTextStyle: { fontSize: 9.5, color: ink }, axisLabel: { color: ink, fontSize: 9 }, splitLine: { lineStyle: { color: split } } });
      series.push({
        name: 'MACD柱', type: 'bar', xAxisIndex: curG, yAxisIndex: curG, barMaxWidth: 6,
        data: m.hist.map(function (v) { return v === null ? null : { value: v, itemStyle: { color: v >= 0 ? up : dn, opacity: 0.7 } }; })
      });
      series.push({ name: 'DIF', type: 'line', data: m.dif, xAxisIndex: curG, yAxisIndex: curG, showSymbol: false, lineStyle: { width: 1.3, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } });
      series.push({ name: 'DEA', type: 'line', data: m.dea, xAxisIndex: curG, yAxisIndex: curG, showSymbol: false, lineStyle: { width: 1.3, color: '#3b82f6' }, itemStyle: { color: '#3b82f6' } });
    }

    return {
      backgroundColor: 'transparent',
      legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 10.5 } },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        formatter: function (ps) {
          if (!ps || !ps.length) return '';
          var idx = ps[0].dataIndex;
          var dt = dates[idx] || '';
          var b = safeOhlc[idx];
          if (!b || b[0] === '-') return '<b>' + dt + '</b>（待揭晓）';
          var chg = b[0] > 0 ? ((b[1] / b[0] - 1) * 100) : 0;
          var lines = ['<b>' + dt + '</b>',
            '开 ' + b[0].toFixed(2) + ' · 高 ' + b[3].toFixed(2) + ' · 低 ' + b[2].toFixed(2) + ' · 收 <b>' + b[1].toFixed(2) + '</b> (' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%)'];
          if (showAmt && amts[idx] !== null && amts[idx] !== undefined && isFinite(amts[idx])) {
            lines.push('成交额: <b>' + fmtAmt(amts[idx]) + '</b>');
          }
          ps.forEach(function (p) {
            if (!p || p.value === null || p.value === undefined) return;
            var val = typeof p.value === 'object' ? p.value.value : p.value;
            if ((p.seriesType === 'line' || p.seriesName === 'MACD柱') && isFinite(val)) {
              lines.push(p.seriesName + ': ' + Number(val).toFixed(2));
            }
          });
          return lines.join('<br/>');
        }
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: grids,
      xAxis: xAxes,
      yAxis: yAxes,
      dataZoom: [
        { type: 'inside', xAxisIndex: xIdxAll, start: cfg.zoomStart || 0, end: 100 },
        { type: 'slider', xAxisIndex: xIdxAll, height: 14, bottom: 2, start: cfg.zoomStart || 0, end: 100, borderColor: split, textStyle: { color: ink, fontSize: 9 } }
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
    ema: ema,
    macd: macd,
    bollinger: bollinger,
    rsi: rsi,
    volRatio: volRatio,
    fmtAmt: fmtAmt,
    mountIndicatorBar: mountIndicatorBar,
    buildCandleOption: buildCandleOption,
    renderCoach: renderCoach
  };
})();
