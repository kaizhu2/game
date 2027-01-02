(function () {
  'use strict';

  var PREF_KEY = 'wbgame_intraday_ind_v1';
  var state = {
    index: null,
    shards: {},
    mkt: 'ALL',
    horizon: 'close', // 'close' | '60m'
    viewMode: 'tape', // 'tape' | 'candle'
    scenario: 'all',  // 'all' | 'gap' | 'orb' | 'ext'
    cur: null,
    revealed: false,
    drawerMode: null, // null | 'glossary' | 'hint'
    hist: [],
    prefs: loadPrefs()
  };

  function loadPrefs() {
    var def = { vwap: true, bands: true, orb: true, ema: false, uvol: true, rsi: true };
    try {
      var raw = JSON.parse(localStorage.getItem(PREF_KEY) || 'null');
      if (raw && typeof raw === 'object') return Object.assign(def, raw);
    } catch (e) {}
    return def;
  }

  function savePrefs() {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(state.prefs)); } catch (e) {}
  }

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function upDownColors() {
    var cs = (window.WB && typeof WB.updownMode === 'function')
      ? WB.updownMode()
      : (document.documentElement.getAttribute('data-updown') || document.documentElement.getAttribute('data-color-mode') || localStorage.getItem('desk_updown') || 'hk');
    return cs === 'cn' ? { up: '#e11d48', dn: '#12874a' } : { up: '#12874a', dn: '#e11d48' };
  }
  // ECharts options use CN-canonical colors; unified-echarts.js auto-swaps once for HK mode
  function chartUpDown() { return { up: '#e11d48', dn: '#10b981' }; }
  function fmtSgn(v, dec, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + Number(v).toFixed(dec) + (suf || '');
  }
  function fmtVol(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    var a = Math.abs(v);
    if (a >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return String(Math.round(v));
  }

  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    var inst = echarts.getInstanceByDom(el) || echarts.init(el);
    if (window.WBCoach && WBCoach.registerChart) WBCoach.registerChart(inst);
    return inst;
  }

  function loadShard(mk) {
    if (state.shards[mk]) return Promise.resolve(state.shards[mk]);
    return WBFetch.fetchJSON('../data/intraday_' + mk + '.json').then(function (d) {
      state.shards[mk] = d.stocks || {};
      return state.shards[mk];
    });
  }

  function ensureShardsFor(mkt) {
    var list = mkt === 'ALL' ? ['US', 'HK', 'A'] : [mkt];
    return Promise.all(list.map(loadShard));
  }

  // Strictly causal intraday indicators (0..limit)
  function computeIndicators(sess, stockData, limitIdx) {
    var o = sess.o, h = sess.h, l = sess.l, c = sess.c, v = sess.v;
    var n = c.length;
    var hiLim = Math.min(n - 1, limitIdx);
    var vwap = new Array(n).fill(null);
    var sd = new Array(n).fill(null);
    var up1 = new Array(n).fill(null);
    var dn1 = new Array(n).fill(null);
    var up2 = new Array(n).fill(null);
    var dn2 = new Array(n).fill(null);
    var cumV = new Array(n).fill(0);

    var cv = 0, pv = 0, p2v = 0;
    for (var i = 0; i <= hiLim; i++) {
      var tp = (h[i] + l[i] + c[i]) / 3;
      var vi = Math.max(0, v[i] || 0);
      cv += vi;
      pv += tp * vi;
      p2v += tp * tp * vi;
      cumV[i] = cv;
      var vw = cv > 0 ? pv / cv : tp;
      var vr = cv > 0 ? Math.max(0, p2v / cv - vw * vw) : 0;
      var s = Math.sqrt(vr);
      vwap[i] = +vw.toFixed(3);
      sd[i] = s;
      up1[i] = +(vw + s).toFixed(3);
      dn1[i] = +(vw - s).toFixed(3);
      up2[i] = +(vw + 2 * s).toFixed(3);
      dn2[i] = +(vw - 2 * s).toFixed(3);
    }

    var sliceC = c.slice(0, hiLim + 1);
    var sliceH = h.slice(0, hiLim + 1);
    var sliceL = l.slice(0, hiLim + 1);
    var sliceOhlc = sliceC.map(function (_, idx) { return [o[idx], sliceC[idx], sliceL[idx], sliceH[idx]]; });
    var ema9Raw = WBCoach.ema(sliceC, 9);
    var ema21Raw = WBCoach.ema(sliceC, 21);
    var rsiRaw = WBCoach.rsiSeries(sliceC, 14);
    var atrRaw = WBCoach.atrSeries(sliceOhlc, 14);

    var ema9 = new Array(n).fill(null);
    var ema21 = new Array(n).fill(null);
    var rsi = new Array(n).fill(null);
    for (var j = 0; j <= hiLim; j++) {
      if (ema9Raw[j] !== null) ema9[j] = +ema9Raw[j].toFixed(3);
      if (ema21Raw[j] !== null) ema21[j] = +ema21Raw[j].toFixed(3);
      if (rsiRaw[j] !== null) rsi[j] = +rsiRaw[j].toFixed(1);
    }

    // 30-minute Opening Range = first 6 bars (0..5)
    var orbBars = Math.min(6, hiLim + 1);
    var orbHi = -Infinity, orbLo = Infinity;
    for (var k = 0; k < orbBars; k++) {
      if (h[k] > orbHi) orbHi = h[k];
      if (l[k] < orbLo) orbLo = l[k];
    }

    var atrLast = atrRaw[hiLim] || (Math.max.apply(null, sliceH) - Math.min.apply(null, sliceL)) / 6;
    return {
      vwap: vwap, sd: sd, up1: up1, dn1: dn1, up2: up2, dn2: dn2,
      cumV: cumV, ema9: ema9, ema21: ema21, rsi: rsi,
      orbHi: +orbHi.toFixed(3), orbLo: +orbLo.toFixed(3),
      atr: atrLast
    };
  }

  // Pure PIT microstructure analysis strictly at bar t0
  function analyzeIntradayT0(sess, stockData, t0, mkt) {
    var ind = computeIndicators(sess, stockData, t0);
    var pc = sess.pc;
    var o0 = sess.o[0];
    var px = sess.c[t0];
    var vw = ind.vwap[t0];
    var sd = ind.sd[t0] || 0;
    var vz = sd > 1e-6 ? (px - vw) / sd : 0;
    var vdist = vw > 0 ? (px / vw - 1) * 100 : 0;
    var vwPrev = ind.vwap[Math.max(0, t0 - 6)] || vw;
    var vwSlope = vwPrev > 0 ? (vw / vwPrev - 1) * 100 : 0;

    var gapPct = (o0 / pc - 1) * 100;
    var dayChg = (px / pc - 1) * 100;
    var intraChg = (px / o0 - 1) * 100;

    var uCum = (stockData && stockData.u_cum) || [];
    var medCv = uCum[Math.min(t0, uCum.length - 1)] || 0;
    var rvol = medCv > 0 ? ind.cumV[t0] / medCv : 1.0;

    var pathLen = 0;
    for (var i = 1; i <= t0; i++) pathLen += Math.abs(sess.c[i] - sess.c[i - 1]);
    var er = pathLen > 1e-9 ? Math.abs(px - o0) / pathLen : 0;

    var curHi = -Infinity, curLo = Infinity;
    for (var j = 0; j <= t0; j++) {
      if (sess.h[j] > curHi) curHi = sess.h[j];
      if (sess.l[j] < curLo) curLo = sess.l[j];
    }
    var rngPct = (curHi - curLo) / pc * 100;
    var adr = sess.adr || 2.0;
    var rngAdr = rngPct / Math.max(0.1, adr);
    var posRng = curHi > curLo ? (px - curLo) / (curHi - curLo) : 0.5;

    var aboveOrb = px > ind.orbHi;
    var belowOrb = px < ind.orbLo;
    var hadHiBrk = false, hadLoBrk = false;
    for (var k = 6; k < t0; k++) {
      if (sess.h[k] > ind.orbHi) hadHiBrk = true;
      if (sess.l[k] < ind.orbLo) hadLoBrk = true;
    }
    var falseUpOrb = hadHiBrk && !aboveOrb;
    var falseDnOrb = hadLoBrk && !belowOrb;
    var rsiVal = ind.rsi[t0] !== null ? ind.rsi[t0] : 50;

    // Classify institutional intraday regime & map to live-computed empirical key
    var setupKey = 'vwap_bull';
    var setupName = '多空均衡震荡';
    var biasDir = 0; // +1 long, -1 short, 0 neutral/flat
    var biasReason = '';
    var skills = ['trend', 'volume'];

    if (gapPct > 1.0 && vz < -0.3) {
      setupKey = 'gap_crap';
      setupName = '高开失守 VWAP（Gap-and-Crap 派发）';
      biasDir = -1;
      biasReason = '大幅高开后跌破日内均价线 VWAP，早盘追高盘全部转套，机构算法常顺势派发';
      skills = ['trend', 'risk'];
    } else if (gapPct < -1.0 && vz > 0.3) {
      setupKey = 'gap_reclaim';
      setupName = '低开反包收复 VWAP（空头回补反转）';
      biasDir = 1;
      biasReason = '恐慌低开后被资金承接并强势站回 VWAP 上方，触发日内空头回补与动量延续';
      skills = ['trend', 'volume'];
    } else if (vz < -2.0 && rngAdr > 1.0) {
      setupKey = 'ext_dn';
      setupName = '极端单边杀跌（跌破 -2σ 且超 1×ADR）';
      biasDir = -1;
      biasReason = '并非“超卖抄底机会”！振幅超日常 ADR 且压在 -2σ 下方代表机构单边出货日，切忌逆势接飞刀';
      skills = ['vol_boll', 'risk'];
    } else if (vz > 2.0 && rngAdr > 1.0) {
      setupKey = 'ext_up';
      setupName = '极端单边拉升（站上 +2σ 且超 1×ADR）';
      biasDir = 1;
      biasReason = '强趋势单边逼空日，机构扫货主导盘面，惯性延续概率显著高于均值回归，严禁逆势摸顶做空';
      skills = ['vol_boll', 'momentum'];
    } else if (rsiVal > 70 && er > 0.35 && vz > 0) {
      setupKey = 'rsi_hi_trend';
      setupName = '趋势日强势钝化（5m RSI>70 + 高效率比）';
      biasDir = 1;
      biasReason = '高效率比趋势日中的 RSI>70 是强动量特征而非见顶信号，本库实证顺势延续胜率远高于做空';
      skills = ['momentum', 'trend'];
    } else if (falseUpOrb && vz < 0) {
      setupKey = 'orb_trap_up';
      setupName = 'ORB-30m 假突破多头陷阱（Bull Trap）';
      biasDir = -1;
      biasReason = '向上刺破开盘 30 分钟高点后无法站稳并回落至 VWAP 下方，追突破资金止损形成向下合力';
      skills = ['volume', 'risk'];
    } else if (falseDnOrb && vz > 0) {
      setupKey = 'orb_trap_dn';
      setupName = 'ORB-30m 假跌破空头陷阱（Bear Trap）';
      biasDir = 1;
      biasReason = '盘中跌破开盘 30 分钟低点触发止损盘后迅速拉回并站上 VWAP，典型日内洗盘反攻形态';
      skills = ['volume', 'trend'];
    } else if (er > 0.40 && posRng > 0.8 && vz > 0) {
      setupKey = 'trend_up';
      setupName = '强趋势多头日（高 ER + 贴近日内高点）';
      biasDir = 1;
      biasReason = '价格沿直线稳步抬升（高效率比 ER）、紧贴日内高点且全程位于 VWAP 上方，顺势为主';
      skills = ['trend', 'momentum'];
    } else if (er > 0.40 && posRng < 0.2 && vz < 0) {
      setupKey = 'trend_dn';
      setupName = '强趋势空头日（高 ER + 贴近日内低点）';
      biasDir = -1;
      biasReason = '高效率比单边阴跌且受制于 VWAP 下方，机构逢反抽派发特征明显';
      skills = ['trend', 'risk'];
    } else if (aboveOrb && vz > 0 && rvol > 1.2) {
      setupKey = 'orb_brk_up';
      setupName = 'ORB-30m 放量突破上沿（顺势多头）';
      biasDir = 1;
      biasReason = '站稳开盘 30 分钟高点与 VWAP 上方，且时段校准量比 >1.2x 确认资金主动进攻';
      skills = ['volume', 'trend'];
    } else if (belowOrb && vz < 0 && rvol > 1.2) {
      setupKey = 'orb_brk_dn';
      setupName = 'ORB-30m 放量跌破下沿（顺势空头）';
      biasDir = -1;
      biasReason = '放量有效跌破开盘 30 分钟支撑与 VWAP，日内多头防线失守';
      skills = ['volume', 'risk'];
    } else if (vz > 0.25 && vwSlope > 0.05) {
      setupKey = 'vwap_bull';
      setupName = '温和多头控盘（现价站稳上升 VWAP）';
      biasDir = 1;
      biasReason = '价格位于上升 VWAP 上方，买方日内持仓均价处于盈利状态，抛压较轻';
      skills = ['trend', 'volume'];
    } else if (vz < -0.25 && vwSlope < -0.05) {
      setupKey = 'vwap_bear';
      setupName = '温和空头压制（现价受制下行 VWAP）';
      biasDir = -1;
      biasReason = '价格持续受制于下行 VWAP 下方，日内成交筹码普遍浮亏，反抽易遇解套盘抛压';
      skills = ['trend', 'risk'];
    } else {
      setupKey = vz >= 0 ? 'vwap_bull' : 'vwap_bear';
      setupName = '围绕 VWAP 窄幅震荡（无显著单边优势）';
      biasDir = 0;
      biasReason = '价格紧贴 VWAP 反复拉锯、未有效脱离 ORB-30m 区间，此时「观望空仓」优于勉强下注';
      skills = ['risk', 'vol_boll'];
    }

    // 6-row objective T0 microstructure diagnosis
    var orbTag = aboveOrb ? '突破 ORB 上沿' : (belowOrb ? '跌破 ORB 下沿' : (falseUpOrb ? '假突破回落(多头陷阱)' : (falseDnOrb ? '假跌破拉回(空头陷阱)' : '区间内震荡')));
    var orbCls = (aboveOrb || falseDnOrb) ? 'sig-bull' : ((belowOrb || falseUpOrb) ? 'sig-bear' : 'sig-neut');

    var gapTag = gapPct > 1.0 ? ('高开 ' + fmtSgn(gapPct, 2, '%')) : (gapPct < -1.0 ? ('低开 ' + fmtSgn(gapPct, 2, '%')) : ('平开 ' + fmtSgn(gapPct, 2, '%')));
    var gapCls = (gapPct > 1.0 && vz < -0.3) ? 'sig-bear' : ((gapPct < -1.0 && vz > 0.3) ? 'sig-bull' : 'sig-neut');

    var vwTag = (vz >= 0 ? 'VWAP 上方 ' : 'VWAP 下方 ') + fmtSgn(vz, 2, 'σ');
    var vwCls = (vz > 0.15 && vwSlope > 0) ? 'sig-bull' : ((vz < -0.15 && vwSlope < 0) ? 'sig-bear' : 'sig-warn');

    var rvolTag = rvol >= 1.4 ? '显著放量 (' + rvol.toFixed(2) + 'x)' : (rvol <= 0.75 ? '相对缩量 (' + rvol.toFixed(2) + 'x)' : '量能正常 (' + rvol.toFixed(2) + 'x)');
    var rvolCls = rvol >= 1.4 ? (vz >= 0 ? 'sig-bull' : 'sig-bear') : 'sig-neut';

    var erTag = er >= 0.40 ? '单边趋势日 (ER ' + er.toFixed(2) + ')' : (er <= 0.18 ? '拉锯震荡日 (ER ' + er.toFixed(2) + ')' : '中等趋势 (ER ' + er.toFixed(2) + ')');
    var erCls = er >= 0.40 ? (vz >= 0 ? 'sig-bull' : 'sig-bear') : 'sig-neut';

    var rsiTag = rsiVal >= 70 ? '强势超买 (' + rsiVal.toFixed(1) + ')' : (rsiVal <= 30 ? '弱势超卖 (' + rsiVal.toFixed(1) + ')' : '中性区 (' + rsiVal.toFixed(1) + ')');
    var rsiCls = rsiVal >= 70 ? (er > 0.35 ? 'sig-bull' : 'sig-warn') : (rsiVal <= 30 ? 'sig-bear' : 'sig-neut');

    var rows = [
      { k: '隔夜跳空 Gap', pill: gapTag, cls: gapCls, d: '开盘 ' + o0.toFixed(2) + ' vs 昨收 ' + pc.toFixed(2) + ' · 当前日涨跌 ' + fmtSgn(dayChg, 2, '%') },
      { k: 'VWAP 机构基准', pill: vwTag, cls: vwCls, d: '现价 ' + px.toFixed(2) + ' vs VWAP ' + vw.toFixed(2) + ' (' + fmtSgn(vdist, 2, '%') + ') · 近30m斜率 ' + fmtSgn(vwSlope, 2, '%') },
      { k: 'ORB-30m 区间', pill: orbTag, cls: orbCls, d: '开盘30m高 ' + ind.orbHi.toFixed(2) + ' / 低 ' + ind.orbLo.toFixed(2) + ' · 日内位置 ' + Math.round(posRng * 100) + '%' },
      { k: 'U型校准量比', pill: rvolTag, cls: rvolCls, d: '累计量 ' + fmtVol(ind.cumV[t0]) + ' vs 同分钟历史中位 ' + fmtVol(medCv) },
      { k: '效率比 × 振幅', pill: erTag, cls: erCls, d: '已走日内振幅 ' + rngPct.toFixed(2) + '% = ' + rngAdr.toFixed(2) + '× 20日ADR(' + adr.toFixed(2) + '%)' },
      { k: '5m Wilder RSI', pill: rsiTag, cls: rsiCls, d: '1.5×ATR(5m) 日内止损距约 ±' + ((1.5 * ind.atr / px) * 100).toFixed(2) + '%' }
    ];
    // v4.0 I3 Additional Microstructure Diagnosis (OFI + VWAP-Above Ratio + 30m Realized Vol)
    var ofiNum = 0, vwAbvCnt = 0;
    for (var ko = 0; ko <= t0; ko++) {
      var bhl = Math.max(1e-8, sess.h[ko] - sess.l[ko]);
      var bclv = ((sess.c[ko] - sess.l[ko]) - (sess.h[ko] - sess.c[ko])) / bhl;
      ofiNum += bclv * Math.max(0, sess.v[ko] || 0);
      if (sess.c[ko] >= ind.vwap[ko]) vwAbvCnt++;
    }
    var ofi5m = ind.cumV[t0] > 0 ? (ofiNum / ind.cumV[t0]) : 0;
    var vwAbove = vwAbvCnt / (t0 + 1);
    var rvSum = 0;
    for (var kr = Math.max(0, t0 - 5); kr <= t0; kr++) {
      var br = sess.o[kr] > 0 ? (sess.c[kr] / sess.o[kr] - 1) : 0;
      rvSum += br * br;
    }
    var rv30m = Math.sqrt(rvSum) * 100;
    var ofiTag = ofi5m >= 0.18 ? ('净买流 ' + fmtSgn(ofi5m, 2, '')) : (ofi5m <= -0.18 ? ('净卖压 ' + fmtSgn(ofi5m, 2, '')) : ('中性流 ' + fmtSgn(ofi5m, 2, '')));
    var ofiCls = ofi5m >= 0.18 ? 'sig-bull' : (ofi5m <= -0.18 ? 'sig-bear' : 'sig-neut');
    var rvTag = rv30m <= 0.45 ? ('低波稳健 ' + rv30m.toFixed(2) + '%') : (rv30m >= 1.10 ? ('高波脉冲 ' + rv30m.toFixed(2) + '%') : ('常规波动 ' + rv30m.toFixed(2) + '%'));
    var rvCls = rv30m <= 0.45 ? 'sig-bull' : (rv30m >= 1.10 ? 'sig-warn' : 'sig-neut');
    rows.push({ k: '5m OFI × 站稳VWAP (v6.0)', pill: ofiTag, cls: ofiCls, d: '全天站稳 VWAP 时长占比 ' + Math.round(vwAbove * 100) + '%（v6.0 18维日内执行核心筹码指标）' });
    rows.push({ k: '30m 已实现波动 RV (v6.0)', pill: rvTag, cls: rvCls, d: 'v6.0 实证：低 30m RV 承接更稳，高波脉冲追高滑点损耗显著' });
    // v4.1 Past-10D Intraday Memory Flow (strictly from prior completed sessions in stockData)
    var priorSess = (stockData && stockData.sessions) ? stockData.sessions.filter(function (ps) { return ps && ps.d && ps.d < sess.d && ps.c && ps.c.length >= 20; }).slice(-10) : [];
    if (priorSess.length >= 1) {
      var p1C1 = 0, sOfi10 = 0, sVp10 = 0;
      priorSess.forEach(function (ps, pi) {
        var pn = ps.c.length, pk = Math.min(12, Math.floor(pn / 3));
        var c1r = ps.o[pn - pk] > 0 ? ((ps.c[pn - 1] / ps.o[pn - pk] - 1) * 100) : 0;
        var pcv = 0, ppv = 0, pof = 0;
        for (var pj = 0; pj < pn; pj++) {
          var ptp = (ps.h[pj] + ps.l[pj] + ps.c[pj]) / 3, pvj = Math.max(0, ps.v[pj] || 0);
          pcv += pvj; ppv += ptp * pvj;
          pof += (((ps.c[pj] - ps.l[pj]) - (ps.h[pj] - ps.c[pj])) / Math.max(1e-8, ps.h[pj] - ps.l[pj])) * pvj;
        }
        var pvw = pcv > 0 ? (ppv / pcv) : ps.c[pn - 1];
        if (pi === priorSess.length - 1) p1C1 = c1r;
        sOfi10 += pcv > 0 ? (pof / pcv) : 0;
        sVp10 += pvw > 0 ? ((ps.c[pn - 1] / pvw - 1) * 100) : 0;
      });
      var mOfi10 = sOfi10 / priorSess.length, mVp10 = sVp10 / priorSess.length;
      var p10Tag = (p1C1 >= 0.3 && mOfi10 >= 0.05) ? '尾盘扫货延续 ↑' : ((p1C1 <= -0.3 && mOfi10 <= -0.05) ? '尾盘持续派发 ↓' : '近10日流中性');
      var p10Cls = (p1C1 >= 0.3 && mOfi10 >= 0.05) ? 'sig-bull' : ((p1C1 <= -0.3 && mOfi10 <= -0.05) ? 'sig-bear' : 'sig-neut');
      rows.push({ k: '过去10日日内记忆流 (v6.0)', pill: p10Tag, cls: p10Cls, d: '昨日尾盘1h ' + fmtSgn(p1C1, 2, '%') + ' · 近' + priorSess.length + '日OFI ' + fmtSgn(mOfi10, 2, '') + ' · VWAP溢价 ' + fmtSgn(mVp10, 2, '%') });
    }
    var intraV4 = (window.WBCoach && typeof WBCoach.evaluateIntradayV4 === 'function')
      ? WBCoach.evaluateIntradayV4(sess, t0, { market: mkt, priorSessions: priorSess, adr: adr })
      : null;
    if (intraV4) {
      var ivCls = intraV4.tone === 'bull' ? 'sig-bull' : (intraV4.tone === 'bear' ? 'sig-bear' : 'sig-neut');
      if (intraV4.sniper) {
        rows.unshift({
          k: '⚡ 盘中择时/防追高执行提醒',
          pill: intraV4.sniper.tag,
          cls: intraV4.sniper.tone === 'bull' ? 'sig-bull' : 'sig-bear',
          d: '<b>' + intraV4.sniper.desc + '</b>'
        });
      }
      rows.push({
        k: 'v6.0 18维日内执行模型',
        pill: intraV4.mktTag + ' · ' + intraV4.label + ' (' + intraV4.prob + '%)',
        cls: ivCls,
        d: '至收盘毛期望 ' + fmtSgn(intraV4.expRet, 2, '%') + ' · 主驱动: ' + (intraV4.drivers || '多因子均衡') + ' (OOS IC ' + intraV4.icNote + ' · 仅作择时降滑点/防追高)'
      });
    }

    var stopDist = 1.5 * ind.atr;
    return {
      ind: ind,
      pc: pc, o0: o0, px: px, vw: vw, sd: sd, vz: vz, vdist: vdist, vwSlope: vwSlope,
      gapPct: gapPct, dayChg: dayChg, intraChg: intraChg,
      rvol: rvol, er: er, rngPct: rngPct, adr: adr, rngAdr: rngAdr, posRng: posRng,
      orbHi: ind.orbHi, orbLo: ind.orbLo, aboveOrb: aboveOrb, belowOrb: belowOrb,
      falseUpOrb: falseUpOrb, falseDnOrb: falseDnOrb, rsiVal: rsiVal,
      setupKey: setupKey, setupName: setupName, biasDir: biasDir, biasReason: biasReason,
      skills: skills, rows: rows,
      stopLong: +(px - stopDist).toFixed(3),
      stopShort: +(px + stopDist).toFixed(3)
    };
  }

  function renderDiagHtml(rows) {
    return '<div class="ta-diag-grid">' + rows.map(function (r) {
      return '<div class="ta-diag-row"><span class="ta-k">' + r.k + '</span><span class="sig-pill ' + r.cls + '">' + r.pill + '</span><span class="ta-d">' + r.d + '</span></div>';
    }).join('') + '</div>';
  }

  function buildGlossaryCards() {
    var emp = (state.index && state.index.empirical) || {};
    var st = emp.setups || {};
    var base = emp.baseline || { n: 4418, win_c: 46.0, avg_c: -0.02 };
    function stTxt(k) {
      var x = st[k];
      if (!x || !x.n) return '实证统计加载中';
      return 'n=' + x.n + ' · 收涨 ' + x.win_c + '% · 均收益 ' + fmtSgn(x.avg_c, 2, '%');
    }
    return [
      {
        k: '① VWAP 分时均价线（机构执行生命线）',
        what: '成交量加权平均价 Σ(TP×Vol)/ΣVol，是公募/对冲基金 TWAP/VWAP 拆单算法的考核基准。',
        read: '站稳上升 VWAP（' + stTxt('vwap_bull') + '）vs 受制下行 VWAP（' + stTxt('vwap_bear') + '），多空收益差显著。',
        trap: '散户常只看涨跌幅不看 VWAP；高开后跌破 VWAP 说明当日买盘全部浮亏，抛压极重。'
      },
      {
        k: '② VWAP ±1σ / ±2σ 波动通道（专破“超跌抄底”迷思）',
        what: '基于成交量加权标准差构建的日内波动带，用于衡量价格偏离日内筹码均价的极端程度。',
        read: '本库实证：跌破 -2σ 且振幅超 1×ADR（' + stTxt('ext_dn') + '）是机构单边杀跌日，切勿逆势接飞刀！',
        trap: '把趋势单边日的 ±2σ 突破当成震荡市的“均值回归”，是日内交易最大的亏损源。'
      },
      {
        k: '③ ORB-30m 开盘 30 分钟区间 & 假突破陷阱',
        what: '开盘前 30 分钟（前 6 根 5m K 线）形成的高低点箱体，代表隔夜订单消化后的多空首轮防线。',
        read: '放量突破上沿（' + stTxt('orb_brk_up') + '）顺势占优；假突破回落至 VWAP 下方（' + stTxt('orb_trap_up') + '）是经典多头陷阱。',
        trap: '盲目追第一根刺破 ORB 高点的上影线，若量比不足且回落箱体内部极易被反杀。'
      },
      {
        k: '④ 隔夜跳空 Gap × VWAP 攻防战',
        what: '开盘价相对昨收的跳空幅度决定了当日筹码结构与获利盘/恐慌盘心理。',
        read: '高开 >1% 失守 VWAP（Gap-and-Crap：' + stTxt('gap_crap') + '）做空胜率高达 ' + (100 - (st.gap_crap ? st.gap_crap.win_c : 32)).toFixed(1) + '%；低开 <-1% 收复 VWAP（' + stTxt('gap_reclaim') + '）常演变为反转日。',
        trap: '高开后无脑追多，却忽视价格已跌破分时均价线 VWAP。'
      },
      {
        k: '⑤ U 型时段校准量比 CumRVOL(t)',
        what: '日内成交量天然呈 U 型（开盘/尾盘大、午盘小），必须用「当前累计量 ÷ 该股历史同分钟中位量」衡量真假放量。',
        read: '成交量副图金色虚线即该股 U 型历史中位量；柱体持续高于金线代表今日真有增量机构资金介入。',
        trap: '直接拿 11:00 的成交量跟 09:35 对比，会误以为所有股票都在“缩量”！'
      },
      {
        k: '⑥ 趋势效率比 ER × ADR & 5m RSI(14)',
        what: 'ER = |现价−开盘| ÷ 路径总波动（越接近 1 越是单边趋势日，低于 0.2 是拉锯震荡日）；ADR 为 20 日中位日振幅。',
        read: '反直觉实证：高效率趋势日中 5m RSI>70（' + stTxt('rsi_hi_trend') + '）远强于基准（收涨 ' + base.win_c + '%），是强动量延续而非做空信号！',
        trap: '在单边趋势日看到 RSI>70 就逆势做空，极易一路被轧空到收盘。'
      }
    ];
  }

  function renderIndicatorBar() {
    var el = document.getElementById('indBar');
    if (!el) return;
    var p = state.prefs;
    var btns = [
      { k: 'vwap', l: 'VWAP 均价' },
      { k: 'bands', l: 'VWAP ±1σ/±2σ' },
      { k: 'orb', l: 'ORB-30m 区间' },
      { k: 'ema', l: 'EMA9/21' },
      { k: 'uvol', l: 'U型量能基线' },
      { k: 'rsi', l: '5m RSI(14)' }
    ];
    var html = '<div class="ind-bar-main"><span class="ctrl-lbl">分时指标：</span>' +
      btns.map(function (b) {
        return '<button type="button" class="btn-sm' + (p[b.k] ? ' on' : '') + '" data-ind="' + b.k + '">' + b.l + '</button>';
      }).join('') +
      '<button type="button" class="btn-sm' + (state.drawerMode === 'glossary' ? ' on' : '') + '" data-drawer="glossary" style="margin-left:auto">📖 日内指标与实证手册</button>' +
      '<button type="button" class="btn-sm' + (state.drawerMode === 'hint' ? ' on' : '') + '" data-drawer="hint">🧭 盘前 10 维体检 · v6.0 (零剧透)</button>' +
      '</div>';

    if (state.drawerMode === 'glossary') {
      var cards = buildGlossaryCards();
      var emp = (state.index && state.index.empirical) || {};
      html += '<div class="coach-drawer">' +
        '<div class="drawer-sub">以下 6 大日内微观结构指标与胜率均由本库 <b>' + (emp.total_sessions || 2569) + ' 个真实交易日 / ' + (emp.total_samples || 4418) + ' 个严格 PIT 样本</b>实测得出（无任何编造数字）：</div>' +
        '<div class="gloss-grid">' + cards.map(function (g) {
          return '<div class="gloss-card"><div class="gloss-hd">' + g.k + '</div>' +
            '<div class="gloss-p"><b>定义</b>：' + g.what + '</div>' +
            '<div class="gloss-p"><b>实证</b>：' + g.read + '</div>' +
            '<div class="gloss-p gloss-trap"><b>避坑</b>：' + g.trap + '</div></div>';
        }).join('') + '</div></div>';
    } else if (state.drawerMode === 'hint' && state.cur) {
      html += '<div class="coach-drawer">' +
        '<div class="drawer-sub"><b>苏格拉底式盘前体检（严格 T0 截点，零未来泄露）</b>：先核对这 10 项日内微观事实（含 v6.0 18维日内执行模型、过去 10 日记忆流与 30m RV），再判断择时方向：</div>' +
        renderDiagHtml(state.cur.setup.rows) +
        '<div class="drawer-sub" style="margin-top:6px;margin-bottom:0;color:var(--ink3)">自问 3 步：① 今日是「单边趋势日 (高ER)」还是「震荡拉锯日 (低ER)」？② 现价在 VWAP 上方还是下方，ORB-30m 是真突破还是假突破陷阱？③ 成交量是否高于金色 U 型历史中位线？</div>' +
      '</div>';
    }

    el.innerHTML = html;
    el.querySelectorAll('button[data-ind]').forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-ind');
        state.prefs[k] = !state.prefs[k];
        savePrefs();
        renderIndicatorBar();
        renderChart();
      };
    });
    el.querySelectorAll('button[data-drawer]').forEach(function (b) {
      b.onclick = function () {
        var m = b.getAttribute('data-drawer');
        state.drawerMode = state.drawerMode === m ? null : m;
        renderIndicatorBar();
      };
    });
  }

  function renderClues() {
    var cur = state.cur;
    if (!cur) return;
    var s = cur.setup;
    var ud = upDownColors();
    var mktLabel = cur.item.m === 'US' ? '美股 5m' : (cur.item.m === 'HK' ? '港股 5m' : 'A股 5m');
    var orbShort = s.aboveOrb ? '突破上沿 ↑' : (s.belowOrb ? '跌破下沿 ↓' : (s.falseUpOrb ? '假突破回落!' : (s.falseDnOrb ? '假跌破拉回!' : '箱体内')));
    var chips = [
      { l: '隔夜跳空 Gap', v: fmtSgn(s.gapPct, 2, '%'), c: s.gapPct >= 0 ? ud.up : ud.dn, s: '当前日涨跌 ' + fmtSgn(s.dayChg, 2, '%') + ' (' + mktLabel + ')' },
      { l: '现价 vs VWAP', v: fmtSgn(s.vz, 2, 'σ'), c: s.vz >= 0 ? ud.up : ud.dn, s: '偏离 ' + fmtSgn(s.vdist, 2, '%') + ' · 斜率 ' + fmtSgn(s.vwSlope, 2, '%') },
      { l: 'ORB-30m 状态', v: orbShort, c: (s.aboveOrb || s.falseDnOrb) ? ud.up : ((s.belowOrb || s.falseUpOrb) ? ud.dn : 'var(--ink)'), s: '高 ' + s.orbHi.toFixed(2) + ' / 低 ' + s.orbLo.toFixed(2) },
      { l: 'U型校准量比', v: s.rvol.toFixed(2) + 'x', c: s.rvol >= 1.3 ? 'var(--gold)' : 'var(--ink)', s: s.rvol >= 1.3 ? '显著高于同分钟中位量' : (s.rvol <= 0.75 ? '相对同分钟缩量' : '量能接近常态') },
      { l: '效率比 ER × ADR', v: s.er.toFixed(2) + ' · ' + s.rngAdr.toFixed(2) + '×', c: s.er >= 0.40 ? 'var(--purple)' : 'var(--ink)', s: s.er >= 0.40 ? '偏单边趋势日' : (s.er <= 0.18 ? '偏拉锯震荡日' : '中性波动结构') },
      { l: '5m RSI(14) & 分位', v: s.rsiVal.toFixed(1), c: s.rsiVal >= 70 ? ud.up : (s.rsiVal <= 30 ? ud.dn : 'var(--ink)'), s: '处于日内振幅 ' + Math.round(s.posRng * 100) + '% 位置' }
    ];
    document.getElementById('clueGrid').innerHTML = chips.map(function (x) {
      return '<div class="clue"><div class="kl">' + x.l + '</div><div class="kv" style="color:' + x.c + '">' + x.v + '</div><div class="ks">' + x.s + '</div></div>';
    }).join('');
  }

  function renderChart() {
    var cur = state.cur;
    if (!cur) return;
    var ch = getChart('chartIntraday');
    if (!ch) return;

    var sess = cur.sess;
    var t0 = cur.t0;
    var endIdx = cur.endIdx;
    var n = sess.t.length;
    var limit = state.revealed ? (n - 1) : t0;
    var ind = computeIndicators(sess, cur.stockData, limit);
    var pc = sess.pc;
    var dark = isDark();
    var ud = upDownColors();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var p = state.prefs;

    // Build visible price / OHLC arrays (strictly null after limit!)
    var linePx = new Array(n).fill(null);
    var ohlc = new Array(n).fill('-');
    var volBars = new Array(n).fill(null);
    var uBarLine = new Array(n).fill(null);
    var uBarRaw = (cur.stockData && cur.stockData.u_bar) || [];

    var minP = pc, maxP = pc;
    for (var i = 0; i < n; i++) {
      if (i < uBarRaw.length) uBarLine[i] = uBarRaw[i];
      if (i <= limit) {
        linePx[i] = sess.c[i];
        ohlc[i] = [sess.o[i], sess.c[i], sess.l[i], sess.h[i]];
        var isUp = sess.c[i] >= sess.o[i];
        volBars[i] = {
          value: sess.v[i],
          itemStyle: { color: isUp ? ud.up : ud.dn, opacity: i > t0 ? 0.52 : 0.85 }
        };
        if (sess.l[i] < minP) minP = sess.l[i];
        if (sess.h[i] > maxP) maxP = sess.h[i];
        if (p.bands && ind.up2[i] !== null) {
          if (ind.up2[i] > maxP) maxP = ind.up2[i];
          if (ind.dn2[i] < minP) minP = ind.dn2[i];
        }
      }
    }
    var pad = Math.max((maxP - minP) * 0.08, pc * 0.0025);
    var yMin = +(minP - pad).toFixed(3);
    var yMax = +(maxP + pad).toFixed(3);
    var pctMin = +((yMin / pc - 1) * 100).toFixed(2);
    var pctMax = +((yMax / pc - 1) * 100).toFixed(2);

    // Layout grids: Price (top) + Volume (mid) + optional RSI (bottom)
    var showRsi = p.rsi;
    var grids = showRsi
      ? [
          { left: 58, right: 56, top: 34, height: '52%' },
          { left: 58, right: 56, top: '64%', height: '15%' },
          { left: 58, right: 56, top: '83%', height: '13%' }
        ]
      : [
          { left: 58, right: 56, top: 34, height: '65%' },
          { left: 58, right: 56, top: '75%', height: '20%' }
        ];

    var xAxes = [
      { type: 'category', gridIndex: 0, data: sess.t, boundaryGap: state.viewMode === 'candle', axisLabel: { show: false }, axisLine: { lineStyle: { color: split } } },
      { type: 'category', gridIndex: 1, data: sess.t, boundaryGap: state.viewMode === 'candle', axisLabel: { show: !showRsi, color: ink, fontSize: 10 }, axisLine: { lineStyle: { color: split } } }
    ];
    if (showRsi) {
      xAxes.push({ type: 'category', gridIndex: 2, data: sess.t, boundaryGap: state.viewMode === 'candle', axisLabel: { color: ink, fontSize: 10 }, axisLine: { lineStyle: { color: split } } });
    }

    var yAxes = [
      {
        type: 'value', gridIndex: 0, min: yMin, max: yMax,
        axisLabel: { color: ink, fontSize: 10.5, formatter: function (v) { return Number(v).toFixed(pc >= 100 ? 1 : 2); } },
        splitLine: { lineStyle: { color: split } }
      },
      {
        type: 'value', gridIndex: 0, position: 'right', min: pctMin, max: pctMax,
        axisLabel: { color: ink, fontSize: 10, formatter: function (v) { return (v >= 0 ? '+' : '') + Number(v).toFixed(1) + '%'; } },
        splitLine: { show: false }
      },
      {
        type: 'value', gridIndex: 1, splitNumber: 2,
        axisLabel: { color: ink, fontSize: 9.5, formatter: fmtVol },
        splitLine: { lineStyle: { color: split } }
      }
    ];
    if (showRsi) {
      yAxes.push({
        type: 'value', gridIndex: 2, min: 0, max: 100, interval: 35,
        axisLabel: { color: ink, fontSize: 9.5 },
        splitLine: { lineStyle: { color: split } }
      });
    }

    // MarkLines & MarkAreas on Main Price Panel
    var mlData = [
      {
        yAxis: pc,
        lineStyle: { type: 'dashed', color: dark ? '#64748b' : '#94a3b8', width: 1.1 },
        label: { show: true, position: 'insideStartTop', formatter: '昨收 0.00%', color: ink, fontSize: 10 }
      },
      {
        xAxis: t0,
        lineStyle: { type: 'dashed', color: '#2563eb', width: 1.5 },
        label: { show: true, position: 'insideEndTop', formatter: '决策点 T0 (' + sess.t[t0] + ')', color: '#2563eb', fontWeight: 'bold', fontSize: 10.5 }
      }
    ];
    if (p.orb) {
      mlData.push({
        yAxis: cur.setup.orbHi,
        lineStyle: { type: 'dotted', color: '#0d9488', width: 1.2 },
        label: { show: true, position: 'insideEndTop', formatter: 'ORB高 ' + cur.setup.orbHi.toFixed(2), color: '#0d9488', fontSize: 9.5 }
      });
      mlData.push({
        yAxis: cur.setup.orbLo,
        lineStyle: { type: 'dotted', color: '#0d9488', width: 1.2 },
        label: { show: true, position: 'insideEndBottom', formatter: 'ORB低 ' + cur.setup.orbLo.toFixed(2), color: '#0d9488', fontSize: 9.5 }
      });
    }
    if (state.revealed) {
      var stopVal = cur.userDir === -1 ? cur.setup.stopShort : cur.setup.stopLong;
      var stopLbl = cur.userDir === -1 ? '1.5×ATR空头止损 ' : '1.5×ATR多头止损 ';
      mlData.push({
        yAxis: stopVal,
        lineStyle: { type: 'dashed', color: '#dc2626', width: 1.1 },
        label: { show: true, position: 'insideStartBottom', formatter: stopLbl + stopVal.toFixed(2), color: '#dc2626', fontSize: 9.5 }
      });
    }

    var maData = [];
    if (state.revealed) {
      var retWin = (sess.c[endIdx] / sess.c[t0] - 1) * 100;
      maData.push([
        { xAxis: t0, itemStyle: { color: retWin >= 0 ? 'rgba(18,135,74,0.09)' : 'rgba(200,50,43,0.09)' } },
        { xAxis: endIdx }
      ]);
    }

    var series = [];
    if (state.viewMode === 'candle') {
      series.push({
        name: '5m K线', type: 'candlestick', xAxisIndex: 0, yAxisIndex: 0, data: ohlc,
        itemStyle: { color: ud.up, color0: ud.dn, borderColor: ud.up, borderColor0: ud.dn },
        markLine: { silent: true, symbol: 'none', data: mlData },
        markArea: maData.length ? { silent: true, data: maData } : undefined
      });
    } else {
      series.push({
        name: '分时现价', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: linePx,
        showSymbol: false, smooth: false,
        lineStyle: { width: 2.2, color: dark ? '#60a5fa' : '#2563eb' },
        itemStyle: { color: dark ? '#60a5fa' : '#2563eb' },
        areaStyle: {
          color: {
            type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: dark ? 'rgba(96,165,250,0.22)' : 'rgba(37,99,235,0.16)' },
              { offset: 1, color: 'rgba(37,99,235,0.01)' }
            ]
          }
        },
        markLine: { silent: true, symbol: 'none', data: mlData },
        markArea: maData.length ? { silent: true, data: maData } : undefined
      });
    }

    if (p.vwap) {
      series.push({
        name: 'VWAP 均价', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: ind.vwap,
        showSymbol: false, lineStyle: { width: 2.0, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' }
      });
    }
    if (p.bands) {
      series.push({
        name: 'VWAP ±1σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: ind.up1,
        showSymbol: false, lineStyle: { width: 1.0, type: 'dashed', color: 'rgba(139,92,246,0.55)' }, itemStyle: { color: '#8b5cf6' }
      });
      series.push({
        name: 'VWAP -1σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: ind.dn1,
        showSymbol: false, lineStyle: { width: 1.0, type: 'dashed', color: 'rgba(139,92,246,0.55)' }, itemStyle: { color: '#8b5cf6' },
        legendHoverLink: false
      });
      series.push({
        name: 'VWAP ±2σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: ind.up2,
        showSymbol: false, lineStyle: { width: 1.0, type: 'dotted', color: 'rgba(225,29,72,0.50)' }, itemStyle: { color: '#e11d48' }
      });
      series.push({
        name: 'VWAP -2σ', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: ind.dn2,
        showSymbol: false, lineStyle: { width: 1.0, type: 'dotted', color: 'rgba(225,29,72,0.50)' }, itemStyle: { color: '#e11d48' },
        legendHoverLink: false
      });
    }
    if (p.ema) {
      series.push({
        name: 'EMA9', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: ind.ema9,
        showSymbol: false, lineStyle: { width: 1.2, color: '#0ea5e9' }, itemStyle: { color: '#0ea5e9' }
      });
      series.push({
        name: 'EMA21', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: ind.ema21,
        showSymbol: false, lineStyle: { width: 1.2, color: '#a855f7' }, itemStyle: { color: '#a855f7' }
      });
    }

    // Panel 2: Volume + U-Shaped Normal Curve
    series.push({
      name: '5m 成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 2, data: volBars, barMaxWidth: 8
    });
    if (p.uvol) {
      series.push({
        name: 'U型历史中位量', type: 'line', xAxisIndex: 1, yAxisIndex: 2, data: uBarLine,
        showSymbol: false, smooth: true,
        lineStyle: { width: 1.4, type: 'dashed', color: '#d97706' }, itemStyle: { color: '#d97706' }
      });
    }

    // Panel 3: 5m Wilder RSI(14)
    if (showRsi) {
      series.push({
        name: '5m RSI(14)', type: 'line', xAxisIndex: 2, yAxisIndex: 3, data: ind.rsi,
        showSymbol: false, lineStyle: { width: 1.5, color: '#7c3aed' }, itemStyle: { color: '#7c3aed' },
        markLine: {
          silent: true, symbol: 'none', label: { show: false },
          data: [
            { yAxis: 70, lineStyle: { type: 'dashed', color: '#dc2626', width: 1 } },
            { yAxis: 30, lineStyle: { type: 'dashed', color: '#059669', width: 1 } }
          ]
        }
      });
    }

    var legendNames = [state.viewMode === 'candle' ? '5m K线' : '分时现价'];
    if (p.vwap) legendNames.push('VWAP 均价');
    if (p.bands) legendNames.push('VWAP ±1σ', 'VWAP ±2σ');
    if (p.ema) legendNames.push('EMA9', 'EMA21');
    legendNames.push('5m 成交量');
    if (p.uvol) legendNames.push('U型历史中位量');
    if (showRsi) legendNames.push('5m RSI(14)');

    ch.setOption({
      backgroundColor: 'transparent',
      animationDuration: 260,
      legend: { top: 0, type: 'scroll', data: legendNames, textStyle: { color: ink, fontSize: 10.5 } },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        formatter: function (ps) {
          if (!ps || !ps.length) return '';
          var idx = ps[0].dataIndex;
          var hm = sess.t[idx] || '';
          if (idx > limit) {
            var uVal = uBarRaw[idx];
            return '<b>' + hm + '</b>（待揭晓时段）' + (uVal ? ('<br>历史同分钟中位量：' + fmtVol(uVal)) : '');
          }
          var pxC = sess.c[idx];
          var pct = (pxC / pc - 1) * 100;
          var lines = [
            '<b>' + hm + (idx === t0 ? ' · 决策点 T0' : '') + '</b>',
            '开 ' + sess.o[idx].toFixed(2) + ' · 高 ' + sess.h[idx].toFixed(2) + ' · 低 ' + sess.l[idx].toFixed(2) + ' · 收 <b>' + pxC.toFixed(2) + '</b> (' + fmtSgn(pct, 2, '%') + ')'
          ];
          if (ind.vwap[idx] !== null) {
            var vd = (pxC / ind.vwap[idx] - 1) * 100;
            lines.push('VWAP：<b>' + ind.vwap[idx].toFixed(2) + '</b>（偏离 ' + fmtSgn(vd, 2, '%') + '）');
          }
          lines.push('5m 成交量：<b>' + fmtVol(sess.v[idx]) + '</b>' + (uBarRaw[idx] ? ('（同分钟中位 ' + fmtVol(uBarRaw[idx]) + '）') : ''));
          if (showRsi && ind.rsi[idx] !== null) lines.push('5m RSI(14)：<b>' + ind.rsi[idx].toFixed(1) + '</b>');
          return lines.join('<br/>');
        }
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: grids,
      xAxis: xAxes,
      yAxis: yAxes,
      series: series
    }, true);
  }

  function pickRound() {
    var pool = state.index.items.filter(function (x) { return state.mkt === 'ALL' || x.m === state.mkt; });
    if (!pool.length) return;

    var chosen = null;
    for (var tries = 0; tries < 80; tries++) {
      var item = pool[Math.floor(Math.random() * pool.length)];
      var sData = state.shards[item.m] && state.shards[item.m][item.c];
      if (!sData || !sData.sessions || !sData.sessions.length) continue;
      var sess = sData.sessions[Math.floor(Math.random() * sData.sessions.length)];
      var n = sess.c.length;
      if (n < 36) continue;

      // Pick natural intraday decision point T0 (between 35% and 65% of session, leaving >= 12 bars ahead)
      var loIdx = Math.max(15, Math.floor(n * 0.34));
      var hiIdx = Math.min(n - 13, Math.floor(n * 0.66));
      if (hiIdx <= loIdx) continue;
      var t0 = loIdx + Math.floor(Math.random() * (hiIdx - loIdx + 1));
      var setup = analyzeIntradayT0(sess, sData, t0, item.m);

      // Optional strictly-PIT scenario filter (zero look-ahead!)
      if (state.scenario === 'gap' && Math.abs(setup.gapPct) < 0.9) continue;
      if (state.scenario === 'orb' && !(setup.aboveOrb || setup.belowOrb || setup.falseUpOrb || setup.falseDnOrb)) continue;
      if (state.scenario === 'ext' && !(Math.abs(setup.vz) >= 1.5 || setup.er >= 0.38 || setup.rsiVal >= 70 || setup.rsiVal <= 30)) continue;

      var endIdx = state.horizon === '60m' ? Math.min(n - 1, t0 + 12) : (n - 1);
      chosen = { item: item, stockData: sData, sess: sess, t0: t0, endIdx: endIdx, setup: setup, userDir: null };
      break;
    }

    // Fallback to any valid session if scenario filter was tight
    if (!chosen) {
      var it0 = pool[Math.floor(Math.random() * pool.length)];
      var sd0 = state.shards[it0.m][it0.c];
      var se0 = sd0.sessions[Math.floor(Math.random() * sd0.sessions.length)];
      var t0f = Math.floor(se0.c.length * 0.48);
      chosen = {
        item: it0, stockData: sd0, sess: se0, t0: t0f,
        endIdx: state.horizon === '60m' ? Math.min(se0.c.length - 1, t0f + 12) : (se0.c.length - 1),
        setup: analyzeIntradayT0(se0, sd0, t0f, it0.m), userDir: null
      };
    }

    state.cur = chosen;
    state.revealed = false;
    var hzTxt = state.horizon === '60m' ? ('未来 60 分钟（至 ' + chosen.sess.t[chosen.endIdx] + '）') : ('盯盘至收盘（' + chosen.sess.t[chosen.endIdx] + '）');
    document.getElementById('roundTitle').textContent = '匿名分时 #' + (state.hist.length + 1) + ' · 当前 ' + chosen.sess.t[chosen.t0] + ' · 预测' + hzTxt;
    document.getElementById('coachBox').style.display = 'none';
    ['btnLong', 'btnFlat', 'btnShort'].forEach(function (id) { document.getElementById(id).disabled = false; });
    document.getElementById('btnNext').style.display = 'none';

    renderClues();
    renderIndicatorBar();
    renderChart();
  }

  function buildIntradayEmpiricalCard(setupKey) {
    var emp = (state.index && state.index.empirical) || {};
    var st = (emp.setups && emp.setups[setupKey]) || emp.baseline || { n: 0, win_c: 50, avg_c: 0, med_c: 0, win_60: 50, avg_60: 0 };
    var base = emp.baseline || { n: 4418, win_c: 46.0, avg_c: -0.019, med_c: -0.048, win_60: 43.0, avg_60: -0.009 };
    var is60 = state.horizon === '60m';
    var w = is60 ? st.win_60 : st.win_c;
    var avg = is60 ? st.avg_60 : st.avg_c;
    var bw = is60 ? base.win_60 : base.win_c;
    var bavg = is60 ? base.avg_60 : base.avg_c;
    var hzLbl = is60 ? '未来 60 分钟' : 'T0 至收盘';

    var FIT_MAP = {
      gap_crap: '适用：高开超 1% 后放量跌破 VWAP 且反抽受阻；失效：大盘突发政策利好或迅速放量重新站回 VWAP 上方。',
      gap_reclaim: '适用：低开后出现承接底背离并带量站稳 VWAP；失效：无量弱反抽后二次跌破开盘低点。',
      ext_dn: '铁律：振幅已超 1×ADR 且压在 -2σ 下方代表机构单边出货日（TWAP 派发），宁可顺势或空仓，严禁左侧硬接飞刀！',
      ext_up: '铁律：单边趋势加速日忌逆势摸顶做空；若想顺势参与宜等待回踩 EMA9/VWAP 缩量企稳并严守 1.5×ATR 止损。',
      rsi_hi_trend: '破除散户迷思：在高效趋势日 (ER>0.35) 中，5m RSI>70 代表机构持续扫货动量，并非见顶做空信号！',
      orb_trap_up: '适用：早盘冲破 ORB-30m 高点后留下长上影并跌回箱体+VWAP 下方，追高资金被迫日内止损。',
      orb_trap_dn: '适用：盘中下破 ORB-30m 低点扫掉止损后快速收回并站上 VWAP，典型日内洗盘反攻。',
      orb_brk_up: '适用：时段校准量比 CumRVOL>1.2x 确认的真突破；失效：缩量突破或大盘同步跳水。',
      orb_brk_dn: '适用：放量有效跌破开盘低点且受制于下行 VWAP；失效：逼近昨日强支撑或极端缩量止跌。',
      trend_up: '适用：高效率比单边稳步推升、回调不破 VWAP；失效：尾盘突发放巨量滞涨长上影。',
      trend_dn: '适用：高效率比阴跌、每次反抽均被 VWAP 压制；失效：尾盘空头集中回补突破下行趋势线。',
      vwap_bull: '适用：日内均价线稳步抬升、买盘占优；失效：窄幅横盘期反复穿插 VWAP（应降低仓位或观望）。',
      vwap_bear: '适用：日内均价线向下倾斜、筹码普遍浮亏；失效：跌至日内支撑且放量收复 VWAP。'
    };

    return {
      card: {
        name: state.cur.setup.setupName + '（' + hzLbl + '）',
        stat: '60D 真实 5m 实证（n=' + st.n + '）：' + hzLbl + '收涨概率 ' + w.toFixed(1) + '%（vs 基准 ' + fmtSgn(w - bw, 1, 'pt') + '），均收益 ' + fmtSgn(avg, 2, '%') + (!is60 ? ('，中位 ' + fmtSgn(st.med_c, 2, '%')) : '') + '。',
        fit: FIT_MAP[setupKey] || '结合 VWAP 站位、ORB-30m 边界与趋势效率比 ER 综合评估盈亏比。'
      },
      baseLine: '全部 45 只三地龙头任意' + hzLbl + '（n=' + base.n + '）：收涨 ' + bw.toFixed(1) + '%，均值 ' + fmtSgn(bavg, 2, '%')
    };
  }

  function submitChoice(dir) {
    if (state.revealed || !state.cur) return;
    state.revealed = true;
    var cur = state.cur;
    cur.userDir = dir;
    var sess = cur.sess;
    var t0 = cur.t0;
    var endIdx = cur.endIdx;
    var px0 = sess.c[t0];
    var pxEnd = sess.c[endIdx];
    var realRet = (pxEnd / px0 - 1) * 100;

    // Intraday flat band: ±0.25% (realistic for 1-3h intraday drift!)
    var flatBand = 0.25;
    var pnl = dir === 1 ? realRet : (dir === -1 ? -realRet : 0);
    var score, win, verdict;
    if (dir === 0) {
      win = Math.abs(realRet) <= flatBand || cur.setup.biasDir === 0;
      score = Math.abs(realRet) <= flatBand ? 0.85 : (cur.setup.biasDir === 0 ? 0.65 : 0.35);
      verdict = Math.abs(realRet) <= flatBand
        ? ('⏸ 纪律观望成功（后续仅波动 ' + fmtSgn(realRet, 2, '%') + '，避开噪音磨损）')
        : (cur.setup.biasDir === 0 ? ('⏸ 盘面无明确优势选择观望（后续 ' + fmtSgn(realRet, 2, '%') + '）') : ('⏸ 观望踏空单边波段（后续 ' + fmtSgn(realRet, 2, '%') + '）'));
    } else {
      win = pnl > 0;
      score = pnl >= 0.8 ? 1.0 : (pnl > 0 ? 0.78 : (pnl >= -0.35 ? 0.35 : 0.0));
      var actTxt = dir === 1 ? '做多' : '做空';
      verdict = (win ? '✅ ' : '❌ ') + actTxt + (win ? '命中' : '反向') + '：后续真实 ' + fmtSgn(realRet, 2, '%') + '（你的盈亏 ' + fmtSgn(pnl, 2, '%') + '）';
    }

    // Forward path forensics (MFE, MAE, and 1.5*ATR intraday stop hit timestamp)
    var mfe = 0, mae = 0, stopHitTime = null;
    var stopPx = dir === -1 ? cur.setup.stopShort : cur.setup.stopLong;
    for (var i = t0 + 1; i <= endIdx; i++) {
      var upMove = (sess.h[i] / px0 - 1) * 100;
      var dnMove = (sess.l[i] / px0 - 1) * 100;
      if (dir === -1) {
        if (-dnMove > mfe) mfe = -dnMove;
        if (-upMove < mae) mae = -upMove;
        if (stopHitTime === null && sess.h[i] >= stopPx) stopHitTime = sess.t[i];
      } else {
        if (upMove > mfe) mfe = upMove;
        if (dnMove < mae) mae = dnMove;
        if (stopHitTime === null && sess.l[i] <= stopPx) stopHitTime = sess.t[i];
      }
    }

    // 4-Quadrant Process x Outcome evaluation
    var processGood = (dir === cur.setup.biasDir) || (cur.setup.biasDir === 0 && dir === 0);
    var poCls, poTag, poMsg;
    if (processGood && win) {
      poCls = 'po-good-good';
      poTag = '🏆 好决策 × 好结果（可复制的日内正期望）';
      poMsg = '你的方向与 T0 微观结构优势（' + cur.setup.setupName + '）高度一致，并成功兑现收益。';
    } else if (processGood && !win) {
      poCls = 'po-good-bad';
      poTag = '🛡️ 好决策 × 坏结果（正常短期方差）';
      poMsg = '盘前结构完全支持你的选择（' + cur.setup.biasReason + '），但日内受突发订单流扰动走反。只要严守 1.5×ATR 日内止损，长期坚持这套纪律仍是正期望。';
    } else if (!processGood && win) {
      poCls = 'po-bad-good';
      poTag = '⚠️ 坏决策 × 好结果（警惕幸存者偏差！）';
      poMsg = '虽然本局侥幸赚到钱，但 T0 客观信号指向「' + cur.setup.setupName + '」（' + cur.setup.biasReason + '）。日内交易中偶发逆势赢钱最容易让人养成摸顶/接飞刀习惯！';
    } else {
      poCls = 'po-bad-bad';
      poTag = '📌 坏决策 × 坏结果（高价值纠错样本）';
      poMsg = '本局正好踩中典型日内误区：T0 已明确提示「' + cur.setup.setupName + '」——' + cur.setup.biasReason + '。记住这个盘面指纹，下次别再逆着机构算法方向下注！';
    }

    var res = WBGame.recordResult({
      gameId: 'intraday',
      win: win,
      score: score,
      pnl: pnl,
      skills: cur.setup.skills,
      processGood: processGood
    });

    state.hist.unshift({
      n: state.hist.length + 1,
      code: cur.item.c,
      name: cur.item.n,
      mkt: cur.item.m,
      dt: sess.d + ' ' + sess.t[t0],
      hz: state.horizon === '60m' ? '60m' : '收盘',
      act: dir === 1 ? '做多' : (dir === -1 ? '做空' : '观望'),
      ret: realRet,
      pnl: pnl
    });

    var hzTitle = state.horizon === '60m' ? ('至 ' + sess.t[endIdx] + ' (+60m)') : ('至收盘 ' + sess.t[endIdx]);
    document.getElementById('roundTitle').textContent = '揭晓：' + cur.item.n + ' (' + cur.item.c + ' · ' + cur.item.m + ' · ' + cur.item.s + ') · ' + sess.d + ' ' + sess.t[t0] + ' ' + hzTitle;
    ['btnLong', 'btnFlat', 'btnShort'].forEach(function (id) { document.getElementById(id).disabled = true; });
    document.getElementById('btnNext').style.display = 'inline-flex';

    renderChart();

    var empPack = buildIntradayEmpiricalCard(cur.setup.setupKey);
    var stopText = stopHitTime
      ? ('若设 1.5×ATR(5m) 止损（' + stopPx.toFixed(2) + '），将在 <b>' + stopHitTime + '</b> 触发日内风控离场')
      : ('全程未触及 1.5×ATR(5m) 止损位（' + stopPx.toFixed(2) + '），持仓结构完整');
    var pathHtml = '<div class="path-strip">' +
      '<span>同向最大浮盈 (MFE)：<b style="color:#12874a">+' + mfe.toFixed(2) + '%</b></span>' +
      '<span>同向最大浮亏 (MAE)：<b style="color:#c8322b">' + mae.toFixed(2) + '%</b></span>' +
      '<span>' + stopText + '</span>' +
    '</div>';

    var logicBullets = [
      '<b>本局核心形态</b>：' + cur.setup.setupName + ' — ' + cur.setup.biasReason + '。',
      '<b>VWAP 与筹码位置</b>：T0 现价 ' + px0.toFixed(2) + ' 位于 VWAP (' + cur.setup.vw.toFixed(2) + ') ' + (cur.setup.vz >= 0 ? '上方 ' : '下方 ') + fmtSgn(cur.setup.vz, 2, 'σ') + '，最终走至 ' + pxEnd.toFixed(2) + '（' + fmtSgn(realRet, 2, '%') + '）。',
      '<b>量能与日内格局</b>：时段校准量比 CumRVOL = ' + cur.setup.rvol.toFixed(2) + 'x，效率比 ER = ' + cur.setup.er.toFixed(2) + '（已走 ' + cur.setup.rngAdr.toFixed(2) + '×ADR），' + (cur.setup.er >= 0.38 ? '属于顺势延续型趋势日，切忌逆势摸顶/接飞刀。' : '属于多空博弈震荡型盘面，关注 VWAP 与 ORB-30m 边界真假突破。')
    ];

    WBCoach.renderCoach('coachBox', {
      win: win,
      verdict: verdict,
      eloDelta: res.delta,
      eloNow: res.elo,
      tierName: res.tier.name,
      desCode: cur.item.c,
      poHtml: '<div class="po-banner ' + poCls + '"><b>' + poTag + '</b><span>' + poMsg + '</span></div>',
      pathHtml: pathHtml,
      summary: '真实标的为 <b>' + cur.item.n + ' (' + cur.item.c + ' · ' + cur.item.s + ')</b>，交易日 <b>' + sess.d + '</b>。隔夜跳空 ' + fmtSgn(cur.setup.gapPct, 2, '%') + '，你在 <b>' + sess.t[t0] + '</b>（现价 ' + px0.toFixed(2) + '）选择<b>' + (dir === 1 ? '做多' : (dir === -1 ? '做空' : '观望')) + '</b>，后续' + hzTitle + '走至 <b>' + pxEnd.toFixed(2) + '（' + fmtSgn(realRet, 2, '%') + '）</b>。',
      indTitle: '📐 T0 十维日内微观结构 & v6.0 18维执行模型体检（客观事实）',
      indHtml: renderDiagHtml(cur.setup.rows),
      logic: logicBullets,
      empTitle: '📊 60D 真实 5m 大样本实证对照',
      empStatLabel: '60D 5m 实证',
      empirical: empPack.card,
      baseLine: empPack.baseLine
    });

    renderStatsAndHistory();
  }

  function renderStatsAndHistory() {
    var acc = WBGame.loadAccount();
    var g = (acc.byGame && acc.byGame.intraday) || { rounds: 0, wins: 0, eloDelta: 0 };
    var wr = g.rounds ? (g.wins / g.rounds * 100).toFixed(1) + '%' : '—';
    var avgPnl = state.hist.length ? (state.hist.reduce(function (a, b) { return a + b.pnl; }, 0) / state.hist.length) : null;
    var emp = (state.index && state.index.empirical) || {};

    var cards = [
      { l: '当前段位 / ELO', v: WBGame.getTier(acc.elo).icon + ' ' + acc.elo, s: WBGame.getTier(acc.elo).name },
      { l: '分时训练局数', v: String(g.rounds), s: '累计胜率 ' + wr },
      { l: '本会话均盈亏', v: avgPnl !== null ? fmtSgn(avgPnl, 2, '%') : '—', s: '当前连胜 ' + acc.streak + ' 局' },
      { l: '题库真实覆盖', v: (state.index ? state.index.sessions_stored : 0) + ' 日', s: (state.index ? state.index.count : 0) + ' 只三地龙头 5m 行情' },
      { l: '实证样本规模', v: String(emp.total_samples || 4418), s: '60D 严格 PIT 截点统计' },
      { l: '市场基准胜率', v: (emp.baseline ? emp.baseline.win_c : 46.0) + '%', s: '无条件至收盘收涨基准' }
    ];
    document.getElementById('statKpis').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    // ELO Curve
    var ch = getChart('chartEq');
    if (ch) {
      var dark = isDark();
      var ink = dark ? '#d8dee9' : '#3d4750';
      var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
      var eh = acc.eloHist || [1200];
      ch.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 16, top: 18, bottom: 26 },
        xAxis: { type: 'category', data: eh.map(function (_, i) { return '#' + i; }), axisLabel: { color: ink, fontSize: 10 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
        series: [{
          name: 'ELO', type: 'line', data: eh, smooth: true, showSymbol: false,
          lineStyle: { width: 2.2, color: '#2563eb' },
          areaStyle: { color: 'rgba(37,99,235,0.12)' }
        }]
      }, true);
    }

    if (state.hist.length >= 3) {
      var longCnt = state.hist.filter(function (x) { return x.act === '做多'; }).length;
      var shortCnt = state.hist.filter(function (x) { return x.act === '做空'; }).length;
      var winCnt = state.hist.filter(function (x) { return x.pnl > 0 || (x.act === '观望' && Math.abs(x.ret) <= 0.25); }).length;
      var diag = '本场 ' + state.hist.length + ' 局胜率 ' + Math.round(winCnt / state.hist.length * 100) + '% · 偏好：' +
        (longCnt > shortCnt * 1.8 ? '偏多头做多型（注意高开失守 VWAP 时敢于空仓/做空）' :
          (shortCnt > longCnt * 1.8 ? '偏空头逆势型（警惕单边趋势日被轧空）' : '多空均衡型（继续打磨 VWAP 与 ORB 纪律）'));
      document.getElementById('styleDiag').textContent = diag;
    }

    var ud = upDownColors();
    var tb = document.querySelector('#histTable tbody');
    tb.innerHTML = state.hist.slice(0, 30).map(function (r) {
      var rc = r.ret >= 0 ? ud.up : ud.dn;
      var pc = r.pnl > 0 ? '#12874a' : (r.pnl < 0 ? '#c8322b' : 'var(--ink3)');
      return '<tr style="cursor:pointer" data-des="' + r.code + '">' +
        '<td>#' + r.n + '</td>' +
        '<td><b>' + r.name + '</b> <span style="color:var(--ink3);font-size:11px">' + r.code + '</span></td>' +
        '<td>' + r.dt + '</td>' +
        '<td>' + r.hz + '</td>' +
        '<td>' + r.act + '</td>' +
        '<td style="color:' + rc + ';font-weight:700">' + fmtSgn(r.ret, 2, '%') + '</td>' +
        '<td style="color:' + pc + ';font-weight:700">' + fmtSgn(r.pnl, 2, '%') + '</td>' +
      '</tr>';
    }).join('');
    tb.querySelectorAll('tr[data-des]').forEach(function (tr) {
      tr.onclick = function () {
        window.open('https://kaizhu2.github.io/tools/des/?code=' + encodeURIComponent(tr.getAttribute('data-des')), '_blank', 'noopener');
      };
    });
  }

  function bindEvents() {
    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        state.mkt = b.getAttribute('data-m');
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        ensureShardsFor(state.mkt).then(pickRound);
      };
    });
    document.querySelectorAll('#hzBar .pill').forEach(function (b) {
      b.onclick = function () {
        state.horizon = b.getAttribute('data-h');
        document.querySelectorAll('#hzBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        pickRound();
      };
    });
    document.querySelectorAll('#modeBar .pill').forEach(function (b) {
      b.onclick = function () {
        state.viewMode = b.getAttribute('data-v');
        document.querySelectorAll('#modeBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        renderChart();
      };
    });
    document.querySelectorAll('#scenBar .pill').forEach(function (b) {
      b.onclick = function () {
        state.scenario = b.getAttribute('data-s');
        document.querySelectorAll('#scenBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        pickRound();
      };
    });

    document.getElementById('btnLong').onclick = function () { submitChoice(1); };
    document.getElementById('btnFlat').onclick = function () { submitChoice(0); };
    document.getElementById('btnShort').onclick = function () { submitChoice(-1); };
    document.getElementById('btnNext').onclick = pickRound;

    document.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.key === '1') submitChoice(1);
      else if (e.key === '2') submitChoice(0);
      else if (e.key === '3') submitChoice(-1);
      else if (e.key === ' ' && state.revealed) { e.preventDefault(); pickRound(); }
      else if (e.key === 'v' || e.key === 'V') {
        state.viewMode = state.viewMode === 'tape' ? 'candle' : 'tape';
        document.querySelectorAll('#modeBar .pill').forEach(function (x) { x.classList.toggle('on', x.getAttribute('data-v') === state.viewMode); });
        renderChart();
      }
    });

    var onThemeI = function () { renderChart(); renderStatsAndHistory(); };
    var onColorI = function () { renderClues(); renderChart(); renderStatsAndHistory(); };
    window.addEventListener('desk-theme-change', onThemeI);
    window.addEventListener('wb-theme-change', onThemeI);
    window.addEventListener('desk-updown-change', onColorI);
    window.addEventListener('wb-color-change', onColorI);
  }

  function init() {
    bindEvents();
    WBFetch.fetchJSON('../data/intraday_index.json').then(function (idx) {
      state.index = idx;
      document.getElementById('asof').textContent = '5m 数据截至 ' + (idx.asof || idx.updated_at) + ' · ' + idx.count + ' 只龙头';
      return ensureShardsFor(state.mkt);
    }).then(function () {
      renderStatsAndHistory();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '日内分时数据加载失败：' + (err && err.message || err);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
