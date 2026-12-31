(function () {
  'use strict';

  var STORAGE_KEY = 'wbgame_account_v1';
  var TIERS = [
    { min: 0,    max: 1049, name: '青铜散户',     en: 'Bronze',      color: '#a16207', icon: '🥉' },
    { min: 1050, max: 1199, name: '白银交易员',   en: 'Silver',      color: '#64748b', icon: '🥈' },
    { min: 1200, max: 1349, name: '黄金研究员',   en: 'Gold',        color: '#ca8a04', icon: '🥇' },
    { min: 1350, max: 1499, name: '铂金基金经理', en: 'Platinum',    color: '#0284c7', icon: '💎' },
    { min: 1500, max: 1699, name: '钻石投资总监', en: 'Diamond',     color: '#6366f1', icon: '💠' },
    { min: 1700, max: 1899, name: '大师对冲舵手', en: 'Master',      color: '#9333ea', icon: '👑' },
    { min: 1900, max: 9999, name: '传奇索罗斯级', en: 'Grandmaster', color: '#dc2626', icon: '🔥' }
  ];

  var SKILL_DEFS = [
    { k: 'trend',     name: '均线趋势', desc: 'MA5/20/60 排列、斜率与乖离率' },
    { k: 'momentum',  name: '动能背离', desc: 'MACD 零轴结构与 Wilder RSI(14)' },
    { k: 'vol_boll',  name: '布林波动', desc: 'BOLL %B、带宽收口与超跌共振' },
    { k: 'volume',    name: '量价K线',  desc: '成交额量比、OBV 与关键 K 线形态' },
    { k: 'risk',      name: '风控止损', desc: 'ATR 止损纪律、回撤控制与处置效应' },
    { k: 'fund_evt',  name: '基本面/事件', desc: '财报预期差、财务指纹与风格轮动' }
  ];

  function defaultAccount() {
    return {
      nickname: '买方交易员',
      elo: 1200,
      peakElo: 1200,
      rounds: 0,
      wins: 0,
      streak: 0,
      bestStreak: 0,
      eloHist: [1200],
      byGame: {},
      skills: {},
      createdAt: new Date().toISOString().slice(0, 10)
    };
  }

  function load() {
    try {
      var raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && typeof raw.elo === 'number') {
        raw.byGame = raw.byGame || {};
        raw.skills = raw.skills || {};
        raw.eloHist = Array.isArray(raw.eloHist) ? raw.eloHist : [raw.elo];
        return raw;
      }
    } catch (e) {}
    return defaultAccount();
  }

  function save(acc) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(acc)); } catch (e) {}
    renderHeaderBadge();
    try { window.dispatchEvent(new CustomEvent('wbgame-account-change', { detail: acc })); } catch (e) {}
  }

  function getTier(elo) {
    for (var i = TIERS.length - 1; i >= 0; i--) {
      if (elo >= TIERS[i].min) return TIERS[i];
    }
    return TIERS[0];
  }

  function getNextTier(elo) {
    for (var i = 0; i < TIERS.length; i++) {
      if (elo < TIERS[i].min) return TIERS[i];
    }
    return null;
  }

  function recordResult(opts) {
    var acc = load();
    var gid = opts.gameId || 'quiz';
    var score = typeof opts.score === 'number' ? Math.max(0, Math.min(1, opts.score)) : (opts.win ? 1 : 0);
    var expected = 1 / (1 + Math.pow(10, (1250 - acc.elo) / 400));
    var K = acc.rounds < 15 ? 32 : 24;
    var bonus = typeof opts.bonus === 'number' ? opts.bonus : 0;
    var delta = Math.round(K * (score - expected) + bonus);
    if (score >= 0.75 && delta < 4) delta = 4;
    if (score <= 0.25 && delta > -4) delta = -4;

    acc.elo = Math.max(800, acc.elo + delta);
    if (acc.elo > acc.peakElo) acc.peakElo = acc.elo;
    acc.rounds += 1;
    if (score >= 0.5) {
      acc.wins += 1;
      acc.streak += 1;
      if (acc.streak > acc.bestStreak) acc.bestStreak = acc.streak;
    } else {
      acc.streak = 0;
    }
    acc.eloHist.push(acc.elo);
    if (acc.eloHist.length > 200) acc.eloHist = acc.eloHist.slice(-200);

    var g = acc.byGame[gid] || { rounds: 0, wins: 0, eloDelta: 0, bestPnl: -999 };
    g.rounds += 1;
    if (score >= 0.5) g.wins += 1;
    g.eloDelta += delta;
    if (typeof opts.pnl === 'number' && opts.pnl > g.bestPnl) g.bestPnl = +opts.pnl.toFixed(1);
    acc.byGame[gid] = g;

    // Update 6-dimension technical literacy skill mastery
    var sks = Array.isArray(opts.skills) && opts.skills.length ? opts.skills : ['trend'];
    var skWin = typeof opts.processGood === 'boolean' ? opts.processGood : (score >= 0.5);
    sks.forEach(function (sk) {
      var cur = acc.skills[sk] || { n: 0, ok: 0 };
      cur.n += 1;
      if (skWin) cur.ok += 1;
      acc.skills[sk] = cur;
    });

    save(acc);
    return { delta: delta, elo: acc.elo, tier: getTier(acc.elo), acc: acc };
  }

  function renderSkillsHtml(acc) {
    acc = acc || load();
    return '<div class="skill-grid">' + SKILL_DEFS.map(function (s) {
      var d = (acc.skills && acc.skills[s.k]) || { n: 0, ok: 0 };
      var pct = d.n ? Math.round(d.ok / d.n * 100) : 0;
      var col = !d.n ? 'var(--ink3)' : (pct >= 65 ? '#12874a' : (pct >= 45 ? '#d97706' : '#c8322b'));
      return '<div class="skill-chip" title="' + s.desc + '">' +
        '<div class="sk-top"><span>' + s.name + '</span><b style="color:' + col + '">' + (d.n ? (pct + '%') : '待测') + '</b></div>' +
        '<div class="sk-bar"><i style="width:' + (d.n ? pct : 0) + '%;background:' + col + '"></i></div>' +
        '<div class="sk-sub">' + (d.n ? (d.ok + '/' + d.n + ' 达标') : s.desc) + '</div>' +
      '</div>';
    }).join('') + '</div>';
  }

  function ensureModal() {
    if (document.getElementById('wbAccBackdrop')) return;
    var div = document.createElement('div');
    div.id = 'wbAccBackdrop';
    div.className = 'acc-backdrop';
    div.innerHTML =
      '<div class="acc-modal">' +
        '<h3><span>个人投研账户 &amp; 6 维看图熟练度</span><button id="wbAccClose" class="btn-sm" type="button">关闭</button></h3>' +
        '<div class="acc-row"><span style="font-size:12px;color:var(--ink3)">交易员昵称</span><input id="wbAccNick" type="text" maxlength="20"><button id="wbAccSaveNick" class="btn-sm" type="button">保存</button></div>' +
        '<div id="wbAccBody"></div>' +
        '<div class="acc-row" style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--line)">' +
          '<button id="wbAccExport" class="btn-sm" type="button">导出存档 JSON</button>' +
          '<button id="wbAccImportBtn" class="btn-sm" type="button">导入存档</button>' +
          '<input id="wbAccImportFile" type="file" accept=".json" style="display:none">' +
          '<button id="wbAccReset" class="btn-sm" type="button" style="margin-left:auto;color:#c8322b">重置段位</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(div);
    div.addEventListener('click', function (e) { if (e.target === div) div.classList.remove('open'); });
    document.getElementById('wbAccClose').onclick = function () { div.classList.remove('open'); };
    document.getElementById('wbAccSaveNick').onclick = function () {
      var v = (document.getElementById('wbAccNick').value || '').trim();
      if (!v) return;
      var acc = load();
      acc.nickname = v;
      save(acc);
      refreshModal();
    };
    document.getElementById('wbAccExport').onclick = function () {
      var blob = new Blob([JSON.stringify(load(), null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'workbuddy_game_account.json';
      a.click();
    };
    document.getElementById('wbAccImportBtn').onclick = function () { document.getElementById('wbAccImportFile').click(); };
    document.getElementById('wbAccImportFile').onchange = function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var rd = new FileReader();
      rd.onload = function () {
        try {
          var obj = JSON.parse(rd.result);
          if (typeof obj.elo === 'number') { save(obj); refreshModal(); }
        } catch (err) {}
      };
      rd.readAsText(f);
    };
    document.getElementById('wbAccReset').onclick = function () {
      if (!confirm('确认重置个人 ELO 积分、6 维技能掌握度与全部 9 个游戏战绩？')) return;
      save(defaultAccount());
      refreshModal();
    };
  }

  function refreshModal() {
    var acc = load();
    var tier = getTier(acc.elo);
    var next = getNextTier(acc.elo);
    var pct = next ? Math.max(0, Math.min(100, Math.round((acc.elo - tier.min) / Math.max(1, next.min - tier.min) * 100))) : 100;
    var wr = acc.rounds ? (acc.wins / acc.rounds * 100).toFixed(1) + '%' : '—';
    document.getElementById('wbAccNick').value = acc.nickname;
    var gNames = { quiz: '蒙眼日K线', knife: '接飞刀', pair: '二选一擂台', roulette: '财报轮盘', sprint: '60秒牛熊', diamond: '钻石手', wordle: '财务破案', draft: '风格选秀', intraday: '分时博弈' };
    var rows = Object.keys(gNames).map(function (k) {
      var g = acc.byGame[k] || { rounds: 0, wins: 0, eloDelta: 0 };
      var gwr = g.rounds ? (g.wins / g.rounds * 100).toFixed(0) + '%' : '—';
      return '<tr><td>' + gNames[k] + '</td><td>' + g.rounds + '</td><td>' + gwr + '</td><td style="color:' + (g.eloDelta >= 0 ? '#12874a' : '#c8322b') + ';font-weight:700">' + (g.eloDelta >= 0 ? '+' : '') + g.eloDelta + '</td></tr>';
    }).join('');

    document.getElementById('wbAccBody').innerHTML =
      '<div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap">' +
        '<span style="font-size:22px;font-weight:800;color:' + tier.color + '">' + tier.icon + ' ' + tier.name + '</span>' +
        '<span style="font-size:18px;font-weight:800;font-variant-numeric:tabular-nums">ELO ' + acc.elo + '</span>' +
        '<span style="font-size:12px;color:var(--ink3);margin-left:auto">历史最高 ' + acc.peakElo + ' · 连胜 ' + acc.streak + ' (纪录 ' + acc.bestStreak + ')</span>' +
      '</div>' +
      '<div class="acc-bar-wrap"><div class="acc-bar-fill" style="width:' + pct + '%"></div></div>' +
      '<div style="font-size:11.5px;color:var(--ink3);margin-bottom:10px">' +
        (next ? ('距离下一段位 <b>' + next.name + ' (' + next.min + ')</b> 还差 ' + (next.min - acc.elo) + ' 分') : '已达最高传奇段位！') +
        ' · 总场次 <b>' + acc.rounds + '</b> · 综合胜率 <b>' + wr + '</b>' +
      '</div>' +
      '<div style="font-size:12px;font-weight:700;color:var(--blue);margin:8px 0 6px">6 维看图与技术指标掌握度（基于决策过程质量）</div>' +
      renderSkillsHtml(acc) +
      '<div class="tbl-wrap" style="margin-top:10px"><table><thead><tr><th>训练项目</th><th>局数</th><th>胜率</th><th>累计 ELO</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function openModal() {
    ensureModal();
    refreshModal();
    document.getElementById('wbAccBackdrop').classList.add('open');
  }

  function renderHeaderBadge() {
    var acc = load();
    var tier = getTier(acc.elo);
    var holder = document.getElementById('eloBadgeBtn');
    if (!holder) {
      var hd = document.querySelector('header .hd');
      var toggles = document.getElementById('deskToggles');
      if (!hd) return;
      holder = document.createElement('button');
      holder.id = 'eloBadgeBtn';
      holder.type = 'button';
      holder.className = 'elo-pill';
      holder.title = '查看个人投研账户、ELO 段位与 6 维看图掌握度';
      holder.onclick = openModal;
      if (toggles && toggles.parentNode === hd) hd.insertBefore(holder, toggles);
      else hd.appendChild(holder);
    }
    holder.innerHTML = '<span class="tier-dot" style="background:' + tier.color + '"></span><span>' + tier.icon + ' ' + acc.nickname + ' · ' + tier.name + ' (' + acc.elo + ')</span>';
  }

  // Unified Data Fetchers: local game daily OHLCV (progressive first-shard fast paint) + cross-repo tools data
  var CACHE = {};
  function toolsUrls(relPath) {
    var isGh = (typeof location !== 'undefined' && /github\.io$/i.test(location.hostname));
    return isGh
      ? ['https://kaizhu2.github.io/tools/' + relPath, '../tools/' + relPath]
      : ['../tools/' + relPath, 'https://kaizhu2.github.io/tools/' + relPath];
  }
  function fetchToolsJSON(relPath) {
    if (CACHE['t:' + relPath]) return CACHE['t:' + relPath];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(toolsUrls(relPath), { timeoutMs: 15000 })
      : fetch(toolsUrls(relPath)[1]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    CACHE['t:' + relPath] = p;
    return p;
  }
  function fetchToolsBin(relPath) {
    if (CACHE['tb:' + relPath]) return CACHE['tb:' + relPath];
    var urls = toolsUrls(relPath);
    var p = fetch(urls[0]).then(function (r) {
      if (r.ok) return r.arrayBuffer();
      return fetch(urls[1]).then(function (r2) { if (!r2.ok) throw new Error('HTTP ' + r2.status); return r2.arrayBuffer(); });
    }).catch(function () {
      return fetch(urls[1]).then(function (r2) { if (!r2.ok) throw new Error('HTTP ' + r2.status); return r2.arrayBuffer(); });
    });
    CACHE['tb:' + relPath] = p;
    return p;
  }
  function fetchDailyJSON(fname) {
    if (CACHE['d:' + fname]) return CACHE['d:' + fname];
    var urls = ['../data/' + fname, './data/' + fname, 'https://kaizhu2.github.io/game/data/' + fname];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { timeoutMs: 18000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    CACHE['d:' + fname] = p;
    return p;
  }
  function fetchAllDaily() {
    if (CACHE['d:ALL']) return CACHE['d:ALL'];
    var stocks = {};
    var idxP = fetchDailyJSON('daily_index.json');
    var shards = ['daily_HK.json', 'daily_A.json', 'daily_US.json'];
    var shardPs = shards.map(function (fn) {
      return fetchDailyJSON(fn).then(function (sh) {
        var st = (sh && sh.stocks) || {};
        Object.keys(st).forEach(function (k) { stocks[k] = st[k]; });
        try { window.dispatchEvent(new CustomEvent('wbgame-daily-shard', { detail: fn })); } catch (e) {}
        return sh;
      }).catch(function () { return null; });
    });
    // Resolve immediately once daily_index + the FIRST fastest shard arrive (~3x faster first paint!),
    // while the other 2 shards silently finish populating `stocks` in the background.
    var firstShardP = new Promise(function (resolve) {
      var done = false;
      var rem = shardPs.length;
      shardPs.forEach(function (sp) {
        sp.then(function (sh) {
          rem -= 1;
          if (!done && (sh || rem <= 0)) {
            done = true;
            resolve(sh);
          }
        });
      });
    });
    var p = Promise.all([idxP, firstShardP]).then(function (res) {
      return { index: res[0], stocks: stocks };
    });
    CACHE['d:ALL'] = p;
    return p;
  }

  window.WBGame = {
    SKILL_DEFS: SKILL_DEFS,
    loadAccount: load,
    saveAccount: save,
    getTier: getTier,
    getNextTier: getNextTier,
    recordResult: recordResult,
    renderSkillsHtml: renderSkillsHtml,
    openAccountModal: openModal,
    renderHeaderBadge: renderHeaderBadge,
    fetchToolsJSON: fetchToolsJSON,
    fetchToolsBin: fetchToolsBin,
    fetchDailyJSON: fetchDailyJSON,
    fetchAllDaily: fetchAllDaily
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderHeaderBadge);
  else renderHeaderBadge();
})();
