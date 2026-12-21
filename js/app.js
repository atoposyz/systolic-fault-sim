/* =============================================================================
 * app.js — 脉动阵列错误传播模拟器（UI 层）· v3
 *
 * 依赖：window.SA.Model（由 js/model.js 提供，经典 <script> 先加载）
 * 本文件不实现仿真，只负责：参数装配 → SA.Model.simulate → 防御性读取 →
 * Canvas / DOM 渲染 → 播放控制 → 可测钩子。
 *
 * 关键点：
 *   · 一个 tile = N×N×N 方阵乘，K ≡ N（无 K 控件）
 *   · affectedPEs（阵列空间，dirty 传播）→ 阵列动画着色
 *   · affected（输出空间，数值比较）  → 输出热图边框 / p_out 指标
 *   · metrics.status → 注入状态；usedSeed → 种子显示
 *
 * 模块分区：
 *   §0  Utils       工具函数
 *   §1  State       状态与默认配置
 *   §2  Engine      模型加载、参数组装、仿真调用
 *   §3  Metrics     指标派生（S / Ŝ 按当前 λ 本地计算）
 *   §4  Render.Array   阵列动画 Canvas
 *   §5  Render.Matrix  输出矩阵 / 误差热图 / 悬停
 *   §6  Render.Tiling  分块重复视图
 *   §7  Render.Cards   指标卡
 *   §8  Controls    控件绑定与状态回写
 *   §9  Animation   播放 / 暂停 / 单步
 *   §10 Hooks       window.__SA_APP
 *   §11 Boot        初始化与引擎轮询
 * ========================================================================== */
(function () {
  'use strict';

  /* =========================================================================
   * §0 Utils
   * ======================================================================= */
  var JS_FONT = '"Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  var JS_MONO = '"Cascadia Mono", "JetBrains Mono", Consolas, ui-monospace, monospace';

  function fontSans() { return JS_FONT; }
  function fontMono() { return JS_MONO; }

  // 双主题配色：light（现代浅色白底）/ dark（高对比度深色）
  var PALETTE_DARK = {
    cellInactive: [21, 32, 51],
    cellActive: [30, 58, 95],
    cellEdge: 'rgba(100, 130, 175, 0.42)',
    cellRadius: 0.12,
    pathTint: [135, 34, 54],
    pathMix: 0.50,
    activityAmp: 0.85,
    faultOn: [153, 27, 45],
    faultOff: [112, 24, 40],
    faultEdge: '#fbbf24',
    dirtyOn: 'rgba(251, 113, 133, 0.96)',
    dirtyOff: 'rgba(244, 63, 94, 0.65)',
    arrowA: 'rgba(56, 189, 248, 0.85)',
    arrowW: 'rgba(192, 132, 252, 0.85)',
    arrowS: 'rgba(253, 164, 175, 0.85)',
    aCol: '#7dd3fc',
    wCol: '#d8b4fe',
    sCol: '#fda4af',
    textMuted: 'rgba(226, 232, 240, 0.72)',
    cellText: '#f8fafc',
    cellTextDirty: '#ffe4e6',
    focusPill: 'rgba(255, 255, 255, 0.08)',
    affectedBar: '#fb7185',
    hover: '#ffffff',
    tracedBox: '#38bdf8',
    tracedMtx: '#fbbf24',
    axisText: 'rgba(148, 163, 184, 0.88)',
    axisFault: '#fbbf24',
    emptyText: '#94a3b8',
    emptyBg: '#0d1526',
    emptyDash: 'rgba(100, 130, 175, 0.55)',
    emptyLine1: '#e2e8f0',
    emptyLine2: '#94a3b8',
    heatZero: [17, 25, 39],
    nonFinite: [211, 24, 150],
    heatStops: [
      [18, 25, 42],
      [49, 46, 129],
      [126, 34, 206],
      [219, 39, 119],
      [249, 115, 22],
      [250, 204, 21],
      [254, 249, 195]
    ],
    valZero: [22, 34, 54],
    valPosMid: [14, 116, 144],
    valPos: [56, 189, 248],
    valPosDiv: [251, 146, 60],
    valNeg: [96, 165, 250],
    matrixBg: '#090f1d',
    matrixGrid: 'rgba(148, 163, 184, 0.14)',
    textOnDark: '#0f172a',
    textOnLight: '#f8fafc',
    affCell: 'rgba(56, 189, 248, 0.65)',
    affBox: '#38bdf8',
    tileBadgeBg: 'rgba(9, 15, 29, 0.78)',
    tileBadgeText: '#f1f5f9',
    tileBadgeBorder: 'rgba(148, 163, 184, 0.35)'
  };

  var PALETTE_LIGHT = {
    cellInactive: [255, 255, 255],
    cellActive: [219, 234, 254],
    cellEdge: 'rgba(148, 163, 184, 0.55)',
    cellRadius: 0.12,
    pathTint: [254, 205, 211],
    pathMix: 0.62,
    activityAmp: 0.88,
    faultOn: [254, 215, 170],
    faultOff: [254, 202, 202],
    faultEdge: '#d97706',
    dirtyOn: 'rgba(225, 29, 72, 0.95)',
    dirtyOff: 'rgba(225, 29, 72, 0.50)',
    arrowA: '#0284c7',
    arrowW: '#7c3aed',
    arrowS: '#e11d48',
    aCol: '#0369a1',
    wCol: '#6d28d9',
    sCol: '#be123c',
    textMuted: 'rgba(51, 65, 85, 0.78)',
    cellText: '#0f172a',
    cellTextDirty: '#9f1239',
    focusPill: 'rgba(2, 132, 199, 0.12)',
    affectedBar: '#e11d48',
    hover: '#0f172a',
    tracedBox: '#0284c7',
    tracedMtx: '#d97706',
    axisText: '#475569',
    axisFault: '#b45309',
    emptyText: '#64748b',
    emptyBg: '#f8fafc',
    emptyDash: '#94a3b8',
    emptyLine1: '#1e293b',
    emptyLine2: '#64748b',
    heatZero: [241, 245, 249],
    nonFinite: [192, 38, 211],
    heatStops: [
      [254, 243, 199],
      [253, 186, 116],
      [249, 115, 22],
      [239, 68, 68],
      [190, 24, 93],
      [126, 34, 206],
      [76, 29, 149]
    ],
    valZero: [241, 245, 249],
    valPosMid: [125, 211, 252],
    valPos: [2, 132, 199],
    valPosDiv: [234, 88, 12],
    valNeg: [37, 99, 235],
    matrixBg: '#ffffff',
    matrixGrid: 'rgba(148, 163, 184, 0.28)',
    textOnDark: '#0f172a',
    textOnLight: '#f8fafc',
    affCell: 'rgba(2, 132, 199, 0.55)',
    affBox: '#0284c7',
    tileBadgeBg: 'rgba(255, 255, 255, 0.90)',
    tileBadgeText: '#0f172a',
    tileBadgeBorder: 'rgba(148, 163, 184, 0.65)'
  };

  var THEME_KEY = 'sa-theme';
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }
  function palette() {
    return currentTheme() === 'light' ? PALETTE_LIGHT : PALETTE_DARK;
  }
  function applyTheme(theme, noRender) {
    var next = (theme === 'dark') ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ignore */ }
    var btns = document.querySelectorAll('.theme-btn[data-theme-btn]');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute('data-theme-btn') === next;
      btns[i].classList.toggle('active', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (!noRender && typeof renderAll === 'function') renderAll();
  }
  function initTheme() {
    var saved = document.documentElement.getAttribute('data-theme') || 'light';
    try {
      var st = localStorage.getItem(THEME_KEY);
      if (st === 'dark' || st === 'light') saved = st;
    } catch (e) { /* ignore */ }
    applyTheme(saved, true);
    var btns = document.querySelectorAll('.theme-btn[data-theme-btn]');
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          applyTheme(btn.getAttribute('data-theme-btn'));
        });
      })(btns[i]);
    }
  }

  function luminance(c) {
    return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
  }
  function pickTextColor(c) {
    return luminance(c) > 0.48 ? '#0f172a' : '#f8fafc';
  }
  var TAU = Math.PI * 2;

  function $(id) { return document.getElementById(id); }
  function all(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v) { return isNum(v) ? v : null; }
  function nowMs() {
    return (window.performance && typeof performance.now === 'function') ? performance.now() : Date.now();
  }
  function setTxt(id, text) {
    var el = $(id);
    if (el && el.textContent !== text) el.textContent = text;
  }
  function trimZero(s) {
    if (s.indexOf('.') < 0) return s;
    s = s.replace(/0+$/, '');
    if (s.charAt(s.length - 1) === '.') s = s.slice(0, -1);
    return s;
  }
  function fmtSig(v, sig) {
    if (v === Infinity) return '∞';
    if (v === -Infinity) return '−∞';
    if (Number.isNaN(v)) return 'NaN';
    if (Object.is(v, -0)) return '-0';
    if (!isNum(v)) return '—';
    if (v === 0) return '0';
    var a = Math.abs(v);
    if (a >= 1e-3 && a < 1e6) {
      var dec = clamp(sig - Math.floor(Math.log10(a)) - 1, 0, 12);
      return trimZero(v.toFixed(dec));
    }
    var parts = v.toExponential(Math.max(0, sig - 1)).split('e');
    return trimZero(parts[0]) + 'e' + parts[1];
  }
  function fmtInt(v) { return isNum(v) ? String(Math.round(v)) : '—'; }
  function fmtFixed(v, d, fallback) { return isNum(v) ? v.toFixed(d) : (fallback || '—'); }
  /* 阵列格子 / 矩阵格子里的紧凑数字 */
  function shortNum(v, maxLen) {
    if (v === null || v === undefined) return '';
    if (!isNum(v) || v === 0) return fmtSig(v, 3);
    var s = fmtSig(v, 3);
    if (maxLen && s.length > maxLen) s = fmtSig(v, 2);
    if (maxLen && s.length > maxLen) s = fmtSig(v, 1);
    return s;
  }

  function mixc(a, b, t) {
    t = clamp(t, 0, 1);
    return [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t)
    ];
  }
  function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (a === undefined ? 1 : a) + ')';
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /* devicePixelRatio 缩放，保证 Canvas 不发虚 */
  function ctxFor(canvas, w, h) {
    var dpr = clamp(window.devicePixelRatio || 1, 1, 2.5);
    var pw = Math.max(1, Math.round(w * dpr));
    var ph = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  function drawTri(ctx, x, y, dir, s, color) {
    ctx.beginPath();
    if (dir === 'right') {
      ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x - s, y + s);
    } else {
      ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y - s); ctx.lineTo(x, y + s);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  /* 单元格列表 → {set, list, bbox}；兼容 [[r,c],...] 与 [{r,c},...] */
  function cellMask(cellsObj, fallbackCells) {
    if (!cellsObj || typeof cellsObj !== 'object') cellsObj = null;
    var cells = (cellsObj && Array.isArray(cellsObj.cells)) ? cellsObj.cells : fallbackCells;
    var set = {}, list = [], r0 = Infinity, c0 = Infinity, r1 = -1, c1 = -1;
    if (!Array.isArray(cells)) cells = [];
    if (Array.isArray(cells)) {
      for (var i = 0; i < cells.length; i++) {
        var cell = cells[i];
        if (!cell) continue;
        var r = Array.isArray(cell) ? cell[0] : cell.r;
        var c = Array.isArray(cell) ? cell[1] : cell.c;
        r = Number(r); c = Number(c);
        if (!isFinite(r) || !isFinite(c)) continue;
        r = Math.round(r); c = Math.round(c);
        set[r + ',' + c] = true;
        list.push([r, c]);
        if (r < r0) r0 = r;
        if (c < c0) c0 = c;
        if (r > r1) r1 = r;
        if (c > c1) c1 = c;
      }
    }
    return {
      set: set,
      list: list,
      text: (cellsObj && cellsObj.text) ? String(cellsObj.text) : '',
      type: (cellsObj && cellsObj.type) ? String(cellsObj.type) : '',
      bbox: list.length ? { r0: r0, c0: c0, r1: r1, c1: c1 } : null
    };
  }

  /* =========================================================================
   * §1 State
   * ======================================================================= */
  var MODES = ['permanent', 'transient', 'seu'];
  var DATAFLOWS = ['WS', 'OS', 'IS'];
  var REGISTERS = ['input', 'weight', 'psum'];
  var REG_KEY = { input: 'a', weight: 'w', psum: 's' };
  var DEFAULT_BIT_FIELD = { sign: [31, 31], exponent: [30, 23], mantissa: [22, 0] };

  var DATAFLOW_DESC = {
    WS: '权重驻留：权重固定在各 PE 内，输入自左向右流动，部分和自上向下流动。',
    OS: '输出驻留：部分和驻留本地不再流动，输入沿行向右、权重沿列向下流入。',
    IS: '输入驻留：输入固定在各 PE 内，权重自上向下流动，部分和自左向右流动（WS 的转置）。'
  };
  var REGISTER_DESC = {
    input: '输入 a 在 IS 下驻留，在 WS 和 OS 下向右传递。',
    weight: '权重寄存器 w：承载 B 的列数据，WS 下驻留、OS/IS 下沿列流动。',
    psum: '部分和 s 在 WS 下向下传递，在 IS 下向右传递，在 OS 下反馈到本地。'
  };
  /* 流动方向与边界操作数（用于阵列动画边界箭头示意） */
  var FLOWS = {
    WS: { right: 'a', down: 's' },
    OS: { right: 'a', down: 'w' },
    IS: { right: 's', down: 'w' }
  };

  /* v2：WS / IS 下阵列空间与输出空间不是同一套坐标，面板需随 dataflow 标注 */
  var AXES_NOTE = {
    WS: '坐标 PE(r,c)：r 是归约下标（驻留权重 B[r][c]），c 是输出列；psum 自上而下流经每个 PE，'
      + '所以阵列的 r 不是输出行号。',
    OS: '坐标 PE(r,c)：直接持有输出 C[r][c]，r 是输出行、c 是输出列；psum 驻留不流动。',
    IS: '坐标 PE(r,c)：c 是归约下标（驻留输入 A[r][c]），r 是输出行；psum 自左向右流经每个 PE，'
      + '所以阵列的 c 不是输出列号。'
  };
  var MTX_COORD = {
    WS: 'C[t][c] · t = 输出行',
    OS: 'C[r][c] · 行 = 输出行',
    IS: 'C[r][t] · t = 输出列'
  };
  var MTX_HINT = {
    WS: 'WS：输入按行 skew 右流、psum 自上而下；底行第 c 列在 cycle τ 写出 C[t][c]，'
      + 't = τ − (N−1) − c（仅 0 ≤ t < N）。',
    OS: 'OS：psum 驻留，input 与 weight 在 τ = k + r + c 对齐，热图坐标 (r,c) 与 PE(r,c) 一一对应。',
    IS: 'IS：权重按列 skew 下流、psum 向右；右边界写出 C[r][t]，'
      + 't = τ − r − (N−1)（仅 0 ≤ t < N）。'
  };

  var state = {
    dataflow: 'WS',
    register: 'input',
    bit: 25,
    dir: 1,
    mode: 'permanent',
    faultCycle: null,
    N: 8,
    m: 2,
    n: 3,
    lambda: 0.8,
    seed: 37,
    values: null,
    enabled: true,
    playing: false,
    cycle: 0,
    speed: 320,
    tiling: true,
    engineReady: false,
    simMs: 0,
    cyclesRecorded: 0,
    summary: null
  };

  var lastResult = null;
  var lastAff = cellMask(null);   // 输出空间（数值受影响）
  var tracedCell = null;
  var engine = { ok: false, version: '—' };
  var errors = [];
  var playTimer = null;
  var pulseOn = 0;
  var hoverPE = null;
  var hoverCell = null;
  var matGeo = {};
  var arrayGeo = null;
  var matrixHoverTimer = null;
  var renderQueued = false;

  /* =========================================================================
   * §2 Engine
   * ======================================================================= */
  function getModel() { return (window.SA && window.SA.Model) || null; }
  function simEngine() {
    var M = getModel();
    return (M && typeof M.simulate === 'function') ? M : null;
  }
  function modelList(key, fallback) {
    var M = getModel();
    var list = M && M[key];
    return (Array.isArray(list) && list.length) ? list : fallback;
  }

  function totalCycleCount() {
    if (lastResult && Array.isArray(lastResult.cycles) && lastResult.cycles.length) return lastResult.cycles.length;
    if (lastResult && isNum(lastResult.totalCycles) && lastResult.totalCycles > 0) return Math.round(lastResult.totalCycles);
    return Math.max(1, 3 * state.N - 2);
  }

  function defaultFaultCycle() {
    return clamp(state.m + state.n + Math.floor((state.N - 1) / 2), 0, Math.max(0, 3 * state.N - 3));
  }
  function ensureFaultCycleInWindow() {
    if (state.mode === 'permanent') return;
    var lo = state.m + state.n;
    var hi = lo + state.N - 1;
    if (!isNum(state.faultCycle) || state.faultCycle < lo || state.faultCycle > hi) {
      state.faultCycle = defaultFaultCycle();
    }
  }
  function faultCycleValue() {
    return isNum(state.faultCycle) ? state.faultCycle : defaultFaultCycle();
  }

  function buildFault() {
    var f = {
      enabled: state.enabled,
      m: state.m,
      n: state.n,
      register: state.register,
      bit: state.bit,
      dir: state.dir,
      mode: state.mode,
      cycle: null
    };
    if (state.mode !== 'permanent') f.cycle = faultCycleValue();
    return f;
  }

  function buildOpts() {
    return {
      N: state.N,
      dataflow: state.dataflow,
      seed: state.seed,
      values: state.values,
      lambda: state.lambda,
      fault: buildFault(),
      recordCycles: true
    };
  }

  function recompute(opt) {
    opt = opt || {};
    var M = simEngine();
    if (!M) return null;

    pausePlayback();
    var t0 = nowMs();
    var res;
    try {
      res = M.simulate(buildOpts());
    } catch (e) {
      pushError('仿真调用失败（' + state.dataflow + ' / ' + state.register + '）：'
        + (e && e.message ? e.message : String(e)));
      setEngineStatus('bad', '仿真异常');
      return null;
    }
    state.simMs = Math.max(0, Math.round((nowMs() - t0) * 100) / 100);

    if (!res || typeof res !== 'object') {
      pushError('仿真返回了非法结果（非对象）');
      return null;
    }

    lastResult = res;
    hoverPE = null;
    hoverCell = null;
    hideTooltip();
    lastAff = cellMask(res.affected);
    if (tracedCell) {
      selectOutput(tracedCell.r < state.N && tracedCell.c < state.N ? tracedCell : null);
    }
    state.cyclesRecorded = Array.isArray(res.cycles) ? res.cycles.length : 0;

    var total = totalCycleCount();
    if (opt.cycleTo === 'keep') state.cycle = clamp(state.cycle, 0, Math.max(0, total - 1));
    else state.cycle = Math.max(0, total - 1);

    bootOverlay(false);
    syncControlsFromState();
    renderAll();
    return res;
  }

  // 拖动 λ 时预览同一组 MAC 的评分，无需改变阵列时序。
  function metricsView() {
    var m = lastResult.metrics;
    var S = m.M * (1 + state.lambda * m.Cnorm);
    return {
      ppe: m.p_pe, pout: m.p_out, pnum: m.p_numeric, pmac: m.p_mac, pathPpe: m.p_pe,
      M: m.M, Cnorm: m.Cnorm, R: m.R, S: S, Shat: m.R * S, lambda: state.lambda,
      relErr: m.relErr, maxAbsErr: m.maxAbsErr, masked: m.masked
    };
  }

  /* =========================================================================
   * §4 Render.Array
   * ======================================================================= */
  var ACCENT_FILL = [30, 96, 138];

  function currentCycleObj() {
    if (!lastResult || !Array.isArray(lastResult.cycles) || !lastResult.cycles.length) return null;
    var idx = clamp(Math.round(state.cycle), 0, lastResult.cycles.length - 1);
    return lastResult.cycles[idx];
  }

  function buildPEMap(cyc, N) {
    if (!cyc || !Array.isArray(cyc.pes)) return null;
    var map = new Array(N);
    for (var r = 0; r < N; r++) {
      map[r] = new Array(N);
      for (var c = 0; c < N; c++) map[r][c] = null;
    }
    var pes = cyc.pes;
    for (var i = 0; i < pes.length; i++) {
      var p = pes[i];
      if (!p || !isNum(p.r) || !isNum(p.c)) continue;
      var pr = p.r | 0, pc = p.c | 0;
      if (pr >= 0 && pr < N && pc >= 0 && pc < N) map[pr][pc] = p;
    }
    return map;
  }

  function arrayHit(x, y) {
    if (!arrayGeo) return null;
    var g = arrayGeo;
    var c = Math.floor((x - g.ox) / (g.cell + g.gap));
    var r = Math.floor((y - g.oy) / (g.cell + g.gap));
    if (r < 0 || r >= g.N || c < 0 || c >= g.N) return null;
    var cx = g.ox + c * (g.cell + g.gap);
    var cy = g.oy + r * (g.cell + g.gap);
    if (x < cx || x > cx + g.cell || y < cy || y > cy + g.cell) return null;
    return { r: r, c: c };
  }

  function cellActivity(pe) {
    if (!pe || !pe.active) return null;
    var ks = ['a', 'w', 's'], best = null;
    for (var i = 0; i < 3; i++) {
      var v = num(pe[ks[i]]);
      if (v === null) continue;
      var a = Math.abs(v);
      if (best === null || a > best) best = a;
    }
    return best;
  }

  function renderArray() {
    var canvas = $('array-canvas');
    if (!canvas) return;
    var wrap = $('array-wrap');
    var availW = (wrap && wrap.clientWidth) ? wrap.clientWidth - 20 : 360;
    var maxH = clamp(window.innerHeight * 0.58, 360, 580);
    var size = Math.max(160, Math.min(availW - 2, maxH));
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    var ctx = ctxFor(canvas, size, size);
    ctx.clearRect(0, 0, size, size);

    var N = state.N;
    var axis = 20;
    var ox = axis + 2;
    var oy = axis + 2;
    var pad = 6;
    var gap = N <= 8 ? 4 : (N <= 16 ? 2 : 1);
    var cell = (size - ox - pad - gap * (N - 1)) / N;
    var focus = REG_KEY[state.register] || 'a';
    var cyc = currentCycleObj();
    var map = buildPEMap(cyc, N);
    var P = palette();

    var maxAbs = 0, r, c;
    if (map) {
      for (r = 0; r < N; r++) {
        for (c = 0; c < N; c++) {
          var p0 = map[r][c];
          if (!p0) continue;
          var v0 = cellActivity(p0);
          if (v0 !== null && v0 > maxAbs) maxAbs = v0;
        }
      }
    }
    var logMax = Math.log1p(maxAbs);
    arrayGeo = { ox: ox, oy: oy, pad: pad, gap: gap, cell: cell, N: N, size: size };

    /* 坐标轴索引：高亮故障行 state.m 与故障列 state.n */
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var axisFontSize = N <= 8 ? 11 : (N <= 16 ? 9.5 : 8.5);
    for (var ai = 0; ai < N; ai++) {
      var showCol = (N <= 16) || (ai % 4 === 0) || (ai === state.n);
      if (showCol) {
        var isFC = (ai === state.n);
        ctx.font = (isFC ? 'bold ' : '') + axisFontSize + 'px ' + fontMono();
        ctx.fillStyle = isFC ? P.axisFault : P.axisText;
        ctx.fillText(String(ai), ox + ai * (cell + gap) + cell / 2, oy / 2 - 1);
      }
      var showRow = (N <= 16) || (ai % 4 === 0) || (ai === state.m);
      if (showRow) {
        var isFR = (ai === state.m);
        ctx.font = (isFR ? 'bold ' : '') + axisFontSize + 'px ' + fontMono();
        ctx.fillStyle = isFR ? P.axisFault : P.axisText;
        ctx.fillText(String(ai), ox / 2 - 1, oy + ai * (cell + gap) + cell / 2);
      }
    }

    var mode = cell >= 34 ? 'three' : (cell >= 18 ? 'one' : 'color');
    var chip = $('array-reg-chip');
    if (chip) {
      var chipTxt = mode === 'three' ? '显示 a / w / s' : (mode === 'one' ? '显示 ' + focus : '仅颜色深浅');
      if (chip.textContent !== chipTxt) chip.textContent = chipTxt;
    }

    var tri = clamp(cell * 0.30, 3.5, 10);

    for (r = 0; r < N; r++) {
      for (c = 0; c < N; c++) {
        var x = ox + c * (cell + gap);
        var y = oy + r * (cell + gap);
        var pe = map ? map[r][c] : null;
        var val = pe ? pe[focus] : null;

        var t = 0;
        var act = pe ? cellActivity(pe) : null;
        if (act !== null && logMax > 0) t = clamp(Math.log1p(act) / logMax, 0, 1);
        var fill = mixc(P.cellInactive, P.cellActive, Math.pow(t, 0.60) * P.activityAmp);

        // 回放时只标记已经到达的路径，避免在注入前显示未来的传播。
        var first = lastResult && lastResult.affectedPEs.firstDirty[r * N + c];
        var isPath = first != null && first >= 0 && first <= state.cycle;
        if (isPath) fill = mixc(fill, P.pathTint, P.pathMix);

        /* faulted = 注入瞬间（仅标在故障 PE 上）；dirty = 本 cycle 污染（描边） */
        var dirty = !!(pe && pe.dirty);
        var faulted = !!(pe && pe.faulted) && (r === state.m && c === state.n);
        if (faulted) fill = pulseOn ? P.faultOn : P.faultOff;

        var rad = Math.max(0, cell * P.cellRadius);
        roundRect(ctx, x, y, cell, cell, rad);
        ctx.fillStyle = rgba(fill, 1);
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = P.cellEdge;
        ctx.stroke();

        /* 本 cycle 被污染：脉冲描边 */
        if (dirty && !faulted) {
          ctx.save();
          ctx.strokeStyle = pulseOn ? P.dirtyOn : P.dirtyOff;
          ctx.lineWidth = Math.max(1.4, Math.min(2.2, cell * 0.06));
          roundRect(ctx, x + 1.5, y + 1.5, cell - 3, cell - 3, rad);
          ctx.stroke();
          ctx.restore();
        }

        /* 数据流动箭头：按真实流动操作数着色（仅画在阵列边界左列 / 顶行） */
        if (pe && pe.active && cell >= 20) {
          var fl = FLOWS[state.dataflow] || FLOWS.WS;
          var arrowColor = { a: P.arrowA, w: P.arrowW, s: P.arrowS };
          if (fl.right && c === 0) drawTri(ctx, x + cell * 0.09, y + cell * 0.5, 'right', cell * 0.065, arrowColor[fl.right] || P.arrowA);
          if (fl.down && r === 0) drawTri(ctx, x + cell * 0.5, y + cell * 0.09, 'down', cell * 0.065, arrowColor[fl.down] || P.arrowW);
        }

        /* 数值文字 */
        if (mode === 'three' && pe) {
          var fSize = clamp(cell / 4.3, 8.5, 12);
          var lines = [
            { k: 'a', v: pe.a, col: P.aCol },
            { k: 'w', v: pe.w, col: P.wCol },
            { k: 's', v: pe.s, col: P.sCol }
          ];
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          for (var li = 0; li < 3; li++) {
            var L = lines[li];
            var ly = y + cell * (0.23 + li * 0.25);
            if (L.k === focus) {
              var ph = Math.max(fSize + 3, cell * 0.22);
              ctx.fillStyle = P.focusPill;
              roundRect(ctx, x + 3, ly - ph / 2, cell - 6, ph, 3);
              ctx.fill();
              ctx.font = 'bold ' + fSize.toFixed(1) + 'px ' + fontMono();
              ctx.fillStyle = L.col;
            } else {
              ctx.font = fSize.toFixed(1) + 'px ' + fontMono();
              ctx.fillStyle = P.textMuted;
            }
            ctx.fillText(L.k + ' ' + shortNum(L.v, 5), x + cell / 2, ly, cell - 6);
          }
        } else if (mode === 'one' && pe && val !== null) {
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = 'bold ' + clamp(cell * 0.34, 8.5, 13).toFixed(1) + 'px ' + fontMono();
          ctx.fillStyle = pickTextColor(fill);
          ctx.fillText(shortNum(val, 6), x + cell / 2, y + cell / 2, cell - 4);
        }

        /* 故障 PE：描边 + 右上角标 */
        if (state.enabled && r === state.m && c === state.n) {
          ctx.save();
          ctx.strokeStyle = P.faultEdge;
          ctx.lineWidth = Math.max(2, Math.min(2.8, cell * 0.08));
          roundRect(ctx, x + 1, y + 1, cell - 2, cell - 2, rad);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(x + cell - tri, y + 2);
          ctx.lineTo(x + cell - 2, y + 2);
          ctx.lineTo(x + cell - 2, y + tri);
          ctx.closePath();
          ctx.fillStyle = P.faultEdge;
          ctx.fill();
          ctx.restore();
        }

        /* 污染路径 PE（affectedPEs）：底部色条（不压文字） */
        if (isPath) {
          var bh = Math.max(2.5, cell * 0.065);
          ctx.fillStyle = P.affectedBar;
          ctx.fillRect(x + Math.max(2, cell * 0.10), y + cell - bh - 1,
            cell - Math.max(4, cell * 0.20), bh);
        }

        if (tracedCell && pe && pe.active && pe.row === tracedCell.r && pe.col === tracedCell.c) {
          ctx.strokeStyle = P.tracedBox;
          ctx.lineWidth = 2;
          ctx.strokeRect(x - 0.5, y - 0.5, cell + 1, cell + 1);
        }
        if (hoverPE && hoverPE.r === r && hoverPE.c === c) {
          ctx.save();
          ctx.strokeStyle = P.hover;
          ctx.lineWidth = 1.8;
          roundRect(ctx, x + 1, y + 1, cell - 2, cell - 2, rad);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    if (!map) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '12.5px ' + fontSans();
      ctx.fillStyle = P.emptyText;
      ctx.fillText('模型未返回逐周期状态（cycles）', size / 2, size - 16, size - 24);
      setTxt('array-hover', '⚠ 模型未返回 cycles，阵列动画不可用');
    } else {
      var inspected = hoverPE && map[hoverPE.r] && map[hoverPE.r][hoverPE.c];
      if (!inspected) {
        setTxt('array-hover', '悬停查看 PE 和部分和，点击设为故障点');
      } else {
        var p = inspected;
        var info = 'PE(' + p.r + ',' + p.c + ') · ';
        if (p.active) {
          info += 'C[' + p.row + '][' + p.col + '] k=' + p.k + ' · a=' + fmtSig(p.a, 6) +
            ' w=' + fmtSig(p.w, 6) + ' s=' + fmtSig(p.s, 9) + ' · 金标准 s=' + fmtSig(p.goldenS, 9);
          if (p.faulted) info += ' · 当拍改写';
          if (p.dirty) info += p.numericError ? ' · 数值改变' : ' · 污染路径，数值相同';
        } else info += '空闲 · 有效拍 ' + (p.r + p.c) + '–' + (p.r + p.c + N - 1);
        setTxt('array-hover', info);
      }
    }
  }

  function scheduleArrayRender() {
    if (renderQueued) return;
    renderQueued = true;
    window.requestAnimationFrame(function () {
      renderQueued = false;
      renderArray();
    });
  }

  function renderTimeline() {
    var total = totalCycleCount();
    var last = Math.max(0, total - 1);
    var idx = clamp(Math.round(state.cycle), 0, last);
    var pct = last > 0 ? (idx / last) * 100 : 0;

    var fill = $('tl-fill');
    if (fill) fill.style.width = pct + '%';
    var knob = $('tl-knob');
    if (knob) knob.style.left = pct + '%';

    var cyc = currentCycleObj();
    var label = (cyc && isNum(cyc.t)) ? cyc.t : idx;
    var text = 'cycle ' + label + ' / ' + last;
    setTxt('timeline-label', text);
    setTxt('array-time-chip', text);
    var tl = $('timeline');
    if (tl) {
      tl.title = '点击或用方向键切换周期。蓝线为有效窗口，黄标为首次改写。';
      tl.setAttribute('aria-valuemax', last);
      tl.setAttribute('aria-valuenow', idx);
    }
    if (!cyc) return;
    if (tracedCell) all('#trace-rows tr').forEach(function (row) {
      row.classList.toggle('current', Number(row.dataset.cycle) === idx);
    });
    setTxt('cycle-stats', '本拍 MAC ' + cyc.activeCount + ' · 污染 ' + cyc.dirtyCount +
      ' · 数值变化 ' + cyc.errorCount + ' · 写出 ' + cyc.out.length);
    var win = lastResult.faultWindow, line = $('tl-window'), marker = $('tl-event');
    var first = lastResult.metrics.firstChange;
    if (line) {
      line.style.left = 100 * win.start / (last || 1) + '%';
      line.style.width = 100 * (win.end - win.start) / (last || 1) + '%';
    }
    if (marker) {
      marker.hidden = !first;
      if (first) marker.style.left = 100 * first.cycle / (last || 1) + '%';
    }
  }

  /* =========================================================================
   * §5 Render.Matrix
   * ======================================================================= */
  /* 色标：高辨识度顺序热图 + 清晰数值配色 */
  function heatRGB(t) {
    var stops = palette().heatStops;
    t = clamp(t, 0, 1);
    var n = stops.length - 1;
    var f = t * n;
    var i = Math.floor(f);
    if (i >= n) return stops[n].slice();
    return mixc(stops[i], stops[i + 1], f - i);
  }
  function heatColor(t) {
    return rgba(heatRGB(t), 1);
  }
  function valueRGB(t, isDiv) {
    var P = palette();
    t = clamp(t, -1, 1);
    if (!isDiv) {
      var u = Math.pow(Math.abs(t), 0.78);
      if (u <= 0.5) return mixc(P.valZero, P.valPosMid, u * 2);
      return mixc(P.valPosMid, P.valPos, (u - 0.5) * 2);
    }
    var k = Math.pow(Math.abs(t), 0.72);
    return t >= 0 ? mixc(P.valZero, P.valPosDiv, k) : mixc(P.valZero, P.valNeg, k);
  }
  function valueColor(t, isDiv) {
    return rgba(valueRGB(t, isDiv), 1);
  }

  /* 金标准 / 故障 C 的配色：按两张图共同的 min–max 归一（仅影响观感，不改任何数据）。
     全正或全负时用单色顺序标，跨零时才用发散标，避免把"小正数"染成蓝色。 */
  function valueRange(gold, fault) {
    var lo = Infinity, hi = -Infinity;
    [gold, fault].forEach(function (m) {
      if (!m) return;
      for (var r = 0; r < m.length; r++) {
        for (var c = 0; c < m[r].length; c++) {
          var v = num(m[r][c]);
          if (v === null) continue;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    });
    if (!isFinite(lo) || !isFinite(hi)) return { mode: 'abs', lo: 0, hi: 1, span: 1, maxAbs: 1 };
    var span = hi - lo;
    if (span === 0) return { mode: 'abs', lo: lo, hi: hi, span: 1, maxAbs: Math.abs(lo) || 1 };
    var mode = (lo >= 0) ? 'pos' : ((hi <= 0) ? 'neg' : 'div');
    return {
      mode: mode,
      lo: lo,
      hi: hi,
      span: span,
      maxAbs: Math.max(Math.abs(lo), Math.abs(hi)) || 1
    };
  }

  function valueT(v, sc) {
    if (!sc || !isNum(v)) return 0;
    if (sc.mode === 'pos') return clamp((v - sc.lo) / (sc.span || 1), 0, 1);
    if (sc.mode === 'neg') return -clamp((sc.hi - v) / (sc.span || 1), 0, 1);
    return clamp(v / (sc.maxAbs || 1), -1, 1);
  }

  function matOf(x) {
    if (!Array.isArray(x) || !x.length) return null;
    if (!Array.isArray(x[0]) || !x[0].length) return null;
    return x;
  }
  function maxAbsOf(m) {
    if (!m) return 0;
    var mx = 0;
    for (var r = 0; r < m.length; r++) {
      for (var c = 0; c < m[r].length; c++) {
        var v = num(m[r][c]);
        if (v !== null && Math.abs(v) > mx) mx = Math.abs(v);
      }
    }
    return mx;
  }
  function matrixData() {
    var r = lastResult;
    var gold = matOf(r && r.golden && r.golden.C);
    var fault = matOf(r && r.faulty && r.faulty.C);
    var d = matOf(r && r.delta && r.delta.abs);
    return { gold: gold, fault: fault, delta: d };
  }

  // 色标仅用有限数值，异常单独着色。是否有误差完全由模型判断。
  var errState = { none: false, maxD: 0 };
  function computeErrState(dat) {
    return { none: !!lastResult && lastResult.metrics.p_out === 0, maxD: maxAbsOf(dat.delta) };
  }

  function drawMatrixCanvas(canvas, mat, kind, sharedMax) {
    if (!canvas) return;
    var w = Math.max(80, canvas.clientWidth || 200);
    var h = w;
    var ctx = ctxFor(canvas, w, h);
    ctx.clearRect(0, 0, w, h);

    var P0 = palette();

    if (!mat) {
      matGeo[canvas.id] = null;
      if (P0.matrixBg) { ctx.fillStyle = P0.matrixBg; ctx.fillRect(0, 0, w, h); }
      ctx.fillStyle = P0.emptyText;
      ctx.font = '12px ' + fontSans();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('无数据', w / 2, h / 2);
      return;
    }

    /* |ΔC| 空态：中性底 + 说明，不画色块、不画 affected 框 */
    if (kind === 'heat' && errState.none) {
      matGeo[canvas.id] = null;
      ctx.fillStyle = P0.emptyBg;
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = P0.emptyDash;
      ctx.lineWidth = 1;
      ctx.strokeRect(6.5, 6.5, w - 13, h - 13);
      ctx.restore();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = P0.emptyLine1;
      ctx.font = '12px ' + fontSans();
      ctx.fillText(STATUS[lastResult.metrics.status], w / 2, h / 2 - 9, w - 18);
      ctx.fillStyle = P0.emptyLine2;
      ctx.font = '10.5px ' + fontMono();
      ctx.fillText('max|ΔC| = 0', w / 2, h / 2 + 11, w - 18);
      return;
    }

    var rows = mat.length, cols = mat[0].length;
    var showAxes = rows <= 16 && cols <= 16;
    var axis = showAxes ? 15 : 0;
    var pad = 4;
    var gap = rows <= 8 ? 2 : (rows <= 16 ? 1.2 : 0.5);
    var cell = Math.min(
      (w - axis - pad * 2 - gap * (cols - 1)) / cols,
      (h - axis - pad * 2 - gap * (rows - 1)) / rows
    );
    var ox = axis + pad + (w - axis - pad * 2 - (cell * cols + gap * (cols - 1))) / 2;
    var oy = axis + pad + (h - axis - pad * 2 - (cell * rows + gap * (rows - 1))) / 2;
    matGeo[canvas.id] = { ox: ox, oy: oy, cell: cell, gap: gap, rows: rows, cols: cols, kind: kind };

    if (P0.matrixBg) { ctx.fillStyle = P0.matrixBg; ctx.fillRect(0, 0, w, h); }

    if (showAxes) {
      ctx.font = (rows <= 8 ? '9.5px ' : '8px ') + fontMono();
      ctx.fillStyle = P0.axisText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (var ac = 0; ac < cols; ac++) {
        ctx.fillText(String(ac), ox + ac * (cell + gap) + cell / 2, (oy + pad) / 2 - 1);
      }
      for (var ar = 0; ar < rows; ar++) {
        ctx.fillText(String(ar), (ox + pad) / 2 - 1, oy + ar * (cell + gap) + cell / 2);
      }
    }

    var maxV = (kind === 'heat') ? (maxAbsOf(mat) || 1) : 0;
    var showText = cell >= 16;
    var isDiv = !!(sharedMax && sharedMax.mode === 'div');
    var rad = rows <= 8 ? 3 : (rows <= 16 ? 1.5 : 0);

    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var v = mat[r][c];
        var x = ox + c * (cell + gap);
        var y = oy + r * (cell + gap);
        var rgb;
        if (!Number.isFinite(v)) {
          rgb = P0.nonFinite;
        } else if (kind === 'heat' && v === 0) {
          rgb = P0.heatZero;
        } else {
          var t;
          if (v === null) t = 0;
          else if (kind === 'heat') t = clamp(v / (maxV || 1), 0, 1);
          else t = valueT(v, sharedMax);
          rgb = (kind === 'heat') ? heatRGB(Math.pow(t, 0.62)) : valueRGB(t, isDiv);
        }
        ctx.fillStyle = rgba(rgb, 1);
        if (rad > 0) {
          roundRect(ctx, x, y, cell, cell, rad);
          ctx.fill();
          if (P0.matrixGrid) {
            ctx.strokeStyle = P0.matrixGrid;
            ctx.lineWidth = 0.7;
            ctx.stroke();
          }
        } else {
          ctx.fillRect(x, y, cell, cell);
          if (P0.matrixGrid) {
            ctx.strokeStyle = P0.matrixGrid;
            ctx.lineWidth = 0.6;
            ctx.strokeRect(x + 0.3, y + 0.3, cell - 0.6, cell - 0.6);
          }
        }

        if (showText && v !== null) {
          if (kind === 'heat' && !(v > 0)) continue;
          ctx.font = ((kind === 'heat' || rows <= 8) ? 'bold ' : '') + clamp(cell * 0.35, 8, 12).toFixed(1) + 'px ' + fontMono();
          ctx.fillStyle = pickTextColor(rgb);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(shortNum(v, 5), x + cell / 2, y + cell / 2, cell - 3);
        }
      }
    }

    /* 热图：输出空间 affected 的边框 */
    if (kind === 'heat') {
      for (var i = 0; i < lastAff.list.length; i++) {
        var p = lastAff.list[i];
        var px = ox + p[1] * (cell + gap);
        var py = oy + p[0] * (cell + gap);
        ctx.strokeStyle = P0.affCell;
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, cell - 1, cell - 1);
      }
      if (lastAff.bbox && lastAff.type !== 'irregular') {
        var b = lastAff.bbox;
        ctx.strokeStyle = P0.affBox;
        ctx.lineWidth = 1.8;
        ctx.strokeRect(
          ox + b.c0 * (cell + gap) - 1.5,
          oy + b.r0 * (cell + gap) - 1.5,
          (b.c1 - b.c0 + 1) * (cell + gap) - gap + 3,
          (b.r1 - b.r0 + 1) * (cell + gap) - gap + 3
        );
      }
    }

    if (tracedCell) {
      ctx.strokeStyle = P0.tracedMtx;
      ctx.lineWidth = 2;
      ctx.strokeRect(ox + tracedCell.c * (cell + gap), oy + tracedCell.r * (cell + gap), cell, cell);
    }
    if (hoverCell && hoverCell.r < rows && hoverCell.c < cols) {
      ctx.strokeStyle = P0.hover;
      ctx.lineWidth = 1.8;
      ctx.strokeRect(
        ox + hoverCell.c * (cell + gap) + 0.5,
        oy + hoverCell.r * (cell + gap) + 0.5,
        cell - 1, cell - 1
      );
    }
  }

  function renderMatrices() {
    var dat = matrixData();
    var vsc = valueRange(dat.gold, dat.fault);
    errState = computeErrState(dat);

    drawMatrixCanvas($('mtx-golden'), dat.gold, 'value', vsc);
    drawMatrixCanvas($('mtx-faulty'), dat.fault, 'value', vsc);
    drawMatrixCanvas($('mtx-heat'), dat.delta, 'heat', null);

    setTxt('legend-max', errState.maxD > 0 ? fmtSig(errState.maxD, 3) : '0');

    /* 输出完全相等时隐藏热图色标 */
    var scaleEl = $('legend-scale');
    var sepEl = $('legend-sep');
    var affEl = $('legend-affected-item');
    var noteEl = $('legend-note');
    var emptyEl = $('legend-empty');
    if (errState.none) {
      if (scaleEl) scaleEl.hidden = true;
      if (sepEl) sepEl.hidden = true;
      if (affEl) affEl.hidden = true;
      if (noteEl) noteEl.hidden = true;
      if (emptyEl) {
        emptyEl.hidden = false;
        emptyEl.textContent = 'max|ΔC| = 0 · ' + STATUS[lastResult.metrics.status];
      }
    } else {
      if (scaleEl) scaleEl.hidden = errState.maxD === 0;
      if (sepEl) sepEl.hidden = false;
      if (affEl) affEl.hidden = false;
      if (noteEl) noteEl.hidden = false;
      if (emptyEl) emptyEl.hidden = true;
    }

    var cnt = dat.gold ? (dat.gold.length + ' × ' + dat.gold[0].length) : (state.N + ' × ' + state.N);
    setTxt('matrix-count-chip', cnt);
  }

  function matrixHit(cv, ev) {
    var g = matGeo[cv.id];
    if (!g) return null;
    var rect = cv.getBoundingClientRect();
    var x = ev.clientX - rect.left - cv.clientLeft - g.ox;
    var y = ev.clientY - rect.top - cv.clientTop - g.oy;
    var stride = g.cell + g.gap;
    var c = Math.floor(x / stride), r = Math.floor(y / stride);
    if (r < 0 || r >= g.rows || c < 0 || c >= g.cols ||
        x - c * stride > g.cell || y - r * stride > g.cell) return null;
    return { r: r, c: c };
  }

  function selectOutput(hit) {
    tracedCell = hit;
    var panel = $('output-trace');
    if (!panel) return;
    panel.hidden = !hit;
    var body = $('trace-rows');
    body.replaceChildren();
    if (!hit) return;
    var trace = lastResult.traceOutput(hit.r, hit.c);
    setTxt('output-name', 'C[' + hit.r + '][' + hit.c + '] · ' + trace.length + ' 次乘加');
    trace.forEach(function (step) {
      var p = step.pe;
      var row = body.insertRow();
      var jump = document.createElement('button');
      jump.type = 'button';
      jump.textContent = step.cycle;
      jump.setAttribute('aria-label', '跳到第 ' + step.cycle + ' 拍');
      jump.addEventListener('click', function () {
        seekCycle(step.cycle);
        $('array-wrap').scrollIntoView({ block: 'center' });
      });
      row.insertCell().appendChild(jump);
      row.dataset.cycle = step.cycle;
      var label = p.numericError ? '数值变化' : (p.dirty ? '污染但值相同' : '正常');
      if (p.faulted) label = '改写 · ' + label;
      if (p.numericError) row.classList.add('err-step');
      [p.k, '(' + p.r + ',' + p.c + ')', fmtSig(p.a, 6), fmtSig(p.w, 6),
        fmtSig(p.goldenS, 9), fmtSig(p.s, 9), label].forEach(function (v) {
        row.insertCell().textContent = v;
      });
    });
  }

  function bindMatrixHover() {
    var close = $('close-trace');
    if (close) close.addEventListener('click', function () {
      selectOutput(null);
      renderMatrices();
      renderArray();
    });
    ['mtx-golden', 'mtx-faulty', 'mtx-heat'].forEach(function (id) {
      var cv = $(id);
      if (!cv) return;
      cv.addEventListener('click', function (ev) {
        var hit = matrixHit(cv, ev);
        if (!hit) return;
        hideTooltip();
        pausePlayback();
        selectOutput(hit);
        renderTimeline();
        renderArray();
        renderMatrices();
      });
      cv.addEventListener('mousemove', function (ev) {
        hoverCell = matrixHit(cv, ev);
        if (hoverCell) showMatrixTooltip(ev, hoverCell.r, hoverCell.c);
        else hideTooltip();
        scheduleMatrixHoverRender();
      });
      cv.addEventListener('mouseleave', function () {
        hideTooltip();
        hoverCell = null;
        scheduleMatrixHoverRender();
      });
    });
  }

  function scheduleMatrixHoverRender() {
    if (matrixHoverTimer) return;
    matrixHoverTimer = window.setTimeout(function () {
      matrixHoverTimer = null;
      renderMatrices();
    }, 50);
  }

  function showMatrixTooltip(ev, r, c) {
    var dat = matrixData();
    var gv = dat.gold && dat.gold[r] ? dat.gold[r][c] : null;
    var fv = dat.fault && dat.fault[r] ? dat.fault[r][c] : null;
    var dv = dat.delta && dat.delta[r] ? dat.delta[r][c] : null;
    var isAff = !!lastAff.set[r + ',' + c];

    var tt = $('tooltip');
    if (!tt) return;
    tt.innerHTML =
      '<div class="tt-head">C[' + r + '][' + c + '] · 第 ' + (state.N - 1 + r + c) + ' 拍写出</div>' +
      '<div class="tt-row"><span>金标准</span><b>' + fmtSig(gv, 9) + '</b></div>' +
      '<div class="tt-row"><span>故障值</span><b>' + fmtSig(fv, 9) + '</b></div>' +
      '<div class="tt-row' + (isAff ? ' is-affected' : '') + '"><span>|ΔC|</span><b>' + fmtSig(dv, 4) + '</b></div>' +
      '<div class="tt-row"><span>状态</span><b>' + (isAff ? '数值受影响' : '数值未变') + '</b></div>';
    tt.hidden = false;

    var pad = 14;
    var w = tt.offsetWidth || 170;
    var h = tt.offsetHeight || 100;
    var x = ev.clientX + pad;
    var y = ev.clientY + pad;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - pad;
    if (y + h > window.innerHeight - 8) y = ev.clientY - h - pad;
    tt.style.left = Math.max(6, x) + 'px';
    tt.style.top = Math.max(6, y) + 'px';
  }
  function hideTooltip() {
    var tt = $('tooltip');
    if (tt) tt.hidden = true;
  }

  /* =========================================================================
   * §6 Render.Tiling
   * ======================================================================= */
  function renderTiling() {
    var body = $('tiling-body');
    if (body) body.hidden = !state.tiling;
    var btn = $('btn-tiling');
    if (btn) btn.textContent = state.tiling ? '隐藏' : '展开';
    if (!state.tiling) return;

    var canvas = $('tiling-canvas');
    if (!canvas) return;
    var w = canvas.clientWidth || (canvas.parentNode ? canvas.parentNode.clientWidth : 0) || 260;
    var h = w;
    var ctx = ctxFor(canvas, w, h);
    var P = palette();
    ctx.clearRect(0, 0, w, h);
    if (P.matrixBg) { ctx.fillStyle = P.matrixBg; ctx.fillRect(0, 0, w, h); }

    var dat = matrixData();
    if (!dat.delta) {
      ctx.fillStyle = P.emptyText;
      ctx.font = '12px ' + fontSans();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('无数据', w / 2, h / 2);
      return;
    }
    /* 与 |ΔC| 热图保持一致：完全掩蔽时不展示噪声块的"块级重复" */
    if (errState.none) {
      ctx.fillStyle = P.emptyBg;
      ctx.fillRect(0, 0, w, h);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = P.emptyDash;
      ctx.lineWidth = 1;
      ctx.strokeRect(6.5, 6.5, w - 13, h - 13);
      ctx.restore();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = P.emptyLine1;
      ctx.font = '10.5px ' + fontSans();
      ctx.fillText('无数值误差，无块级重复可展示', w / 2, h / 2, w - 20);
      return;
    }

    var N = dat.delta.length;
    var M = N * 2;
    var pad = 3;
    var gap = N <= 8 ? 1.5 : 0.5;
    var cell = (w - pad * 2 - gap * (M - 1)) / M;
    var ox = (w - (cell * M + gap * (M - 1))) / 2;
    var oy = (h - (cell * M + gap * (M - 1))) / 2;
    var maxD = maxAbsOf(dat.delta) || 1;

    for (var br = 0; br < 2; br++) {
      for (var bc = 0; bc < 2; bc++) {
        for (var r = 0; r < N; r++) {
          for (var c = 0; c < N; c++) {
            var v = dat.delta[r][c];
            var t = Math.pow(clamp(v / maxD, 0, 1), 0.62);
            var x = ox + (bc * N + c) * (cell + gap);
            var y = oy + (br * N + r) * (cell + gap);
            ctx.fillStyle = !Number.isFinite(v) ? rgba(P.nonFinite, 1) : (v > 0 ? heatColor(t) : rgba(P.heatZero, 1));
            ctx.fillRect(x, y, cell, cell);
          }
        }
      }
    }

    var midX = ox + N * (cell + gap) - gap / 2;
    var midY = oy + N * (cell + gap) - gap / 2;
    var endX = ox + M * (cell + gap) - gap;
    var endY = oy + M * (cell + gap) - gap;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = P.affCell;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(midX, oy); ctx.lineTo(midX, endY);
    ctx.moveTo(ox, midY); ctx.lineTo(endX, midY);
    ctx.stroke();
    ctx.restore();

    if (cell * N > 56) {
      ctx.font = 'bold 10px ' + fontMono();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var lab = ['B00', 'B01', 'B10', 'B11'], k = 0;
      for (var lr = 0; lr < 2; lr++) {
        for (var lc = 0; lc < 2; lc++) {
          var lx = ox + lc * N * (cell + gap) + 4;
          var ly = oy + lr * N * (cell + gap) + 4;
          ctx.fillStyle = P.tileBadgeBg;
          roundRect(ctx, lx, ly, 28, 16, 4);
          ctx.fill();
          ctx.strokeStyle = P.tileBadgeBorder;
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.fillStyle = P.tileBadgeText;
          ctx.fillText(lab[k++], lx + 14, ly + 8.5);
        }
      }
    }
  }

  /* =========================================================================
   * §7 Render.Cards
   * ======================================================================= */
  var STATUS = {
    disabled: '故障已关闭', missed: '未命中有效窗口', register_masked: '寄存器位掩蔽',
    output_masked: '输出数值未变', propagated: '输出数值已改变'
  };

  function renderMetrics() {
    if (!lastResult) return;
    var m = lastResult.metrics, mv = metricsView(), first = m.firstChange;
    var windowInfo = lastResult.faultWindow;
    var duration = windowInfo.start + '–' + windowInfo.end;
    setTxt('seed-chip', state.values ? '自定义矩阵' : 'seed ' + lastResult.usedSeed);
    setTxt('m-ppe', fmtInt(m.p_pe));
    setTxt('m-pout', fmtInt(m.p_out));
    setTxt('pe-region', lastResult.affectedPEs.text);
    setTxt('out-region', lastResult.affected.text);
    setTxt('m-pmac', fmtInt(m.p_mac));
    setTxt('mac-upper', '容量上界 ' + m.p_mac_potential);
    setTxt('m-numeric', fmtInt(m.p_mac_numeric));
    setTxt('m-rate', fmtSig(m.outputRate * 100, 4) + '%');
    setTxt('m-cnorm', fmtSig(m.Cnorm * 100, 4) + '%');
    setTxt('m-M', fmtSig(m.M, 4));
    setTxt('m-R', m.writes ? fmtSig(m.R, 4) : '—');
    setTxt('m-S', fmtSig(mv.S, 4));
    setTxt('m-Shat', fmtSig(mv.Shat, 4));
    setTxt('m-relerr', fmtSig(m.relErr, 4));
    setTxt('m-maxerr', fmtSig(m.maxAbsErr, 4));

    var banner = $('mask-banner');
    if (banner) banner.hidden = m.status === 'propagated';
    setTxt('mask-title', STATUS[m.status]);
    var reasons = {
      missed: '第 ' + lastResult.config.fault.cycle + ' 拍没有有效计算。请在 ' + duration + ' 拍内注入。',
      register_masked: m.writes + ' 次有效注入中，目标位始终等于固定值。',
      output_masked: '寄存器发生了改写，最终输出与金标准相同。可逐拍查看乘零、舍入或抵消的影响。'
    };
    setTxt('mask-detail', reasons[m.status] || '');
    setTxt('trace-title', 'PE(' + state.m + ',' + state.n + ') · ' + state.register + ' · bit ' + state.bit);
    setTxt('trace-cycle', first ? '首次改写 ' + first.cycle + ' 拍' : '有效拍 ' + duration);
    setTxt('trace-value', first ? fmtSig(first.before, 9) + ' → ' + fmtSig(first.after, 9) : '');
    setTxt('trace-bits', first ? '0x' + first.beforeBits.toString(16).padStart(8, '0') +
      ' → 0x' + first.afterBits.toString(16).padStart(8, '0') : '');
    setTxt('trace-count', '有效注入 ' + m.writes + ' 次 · 实际改写 ' + m.changedWrites + ' 次');
    var jump = $('btn-injection');
    if (jump) jump.hidden = !first;
    var exceptional = $('nonfinite-note');
    if (exceptional) {
      exceptional.classList.toggle('warn', !!(m.goldenNonFinite || m.nonFiniteRate));
      exceptional.textContent = 'NaN ' + m.nanCount + ' · Inf ' + m.infCount +
        ' · 非有限值占比 ' + fmtSig(m.nonFiniteRate * 100, 4) + '%' +
        (m.goldenNonFinite ? '。金标准含非有限值，无法计算相对误差。' : '');
    }
    setTxt('metric-note', '全程 ' + m.p_mac + ' 次污染中，' + m.p_mac_numeric +
      ' 次部分和与金标准不同。最终 ' + m.p_out + ' / ' + (state.N * state.N) + ' 个输出发生变化。');
    setTxt('metric-note2', '污染占比按全部 ' + state.N * state.N * state.N + ' 次 MAC 计算。点击输出矩阵可追踪单个元素。');
    setTxt('legacy-note', m.legacy ? '旧版范围公式对照 · S ' +
      fmtSig(m.M * (1 + state.lambda * m.legacy.Cnorm), 4) + ' · Ŝ ' +
      fmtSig(m.R * m.M * (1 + state.lambda * m.legacy.Cnorm), 4) : '');
  }

  /* =========================================================================
   * §8 Controls
   * ======================================================================= */
  function setEngineStatus(kind, text) {
    var el = $('engine-status');
    if (!el) return;
    el.classList.remove('loading', 'bad', 'ok');
    if (kind === 'loading') el.classList.add('loading');
    else if (kind === 'bad') el.classList.add('bad');
    else el.classList.add('ok');
    setTxt('engine-text', text);
  }

  function bootOverlay(show, text, isErr) {
    var el = $('array-boot');
    if (!el) return;
    if (!show) { el.hidden = true; return; }
    el.hidden = false;
    if (text) el.textContent = text;
    if (isErr) el.classList.add('error'); else el.classList.remove('error');
  }

  function bitFieldOf(bit) {
    var M = getModel();
    var bf = (M && typeof M.bitField === 'function') ? M.bitField() : null;
    if (!bf || typeof bf !== 'object') bf = DEFAULT_BIT_FIELD;
    var fields = [
      { cls: 'sign', name: '符号位 sign', pair: bf.sign },
      { cls: 'exponent', name: '指数位 exponent', pair: bf.exponent },
      { cls: 'mantissa', name: '尾数位 mantissa', pair: bf.mantissa }
    ];
    for (var i = 0; i < fields.length; i++) {
      var pair = fields[i].pair;
      if (!Array.isArray(pair) || pair.length < 2) continue;
      var lo = Math.min(pair[0], pair[1]);
      var hi = Math.max(pair[0], pair[1]);
      if (bit >= lo && bit <= hi) {
        return {
          cls: fields[i].cls,
          name: fields[i].name,
          range: (lo === hi) ? ('bit ' + lo) : ('bit ' + hi + '..' + lo)
        };
      }
    }
    return { cls: 'mantissa', name: '尾数位 mantissa', range: '—' };
  }

  function syncControlsFromState() {
    all('[data-df]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-df') === state.dataflow);
    });
    all('[data-reg]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-reg') === state.register);
    });
    all('[data-dir]').forEach(function (b) {
      b.classList.toggle('active', Number(b.getAttribute('data-dir')) === state.dir);
    });
    all('[data-mode]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-mode') === state.mode);
    });

    all('.seg-btn').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.classList.contains('active')));
    });
    setTxt('df-desc', DATAFLOW_DESC[state.dataflow] || '');
    setTxt('reg-desc', REGISTER_DESC[state.register] || '');
    setTxt('fault-pos', 'PE(' + state.m + ',' + state.n + ')');
    setTxt('array-axes', AXES_NOTE[state.dataflow] || '');
    setTxt('mtx-coord', MTX_COORD[state.dataflow] || 'C[r][c]');
    setTxt('mtx-hint', MTX_HINT[state.dataflow] || '');

    var br = $('bit-range');
    if (br && Number(br.value) !== state.bit) br.value = String(state.bit);
    var bn = $('bit-num');
    if (bn && Number(bn.value) !== state.bit) bn.value = String(state.bit);
    setTxt('bit-val', String(state.bit));
    var bf = bitFieldOf(state.bit);
    var bfe = $('bit-field');
    if (bfe) {
      bfe.className = 'field-tag ' + bf.cls;
      if (bfe.textContent !== bf.name) bfe.textContent = bf.name;
    }
    setTxt('bit-range-txt', bf.range);

    if ($('enable-fault')) $('enable-fault').checked = state.enabled;
    setTxt('seed-hint', state.values ? '已使用自定义矩阵。点击还原可切回种子 37。' : '种子 37 生成全正数据，其他种子随机分配正负号。');
    var timed = state.mode !== 'permanent';
    var resident = (state.dataflow === 'WS' && state.register === 'weight') ||
      (state.dataflow === 'IS' && state.register === 'input');
    var feedback = state.dataflow === 'OS' && state.register === 'psum';
    var description = '每个有效拍都将目标位固定为指定值。';
    if (state.mode === 'transient') description = '只在指定拍固定目标位。' +
      (resident ? '下一拍重新读取原值。' : '');
    if (state.mode === 'seu') description = '在指定拍翻转一次目标位，方向由原值决定。' +
      (resident ? '驻留值保持到本次计算结束。' : '');
    if (timed && feedback) description += '累加器继续使用改写后的部分和。';
    if (timed && !resident && !feedback) description += '改写后的数据继续向下游传递。';
    setTxt('mode-desc', description);
    var dir = $('dir-wrap');
    if (dir) dir.hidden = state.mode === 'seu';
    var cw = $('cycle-wrap');
    if (cw) cw.hidden = !timed;
    var lo = state.m + state.n;
    setTxt('window-hint', '有效 ' + lo + '–' + (lo + state.N - 1));
    var ci = $('cycle-input');
    if (ci) {
      ci.max = String(3 * state.N - 3);
      ci.value = String(faultCycleValue());
    }
    var seedInput = $('seed-input');
    if (seedInput) seedInput.value = String(state.seed);

    var selN = $('sel-N');
    if (selN && Number(selN.value) !== state.N) {
      if (!selN.querySelector('option[value="' + state.N + '"]')) {
        selN.add(new Option(state.N + ' × ' + state.N, String(state.N)));
      }
      selN.value = String(state.N);
    }
    setTxt('k-chip', 'K = ' + state.N);

    var lr = $('lambda-range');
    if (lr && Number(lr.value) !== state.lambda) lr.value = String(state.lambda);
    setTxt('lambda-val', fmtFixed(state.lambda, 2, '0.80'));

    var sr = $('speed-range');
    if (sr && Number(sr.value) !== state.speed) sr.value = String(state.speed);
    setTxt('speed-val', Math.round(state.speed) + 'ms');

    updatePlayBtn();
  }

  function applyDataflow(df) {
    var d = String(df || '').toUpperCase();
    if (modelList('DATAFLOWS', DATAFLOWS).indexOf(d) >= 0) state.dataflow = d;
    return state.dataflow;
  }
  function applyRegister(reg) {
    var rg = String(reg || '').toLowerCase();
    if (modelList('REGISTERS', REGISTERS).indexOf(rg) >= 0) state.register = rg;
    return state.register;
  }

  function setDataflow(df) {
    applyDataflow(df);
    syncControlsFromState();
    return recompute({});
  }
  function setFault(m, n) {
    var mm = Math.round(Number(m)), nn = Math.round(Number(n));
    if (!isFinite(mm) || !isFinite(nn)) return null;
    state.m = clamp(mm, 0, state.N - 1);
    state.n = clamp(nn, 0, state.N - 1);
    ensureFaultCycleInWindow();
    syncControlsFromState();
    return recompute({});
  }

  function fillMatrixInput() {
    var input = $('matrix-input');
    if (!input || !lastResult) return;
    function rows(matrix) {
      return matrix.map(function (row) {
        return '    [' + row.map(function (v) { return Object.is(v, -0) ? '-0' : fmtSig(v, 9); }).join(', ') + ']';
      }).join(',\n');
    }
    var data = lastResult.inputs;
    input.value = '{\n  "A": [\n' + rows(data.A) + '\n  ],\n  "B": [\n' + rows(data.B) + '\n  ]\n}';
    setTxt('matrix-message', '');
  }

  function useSeed(seed) {
    state.seed = seed;
    state.values = null;
    recompute({});
    fillMatrixInput();
  }

  function bindMatrixInput() {
    var details = $('custom-data');
    if (!details) return;
    details.addEventListener('toggle', function () {
      if (details.open && !$('matrix-input').value) fillMatrixInput();
    });
    $('load-values').addEventListener('click', fillMatrixInput);
    $('apply-values').addEventListener('click', function () {
      try {
        var values = JSON.parse($('matrix-input').value);
        if (!values) throw new Error('请输入包含 A、B 的 JSON 对象');
        state.values = getModel().normalizeValues(values, state.N);
      } catch (e) {
        setTxt('matrix-message', '未应用 · ' + e.message);
        return;
      }
      recompute({});
      setTxt('matrix-message', '已应用自定义矩阵，按 FP32 精度计算。');
    });
  }

  function bindControls() {
    bindMatrixInput();
    var enabled = $('enable-fault');
    if (enabled) enabled.addEventListener('change', function () {
      state.enabled = enabled.checked;
      recompute({});
    });
    all('[data-df]').forEach(function (b) {
      b.addEventListener('click', function () { setDataflow(b.getAttribute('data-df')); });
    });
    all('[data-reg]').forEach(function (b) {
      b.addEventListener('click', function () {
        applyRegister(b.getAttribute('data-reg'));
        syncControlsFromState();
        recompute({});
      });
    });
    all('[data-dir]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.dir = Number(b.getAttribute('data-dir')) === 1 ? 1 : 0;
        syncControlsFromState();
        recompute({});
      });
    });
    all('[data-mode]').forEach(function (b) {
      b.addEventListener('click', function () {
        var mode = b.getAttribute('data-mode');
        if (MODES.indexOf(mode) < 0) return;
        state.mode = mode;
        ensureFaultCycleInWindow();
        syncControlsFromState();
        recompute({});
      });
    });

    /* bit：滑块与数字框共用同一落点，值未变则不重复仿真 */
    function applyBit(v) {
      var raw = String(v === null || v === undefined ? '' : v).trim();
      if (raw === '') return;                 /* 输入框被清空时不动 */
      var b = Math.round(Number(raw));
      if (!isFinite(b)) b = state.bit;
      b = clamp(b, 0, 31);
      if (b === state.bit) { syncControlsFromState(); return; }
      state.bit = b;
      syncControlsFromState();
      recompute({});
    }
    var br = $('bit-range');
    if (br) {
      br.addEventListener('input', function () { applyBit(br.value); });
      br.addEventListener('change', function () { applyBit(br.value); });
    }
    var bn = $('bit-num');
    if (bn) {
      bn.addEventListener('input', function () { applyBit(bn.value); });
      bn.addEventListener('change', function () { applyBit(bn.value); });
    }

    var ci = $('cycle-input');
    if (ci) {
      ci.addEventListener('change', function () {
        var v = Math.round(Number(ci.value));
        if (!ci.value || !isFinite(v)) v = defaultFaultCycle();
        state.faultCycle = v;
        syncControlsFromState();
        recompute({});
      });
    }

    var selN = $('sel-N');
    if (selN) {
      selN.addEventListener('change', function () {
        var v = Math.round(Number(selN.value));
        if (!isFinite(v) || v <= 0) return;
        state.N = v;
        state.values = null;
        state.m = clamp(state.m, 0, v - 1);
        state.n = clamp(state.n, 0, v - 1);
        ensureFaultCycleInWindow();
        syncControlsFromState();
        recompute({});
        fillMatrixInput();
      });
    }

    /* λ：只重算指标显示，不重跑仿真（λ 不改变 C，只改变 S / Ŝ） */
    var lr = $('lambda-range');
    if (lr) {
      lr.addEventListener('input', function () {
        state.lambda = clamp(Number(lr.value) || 0, 0, 2);
        setTxt('lambda-val', fmtFixed(state.lambda, 2, '0.80'));
        renderMetrics();
        updateHookSummary();
      });
      lr.addEventListener('change', function () {
        /* 松手后按契约重跑一次，把 lambda 传给 simulate 保持一致性 */
        if (lastResult) recompute({ cycleTo: 'keep' });
      });
    }

    var bp = $('btn-play');
    if (bp) bp.addEventListener('click', function () { if (state.playing) pausePlayback(); else startPlayback(); });
    var prev = $('btn-prev');
    if (prev) prev.addEventListener('click', prevCycle);
    var bs = $('btn-step');
    if (bs) bs.addEventListener('click', function () { nextCycle(); });
    var brs = $('btn-reset');
    if (brs) {
      brs.addEventListener('click', function () {
        pausePlayback();
        state.cycle = 0;
        renderArray();
        renderTimeline();
        updateHookSummary();
      });
    }
    var sr = $('speed-range');
    if (sr) {
      sr.addEventListener('input', function () {
        state.speed = clamp(Number(sr.value) || 320, 60, 900);
        setTxt('speed-val', Math.round(state.speed) + 'ms');
      });
    }
    var jump = $('btn-injection');
    if (jump) jump.addEventListener('click', function () {
      var first = lastResult && lastResult.metrics.firstChange;
      if (first) seekCycle(first.cycle);
    });
    var seedInput = $('seed-input');
    if (seedInput) seedInput.addEventListener('change', function () {
      useSeed(seedInput.value ? clamp(Math.round(Number(seedInput.value)), 0, 4294967295) : 37);
    });
    var resetSeed = $('btn-seed-reset');
    if (resetSeed) resetSeed.addEventListener('click', function () {
      useSeed(37);
    });
    var bd = $('btn-data');
    if (bd) {
      bd.addEventListener('click', function () {
        useSeed(Math.floor(Math.random() * 1000000000) + 1);
      });
    }
    var bt = $('btn-tiling');
    if (bt) {
      bt.addEventListener('click', function () {
        state.tiling = !state.tiling;
        renderTiling();
      });
    }

    var cv = $('array-canvas');
    if (cv) {
      cv.addEventListener('mousemove', function (ev) {
        var rect = cv.getBoundingClientRect();
        var hit = arrayHit(ev.clientX - rect.left, ev.clientY - rect.top);
        var changed = (hit ? (hit.r + ',' + hit.c) : '') !== (hoverPE ? (hoverPE.r + ',' + hoverPE.c) : '');
        hoverPE = hit;
        if (changed) scheduleArrayRender();
      });
      cv.addEventListener('mouseleave', function () {
        hoverPE = null;
        var read = $('array-hover');
        if (read) read.textContent = '悬停查看 PE 坐标，点击设为故障点';
        scheduleArrayRender();
      });
      cv.addEventListener('click', function (ev) {
        var rect = cv.getBoundingClientRect();
        var hit = arrayHit(ev.clientX - rect.left, ev.clientY - rect.top);
        if (hit) setFault(hit.r, hit.c);
      });
    }

    var tl = $('timeline');
    if (tl) {
      tl.addEventListener('keydown', function (ev) {
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') nextCycle();
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') prevCycle();
        else if (ev.key === 'Home') seekCycle(0);
        else if (ev.key === 'End') seekCycle(totalCycleCount() - 1);
        else return;
        ev.preventDefault();
      });
      tl.addEventListener('click', function (ev) {
        var rect = tl.getBoundingClientRect();
        var ratio = clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        seekCycle(Math.round(ratio * (totalCycleCount() - 1)));
      });
    }

    bindMatrixHover();
  }

  /* =========================================================================
   * §9 Animation
   * ======================================================================= */
  function updatePlayBtn() {
    var b = $('btn-play');
    if (!b) return;
    b.textContent = state.playing ? '暂停' : '播放';
    if (state.playing) b.classList.add('playing');
    else b.classList.remove('playing');
  }
  function clearPlayTimer() {
    if (playTimer) { window.clearTimeout(playTimer); playTimer = null; }
  }
  function pausePlayback() {
    state.playing = false;
    clearPlayTimer();
    updatePlayBtn();
  }
  function tickPlayback() {
    clearPlayTimer();
    if (!state.playing) return;
    var last = Math.max(0, totalCycleCount() - 1);
    if (state.cycle >= last) { pausePlayback(); return; }
    playTimer = window.setTimeout(function () {
      if (!state.playing) return;
      state.cycle = Math.min(state.cycle + 1, Math.max(0, totalCycleCount() - 1));
      renderArray();
      renderTimeline();
      updateHookSummary();
      if (state.cycle >= totalCycleCount() - 1) { pausePlayback(); return; }
      tickPlayback();
    }, state.speed);
  }
  function startPlayback() {
    if (!lastResult || state.playing) return;
    if (state.cycle >= totalCycleCount() - 1) state.cycle = 0;
    state.playing = true;
    updatePlayBtn();
    renderArray();
    renderTimeline();
    updateHookSummary();
    tickPlayback();
  }
  function seekCycle(t) {
    pausePlayback();
    state.cycle = clamp(Math.round(t), 0, Math.max(0, totalCycleCount() - 1));
    renderArray();
    renderTimeline();
    updateHookSummary();
  }
  function nextCycle() {
    if (!lastResult) return 0;
    pausePlayback();
    state.cycle = Math.min(state.cycle + 1, Math.max(0, totalCycleCount() - 1));
    renderArray();
    renderTimeline();
    updateHookSummary();
    return state.cycle;
  }
  function prevCycle() {
    if (!lastResult) return 0;
    pausePlayback();
    state.cycle = Math.max(state.cycle - 1, 0);
    renderArray();
    renderTimeline();
    updateHookSummary();
    return state.cycle;
  }

  function startPulseLoop() {
    var lastTick = 0;
    function loop(ts) {
      if (ts - lastTick > 420) {
        lastTick = ts;
        pulseOn = pulseOn ? 0 : 1;
        if (lastResult) renderArray();
      }
      window.requestAnimationFrame(loop);
    }
    window.requestAnimationFrame(loop);
  }

  /* =========================================================================
   * §10 Hooks
   * ======================================================================= */
  function updateHookSummary() {
    if (!window.__SA_APP) return;
    if (!lastResult) { state.summary = null; return; }
    var mv = metricsView();
    state.summary = {
      p_pe: mv.ppe,
      p_out: mv.pout,
      p_numeric: mv.pnum,
      p_mac: mv.pmac,
      p_mac_numeric: lastResult.metrics.p_mac_numeric,
      p_mac_potential: lastResult.metrics.p_mac_potential,
      nanCount: lastResult.metrics.nanCount,
      infCount: lastResult.metrics.infCount,
      status: lastResult.metrics.status,
      path_p_pe: mv.pathPpe,
      Cnorm: mv.Cnorm,
      M: mv.M,
      R: mv.R,
      S: mv.S,
      Shat: mv.Shat,
      relErr: mv.relErr,
      maxAbsErr: mv.maxAbsErr,
      lambda: mv.lambda,
      masked: mv.masked,
      usedSeed: num(lastResult.usedSeed),
      affectedType: (lastResult.affected && lastResult.affected.type) || null,
      affectedPEType: (lastResult.affectedPEs && lastResult.affectedPEs.type) || null,
      totalCycles: totalCycleCount(),
      cycle: state.cycle,
      cyclesRecorded: state.cyclesRecorded,
      simMs: state.simMs
    };
  }

  function run(config) {
    var cfg = (config && typeof config === 'object') ? config : {};
    if (typeof config === 'string') cfg = { dataflow: config };
    var f = (cfg.fault && typeof cfg.fault === 'object') ? cfg.fault : {};

    function pick(k) {
      if (cfg[k] !== undefined && cfg[k] !== null) return cfg[k];
      if (f[k] !== undefined && f[k] !== null) return f[k];
      return undefined;
    }

    // 先验证传入的数据，避免更新部分控件后才因矩阵无效而中断。
    var requestedN = Math.round(Number(pick('N')));
    var nForValues = isFinite(requestedN) && requestedN > 0 ? Math.min(requestedN, 64) : state.N;
    var custom = cfg.values === undefined ? undefined : getModel().normalizeValues(cfg.values, nForValues);
    var v;
    v = pick('enabled'); if (v !== undefined) state.enabled = v !== false;
    v = pick('dataflow'); if (v !== undefined) applyDataflow(v);
    v = pick('register'); if (v !== undefined) applyRegister(v);
    if (nForValues !== state.N) {
      state.values = null;
      state.N = nForValues;
      state.m = clamp(state.m, 0, state.N - 1);
      state.n = clamp(state.n, 0, state.N - 1);
    }
    v = pick('m');
    if (v !== undefined && isFinite(Number(v))) state.m = clamp(Math.round(Number(v)), 0, state.N - 1);
    v = pick('n');
    if (v !== undefined && isFinite(Number(v))) state.n = clamp(Math.round(Number(v)), 0, state.N - 1);
    v = pick('bit');
    if (v !== undefined && isFinite(Number(v))) state.bit = clamp(Math.round(Number(v)), 0, 31);
    v = pick('dir');
    if (v !== undefined) state.dir = (Number(v) === 0) ? 0 : 1;
    v = pick('mode');
    if (v !== undefined) {
      var mo = String(v).toLowerCase();
      if (MODES.indexOf(mo) >= 0) state.mode = mo;
    }
    v = pick('cycle');
    if (v !== undefined && isFinite(Number(v))) state.faultCycle = Math.round(Number(v));
    else ensureFaultCycleInWindow();
    v = pick('lambda');
    if (v !== undefined && isFinite(Number(v))) state.lambda = clamp(Number(v), 0, 2);
    v = pick('seed');
    if (v !== undefined && isFinite(Number(v))) {
      state.seed = Math.round(Number(v)) >>> 0;
      state.values = null;
    }
    if (custom !== undefined) state.values = custom;

    syncControlsFromState();
    var res = recompute({});
    fillMatrixInput();
    updateHookSummary();
    return res;
  }

  function getLastResult() { return lastResult; }

  var APP = {
    ready: false,
    state: state,
    errors: errors,
    run: run,
    setFault: setFault,
    setDataflow: setDataflow,
    nextCycle: nextCycle,
    prevCycle: prevCycle,
    getLastResult: getLastResult,
    /* 非契约扩展，便于联调 */
    play: startPlayback,
    pause: pausePlayback,
    seek: seekCycle,
    recompute: recompute,
    render: function () { renderAll(); },
    setTheme: applyTheme,
    engine: engine
  };
  window.__SA_APP = APP;

  /* =========================================================================
   * §11 Error 捕获 / Boot
   * ======================================================================= */
  function pushError(msg) {
    var text = String(msg === null || msg === undefined ? '未知错误' : msg);
    errors.push(text);
    if (errors.length > 50) errors.splice(0, errors.length - 50);
    var banner = $('err-banner');
    var t = $('err-text');
    if (banner && t) {
      t.textContent = text;
      banner.title = text;
      banner.hidden = false;
    }
  }
  APP.pushError = pushError;

  window.addEventListener('error', function (e) {
    /* 资源加载失败（如 model.js 缺失）由引擎轮询统一报告，避免重复入队 */
    if (e && e.target && e.target !== window && e.target.tagName) return;
    var msg = 'JS 运行时错误: ' + ((e && e.message) ? e.message : 'unknown');
    if (e && e.filename) msg += ' @' + String(e.filename).split('/').pop() + ':' + (e.lineno || 0);
    pushError(msg);
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    pushError('未处理的 Promise 拒绝: ' + (r && r.message ? r.message : String(r)));
  });

  function renderAll() {
    renderArray();
    renderTimeline();
    renderMatrices();
    renderMetrics();
    renderTiling();
    updateHookSummary();
  }

  function boot() {
    initTheme();
    bindControls();
    syncControlsFromState();
    renderAll();               /* 先画占位，保证绝不白屏 */
    setEngineStatus('loading', '正在加载仿真引擎…');
    bootOverlay(true, '正在初始化仿真引擎…', false);
    startPulseLoop();
    pollEngine();
  }

  function pollEngine() {
    var tries = 0;
    function attempt() {
      if (simEngine()) {
        var M = getModel();
        engine.ok = true;
        engine.version = M.VERSION ? String(M.VERSION) : '—';
        state.engineReady = true;
        setEngineStatus('ok', 'SA.Model ' + engine.version);
        bootOverlay(false);
        var res = recompute({});
        APP.ready = !!res;
        if (!res) bootOverlay(true, '仿真引擎已加载，但首次仿真失败，请查看顶部错误横幅。', true);
        return;
      }
      if (tries >= 30) {        /* 3 秒 = 100ms × 30 */
        engine.ok = false;
        setEngineStatus('bad', '仿真引擎未加载');
        bootOverlay(true, '仿真引擎未加载：js/model.js 缺失或存在语法错误。控件可用，但无法仿真。', true);
        pushError('仿真引擎未加载：window.SA.Model 在 3 秒内未就绪（请确认 js/model.js 存在且无语法错误）。');
        APP.ready = false;
        return;
      }
      tries++;
      window.setTimeout(attempt, 100);
    }
    attempt();
  }

  window.addEventListener('resize', function () {
    window.clearTimeout(APP._rz);
    APP._rz = window.setTimeout(function () {
      renderArray();
      renderMatrices();
      renderTiling();
    }, 120);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
