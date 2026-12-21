# 修改记录（CHANGELOG）

> 本文档记录对脉动阵列错误传播模拟器（`js/model.js`、`js/app.js`、`index.html`）的逻辑修复与验证结果，便于后续查询、复核与回归追踪。

---

## v3.0 · 逐拍追踪和指标统一

- 金标准改用独立 FP32 点积，逐步核对三个数据流的部分和。加入 SEU 单次翻转和驻留值保持，保留单拍强制位值的 transient 模式。
- 统一 p_mac 为逐拍污染计数，新增 p_mac_numeric 和 p_mac_potential。Cnorm 统一为 p_mac / N³，旧范围公式移入 metrics.legacy。S、Ŝ 仅作为启发式评分。
- 增加 disabled、missed、register_masked、output_masked、propagated 五种状态。窗口外不再计入掩蔽，非连续区域不会标为整行或整列。
- 寄存器比较采用 FP32 编码。输出去除全局阈值，非有限值单独计数，异常误差不再使用常数代替。
- 新增种子编辑、自定义输入矩阵、注入开关、首次改写定位、键盘回放和输出逐拍追踪。无效矩阵会报告错误，不再静默替换输入。
- 新增 tests/model.test.js，可通过 node --test 运行独立回归测试。具体模型假设与指标迁移见 [README](README.md)。

以下是上一版的历史记录，表中指标和部分掩蔽规则仅适用于当时的版本。

## 2026-12-21 · SA 仿真与错误传播逻辑修复

### 总览表

| 编号 | 级别 | 文件 / 符号 | 问题摘要 |
| --- | --- | --- | --- |
| `SA-01` | 高 | `js/model.js` · `runPass()` | WS / IS 缺少有效计算窗口（`active`）门控，空闲拍误注入并传播虚假 `dirty`，导致 `R`、`Ŝ` 严重偏低及瞬态窗口外误报 |
| `SA-02` | 高 | `js/model.js` · `runPass()`, `simulateOnce()`；`js/app.js` · `metricsView()`；`index.html` | `transient` 模式下 `p_mac` 仍写死为 `p_pe × N`，与 `permanent` 严重度完全相同；改为统计实际受污染的活跃 MAC 数 `dirtyMacCount` |
| `SA-03` | 中 | `js/model.js` · `runPass()` | 逐周期记录 `pe.faulted` 被错写为 `!!(dA \|\| dW \|\| dS)`，导致非故障 PE 也被标为“注入瞬间” |
| `SA-04` | 中 | `js/model.js` · `ratio()`, `simulateOnce()` | 溢出为 `Infinity` / `NaN` 时 `ratio()` 返回 `1`，导致灾难性溢出故障强度 `M` 反常跌回 `1`；同时保护 `maxAbsGolden` 免受非有限值影响 |
| `SA-05` | 中 | `js/model.js` · `applyStuckAt()`, `runPass()` | 之前为躲开气泡而强制跳过 `x === 0`，导致真实稀疏/ReLU 矩阵中活跃拍的 `0.0` 无法触发 `stuck-at-1` |
| `SA-06` | 低 | `js/model.js` · `runPass()` | `injectedLogged` 死变量从未置 `true`，导致每次生效仿真都在 `res.log` 中误报“注入未生效” |
| `SA-07` | 低 | `js/model.js` · `generateAB()` | 注释称“换随机数据可得正负混合”，但实现固定只生成正数；保留 `seed === 37` 全正可复现，其它 seed 随机正负号 |
| `SA-08` | 低 | `js/app.js` · `defaultFaultCycle()`, `setFault()`, `sel-N` | 前后端 `transient` 默认 `cycle` 公式不一致（`N/2` vs `(N-1)/2`），且切换 PE 或 `N` 时旧 `faultCycle` 可能落出新活跃窗口 |
| `SA-09` | 低 | `js/app.js` · `PALETTE`, `FLOWS`, `renderArray()` | 边界流动箭头颜色未按 WS / OS / IS 实际流动操作数着色（WS 顶行向下为 `psum s`，IS 左列向右为 `psum s`） |

---

### 详细修改记录

#### SA-01：WS / IS 增加 `active` 有效计算窗口门控
- **问题 / 根因**：PE`(r, c)` 仅在 `tCycle = tau - r - c` 满足 `0 <= tCycle < N` 的 `N` 拍内执行有效 MAC，其余 `2N - 2` 拍为流水线气泡。OS 分支已使用 `active` 门控，但 WS 与 IS 漏掉了该判断。
- **修改内容**（[js/model.js](js/model.js)）：
  - 在 WS 与 IS 分支中显式计算 `tCycle = tau - r - c`、`active = (tCycle >= 0 && tCycle < N)`。
  - 将 `injectHere` 改为 `active && isTarget && (permanent || tau === injectCycle)`。
  - 将 `dS` 传染、污点计数与 `dirty` 记录统一门控为 `active`（WS / IS 的 `pes[i].dirty` 为 `!!(active && dS)`）。
  - 边界流入同步改为 `c === 0`（WS）用 `active ? A[tCycle][r] : 0`、`r === 0`（IS）用 `active ? B[c][tCycle] : 0`。
- **修复前后对比**（默认参数 `N=8, PE(2,3), bit=25, stuck-at-1, seed=37`）：
  - `WS/psum/permanent`：`writes=22, R=0.3636, Ŝ=5.80` → **`writes=8, R=1.0000, Ŝ=15.95`**
  - `IS/psum/permanent`：`writes=22, R=0.3636, Ŝ=5.73` → **`writes=8, R=1.0000, Ŝ=15.76`**
  - `WS/weight/permanent`：`writes=22`，69 个空闲拍误标 `dirty` → **`writes=8`，0 个空闲拍 `dirty`**
  - `IS/input/permanent`：`writes=22` → **`writes=8`，0 个空闲拍 `dirty`**
  - `WS/weight`、`IS/input` 在 `transient, cycle=0`（窗口外）：`p_pe=6/5, S=15.95/15.76, masked=false` → **`p_pe=0, p_out=0, p_mac=0, S=0, masked=true`**

#### SA-02：修正 `transient` 模式下的 `p_mac` 与 `C(p)` 口径
- **问题 / 根因**：`pMac` 之前固定写死 `pPe * N`，导致单拍瞬态故障与整段永久故障的 `p_mac`、`C(p)`、`S`、`Ŝ` 完全相等。
- **修改内容**（[js/model.js](js/model.js)、[js/app.js](js/app.js)、[index.html](index.html)）：
  - 在 `runPass()` 中新增 `dirtyMacCount`，仅在 `active && dS` 时累加。
  - 在 `simulateOnce()` 中：`permanent` 沿用拓扑口径 `p_mac = p_pe * N`（`p_min = N`，将范围 `C(p)` 与数据掩蔽 `R` 解耦）；`transient` 使用实际受污染的活跃 MAC 数 `p_mac = dirtyMacCount`（`p_min = 1`）。
  - `Cnorm` 公式调整为 `(pMac > 0 && pMax > pMin) ? (pMac - pMin) / (pMax - pMin) : 0`，并同步更新 `app.js` 兜底计算与 `index.html` 指标定义说明。
- **修复前后对比**（`N=8, PE(2,3), bit=25, stuck-at-1, transient, 默认 cycle=8`）：
  - `WS/input`：`p_mac=240, C=0.4603, S=20.52` → **`p_mac=30, C=0.0568, S=15.68`**（`p_out=5`）
  - `WS/weight`：`p_mac=48, C=0.0794, S=15.95` → **`p_mac=6, C=0.0098, S=15.12`**（`p_out=1`）
  - `WS/psum`：`p_mac=48, C=0.0794, S=15.95` → **`p_mac=6, C=0.0098, S=15.12`**（`p_out=1`）
  - `OS/input`：`p_mac=40` → **`p_mac=25`**（5 个 PE × `tau=8..12` 共 5 拍）
  - `OS/weight`：`p_mac=48` → **`p_mac=30`**（6 个 PE × 5 拍）
  - `OS/psum`：`p_mac=8` → **`p_mac=5`**（1 个 PE × 5 拍）
  - `IS/input` / `IS/psum`：`p_mac=40` → **`p_mac=5`**；`IS/weight`：`p_mac=240` → **`p_mac=30`**

#### SA-03：修正逐周期 `pe.faulted` 语义
- **问题 / 根因**：`pes[i].faulted` 曾写为 `!!(dA || dW || dS)`，导致下游被传播污染的 PE（如 `WS/input` 中共 232 次）和 `OS/psum` 瞬态结束后的残留拍都被误标为“注入瞬间”。
- **修改内容**（[js/model.js](js/model.js)）：
  - 新增 per-PE per-cycle 局部布尔变量 `faultTriggered`，仅在当前 PE 是目标故障点且本拍寄存器值被 `applyStuckAt` 实际改写时置 `true`。
  - 三个分支统一记录 `faulted: faultTriggered`。

#### SA-04：修正溢出时的 `ratio()` 与 `maxAbsGolden`
- **问题 / 根因**：`applyStuckAt` 将指数位翻成 `Infinity` / `NaN` 时，`ratio()` 中 `Number.isFinite(v)` 为 `false` 并错误返回 `1`，导致 `M = 1` 反而低于普通指数翻转（`M = 15`）。
- **修改内容**（[js/model.js](js/model.js)）：
  - `ratio(before, after)` 在 `!Number.isFinite(before) || !Number.isFinite(after)` 或 `!Number.isFinite(v)` 时返回 `BIG`（`1e30`）。
  - 计算 `maxAbsGolden` 时增加 `Number.isFinite(gv)` 保护，防止金标准包含非有限值时 `tol` 变为 `Infinity` / `NaN`。
- **修复前后对比**（`4×4`, `A=2.0e38`, `B=0.25`, `bit=23, dir=1`）：
  - `M=1` → **`M=1.000e+30`**

#### SA-05：允许对活跃拍内的 `0.0` 操作数注入 stuck-at
- **问题 / 根因**：`applyStuckAt` 之前判断 `x === 0` 即直接返回，且 `WS/input`、`IS/weight` 额外写了 `!== 0`，导致真实含零矩阵的有效 MAC 拍被误跳过。
- **修改内容**（[js/model.js](js/model.js)）：
  - 移除 `applyStuckAt` 中的 `|| x === 0`，仅保留 `!Number.isFinite(x)` 保护。
  - 移除 `WS/input` 的 `&& aIn !== 0` 和 `IS/weight` 的 `&& wIn !== 0`（气泡过滤已由 `SA-01` 的 `active` 窗口完成）。
- **验证结果**：`4×4` 全零 `A` 矩阵 + `bit=30, dir=1` 注入后，`applyStuckAt(0, 30, 1) === 2.0`，`changedWrites = 4` 且 `p_out > 0`。

#### SA-06：修复 `injectedLogged` 日志误报
- **问题 / 根因**：`injectedLogged` 从未置 `true`，每次仿真结束后都在 `res.log` 中误写“注入未生效”。
- **修改内容**（[js/model.js](js/model.js)）：
  - 在三分支各注入点首次发生改写时置 `injectedLogged = true`，并记录 `首次注入生效：PE(r,c).<reg> <before> → <after>。`。
  - 结尾兜底判断改为 `withFault && fault.enabled && stats.changed === 0`。
- **日志示例**（`WS/input/permanent, seed=37`）：
  - `{ t: 5, text: '首次注入生效：PE(2,3).input 0.090789 → 1.452629。' }`

#### SA-07：`generateAB()` 支持非默认种子生成正负混合数据
- **修改内容**（[js/model.js](js/model.js)）：
  - `seed === 37` 保持全正 `[0.090, 0.120]`，确保默认演示与所有回归断言完全可复现。
  - `seed !== 37` 时对每个元素随机赋予正负号（`rnd() < 0.5 ? -1 : 1`），与注释说明和“换一组随机数据”按钮语义一致。

#### SA-08：对齐 `transient` 默认 `cycle` 并自动保持在活跃窗口内
- **修改内容**（[js/app.js](js/app.js)）：
  - `defaultFaultCycle()` 改为与 `model.js` 一致的 `Math.floor((state.N - 1) / 2)`。
  - 新增 `ensureFaultCycleInWindow()`，在 `setFault(m, n)` 与 `sel-N` 变更时，若处于 `transient` 模式且旧 `faultCycle` 落在 `[m+n, m+n+N-1]` 之外，则自动重设回新 PE 的默认活跃拍。

#### SA-09：修正阵列动画边界流动箭头颜色
- **修改内容**（[js/app.js](js/app.js)）：
  - `PALETTE` 新增 `arrowS: 'rgba(253, 164, 175, 0.85)'`。
  - `FLOWS` 明确标出三种数据流在边界的实际流动操作数：
    - `WS: { right: 'a', down: 's' }`
    - `OS: { right: 'a', down: 'w' }`
    - `IS: { right: 's', down: 'w' }`

---

### 已知并保留的模型语义说明

1. **驻留寄存器 `transient` 语义**：`WS/weight` 与 `IS/input` 在 `transient` 模式下采用“单拍毛刺/读出瞬态”语义（仅影响注入当拍，之后重新从驻留阵列读取干净值）；`OS/psum` 因累加器反馈保留错误直至本 tile 结束。
2. **`OS/psum/permanent` 自掩蔽现象**：默认 `bit=25, stuck-at-1` 时，第 1 拍将 `s` 的 bit 25 置 1 后数值跳至 `~0.186`，后续 7 拍累加微小乘积时 bit 25 始终为 1，因此 `writes=8, changed=1, R=0.125, Ŝ=1.87`（低于瞬态 `R=1.0, Ŝ=15.09`），这是反馈累加器的真实物理行为，非代码错误。

---

### 验证结果

- `node --check js/model.js`：退出码 `0`
- `node --check js/app.js`：退出码 `0`
- `SA.Model.selfTest()`：**9/9 组全部通过（PASS）**
  1. 三种 dataflow 的 golden 都等于 A·B（最大归一化误差 `1.148e-8`）
  2. 九种组合的两套掩码符合 CONTRACT §9.6（18/18 断言通过）
  3. `applyStuckAt` 符号位、幂等性、零值翻转与位域映射正确
  4. 指标自洽（`p_pe=30, p_out=40, p_mac=240, Cnorm=0.460317, M=15, R=1, S=Ŝ=20.52381`）
  5. 九种组合均至少影响 1 个输出元素
  6. `fault.enabled=false` 时两套掩码与指标归零
  7. WS/IS 四个关键组合均满足 `writes=8, R=1`，空闲拍 0 污染
  8. `transient` 模式精确 `p_mac`（`WS/input=30, WS/weight=6, p_out=1`），且 9 种组合在 `cycle=0` 均归零并 `masked=true`
  9. `pe.faulted` 零误标、日志无误报、溢出 `M=1.000e+30`、全零矩阵 `bit=30, dir=1` 正常触发

### 当前 `N=8, PE(2,3), bit=25, stuck-at-1, seed=37` 全 18 组合实测表

| 模式 | 数据流 | 寄存器 | writes | changed | R | M | p_pe | p_mac | p_out | C(p) | S | Ŝ | maxAbsErr |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| permanent | WS | input | 8 | 8 | 1.0000 | 15.000 | 30 | 240 | 40 | 0.4603 | 20.52 | 20.52 | 1.93e-1 |
| permanent | WS | weight | 8 | 8 | 1.0000 | 15.000 | 6 | 48 | 8 | 0.0794 | 15.95 | 15.95 | 1.93e-1 |
| permanent | WS | psum | 8 | 8 | 1.0000 | 15.000 | 6 | 48 | 8 | 0.0794 | 15.95 | 15.95 | 5.20e-1 |
| permanent | OS | input | 8 | 8 | 1.0000 | 15.000 | 5 | 40 | 5 | 0.0635 | 15.76 | 15.76 | 1.35e+0 |
| permanent | OS | weight | 8 | 8 | 1.0000 | 15.000 | 6 | 48 | 6 | 0.0794 | 15.95 | 15.95 | 1.33e+0 |
| permanent | OS | psum | 8 | 1 | 0.1250 | 15.000 | 1 | 8 | 1 | 0.0000 | 15.00 | 1.87 | 1.86e-1 |
| permanent | IS | input | 8 | 8 | 1.0000 | 15.000 | 5 | 40 | 8 | 0.0635 | 15.76 | 15.76 | 2.01e-1 |
| permanent | IS | weight | 8 | 8 | 1.0000 | 15.000 | 30 | 240 | 48 | 0.4603 | 20.52 | 20.52 | 2.10e-1 |
| permanent | IS | psum | 8 | 8 | 1.0000 | 15.000 | 5 | 40 | 8 | 0.0635 | 15.76 | 15.76 | 7.16e-1 |
| transient | WS | input | 1 | 1 | 1.0000 | 15.000 | 30 | 30 | 5 | 0.0568 | 15.68 | 15.68 | 1.66e-1 |
| transient | WS | weight | 1 | 1 | 1.0000 | 15.000 | 6 | 6 | 1 | 0.0098 | 15.12 | 15.12 | 1.66e-1 |
| transient | WS | psum | 1 | 1 | 1.0000 | 15.000 | 6 | 6 | 1 | 0.0098 | 15.12 | 15.12 | 4.89e-1 |
| transient | OS | input | 1 | 1 | 1.0000 | 15.000 | 5 | 25 | 5 | 0.0470 | 15.56 | 15.56 | 2.01e-1 |
| transient | OS | weight | 1 | 1 | 1.0000 | 15.000 | 6 | 30 | 6 | 0.0568 | 15.68 | 15.68 | 1.82e-1 |
| transient | OS | psum | 1 | 1 | 1.0000 | 15.000 | 1 | 5 | 1 | 0.0078 | 15.09 | 15.09 | 6.85e-1 |
| transient | IS | input | 1 | 1 | 1.0000 | 15.000 | 5 | 5 | 1 | 0.0078 | 15.09 | 15.09 | 1.75e-1 |
| transient | IS | weight | 1 | 1 | 1.0000 | 15.000 | 30 | 30 | 6 | 0.0568 | 15.68 | 15.68 | 1.82e-1 |
| transient | IS | psum | 1 | 1 | 1.0000 | 15.000 | 5 | 5 | 1 | 0.0078 | 15.09 | 15.09 | 6.85e-1 |
