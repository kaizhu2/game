(function () {
  'use strict';

  // Auto-load v7.0 Unified Models (1,496-Stock Pure-Daily 24F + Intraday 20F + Multi-Horizon Earnings) for all games' T0 diagnosis & coaching
  var MODEL_V4 = null;
  (function loadV4Models() {
    var urls = ['../data/signal_models.json?v=70', './data/signal_models.json?v=70'];
    if (typeof window !== 'undefined' && window.WBFetch && typeof window.WBFetch.fetchJSON === 'function') {
      window.WBFetch.fetchJSON(urls).then(function (d) {
        if (d && d.daily_20d) { MODEL_V4 = d; if (typeof window !== 'undefined' && window.dispatchEvent) window.dispatchEvent(new Event('wbcoach-models-ready')); }
      }).catch(function () {});
      return;
    }
    if (typeof fetch !== 'function') return;
    (function tryNext(idx) {
      if (idx >= urls.length) return;
      fetch(urls[idx]).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        if (d && d.daily_20d) { MODEL_V4 = d; if (typeof window !== 'undefined' && window.dispatchEvent) window.dispatchEvent(new Event('wbcoach-models-ready')); }
      }).catch(function () { tryNext(idx + 1); });
    })(0);
  })();
  function getModelsV4() { return MODEL_V4; }
  function _sigmoid(z) { return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z)))); }
  function _clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function _zTanh(val, mu, sd, cap) {
    if (val === null || val === undefined || !isFinite(val)) return 0;
    var c = cap || 4.0;
    return c * Math.tanh(((val - mu) / Math.max(1e-6, sd)) / c);
  }
  function _getPitBenchRet(mod, mkt, dt, lagDays, overrideBs) {
    var bs = overrideBs || (mod && mod.bench_series && mod.bench_series[mkt]);
    if (bs && Array.isArray(bs.d) && Array.isArray(bs.v) && bs.d.length > lagDays && dt) {
      var dts = bs.d, vals = bs.v, lo = 0, hi = dts.length - 1, idx = -1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (dts[mid] <= dt) { idx = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (idx >= lagDays && vals[idx - lagDays] > 0) return (vals[idx] / vals[idx - lagDays] - 1) * 100;
    }
    var fb = lagDays <= 25 ? (mod && mod.bench_ret20) : (mod && mod.bench_ret60);
    return (fb && isFinite(fb[mkt])) ? fb[mkt] : 0;
  }

  // 100% Verified 5Y Empirical Benchmark Stats computed directly on game/data/daily_{US,HK,A}.json (150 leaders)
  var BASE_20D = '基准（全部 150 龙头任意 20D/1个月，n=7,018）：胜率 52.6%，均值 +2.09%，中位 +0.66%';
  var BASE_60D = '基准（全部 150 龙头任意 60D/3个月，n=7,018）：胜率 56.9%，均值 +6.56%，中位 +2.70%';
  var EMPIRICAL_20D = {
    bull_ma_macd: {
      name: '均线多头 (C>MA20>MA60) + MACD 零轴上多头（20D / 1个月）',
      stat: '5Y 实证（n=1,559）：未来 20D 胜率 53.2%（+0.6pt），均值 +2.35%（中位 +0.88%），顺势结构温和占优。',
      fit: '适用：MA20 斜率向上、乖离率 <8% 的健康主升段。失效：短期乖离过大时 1 个月内常先回踩 MA20 消化获利盘。'
    },
    bear_ma_macd: {
      name: '均线空头排列 (C<MA20<MA60) + MACD 零轴下弱势（20D / 1个月）',
      stat: '5Y 实证（n=1,347）：未来 20D 胜率 51.7%（跑输基准 -0.9pt，中位仅 +0.62%）——空头排列在 1 个月内确具顺势压制，超过 2–3 个月则易被龙头均值回归抵消。',
      fit: '适用：1 个月波段避险/逢反抽 MA20 减仓或轻仓试空。失效：同时跌破 BOLL 下轨且 RSI≤32 时短线极易触发技术性反抽。'
    },
    boll_oversold: {
      name: 'BOLL 下轨跌破 + Wilder RSI(14) ≤ 32 超跌共振（20D / 1个月）',
      stat: '5Y 实证（n=215）：未来 20D 胜率高达 63.7%（超基准 +11.1pt！），均值 +5.41%，中位 +3.49%（基准的 5.3 倍），是 1 个月窗口最锋利的技术面共振信号。',
      fit: '适用：核心龙头因短线情绪/流动性错杀触及下轨，伴随缩量止跌或长下影承接。失效：业绩暴雷下跌中继（务必设 2×ATR 硬止损）。'
    },
    overbought_bias: {
      name: '短线超买破除误区：Wilder RSI ≥ 72 + MA20 乖离 ≥ +8%（20D / 1个月）',
      stat: '5Y 破除迷思（n=233）：未来 20D 胜率仍达 54.9%（+2.3pt），均值 +3.90%（中位 +1.97%）——强动量龙头 1 个月内惯性仍在，盲目做空极易被轧空！',
      fit: '科学用法：高 RSI/高乖离代表「追高回撤波动大、盈亏比变差」，应等回踩 MA5/MA20 缩量企稳再介入，切忌无脑逆势摸顶做空。'
    },
    macd_div: {
      name: 'MACD 顶/底背离的 1 个月真实统计边界（20D）',
      stat: '5Y 实证（20D）：顶背离（n=288）后 20D 仍有 59.0% 上涨（但均值压缩至 +1.56%，上涨斜率显著放缓）；底背离（n=256）胜率仅 48.8%（中位 -0.35%），单靠底背离抄底常「背了又背」。',
      fit: '买方用法：背离是「减速预警」而非独立开仓信号——顶背离等跌破 MA20 减仓，底背离等放量站回 MA20 右侧确认。'
    },
    vol_breakout: {
      name: '放量突破 60D 前高（5D/20D 量比 ≥ 1.4x · 20D 反直觉实证）',
      stat: '5Y 反直觉实证（n=36）：放量创 60D 新高后未来 20D 胜率仅 44.4%（跑输基准 -8.2pt，中位 -0.73%），而拉长到 60D 才回升至 61.1%！',
      fit: '核心交易课：直接追高突破极易在 1 个月内遭遇「回踩颈线洗盘」；机构更偏好突破后 3–10 日缩量回踩前高支撑不破的二次买点。'
    },
    crash_right: {
      name: '腰斩股（回撤 >40%）1 个月短线反抽统计（20D）',
      stat: '5Y 实证（20D）：无论站回 MA20（胜率 50.3%，中位 +0.49%）或水下硬接（51.4%，中位 +0.57%），1 个月内极难区分「死猫跳」与「真大底」，须结合 BOLL 下轨+RSI 超卖或延长至 60D/180D 观察右侧确认。',
      fit: '适用：超跌后短线博弈技术性反抽需快进快出并严守 2×ATR 止损；真正区分黄金坑与价值陷阱建议切至 3 个月(60D) 或 9 个月(180D) 视角。'
    }
  };
  var EMPIRICAL = {
    bull_ma_macd: {
      name: '均线多头 (C>MA20>MA60) + MACD 零轴上多头',
      stat: '5Y 实证（n=1,711）：未来 60D 胜率 56.5%，均值 +5.83%（中位 +2.18%，盈亏比 1.56x）；较基准（54.2% / +5.03%）具备温和顺势正期望。',
      fit: '适用：均线斜率向上、MA20 乖离率 <8% 且成交额温和放大的主升段。失效：高位放巨量滞涨或箱体无趋势震荡市（易反复假金叉）。'
    },
    bear_ma_macd: {
      name: '均线空头排列 (C<MA20<MA60) + MACD 零轴下弱势',
      stat: '5Y 反直觉实证（n=1,489）：龙头股空头排列后 60D 仍有 56.0% 概率反弹（均值 +5.88%，中位 +2.49%）。说明对核心蓝筹「无脑顺空头追空」并不占优！',
      fit: '买方纪律：空头排列首要价值是「规避左侧早接与控制多头仓位」；若要做空，必须叠加「放量破位 + 基本面下修」，避免在极端超卖处被均值回归轧空。'
    },
    boll_oversold: {
      name: 'BOLL 下轨跌破 + Wilder RSI(14) ≤ 32 超跌共振',
      stat: '5Y 实证（n=236）：未来 60D 胜率 59.7%（超基准 +5.5pt），均值 +7.97%，中位 +4.19%（基准的 2.4 倍），盈亏比 1.79x，是全库显著度最高的左侧共振信号之一。',
      fit: '适用：核心龙头因流动性/情绪错杀触发下轨极端偏离，且出现缩量止跌或长下影承接。失效：业绩断崖下修的下跌中继（需设 2×ATR 硬止损）。'
    },
    overbought_bias: {
      name: '短线超买破除误区：Wilder RSI ≥ 72 + MA20 乖离率 ≥ +8%',
      stat: '5Y 破除散户迷思（n=247）：60D 胜率 55.5%，均值高达 +9.81%（盈亏比 1.95x），但中位数仅 +1.76%——呈现显著右偏分化！',
      fit: '科学解读：RSI>70 绝非「必跌做空」信号，强趋势龙头常进入高位钝化继续拉升；高乖离率的真实含义是「短线追高盈亏比恶化、回撤波动大」，正确做法是等回踩 MA5/MA20 再介入。'
    },
    macd_div: {
      name: 'MACD 顶/底背离的真实统计边界',
      stat: '5Y 实证：MACD 顶背离（n=306）后 60D 胜率 54.2%（+4.86%）；底背离（n=282）后 60D 胜率仅 50.0%（中位 -0.04%），单看背离常出现「背了又背」。',
      fit: '买方用法：背离是「预警灯」而非「触发器」——顶背离需配合跌破 MA20 或放量长上影减仓；底背离必须等重新站上 MA20 确认趋势拐点再加仓。'
    },
    vol_breakout: {
      name: '放量突破 60D 前高（5D/20D 量比 ≥ 1.4x）',
      stat: '5Y 实证（n=38）：未来 60D 胜率 57.9%，均值 +5.35%（中位 +2.55%）；缩量假突破与窄幅布林假突破（n=57）均值仅 -0.17%。',
      fit: '适用：突破当日实体阳线收盘站稳前高上方、量能温和持续放大且 3 日回踩不破颈线。失效：单日脉冲放巨量收长上影（资金借突破派发）。'
    },
    crash_right: {
      name: '腰斩股（回撤 >40%）右侧站回 MA20 确认法',
      stat: '5Y 实证：腰斩后站回 MA20 再介入（n=131）180D 胜率 64.1%、中位收益 +18.57%（均值 +29.67%）；仍在 MA20 下方硬接（n=270）胜率 57.4%、中位仅 +7.23%，右侧确认将中位收益抬升 +11.3pt！',
      fit: '适用：经历充分杀估值/杀筹码、底部放量换手后重新站稳 MA20 的困境反转。失效：缩量阴跌通道中的弱反抽（未突破下降趋势线与 MA20）。'
    },
    pair_rel: {
      name: '同行业配对（剥离板块 Beta：相对强弱 + 均线/动能剪刀差）',
      stat: '多空配对核心：剥离大盘与行业 Beta 后，6M 超额取决于「相对价格强弱斜率 + 均线多空分化 + 量价资金流向」的综合优势。',
      fit: '适用：同板块龙头与二线标的分化期（强弱剪刀差持续扩大）。失效：极端超跌低质股在政策/流动性反转时出现短期逼空切换。'
    },
    ern_pead: {
      name: 'v7.0 多提前期五维严格 PIT 财报实证（量价拥挤 + 波动/期权曲面 + 卖方预期 + 做空/两融 + ROE动能）',
      stat: '2,226 宗美/港/A 5年纯 PIT 财报（2026 盲测 n=456，IS锁定分位 + 市场分级披露滞后：SI 美-12d/港-8d/A-2d，FA 真实公告日优先或美+45d/港A+91d，前季 r1w 严格满 8 自然日实现滞后，期权 d<T0）：D-0 T+1 方向 OOS IC 达 +0.135（美 +0.154 / 港 +0.129 / A +0.012 三市场全正，Q5-Q1 +3.02%）、T+5 OOS IC +0.086、5D 波动爆炸 OOS IC +0.389（Q5 均幅 10.8% / ≥8%概率 54.5% vs Q1 仅 3.5%）；D-5 T+1 +0.123 / T+5 +0.106；D-23+ 远期方向无优势，诚实降级为仅参考波动走廊。',
      fit: '卖方绩前 1M 突击上调目标价与绩前量能/短期波动脉冲（RV5/20、VRP）是「见光死」核心诱因；低预期折价空间（TP/PX）+ 低波清洁筹码 + ROE 环比改善更易走出绩后正向修复。'
    },
    sprint_timing: {
      name: '日线高频择时 vs 机械均线 vs 买入持有（震荡磨损实证）',
      stat: '5Y 实证（100D 窗口，n=3,341）：机械 MA5>MA20 策略均收益 +5.07%（胜率 50.5%，盈亏比 1.92x），低于躺平持有 +8.52%（胜率 56.8%，盈亏比 1.76x）约 -3.45%（震荡磨损税）。',
      fit: '核心启示：均线择时的真正价值不是「每波都跑赢牛市」，而是以可控的震荡磨损换取「高盈亏比（1.92x vs 1.76x）与极端熊市保命」；切忌在无趋势横盘期加杠杆高频追涨杀跌。'
    },
    diamond_psych: {
      name: '行为金融防线：用结构止损线（MA20/MA60）对抗处置效应',
      stat: '处置效应（Shefrin & Statman）：散户倾向过早卖出盈利股（锁定确定感）却死扛亏损股（厌恶实现亏损），导致「小赚大亏」的负偏态分布。',
      fit: '科学解法：将「情绪决定」替换为「结构规则」——只要未放量有效跌破 MA60 季线/2×ATR 止损位，允许盈利奔跑；一旦放量有效跌破且反抽受阻，机械执行止损。'
    },
    wordle_fp: {
      name: '蓝筹财务指纹与股性映射（ROE × 毛利率 × 估值 × 弹性）',
      stat: '买方基本面直觉：高 ROE + 高毛利通常对应宽护城河消费/软件/半导体龙头；低 PE + 高股息对应成熟现金牛；5Y 最大回撤刻画行业周期属性。',
      fit: '训练目标：将核心标的的财务结构与 1 年日 K 趋势性格建立长期肌肉记忆，避免把周期股当成长股做右侧、或把成长股按静态 PE 误判为昂贵。'
    },
    draft_factor: {
      name: '季度风格因子轮动与拥挤度均值回归',
      stat: '机构多因子实证：单一热门风格在季度维度常受「拥挤度抬升 → 均值回归」冲击；将低相关风格（质量/自由现金流 + 预期上修 + 适度动量/低波）哑铃配置能显著提升风险调整后超额。',
      fit: '适用：跨季度组合风格暴露管理与再平衡。失效：宏观利率/政策发生剧烈拐点时，全市场风格可能在 2–4 周内暴力切换。'
    }
  };

  var GLOSSARY_ITEMS = [
    {
      k: 'MA 均线 (5/20/60) & 乖离率',
      what: '黄线 MA5（短线节奏）、紫线 MA20（月线生命线）、蓝虚线 MA60（季线中期趋势）。',
      read: '多头排列（价 > MA20 > MA60 且 MA20 向上）代表中期顺风；MA20 乖离率超过 +10% 表示短线拉升过快，追高盈亏比变差，宜等回踩 MA5/MA20。',
      trap: '横盘震荡期均线缠绕，金叉死叉频繁失效——先看 MA20 斜率，斜率走平时降低均线信号权重。'
    },
    {
      k: 'BOLL 布林带 (20, 2σ) & 带宽收口',
      what: '中轨为 MA20，上下红/绿虚线为 ±2 倍 20 日标准差，刻画价格的统计波动走廊。',
      read: '带宽极度收窄（20D 带宽分位 <25%）代表波动率压缩蓄势，往往孕育方向性变盘；股价跌破下轨 + RSI<32 是 5Y 实证高胜率（59.7%）超跌共振区。',
      trap: '强趋势行情会「沿上轨漫步」或「沿下轨阴跌」，触及上轨绝不等于必须做空！'
    },
    {
      k: 'MACD (12, 26, 9) & 顶底背离',
      what: 'DIF（快线）与 DEA（慢线）衡量趋势加速度，红绿柱 = 2×(DIF-DEA) 衡量动能强弱。',
      read: '零轴上方为多头主导区，零轴下为空头区；价格创新高而 DIF 走低为「顶背离」（上涨动能衰竭），价格创新低而 DIF 抬高为「底背离」。',
      trap: '5Y 实证显示单看底背离胜率仅 50%（常「背了又背」），背离只能当预警，必须等价格站回/跌破 MA20 右侧确认。'
    },
    {
      k: 'Wilder RSI (14)',
      what: '采用经典 Wilder 指数平滑法计算近 14 日涨跌相对强弱（0–100），70/30 为常见参考线。',
      read: 'RSI < 30 且伴随布林下轨/缩量止跌时，左侧反弹盈亏比显著改善；RSI 在 50 上方回踩不破 45 往往是强势股健康洗盘。',
      trap: '破除「RSI>70 必跌做空」迷思：5Y 实证 RSI≥72 均值收益仍达 +9.81%，代表高动量而非必跌，应防追高而非逆势盲空。'
    },
    {
      k: '成交额、OBV 与 K 线微结构',
      what: '成交额反映真实资金参与度，5D/20D 量比 >1.3x 为放量；OBV 累计涨跌日成交量验证资金趋势。',
      read: '健康上涨应「放量阳线突破、缩量阴线回踩」；低位放量长下影（锤子线）代表恐慌承接，高位放巨量长上影（射击之星）警惕资金派发。',
      trap: '无量反弹（价涨 OBV 走平/下行）往往缺乏机构持续买盘，容易在 MA20/前高阻力位回落。'
    },
    {
      k: 'ATR(14) 波动率与科学止损',
      what: 'ATR（平均真实波幅）衡量日均正常波动幅度（含跳空），避免用固定百分比止损被正常震荡洗出。',
      read: '机构常用「入场价 ± 2×ATR」或「关键支撑位下方 0.5×ATR」设止损，并要求潜在盈利空间 / 止损空间（盈亏比 R/R）≥ 1.5x。',
      trap: '单笔信号胜率仅 55%–60%，真正决定长期曲线的是「看错时用 ATR/结构止损截断亏损，看对时拿住主升」。'
    }
,
    {
      k: 'v7.0 纯日线 20D 三地体制专精模型 (1,496股 · OOS IC +0.113)',
      what: '扩容至 1,496 股 5Y 全市场分片（IS 16.9万 / 冻结 OOS 86,527 宗，PIT 流动性底 10% 剔除 + 24 维纯日线 + 实时续接 PIT 市场基准），按市场真实体制锁定 IS 先验：美股标普蓝筹遵循 20D 回踩/超卖体制，港/A 遵循低波高质量趋势 + 波动调整超额体制，搭配尾部保留平滑（4·tanh(z/4)）与分市场 IS 锁五分位。',
      read: '1.5 年冻结盲测（>2025-06-27，n=86,527）全池 OOS IC +0.1127（周度横截面 IC +0.0862 / ICIR 0.419），美(+0.056)/港(+0.147)/A(+0.107) 三地全正，全池/港/A Q1→Q5 胜率与扣费净收益均严格单调（Q5−Q1 净价差 +3.24%）。',
      trap: '切忌把美股标普蓝筹与港/A 题材股硬套同一套低波符号先验，也切忌用静态旧基准日期倒扣实盘涨跌幅。'
    },
    {
      k: 'v7.0 BH-FDR 门禁狙击与防追高场景 (q<0.01 · Jaccard 去重)',
      what: '通过 Benjamini-Hochberg FDR 多重检验纠偏（q<0.01）、冻结 OOS 大样本门禁（日K n≥100 / 日内 n≥60 / 财报 n≥30）、真实双边成本净正期望与 Jaccard≤0.55 去重，系统筛出 8 个日K（5 做多 + 3 避坑）、8 个日内执行/防追高与 12 个财报场景，100% 写入 signal_models.json 零前端硬编码。',
      read: '日K 代表做多：超跌蓝筹深度回踩（OOS 57.0%/净+2.21%/n=6409）、高信噪比流畅主升（54.8%/净+2.96%/n=5617）、下轨超卖承接（56.4%/净+1.29%/n=4166）；代表避坑：Q1 游资爆量脉冲（66.5%跌/-4.66%/n=2472）、港股高波题材（63.0%跌/-3.48%/n=6774）。',
      trap: '未通过 FDR 或扣费净期望的规则（如跳空低开弱承接等）已诚实淘汰，绝不在页面上夸大展示。'
    },
    {
      k: 'v7.0 日内 20 维盘口 × 严格 D-1 执行模型 (OOS IC +0.090)',
      what: '在 18F 基础上新增经 OOS 验真的 15m 放量方向脉冲（vs_dir）与日内极值位置防追高（rng_pos），升级为 20 维全长度模型（含独立 +60m 权重，严格美东/北京时间对齐，零未来泄露）。',
      read: '冻结 OOS（n=3,663）全池 IC 升至 +0.0901（+60m IC +0.0535，日度截面 IC +0.0511），美(+0.071)/港(+0.103)/A(+0.121) 三地全升，Q1→Q5 胜率与毛收益双 5/5 严格单调。因 Q5 毛收益（+0.13%）低于 20–55bps 双边成本，诚实定位为顺势择时降滑点与高开防追高执行工具。',
      trap: '把日内短线信号当成“独立高胜率日内策略”频繁 T+0 买卖，实盘必然被手续费与滑点吞噬；正确用法是日K定方向、日内找买点/避追高。'
    },
    {
      k: 'GK 低波 × 趋势信噪比 × FIP 连续动量 (v7.0 日K核心)',
      what: 'Garman-Klass 20D 波动率、ATR%、趋势信噪比（BBW/ATR）、FIP 60D 连续爬升动量与近 52W 新高比率，是港/A 跨周期最稳定的纯日线 alpha 支柱；美股标普蓝筹在 20D 维度则呈现深度回踩/超卖均值回归体制。',
      read: '流畅低波慢升（低 GK/ATR + 高趋势信噪比 + 高 FIP）在港/A OOS 显著跑赢高波题材脉冲；美股结合 60D 回撤与布林超卖修复，三地全池 OOS IC 升至 +0.1127。',
      trap: '把单日放巨量暴涨的彩票股误当“主升启动”追高——跨牛熊样本外实证高波脉冲在 20D 维度呈显著负收益。'
    },
    {
      k: 'v7.0 滚动多提前期财报模型 (D-0/D-5/D-15/D-30 严格 PIT)',
      what: '按距财报交易日自适应切换模型（IS 锁定分位 + 真实公告日优先或美+45d/港A+91d 财报滞后 + 前季 r1w 满 8 天实现滞后）：D-0 T+1 OOS IC +0.135（三地全正，Q5-Q1 +3.02%）、D-5 T+1 +0.123 / T+5 +0.106、5D 波动爆炸 IC +0.389。',
      read: '临近考前 1–3 周内，绩前量能/VRP 拥挤与卖方突击抬目标价是「见光死」最强预警；距财报超过 3 周（D-23+）方向 OOS IC 趋近于 0，模型自动诚实降级为仅展示 ±5D 波动走廊（无跨界插值污染）。',
      trap: '在财报前 1–2 个月过度迷信方向概率，或忽略美股盘后（AMC）与盘前（BMO）的开奖时点差异。'
    },
    {
      k: '日K × 日内双周期四象限执行纪律 (v7.0)',
      what: '中线方向由 100% 纯日线 v7.0 24F 20D 模型定锚（1,496 股美/港/A 分市场 IS 锁定分位），盘中入场节奏由 20 维日内执行模型把关。',
      read: '最佳买点是「日线 Q4–Q5 强势 × 日内承接执行窗（如低开反包/尾盘延续站稳 VWAP）」；若日线偏弱或日内触发 Q1 高开失守 VWAP 防追高预警，坚决等待不追单。',
      trap: '在日线空头高波体制下仅凭盘中几根 5m 阳线逆势抄底，或在大幅高开失守 VWAP 后盲目追高接盘。'
    }
  ];

  // Track active ECharts instances for clean debounced resize
  var ACTIVE_CHARTS = [];
  var RESIZE_BOUND = false;
  function registerChart(ch) {
    if (!ch) return;
    if (ACTIVE_CHARTS.indexOf(ch) === -1) ACTIVE_CHARTS.push(ch);
    if (!RESIZE_BOUND) {
      RESIZE_BOUND = true;
      var tmr = null;
      window.addEventListener('resize', function () {
        clearTimeout(tmr);
        tmr = setTimeout(function () {
          ACTIVE_CHARTS = ACTIVE_CHARTS.filter(function (c) { return c && !c.isDisposed(); });
          ACTIVE_CHARTS.forEach(function (c) { try { c.resize(); } catch (e) {} });
        }, 110);
      });
    }
  }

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
    var mid = [], up = [], dn = [], pctB = [], bw = [];
    for (var i = 0; i < arr.length; i++) {
      if (i < n - 1) { mid.push(null); up.push(null); dn.push(null); pctB.push(null); bw.push(null); continue; }
      var slice = [];
      for (var j = i - n + 1; j <= i; j++) {
        if (arr[j] !== null && isFinite(arr[j])) slice.push(arr[j]);
      }
      if (slice.length < n) { mid.push(null); up.push(null); dn.push(null); pctB.push(null); bw.push(null); continue; }
      var m = slice.reduce(function (a, b) { return a + b; }, 0) / n;
      var sd = Math.sqrt(slice.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / n);
      var u = m + mult * sd, d = m - mult * sd;
      mid.push(+m.toFixed(2));
      up.push(+u.toFixed(2));
      dn.push(+d.toFixed(2));
      pctB.push((u - d) > 1e-6 ? +((arr[i] - d) / (u - d)).toFixed(2) : 0.5);
      bw.push(m > 1e-6 ? +(((u - d) / m) * 100).toFixed(1) : null);
    }
    return { mid: mid, up: up, dn: dn, pctB: pctB, bw: bw };
  }

  // True Wilder's Smoothed RSI series (0..100)
  function rsiSeries(arr, period) {
    period = period || 14;
    var out = new Array(arr.length).fill(null);
    if (!arr || arr.length <= period) return out;
    var gains = 0, losses = 0, start = -1;
    for (var i = 1; i < arr.length; i++) {
      if (arr[i] === null || arr[i - 1] === null || !isFinite(arr[i]) || !isFinite(arr[i - 1])) continue;
      var d = arr[i] - arr[i - 1];
      if (start < 0) {
        if (i <= period) {
          if (d > 0) gains += d; else losses -= d;
          if (i === period) {
            var ag = gains / period, al = losses / period;
            out[i] = al < 1e-9 ? 100 : +(100 - 100 / (1 + ag / al)).toFixed(1);
            start = i;
            gains = ag; losses = al;
          }
        }
      } else {
        var g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
        gains = (gains * (period - 1) + g) / period;
        losses = (losses * (period - 1) + l) / period;
        out[i] = losses < 1e-9 ? 100 : +(100 - 100 / (1 + gains / losses)).toFixed(1);
      }
    }
    return out;
  }

  function rsi(arr, period) {
    var ser = rsiSeries(arr, period || 14);
    for (var i = ser.length - 1; i >= 0; i--) {
      if (ser[i] !== null) return ser[i];
    }
    return null;
  }

  // True Wilder's ATR(14) from OHLC [o, c, l, h]
  function atrSeries(ohlc, period) {
    period = period || 14;
    var out = new Array(ohlc.length).fill(null);
    if (!ohlc || ohlc.length <= period) return out;
    var trs = [];
    for (var i = 0; i < ohlc.length; i++) {
      var b = ohlc[i];
      if (!Array.isArray(b) || !isFinite(b[1]) || !isFinite(b[2]) || !isFinite(b[3])) { trs.push(null); continue; }
      var hl = b[3] - b[2];
      if (i > 0 && Array.isArray(ohlc[i - 1]) && isFinite(ohlc[i - 1][1])) {
        var pc = ohlc[i - 1][1];
        trs.push(Math.max(hl, Math.abs(b[3] - pc), Math.abs(b[2] - pc)));
      } else {
        trs.push(hl);
      }
    }
    var sum = 0, cnt = 0, prev = null;
    for (var j = 0; j < trs.length; j++) {
      if (trs[j] === null) continue;
      if (prev === null) {
        sum += trs[j]; cnt++;
        if (cnt === period) {
          prev = sum / period;
          out[j] = +prev.toFixed(3);
        }
      } else {
        prev = (prev * (period - 1) + trs[j]) / period;
        out[j] = +prev.toFixed(3);
      }
    }
    return out;
  }

  function obvSeries(closes, vols) {
    var out = new Array(closes.length).fill(null);
    var cur = 0;
    for (var i = 0; i < closes.length; i++) {
      if (closes[i] === null || !isFinite(closes[i])) continue;
      var v = (vols && isFinite(vols[i])) ? vols[i] : 0;
      if (i > 0 && closes[i - 1] !== null && isFinite(closes[i - 1])) {
        if (closes[i] > closes[i - 1]) cur += v;
        else if (closes[i] < closes[i - 1]) cur -= v;
      }
      out[i] = cur;
    }
    return out;
  }

  // Annualized Realized Volatility (%) strictly from PIT window ending at endIdx
  function kdjSeries(highs, lows, closes, period) {
    var p = period || 9, n = closes.length;
    var k = new Array(n).fill(50), d = new Array(n).fill(50), j = new Array(n).fill(50);
    for (var i = p - 1; i < n; i++) {
      var hh = -Infinity, ll = Infinity;
      for (var m = i - p + 1; m <= i; m++) {
        if (highs[m] > hh) hh = highs[m];
        if (lows[m] < ll) ll = lows[m];
      }
      var rsv = (hh - ll) > 1e-8 ? ((closes[i] - ll) / (hh - ll) * 100) : 50;
      k[i] = (2 / 3) * k[i - 1] + (1 / 3) * rsv;
      d[i] = (2 / 3) * d[i - 1] + (1 / 3) * k[i];
      j[i] = 3 * k[i] - 2 * d[i];
    }
    return { k: k, d: d, j: j };
  }

  function realizedVol(closes, endIdx, win) {
    win = win || 20;
    if (!closes || endIdx < win) return null;
    var rets = [];
    for (var i = endIdx - win + 1; i <= endIdx; i++) {
      if (closes[i] > 0 && closes[i - 1] > 0 && isFinite(closes[i]) && isFinite(closes[i - 1])) {
        rets.push(Math.log(closes[i] / closes[i - 1]));
      }
    }
    if (rets.length < Math.max(8, Math.floor(win * 0.6))) return null;
    var m = rets.reduce(function (a, b) { return a + b; }, 0) / rets.length;
    var v = rets.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / Math.max(1, rets.length - 1);
    return +(Math.sqrt(v * 252) * 100).toFixed(1);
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

  // Strictly PIT Technical Setup Analyzer at t0Idx (+ optional post-reveal MFE/MAE forensic path)
  function analyzeSetup(ohlc, vols, t0Idx, fwdEndIdx, opts) {
    if (!ohlc || t0Idx < 20 || t0Idx >= ohlc.length) return null;
    var preOhlc = ohlc.slice(0, t0Idx + 1);
    var preC = preOhlc.map(function (b) { return b[1]; });
    var preH = preOhlc.map(function (b) { return b[3]; });
    var preL = preOhlc.map(function (b) { return b[2]; });
    var preV = (vols || []).slice(0, t0Idx + 1);

    var ma5 = sma(preC, 5), ma20 = sma(preC, 20), ma60 = sma(preC, 60);
    var bb = bollinger(preC, 20, 2);
    var mc = macd(preC, 12, 26, 9);
    var rSer = rsiSeries(preC, 14);
    var aSer = atrSeries(preOhlc, 14);
    var obv = obvSeries(preC, preV);

    var c0 = preC[t0Idx];
    var m5 = ma5[t0Idx], m20 = ma20[t0Idx], m60 = ma60[t0Idx];
    var m20Prev = t0Idx >= 10 ? ma20[t0Idx - 10] : null;
    var ma20Slope = (m20 && m20Prev && m20Prev > 0) ? +((m20 / m20Prev - 1) * 100).toFixed(1) : null;
    var bias20 = (m20 && m20 > 0) ? +((c0 / m20 - 1) * 100).toFixed(1) : null;
    var above20 = m20 !== null && c0 >= m20;
    var above60 = m60 !== null && c0 >= m60;
    var bullStack = m20 !== null && m60 !== null && c0 > m20 && m20 > m60;
    var bearStack = m20 !== null && m60 !== null && c0 < m20 && m20 < m60;

    var trendLabel = bullStack ? '均线多头排列' : (bearStack ? '均线空头排列' : (above20 ? '站上MA20修复' : 'MA20下方震荡'));
    var trendTone = bullStack ? 'bull' : (bearStack ? 'bear' : 'neut');

    // Bollinger %B and 60D Bandwidth Percentile (Squeeze detector)
    var pctB = bb.pctB[t0Idx];
    var bw0 = bb.bw[t0Idx];
    var bwHist = bb.bw.slice(Math.max(20, t0Idx - 60), t0Idx + 1).filter(function (x) { return x !== null; });
    var bwPct = null;
    if (bw0 !== null && bwHist.length >= 15) {
      var below = bwHist.filter(function (x) { return x <= bw0; }).length;
      bwPct = Math.round(below / bwHist.length * 100);
    }
    var bollLabel = '布林中轨区间';
    var bollTone = 'neut';
    if (pctB !== null) {
      if (pctB >= 0.95) { bollLabel = '贴近/突破上轨'; bollTone = (bias20 !== null && bias20 > 9) ? 'warn' : 'bull'; }
      else if (pctB <= 0.08) { bollLabel = '触及/跌破下轨超卖'; bollTone = 'bull'; }
      else if (bwPct !== null && bwPct <= 25) { bollLabel = '布林收口蓄势 (低波)'; bollTone = 'warn'; }
      else if (pctB >= 0.5) { bollLabel = '布林中上轨偏强'; bollTone = 'bull'; }
      else { bollLabel = '布林中下轨偏弱'; bollTone = 'bear'; }
    }

    // MACD state & divergence detection (last 40 bars vs last 8 bars)
    var dif0 = mc.dif[t0Idx], dea0 = mc.dea[t0Idx], hist0 = mc.hist[t0Idx];
    var histPrev = t0Idx >= 3 ? mc.hist[t0Idx - 3] : null;
    var macdCross = '中性整理', macdTone = 'neut';
    if (dif0 !== null && dea0 !== null) {
      var prevD = mc.dif[t0Idx - 1], prevE = mc.dea[t0Idx - 1];
      if (prevD !== null && prevE !== null && prevD <= prevE && dif0 > dea0) {
        macdCross = dif0 > 0 ? '零轴上刚金叉' : '零轴下金叉';
        macdTone = 'bull';
      } else if (prevD !== null && prevE !== null && prevD >= prevE && dif0 < dea0) {
        macdCross = dif0 < 0 ? '零轴下刚死叉' : '零轴上死叉';
        macdTone = 'bear';
      } else if (dif0 > 0 && dif0 > dea0) {
        macdCross = (histPrev !== null && hist0 < histPrev) ? '零轴上多头(红柱缩短)' : '零轴上多头扩张';
        macdTone = 'bull';
      } else if (dif0 < 0 && dif0 < dea0) {
        macdCross = (histPrev !== null && hist0 > histPrev) ? '零轴下空头(绿柱收敛)' : '零轴下空头加速';
        macdTone = 'bear';
      } else {
        macdCross = dif0 >= 0 ? '零轴上回调' : '零轴下反抽';
      }
    }

    var macdDiv = '无明显背离';
    if (t0Idx >= 45 && dif0 !== null) {
      var prevCMax = Math.max.apply(null, preC.slice(t0Idx - 40, t0Idx - 8));
      var prevDMax = Math.max.apply(null, mc.dif.slice(t0Idx - 40, t0Idx - 8).filter(function (x) { return x !== null; }));
      var prevCMin = Math.min.apply(null, preC.slice(t0Idx - 40, t0Idx - 8));
      var prevDMin = Math.min.apply(null, mc.dif.slice(t0Idx - 40, t0Idx - 8).filter(function (x) { return x !== null; }));
      var recCMax = Math.max.apply(null, preC.slice(t0Idx - 7, t0Idx + 1));
      var recDMax = Math.max.apply(null, mc.dif.slice(t0Idx - 7, t0Idx + 1).filter(function (x) { return x !== null; }));
      var recCMin = Math.min.apply(null, preC.slice(t0Idx - 7, t0Idx + 1));
      var recDMin = Math.min.apply(null, mc.dif.slice(t0Idx - 7, t0Idx + 1).filter(function (x) { return x !== null; }));
      if (recCMax > prevCMax * 1.01 && recDMax < prevDMax * 0.85 && recDMax > 0) {
        macdDiv = '⚠ 疑似顶背离 (价新高/DIF走低)';
        macdTone = 'warn';
      } else if (recCMin < prevCMin * 0.99 && recDMin > prevDMin * 0.85 && recDMin < 0) {
        macdDiv = '⚡ 疑似底背离 (价新低/DIF抬升)';
        if (above20) macdTone = 'bull';
      }
    }

    // Wilder RSI(14)
    var rsi0 = rSer[t0Idx];
    var rsiLabel = '中性动量', rsiTone = 'neut';
    if (rsi0 !== null) {
      if (rsi0 >= 72) { rsiLabel = '高位强势/追高需防回踩'; rsiTone = 'warn'; }
      else if (rsi0 <= 32) { rsiLabel = '深度超卖区 (关注共振)'; rsiTone = 'bull'; }
      else if (rsi0 >= 55) { rsiLabel = '偏强多头动量'; rsiTone = 'bull'; }
      else if (rsi0 <= 45) { rsiLabel = '偏弱空头动量'; rsiTone = 'bear'; }
    }

    // Volume ratio, OBV & Candlestick microstructure at T0
    var vr = volRatio(preV, t0Idx);
    var pChg20 = t0Idx >= 20 ? (c0 / preC[t0Idx - 20] - 1) * 100 : 0;
    var obvUp = t0Idx >= 20 && obv[t0Idx] !== null && obv[t0Idx - 20] !== null && obv[t0Idx] > obv[t0Idx - 20];
    var b0 = preOhlc[t0Idx], b1 = preOhlc[t0Idx - 1];
    var rng0 = Math.max(1e-6, b0[3] - b0[2]);
    var body0 = Math.abs(b0[1] - b0[0]);
    var upSh = b0[3] - Math.max(b0[0], b0[1]);
    var dnSh = Math.min(b0[0], b0[1]) - b0[2];
    var isUp0 = b0[1] >= b0[0];
    var candlePat = '常规实体K线';
    if (b1 && b0[2] > b1[3] * 1.003) candlePat = '向上跳空缺口';
    else if (b1 && b0[3] < b1[2] * 0.997) candlePat = '向下跳空缺口';
    else if (dnSh / rng0 >= 0.50 && body0 / rng0 <= 0.35) candlePat = '长下影锤子线 (下档承接)';
    else if (upSh / rng0 >= 0.50 && body0 / rng0 <= 0.35) candlePat = '长上影射击之星 (上档抛压)';
    else if (b1 && isUp0 && b1[1] < b1[0] && b0[1] > b1[0] && b0[0] <= b1[1]) candlePat = '看涨吞没阳线';
    else if (b1 && !isUp0 && b1[1] > b1[0] && b0[1] < b1[0] && b0[0] >= b1[1]) candlePat = '看跌吞没阴线';
    else if (isUp0 && body0 / rng0 >= 0.65 && vr !== null && vr >= 1.35) candlePat = '放量实体大阳线';
    else if (!isUp0 && body0 / rng0 >= 0.65 && vr !== null && vr >= 1.35) candlePat = '放量实体大阴线';

    var volLabel = '量能平稳', volTone = 'neut';
    if (pChg20 > 3 && obvUp && vr !== null && vr >= 1.15) { volLabel = '量价齐升 (OBV同步)'; volTone = 'bull'; }
    else if (pChg20 > 5 && !obvUp) { volLabel = '缩量上涨 (量价背离警惕)'; volTone = 'warn'; }
    else if (vr !== null && vr >= 1.4 && (candlePat.indexOf('长上影') >= 0 || !isUp0)) { volLabel = '放量滞涨/抛压出货'; volTone = 'bear'; }
    else if (vr !== null && vr >= 1.4 && isUp0) { volLabel = '放量资金进攻'; volTone = 'bull'; }
    else if (pChg20 < -5 && vr !== null && vr < 0.85) { volLabel = '缩量阴跌/筹码惜售'; volTone = 'neut'; }

    // ATR, RV20, Support/Resistance & 2xATR Stop-Loss
    var atr0 = aSer[t0Idx];
    var atrPct = (atr0 !== null && c0 > 0) ? +((atr0 / c0) * 100).toFixed(2) : null;
    var rv20 = realizedVol(preC, t0Idx, 20);
    var winSR = Math.min(t0Idx, 60);
    var res60 = +Math.max.apply(null, preH.slice(t0Idx - winSR, t0Idx + 1)).toFixed(2);
    var sup60 = +Math.min.apply(null, preL.slice(t0Idx - winSR, t0Idx + 1)).toFixed(2);
    var stopLong = atr0 !== null ? +Math.max(sup60 * 0.99, c0 - 2.0 * atr0).toFixed(2) : +sup60.toFixed(2);
    var stopShort = atr0 !== null ? +Math.min(res60 * 1.01, c0 + 2.0 * atr0).toFixed(2) : +res60.toFixed(2);
    var rrLong = (c0 > stopLong && res60 > c0) ? +((res60 - c0) / Math.max(c0 - stopLong, atr0 || 0.5)).toFixed(2) : null;

    // Objective PIT Evidence Score (-3 .. +3) for Process vs Outcome separation
    var score = 0;
    if (bullStack) score += 1.0;
    else if (bearStack) score -= 1.0;
    else if (above20) score += 0.35;
    else score -= 0.35;

    if (macdTone === 'bull') score += 0.7;
    else if (macdTone === 'bear') score -= 0.7;
    else if (macdTone === 'warn') score -= 0.4;

    if (pctB !== null && pctB <= 0.08 && rsi0 !== null && rsi0 <= 32) score += 1.1; // Verified 59.7% oversold edge!
    else if (bias20 !== null && bias20 >= 10 && rsi0 !== null && rsi0 >= 72) score -= 0.4; // Chasing penalty

    if (volTone === 'bull') score += 0.5;
    else if (volTone === 'bear') score -= 0.6;
    if (candlePat.indexOf('长上影') >= 0 || candlePat.indexOf('看跌吞没') >= 0) score -= 0.4;
    if (candlePat.indexOf('长下影') >= 0 || candlePat.indexOf('看涨吞没') >= 0) score += 0.4;

    // Pick best matching verified empirical benchmark
    var empKey = 'bull_ma_macd';
    if (pctB !== null && pctB <= 0.12 && rsi0 !== null && rsi0 <= 34) empKey = 'boll_oversold';
    else if (rsi0 !== null && rsi0 >= 72 && bias20 !== null && bias20 >= 8) empKey = 'overbought_bias';
    else if (macdDiv.indexOf('疑似') >= 0) empKey = 'macd_div';
    else if (c0 >= res60 * 0.99 && vr !== null && vr >= 1.35 && isUp0) empKey = 'vol_breakout';
    else if (bearStack) empKey = 'bear_ma_macd';

    // Post-Reveal Forward Path Forensics (MFE / MAE / Stop-Loss check)
    var fwd = null;
    if (fwdEndIdx && fwdEndIdx > t0Idx && fwdEndIdx < ohlc.length) {
      var hiFwd = -1e9, loFwd = 1e9, hiIdx = t0Idx, loIdx = t0Idx, stopHitLong = null, stopHitShort = null;
      for (var k = t0Idx + 1; k <= fwdEndIdx; k++) {
        var bk = ohlc[k];
        if (!Array.isArray(bk)) continue;
        if (bk[3] > hiFwd) { hiFwd = bk[3]; hiIdx = k; }
        if (bk[2] < loFwd) { loFwd = bk[2]; loIdx = k; }
        if (stopHitLong === null && bk[1] < stopLong) stopHitLong = k - t0Idx;
        if (stopHitShort === null && bk[1] > stopShort) stopHitShort = k - t0Idx;
      }
      fwd = {
        mfeLong: +((hiFwd / c0 - 1) * 100).toFixed(1),
        maeLong: +((loFwd / c0 - 1) * 100).toFixed(1),
        hiIdx: hiIdx,
        loIdx: loIdx,
        hiVal: +hiFwd.toFixed(2),
        loVal: +loFwd.toFixed(2),
        stopHitLong: stopHitLong,
        stopHitShort: stopHitShort
      };
    }

    // v4.0 Multi-Factor Chart-Reading Metrics (fix atrS->aSer + GK20/Hi250/MaxRet20/FIP60 + live v4.0 model)
    var kdj = kdjSeries(preH, preL, preC, 9);
    var kdjJ = kdj.j[t0Idx] !== undefined ? +kdj.j[t0Idx].toFixed(1) : 50;
    var trendEff = (bw0 !== null && atrPct !== null && atrPct > 0.2) ? +(Math.min(15, bw0 / Math.max(0.5, atrPct))).toFixed(2) : null;
    var atr60Arr = aSer.slice(Math.max(0, t0Idx - 59), t0Idx + 1).filter(function (x) { return x !== null; });
    var atr60Mean = atr60Arr.length ? (atr60Arr.reduce(function (a, b) { return a + b; }, 0) / atr60Arr.length) : atr0;
    var atrRatio = (atr0 && atr60Mean > 1e-8) ? +(atr0 / atr60Mean).toFixed(2) : 1.0;
    var bodyR0 = (preH[t0Idx] - preL[t0Idx]) > 1e-8 ? ((c0 - preOhlc[t0Idx][0]) / (preH[t0Idx] - preL[t0Idx])) : 0;
    var vcpBreak = (atrRatio < 0.85 && m20 !== null && c0 > m20 && vr !== null && vr > 1.15 && bodyR0 > 0.15);
    var tripleBull = (m20 !== null && c0 > m20 && hist0 !== null && hist0 > 0 && obvUp) ? 1 : ((m20 !== null && c0 < m20 && hist0 !== null && hist0 < 0 && !obvUp) ? -1 : 0);
    var effLabel = trendEff === null ? '—' : (trendEff >= 7.5 ? '流畅主升 (' + trendEff + ')' : (trendEff <= 3.5 ? '高波震荡 (' + trendEff + ')' : '中等信噪 (' + trendEff + ')'));
    var effTone = trendEff === null ? 'neut' : (trendEff >= 7.5 ? 'bull' : (trendEff <= 3.5 ? 'warn' : 'neut'));
    var triLabel = tripleBull > 0 ? '三多共振 ↑' : (tripleBull < 0 ? '三空共振 ↓' : '分歧观望');
    var triTone = tripleBull > 0 ? 'bull' : (tripleBull < 0 ? 'bear' : 'neut');

    // v4.0 Daily-K Clean Indicators: GK 20D Vol, 52W High Proximity, 20D Max Single-Day Return, FIP60
    var gkSum = 0, gkCnt = 0, maxRet20 = 0;
    var ln2c = 2 * Math.LN2 - 1;
    for (var kg = Math.max(1, t0Idx - 19); kg <= t0Idx; kg++) {
      var bg = preOhlc[kg];
      if (bg && bg[0] > 0 && bg[2] > 0 && bg[3] >= bg[2] && bg[1] > 0) {
        var lhl = Math.log(bg[3] / bg[2]);
        var lco = Math.log(bg[1] / bg[0]);
        gkSum += Math.max(0, 0.5 * lhl * lhl - ln2c * lco * lco);
        gkCnt++;
      }
      if (preC[kg - 1] > 0) {
        var dr1 = (preC[kg] / preC[kg - 1] - 1) * 100;
        if (dr1 > maxRet20) maxRet20 = dr1;
      }
    }
    var gkVol20 = gkCnt > 0 ? +(Math.sqrt(gkSum / gkCnt) * 100).toFixed(2) : (atrPct || 2.5);
    var hi250 = -Infinity;
    for (var wh = Math.max(0, t0Idx - 249); wh <= t0Idx; wh++) if (preH[wh] > hi250) hi250 = preH[wh];
    var hi250Prox = hi250 > 0 ? +(c0 / hi250).toFixed(3) : 0.85;
    var ret60 = (t0Idx >= 60 && preC[t0Idx - 60] > 0) ? ((c0 / preC[t0Idx - 60] - 1) * 100) : 0;
    var upD60 = 0, dnD60 = 0, totD60 = 0;
    for (var kf = Math.max(1, t0Idx - 59); kf <= t0Idx; kf++) {
      if (preC[kf - 1] > 0) {
        totD60++;
        if (preC[kf] > preC[kf - 1]) upD60++;
        else if (preC[kf] < preC[kf - 1]) dnD60++;
      }
    }
    var fip60 = totD60 > 0 ? +((ret60 >= 0 ? 1 : -1) * ((upD60 - dnD60) / totD60)).toFixed(2) : 0;
    // v4.1 Amount Stability (20D Amt CV) & Volume-Price Correlation
    var aArr = [], rArr = [], laArr = [];
    for (var ka = Math.max(1, t0Idx - 19); ka <= t0Idx; ka++) {
      var ak = Math.max(1, (preC[ka] || 0) * (preV[ka] || 0));
      aArr.push(ak); laArr.push(Math.log(ak));
      rArr.push(preC[ka - 1] > 0 ? (preC[ka] / preC[ka - 1] - 1) : 0);
    }
    var aMean = aArr.length ? (aArr.reduce(function (x, y) { return x + y; }, 0) / aArr.length) : 1;
    var aVar = aArr.length ? (aArr.reduce(function (x, y) { return x + (y - aMean) * (y - aMean); }, 0) / aArr.length) : 0;
    var amtCv20 = +(aMean > 0 ? (Math.sqrt(aVar) / aMean) : 0.4).toFixed(2);
    var rMean = rArr.length ? (rArr.reduce(function (x, y) { return x + y; }, 0) / rArr.length) : 0;
    var laMean = laArr.length ? (laArr.reduce(function (x, y) { return x + y; }, 0) / laArr.length) : 0;
    var covRL = 0, varR = 0, varLA = 0;
    for (var kp = 0; kp < rArr.length; kp++) {
      var drp = rArr[kp] - rMean, dlap = laArr[kp] - laMean;
      covRL += drp * dlap; varR += drp * drp; varLA += dlap * dlap;
    }
    var pvCorr20 = +((varR > 1e-12 && varLA > 1e-12) ? (covRL / Math.sqrt(varR * varLA)) : 0).toFixed(2);
    var amtTone = (amtCv20 <= 0.35 && pvCorr20 <= 0.20) ? 'bull' : ((amtCv20 >= 0.65 || pvCorr20 >= 0.55) ? 'warn' : 'neut');
    var amtLabel = amtTone === 'bull' ? '筹码稳定/无脉冲' : (amtTone === 'warn' ? '脉冲爆量/滞涨警惕' : '成交额结构中性');
    var v4QualityTone = (hi250Prox >= 0.90 && gkVol20 <= 2.4 && maxRet20 < 6.0) ? 'bull' : ((maxRet20 >= 8.5 || gkVol20 >= 3.8) ? 'warn' : 'neut');
    var v4QualityLabel = v4QualityTone === 'bull' ? '低波近新高优选' : (v4QualityTone === 'warn' ? '高波/彩票脉冲警惕' : '波动结构中性');

    // Live v7.0 Pure-Daily 24F Model Evaluation (strictly PIT at t0Idx, 100% parity with radar/app.js & build_signal_models.py)
    var v4Model = null;
    if (MODEL_V4 && MODEL_V4.daily_20d) {
      var md = MODEL_V4.daily_20d;
      var mkCoach = (opts && opts.market) ? opts.market : 'US';
      var asOfDt = (opts && opts.asOfDt) ? opts.asOfDt : null;
      var overrideBs = (opts && opts.benchSeries) ? opts.benchSeries : null;
      var ret5v = (t0Idx >= 5 && preC[t0Idx - 5] > 0) ? _clamp((c0 / preC[t0Idx - 5] - 1) * 100, -30, 40) : 0;
      var ret20v = (t0Idx >= 20 && preC[t0Idx - 20] > 0) ? ((c0 / preC[t0Idx - 20] - 1) * 100) : 0;
      var gapDv = (t0Idx >= 1 && preC[t0Idx - 1] > 0) ? _clamp((preOhlc[t0Idx][0] / preC[t0Idx - 1] - 1) * 100, -10, 10) : 0;
      var v20sum = 0, v5S = 0, v5C = 0, v20S = 0, v20C = 0, amiS = 0, amiC = 0, hi20v = 0, negSqC = 0, negCntC = 0;
      for (var kam = Math.max(1, t0Idx - 19); kam <= t0Idx; kam++) {
        var aAmt = Math.max(1.0, (preC[kam] || 0) * Math.max(0, preV[kam] || 0));
        var sRet = preC[kam - 1] > 0 ? (preC[kam] / preC[kam - 1] - 1) : 0;
        if (sRet < 0) { negSqC += sRet * sRet; negCntC++; }
        amiS += Math.abs(sRet) / aAmt; amiC++;
        if ((preH[kam] || 0) > hi20v) hi20v = preH[kam];
        var vk = Math.max(0, preV[kam] || 0);
        v20sum += vk; v20S += vk; v20C++;
        if (kam >= t0Idx - 4) { v5S += vk; v5C++; }
      }
      var amihud20v = _clamp(Math.log(1 + (amiC > 0 ? (amiS / amiC) : 0) * 1e9), 0, 10);
      var dd20v = hi20v > 1e-8 ? ((c0 / hi20v - 1) * 100) : 0;
      var hi60v = -Infinity;
      for (var k60 = Math.max(0, t0Idx - 59); k60 <= t0Idx; k60++) if ((preH[k60] || 0) > hi60v) hi60v = preH[k60];
      var dd60v = hi60v > 1e-8 ? _clamp((c0 / hi60v - 1) * 100, -60, 0) : 0;
      var ret120_20v = (t0Idx >= 120 && preC[t0Idx - 120] > 0) ? _clamp((preC[t0Idx - 20] / preC[t0Idx - 120] - 1) * 100, -60, 120) : 0;
      var vol5_20v = _clamp(Math.log(((v5C > 0 ? v5S / v5C : 0) + 1.0) / ((v20C > 0 ? v20S / v20C : 0) + 1.0)), -1.8, 1.8);
      var obvSv = (t0Idx >= 20 && v20sum > 0 && obv[t0Idx] !== null && obv[t0Idx - 20] !== null) ? _clamp((obv[t0Idx] - obv[t0Idx - 20]) / v20sum, -1, 1) : 0;
      var macdHv = (hist0 !== null && c0 > 0) ? _clamp(hist0 / c0 * 100, -8, 8) : 0;
      var atrPctV = _clamp(atrPct || 2.5, 0.2, 15.0);
      var downVol20v = _clamp(negCntC >= 3 ? (Math.sqrt(negSqC / negCntC) * 100) : atrPctV, 0.2, 15.0);
      var hl0 = preH[t0Idx] - preL[t0Idx];
      var clv0 = hl0 > 1e-8 ? _clamp(((c0 - preL[t0Idx]) - (preH[t0Idx] - c0)) / hl0, -1, 1) : 0;
      var oversoldV = (pctB !== null && pctB < 0.12 && (rsi0 || 50) < 36) ? (clv0 > 0.25 ? 1.5 : 1.0) : (((rsi0 || 50) < 34 && clv0 > 0.30) ? 1.2 : 0.0);
      var qualMomV = (ret60 > 12 && atrPctV < 2.6) ? 1.0 : ((ret60 > 5 && atrPctV < 3.0 && bullStack) ? 0.5 : 0.0);
      var kdjMomV = _clamp((kdjJ - 50) / 50, -1.5, 1.5);
      var tEffV = trendEff !== null ? _clamp(trendEff, 0.5, 15.0) : 4.4;
      var ma10S = 0;
      for (var k10 = Math.max(0, t0Idx - 9); k10 <= t0Idx; k10++) ma10S += preC[k10];
      var ma10V = ma10S / Math.max(1, t0Idx - Math.max(0, t0Idx - 9) + 1);
      var maB = (c0 > ma10V && ma10V > (m20 || c0) && (m20 || c0) > (m60 || c0)) ? 1.0 : ((c0 > (m20 || c0) && ma10V > (m20 || c0) && (m20 || c0) > (m60 || c0)) ? 0.7 : 0.0);
      var bullHiBreakV = maB * Math.max(0.0, hi250Prox - 0.80);
      var gapDnRecV = gapDv <= -2.0 ? (clv0 >= 0 ? clv0 : (clv0 * (1.0 + Math.max(0.0, vol5_20v)))) : 0.0;
      var isSlowBullC = (ret60 > 10.0 && atrPctV < 2.4);
      var slowBullPbV = (isSlowBullC && bias20 !== null) ? -_clamp((bias20 - 2.0) / 5.0, -1.5, 2.0) : 0.0;
      var b20Ref = _getPitBenchRet(md, mkCoach, asOfDt, 20, overrideBs);
      var b60Ref = _getPitBenchRet(md, mkCoach, asOfDt, 60, overrideBs);
      var rs20v = _clamp(ret20v - b20Ref, -40, 40);
      var rs60v = _clamp(ret60 - b60Ref, -60, 80);
      var volAdjRs60v = _clamp(rs60v / Math.max(1.0, atrPctV), -30, 40);

      // Exact v7.0 24-feature vector
      var rv = [
        _clamp(gkVol20, 0.2, 15.0), atrPctV, _clamp(maxRet20, 0, 25.0), pvCorr20, _clamp(amtCv20, 0, 3.0),
        tEffV, fip60, _clamp(hi250Prox, 0.25, 1.0), rs20v, rs60v,
        macdHv, obvSv, vol5_20v, kdjMomV, oversoldV,
        qualMomV, bullHiBreakV, gapDnRecV, slowBullPbV, amihud20v,
        downVol20v, volAdjRs60v, dd60v, ret120_20v
      ];
      var bmC = (mkCoach && md.by_market && md.by_market[mkCoach]) ? md.by_market[mkCoach] : md;
      var wLC = bmC.w_log || md.w_log;
      var wRC = bmC.w_ret || md.w_ret;
      var zL = (bmC.b_log !== undefined) ? bmC.b_log : md.b_log;
      var eR = (bmC.b_ret !== undefined) ? bmC.b_ret : md.b_ret;
      var zCap = md.z_cap || 4.0;
      var topC = [];
      var nF = Math.min(md.features.length, rv.length, md.mu.length, md.sd.length, wLC.length);
      for (var jf = 0; jf < nF; jf++) {
        var zv = _zTanh(rv[jf], md.mu[jf], md.sd[jf], zCap);
        var cl = (wLC[jf] || 0) * zv;
        zL += cl; eR += (wRC[jf] || 0) * zv;
        if (Math.abs(cl) > 0.002) topC.push({ n: (md.feat_meta[jf] && md.feat_meta[jf].n) || md.features[jf], c: cl });
      }
      topC.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
      var rp = _sigmoid(zL);
      var qBins = (bmC.oos_quintiles && bmC.oos_quintiles.length >= 5) ? bmC.oos_quintiles : md.oos_quintiles;
      var qBin = null;
      (qBins || []).forEach(function (b) { if (!qBin && rp >= b.lo && rp <= b.hi) qBin = b; });
      if (!qBin && qBins && qBins.length) qBin = rp < qBins[0].lo ? qBins[0] : qBins[qBins.length - 1];
      var qNum = qBin ? qBin.q : 3;
      var calP = qBin ? (0.45 * rp * 100 + 0.55 * qBin.win) : (rp * 100);
      var calR = qBin ? (0.45 * eR + 0.55 * qBin.avg) : eR;
      var rtC = (bmC.rt_cost !== undefined) ? bmC.rt_cost : ((md.rt_costs && md.rt_costs[mkCoach]) || 0.35);
      var qLbl = qNum >= 5 ? 'Q5 强多优选' : (qNum === 4 ? 'Q4 温和偏多' : (qNum === 3 ? 'Q3 中性观望' : (qNum === 2 ? 'Q2 偏弱谨慎' : 'Q1 高危回避')));
      var qTone = qNum >= 4 ? 'bull' : (qNum <= 2 ? 'bear' : 'neut');
      var mktTagMap = { US: '美股专精', HK: '港股专精', A: 'A股专精' };
      var mktIcVal = bmC.oos_ic !== undefined ? bmC.oos_ic : md.oos_ic;

      // Data-driven BH-FDR sniper/avoidance tag from md.sniper_setups (ZERO hardcoded stats!)
      var sMap = {};
      (md.sniper_setups || []).forEach(function (s) { sMap[s.k] = s; });
      function fmtSniper(k) {
        var s = sMap[k];
        if (!s) return null;
        return {
          tone: s.bull ? 'bull' : 'bear',
          tag: (s.bull ? '🎯 狙击做多：' : '🚨 高危避坑：') + s.name,
          desc: (s.bull ? ('IS ' + s.win_is + '% / 冻结OOS胜率 ' + s.win_oos + '% · 扣费净益 +' + s.net_oos + '% (n=' + s.n_oos + ')')
                        : ('IS ' + s.win_is + '% / 冻结OOS下跌 ' + s.win_oos + '% · 均跌 ' + s.avg_oos + '% (n=' + s.n_oos + ')'))
        };
      }
      var sniperV6 = null;
      if (qNum >= 5 && dd60v < -15.0) sniperV6 = fmtSniper('d_q5_deep_dd');
      else if (qNum >= 4 && oversoldV > 0.5) sniperV6 = fmtSniper('d_q45_oversold');
      else if (qNum >= 4 && tEffV > 6.5) sniperV6 = fmtSniper('d_q45_teff_hi');
      else if (qNum >= 5 && amtCv20 < 0.35) sniperV6 = fmtSniper('d_q5_amt_clean');
      else if (qNum >= 5 && vol5_20v > 0.15) sniperV6 = fmtSniper('d_q5_vol_up');
      else if (qNum <= 1 && amtCv20 > 0.70 && atrPctV > 2.8) sniperV6 = fmtSniper('d_q1_amt_spike');
      else if (mkCoach === 'HK' && qNum <= 1 && atrPctV > 3.0) sniperV6 = fmtSniper('d_q1_hk_highvol');
      else if (qNum <= 1 && bearStack && atrPctV > 3.0) sniperV6 = fmtSniper('d_q1_bear_highvol');

      var regimeNoteV6 = null;
      if (hi250Prox >= 0.90 && vol5_20v > 0.25 && clv0 < -0.10) {
        regimeNoteV6 = { tone: 'warn', tag: '⚠️ 高位放量上影分歧', desc: '近52W高点放量冲高回落，可能为空中加油或派发见顶，建议收紧止损' };
      } else if ((bw0 || 99) < 12.0 && Math.abs(ret20v) < 4.0) {
        regimeNoteV6 = { tone: 'neut', tag: '⚪ 窄幅横盘·低信噪比观望', desc: '布林带宽<12%且20D无趋势，纯量价超额空间有限，建议等放量变盘' };
      } else if (above20 && (m20 || 0) < (m60 || 0) && ret5v >= 3.0) {
        regimeNoteV6 = { tone: 'warn', tag: '🟡 底部切换灰区·慎追高', desc: '站上MA20但MA20仍在MA60下方，真反转与下跌中继易混淆，等均线确认' };
      }
      v4Model = {
        q: qNum, label: qLbl, tone: qTone, prob: +calP.toFixed(1), expRet: +calR.toFixed(2), netRet: +(calR - rtC).toFixed(2),
        market: mkCoach || 'ALL',
        mktTag: (mkCoach && mktTagMap[mkCoach]) ? mktTagMap[mkCoach] : '全池基座',
        icNote: (mktIcVal >= 0 ? '+' : '') + Number(mktIcVal).toFixed(3),
        dd20: +dd20v.toFixed(1), ret120_20: +ret120_20v.toFixed(1),
        vol5_20: +vol5_20v.toFixed(2), amihud20: +amihud20v.toFixed(2),
        sniper: sniperV6,
        regimeNote: regimeNoteV6,
        drivers: topC.slice(0, 2).map(function (x) { return x.n.replace(/【[^】]+】/g, '') + (x.c >= 0 ? '↑' : '↓'); }).join(' · ')
      };
      if (qNum >= 5) score += 0.65;
      else if (qNum === 4) score += 0.30;
      else if (qNum === 2) score -= 0.30;
      else if (qNum <= 1) score -= 0.65;
    }

    return {
      trendEff: trendEff, effLabel: effLabel, effTone: effTone,
      kdjJ: kdjJ, atrRatio: atrRatio, vcpBreak: vcpBreak,
      tripleBull: tripleBull, triLabel: triLabel, triTone: triTone,
      gkVol20: gkVol20, hi250Prox: hi250Prox, maxRet20: +maxRet20.toFixed(1), fip60: fip60,
      amtCv20: amtCv20, pvCorr20: pvCorr20, amtLabel: amtLabel, amtTone: amtTone, v4QualityLabel: v4QualityLabel, v4QualityTone: v4QualityTone, v4Model: v4Model,
      c0: c0, m5: m5, m20: m20, m60: m60, ma20Slope: ma20Slope, bias20: bias20,
      above20: above20, above60: above60, bullStack: bullStack, bearStack: bearStack,
      trendLabel: trendLabel, trendTone: trendTone,
      pctB: pctB, bw0: bw0, bwPct: bwPct, bollLabel: bollLabel, bollTone: bollTone,
      dif0: dif0, dea0: dea0, hist0: hist0, macdCross: macdCross, macdTone: macdTone, macdDiv: macdDiv,
      rsi0: rsi0, rsiLabel: rsiLabel, rsiTone: rsiTone,
      vr: vr, obvUp: obvUp, candlePat: candlePat, volLabel: volLabel, volTone: volTone,
      atr0: atr0, atrPct: atrPct, rv20: rv20,
      res60: res60, sup60: sup60, stopLong: stopLong, stopShort: stopShort, rrLong: rrLong,
      signalBias: +score.toFixed(2),
      empKey: empKey,
      fwd: fwd
    };
  }

  // Evaluate Process Quality vs Outcome (4-Quadrant Buy-Side Coaching)
  function diagnoseProcessOutcome(dir, setup, win) {
    // dir: +1 (long/buy), -1 (short/avoid), 0 (flat/skip)
    if (!setup) {
      return {
        tag: win ? '结果吻合' : '复盘校准',
        cls: win ? 'po-good-good' : 'po-bad-bad',
        msg: ''
      };
    }
    var sb = setup.signalBias;
    var goodProcess = false;
    if (dir === 1) goodProcess = sb >= 0.3;
    else if (dir === -1) goodProcess = sb <= -0.3;
    else goodProcess = Math.abs(sb) < 0.75 || (setup.rsi0 !== null && setup.rsi0 >= 72 && setup.bias20 >= 9);

    if (goodProcess && win) {
      return {
        tag: '🟢 好决策 × 好结果（结构与走势共振）',
        cls: 'po-good-good',
        msg: '你的方向选择与 T0 多维技术证据高度同向，且走势按预期演绎——这是可复制的正期望过程。'
      };
    }
    if (goodProcess && !win) {
      return {
        tag: '🟡 好决策 × 遇小概率噪音（靠止损存活）',
        cls: 'po-good-bad',
        msg: 'T0 技术结构确实支持你的判断，但任何技术形态 60D 胜率仅 55%–64%，剩下 ~40% 属于正常尾部噪音。请勿因此抛弃正确框架，关键是在跌破 2×ATR 止损位时果断截断亏损。'
      };
    }
    if (!goodProcess && win) {
      return {
        tag: '🟠 弱信号/逆势 × 运气获利（警惕幸存者偏差）',
        cls: 'po-bad-good',
        msg: '本局虽然盈利，但 T0 技术面并未给出充分同向共振（' + setup.trendLabel + ' / ' + setup.macdCross + '）。短期结果正确不等于过程合理，长期逆结构博弈胜率会被均值回归吞噬。'
      };
    }
    return {
      tag: '🔴 信号错判 × 结果印证（高价值复盘样本）',
      cls: 'po-bad-bad',
      msg: 'T0 盘面已给出清晰反向警示（' + setup.trendLabel + '、' + setup.bollLabel + '、' + setup.volLabel + '），对照下方体检表与图表标注把这次盲区刻进盘感。'
    };
  }

  function renderSetupTableHtml(setup) {
    if (!setup) return '';
    var pill = function (tone, txt) {
      var cls = tone === 'bull' ? 'sig-bull' : (tone === 'bear' ? 'sig-bear' : (tone === 'warn' ? 'sig-warn' : 'sig-neut'));
      return '<span class="sig-pill ' + cls + '">' + txt + '</span>';
    };
    var rows = [
      ['均线结构 & 乖离', pill(setup.trendTone, setup.trendLabel), 'MA20乖离 ' + (setup.bias20 !== null ? ((setup.bias20 >= 0 ? '+' : '') + setup.bias20 + '%') : '—') + (setup.ma20Slope !== null ? (' · 10D斜率 ' + (setup.ma20Slope >= 0 ? '+' : '') + setup.ma20Slope + '%') : '')],
      ['布林带 %B & 带宽', pill(setup.bollTone, setup.bollLabel), '%B=' + (setup.pctB !== null ? setup.pctB.toFixed(2) : '—') + (setup.bwPct !== null ? (' · 60D带宽分位 ' + setup.bwPct + '%') : '')],
      ['MACD & 背离检测', pill(setup.macdTone, setup.macdCross), setup.macdDiv],
      ['Wilder RSI (14)', pill(setup.rsiTone, setup.rsi0 !== null ? ('RSI ' + setup.rsi0) : '—'), setup.rsiLabel],
      ['量价 OBV & K线', pill(setup.volTone, setup.volLabel), '5D量比 ' + (setup.vr !== null ? setup.vr + 'x' : '—') + ' · ' + setup.candlePat],
      ['ATR 止损 & 关键位', pill('neut', 'ATR14 ' + (setup.atrPct !== null ? setup.atrPct + '%' : '—')), '阻力 ' + setup.res60 + ' / 支撑 ' + setup.sup60 + ' · 多头2×ATR止损 ' + setup.stopLong],
      ['趋势信噪比 & VCP', pill(setup.effTone || 'neut', setup.effLabel || '—'), 'ATR14/60=' + (setup.atrRatio || '—') + 'x' + (setup.vcpBreak ? ' · 🔥 触发VCP缩量放量突破' : ' · 常规波动结构')],
      ['KDJ & 三重共振', pill(setup.triTone || 'neut', setup.triLabel || '—'), 'KDJ(9,3,3) J=' + (setup.kdjJ !== undefined ? setup.kdjJ : '—') + ' · 均线×MACD×OBV协同'],
      ['GK低波×52W新高 (v7.0)', pill(setup.v4QualityTone || 'neut', setup.v4QualityLabel || '—'), 'GK20 ' + (setup.gkVol20 || '—') + '% · 距52W高 ' + (setup.hi250Prox ? (setup.hi250Prox * 100).toFixed(1) + '%' : '—') + ' · 20D最大单日 +' + (setup.maxRet20 || 0) + '% · FIP ' + (setup.fip60 !== undefined ? setup.fip60 : '—')],
      ['成交额稳定×量价 (v7.0)', pill(setup.amtTone || 'neut', setup.amtLabel || '—'), '20D 成交额波动系数 CV=' + (setup.amtCv20 !== undefined ? setup.amtCv20 : '—') + ' · 量价相关 ' + (setup.pvCorr20 !== undefined ? ((setup.pvCorr20 >= 0 ? '+' : '') + setup.pvCorr20) : '—')],
      ['三地专精特征 (v7.0)', pill(setup.v4Model ? (setup.v4Model.dd20 >= -6 ? 'bull' : (setup.v4Model.dd20 <= -15 ? 'warn' : 'neut')) : 'neut', setup.v4Model ? (setup.v4Model.mktTag + ' · 回撤 ' + setup.v4Model.dd20 + '%') : '加载中'), setup.v4Model ? ('120-20D动量 ' + (setup.v4Model.ret120_20 >= 0 ? '+' : '') + setup.v4Model.ret120_20 + '% · 5/20D量比 ' + (setup.v4Model.vol5_20 >= 0 ? '+' : '') + setup.v4Model.vol5_20 + ' · Amihud ' + setup.v4Model.amihud20) : '20D回撤 / 120-20D动量 / 5/20D量比 / Amihud'],
      ['v7.0 纯日线 24F 联合评估', pill(setup.v4Model ? setup.v4Model.tone : 'neut', setup.v4Model ? (setup.v4Model.mktTag + ' · ' + setup.v4Model.label + ' (' + setup.v4Model.prob + '%)') : '模型校准中'), setup.v4Model ? ('20D 期望 ' + (setup.v4Model.expRet >= 0 ? '+' : '') + setup.v4Model.expRet + '% (扣成本净 ' + (setup.v4Model.netRet >= 0 ? '+' : '') + setup.v4Model.netRet + '%) · 主驱动: ' + (setup.v4Model.drivers || '多因子均衡') + ' (OOS IC ' + setup.v4Model.icNote + ')') : '三地纯日线 20D 模型 (v7.0)']
    ];
    if (setup.v4Model && setup.v4Model.regimeNote) {
      rows.unshift(['🛡️ 体制风控提示', pill(setup.v4Model.regimeNote.tone, setup.v4Model.regimeNote.tag), setup.v4Model.regimeNote.desc]);
    }
    if (setup.v4Model && setup.v4Model.sniper) {
      rows.unshift(['⭐ v7.0 BH-FDR 验真场景', pill(setup.v4Model.sniper.tone, setup.v4Model.sniper.tag), '<b>' + setup.v4Model.sniper.desc + '</b>']);
    }
    return '<div class="ta-diag-grid">' + rows.map(function (r) {
      return '<div class="ta-diag-row"><span class="ta-k">' + r[0] + '</span>' + r[1] + '<span class="ta-d">' + r[2] + '</span></div>';
    }).join('') + '</div>';
  }

  function renderGlossaryHtml() {
    return '<div class="gloss-grid">' + GLOSSARY_ITEMS.map(function (g) {
      return '<div class="gloss-card">' +
        '<div class="gloss-hd">' + g.k + '</div>' +
        '<div class="gloss-p"><b>是什么：</b>' + g.what + '</div>' +
        '<div class="gloss-p"><b>怎么看：</b>' + g.read + '</div>' +
        '<div class="gloss-p gloss-trap"><b>常见误区：</b>' + g.trap + '</div>' +
      '</div>';
    }).join('') + '</div>';
  }

  function mountIndicatorBar(containerId, prefs, onChange, opts) {
    var el = document.getElementById(containerId);
    if (!el) return;
    opts = opts || {};
    if (prefs.rsi === undefined) prefs.rsi = false;
    var items = [
      { k: 'ma', label: 'MA 均线 (5/20/60)' },
      { k: 'boll', label: 'BOLL 布林带 (20,2σ)' },
      { k: 'amt', label: '成交额' },
      { k: 'macd', label: 'MACD (12,26,9)' },
      { k: 'rsi', label: 'RSI (14)' }
    ];
    var glossId = containerId + '_gloss';
    var hintId = containerId + '_hint';
    var hasHint = typeof opts.getSetup === 'function';
    el.innerHTML =
      '<div class="ind-bar-main">' +
        '<span class="ctrl-lbl" style="margin-right:4px">同期技术指标</span>' +
        items.map(function (it) {
          return '<button type="button" class="pill sm' + (prefs[it.k] ? ' on' : '') + '" data-ind="' + it.k + '">' + it.label + '</button>';
        }).join('') +
        '<span style="margin-left:auto;display:inline-flex;gap:6px;flex-wrap:wrap">' +
          (hasHint ? '<button type="button" class="btn-sm" id="' + hintId + '_btn" title="做题前客观核对 5 维技术指标，不剧透答案">🔍 T0 盘面体检（不剧透）</button>' : '') +
          '<button type="button" class="btn-sm" id="' + glossId + '_btn" title="查看 MA/BOLL/MACD/RSI/ATR 科学看图指南">📖 指标速查手册</button>' +
        '</span>' +
      '</div>' +
      (hasHint ? '<div id="' + hintId + '" class="coach-drawer" style="display:none"></div>' : '') +
      '<div id="' + glossId + '" class="coach-drawer" style="display:none">' + renderGlossaryHtml() + '</div>';

    el.querySelectorAll('button[data-ind]').forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-ind');
        prefs[k] = !prefs[k];
        b.classList.toggle('on', !!prefs[k]);
        if (onChange) onChange(prefs);
      };
    });

    var gBtn = document.getElementById(glossId + '_btn');
    var gBox = document.getElementById(glossId);
    if (gBtn && gBox) {
      gBtn.onclick = function () {
        var open = gBox.style.display === 'none';
        gBox.style.display = open ? 'block' : 'none';
        gBtn.classList.toggle('on', open);
      };
    }

    if (hasHint) {
      var hBtn = document.getElementById(hintId + '_btn');
      var hBox = document.getElementById(hintId);
      if (hBtn && hBox) {
        hBtn.onclick = function () {
          var open = hBox.style.display === 'none';
          if (open) {
            var stp = opts.getSetup();
            hBox.innerHTML = stp
              ? '<div class="drawer-sub"><b>做题前客观读图清单（严格基于 T0 之前日 K，不含任何未来信息）：</b>先看趋势斜率与乖离率 → 再看布林位置与 RSI → 最后用成交额与 K 线形态核验盈亏比。</div>' + renderSetupTableHtml(stp)
              : '<div class="drawer-sub">当前局面暂无足够 K 线样本生成盘面体检。</div>';
          }
          hBox.style.display = open ? 'block' : 'none';
          hBtn.classList.toggle('on', open);
        };
      }
    }
  }

  function refreshHintDrawer(containerId, setup) {
    var hBox = document.getElementById(containerId + '_hint');
    if (hBox && hBox.style.display !== 'none' && setup) {
      hBox.innerHTML = '<div class="drawer-sub"><b>做题前客观读图清单（严格基于 T0 之前日 K，不含任何未来信息）：</b>先看趋势斜率与乖离率 → 再看布林位置与 RSI → 最后用成交额与 K 线形态核验盈亏比。</div>' + renderSetupTableHtml(setup);
    }
  }

  function buildCandleOption(cfg) {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    // CN-canonical colors; unified-echarts.js auto-swaps symmetrically once when desk_updown === 'hk'
    var up = '#e11d48';
    var dn = '#10b981';
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';

    var prefs = cfg.ind || { ma: true, boll: true, amt: true, macd: true, rsi: false };
    var dates = cfg.dates || [];
    var rawOhlc = cfg.ohlc || [];
    var safeOhlc = rawOhlc.map(function (b) {
      return (Array.isArray(b) && b.length === 4 && isFinite(b[0]) && isFinite(b[1]) && isFinite(b[2]) && isFinite(b[3]))
        ? b
        : ['-', '-', '-', '-'];
    });
    var closes = safeOhlc.map(function (b) { return b[1] === '-' ? null : b[1]; });
    var amts = cfg.amts || cfg.vols || [];

    var subPanels = [];
    if (prefs.amt) subPanels.push('amt');
    if (prefs.macd) subPanels.push('macd');
    if (prefs.rsi) subPanels.push('rsi');

    var grids = [], xAxes = [], yAxes = [], xIdxAll = [];
    var nSub = subPanels.length;
    if (nSub === 0) {
      grids = [{ left: 54, right: 18, top: 34, height: '77%' }];
    } else if (nSub === 1) {
      grids = [
        { left: 54, right: 18, top: 34, height: '58%' },
        { left: 54, right: 18, top: '70%', height: '19%' }
      ];
    } else if (nSub === 2) {
      grids = [
        { left: 54, right: 18, top: 34, height: '46%' },
        { left: 54, right: 18, top: '57%', height: '14%' },
        { left: 54, right: 18, top: '74%', height: '16%' }
      ];
    } else {
      grids = [
        { left: 54, right: 18, top: 32, height: '38%' },
        { left: 54, right: 18, top: '47%', height: '11%' },
        { left: 54, right: 18, top: '61%', height: '13%' },
        { left: 54, right: 18, top: '77%', height: '13%' }
      ];
    }

    var nG = grids.length;
    for (var gi = 0; gi < nG; gi++) {
      xIdxAll.push(gi);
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
      markPoint: cfg.markPoints && cfg.markPoints.length ? { symbolSize: 36, label: { fontSize: 9.5, color: '#fff', fontWeight: 700 }, data: cfg.markPoints } : undefined
    }];

    if (prefs.ma) {
      series.push({ name: 'MA5', type: 'line', data: sma(closes, 5), xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.2, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } });
      series.push({ name: 'MA20', type: 'line', data: sma(closes, 20), xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.7, color: '#6366f1' }, itemStyle: { color: '#6366f1' } });
      series.push({ name: 'MA60', type: 'line', data: sma(closes, 60), xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.6, type: 'dashed', color: '#0ea5e9' }, itemStyle: { color: '#0ea5e9' } });
    }
    if (prefs.boll) {
      var bb = bollinger(closes, 20, 2);
      series.push({ name: 'BOLL上轨', type: 'line', data: bb.up, xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.1, type: 'dashed', color: '#06b6d4', opacity: 0.78 }, itemStyle: { color: '#06b6d4' } });
      series.push({ name: 'BOLL下轨', type: 'line', data: bb.dn, xAxisIndex: 0, yAxisIndex: 0, showSymbol: false, lineStyle: { width: 1.1, type: 'dashed', color: '#06b6d4', opacity: 0.78 }, itemStyle: { color: '#06b6d4' } });
    }
    (cfg.overlays || []).forEach(function (ov) {
      series.push({
        name: ov.name, type: 'line', data: ov.data, xAxisIndex: 0, yAxisIndex: 0, showSymbol: false,
        lineStyle: { width: ov.width || 1.5, type: ov.type || 'solid', color: ov.color }, itemStyle: { color: ov.color }
      });
    });

    subPanels.forEach(function (kind, sIdx) {
      var curG = sIdx + 1;
      if (kind === 'amt') {
        yAxes.push({ type: 'value', scale: true, gridIndex: curG, splitNumber: 2, name: '成交额', nameTextStyle: { fontSize: 9.5, color: ink }, axisLabel: { show: false }, splitLine: { show: false } });
        series.push({
          name: '成交额', type: 'bar', xAxisIndex: curG, yAxisIndex: curG, barMaxWidth: 7,
          data: amts.map(function (v, i) {
            var b = safeOhlc[i];
            if (b[0] === '-' || v === null || v === undefined || !isFinite(v)) return null;
            return { value: v, itemStyle: { color: b[1] >= b[0] ? up : dn, opacity: 0.55 } };
          })
        });
      } else if (kind === 'macd') {
        var m = macd(closes, 12, 26, 9);
        yAxes.push({ type: 'value', scale: true, gridIndex: curG, splitNumber: 2, name: 'MACD', nameTextStyle: { fontSize: 9.5, color: ink }, axisLabel: { color: ink, fontSize: 9 }, splitLine: { lineStyle: { color: split } } });
        series.push({
          name: 'MACD柱', type: 'bar', xAxisIndex: curG, yAxisIndex: curG, barMaxWidth: 6,
          data: m.hist.map(function (v) { return v === null ? null : { value: v, itemStyle: { color: v >= 0 ? up : dn, opacity: 0.7 } }; })
        });
        series.push({ name: 'DIF', type: 'line', data: m.dif, xAxisIndex: curG, yAxisIndex: curG, showSymbol: false, lineStyle: { width: 1.3, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } });
        series.push({ name: 'DEA', type: 'line', data: m.dea, xAxisIndex: curG, yAxisIndex: curG, showSymbol: false, lineStyle: { width: 1.3, color: '#3b82f6' }, itemStyle: { color: '#3b82f6' } });
      } else if (kind === 'rsi') {
        var rS = rsiSeries(closes, 14);
        yAxes.push({ type: 'value', min: 0, max: 100, interval: 35, gridIndex: curG, name: 'RSI14', nameTextStyle: { fontSize: 9.5, color: ink }, axisLabel: { color: ink, fontSize: 9 }, splitLine: { lineStyle: { color: split } } });
        series.push({
          name: 'RSI(14)', type: 'line', data: rS, xAxisIndex: curG, yAxisIndex: curG, showSymbol: false,
          lineStyle: { width: 1.5, color: '#8b5cf6' }, itemStyle: { color: '#8b5cf6' },
          markLine: {
            silent: true, symbol: 'none', label: { show: false },
            data: [
              { yAxis: 70, lineStyle: { type: 'dashed', color: '#dc2626', width: 1 } },
              { yAxis: 30, lineStyle: { type: 'dashed', color: '#059669', width: 1 } }
            ]
          }
        });
      }
    });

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
          if (prefs.amt && amts[idx] !== null && amts[idx] !== undefined && isFinite(amts[idx])) {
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

  function getEmpirical(key, horizonDays) {
    if (horizonDays && horizonDays <= 30 && EMPIRICAL_20D[key]) return EMPIRICAL_20D[key];
    return EMPIRICAL[key] || EMPIRICAL.bull_ma_macd;
  }

  function renderCoach(containerId, cfg) {
    var el = document.getElementById(containerId);
    if (!el) return;
    el.style.display = 'block';
    var cls = cfg.win ? 'coach-card win' : 'coach-card loss';
    var eloCls = cfg.eloDelta >= 0 ? 'coach-elo up' : 'coach-elo dn';
    var eloTxt = 'ELO ' + (cfg.eloDelta >= 0 ? '+' : '') + cfg.eloDelta + ' → ' + cfg.eloNow + ' (' + cfg.tierName + ')';
    var linkHtml = '';

    var poHtml = cfg.poHtml || '';
    if (!poHtml && cfg.setup && cfg.userDir !== undefined) {
      var po = diagnoseProcessOutcome(cfg.userDir, cfg.setup, cfg.win);
      poHtml = '<div class="po-banner ' + po.cls + '"><b>' + po.tag + '</b><span>' + po.msg + '</span></div>';
    }

    var fwdHtml = cfg.pathHtml || '';
    if (!fwdHtml && cfg.setup && cfg.setup.fwd) {
      var f = cfg.setup.fwd;
      var stopNote = f.stopHitLong !== null
        ? ('若设 2×ATR 多头止损（' + cfg.setup.stopLong + '），将在 <b>T+' + f.stopHitLong + '日</b>触发风控离场')
        : ('全程未触及 2×ATR 多头止损线（' + cfg.setup.stopLong + '），结构持仓稳健');
      fwdHtml = '<div class="path-strip">' +
        '<span>后续最大冲高 (MFE)：<b style="color:#12874a">+' + f.mfeLong + '%</b></span>' +
        '<span>后续最大回撤 (MAE)：<b style="color:#c8322b">' + f.maeLong + '%</b></span>' +
        '<span>' + stopNote + '</span>' +
      '</div>';
    }

    var logicHtml = Array.isArray(cfg.logic)
      ? '<ul>' + cfg.logic.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>'
      : '<p>' + cfg.logic + '</p>';
    var indHtml = cfg.indHtml || (cfg.setup
      ? renderSetupTableHtml(cfg.setup)
      : (Array.isArray(cfg.indicators)
          ? '<ul>' + cfg.indicators.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul>'
          : '<p>' + (cfg.indicators || '') + '</p>'));

    var hz = cfg.horizonDays || 60;
    var emp = cfg.empirical || (cfg.setup && getEmpirical(cfg.setup.empKey, hz)) || EMPIRICAL.bull_ma_macd;
    var baseLine = cfg.baseLine || (hz <= 30 ? BASE_20D : BASE_60D);
    var empStatLbl = cfg.empStatLabel || '5Y 实证分布';
    var empHtml = '<ul>' +
      '<li><b>核心识别框架</b>：' + emp.name + '</li>' +
      '<li><b>' + empStatLbl + '</b>：' + emp.stat + '</li>' +
      '<li><b>适用与失效边界</b>：' + emp.fit + '</li>' +
      (cfg.showBase60 !== false ? '<li style="color:var(--ink3);font-size:11.5px"><b>全池无条件对照</b>：' + baseLine + '</li>' : '') +
    '</ul>';

    var indBoxTitle = cfg.indTitle || (cfg.setup ? '📐 T0 全维技术指标 & v7.0 模型体检（客观事实）' : '📐 图表辅助线与核心指标');
    var empBoxTitle = cfg.empTitle || '📊 5Y 真实大样本实证对照';

    el.className = cls;
    el.innerHTML =
      '<div class="coach-top">' +
        '<span class="coach-verdict">' + cfg.verdict + '</span>' +
        '<span class="' + eloCls + '">' + eloTxt + '</span>' +
        linkHtml +
      '</div>' +
      poHtml +
      fwdHtml +
      '<div class="coach-grid">' +
        '<div class="coach-box"><h4>🎯 本局真相与路径复盘</h4><p>' + cfg.summary + '</p></div>' +
        '<div class="coach-box"><h4>' + indBoxTitle + '</h4>' + indHtml + '</div>' +
        '<div class="coach-box"><h4>🧠 专业买方分析与避坑要点</h4>' + logicHtml + '</div>' +
        '<div class="coach-box"><h4>' + empBoxTitle + '</h4>' + empHtml + '</div>' +
      '</div>';
  }


  // Shared v6.0 Intraday 5m Execution & Anti-Chasing Evaluator (18 features, strictly PIT at t0Idx)
  function evaluateIntradayV4(sess, t0Idx, opts) {
    if (!MODEL_V4 || !MODEL_V4.intraday || !sess || !sess.c || sess.c.length < 15) return null;
    var mod = MODEL_V4.intraday;
    var o = sess.o, h = sess.h, l = sess.l, c = sess.c, v = sess.v || [];
    var n = c.length, lim = _clamp(t0Idx, Math.min(14, n - 1), n - 1);
    var pc = sess.pc || o[0] || c[0];
    if (!(pc > 0)) return null;

    var vwap = new Array(n), sd = new Array(n), cumV = new Array(n);
    var cv = 0, pv = 0, p2v = 0;
    for (var i = 0; i <= lim; i++) {
      var tp = (h[i] + l[i] + c[i]) / 3;
      var vi = Math.max(0, v[i] || 0);
      cv += vi; pv += tp * vi; p2v += tp * tp * vi;
      cumV[i] = cv;
      var vwBar = cv > 0 ? (pv / cv) : tp;
      vwap[i] = vwBar;
      sd[i] = Math.sqrt(cv > 0 ? Math.max(0, p2v / cv - vwBar * vwBar) : 0);
    }
    var cSl = c.slice(0, lim + 1);
    var e9 = ema(cSl, 9), e21 = ema(cSl, 21);
    var px = c[lim], vw0 = vwap[lim], sd0 = sd[lim] || 0;
    var vz = _clamp(sd0 > 1e-6 ? ((px - vw0) / sd0) : 0, -4, 4);
    var vwPrev = vwap[Math.max(0, lim - 6)] || vw0;
    var vwSlope = _clamp(vwPrev > 0 ? ((vw0 / vwPrev - 1) * 100) : 0, -3, 3);
    var gapPct = _clamp((o[0] / pc - 1) * 100, -10, 10);
    var gapFail = (gapPct > 1.0 && vz < -0.3) ? -1 : ((gapPct < -1.0 && vz > 0.3) ? 1 : 0);
    var orbN = Math.min(6, lim + 1), orbHi = -Infinity, orbLo = Infinity;
    for (var k = 0; k < orbN; k++) { if (h[k] > orbHi) orbHi = h[k]; if (l[k] < orbLo) orbLo = l[k]; }
    var orbPos = _clamp((px - 0.5 * (orbHi + orbLo)) / Math.max(1e-6, orbHi - orbLo), -3, 3);
    var hadHi = false, hadLo = false;
    for (var k2 = 6; k2 < lim; k2++) { if (h[k2] > orbHi) hadHi = true; if (l[k2] < orbLo) hadLo = true; }
    var orbTrap = (hadHi && px < orbHi && vz < 0) ? -1 : ((hadLo && px > orbLo && vz > 0) ? 1 : 0);
    var e921 = _clamp(px > 0 ? ((e9[lim] - e21[lim]) / px * 100) : 0, -3, 3);

    var ofiNum = 0, abvCnt = 0;
    for (var ko = 0; ko <= lim; ko++) {
      var bhl = h[ko] - l[ko];
      var bclv = bhl > 1e-8 ? _clamp(((c[ko] - l[ko]) - (h[ko] - c[ko])) / bhl, -1, 1) : 0;
      ofiNum += bclv * Math.max(0, v[ko] || 0);
      if (c[ko] >= vwap[ko]) abvCnt++;
    }
    var ofi5m = cumV[lim] > 0 ? (ofiNum / cumV[lim]) : 0;
    var vwAbove = abvCnt / Math.max(1, lim + 1);
    var rvSum = 0;
    for (var kr = Math.max(0, lim - 5); kr <= lim; kr++) {
      var br = o[kr] > 0 ? (c[kr] / o[kr] - 1) : 0;
      rvSum += br * br;
    }
    var rv30m = _clamp(Math.sqrt(rvSum) * 100, 0, 8.0);

    var p1Close1h = isFinite(mod.mu[16]) ? mod.mu[16] : 0;
    var p10Ofi = isFinite(mod.mu[17]) ? mod.mu[17] : 0;
    var hasP10 = false;
    var priorList = (opts && Array.isArray(opts.priorSessions)) ? opts.priorSessions.slice(-10) : [];
    if (priorList.length >= 1) {
      hasP10 = true;
      var sOfi = 0;
      priorList.forEach(function (ps, pi) {
        var pn = ps.c.length, pk = Math.min(12, Math.floor(pn / 3));
        var c1r = ps.o[pn - pk] > 0 ? ((ps.c[pn - 1] / ps.o[pn - pk] - 1) * 100) : 0;
        var pcv = 0, pof = 0;
        for (var pj = 0; pj < pn; pj++) {
          var pvj = Math.max(0, ps.v[pj] || 0);
          pcv += pvj;
          var phl = ps.h[pj] - ps.l[pj];
          pof += (phl > 1e-8 ? _clamp(((ps.c[pj] - ps.l[pj]) - (ps.h[pj] - ps.c[pj])) / phl, -1, 1) : 0) * pvj;
        }
        if (pi === priorList.length - 1) p1Close1h = _clamp(c1r, -5, 5);
        sOfi += pcv > 0 ? (pof / pcv) : 0;
      });
      p10Ofi = _clamp(sOfi / priorList.length, -1, 1);
    }

    var dAtrp = (opts && isFinite(opts.adr)) ? _clamp(opts.adr, 0.3, 12.0) : (isFinite(mod.mu[14]) ? mod.mu[14] : 2.5);
    // v7.0 new intraday features: 15m directional volume surge & intraday range anti-chasing
    var chiI = -Infinity, cloI = Infinity;
    for (var km2 = 0; km2 <= lim; km2++) { if (h[km2] > chiI) chiI = h[km2]; if (l[km2] < cloI) cloI = l[km2]; }
    var rngPosI = _clamp(((px - cloI) / Math.max(1e-8, chiI - cloI)) * 2.0 - 1.0, -1, 1);
    var vRecI = 0, clvRecI = 0, recCI = 0;
    for (var kv2 = Math.max(0, lim - 2); kv2 <= lim; kv2++) {
      vRecI += Math.max(0, v[kv2] || 0);
      var rhl2 = h[kv2] - l[kv2];
      clvRecI += rhl2 > 1e-8 ? _clamp(((c[kv2] - l[kv2]) - (h[kv2] - c[kv2])) / rhl2, -1, 1) : 0;
      recCI++;
    }
    var vsDirI = _clamp((clvRecI / Math.max(1, recCI)) * Math.log(((vRecI / Math.max(1, recCI)) + 1.0) / ((cumV[lim] / Math.max(1, lim + 1)) + 1.0)), -2, 2);

    // Exact v7.0 20-feature vector
    var rv = [
      gapPct, gapFail, vz, vwSlope, e921, orbPos, orbTrap, ofi5m, rv30m,
      vwAbove, mod.mu[10], mod.mu[11],
      mod.mu[12], mod.mu[13], dAtrp, mod.mu[15], p1Close1h, p10Ofi,
      vsDirI, rngPosI
    ];

    var mk = (opts && opts.market) ? opts.market : null;
    var bm = (mk && mod.by_market && mod.by_market[mk]) ? mod.by_market[mk] : mod;
    var wL = bm.w_log || mod.w_log, wR = bm.w_ret || mod.w_ret;
    var zL = (bm.b_log !== undefined) ? bm.b_log : mod.b_log;
    var eR = (bm.b_ret !== undefined) ? bm.b_ret : mod.b_ret;
    var zCap = mod.z_cap || 4.0, topC = [];
    var nF = Math.min(mod.features.length, rv.length, mod.mu.length, mod.sd.length, wL.length);
    for (var j = 0; j < nF; j++) {
      var rvj = isFinite(rv[j]) ? rv[j] : mod.mu[j];
      var z = _zTanh(rvj, mod.mu[j], mod.sd[j], zCap);
      var cl = (wL[j] || 0) * z;
      zL += cl; eR += (wR[j] || 0) * z;
      if (Math.abs(cl) > 0.002) topC.push({ n: (mod.feat_meta[j] && mod.feat_meta[j].n) || mod.features[j], c: cl });
    }
    topC.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
    var rp = _sigmoid(zL);
    var qBins = (bm.oos_quintiles && bm.oos_quintiles.length >= 5) ? bm.oos_quintiles : mod.oos_quintiles;
    var qBin = null;
    (qBins || []).forEach(function (b) { if (!qBin && rp >= b.lo && rp <= b.hi) qBin = b; });
    if (!qBin && qBins && qBins.length) qBin = rp < qBins[0].lo ? qBins[0] : qBins[qBins.length - 1];
    var qNum = qBin ? qBin.q : 3;
    var calP = qBin ? (0.45 * rp * 100 + 0.55 * qBin.win) : (rp * 100);
    var calR = qBin ? (0.45 * eR + 0.55 * qBin.avg) : eR;
    var qLbl = qNum >= 5 ? 'Q5 承接执行窗' : (qNum === 4 ? 'Q4 温和偏多' : (qNum === 3 ? 'Q3 中性观望' : (qNum === 2 ? 'Q2 偏弱防追' : 'Q1 高危防追高')));
    var qTone = qNum >= 4 ? 'bull' : (qNum <= 2 ? 'bear' : 'neut');
    var mkMap = { US: '美股执行分档', HK: '港股执行分档', A: 'A股执行分档' };
    var icVal = bm.oos_ic !== undefined ? bm.oos_ic : mod.oos_ic;

    // Data-driven execution / anti-chasing setup from mod.sniper_setups
    var sMap = {};
    (mod.sniper_setups || []).forEach(function (s) { sMap[s.k] = s; });
    function fmtExec(k) {
      var s = sMap[k];
      if (!s) return null;
      return {
        tone: s.bull ? 'bull' : 'bear',
        tag: (s.bull ? '⚡ ' : '🛡️ ') + s.name,
        desc: (s.bull ? ('IS ' + s.win_is + '% / OOS收涨 ' + s.win_oos + '% · 毛均益 +' + s.avg_oos + '% (n=' + s.n_oos + '，作顺势择时降滑点)')
                      : ('IS ' + s.win_is + '% / OOS回落 ' + s.win_oos + '% · 毛均益 ' + s.avg_oos + '% (n=' + s.n_oos + '，防盘中追高)'))
      };
    }
    var sniperExec = null;
    if (qNum >= 5 && hasP10 && p1Close1h > 0.3 && vz > 0) sniperExec = fmtExec('i_exec_q5_close1h');
    else if (qNum >= 5 && (gapFail > 0 || gapPct < -0.5)) sniperExec = fmtExec('i_exec_q5_reclaim');
    else if (qNum >= 5 && ofi5m > 0.15) sniperExec = fmtExec('i_exec_q5_ofi');
    else if (qNum >= 5 && rv30m < 0.65 && vz > 0) sniperExec = fmtExec('i_exec_q5_lowvol');
    else if (qNum <= 2 && gapPct > 0.8) sniperExec = fmtExec('i_avoid_gap_up');
    else if (qNum <= 2 && hasP10 && p1Close1h < -0.3) sniperExec = fmtExec('i_avoid_p1_dump');
    else if (qNum <= 2 && vsDirI < -0.25) sniperExec = fmtExec('i_avoid_vs_bear');

    return {
      q: qNum, label: qLbl, tone: qTone, prob: +calP.toFixed(1), expRet: +calR.toFixed(2),
      market: mk || 'ALL',
      mktTag: (mk && mkMap[mk]) ? mkMap[mk] : '全池 18F 执行',
      icNote: (icVal >= 0 ? '+' : '') + Number(icVal).toFixed(3),
      sniper: sniperExec,
      costWarning: mod.cost_warning || '',
      drivers: topC.slice(0, 2).map(function (x) { return x.n.replace(/【[^】]+】/g, '').replace(/（[^）]+）/g, '').replace(/\([^)]+\)/g, '') + (x.c >= 0 ? '↑' : '↓'); }).join(' · ')
    };
  }


  // Shared v6.0 Pre-Earnings 5-Pillar Model Evaluator (27f + 3 2-way interactions + IS-locked quintiles + honest D-30 demotion)
  function evaluateEarningsPre(ohlc, vols, t0Idx, opts) {
    if (!MODEL_V4 || !MODEL_V4.earnings_pre || !ohlc || t0Idx < 60 || t0Idx >= ohlc.length) return null;
    var baseMod = MODEL_V4.earnings_pre;
    var mod = baseMod, horizonKey = 'd0', horizonLabel = 'D-0 财报前夕模型 (v7.0)', isRolling = false;
    var dir1Reliable = baseMod.direction_1d ? (baseMod.direction_1d.reliable !== false) : true;
    var dir5Reliable = baseMod.direction_5d ? (baseMod.direction_5d.reliable !== false) : true;
    if (opts && isFinite(opts.horizonDays) && MODEL_V4.earnings_radar && MODEL_V4.earnings_radar.horizons) {
      var hd = Math.max(0, Number(opts.horizonDays));
      var hs = MODEL_V4.earnings_radar.horizons;
      var pickKey = hd <= 3 ? 'd0' : (hd <= 10 ? 'd5' : (hd <= 22 ? 'd15' : 'd30'));
      if (hs[pickKey]) {
        var hObj = hs[pickKey];
        mod = {
          mu: hObj.mu, sd: hObj.sd, features: baseMod.features, feat_meta: baseMod.feat_meta,
          direction_1d: hObj.direction_1d, direction_5d: hObj.direction_5d, volatility_5d: hObj.volatility_5d
        };
        horizonKey = pickKey;
        horizonLabel = hObj.label || pickKey;
        dir1Reliable = hObj.dir1_reliable !== false;
        dir5Reliable = hObj.dir5_reliable !== false;
        isRolling = true;
      }
    }
    var o = [], h = [], l = [], c = [], v = [];
    for (var i = 0; i <= t0Idx; i++) {
      var b = ohlc[i];
      o.push(b[0]); c.push(b[1]); l.push(b[2]); h.push(b[3]);
      v.push(Math.max(0, (vols && vols[i]) || 0));
    }
    var c0 = c[t0Idx];
    if (!(c0 > 0)) return null;

    var s5 = 0, s10 = 0, s20 = 0, s60 = 0;
    for (var k = t0Idx - 59; k <= t0Idx; k++) {
      s60 += v[k];
      if (k >= t0Idx - 19) s20 += v[k];
      if (k >= t0Idx - 9) s10 += v[k];
      if (k >= t0Idx - 4) s5 += v[k];
    }
    var pre_vol5_20 = _clamp(Math.log(((s5 / 5) + 1) / ((s20 / 20) + 1)), -1.5, 1.5);
    var pre_vol10_60 = _clamp(Math.log(((s10 / 10) + 1) / ((s60 / 60) + 1)), -1.5, 1.5);
    var pre_ret60 = c[t0Idx - 60] > 0 ? _clamp((c0 / c[t0Idx - 60] - 1) * 100, -60, 100) : 0;

    var amiS = 0;
    for (var ka = t0Idx - 19; ka <= t0Idx; ka++) {
      var amt = Math.max(1e-3, c[ka] * v[ka]);
      var ar = c[ka - 1] > 0 ? Math.abs(c[ka] / c[ka - 1] - 1) : 0;
      amiS += ar / amt;
    }
    var pre_amihud20 = _clamp(Math.log(1 + (amiS / 20) * 1e9), 0, 10);

    var ln2c = 2 * Math.LN2 - 1, gkS = 0, gkC = 0;
    for (var kg = t0Idx - 19; kg <= t0Idx; kg++) {
      if (o[kg] > 0 && l[kg] > 0 && h[kg] >= l[kg] && c[kg] > 0) {
        var lhl = Math.log(h[kg] / l[kg]), lco = Math.log(c[kg] / o[kg]);
        gkS += Math.max(0, 0.5 * lhl * lhl - ln2c * lco * lco);
        gkC++;
      }
    }
    var pre_gk20 = _clamp(Math.sqrt(gkS / Math.max(1, gkC)) * 100, 0.3, 12);

    var dr = [];
    for (var kr = t0Idx - 59; kr <= t0Idx; kr++) {
      if (kr > 0 && c[kr - 1] > 0) dr.push(c[kr] / c[kr - 1] - 1);
    }
    function rvCalc(arr) {
      if (!arr.length) return 25;
      var ss = 0;
      for (var ii = 0; ii < arr.length; ii++) ss += arr[ii] * arr[ii];
      return Math.sqrt((ss / arr.length) * 252) * 100;
    }
    var rv5 = rvCalc(dr.slice(-5)), rv20 = rvCalc(dr.slice(-20)), rv60 = rvCalc(dr);
    var pre_rv5_20 = _clamp(rv5 / Math.max(5, rv20), 0.3, 2.5);
    var pre_rv60 = _clamp(rv60, 8, 120);

    var m20 = 0;
    for (var kb = t0Idx - 19; kb <= t0Idx; kb++) m20 += c[kb];
    m20 /= 20;
    var v20 = 0;
    for (var kb2 = t0Idx - 19; kb2 <= t0Idx; kb2++) v20 += (c[kb2] - m20) * (c[kb2] - m20);
    var pre_boll_bw = m20 > 0 ? _clamp(4 * Math.sqrt(v20 / 20) / m20 * 100, 2, 60) : 12;

    var trs = [];
    for (var kt = t0Idx - 59; kt <= t0Idx; kt++) {
      var prevC = kt > 0 ? c[kt - 1] : o[kt];
      trs.push(Math.max(h[kt] - l[kt], Math.abs(h[kt] - prevC), Math.abs(l[kt] - prevC)));
    }
    var atr14 = trs.slice(-14).reduce(function (a, b) { return a + b; }, 0) / 14;
    var atr60 = trs.reduce(function (a, b) { return a + b; }, 0) / trs.length;
    var pre_atr_rat = atr60 > 1e-8 ? _clamp(atr14 / atr60, 0.4, 2.2) : 1.0;

    var o0 = opts || {};
    var pre_hist_ern_move = isFinite(o0.histErnMove) ? _clamp(o0.histErnMove, 1, 25) : null;
    var hasIv = isFinite(o0.iv30) && o0.iv30 > 0;
    var pre_iv30 = hasIv ? _clamp(o0.iv30, 10, 150) : null;
    var pre_vrp = hasIv ? _clamp(pre_iv30 - rv20, -40, 60) : null;
    var pre_iv_chg4w = isFinite(o0.ivChg4w) ? _clamp(o0.ivChg4w, -30, 40) : null;
    var pre_iv_pct1y = isFinite(o0.ivPct1y) ? _clamp(o0.ivPct1y, 0, 100) : null;
    var lag_r1w = isFinite(o0.lagR1w) ? _clamp(o0.lagR1w, -30, 30) : null;

    var eeo_tp_upside = isFinite(o0.tpUpside) ? _clamp(o0.tpUpside, -50, 100) : null;
    var eeo_tp_rev1m = isFinite(o0.tpRev1m) ? _clamp(o0.tpRev1m, -30, 30) : null;
    var eeo_buy_rat = isFinite(o0.buyRat) ? _clamp(o0.buyRat, 0, 1) : null;
    var eeo_fwd_pe = (isFinite(o0.fwdPe) && o0.fwdPe > 0) ? _clamp(o0.fwdPe, 3, 120) : null;
    var hasEeo = (eeo_tp_upside !== null || eeo_tp_rev1m !== null || eeo_buy_rat !== null);

    var opt_sk = isFinite(o0.optSk) ? _clamp(o0.optSk, -15, 25) : null;
    var opt_pcr = (isFinite(o0.optPcr) && o0.optPcr > 0) ? _clamp(o0.optPcr, 0.2, 2.5) : null;
    var opt_pcr_chg1m = isFinite(o0.optPcrChg1m) ? _clamp(o0.optPcrChg1m, -0.8, 0.8) : null;

    var maxRet20 = 0;
    for (var km = Math.max(1, t0Idx - 19); km <= t0Idx; km++) {
      if (c[km - 1] > 0) { var drk = (c[km] / c[km - 1] - 1) * 100; if (drk > maxRet20) maxRet20 = drk; }
    }
    var pre_max_ret20 = _clamp(maxRet20, 0, 25);
    var hi250 = 0;
    for (var kh = Math.max(0, t0Idx - 249); kh <= t0Idx; kh++) if (h[kh] > hi250) hi250 = h[kh];
    var pre_hi250_prox = hi250 > 0 ? _clamp(c0 / hi250, 0.3, 1.0) : 0.85;
    var fa_roe_chg = isFinite(o0.roeChg) ? _clamp(o0.roeChg, -15, 15) : null;
    var si_short_pct = (isFinite(o0.siPct) && o0.siPct >= 0) ? _clamp(o0.siPct, 0, 25) : null;
    var si_rz_pct = (isFinite(o0.rzPct) && o0.rzPct >= 0) ? _clamp(o0.rzPct, 0, 15) : null;

    var raw = [
      pre_vol5_20, pre_vol10_60, pre_ret60, pre_amihud20,
      pre_gk20, pre_hist_ern_move, pre_boll_bw, pre_atr_rat,
      pre_rv5_20, pre_rv60,
      pre_iv30, pre_vrp, pre_iv_chg4w, pre_iv_pct1y,
      lag_r1w,
      eeo_tp_upside, eeo_tp_rev1m, eeo_buy_rat, eeo_fwd_pe,
      opt_sk, opt_pcr, opt_pcr_chg1m,
      fa_roe_chg, si_short_pct, si_rz_pct, pre_max_ret20, pre_hi250_prox
    ];
    var zCapE = (MODEL_V4.earnings_radar && MODEL_V4.earnings_radar.z_cap) || baseMod.z_cap || 4.0;
    var nF = Math.min(raw.length, mod.mu.length, mod.sd.length);
    var interNames = ['逼空交互(做空×ROE改善)', '见光死交互(抬目标价×高VRP)', '拥挤脉冲交互(放量×波动)'];
    function evalBucket(bMod) {
      var bzs = [];
      for (var ii = 0; ii < nF; ii++) {
        if (raw[ii] === null || !isFinite(raw[ii])) bzs.push(0);
        else bzs.push(_zTanh(raw[ii], bMod.mu[ii], bMod.sd[ii], zCapE));
      }
      var biV = [
        _clamp((bzs[23] || 0) * (bzs[22] || 0), -4, 4),
        _clamp(Math.max(0, bzs[16] || 0) * Math.max(0, bzs[11] || 0), 0, 6),
        _clamp(Math.max(0, bzs[0] || 0) * Math.max(0, bzs[8] || 0), 0, 6)
      ];
      var s1 = 0, s5 = 0, sv = 0, drv1 = [], drv5 = [], drvv = [];
      var w1 = bMod.direction_1d.weights, w5 = (bMod.direction_5d && bMod.direction_5d.weights) || w1, wv0 = bMod.volatility_5d.weights;
      for (var jj = 0; jj < nF; jj++) {
        var x1 = (w1[jj] || 0) * bzs[jj], x5 = (w5[jj] || 0) * bzs[jj], xv = (wv0[jj] || 0) * bzs[jj];
        s1 += x1; s5 += x5; sv += xv;
        var fnn = (baseMod.feat_meta[jj] && baseMod.feat_meta[jj].n) || baseMod.features[jj];
        if (Math.abs(x1) > 0.02) drv1.push({ n: fnn, c: x1 });
        if (Math.abs(x5) > 0.02) drv5.push({ n: fnn, c: x5 });
        if (Math.abs(xv) > 0.02) drvv.push({ n: fnn, c: xv });
      }
      for (var kk = 0; kk < 3; kk++) {
        if (w1.length > nF + kk) { var ix1 = (w1[nF + kk] || 0) * biV[kk]; s1 += ix1; if (Math.abs(ix1) > 0.02) drv1.push({ n: interNames[kk], c: ix1 }); }
        if (w5.length > nF + kk) { var ix5 = (w5[nF + kk] || 0) * biV[kk]; s5 += ix5; if (Math.abs(ix5) > 0.02) drv5.push({ n: interNames[kk], c: ix5 }); }
      }
      function pq(qs, sc) {
        var hit = null;
        (qs || []).forEach(function (b) { if (!hit && sc >= b.lo && sc <= b.hi) hit = b; });
        if (!hit && qs && qs.length) hit = sc < qs[0].lo ? qs[0] : qs[qs.length - 1];
        return hit;
      }
      return { s1: s1, s5: s5, sv: sv, drv1: drv1, drv5: drv5, drvv: drvv, q1: pq(bMod.direction_1d.oos_quintiles, s1), q5: pq(bMod.direction_5d && bMod.direction_5d.oos_quintiles, s5), qv: pq(bMod.volatility_5d.oos_quintiles, sv) };
    }
    var mainRes = evalBucket(mod);
    var d1Score = mainRes.s1, d5Score = mainRes.s5, vScore = mainRes.sv;
    var d1Drv = mainRes.drv1, d5Drv = mainRes.drv5, vDrv = mainRes.drvv;
    var dq1 = mainRes.q1, dq5 = mainRes.q5, vq = mainRes.qv;
    if (isRolling && opts && isFinite(opts.horizonDays) && MODEL_V4.earnings_radar && MODEL_V4.earnings_radar.horizons) {
      var hd0 = Math.max(0, Math.min(30, Number(opts.horizonDays)));
      var knots = [{ d: 0, k: 'd0' }, { d: 5, k: 'd5' }, { d: 15, k: 'd15' }, { d: 30, k: 'd30' }];
      var hsMap = MODEL_V4.earnings_radar.horizons;
      for (var ki = 0; ki < knots.length - 1; ki++) {
        if (hd0 > knots[ki].d && hd0 < knots[ki + 1].d && hsMap[knots[ki].k] && hsMap[knots[ki + 1].k]) {
          var alpha = (hd0 - knots[ki].d) / (knots[ki + 1].d - knots[ki].d);
          var hA = hsMap[knots[ki].k], hB = hsMap[knots[ki + 1].k];
          var rA = evalBucket(hA), rB = evalBucket(hB);
          // FIX: never blend unreliable d30 directional noise into reliable d15 direction probabilities!
          if (rA.q1 && rB.q1 && dir1Reliable && hA.dir1_reliable !== false && hB.dir1_reliable !== false) dq1 = { q: dq1 ? dq1.q : 3, win_1d: +((1 - alpha) * rA.q1.win_1d + alpha * rB.q1.win_1d).toFixed(1), avg_1d: +((1 - alpha) * rA.q1.avg_1d + alpha * rB.q1.avg_1d).toFixed(2) };
          if (rA.q5 && rB.q5 && dir5Reliable && hA.dir5_reliable !== false && hB.dir5_reliable !== false) dq5 = { q: dq5 ? dq5.q : 3, win_5d: +((1 - alpha) * rA.q5.win_5d + alpha * rB.q5.win_5d).toFixed(1), avg_5d: +((1 - alpha) * rA.q5.avg_5d + alpha * rB.q5.avg_5d).toFixed(2) };
          if (rA.qv && rB.qv) vq = { q: vq ? vq.q : 3, avg_abs5d: +((1 - alpha) * rA.qv.avg_abs5d + alpha * rB.qv.avg_abs5d).toFixed(2), avg_abs1d: +((1 - alpha) * rA.qv.avg_abs1d + alpha * rB.qv.avg_abs1d).toFixed(2), big8_prob: +((1 - alpha) * rA.qv.big8_prob + alpha * rB.qv.big8_prob).toFixed(1), big12_prob: +((1 - alpha) * rA.qv.big12_prob + alpha * rB.qv.big12_prob).toFixed(1) };
          break;
        }
      }
    }
    d1Drv.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
    d5Drv.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
    vDrv.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });

    var dirQ = dir1Reliable ? (dq1 ? dq1.q : 3) : 3;
    var dir5Q = dir5Reliable ? (dq5 ? dq5.q : 3) : 3;
    var volQ = vq ? vq.q : 3;

    var dirLbl = !dir1Reliable ? '远期方向中性(仅看波动)' : (dirQ >= 5 ? 'Q5 偏多清洁低波' : (dirQ === 4 ? 'Q4 温和偏多' : (dirQ === 3 ? 'Q3 方向中性' : (dirQ === 2 ? 'Q2 偏拥挤谨慎' : 'Q1 拥挤高危见光死'))));
    var dir5Lbl = !dir5Reliable ? '远期5D中性' : (dir5Q >= 5 ? 'Q5 5D修复优选' : (dir5Q === 4 ? 'Q4 5D偏多' : (dir5Q === 3 ? 'Q3 5D中性' : (dir5Q === 2 ? 'Q2 5D偏弱' : 'Q1 5D预期过满防杀'))));
    var volLbl = volQ >= 5 ? 'Q5 极高变盘预警' : (volQ === 4 ? 'Q4 偏高波动' : (volQ === 3 ? 'Q3 常规财报波动' : (volQ === 2 ? 'Q2 温和低波' : 'Q1 极低波动')));

    // Data-driven alert descriptions directly from current bucket's IS-locked OOS stats (suppress directional alerts when !dir1Reliable!)
    var q1Bin = mod.direction_1d && mod.direction_1d.oos_quintiles && mod.direction_1d.oos_quintiles[0];
    var q5vBin = mod.volatility_5d && mod.volatility_5d.oos_quintiles && mod.volatility_5d.oos_quintiles[4];
    var q1DnWin = q1Bin ? (100 - q1Bin.win_1d).toFixed(1) : '61.9';
    var q1Avg1d = q1Bin ? q1Bin.avg_1d.toFixed(2) : '-1.55';
    var q5Abs5 = q5vBin ? q5vBin.avg_abs5d.toFixed(1) : '10.8';
    var q5Big8 = q5vBin ? q5vBin.big8_prob.toFixed(0) : '54';
    var q5Big12 = q5vBin ? q5vBin.big12_prob.toFixed(0) : '34';

    var alert = null;
    if (dir1Reliable && volQ >= 5 && dirQ <= 1) {
      alert = { tone: 'bear', tag: '🚨 极高危雷区：T+1方向Q1 + 波动Q5', desc: '本窗口冻结 OOS 方向Q1次日下跌胜率 ' + q1DnWin + '%(均跌 ' + q1Avg1d + '%) 且波动Q5 5日均幅 ±' + q5Abs5 + '%' };
    } else if (dir5Reliable && eeo_tp_rev1m !== null && eeo_tp_rev1m >= 5 && dir5Q <= 2) {
      alert = { tone: 'bear', tag: '⚠ 卖方突击抬目标价：防绩后5日见光死', desc: '绩前1M一致目标价上调 +' + eeo_tp_rev1m.toFixed(1) + '% 抬高预期门槛，谨防业绩兑现后回吐' };
    } else if (dir1Reliable && dirQ <= 1) {
      alert = { tone: 'bear', tag: '🚨 绩前拥挤+波动脉冲 Q1：防次日大跌', desc: '本窗口冻结 OOS 次日下跌胜率 ' + q1DnWin + '% · 均跌 ' + q1Avg1d + '%（量能/期权VRP提前透支）' };
    } else if (volQ >= 5) {
      alert = { tone: 'warn', tag: '⚡ 剧烈变盘预警：波动+期权IV Q5', desc: '本窗口冻结 OOS 5日均幅 ±' + q5Abs5 + '% · ≥8%大波动概率 ' + q5Big8 + '% · ≥12%暴动概率 ' + q5Big12 + '%' };
    } else if (dir1Reliable && dirQ >= 4 && dir5Q >= 4 && volQ <= 2) {
      alert = { tone: 'bull', tag: '🎯 稳健优选：低波清洁筹码 + 折价安全垫', desc: '本窗口冻结 OOS T+1/T+5 均偏多且波动处于 Q1–Q2 低波区，开奖回撤相对可控' };
    }

    // Match data-driven BH-FDR verified earnings setups for d0 / d5 (ZERO frontend hardcoding!)
    var hitSetups = [];
    var rawSetups = (isRolling && MODEL_V4.earnings_radar && MODEL_V4.earnings_radar.horizons && MODEL_V4.earnings_radar.horizons[horizonKey] && MODEL_V4.earnings_radar.horizons[horizonKey].sniper_setups)
      || baseMod.sniper_setups || [];
    if (dir1Reliable && rawSetups.length) {
      var eSMap = {};
      rawSetups.forEach(function (st) { eSMap[st.k] = st; });
      function pushES(k) { if (eSMap[k]) hitSetups.push(eSMap[k]); }
      if (dirQ <= 1 && volQ >= 4) pushES('e_trap_q1_hivol');
      if (dirQ <= 1 && pre_vrp !== null && pre_vrp > 8.0) pushES('e_trap_q1_hivrp');
      if (dirQ <= 2 && pre_ret60 > 15.0) pushES('e_trap_q12_runup');
      if (dirQ <= 1 && pre_vol5_20 > 0.15) pushES('e_trap_q1_crowd');
      if (dir5Q <= 2 && fa_roe_chg !== null && fa_roe_chg < -0.5) pushES('e_trap_q12_roedn');
      if (dirQ >= 4 && dir5Q >= 4) pushES('e_bull_dual_q45');
      if (dirQ >= 4 && volQ <= 2) pushES('e_bull_lowvol_q45');
      if (dirQ >= 4 && fa_roe_chg !== null && fa_roe_chg > 0.5) pushES('e_bull_roe_up');
      if (dirQ >= 4 && pre_vol5_20 < -0.05) pushES('e_bull_low_crowd');
      if (dirQ >= 4 && pre_ret60 < 5.0) pushES('e_bull_pullbk');
      if (dir5Q >= 4 && eeo_tp_upside !== null && eeo_tp_upside > 12.0) pushES('e_bull_tp_up');
    }

    return {
      version: '7.0.0', isRolling: isRolling, horizonKey: horizonKey, horizonLabel: horizonLabel,
      dir1Reliable: dir1Reliable, dir5Reliable: dir5Reliable, hitSetups: hitSetups,
      oosIc1d: mod.direction_1d ? mod.direction_1d.oos_ic : 0.135, oosIc5d: mod.direction_5d ? mod.direction_5d.oos_ic : 0.086, oosIcVol: mod.volatility_5d ? mod.volatility_5d.oos_ic : 0.389,
      market: o0.market || 'ALL',
      roeChg: fa_roe_chg !== null ? +fa_roe_chg.toFixed(1) : null, siPct: si_short_pct !== null ? +si_short_pct.toFixed(2) : null, rzPct: si_rz_pct !== null ? +si_rz_pct.toFixed(2) : null,
      hasIv: hasIv, hasEeo: hasEeo,
      iv30: hasIv ? +pre_iv30.toFixed(1) : null,
      vrp: hasIv ? +pre_vrp.toFixed(1) : null,
      ivPct1y: pre_iv_pct1y !== null ? Math.round(pre_iv_pct1y) : null,
      optSk: opt_sk !== null ? +opt_sk.toFixed(1) : null,
      optPcr: opt_pcr !== null ? +opt_pcr.toFixed(2) : null,
      rv5_20: +pre_rv5_20.toFixed(2),
      tpUpside: eeo_tp_upside !== null ? +eeo_tp_upside.toFixed(1) : null,
      tpRev1m: eeo_tp_rev1m !== null ? +eeo_tp_rev1m.toFixed(1) : null,
      buyRat: eeo_buy_rat !== null ? Math.round(eeo_buy_rat * 100) : null,
      fwdPe: eeo_fwd_pe !== null ? +eeo_fwd_pe.toFixed(1) : null,
      dirScore: +d1Score.toFixed(3), dirQ: dirQ, dirLabel: dirLbl, dirTone: dirQ >= 4 ? 'bull' : (dirQ <= 2 ? 'bear' : 'neut'),
      win1d: dq1 ? dq1.win_1d : 50.0, avg1d: dq1 ? dq1.avg_1d : 0.0,
      dir5Score: +d5Score.toFixed(3), dir5Q: dir5Q, dir5Label: dir5Lbl, dir5Tone: dir5Q >= 4 ? 'bull' : (dir5Q <= 2 ? 'bear' : 'neut'),
      win5d: dq5 ? dq5.win_5d : 50.0, avg5d: dq5 ? dq5.avg_5d : 0.0,
      volScore: +vScore.toFixed(3), volQ: volQ, volLabel: volLbl, volTone: volQ >= 4 ? 'warn' : (volQ <= 2 ? 'bull' : 'neut'),
      avgAbs5d: vq ? vq.avg_abs5d : 6.5, avgAbs1d: vq ? vq.avg_abs1d : 4.2,
      big8Prob: vq ? vq.big8_prob : 28.0, big12Prob: vq ? vq.big12_prob : 12.0,
      alert: alert,
      dirDrivers: d1Drv.slice(0, 2).map(function (x) { return x.n + (x.c >= 0 ? '↑' : '↓'); }).join(' · '),
      dir5Drivers: d5Drv.slice(0, 2).map(function (x) { return x.n + (x.c >= 0 ? '↑' : '↓'); }).join(' · '),
      volDrivers: vDrv.slice(0, 2).map(function (x) { return x.n + (x.c >= 0 ? '↑' : '↓'); }).join(' · ')
    };
  }

  window.WBCoach = {
    EMPIRICAL: EMPIRICAL,
    EMPIRICAL_20D: EMPIRICAL_20D,
    GLOSSARY_ITEMS: GLOSSARY_ITEMS,
    BASE_20D: BASE_20D,
    BASE_60D: BASE_60D,
    getEmpirical: getEmpirical,
    registerChart: registerChart,
    sma: sma,
    ema: ema,
    macd: macd,
    bollinger: bollinger,
    rsiSeries: rsiSeries,
    rsi: rsi,
    atrSeries: atrSeries,
    obvSeries: obvSeries,
    kdjSeries: kdjSeries,
    realizedVol: realizedVol,
    volRatio: volRatio,
    fmtAmt: fmtAmt,
    analyzeSetup: analyzeSetup,
    evaluateIntradayV4: evaluateIntradayV4,
    evaluateEarningsPre: evaluateEarningsPre,
    diagnoseProcessOutcome: diagnoseProcessOutcome,
    mountIndicatorBar: mountIndicatorBar,
    refreshHintDrawer: refreshHintDrawer,
    buildCandleOption: buildCandleOption,
    getModelsV4: getModelsV4,
    renderSetupTableHtml: renderSetupTableHtml,
    renderCoach: renderCoach
  };
})();
