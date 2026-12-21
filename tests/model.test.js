'use strict';

// 独立按 C[i][j] 的点积验证阵列，不复用模型的移位、注入或统计实现。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../js/model.js').SA.Model;
const f = Math.fround;
const buf = Buffer.alloc(4);

function alter(value, { mode, bit, dir }) {
  buf.writeFloatLE(value);
  const byte = bit >> 3, mask = 1 << (bit % 8);
  if (mode === 'seu') buf[byte] ^= mask;
  else if (dir) buf[byte] |= mask;
  else buf[byte] &= ~mask;
  return buf.readFloatLE();
}

function same(a, b) {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function matrix(N, fn) {
  return Array.from({ length: N }, (_, i) => Array.from({ length: N }, (_, j) => f(fn(i, j))));
}

function verify({ N, values, dataflow, fault }) {
  const { A, B } = values;
  const { m, n, mode, register, cycle } = fault;
  const ws = dataflow === 'WS', is = dataflow === 'IS';
  const res = model.simulate({ N, values, dataflow, fault });
  const { metrics: met, cycles } = res;
  let mac = 0, numeric = 0, changed = 0;
  const paths = new Set(), outputs = [];
  const resident = (ws && register === 'weight') || (is && register === 'input');
  const first = m + n;
  const writes = mode === 'permanent' ? N : Number(cycle >= first && cycle < first + N);
  assert.equal(met.writes, writes);
  assert.equal(cycles.length, 3 * N - 2);
  let writesToC = 0;
  for (const step of cycles) {
    writesToC += step.out.length;
    for (const pe of step.pes) {
      const t = step.t - pe.r - pe.c;
      assert.equal(pe.active, t >= 0 && t < N);
      if (!pe.active) assert.ok(!pe.dirty && !pe.faulted && !pe.numericError);
    }
  }
  assert.equal(writesToC, N * N);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    let g = 0, sum = 0, dirty = false;
    const trace = res.traceOutput(i, j);
    assert.equal(trace.length, N);
    for (let k = 0; k < N; k++) {
      const r = ws ? k : i, c = is ? k : j;
      const t = i + j + k;
      const targetTime = first + (ws ? i : is ? j : k);
      const effective = mode === 'permanent' || targetTime === cycle ||
        (mode === 'seu' && resident && writes && targetTime > cycle);
      const pe = cycles[t].pes[r * N + c];
      assert.equal(trace[k].cycle, t);
      assert.equal(trace[k].pe, pe);
      assert.equal(pe.row, i);
      assert.equal(pe.col, j);
      assert.equal(pe.k, k);
      let a = A[i][k], b = B[k][j];
      g = f(g + f(a * b));
      if (effective && register === 'input' && r === m && (is ? c === n : c >= n)) a = alter(a, fault);
      if (effective && register === 'weight' && c === n && (ws ? r === m : r >= m)) b = alter(b, fault);
      const base = f(sum + f(a * b));
      sum = effective && register === 'psum' && m === r && n === c ? alter(base, fault) : base;
      const event = !Object.is(a, A[i][k]) || !Object.is(b, B[k][j]) || !Object.is(sum, base);
      const triggered = event && m === r && n === c && (mode === 'permanent' || t === cycle);
      dirty ||= event;
      if (triggered) changed++;
      assert.equal(pe.faulted, triggered);
      assert.equal(pe.a, a);
      assert.equal(pe.w, b);
      assert.equal(pe.goldenS, g);
      assert.equal(pe.s, sum);
      assert.equal(pe.dirty, dirty);
      assert.equal(pe.numericError, !same(sum, g));
      if (dirty) { paths.add(r + ',' + c); mac++; }
      if (!same(sum, g)) numeric++;
    }
    if (!same(sum, g)) outputs.push([i, j]);
    assert.equal(res.golden.C[i][j], g);
    assert.equal(res.faulty.C[i][j], sum);
    assert.equal(res.cellInfo(i, j).affected, !same(sum, g));
    const out = cycles[i + j + N - 1].out.find(v => v.row === i && v.col === j);
    assert.equal(out.value, sum);
  }
  assert.equal(met.changedWrites, changed);
  assert.equal(met.p_mac, mac);
  assert.equal(res.affected.p_mac, mac);
  assert.equal(met.p_mac_numeric, numeric);
  assert.equal(met.p_mac_potential, paths.size * N);
  assert.equal(met.Cnorm, mac / (N ** 3));
  assert.equal(met.p_pe, paths.size);
  assert.equal(met.p_out, outputs.length);
  assert.deepEqual(res.affected.cells, outputs);
  assert.deepEqual(new Set(res.affectedPEs.cells.map(String)), paths);
  assert.equal(met.status, !writes ? 'missed' : !changed ? 'register_masked' :
    outputs.length ? 'propagated' : 'output_masked');
}

for (const dataflow of ['WS', 'OS', 'IS']) {
  test(dataflow + ' 逐拍验证所有位置、周期、寄存器和故障模式', () => {
    for (let N = 1; N <= 4; N++) {
      const datasets = [
        { A: matrix(N, (i, k) => .09072 + .001 * (i + 3 * k)),
          B: matrix(N, (k, j) => .11523 - .001 * (k + 4 * j)) },
        { A: matrix(N, (i, k) => ((i + 2 * k) % 3 - 1) * .11),
          B: matrix(N, (k, j) => ((k + j) % 3 - 1) * .12) }
      ];
      for (const values of datasets) for (const register of ['input', 'weight', 'psum'])
        for (let m = 0; m < N; m++) for (let n = 0; n < N; n++)
          for (const mode of ['permanent', 'transient', 'seu'])
            for (let cycle = 0; cycle < (mode === 'permanent' ? 1 : 3 * N - 2); cycle++)
              for (const [bit, dir] of [[25, 1], [25, 0], [31, 1], [0, 1], [11, 0], [30, 1]]) {
                const fault = { m, n, mode, cycle, register, bit, dir };
                try { verify({ N, dataflow, values, fault }); }
                catch (e) { e.message += ' ' + JSON.stringify({ N, dataflow, values, fault }); throw e; }
              }
    }
  });
}

test('FP32 全部位及符号零，微小输出不受大数影响', () => {
  for (const v of [0, -0, 1, -.1, 1e-42, 2e38]) for (let bit = 0; bit < 32; bit++)
    for (const dir of [0, 1]) assert.equal(model.applyStuckAt(v, bit, dir), alter(v, { bit, dir }));
  const base = { N: 1, values: { A: [[0]], B: [[1]] } };
  const r = model.simulate({ ...base, fault: { bit: 31, dir: 1 } });
  assert.equal(r.metrics.firstChange.afterBits, 0x80000000);
  assert.equal(r.metrics.status, 'output_masked');
  assert.equal(r.metrics.p_mac_numeric, 0);
  const z = model.simulate({ ...base, fault: { bit: 0, dir: 1 } });
  assert.equal(z.metrics.relErr, Infinity);
  assert.equal(z.metrics.p_out, 1);
  const v = { A: [[1e-7, 0], [0, 1e19]], B: [[1e-7, 0], [0, 1e19]] };
  const tiny = model.simulate({ N: 2, values: v, fault: { m: 0, n: 0, bit: 31 } });
  assert.deepEqual(tiny.affected.cells, [[0, 0]]);
});

test('异常输出和异常金标准不能伪装成小误差', () => {
  const values = { A: matrix(4, () => 2e38), B: matrix(4, () => .25) };
  const { metrics: m } = model.simulate({ N: 4, values, fault: { m: 1, n: 1, bit: 23 } });
  assert.equal(m.nanCount, 12);
  assert.equal(m.nonFiniteRate, .75);
  assert.equal(m.maxAbsErr, Infinity);
  assert.equal(m.relErr, Infinity);
  const inf = model.simulate({ N: 1, values: { A: [[1]], B: [[1]] }, fault: { bit: 30 } });
  assert.equal(inf.metrics.infCount, 1);
  const overflow = model.simulate({ N: 1, values: { A: [[3e38]], B: [[2]] } });
  assert.equal(overflow.metrics.goldenNonFinite, 1);
  assert.equal(overflow.metrics.relErr, null);
  assert.equal(overflow.metrics.p_out, 0);
});

test('默认配置、部分掩蔽、关闭故障及只计算指标', () => {
  const check = model.selfTest();
  assert.equal(check.pass, true, JSON.stringify(check.results.filter(x => !x.ok)));
  const opts = { N: 8, fault: { m: 2, n: 3, bit: 3 } };
  const full = model.simulate(opts);
  assert.equal(full.metrics.p_mac, 150);
  assert.equal(full.metrics.legacy.p_mac, 240);
  assert.equal(full.affected.type, 'irregular');
  const compact = model.simulate({ ...opts, recordCycles: false });
  assert.deepEqual(compact.metrics, full.metrics);
  assert.deepEqual(compact.faulty, full.faulty);
  assert.deepEqual(compact.cycles, []);
  assert.deepEqual(compact.traceOutput(0, 0), []);
  assert.equal(model.simulate({ fault: { enabled: false } }).metrics.status, 'disabled');
  assert.equal(model.simulate({ fault: { mode: 'transient', cycle: 999 } }).metrics.status, 'missed');
  assert.equal(model.describeRegion([[0, 3], [5, 3]], 8), '不规则区域');
  assert.throws(() => model.simulate({ N: 1, values: { A: [[NaN]], B: [[1]] } }), TypeError);
});

test('UI 规模及最大规模保持 WS / IS / OS 无故障输出一致', () => {
  for (const N of [8, 16, 32, 64]) {
    const options = { N, seed: 137, recordCycles: false };
    const ref = model.simulate(options).golden.C;
    for (const dataflow of model.DATAFLOWS) {
      const res = model.simulate({ ...options, dataflow });
      assert.deepEqual(res.faulty.C, ref);
      assert.equal(res.metrics.p_mac, 0);
      assert.equal(res.metrics.relErr, 0);
    }
  }
});

test('反馈式 NaN 不会循环误报改写，空闲拍不计入污染', () => {
  const A = matrix(4, (i, k) => [0, -.11, .11, 0][k]);
  const B = matrix(4, k => [0, .12, -.12, 0][k]);
  const result = model.simulate({ N: 4, dataflow: 'OS', values: { A, B },
    fault: { register: 'psum', m: 0, n: 0, bit: 30, dir: 1 } });
  assert.equal(result.metrics.changedWrites, 2);
  assert.equal(result.metrics.p_mac, 4);
  assert.equal(result.metrics.nanCount, 1);
  assert.deepEqual(result.traceOutput(0, 0).map(step => step.pe.faulted), [true, true, false, false]);
});

test('OS 反馈保持同一错误时，跨模式的实际污染和输出指标一致', () => {
  const run = mode => model.simulate({ dataflow: 'OS', fault: { mode, register: 'psum', cycle: 5 } });
  const a = run('permanent'), b = run('transient');
  assert.deepEqual(a.faulty, b.faulty);
  for (const key of ['p_pe', 'p_mac', 'p_mac_numeric', 'p_out', 'relErr', 'Cnorm', 'S'])
    assert.equal(a.metrics[key], b.metrics[key]);
  assert.equal(a.metrics.R, 1 / 8);
  assert.equal(b.metrics.R, 1);
});
