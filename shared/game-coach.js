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
    renderCoach: renderCoach
  };
})();
