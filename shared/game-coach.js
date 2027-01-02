(function () {
  'use strict';

  // Auto-load v4.1.1 Joint Model (Daily 28f + Intraday 23f) for all games' T0 diagnosis & coaching
  var MODEL_V4 = null;
  (function loadV4Models() {
    var urls = ['../data/signal_models.json?v=20', './data/signal_models.json?v=20'];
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
      name: 'v4.9.1 财报前五维严格PIT实证（量价拥挤 + 波动/期权曲面 + 卖方预期 + 做空/两融 + ROE基本面动能）',
      stat: '2,226 宗美/港/A 5年纯PIT财报（2026盲测 n=456）：波动爆炸模型 OOS IC +0.386（Q5 5日均幅 11.4% / ≥8%概率 54.3% vs Q1 仅 3.3% / 5.5%）；严格执行真实披露延迟（美FINRA -12d / 港SFC -8d / A股T+1 / 财报季末+60d / 期权d<T0）后：T+1 方向 OOS IC +0.122（美 +0.151 / 港 +0.105 / A +0.052 三市场全正）；T+5 方向 OOS +0.056（美股 +0.143）；波动爆炸模型 OOS IC +0.384（A股 +0.379）。',
      fit: '卖方绩前 1M 突击上调目标价（OOS -0.104）与绩前量能/短期波动脉冲（RV5/20、VRP）是「见光死」核心诱因；低预期折价空间（TP/PX）+ 低波清洁筹码 + 高防守偏度（Skew）更易走出绩后正向修复。'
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
      k: 'v4.7 三地体制补强日K联合模型 (OOS IC +0.101 · 8大高胜率场景)',
      what: '在 v4.5 三地分市场 Top-20 精简基座上，叠加严格样本内拟合的三大体制补强层：① 主升浪右侧突破叠加（alpha=0.35，多头排列×52W新高+放量推进+波动偏度）；② 跳空低开承接/飞刀甄别（gap<=-2% 按日内CLV区分错杀承接与放量破位）；③ 低波慢牛贴线回踩修正（抑制慢牛乖离追高）。',
      read: '冻结盲测全池 OOS IC 从 +0.0923 跃升至 +0.1011（美 +0.069 / 港 +0.108 / A +0.133 三地全涨，Q5-Q1 +2.54%），主升浪落入 Q4/Q5 达 71.1%，跳空低开与慢牛 Q5-Q1 双双由负转正；同时对高位放量上影、窄幅横盘与底部切换灰区提供透明风控警示。',
      trap: '切忌用一套全局权重生搬硬套三个市场，也不要用短窗牛熊片段无约束拟合高波因子——跨周期极易符号反转。'
    },
    {
      k: 'v4.7 八大高胜率狙击与高危避坑场景 (IS + OOS 双验证)',
      what: '在 v4.7 评分分档（Q1–Q5）与行情体制共振时触发的精选场景标签：做多端含「低波慢牛贴线回踩（OOS胜率72.7%/+2.40%）」「超卖恐慌黄金坑（IS 58.1%/OOS 52.5%）」「主升浪右侧突破」「跳空低开强承接」；避坑端含「A股暴涨脉冲回撤（OOS下跌64.1%/-3.06%）」「放量暴涨透支（62.4%）」「弱势高波反抽陷阱（61.5%）」「跳空低开破位飞刀（58.8%）」。',
      read: '实战中优先在 Q5 叠加做多狙击标签时顺势布局，遇到 Q1 叠加高危避坑标签或「窄幅横盘/底部灰区/高位上影分歧」警示时果断降仓观望或收紧止损。',
      trap: '单看 K 线局部形态不看全池分档与波动体制，容易在慢牛追高或大低开爆雷股上接飞刀；务必结合体检表顶部的狙击/避坑提醒与体制风控标签执行。'
    },
    {
      k: 'v4.5 三地 Top-12 精简日内模型 (OOS IC +0.190)',
      what: '基于 358 只三地股票 60D 5m 真实盘口（OOS n=19,915）统一采用「60% 全局横向底座 + 40% 市场原生专精」：美股顺势+低波（Top-12 IC +0.118）、港股低波+相对盘口耗竭（Top-12 IC +0.181，价差 +0.66%）、A 股 T+1 尾盘/订单流延续（Top-12 IC +0.287，价差 +0.91%）。',
      read: 'v4.5 剪掉 17 个尾部微权重噪声因子后，全池日内 OOS IC 从 +0.172 再跃升至 +0.190（多空价差 +0.57%，市场中性 IC +0.131），因子归因更聚焦、抗盘中抖动更强。',
      trap: '港股盘中拉高易回吐，而美股/A 股盘中机构顺势单与 T+1 尾盘扫货更具延续性——必须分市场看日内结构。'
    },
    {
      k: 'GK 低波 × 20D 回撤 × Amihud 流动性 (v4.5 日K核心)',
      what: 'Garman-Klass 20D 波动率、距 52W 新高比率、20D 高点回撤（dd_20）与 Amihud 非流动性溢价构成 v4.5 三地日K核心清洗层。',
      read: '美股偏好低波浅回撤稳健攀升；A 股与港股在剔除单日彩票脉冲暴涨（高 MAX）与极端高波后，20D 胜率与多空价差显著抬升。',
      trap: '把单日暴涨 >8% 的高波彩票股当成“启动信号”追高——跨牛熊样本外实证高波脉冲呈显著负收益。'
    },
    {
      k: '真实 1h/5m 日内微观结构 × 10D 记忆流 (v4.5)',
      what: '融合全天站稳 VWAP 占比、5m/1h OFI 订单流、30m 已实现波动 RV、昨日尾盘 1h 涨跌及过去 10 日日内 OFI/VWAP 溢价。',
      read: '低 30m RV + 过去 10 日机构持续净买（高 OFI/VWAP 溢价）是最硬的筹码承接证据；A 股昨日尾盘 1h 扫货对次日日内延续极强。',
      trap: '只看日 K 收盘价涨跌而忽略日内筹码分布——早盘脉冲高开、午盘跌破 VWAP 派发的阳线实为弱结构。'
    },
    {
      k: '日K × 日内双周期四象限执行纪律 (v4.5)',
      what: '中线方向以 33 因子分市场日K模型（20D 视角）定锚，盘中入场以 29 因子三地 60/40 日内模型把控执行节奏。',
      read: '最佳买点是「日线 Q4–Q5 强势 × 日内高胜率承接/回踩」；若日线偏弱或日内处于 Q1 高危耗竭区间，宁可等待不追单。',
      trap: '看到日线多头就在港股盘中放量追高偏离 VWAP，或在美股尾盘无视大盘低波趋势逆势摸顶。'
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

    // Live v4.0 Joint Model Evaluation (strictly PIT at t0Idx; intraday 5f neutrally anchored at mu when daily-only)
    var v4Model = null;
    if (MODEL_V4 && MODEL_V4.daily_20d) {
      var md = MODEL_V4.daily_20d;
      var ret5v = (t0Idx >= 5 && preC[t0Idx - 5] > 0) ? ((c0 / preC[t0Idx - 5] - 1) * 100) : 0;
      var ret20v = (t0Idx >= 20 && preC[t0Idx - 20] > 0) ? ((c0 / preC[t0Idx - 20] - 1) * 100) : 0;
      var gapDv = (t0Idx >= 1 && preC[t0Idx - 1] > 0) ? _clamp((preOhlc[t0Idx][0] / preC[t0Idx - 1] - 1) * 100, -10, 10) : 0;
      var volRv = vr !== null ? Math.log(_clamp(vr, 0.15, 5.0)) : 0;
      var v20sum = 0;
      for (var kv = Math.max(0, t0Idx - 19); kv <= t0Idx; kv++) v20sum += (preV[kv] || 0);
      var obvSv = (t0Idx >= 20 && v20sum > 0 && obv[t0Idx] !== null && obv[t0Idx - 20] !== null) ? _clamp((obv[t0Idx] - obv[t0Idx - 20]) / v20sum, -1, 1) : 0;
      var macdHv = (hist0 !== null && c0 > 0) ? _clamp(hist0 / c0 * 100, -8, 8) : 0;
      var qualMomV = (ret60 > 12 && (atrPct || 3) < 2.6) ? 1.0 : ((ret60 > 5 && (atrPct || 3) < 3.0 && bullStack) ? 0.5 : 0.0);
      var clv0 = ((c0 - preL[t0Idx]) - (preH[t0Idx] - c0)) / Math.max(1e-8, preH[t0Idx] - preL[t0Idx]);
      var oversoldV = (pctB !== null && pctB < 0.12 && (rsi0 || 50) < 36) ? (clv0 > 0.25 ? 1.5 : 1.0) : (((rsi0 || 50) < 34 && clv0 > 0.30) ? 1.2 : 0.0);
      var bearTrapV = ((bearStack && (atrPct || 0) > 3.5 && ret5v > 2.5) || ((rsi0 || 50) > 74 && volRv > 0.35)) ? 1.0 : 0.0;
      var kdjMomV = _clamp((kdjJ - 50) / 50, -1.5, 1.5);
      var macdObvV = _clamp(macdHv * (1 + obvSv), -10, 10);
      var bbwVolV = (bw0 || 12) * Math.max(0, volRv);
      var tEffV = trendEff !== null ? trendEff : 4.4;
      var amiS = 0, amiC = 0, hi20v = 0, v5S = 0, v5C = 0, v20S = 0, v20C = 0;
      for (var kam = Math.max(1, t0Idx - 19); kam <= t0Idx; kam++) {
        var aAmt = Math.max(1e-3, (preC[kam] || 0) * Math.max(0, preV[kam] || 0));
        var aRet = preC[kam - 1] > 0 ? Math.abs(preC[kam] / preC[kam - 1] - 1) : 0;
        amiS += aRet / aAmt; amiC++;
        if ((preH[kam] || 0) > hi20v) hi20v = preH[kam];
        v20S += Math.max(0, preV[kam] || 0); v20C++;
        if (kam >= t0Idx - 4) { v5S += Math.max(0, preV[kam] || 0); v5C++; }
      }
      var amihud20v = Math.log(1 + (amiC > 0 ? (amiS / amiC) : 0) * 1e9);
      var dd20v = hi20v > 1e-8 ? ((c0 / hi20v - 1) * 100) : 0;
      var ret120_20v = (t0Idx >= 120 && preC[t0Idx - 120] > 0) ? ((preC[t0Idx - 20] / preC[t0Idx - 120] - 1) * 100) : (md.mu.length > 31 ? md.mu[31] : 0);
      var vol5_20v = Math.log(((v5C > 0 ? v5S / v5C : 0) + 1.0) / ((v20C > 0 ? v20S / v20C : 0) + 1.0));
      var rv = [
        bw0 || 12, macdHv, obvSv, volRv, qualMomV, oversoldV, bodyR0, gapDv, bearTrapV,
        vcpBreak ? 1.0 : 0.0, kdjMomV, macdObvV, bbwVolV, tripleBull, tEffV,
        _clamp(ret20v, -40, 40), _clamp(ret60, -60, 80), fip60,
        gkVol20, hi250Prox, maxRet20,
        md.mu[21], md.mu[22], md.mu[23], md.mu[24], md.mu[25],
        amtCv20, pvCorr20,
        (md.mu.length > 28 ? md.mu[28] : 1.2), amihud20v, dd20v, ret120_20v, vol5_20v
      ];
      var mkCoach = (opts && opts.market) ? opts.market : null;
      var bmC = (mkCoach && md.by_market && md.by_market[mkCoach]) ? md.by_market[mkCoach] : md;
      var wLC = bmC.w_log || md.w_log;
      var wRC = bmC.w_ret || md.w_ret;
      var zL = md.b_log, eR = md.b_ret, topC = [];
      var nF = Math.min(md.features.length, rv.length, md.mu.length, md.sd.length, wLC.length);
      for (var jf = 0; jf < nF; jf++) {
        var zv = _clamp((rv[jf] - md.mu[jf]) / Math.max(1e-6, md.sd[jf]), -3.5, 3.5);
        var cl = wLC[jf] * zv;
        zL += cl; eR += wRC[jf] * zv;
        if (Math.abs(cl) > 0.002) topC.push({ n: (md.feat_meta[jf] && md.feat_meta[jf].n) || md.features[jf], c: cl });
      }
      // v4.7 Main-Wave Overlay + Regime Guards (strictly PIT parity with radar/app.js)
      var maBullV47 = false, asymVolV47 = 0;
      if (md.mainwave_overlay && md.mainwave_overlay.w && t0Idx >= 20) {
        var mw = md.mainwave_overlay;
        var ma10S = 0;
        for (var k10 = t0Idx - 9; k10 <= t0Idx; k10++) ma10S += preC[k10];
        var ma10V = ma10S / 10.0;
        var maB = (c0 > ma10V && ma10V > (m20 || c0) && (m20 || c0) > (m60 || c0)) ? 1.0 : ((c0 > (m20 || c0) && ma10V > (m20 || c0) && (m20 || c0) > (m60 || c0)) ? 0.7 : 0.0);
        maBullV47 = maB > 0.5;
        var pSq = 0, pN = 0, nSq = 0, nN = 0, aSq = 0;
        for (var k20 = t0Idx - 19; k20 <= t0Idx; k20++) {
          var r20d = preC[k20 - 1] > 0 ? (preC[k20] / preC[k20 - 1] - 1.0) : 0;
          aSq += r20d * r20d;
          if (r20d > 0) { pSq += r20d * r20d; pN++; } else if (r20d < 0) { nSq += r20d * r20d; nN++; }
        }
        var rvM = Math.sqrt(aSq / 20.0) * 100.0;
        var uRv = pN >= 2 ? Math.sqrt(pSq / pN) * 100.0 : rvM * 0.7;
        var dRv = nN >= 2 ? Math.sqrt(nSq / nN) * 100.0 : rvM * 0.7;
        asymVolV47 = (uRv - dRv) / (rvM + 0.5);
        var mwVec = [maB * Math.max(0.0, hi250Prox - 0.80), maB * _clamp(volRv, -1.0, 2.0), asymVolV47];
        var mwSc = 0;
        for (var kmw = 0; kmw < 3; kmw++) mwSc += mw.w[kmw] * _clamp((mwVec[kmw] - mw.mu[kmw]) / Math.max(1e-6, mw.sd[kmw]), -3.5, 3.5);
        var mwDelta = (mw.alpha || 0.35) * ((mwSc - mw.sc_mu) / Math.max(1e-6, mw.sc_sd)) * (mw.v45_sd || 0.154);
        zL += mwDelta; eR += mwDelta * 12.0;
        if (Math.abs(mwDelta) > 0.015) topC.push({ n: '主升浪突破叠加', c: mwDelta });
      }
      var rgC = md.regime_guards || { gap_dn_w: 0.14, gap_dn_thresh: -2.0, slow_bull_w: 0.14, slow_bull_ret60_min: 10.0, slow_bull_atr_max: 2.4 };
      if (gapDv <= (rgC.gap_dn_thresh || -2.0)) {
        var gSig = clv0 >= 0 ? clv0 : (clv0 * (1.0 + Math.max(0.0, volRv)));
        var gDel = (rgC.gap_dn_w || 0.14) * gSig;
        zL += gDel; eR += gDel * 12.0;
        topC.push({ n: clv0 >= 0 ? '低开强承接' : '低开破位飞刀', c: gDel });
      }
      var isSlowBullC = (ret60 > (rgC.slow_bull_ret60_min || 10.0) && (atrPct || 99) < (rgC.slow_bull_atr_max || 2.4));
      if (isSlowBullC && bias20 !== null) {
        var sbDel = (rgC.slow_bull_w || 0.14) * (-_clamp((bias20 - 2.0) / 5.0, -1.5, 2.0));
        zL += sbDel; eR += sbDel * 12.0;
        if (Math.abs(sbDel) > 0.015) topC.push({ n: '慢牛贴线回踩', c: sbDel });
      }
      topC.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
      var rp = _sigmoid(zL);
      var qBin = null;
      (md.oos_quintiles || []).forEach(function (b) { if (!qBin && rp >= b.lo && rp <= b.hi) qBin = b; });
      if (!qBin && md.oos_quintiles && md.oos_quintiles.length) qBin = md.oos_quintiles[2];
      var qNum = qBin ? qBin.q : 3;
      var calP = qBin ? (0.45 * rp * 100 + 0.55 * qBin.win) : (rp * 100);
      var calR = qBin ? (0.45 * eR + 0.55 * qBin.avg) : eR;
      var qLbl = qNum >= 5 ? 'Q5 强多优选' : (qNum === 4 ? 'Q4 温和偏多' : (qNum === 3 ? 'Q3 中性观望' : (qNum === 2 ? 'Q2 偏弱谨慎' : 'Q1 高危回避')));
      var qTone = qNum >= 4 ? 'bull' : (qNum <= 2 ? 'bear' : 'neut');
      var mktTagMap = { US: '美股专精', HK: '港股专精', A: 'A股专精' };
      var icNoteMap = { US: '+0.069', HK: '+0.108', A: '+0.133' };
      var sniperV47 = null;
      if (qNum >= 5 && isSlowBullC && bias20 !== null && bias20 < 3.0) {
        sniperV47 = { tone: 'bull', tag: '🎯 v4.7 狙击做多：低波慢牛贴线回踩', desc: 'IS 57.1% / 冻结 OOS 胜率 72.7% · 20D 均涨 +2.40% (n=55)' };
      } else if (qNum >= 5 && (rsi0 || 50) < 35 && clv0 > 0.25) {
        sniperV47 = { tone: 'bull', tag: '🎯 v4.7 狙击做多：超卖恐慌黄金坑', desc: 'IS 58.1% / 冻结 OOS 胜率 52.5% · 20D 均涨 +1.10% (n=139)' };
      } else if (qNum >= 5 && maBullV47 && hi250Prox >= 0.88 && asymVolV47 > 0) {
        sniperV47 = { tone: 'bull', tag: '🚀 v4.7 狙击做多：主升浪右侧突破', desc: 'IS 55.1% (+2.52%) / 冻结 OOS 均涨 +1.26% · 沿MA10/2×ATR持仓 (n=435)' };
      } else if (qNum >= 4 && gapDv <= -2.0 && clv0 > 0.20) {
        sniperV47 = { tone: 'bull', tag: '🛡️ v4.7 狙击做多：跳空低开强承接', desc: 'IS 57.8% (+4.57%) / 冻结 OOS 胜率 50.8% · 错杀修复 (n=185)' };
      } else if (mkCoach === 'A' && qNum <= 1 && maxRet20 > 6.5) {
        sniperV47 = { tone: 'bear', tag: '🚨 v4.7 高危避坑：A股暴涨脉冲回撤', desc: 'IS 54.5% / 冻结 OOS 下跌胜率 64.1% · 20D 均跌 -3.06% (n=234)' };
      } else if (qNum <= 1 && maxRet20 > 7.0 && amtCv20 > 0.55) {
        sniperV47 = { tone: 'bear', tag: '🚨 v4.7 高危避坑：放量暴涨透支', desc: 'IS 55.2% / 冻结 OOS 下跌胜率 62.4% · 20D 均跌 -1.83% (n=109)' };
      } else if (qNum <= 1 && bearStack && (atrPct || 0) > 3.5 && ret5v > 2.0) {
        sniperV47 = { tone: 'bear', tag: '🚨 v4.7 高危避坑：弱势高波反抽陷阱', desc: 'IS 51.8% / 冻结 OOS 下跌胜率 61.5% · 20D 均跌 -3.40% (n=26)' };
      } else if (qNum <= 2 && gapDv <= -2.0 && clv0 < -0.20) {
        sniperV47 = { tone: 'bear', tag: '🚨 v4.7 高危避坑：跳空低开破位飞刀', desc: '冻结 OOS 下跌胜率 58.8% · 20D 均跌 -0.52% · 警惕基本面证伪 (n=97)' };
      }
      var regimeNoteV47 = null;
      if (hi250Prox >= 0.90 && volRv > 0.25 && clv0 < -0.10) {
        regimeNoteV47 = { tone: 'warn', tag: '⚠️ v4.7 高位放量上影分歧', desc: '近52W高点放量冲高回落，可能为空中加油或派发见顶，建议收紧止损' };
      } else if ((bw0 || 99) < 12.0 && Math.abs(ret20v) < 4.0) {
        regimeNoteV47 = { tone: 'neut', tag: '⚪ v4.7 窄幅横盘·低信噪比观望', desc: '布林带宽<12%且20D无趋势，纯量价超额仅+0.45%，建议等放量变盘' };
      } else if (above20 && (m20 || 0) < (m60 || 0) && ret5v >= 3.0) {
        regimeNoteV47 = { tone: 'warn', tag: '🟡 v4.7 底部切换灰区·慎追高', desc: '站上MA20但MA20仍在MA60下方，真反转与下跌中继易混淆，等均线确认' };
      }
      v4Model = {
        q: qNum, label: qLbl, tone: qTone, prob: +calP.toFixed(1), expRet: +calR.toFixed(2),
        market: mkCoach || 'ALL',
        mktTag: (mkCoach && mktTagMap[mkCoach]) ? mktTagMap[mkCoach] : '全池基座',
        icNote: (mkCoach && icNoteMap[mkCoach]) ? icNoteMap[mkCoach] : '+0.101',
        dd20: +dd20v.toFixed(1), ret120_20: +ret120_20v.toFixed(1),
        vol5_20: +vol5_20v.toFixed(2), amihud20: +amihud20v.toFixed(2),
        sniper: sniperV47,
        regimeNote: regimeNoteV47,
        drivers: topC.slice(0, 2).map(function (x) { return x.n.replace(/【[^】]+】/g, '') + (x.c >= 0 ? '↑' : '↓'); }).join(' · ')
      };
      // Blend v4.0 model edge into signalBias so process grading aligns with v4.0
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
      ['GK低波×52W新高 (v4.7)', pill(setup.v4QualityTone || 'neut', setup.v4QualityLabel || '—'), 'GK20 ' + (setup.gkVol20 || '—') + '% · 距52W高 ' + (setup.hi250Prox ? (setup.hi250Prox * 100).toFixed(1) + '%' : '—') + ' · 20D最大单日 +' + (setup.maxRet20 || 0) + '% · FIP ' + (setup.fip60 !== undefined ? setup.fip60 : '—')],
      ['成交额稳定×量价 (v4.7)', pill(setup.amtTone || 'neut', setup.amtLabel || '—'), '20D 成交额波动系数 CV=' + (setup.amtCv20 !== undefined ? setup.amtCv20 : '—') + ' · 量价相关 ' + (setup.pvCorr20 !== undefined ? ((setup.pvCorr20 >= 0 ? '+' : '') + setup.pvCorr20) : '—')],
      ['三地专精特征 (v4.7)', pill(setup.v4Model ? (setup.v4Model.dd20 >= -6 ? 'bull' : (setup.v4Model.dd20 <= -15 ? 'warn' : 'neut')) : 'neut', setup.v4Model ? (setup.v4Model.mktTag + ' · 回撤 ' + setup.v4Model.dd20 + '%') : '加载中'), setup.v4Model ? ('120-20D动量 ' + (setup.v4Model.ret120_20 >= 0 ? '+' : '') + setup.v4Model.ret120_20 + '% · 5/20D量比 ' + (setup.v4Model.vol5_20 >= 0 ? '+' : '') + setup.v4Model.vol5_20 + ' · Amihud ' + setup.v4Model.amihud20) : '20D回撤 / 120-20D动量 / 5/20D量比 / Amihud'],
      ['v4.7 体制补强联合评估', pill(setup.v4Model ? setup.v4Model.tone : 'neut', setup.v4Model ? (setup.v4Model.mktTag + ' · ' + setup.v4Model.label + ' (' + setup.v4Model.prob + '%)') : '模型校准中'), setup.v4Model ? ('20D 期望 ' + (setup.v4Model.expRet >= 0 ? '+' : '') + setup.v4Model.expRet + '% · 主驱动: ' + (setup.v4Model.drivers || '多因子均衡') + ' (2026 OOS IC ' + setup.v4Model.icNote + ')') : '三地体制补强日K联合模型 (v4.7)']
    ];
    if (setup.v4Model && setup.v4Model.regimeNote) {
      rows.unshift(['🛡️ 体制风控提示', pill(setup.v4Model.regimeNote.tone, setup.v4Model.regimeNote.tag), setup.v4Model.regimeNote.desc]);
    }
    if (setup.v4Model && setup.v4Model.sniper) {
      rows.unshift(['⭐ v4.7 高胜率场景', pill(setup.v4Model.sniper.tone, setup.v4Model.sniper.tag), '<b>' + setup.v4Model.sniper.desc + '</b>']);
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
    var linkHtml = cfg.desCode ? '<a class="coach-link" href="https://kaizhu2.github.io/tools/des/?code=' + encodeURIComponent(cfg.desCode) + '" target="_blank" rel="noopener">去 DES 看完整研报 →</a>' : '';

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

    var indBoxTitle = cfg.indTitle || (cfg.setup ? '📐 T0 全维技术指标 & v4.7 模型体检（客观事实）' : '📐 图表辅助线与核心指标');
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


  // Shared v4.4 Tri-Market 60/40 Intraday 5m Specialist Evaluator (29 features, strictly PIT at t0Idx)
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
      var vw = cv > 0 ? (pv / cv) : tp;
      vwap[i] = vw;
      sd[i] = Math.sqrt(cv > 0 ? Math.max(0, p2v / cv - vw * vw) : 0);
    }
    var cSl = c.slice(0, lim + 1);
    var e9 = ema(cSl, 9), e21 = ema(cSl, 21), rsi5 = rsiSeries(cSl, 14), m5 = macd(cSl);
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
    var mom30 = _clamp(c[Math.max(0, lim - 6)] > 0 ? ((px / c[Math.max(0, lim - 6)] - 1) * 100) : 0, -5, 5);
    var r5v = (rsi5[lim] !== null && isFinite(rsi5[lim])) ? rsi5[lim] : 50;
    var plen = 0;
    for (var m = 1; m <= lim; m++) plen += Math.abs(c[m] - c[m - 1]);
    var erSigned = plen > 1e-9 ? ((px - o[0]) / plen) : 0;
    var macd5m = _clamp(px > 0 ? (((m5.hist[lim] || 0) / px) * 100) : 0, -2, 2);

    var ofiNum = 0, abvCnt = 0;
    for (var ko = 0; ko <= lim; ko++) {
      var bclv = ((c[ko] - l[ko]) - (h[ko] - c[ko])) / Math.max(1e-8, h[ko] - l[ko]);
      ofiNum += bclv * Math.max(0, v[ko] || 0);
      if (c[ko] >= vwap[ko]) abvCnt++;
    }
    var ofi5m = cumV[lim] > 0 ? (ofiNum / cumV[lim]) : 0;
    var vwAbove = abvCnt / Math.max(1, lim + 1);
    var rvSum = 0, v30Sum = 0;
    for (var kr = Math.max(0, lim - 5); kr <= lim; kr++) {
      var br = o[kr] > 0 ? (c[kr] / o[kr] - 1) : 0;
      rvSum += br * br;
      v30Sum += Math.max(0, v[kr] || 0);
    }
    var rv30m = Math.sqrt(rvSum) * 100;
    var vAvg30 = (cumV[lim] / Math.max(1, lim + 1)) * 6.0;
    var volAccel30m = Math.log((v30Sum + 1.0) / (vAvg30 + 1.0));

    var p1Close1h = isFinite(mod.mu[19]) ? mod.mu[19] : 0;
    var p10Ofi = isFinite(mod.mu[20]) ? mod.mu[20] : 0;
    var p10VwPrem = isFinite(mod.mu[21]) ? mod.mu[21] : 0;
    var p10Close1h = isFinite(mod.mu[22]) ? mod.mu[22] : 0;
    var priorList = (opts && Array.isArray(opts.priorSessions)) ? opts.priorSessions.slice(-10) : [];
    if (priorList.length >= 1) {
      var sOfi = 0, sVp = 0, sC1 = 0;
      priorList.forEach(function (ps, pi) {
        var pn = ps.c.length, pk = Math.min(12, Math.floor(pn / 3));
        var c1r = ps.o[pn - pk] > 0 ? ((ps.c[pn - 1] / ps.o[pn - pk] - 1) * 100) : 0;
        var pcv = 0, ppv = 0, pof = 0;
        for (var pj = 0; pj < pn; pj++) {
          var ptp = (ps.h[pj] + ps.l[pj] + ps.c[pj]) / 3, pvj = Math.max(0, ps.v[pj] || 0);
          pcv += pvj; ppv += ptp * pvj;
          pof += (((ps.c[pj] - ps.l[pj]) - (ps.h[pj] - ps.c[pj])) / Math.max(1e-8, ps.h[pj] - ps.l[pj])) * pvj;
        }
        var pvw = pcv > 0 ? (ppv / pcv) : ps.c[pn - 1];
        if (pi === priorList.length - 1) p1Close1h = c1r;
        sOfi += pcv > 0 ? (pof / pcv) : 0;
        sVp += pvw > 0 ? ((ps.c[pn - 1] / pvw - 1) * 100) : 0;
        sC1 += c1r;
      });
      p10Ofi = sOfi / priorList.length;
      p10VwPrem = sVp / priorList.length;
      p10Close1h = sC1 / priorList.length;
    }

    var dAtrp = (opts && isFinite(opts.adr)) ? opts.adr : (isFinite(mod.mu[18]) ? mod.mu[18] : 2.5);
    var rv = [
      e921, vz, vwSlope, gapPct, gapFail, orbPos, orbTrap, mom30, r5v,
      mod.mu[9], erSigned, macd5m,
      mod.mu[12], mod.mu[13], mod.mu[14], mod.mu[15],
      ofi5m, rv30m, dAtrp,
      p1Close1h, p10Ofi, p10VwPrem, p10Close1h,
      mod.mu[23], vwAbove, mod.mu[25], mod.mu[26], mod.mu[27], volAccel30m
    ];

    var mk = (opts && opts.market) ? opts.market : null;
    var bm = (mk && mod.by_market && mod.by_market[mk]) ? mod.by_market[mk] : mod;
    var wL = bm.w_log || mod.w_log, wR = bm.w_ret || mod.w_ret;
    var zL = mod.b_log, eR = mod.b_ret, topC = [];
    var nF = Math.min(mod.features.length, rv.length, mod.mu.length, mod.sd.length, wL.length);
    for (var j = 0; j < nF; j++) {
      var rvj = isFinite(rv[j]) ? rv[j] : mod.mu[j];
      var z = _clamp((rvj - mod.mu[j]) / Math.max(1e-6, mod.sd[j]), -3.5, 3.5);
      var cl = wL[j] * z;
      zL += cl; eR += wR[j] * z;
      if (Math.abs(cl) > 0.002) topC.push({ n: (mod.feat_meta[j] && mod.feat_meta[j].n) || mod.features[j], c: cl });
    }
    topC.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
    var rp = _sigmoid(zL);
    var qBin = null;
    (mod.oos_quintiles || []).forEach(function (b) { if (!qBin && rp >= b.lo && rp <= b.hi) qBin = b; });
    if (!qBin && mod.oos_quintiles && mod.oos_quintiles.length) qBin = mod.oos_quintiles[2];
    var qNum = qBin ? qBin.q : 3;
    var calP = qBin ? (0.45 * rp * 100 + 0.55 * qBin.win) : (rp * 100);
    var calR = qBin ? (0.45 * eR + 0.55 * qBin.avg) : eR;
    var qLbl = qNum >= 5 ? 'Q5 强势承接' : (qNum === 4 ? 'Q4 温和偏多' : (qNum === 3 ? 'Q3 中性观望' : (qNum === 2 ? 'Q2 偏弱防追' : 'Q1 高危回吐')));
    var qTone = qNum >= 4 ? 'bull' : (qNum <= 2 ? 'bear' : 'neut');
    var mkMap = { US: '美股顺势低波', HK: '港股低波相对盘口', A: 'A股T+1资金延续' };
    var icMap = { US: '+0.118', HK: '+0.181', A: '+0.287' };
    return {
      q: qNum, label: qLbl, tone: qTone, prob: +calP.toFixed(1), expRet: +calR.toFixed(2),
      market: mk || 'ALL',
      mktTag: (mk && mkMap[mk]) ? mkMap[mk] : '全池 60/40',
      icNote: (mk && icMap[mk]) ? icMap[mk] : '+0.190',
      sniper: (mk === 'A' && qNum <= 1 && gapPct > 1.0 && vz < -0.3)
        ? { tone: 'bear', tag: '🚨 狙击避坑：A股高开失守末5%', desc: 'IS 81.1% / OOS 下跌胜率 75.0% · 均跌 -1.35%' }
        : ((mk === 'A' && qNum <= 1 && gapPct > 1.0 && priorList.length >= 1 && p1Close1h < -0.5)
          ? { tone: 'bear', tag: '🚨 狙击避坑：A股高开+昨尾砸盘末5%', desc: 'IS 72.4% / OOS 下跌胜率 70.8% · 均跌 -0.67%' }
          : ((mk === 'HK' && qNum <= 1 && rv30m > 0.9 && vz > 0.8)
            ? { tone: 'bear', tag: '🚨 狙击避坑：港股高波孤立拉升末5%', desc: 'OOS 下跌胜率 69.0% · 均跌 -1.09%' }
            : ((mk === 'HK' && qNum >= 5 && rv30m < 0.45)
              ? { tone: 'bull', tag: '🎯 狙击做多：港股极低波回踩Top5%', desc: 'IS 55.3% / OOS 胜率 54.5% · 均涨 +0.15%' }
              : null))),
      drivers: topC.slice(0, 2).map(function (x) { return x.n.replace(/【[^】]+】/g, '').replace(/（[^）]+）/g, '').replace(/\([^)]+\)/g, '') + (x.c >= 0 ? '↑' : '↓'); }).join(' · ')
    };
  }


  // Shared v5.1/v4.9.1 Pre-Earnings 5-Pillar Model Evaluator (27f + 3 2-way interactions + rolling multi-horizon smooth interpolation)
  function evaluateEarningsPre(ohlc, vols, t0Idx, opts) {
    if (!MODEL_V4 || !MODEL_V4.earnings_pre || !ohlc || t0Idx < 60 || t0Idx >= ohlc.length) return null;
    var baseMod = MODEL_V4.earnings_pre;
    var mod = baseMod, horizonKey = 'd0_static', horizonLabel = 'D-0 财报前夕模型 (v4.9.1)', isRolling = false;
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
    var zs = [];
    var nF = Math.min(raw.length, mod.mu.length, mod.sd.length);
    for (var jf = 0; jf < nF; jf++) {
      if (raw[jf] === null || !isFinite(raw[jf])) zs.push(0);
      else zs.push(_clamp((raw[jf] - mod.mu[jf]) / Math.max(1e-6, mod.sd[jf]), -3.5, 3.5));
    }

    // Evaluate 2-way economic interactions if model weights carry them (v5.1 d0/d5: idx 27..29)
    var interVals = [
      _clamp((zs[23] || 0) * (zs[22] || 0), -4, 4),
      _clamp(Math.max(0, zs[16] || 0) * Math.max(0, zs[11] || 0), 0, 6),
      _clamp(Math.max(0, zs[0] || 0) * Math.max(0, zs[8] || 0), 0, 6)
    ];
    var interNames = ['逼空交互(做空×ROE改善)', '见光死交互(抬目标价×高VRP)', '拥挤脉冲交互(放量×波动)'];
    function evalBucket(bMod) {
      var bzs = [];
      for (var ii = 0; ii < nF; ii++) {
        if (raw[ii] === null || !isFinite(raw[ii])) bzs.push(0);
        else bzs.push(_clamp((raw[ii] - bMod.mu[ii]) / Math.max(1e-6, bMod.sd[ii]), -3.5, 3.5));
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
    // Smooth continuous linear interpolation between adjacent rolling horizons (eliminates boundary jumps!)
    if (isRolling && opts && isFinite(opts.horizonDays) && MODEL_V4.earnings_radar && MODEL_V4.earnings_radar.horizons) {
      var hd0 = Math.max(0, Math.min(30, Number(opts.horizonDays)));
      var knots = [{ d: 0, k: 'd0' }, { d: 5, k: 'd5' }, { d: 15, k: 'd15' }, { d: 30, k: 'd30' }];
      var hsMap = MODEL_V4.earnings_radar.horizons;
      for (var ki = 0; ki < knots.length - 1; ki++) {
        if (hd0 > knots[ki].d && hd0 < knots[ki + 1].d && hsMap[knots[ki].k] && hsMap[knots[ki + 1].k]) {
          var alpha = (hd0 - knots[ki].d) / (knots[ki + 1].d - knots[ki].d);
          var rA = evalBucket(hsMap[knots[ki].k]), rB = evalBucket(hsMap[knots[ki + 1].k]);
          if (rA.q1 && rB.q1) dq1 = { q: dq1 ? dq1.q : 3, win_1d: +((1 - alpha) * rA.q1.win_1d + alpha * rB.q1.win_1d).toFixed(1), avg_1d: +((1 - alpha) * rA.q1.avg_1d + alpha * rB.q1.avg_1d).toFixed(2) };
          if (rA.q5 && rB.q5) dq5 = { q: dq5 ? dq5.q : 3, win_5d: +((1 - alpha) * rA.q5.win_5d + alpha * rB.q5.win_5d).toFixed(1), avg_5d: +((1 - alpha) * rA.q5.avg_5d + alpha * rB.q5.avg_5d).toFixed(2) };
          if (rA.qv && rB.qv) vq = { q: vq ? vq.q : 3, avg_abs5d: +((1 - alpha) * rA.qv.avg_abs5d + alpha * rB.qv.avg_abs5d).toFixed(2), avg_abs1d: +((1 - alpha) * rA.qv.avg_abs1d + alpha * rB.qv.avg_abs1d).toFixed(2), big8_prob: +((1 - alpha) * rA.qv.big8_prob + alpha * rB.qv.big8_prob).toFixed(1), big12_prob: +((1 - alpha) * rA.qv.big12_prob + alpha * rB.qv.big12_prob).toFixed(1) };
          break;
        }
      }
    }
    d1Drv.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
    d5Drv.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });
    vDrv.sort(function (a, b) { return Math.abs(b.c) - Math.abs(a.c); });


    var dirQ = dq1 ? dq1.q : 3, dir5Q = dq5 ? dq5.q : 3, volQ = vq ? vq.q : 3;

    var dirLbl = dirQ >= 5 ? 'Q5 偏多清洁低波' : (dirQ === 4 ? 'Q4 温和偏多' : (dirQ === 3 ? 'Q3 方向中性' : (dirQ === 2 ? 'Q2 偏拥挤谨慎' : 'Q1 拥挤高危见光死')));
    var dir5Lbl = dir5Q >= 5 ? 'Q5 5D修复优选' : (dir5Q === 4 ? 'Q4 5D偏多' : (dir5Q === 3 ? 'Q3 5D中性' : (dir5Q === 2 ? 'Q2 5D偏弱' : 'Q1 5D预期过满防杀')));
    var volLbl = volQ >= 5 ? 'Q5 极高变盘预警' : (volQ === 4 ? 'Q4 偏高波动' : (volQ === 3 ? 'Q3 常规财报波动' : (volQ === 2 ? 'Q2 温和低波' : 'Q1 极低波动')));

    var alert = null;
    if (volQ >= 5 && dirQ <= 1) {
      alert = { tone: 'bear', tag: '🚨 极高危雷区：T+1方向Q1 + 波动Q5', desc: '2026 OOS 方向Q1次日下跌胜率 62.6%(均跌 -1.77%) 且波动Q5 5日均幅 11.4%' };
    } else if (eeo_tp_rev1m !== null && eeo_tp_rev1m >= 5 && dir5Q <= 2) {
      alert = { tone: 'bear', tag: '⚠ 卖方突击抬目标价：防绩后5日见光死', desc: '绩前1M一致目标价上调 +' + eeo_tp_rev1m.toFixed(1) + '% 抬高门槛（3期稳定负IC，2026 OOS -0.104）' };
    } else if (dirQ <= 1) {
      alert = { tone: 'bear', tag: '🚨 绩前拥挤+波动脉冲 Q1：防次日大跌', desc: '2026 OOS 次日下跌胜率 62.6% · 均跌 -1.77%（量能/期权VRP提前透支）' };
    } else if (volQ >= 5) {
      alert = { tone: 'warn', tag: '⚡ 剧烈变盘预警：波动+期权IV Q5', desc: '2026 OOS 5日均幅 11.4% · ≥8%大波动概率 54%+ · ≥12%暴动概率 37%' };
    } else if (dirQ >= 4 && dir5Q >= 4 && volQ <= 2) {
      alert = { tone: 'bull', tag: '🎯 稳健优选：低波清洁筹码 + 折价安全垫', desc: '2026 OOS T+1/T+5 均偏多且低波(Q1-Q2均幅 3.3%-4.8%)，开奖回撤可控' };
    }

    return {
      version: isRolling ? '5.1.0' : '4.9.1', isRolling: isRolling, horizonKey: horizonKey, horizonLabel: horizonLabel,
      oosIc1d: mod.direction_1d ? mod.direction_1d.oos_ic : 0.122, oosIc5d: mod.direction_5d ? mod.direction_5d.oos_ic : 0.056, oosIcVol: mod.volatility_5d ? mod.volatility_5d.oos_ic : 0.384,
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
    renderCoach: renderCoach
  };
})();
