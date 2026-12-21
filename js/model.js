/* ============================================================================
 * 脉动阵列故障传播模拟器 · v3
 * 纯浏览器端，无依赖。入口为 window.SA.Model.simulate。
 *
 * 一个 tile = 一次 N×N×N 方阵乘，K ≡ N，总周期 3N-2。
 *
 *   WS（weight stationary）：PE(r,c) 驻留 B[r][c]；
 *       输入按行 skew：A[t][r] 在 cycle t+r 进入 row r 左边界，每拍右移一格；
 *       psum 自上而下：s = psum(上一行, 上一拍) + A[t][r]·B[r][c]，其中 t = τ-r-c；
 *       底行 r=N-1 在 cycle τ 写出 C[t][c]，t = τ-(N-1)-c。
 *
 *   IS（input stationary）= WS 的转置：PE(r,c) 驻留 A[r][c]；
 *       权重按列 skew：B[c][t] 在 cycle t+c 进入 column c 顶部，每拍下移一格；
 *       psum 自左向右：s = psum(左邻, 上一拍) + A[r][c]·B[c][t]，t = τ-r-c；
 *       右边界 c=N-1 在 cycle τ 写出 C[r][t]，t = τ-r-(N-1)。
 *
 *   OS（output stationary）：psum 驻留；A[r][k] 沿行右流、B[k][c] 沿列下流，
 *       在 τ = k+r+c 对齐，本地累加，k=N-1 时写出 C[r][c]。
 *
 * 每个 PE 仅在 0 <= τ-r-c < N 时执行 MAC。输入和权重先注入再使用、转发，
 * psum 在 MAC 后注入再写回。dirty 跟踪数据依赖，numericError 单独比较部分和。
 * permanent 每个有效拍固定一位，transient 只在一拍固定一位，seu 翻转一次。
 * 驻留 A/B 遇到 SEU 时保持到 tile 结束，OS 的 psum 始终通过反馈传递。
 * ==========================================================================*/
(function (global) {
  'use strict';

  /* ==================================================================== *
   * 0. 常量
   * ==================================================================== */
  var VERSION = '3.0';
  var DATAFLOWS = Object.freeze(['WS', 'OS', 'IS']);
  var REGISTERS = Object.freeze(['input', 'weight', 'psum']);
  var DEFAULT_LAMBDA = 0.8;
  var MODES = Object.freeze(['permanent', 'transient', 'seu']);
  var MAX_LOG = 200;

  var REGION_TEXT = {
    rect: '矩形',
    row: '行',
    column: '列',
    cell: '单点',
    none: '无',
    irregular: '不规则区域'
  };

  // fp32 位视图（复用同一块内存）
  var F32 = new Float32Array(1);
  var U32 = new Uint32Array(F32.buffer);

  /* ==================================================================== *
   * 1. 基础工具
   * ==================================================================== */
  function clampInt(value, fallback, min, max) {
    var n = Number(value);
    if (!Number.isFinite(n)) n = fallback;
    n = Math.round(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function clampNumber(value, fallback, min, max) {
    var n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function makeZero2D(n) {
    var m = new Array(n);
    for (var i = 0; i < n; i++) {
      var row = new Array(n);
      for (var j = 0; j < n; j++) row[j] = 0;
      m[i] = row;
    }
    return m;
  }

  function fmt(x) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return String(x);
    if (Object.is(x, -0)) return '-0';
    return String(Number(x.toPrecision(9)));
  }

  function pushLog(log, t, text) {
    if (log.length >= MAX_LOG) return;
    log.push({ t: t, text: text });
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), 1 | t);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ==================================================================== *
   * 2. fp32 位操作
   * ==================================================================== */
  function bitField() {
    return { sign: [31, 31], exponent: [30, 23], mantissa: [22, 0] };
  }

  function fp32Bits(x) {
    F32[0] = x;
    return U32[0];
  }

  function fromBits(u) {
    U32[0] = u;
    return F32[0];
  }

  function applyStuckAt(x, bit, dir) {
    var mask = 1 << clampInt(bit, 0, 0, 31);
    var u = fp32Bits(x);
    return fromBits(Number(dir) ? (u | mask) : (u & ~mask));
  }

  // 寄存器按位比较，输出按数值比较。±0 数值相等，两个 NaN 视作同类异常。
  function sameValue(a, b) {
    return a === b || (Number.isNaN(a) && Number.isNaN(b));
  }

  /* ==================================================================== *
   * 3. 数据生成（确定性）
   * ==================================================================== */
  // seed 37 保留全正演示数据，其他种子生成混合符号。部分和的位值随数据与 N 变化。
  var MAG_RANGES = [
    [0.090, 0.120]
  ];

  function generateAB(N, seed) {
    var rnd = mulberry32(seed);
    var mixedSign = (seed !== 37);
    var A = new Array(N), B = new Array(N);
    var r, k, c, mag, v, w, sgn;
    mag = MAG_RANGES[0];
    for (r = 0; r < N; r++) {
      A[r] = new Array(N);
      for (k = 0; k < N; k++) {
        v = mag[0] + rnd() * (mag[1] - mag[0]);
        if (mixedSign) { sgn = rnd() < 0.5 ? -1 : 1; v = sgn * v; }
        A[r][k] = Math.fround(v);
      }
    }
    for (k = 0; k < N; k++) {
      B[k] = new Array(N);
      for (c = 0; c < N; c++) {
        w = mag[0] + rnd() * (mag[1] - mag[0]);
        if (mixedSign) { sgn = rnd() < 0.5 ? -1 : 1; w = sgn * w; }
        B[k][c] = Math.fround(w);
      }
    }
    return { A: A, B: B };
  }

  function normalizeValues(values, N) {
    if (values == null) return null;
    function matrix(name) {
      var src = values[name];
      if (!Array.isArray(src) || src.length !== N) throw new RangeError(name + ' 必须有 ' + N + ' 行');
      var result = makeZero2D(N);
      for (var r = 0; r < N; r++) {
        if (!src[r] || src[r].length !== N) throw new RangeError(name + '[' + r + '] 必须有 ' + N + ' 列');
        for (var c = 0; c < N; c++) {
          var v = src[r][c];
          if (!Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
            throw new TypeError(name + '[' + r + '][' + c + '] 必须是有限的 FP32 数值');
          }
          result[r][c] = Math.fround(v);
        }
      }
      return result;
    }
    return { A: matrix('A'), B: matrix('B') };
  }

  /* ==================================================================== *
   * 4. 区域几何
   * ==================================================================== */
  function classifyCells(cells) {
    var len = cells.length;
    if (len === 0) return 'none';
    var r0 = Infinity, r1 = -Infinity, c0 = Infinity, c1 = -Infinity, i;
    for (i = 0; i < len; i++) {
      if (cells[i][0] < r0) r0 = cells[i][0];
      if (cells[i][0] > r1) r1 = cells[i][0];
      if (cells[i][1] < c0) c0 = cells[i][1];
      if (cells[i][1] > c1) c1 = cells[i][1];
    }
    if (len === 1) return 'cell';
    if ((r1 - r0 + 1) * (c1 - c0 + 1) !== len) return 'irregular';
    if (r0 === r1) return 'row';
    if (c0 === c1) return 'column';
    return 'rect';
  }

  // 依据实际集合给出中文描述（区分"整列/列段"、"右侧整块/右下矩形"）
  function describeRegion(cells, N) {
    var type = classifyCells(cells);
    if (type === 'none') return REGION_TEXT.none;
    if (type === 'cell' || type === 'irregular') return REGION_TEXT[type];
    var r0 = Infinity, r1 = -Infinity, c0 = Infinity, c1 = -Infinity, i;
    for (i = 0; i < cells.length; i++) {
      if (cells[i][0] < r0) r0 = cells[i][0];
      if (cells[i][0] > r1) r1 = cells[i][0];
      if (cells[i][1] < c0) c0 = cells[i][1];
      if (cells[i][1] > c1) c1 = cells[i][1];
    }
    if (type === 'row') return cells.length === N ? '整行' : '行段';
    if (type === 'column') return cells.length === N ? '整列' : '列段';
    if (cells.length === N * N) return '全阵列';
    if (r1 === N - 1 && c1 === N - 1) {
      if (r0 === 0) return '右侧整块（全高）';
      if (c0 === 0) return '下侧整块';
      return '右下矩形';
    }
    return REGION_TEXT.rect;
  }

  /* ==================================================================== *
   * 5. 故障配置
   * ==================================================================== */
  function normalizeFault(raw, N) {
    var f = (raw && typeof raw === 'object') ? raw : {};
    var enabled = !!raw && f.enabled !== false;
    var m = clampInt(f.m, 2, 0, N - 1);
    var n = clampInt(f.n, 3, 0, N - 1);
    var register = REGISTERS.indexOf(f.register) >= 0 ? f.register : 'input';
    var bit = clampInt(f.bit, 25, 0, 31);
    var dir = Number(f.dir) === 0 ? 0 : 1;
    var mode = MODES.indexOf(f.mode) >= 0 ? f.mode : 'permanent';
    var cycle = null;
    if (mode !== 'permanent') {
      // 明确指定的窗口外周期保留为未命中，不能悄悄改到窗口中间。
      var given = (f.cycle == null || f.cycle === '') ? NaN : Number(f.cycle);
      cycle = Number.isFinite(given) ? Math.round(given) : m + n + Math.floor((N - 1) / 2);
    }
    return {
      enabled: enabled, m: m, n: n, register: register,
      bit: bit, dir: dir, mode: mode, cycle: cycle
    };
  }

  /* ==================================================================== *
   * 6. 逐拍仿真。每个有效 MAC 对应唯一的 (输出行, 输出列, 归约下标)。
   * 金标准按点积独立计算，不经过移位寄存器，也不读取故障路径。
   * ==================================================================== */
  function goldenProduct(A, B, N) {
    var C = makeZero2D(N);
    var partials = new Float32Array(N * N * N);
    for (var i = 0; i < N; i++) for (var j = 0; j < N; j++) {
      var sum = 0;
      for (var k = 0; k < N; k++) {
        sum = Math.fround(sum + Math.fround(A[i][k] * B[k][j]));
        partials[(i * N + j) * N + k] = sum;
      }
      C[i][j] = sum;
    }
    return { C: C, partials: partials };
  }

  function registers(size) {
    return {
      a: new Float32Array(size), w: new Float32Array(size), s: new Float32Array(size),
      da: new Uint8Array(size), dw: new Uint8Array(size), ds: new Uint8Array(size)
    };
  }

  function inject(value, fault, stats, tau, log) {
    var before = fp32Bits(value);
    var mask = 1 << fault.bit;
    var after = (fault.mode === 'seu' ? before ^ mask :
      (fault.dir ? before | mask : before & ~mask)) >>> 0;
    stats.writes++;
    if (before === after) return value;
    var result = fromBits(after);
    stats.changed++;
    stats.ratioSum += Number.isFinite(result) && Number.isFinite(value)
      ? Math.abs(result - value) / (Math.abs(value) + 1e-12) : Infinity;
    if (stats.changed === 1) {
      stats.firstChange = { cycle: tau, before: value, after: result, beforeBits: before, afterBits: after };
      pushLog(log, tau, '首次改写 PE(' + fault.m + ',' + fault.n + ').' + fault.register +
        ' ' + fmt(value) + ' → ' + fmt(result) + '。');
    }
    return result;
  }

  function runPass(N, dataflow, A, B, fault, record, partials) {
    var T = 3 * N - 2, size = N * N;
    var ws = dataflow === 'WS', is = dataflow === 'IS', os = dataflow === 'OS';
    var prev = registers(size), next = registers(size);
    var C = makeZero2D(N), cycles = [], log = [];
    var stats = { writes: 0, changed: 0, ratioSum: 0, firstChange: null };
    var firstDirty = new Int32Array(size).fill(-1);
    var dirtyCells = [], dirtyMacCount = 0, numericMacCount = 0;
    var target = fault.enabled ? fault.m * N + fault.n : -1;
    var reg = fault.register;
    var held = null; // 仅驻留的 A/B 遇到 SEU 时持有翻转后的副本。
    pushLog(log, 0, dataflow + '，' + N + '×' + N + ' 阵列，共 ' + T + ' 周期。');

    for (var tau = 0; tau < T; tau++) {
      var pes = record ? new Array(size) : null;
      var out = [], activeCount = 0, dirtyCount = 0, errorCount = 0;
      for (var r = 0; r < N; r++) for (var c = 0; c < N; c++) {
        var i = r * N + c, t = tau - r - c;
        if (t < 0 || t >= N) {
          // 每个 PE 的有效窗口连续。窗口外没有下游有效读，OS 的最终和保留在本地。
          if (record) pes[i] = {
            r: r, c: c, active: false, faulted: false, dirty: false, numericError: false,
            a: is ? (i === target && held !== null ? held : A[r][c]) : 0,
            w: ws ? (i === target && held !== null ? held : B[r][c]) : 0,
            s: os && t >= N ? C[r][c] : 0
          };
          continue;
        }

        activeCount++;
        var row = ws ? t : r, col = is ? t : c, k = ws ? r : (is ? c : t);
        var a = is ? A[r][c] : (c === 0 ? A[row][k] : prev.a[i - 1]);
        var w = ws ? B[r][c] : (r === 0 ? B[k][col] : prev.w[i - N]);
        var da = !is && c > 0 && prev.da[i - 1] === 1;
        var dw = !ws && r > 0 && prev.dw[i - N] === 1;
        var src = ws ? i - N : (is ? i - 1 : i);
        var sum = k === 0 ? 0 : prev.s[src];
        var ds = k > 0 && prev.ds[src] === 1;
        var hit = i === target && (fault.mode === 'permanent' || tau === fault.cycle);
        var changedBefore = stats.changed;

        if (i === target && held !== null) {
          if (is) { a = held; da = true; }
          if (ws) { w = held; dw = true; }
        }
        if (hit && reg === 'input') {
          a = inject(a, fault, stats, tau, log);
          da = stats.changed !== changedBefore;
          if (is && fault.mode === 'seu') held = a;
        }
        if (hit && reg === 'weight') {
          w = inject(w, fault, stats, tau, log);
          dw = stats.changed !== changedBefore;
          if (ws && fault.mode === 'seu') held = w;
        }
        sum = Math.fround(sum + Math.fround(a * w));
        if (hit && reg === 'psum') sum = inject(sum, fault, stats, tau, log);
        var faulted = stats.changed !== changedBefore;
        ds = ds || da || dw || faulted;

        next.a[i] = a; next.w[i] = w; next.s[i] = sum;
        next.da[i] = da; next.dw[i] = dw; next.ds[i] = ds;
        var goldenSum = partials[(row * N + col) * N + k];
        var numericError = !sameValue(sum, goldenSum);
        if (numericError) errorCount++;
        if (ds) {
          dirtyCount++;
          if (firstDirty[i] < 0) {
            firstDirty[i] = tau;
            dirtyCells.push([r, c]);
          }
        }
        if (k === N - 1) {
          C[row][col] = sum;
          if (record) out.push({ r: r, c: c, t: ws ? row : col, row: row, col: col, value: sum });
        }
        if (record) pes[i] = {
          r: r, c: c, a: a, w: w, s: sum, active: true, row: row, col: col, k: k,
          faulted: faulted, dirty: ds, numericError: numericError, goldenS: goldenSum
        };
      }
      dirtyMacCount += dirtyCount;
      numericMacCount += errorCount;
      if (record) cycles.push({
        t: tau, pes: pes, out: out, activeCount: activeCount, dirtyCount: dirtyCount, errorCount: errorCount
      });
      var tmp = prev; prev = next; next = tmp;
    }
    return {
      C: C, cycles: cycles, dirtyCells: dirtyCells, firstDirty: firstDirty,
      dirtyMacCount: dirtyMacCount, numericMacCount: numericMacCount, stats: stats, log: log
    };
  }

  /* ==================================================================== *
   * 7. 对外主接口
   * ==================================================================== */
  function simulate(opts) {
    var o = (opts && typeof opts === 'object') ? opts : {};
    var N = clampInt(o.N, 8, 1, 64);
    var dataflow = DATAFLOWS.indexOf(o.dataflow) >= 0 ? o.dataflow : 'WS';
    // 固定默认种子 37：保证同一配置在任何时候打开都得到同一组 A、B（可复现）。
    var seed = (o.seed === undefined || o.seed === null) ? 37 : (Math.floor(Number(o.seed)) >>> 0);
    var recordCycles = o.recordCycles !== false;
    var lambda = clampNumber(o.lambda, DEFAULT_LAMBDA, 0, 2);
    var totalCycles = 3 * N - 2;

    var values = normalizeValues(o.values, N);
    var ab = values || generateAB(N, seed);
    var A = ab.A, B = ab.B;
    var fault = normalizeFault(o.fault, N);

    var golden = goldenProduct(A, B, N);
    var pass = runPass(N, dataflow, A, B, fault, recordCycles, golden.partials);
    var goldenC = golden.C, faultyC = pass.C;
    var abs = makeZero2D(N), rel = makeZero2D(N), cells = [];
    var maxAbsErr = 0, frobG2 = 0, frobD2 = 0;
    var nanCount = 0, infCount = 0, goldenNonFinite = 0;
    for (var r = 0; r < N; r++) for (var c = 0; c < N; c++) {
      var g = goldenC[r][c], fv = faultyC[r][c];
      if (Number.isNaN(fv)) nanCount++;
      else if (!Number.isFinite(fv)) infCount++;
      if (!Number.isFinite(g)) goldenNonFinite++;
      // 参考和实测使用相同的 FP32 舍入顺序，可直接比较，不设全局容差。
      var ad = sameValue(g, fv) ? 0 :
        (Number.isFinite(g) && Number.isFinite(fv) ? Math.abs(fv - g) : Infinity);
      abs[r][c] = ad;
      rel[r][c] = ad === 0 ? 0 : (!Number.isFinite(g) || g === 0 ? Infinity : ad / Math.abs(g));
      if (ad > maxAbsErr) maxAbsErr = ad;
      if (ad > 0) cells.push([r, c]);
      frobG2 += g * g;
      frobD2 += ad * ad;
    }
    // 非有限基准无法定义相对误差。零基准从零变成非零按无穷大报告。
    var relErr = goldenNonFinite ? null : (frobD2 === 0 ? 0 : Math.sqrt(frobD2 / frobG2));
    var pPe = pass.dirtyCells.length, pOut = cells.length, pMac = pass.dirtyMacCount;
    var potential = pPe * N, pMax = N * N * N;
    var Cnorm = pMac / pMax;
    var stats = pass.stats;
    var M = stats.changed ? stats.ratioSum / stats.changed : 0;
    var R = stats.writes ? stats.changed / stats.writes : 0;
    var S = M * (1 + lambda * Cnorm);
    var Shat = R * S;
    // 仅用于复算旧实验。SEU 在旧版中没有对应的定义。
    var legacyMin = fault.mode === 'permanent' ? N : 1;
    var legacyMac = fault.mode === 'permanent' ? potential : pMac;
    var legacyC = legacyMac && pMax > legacyMin ? (legacyMac - legacyMin) / (pMax - legacyMin) : 0;
    var legacyS = M * (1 + lambda * legacyC);
    var status = !fault.enabled ? 'disabled' : !stats.writes ? 'missed' :
      !stats.changed ? 'register_masked' : !pOut ? 'output_masked' : 'propagated';

    var affectedPEs = {
      cells: pass.dirtyCells, firstDirty: pass.firstDirty, p_pe: pPe,
      type: classifyCells(pass.dirtyCells), text: describeRegion(pass.dirtyCells, N)
    };
    var affected = {
      cells: cells, p_out: pOut, p_pe: pOut, // 历史字段 affected.p_pe 仍是输出数
      p_mac: pMac, type: classifyCells(cells), text: describeRegion(cells, N)
    };
    var log = pass.log;
    if (status === 'missed') pushLog(log, 0, '指定周期 ' + fault.cycle + ' 未命中目标 PE 的有效窗口。');
    if (status === 'register_masked') pushLog(log, totalCycles - 1, '寄存器掩蔽，目标位已等于固定值。');
    if (status === 'output_masked') pushLog(log, totalCycles - 1, '寄存器已改写，最终输出数值未变。');
    pushLog(log, totalCycles - 1, '结束，污染 PE ' + pPe + '，污染 MAC ' + pMac +
      '，部分和数值变化 ' + pass.numericMacCount + '，输出变化 ' + pOut + '，relErr=' + fmt(relErr) + '。');

    var metrics = {
      status: status, masked: status === 'register_masked', outputMasked: status === 'output_masked',
      writes: stats.writes, changedWrites: stats.changed, firstChange: stats.firstChange,
      p_pe: pPe, p_mac: pMac, p_mac_actual: pMac, p_mac_potential: potential,
      p_mac_numeric: pass.numericMacCount, p_out: pOut, p_numeric: pOut, outputRate: pOut / (N * N),
      nanCount: nanCount, infCount: infCount, nonFiniteRate: (nanCount + infCount) / (N * N),
      goldenNonFinite: goldenNonFinite, relErr: relErr, maxAbsErr: maxAbsErr,
      M: M, R: R, Cnorm: Cnorm, lambda: lambda, S: S, Shat: Shat,
      legacy: fault.mode === 'seu' ? null : { p_mac: legacyMac, Cnorm: legacyC, S: legacyS, Shat: R * legacyS }
    };

    return {
      inputs: ab,
      config: {
        N: N, K: N, dataflow: dataflow, fault: fault, seed: seed
      },
      totalCycles: totalCycles,
      cycles: pass.cycles,
      golden: { C: goldenC },
      faulty: { C: faultyC },
      delta: { abs: abs, rel: rel },
      affected: affected,
      affectedPEs: affectedPEs,
      metrics: metrics,
      log: log,
      usedSeed: seed,
      faultWindow: {
        start: fault.m + fault.n,
        end: fault.m + fault.n + N - 1,
        count: N
      },
      // 一个输出的全部归约步骤，按实际执行周期排序。未记录逐拍数据时返回空数组。
      traceOutput: function (row, col) {
        if (!recordCycles || !Number.isInteger(row) || !Number.isInteger(col) ||
            row < 0 || row >= N || col < 0 || col >= N) return [];
        var trace = [];
        for (var k = 0; k < N; k++) {
          var r = dataflow === 'WS' ? k : row;
          var c = dataflow === 'IS' ? k : col;
          var tau = row + col + k;
          trace.push({ cycle: tau, pe: pass.cycles[tau].pes[r * N + c] });
        }
        return trace;
      },
      cellInfo: function (row, col) {
        var rr = Math.floor(Number(row)), cc = Math.floor(Number(col));
        if (!(rr >= 0 && rr < N && cc >= 0 && cc < N)) return null;
        return {
          golden: goldenC[rr][cc],
          faulty: faultyC[rr][cc],
          absErr: abs[rr][cc],
          affected: abs[rr][cc] > 0
        };
      }
    };
  }

  /* ==================================================================== *
   * 8. 自检
   * ==================================================================== */
  function fixedValues(N) {
    var A = new Array(N), B = new Array(N), r, k, c;
    for (r = 0; r < N; r++) {
      A[r] = new Array(N);
      for (k = 0; k < N; k++) A[r][k] = Math.fround(0.090 + 0.0005 * ((r * 13 + k * 29) % 60));
    }
    for (k = 0; k < N; k++) {
      B[k] = new Array(N);
      for (c = 0; c < N; c++) B[k][c] = Math.fround(0.090 + 0.00045 * ((k * 17 + c * 23) % 70));
    }
    return { A: A, B: B };
  }

  function referenceC(A, B, N) {
    var C = makeZero2D(N), r, c, k, s;
    for (r = 0; r < N; r++) for (c = 0; c < N; c++) {
      s = 0;
      for (k = 0; k < N; k++) s += A[r][k] * B[k][c];
      C[r][c] = s;
    }
    return C;
  }

  function selfTest() {
    var results = [];
    var N = 8, M_PE = 2, M_COL = 3;
    var V = fixedValues(N);
    var baseFault = { enabled: true, m: M_PE, n: M_COL, bit: 25, dir: 1, mode: 'permanent' };

    function check(name, fn) {
      try {
        var r = fn();
        results.push({ name: name, ok: !!(r && r.ok), detail: String((r && r.detail) !== undefined ? r.detail : '') });
      } catch (err) {
        results.push({ name: name, ok: false, detail: '内部异常：' + (err && err.message ? err.message : String(err)) });
      }
    }

    /* 1. golden = A·B */
    check('1. 三种 dataflow 的 golden 都等于 A·B（误差 < 1e-5）', function () {
      var ref = referenceC(V.A, V.B, N);
      var maxRef = 1, r, c, di, df, res, diff, norm, worst = 0, worstDf = '-';
      for (r = 0; r < N; r++) for (c = 0; c < N; c++) {
        if (Math.abs(ref[r][c]) > maxRef) maxRef = Math.abs(ref[r][c]);
      }
      for (di = 0; di < DATAFLOWS.length; di++) {
        df = DATAFLOWS[di];
        res = simulate({ N: N, dataflow: df, values: V, fault: { enabled: false }, recordCycles: false });
        diff = 0;
        for (r = 0; r < N; r++) for (c = 0; c < N; c++) {
          var d = Math.abs(res.golden.C[r][c] - ref[r][c]);
          var d2 = Math.abs(res.faulty.C[r][c] - ref[r][c]);
          if (d > diff) diff = d;
          if (d2 > diff) diff = d2;
        }
        norm = diff / maxRef;
        if (norm > worst) { worst = norm; worstDf = df; }
      }
      return {
        ok: worst < 1e-5,
        detail: '最大归一化误差 = ' + worst.toExponential(3) + '（最大者 ' + worstDf + '）'
      };
    });

    /* 2. 18 个形状/计数（阵列空间 + 输出空间） */
    check('2. 九种组合的阵列与输出掩码符合预期', function () {
      var EXPECT = {
        WS: {
          input: { pe: ['rect', 30], out: ['rect', 40] },
          weight: { pe: ['column', 6], out: ['column', 8] },
          psum: { pe: ['column', 6], out: ['column', 8] }
        },
        OS: {
          input: { pe: ['row', 5], out: ['row', 5] },
          weight: { pe: ['column', 6], out: ['column', 6] },
          psum: { pe: ['cell', 1], out: ['cell', 1] }
        },
        IS: {
          input: { pe: ['row', 5], out: ['row', 8] },
          weight: { pe: ['rect', 30], out: ['rect', 48] },
          psum: { pe: ['row', 5], out: ['row', 8] }
        }
      };
      var problems = [], good = 0, di, ri, df, rg, exp, res, fa, oa;
      for (di = 0; di < DATAFLOWS.length; di++) {
        df = DATAFLOWS[di];
        for (ri = 0; ri < REGISTERS.length; ri++) {
          rg = REGISTERS[ri];
          exp = EXPECT[df][rg];
          res = simulate({
            N: N, dataflow: df, values: V,
            fault: { enabled: true, m: M_PE, n: M_COL, register: rg, bit: 25, dir: 1, mode: 'permanent' },
            recordCycles: false
          });
          fa = res.affectedPEs; oa = res.affected;
          var okPe = (fa.type === exp.pe[0]) && (fa.p_pe === exp.pe[1]);
          var okOut = (oa.type === exp.out[0]) && (oa.p_pe === exp.out[1]);
          if (okPe && okOut) good++;
          else problems.push(df + '/' + rg + '：阵列期望 ' + exp.pe.join('/') + ' 实测 ' +
            fa.type + '/' + fa.p_pe + '；输出期望 ' + exp.out.join('/') + ' 实测 ' + oa.type + '/' + oa.p_pe);
        }
      }
      return {
        ok: problems.length === 0,
        detail: problems.length === 0
          ? '18/18 断言通过（阵列空间 9 + 输出空间 9；N=8, (m,n)=(2,3), bit=25, dir=1）'
          : problems.join('；')
      };
    });

    /* 3. fp32 位操作 */
    check('3. applyStuckAt 的符号位、幂等性与位域映射', function () {
      var bad = [];
      var neg = applyStuckAt(1.0, 31, 1);
      if (!(neg < 0)) bad.push('bit31 stuck-at-1 未变成负数');
      if (applyStuckAt(neg, 31, 1) !== neg) bad.push('bit31 不幂等');
      var y = applyStuckAt(0.1, 25, 1);
      if (y === 0.1) bad.push('0.1 的 bit25 stuck-at-1 未改变');
      if (applyStuckAt(y, 25, 1) !== y) bad.push('bit25 不幂等');
      if (applyStuckAt(1.0, 23, 0) !== 0.5) bad.push('bit23 清 0 未把 1.0 变成 0.5');
      if (applyStuckAt(0, 30, 1) !== 2.0) bad.push('0 的 bit30 stuck-at-1 未变成 2.0');
      if (applyStuckAt(0, 25, 0) !== 0) bad.push('0 的 bit25 stuck-at-0 被改变');
      if (!(applyStuckAt(0, 25, 1) > 0)) bad.push('0 的 bit25 stuck-at-1 未变为正数');
      if (!Number.isNaN(applyStuckAt(NaN, 25, 1))) bad.push('NaN 被改变');
      if (applyStuckAt(Infinity, 25, 1) !== Infinity) bad.push('Infinity 被改变');
      var bf = bitField();
      if (!bf || bf.sign[0] !== 31 || bf.exponent[0] !== 30 || bf.exponent[1] !== 23 || bf.mantissa[1] !== 0) {
        bad.push('bitField 字段错误');
      }
      return { ok: bad.length === 0, detail: bad.length === 0 ? '符号位/幂等/特殊值/位域均正确' : bad.join('；') };
    });

    /* 4. 指标自洽 */
    check('4. 指标自洽（p_pe/p_mac/p_out/Cnorm/relErr/S/Ŝ）', function () {
      var res = simulate({
        N: N, dataflow: 'WS', values: V,
        fault: Object.assign({}, baseFault, { register: 'input' }),
        recordCycles: false, lambda: 0.8
      });
      var m = res.metrics, a = res.affected, p = res.affectedPEs, bad = [];
      if (p.p_pe !== p.cells.length) bad.push('affectedPEs.p_pe 不等于 cells 长度');
      if (a.p_pe !== a.cells.length) bad.push('affected.p_pe 不等于 cells 长度');
      if (m.p_pe !== p.p_pe) bad.push('metrics.p_pe 与 affectedPEs 不一致');
      if (m.p_out !== a.p_pe) bad.push('metrics.p_out 与 affected 不一致');
      if (m.p_mac !== 240 || m.Cnorm !== 240 / 512) bad.push('污染 MAC 计数或占比错误');
      if (!(m.Cnorm >= 0 && m.Cnorm <= 1)) bad.push('Cnorm 越界');
      if (!(Number.isFinite(m.relErr) && m.relErr >= 0)) bad.push('relErr 非法');
      if (!(Number.isFinite(m.M) && m.M >= 0)) bad.push('M 非法');
      if (!(m.R >= 0 && m.R <= 1)) bad.push('R 越界');
      if (Math.abs(m.S - (m.M + m.lambda * m.Cnorm * m.M)) > 1e-12) bad.push('S 公式不自洽');
      if (Math.abs(m.Shat - (m.R * m.M * (1 + m.lambda * m.Cnorm))) > 1e-12) bad.push('Ŝ 公式不自洽');
      if (m.lambda !== 0.8) bad.push('默认 λ 不是 0.8');
      if (res.totalCycles !== 3 * N - 2) bad.push('totalCycles 不等于 3N-2');
      if (p.p_pe < 1) bad.push('阵列空间 p_pe 小于 1');
      if (!(a.p_pe > p.p_pe)) bad.push('WS/input 下输出空间应大于阵列空间');
      return {
        ok: bad.length === 0,
        detail: bad.length === 0
          ? ('p_pe=' + p.p_pe + '，p_out=' + a.p_pe + '，p_mac=' + m.p_mac +
            '，Cnorm=' + fmt(m.Cnorm) + '，M=' + fmt(m.M) + '，R=' + fmt(m.R) +
            '，S=' + fmt(m.S) + '，Ŝ=' + fmt(m.Shat) + '，relErr=' + fmt(m.relErr))
          : bad.join('；')
      };
    });

    /* 5. 注入必生效 */
    check('5. 九种组合的故障都至少影响 1 个输出', function () {
      var bad = [], di, ri, res;
      for (di = 0; di < DATAFLOWS.length; di++) {
        for (ri = 0; ri < REGISTERS.length; ri++) {
          res = simulate({
            N: N, dataflow: DATAFLOWS[di], values: V,
            fault: { enabled: true, m: M_PE, n: M_COL, register: REGISTERS[ri], bit: 25, dir: 1, mode: 'permanent' },
            recordCycles: false
          });
          if (!(res.affected.p_pe >= 1)) bad.push(DATAFLOWS[di] + '/' + REGISTERS[ri]);
        }
      }
      return {
        ok: bad.length === 0,
        detail: bad.length === 0 ? '9 种组合均至少影响 1 个输出元素' : ('未生效：' + bad.join('、'))
      };
    });

    /* 6. 关闭故障时两套掩码归零 */
    check('6. fault.enabled=false 时两套掩码与指标归零', function () {
      var bad = [], di, res;
      for (di = 0; di < DATAFLOWS.length; di++) {
        res = simulate({ N: N, dataflow: DATAFLOWS[di], values: V, fault: { enabled: false }, recordCycles: false });
        if (res.affected.p_pe !== 0 || res.affectedPEs.p_pe !== 0) bad.push(DATAFLOWS[di] + ' 掩码非空');
        if (res.metrics.p_pe !== 0 || res.metrics.p_mac !== 0 || res.metrics.p_out !== 0) bad.push(DATAFLOWS[di] + ' metrics 非零');
        if (res.metrics.Cnorm !== 0 || res.metrics.S !== 0 || res.metrics.Shat !== 0) bad.push(DATAFLOWS[di] + ' 归一化指标非零');
      }
      return { ok: bad.length === 0, detail: bad.length === 0 ? '三种 dataflow 均归零' : bad.join('；') };
    });

    /* 7. active 窗口门控与 R 准确性 */
    check('7. WS/IS active 窗口门控：writes=N、R=1 且空闲拍无虚假 dirty', function () {
      var bad = [];
      var cases = [
        ['WS', 'psum'],
        ['IS', 'psum'],
        ['WS', 'weight'],
        ['IS', 'input']
      ];
      for (var ci = 0; ci < cases.length; ci++) {
        var df = cases[ci][0], rg = cases[ci][1];
        var res = simulate({
          N: N, dataflow: df, values: V,
          fault: { enabled: true, m: M_PE, n: M_COL, register: rg, bit: 25, dir: 1, mode: 'permanent' },
          recordCycles: true
        });
        if (res.metrics.writes !== N) bad.push(df + '/' + rg + ' writes=' + res.metrics.writes + ' (期望 ' + N + ')');
        if (Math.abs(res.metrics.R - 1) > 1e-12) bad.push(df + '/' + rg + ' R=' + fmt(res.metrics.R) + ' (期望 1)');
        var idleDirty = 0;
        for (var ti = 0; ti < res.cycles.length; ti++) {
          var cyc = res.cycles[ti];
          for (var pi = 0; pi < cyc.pes.length; pi++) {
            var pe = cyc.pes[pi];
            var tc = cyc.t - pe.r - pe.c;
            if (pe.dirty && (tc < 0 || tc >= N)) idleDirty++;
          }
        }
        if (idleDirty > 0) bad.push(df + '/' + rg + ' 存在 ' + idleDirty + ' 个空闲拍 dirty');
      }
      return {
        ok: bad.length === 0,
        detail: bad.length === 0 ? 'WS/IS 四个关键组合均满足 writes=8、R=1、空闲拍 0 污染' : bad.join('；')
      };
    });

    /* 8. transient 精确 MAC 计数与窗口外不生效 */
    check('8. transient 模式精确 p_mac 且窗口外注入标为 missed', function () {
      var bad = [];
      var rIn = simulate({
        N: N, dataflow: 'WS', values: V,
        fault: { enabled: true, m: M_PE, n: M_COL, register: 'input', bit: 25, dir: 1, mode: 'transient' },
        recordCycles: false
      });
      if (rIn.metrics.p_mac !== 30) bad.push('WS/input/transient p_mac=' + rIn.metrics.p_mac + ' (期望 30)');

      var rW = simulate({
        N: N, dataflow: 'WS', values: V,
        fault: { enabled: true, m: M_PE, n: M_COL, register: 'weight', bit: 25, dir: 1, mode: 'transient' },
        recordCycles: false
      });
      if (rW.metrics.p_mac !== 6 || rW.metrics.p_out !== 1) {
        bad.push('WS/weight/transient p_mac=' + rW.metrics.p_mac + ', p_out=' + rW.metrics.p_out + ' (期望 6, 1)');
      }

      for (var di = 0; di < DATAFLOWS.length; di++) {
        for (var ri = 0; ri < REGISTERS.length; ri++) {
          var rIdle = simulate({
            N: N, dataflow: DATAFLOWS[di], values: V,
            fault: { enabled: true, m: M_PE, n: M_COL, register: REGISTERS[ri], bit: 25, dir: 1, mode: 'transient', cycle: 0 },
            recordCycles: false
          });
          var m = rIdle.metrics;
          if (m.p_pe !== 0 || m.p_out !== 0 || m.p_mac !== 0 || m.S !== 0 || m.masked || m.writes !== 0 || m.status !== 'missed') {
            bad.push(DATAFLOWS[di] + '/' + REGISTERS[ri] + ' cycle=0 应未命中');
          }
        }
      }
      return {
        ok: bad.length === 0,
        detail: bad.length === 0 ? 'WS/input=30、WS/weight=6(p_out=1)，且 9 组合 cycle=0 均未命中' : bad.join('；')
      };
    });

    /* 9. faulted 标记、注入日志、溢出 M 与活跃零操作数 */
    check('9. pe.faulted 精确性、日志一致性、溢出 M 与全零矩阵注入', function () {
      var bad = [];
      var rLog = simulate({
        N: N, dataflow: 'WS', values: V,
        fault: { enabled: true, m: M_PE, n: M_COL, register: 'input', bit: 25, dir: 1, mode: 'permanent' },
        recordCycles: true
      });
      var wrongFaulted = 0;
      for (var ti = 0; ti < rLog.cycles.length; ti++) {
        var pes = rLog.cycles[ti].pes;
        for (var pi = 0; pi < pes.length; pi++) {
          var pe = pes[pi];
          if (pe.faulted && (pe.r !== M_PE || pe.c !== M_COL)) wrongFaulted++;
        }
      }
      if (wrongFaulted > 0) bad.push('非目标 PE 出现 ' + wrongFaulted + ' 次 faulted=true');
      var hasFalseLog = rLog.log.some(function (entry) { return entry.text.indexOf('注入未生效') >= 0; });
      if (hasFalseLog) bad.push('生效时日志误报注入未生效');

      // 溢出测试：2.0e38 * 0.25 累加 4 次金标准为 2.0e38（有限）；bit 23 置 1 变为 Infinity/NaN
      var N4 = 4, Ao = makeZero2D(N4), Bo = makeZero2D(N4), rr, cc;
      for (rr = 0; rr < N4; rr++) for (cc = 0; cc < N4; cc++) {
        Ao[rr][cc] = Math.fround(2.0e38);
        Bo[rr][cc] = Math.fround(0.25);
      }
      var rOv = simulate({
        N: N4, dataflow: 'WS', values: { A: Ao, B: Bo },
        fault: { enabled: true, m: 1, n: 1, register: 'input', bit: 23, dir: 1, mode: 'permanent' },
        recordCycles: false
      });
      if (rOv.metrics.relErr !== Infinity || rOv.metrics.nanCount !== 12 || rOv.metrics.M !== Infinity) bad.push('溢出 M=' + rOv.metrics.M + ' (期望 >= 1e20)');

      // 全零矩阵活跃拍 stuck-at-1
      var Az = makeZero2D(N4), Bz = makeZero2D(N4);
      for (rr = 0; rr < N4; rr++) for (cc = 0; cc < N4; cc++) Bz[rr][cc] = 1.0;
      var rZ = simulate({
        N: N4, dataflow: 'WS', values: { A: Az, B: Bz },
        fault: { enabled: true, m: 1, n: 1, register: 'input', bit: 30, dir: 1, mode: 'permanent' },
        recordCycles: false
      });
      if (rZ.metrics.changedWrites !== N4 || !(rZ.metrics.p_out > 0)) {
        bad.push('全零矩阵 bit30 stuck-at-1 未触发：changed=' + rZ.metrics.changedWrites + ', p_out=' + rZ.metrics.p_out);
      }

      return {
        ok: bad.length === 0,
        detail: bad.length === 0 ? 'faulted 零误标、日志一致、溢出 M=' + fmt(rOv.metrics.M) + '、全零矩阵生效' : bad.join('；')
      };
    });

    check('10. 驻留位翻转保持到 tile 结束，单拍扰动只影响当拍', function () {
      var good = true;
      ['WS', 'IS'].forEach(function (df) {
        var f = { m: 2, n: 3, bit: 25, dir: 1, register: df === 'WS' ? 'weight' : 'input', cycle: 8 };
        var one = simulate({ dataflow: df, fault: Object.assign({}, f, { mode: 'transient' }) });
        var held = simulate({ dataflow: df, fault: Object.assign({}, f, { mode: 'seu' }) });
        good = good && one.metrics.p_out === 1 && held.metrics.p_out === 5 &&
          held.metrics.changedWrites === 1 && held.metrics.p_mac === 5 * held.metrics.p_pe;
      });
      return { ok: good, detail: 'WS 权重与 IS 输入，cycle 8 至 12' };
    });

    var pass = true;
    for (var i = 0; i < results.length; i++) if (!results[i].ok) pass = false;
    return { pass: pass, results: results };
  }

  /* ==================================================================== *
   * 9. 导出
   * ==================================================================== */
  global.SA = global.SA || {};
  global.SA.Model = {
    VERSION: VERSION,
    DATAFLOWS: DATAFLOWS,
    REGISTERS: REGISTERS,
    MODES: MODES,
    applyStuckAt: applyStuckAt,
    fp32Bits: fp32Bits,
    normalizeValues: normalizeValues,
    bitField: bitField,
    classifyCells: classifyCells,
    describeRegion: describeRegion,
    simulate: simulate,
    selfTest: selfTest
  };
})(typeof window !== 'undefined' ? window : this);
