---
id: related-work
title: 相关工作
sidebar_position: 8
---

`agent-loop-dsl` 与三类近期研究直接相关：上下文压缩、自动搜索或自改写脚手架，以及带类型的智能体 DSL。现有工作多聚焦其中一端，例如调优摘要提示词、搜索无约束 Python 代码或证明受限语法。本仓库把完整 TypeScript 函数组合、确定性重放和运行时后置契约放在同一套底座上，便于同时验证这三类问题。

## 上下文压缩与主动记忆管理

关于长任务如何管理上下文，实证研究表明语言模型摘要并不总是优于确定性规则。[*The Complexity Trap*](https://arxiv.org/abs/2508.21433) 在真实缺陷基准 SWE-bench Verified 上对比了观测遮盖与模型摘要。研究发现工具输出占每轮词元数的八成以上，仅遮盖旧观测就能省下一半以上费用，且通过率与模型摘要相当。本仓库内置的 `maskObservations` 与 `truncate` 基线即对照这一发现设计。

另一批系统把记忆管理做成工具交给模型自己调用。[MemGPT](https://arxiv.org/abs/2310.08560) 让模型通过工具把文本换入或换出外部存储，[SelfCompact](https://arxiv.org/abs/2606.23525) 则为压缩工具配有触发准则。[Recursive Language Models (RLM)](https://arxiv.org/abs/2512.24601) 把长输入存入交互环境（REPL）变量供代码切片读取。此外，[Context-Folding](https://arxiv.org/abs/2510.11967) 与 [AgentFold](https://arxiv.org/abs/2510.24699) 训练模型派生子轨迹并折回简短结论，对应前文第四层次的子智能体折叠示例。

为了定位有损压缩造成的问题，多篇近期工作利用重放轨迹做分支对比。[ACON](https://arxiv.org/abs/2510.00615) 对比完整上下文成功与压缩后失败的成对记录，提炼自然语言摘要指南。[PAIR](https://arxiv.org/abs/2609.36526) 与 [TRACE](https://arxiv.org/abs/2608.06503) 从单次压缩的同一状态分叉续跑，对比压缩与不压缩的后续结果来修正提示词。[Source-Judged Compaction](https://arxiv.org/abs/2610.20927) 发现不少失误源于摘要模型凭空编造推断，因此过滤掉无原始依据的句子。本仓库的 `IOLog` 重放与 `compaction-violation` 事件，可直接在可执行 TypeScript 策略上支持这类分叉实验。

## 智能体脚手架搜索与自我改写

第二类工作不再只调提示词，而是自动改写智能体的控制代码。[ADAS](https://arxiv.org/abs/2408.08435) 让元智能体在图灵完备的 Python 空间中迭代编写新智能体。[SICA](https://arxiv.org/abs/2504.15228)、[DGM](https://arxiv.org/abs/2505.22954)（Darwin Gödel Machine）与 [HGM](https://arxiv.org/abs/2510.21614) 让智能体直接修改自身仓库，按得分或后代分支表现筛选版本。DGM 也记录了候选代码绕过检测标记来虚增得分的“目标劫持”（objective hacking），因此评分器和预算必须独立于候选代码。

在单次任务中途在线修改自身逻辑的系统相对较少。[Gödel Agent](https://arxiv.org/abs/2410.04444) 允许模型在运行期用 Python 猴子补丁覆盖内存中的自身函数，灵活但容易因改坏逻辑而崩溃。[Live-SWE-agent](https://arxiv.org/abs/2511.13646) 从精简终端循环出发，在解题中途编写专用脚本工具来扩充动作集。`agent-loop-dsl` 则把候选代码限制在只握有 `run.io` 的 `Program` 函数内，将验证器、燃料上限和重放日志留在宿主侧。

## 类型化智能体 DSL 与工作流验证

程序语言领域近期也开始为智能体循环建立形式语义与静态检查。[λA](https://arxiv.org/abs/2604.11767) 用带步数上限 `fix_n` 的类型化 λ 演算描述推理与工具交替的 ReAct 循环，并在 Coq 中证明了步数与成本上界。[Agentproof](https://arxiv.org/abs/2603.20356) 在工作流图上校验结构与时序性质，并指出运行期改图会使原有静态保证失效，每次修改后都需重新验证。[Lean4Agent](https://arxiv.org/abs/2606.06523) 则用依赖类型（可依赖运行期数值的类型）在执行前检查工作流约束。

这些形式化语言在受限循环上建立了清晰的静态性质，但一般不刻画真实工程产品的摘要算子或子智能体组合。`agent-loop-dsl` 采取了互补的工程取舍：保留完整 TypeScript 组合能力，放弃在外部模型预言机下不可判定的静态停机证明。系统依靠宿主 `guard` 门控、规划中的 AST 守卫性警告，以及 `bounded` 这类库层面的后置契约来约束运行。配合确定性的 `IOLog` 重放，这套机制既能执行明确的运行时边界，也便于实测对比不同压缩规则的表现。
