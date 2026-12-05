---
id: intro
title: 简介
sidebar_position: 1
---

# 简介

`agent-loop-dsl` 是一个构建在 [`pi-sdk`](https://github.com/earendil-works/pi) 之上的小型 TypeScript DSL：它将 coding agent 的主循环（agent loop）表达为由五个显式角色（`view → think → act → stop → remember`）组成的可组合程序，并将上下文压缩（context compaction）提升为循环内部的一等公民（`Rewrite`）。在同一套不到 500 行核心代码的原语之上，单个二进制 `dslh` 可以表达并运行 `pi`、`codex`、`claude-code`、`swe-agent`、`gemini-cli`、`openhands` 与 `plan-execute` 七种主流 loop / compaction 风格，并记录每一次模型调用、工具执行、文件读取与压缩事件。

## 为什么需要统一的程序空间

现有的 coding agent 评测榜单（例如 [FrontierHarness](https://frontierharness.org) 或 SWE-bench 榜单）通常把**完整产品**作为黑盒整体进行比较：当 Codex、Claude Code、SWE-agent 或 OpenHands 在同一基准上拉开差距时，观测到的分数同时混杂了四类完全不同的变量：

1. **System prompt 与指令工程**（如代码规范、仓库上下文注入、AGENTS.md / CLAUDE.md）；
2. **工具集与执行语义**（如 `bash` / `edit` / `read` 参数格式、输出截断规则、并行或串行执行）；
3. **外层控制流（Loop）**（如先规划后执行、连续报错后的反思提示、停止条件）；
4. **上下文管理策略（Compaction）**（如何时触发压缩、观测遮罩 vs. LLM 摘要、in-context vs. out-of-band 摘要、切分边界与原文保留策略）。

把不同系统的 loop 与 compaction 还原到**同一个可执行 DSL** 中，并固定底层的模型、system prompt 与工具集（均由 `pi-sdk` 统一提供），使得四件事成为可能：

- **受控对照实验（Controlled Comparison）**：在完全相同的模型、工具与提示词基座上，单独切换 `style` 与上下文窗口（如 64K 压力窗口对比 1M 对照窗口），隔离测量各家 compaction 与角色设计的真实贡献。
- **跨风格正交组合（Composition）**：由于观测遮罩（`view` 中的投影）、历史摘要（`remember` 中的破坏性重写）、前置规划（`init`）与错误反思（`remember`）具有统一的类型签名 `Rewrite`，不同产品的局部机制可以直接拼装为新策略（如 `plan-execute`）。
- **确定性重放与反事实分析（Replay & Counterfactual Evaluation）**：所有外部副作用均经过 `IO` 能力边界录制，可在不重跑容器环境的前提下重放前缀轨迹或定位单次压缩事件的退化（参见 PAIR, arXiv:2609.36526；TRACE, arXiv:2608.06503）。
- **面向程序空间的搜索与自我演化（Search & Self-Modification）**：候选策略只是一个导出了 `Program` 的 `.ts` 文件，评测器、计费统计与 `fuel` 终止界全部位于程序不可触及的宿主层，为后续自动搜索与受控自改写（RQ3 / RQ4）提供安全底座。

## 仓库结构速览

```text
src/core/       核心类型（World, IO, Ctx, Rewrite, Program, Event）与运行时守卫（fuel、record/replay、tally）
src/loop.ts     5 角色主循环（含 context overflow 自动转压缩分支）
src/agent.ts    agent(spec)：默认 coding agent 配置、角色数组串联、每轮运行闭包状态
src/steps/      原子步骤库：init/ view/ think/ act/ stop/ remember/ 以及 compaction/（每文件一个步骤）
src/styles/     7 种内置风格（pi, codex, claude-code, swe-agent, gemini-cli, openhands, plan-execute），各为单配置导出
src/lib/        消息辅助函数（stampAfter, handoffMessage）与 compaction 词表（defineCompaction, splitByTokens 等）
src/pi.ts       pi-sdk 适配层：模型解析（含 Ollama 推理映射）、重试、工具调用、readFile
src/cli.ts      dslh 命令行入口：参数解析、事件流落盘、SessionManager 会话记录
test/           基于脚本化 fake World 的离线确定性测试套件
harbor/         面向 FrontierHarness Eval v1.1 的 Harbor 容器评测适配器
```

## 阅读导航

| 文档 | 内容概要 |
| :--- | :--- |
| [核心概念](./concepts.md) | `World` / `IO`、`Ctx`、五角色数据流、`Rewrite` 与 `Program`，附单轮执行与架构分层图 |
| [设计逻辑与取舍](./design.md) | 为什么放弃受限 AST 与 5-slot 配置、capability 安全与 `fuel`、确定性重放、`Rewrite` 位置语义与 `pi-sdk` 边界 |
| [Compaction Styles](./compaction-styles.md) | 7 种内置风格的原版源码机制、DSL 实现代码与已知偏差说明 |
| [编写自己的 Style / Compaction](./writing-styles.md) | `defineCompaction` 教程、compaction 辅助词表详解与 `--program` 动态加载 |
| [运行与实验](./experiments.md) | `dslh` CLI 参数、日志格式、Harbor 适配器以及 FrontierHarness Eval v1.1 实验设计（RQ1–RQ4） |
| [相关工作](./related-work.md) | 上下文压缩、自改写智能体与类型化 Agent DSL 文献脉络及本项目定位 |
| [开发过程](./development.md) | 独立模型三轮代码与可读性审阅闭环，以及基于 `fakeIO` 的离线测试策略 |
