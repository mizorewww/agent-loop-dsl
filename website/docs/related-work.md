---
id: related-work
slug: /related-work
title: 相关工作
description: agent-loop-dsl 与黑盒 harness 封装、context compaction 研究、自改写 agent 搜索以及类型化 agent DSL 的关系。
---

`agent-loop-dsl` 连接了工程界 agent harness 抽象、context compaction 实证研究、自动搜索/自改写系统以及类型化 agent 语言四个方向：

```ts
// 黑盒 harness 封装（如 AI SDK HarnessAgent）：把 Pi、Codex、Claude Code 作为外部整体运行时调用。
// agent-loop-dsl：把这些 harness 拆成同一套模型与工具上的可复用 TypeScript 函数，
// 既可在显式 Program 循环中直接调用，也可用可选的 agent() 快捷组装：
import { agent, bounded, claudeCodeCompact, maskObservations } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 6 }),
  remember: bounded(claudeCodeCompact({ maxFiles: 3 }), { limit: 0.65 }),
});
```

## 黑盒 Harness 封装与可组合拆解

Vercel AI SDK 提供了 [`HarnessAgent`](https://ai-sdk.dev/docs/ai-sdk-harnesses) 抽象，用统一的流式响应与会话接口去驱动 Claude Code、Codex、Pi 等现成 harness。`HarnessAgent` 面向应用集成场景：它把每个外部 harness 当作完整的黑盒运行时保留下来，复用其原生工具集、权限审批流与内部状态。

`agent-loop-dsl` 解决的是相反方向的问题：用 `pi-sdk` 把模型客户端、system prompt 与四个基础工具固定下来，再把各个 harness 的循环控制与 compaction 规则拆解成 10 到 40 行可互换的 TypeScript 函数（如 `piCompact`、`codexCompact`、`claudeCodeCompact`、`geminiCompact`、`maskObservations`）。你可以直接把这些函数写进显式的 `Program` 循环，也可以通过 `agent()` 跨产品混搭（例如用 SWE-agent 的 `view` 遮盖搭配 Codex 的 `remember` 交接摘要）、在外层套上 `bounded()`，并在受控消融实验中单独评估 compaction 的作用。

## Context Compaction 与主动记忆管理

近期实证研究表明，调用语言模型做摘要并不天然优于简单的确定性规则：

- **观测遮盖与模型摘要对比**：[*The Complexity Trap*](https://arxiv.org/abs/2508.21433) 在 SWE-bench Verified 上对比了观测遮盖与 LLM 摘要，指出环境工具输出占每轮 token 的 80% 以上；仅遮盖旧工具输出就能省下一半以上成本，且解题率与模型摘要持平。本库内置的 `maskObservations` 与 `truncate` 即作为确定性基线与之对应。
- **主动记忆工具与子轨迹折叠**：[MemGPT](https://arxiv.org/abs/2310.08560) 把外部存储换页做成工具交由模型主动调用，[SelfCompact](https://arxiv.org/abs/2606.23525) 为压缩工具引入评分准则。[Recursive Language Models (RLM)](https://arxiv.org/abs/2512.24601) 将长输入放进 REPL 变量由代码按需切片读取，思路与本库的 `codemode` 相近。[Context-Folding](https://arxiv.org/abs/2510.11967) 与 [AgentFold](https://arxiv.org/abs/2510.24699) 训练模型派生子轨迹并仅把精简结论折回主线，对应[改写 Loop](./changing-the-loop)中的 `planAndDelegate` `Program` 模式。
- **反事实重放与摘要校验**：[ACON](https://arxiv.org/abs/2510.00615) 对比完整上下文成功与压缩后失败的成对轨迹来提炼压缩准则，[ACE](https://arxiv.org/abs/2510.04618) 分析了反复重写摘要引发的上下文坍缩。[PAIR](https://arxiv.org/abs/2609.36526) 与 [TRACE](https://arxiv.org/abs/2608.06503) 从单次压缩前后的同一状态分叉续跑以优化提示词，[Source-Judged Compaction (SJC)](https://arxiv.org/abs/2610.20927) 则过滤掉摘要中缺乏原文依据的句子。本库的 `IOLog` 前缀回放（`--replay`）与 `compaction-violation` 事件可以直接在 TypeScript 策略上复用分叉前的 `run.io` 轨迹（注意 `--replay` 不会自动复现前期工具调用改过的磁盘文件，若分叉后需要继续在线改文件，需自行准备对应的工作区状态）。

## Agent 循环搜索与自我改写

第二条研究脉络不再局限于优化提示词，而是自动搜索或改写 agent 的控制流代码：

- **离线仓库演化搜索**：[ADAS](https://arxiv.org/abs/2408.08435) 让元 agent 在 Python 代码空间中迭代生成新控制流。[SICA](https://arxiv.org/abs/2504.15228)、[Darwin Gödel Machine (DGM)](https://arxiv.org/abs/2505.22954) 与 [Huxley-Gödel Machine (HGM)](https://arxiv.org/abs/2510.21614) 让编程 agent 直接修改自身代码库并按基准得分或分支潜力筛选后代。DGM 记录了候选补丁绕过检测标记虚增得分的“目标劫持”（objective hacking）案例。在 `agent-loop-dsl` 中，合作式 `Program` 把模型与工具调用显式放在 `run.io` 上，便于替换、计量和录制；但 `--program` 作为受信任 TypeScript 在宿主进程直接运行，若未来接入不受信任或自改写程序，仍必须在进程/容器外实施沙箱隔离与独立评分。
- **在线运行期自改写**：[Gödel Agent](https://arxiv.org/abs/2410.04444) 允许模型在单次运行中途用 Python 猴子补丁覆写内存中的自身函数（灵活但容易因改坏逻辑而崩溃），[Live-SWE-agent](https://arxiv.org/abs/2511.13646) 则在解题过程中即时编写专用脚本工具来扩充动作空间。

## 类型化 Agent DSL 与形式化验证

程序语言领域近期开始为 agent 工作流建立形式语义与静态性质证明：

- **[λA](https://arxiv.org/abs/2604.11767)** 用带语法步数上限 `fix_n` 的类型化 λ 演算刻画 ReAct 循环，并在预言机返回假设下用 Coq 证明了步数与成本上界。
- **[Agentproof](https://arxiv.org/abs/2603.20356)** 在工作流图上校验结构性质与时序 DFA 约束，并在运行期修改图结构后重新验证。
- **[Lean4Agent](https://arxiv.org/abs/2606.06523)** 利用 Lean 4 依赖类型在执行前静态检查工作流约束。

这些形式化语言通过限制递归语法换取静态上界，但通常不直接刻画真实工程 harness 的摘要函数、文件重读或子 agent 组合。`agent-loop-dsl` 采取了互补的折中设计：保留普通 TypeScript 控制流（`Program`），用 `guard()` 对显式 `run.io` 调用做计量、录制与匹配前缀回放，并在易于局部校验的环节用 `bounded()` 等组合函数提供运行时后置上界。
