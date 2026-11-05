# 脉动阵列错误传播模拟器

https://atoposyz.github.io/systolic-fault-sim/

在二维脉动阵列（Systolic Array）上逐周期模拟一次 GEMM，注入单比特 stuck-at 故障，
演示错误如何沿数据流"复制 + 累加"传播。区分两个空间：

- **阵列空间**（哪些 PE 的累加器被污染）
- **输出空间**（哪些输出元素算错）

WS 的 psum 是自上而下流经每个 PE 的部分和流，所以 PE(m,n) 出错会污染经过它的所有部分和，
覆盖该列的全部输出行——这也是本演示与"右下矩形"直觉不同的关键。

- 纯静态、无构建、无依赖，双击 index.html 即可离线打开
- 三种 dataflow（WS/OS/IS）× 三种寄存器（input/weight/psum）
- 数据种子固定为 37（可复现）
