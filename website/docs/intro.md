---
id: intro
title: 项目简介
sidebar_position: 1
---

大语言模型（LLM）本身只是一个文本续写函数：你输入一段对话记录，它返回下一条回复。为了让模型独立完成修补软件缺陷这类多步任务，外围程序会在回复里识别“工具调用”（tool call，即模型按约定格式请求运行终端命令或读写文件），替模型执行该操作，再把执行结果追加回对话记录并再次调用模型。这个“调用模型、执行工具、追加结果、判断是否结束”的往复过程就是编程智能体的主循环（agent loop）。`agent-loop-dsl` 是一个建立在 [`pi-sdk`](https://github.com/earendil-works/pi) 之上的小型 TypeScript 库，用来把这类循环写成普通、可组合的函数。

一旦任务拉长，主循环就会撞上模型记忆容量的硬上限。每次调用模型时，程序都必须把开头的任务说明、历次模型回复和所有工具输出一并放进请求，而模型单次调用能接收的最大长度称为“上下文窗口”（context window，通常以词元 token 计，在英文代码与终端输出里大约三到四个字符折算一个 token）。在真实代码库里搜索文件、运行测试往往会产生数万行终端日志，几十轮交互之后，累积历史就会塞满整个窗口。为了继续工作，外围程序必须缩写、遮盖或裁掉一部分旧消息，这一步叫做“上下文压缩”（context compaction）。

## 现有榜单为什么难以归因

今天常见的编程智能体榜单（例如 SWE-bench 或 [FrontierHarness Eval](https://frontierharness.org)）比较的都是完整产品，业内常把模型之外的整套外围软件统称为“脚手架”（harness）。当 Claude Code、Codex、SWE-agent 或 Gemini CLI 在同一批题目上跑出不同分数时，背后其实有四件事同时发生了变化。各家产品的系统提示词（system prompt，即预先写给模型的行为说明）不同，暴露给模型的工具参数和输出截断规则不同，外层循环何时规划或何时停止不同，窗口快满时的压缩办法也不同。四个变量绑在一起评测，研究者很难判断某个分数差异究竟来自提示词技巧，还是来自某一种上下文压缩算法。

`agent-loop-dsl` 的做法是把底层不变的部分固定下来，只把“循环控制流”和“上下文压缩”留作可替换的 TypeScript 代码。所有风格共用同一套来自 `pi-sdk` 的模型客户端、同一段默认系统提示词，以及完全相同的四个基础工具（执行命令的 `bash`、读文件的 `read`、改文件的 `edit`、写文件的 `write`）。在这个统一底座之上，不同产品的控制流和压缩策略各自缩减为几行配置代码。研究者可以在固定模型与工具的前提下单独切换风格或窗口大小，直接测量某一种循环结构或压缩算子带来的影响。

## 两种风格的代码对照

下面两段真实代码分别取自仓库中的 `src/styles/swe-agent.ts` 与 `src/styles/codex.ts`。两段代码都调用 `agent(...)` 构造一个完整智能体程序，共享完全相同的模型请求方式和四个工具，区别只在于如何处理增长的对话历史。`swe-agent` 在每一轮发给模型的临时视图（`view`）里遮盖旧的工具输出，只保留最近五次结果，同时保留完整底稿不动。`codex` 则在每轮结束后的记忆整理阶段（`remember`）检查历史长度，一旦超过窗口的 90%，就让模型写一份交接摘要并替换掉旧对话。

```ts
// src/styles/swe-agent.ts
import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";

export default agent({ view: maskObservations({ keepLast: 5 }) });
```

```ts
// src/styles/codex.ts
import { agent } from "../agent";
import { codexCompact } from "../steps/compaction/codex";

export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

这两段代码返回的值具有完全相同的函数类型 `Program`，因此命令行运行器、测试套件和容器评测器可以用同一种方式加载它们。因为压缩步骤本身只是接收消息数组并返回新消息数组的普通函数，你还可以把 `swe-agent` 的视图遮盖与 `pi` 或 `codex` 的历史摘要拼在同一个智能体里。更复杂的控制流（例如先写计划、连续报错后插入反思提示，或者派生子智能体分步执行）也都在同一套函数接口中编写，无需修改底层运行器。所有与外部世界的交互都经过统一的守卫层记录，方便离线重放和统计成本。

## 快速上手与目录结构

仓库使用 [Bun](https://bun.sh) 作为 TypeScript 运行时与包管理器，自带的单文件命令行入口叫做 `dslh`。安装依赖后，你可以先在离线假环境上跑完单元测试，无需配置任何模型密钥即可验证循环、压缩与重放逻辑。若要在真实代码目录上运行一次任务，只需在 `.env` 文件里填好兼容 OpenAI 接口的服务地址（`OLLAMA_BASE_URL`）与密钥（`OLLAMA_API_KEY`），再传入任务描述文件、目标工作目录、风格名称和用于触发压缩的窗口大小。每次运行都会把模型调用、工具耗时和压缩前后的词元数写入日志目录。

```bash
bun install
bun run typecheck && bun test

# 在 ./repo 目录上用 pi 风格执行 task.md，将压缩参考窗口设为 65536 token
bun --env-file=.env src/cli.ts \
  --style pi \
  --model deepseek-v4.1-flash:1017 \
  --instruction task.md \
  --cwd ./repo \
  --window 65536 \
  --log runs/demo
```

整个仓库的代码按职责拆成几个很小的目录，阅读源码时可以顺着数据流从内向外看。建议从 `src/core/types.ts` 和 `src/loop.ts` 开始读起，这两处定义了全部数据结构与主循环骨架。核心类型和循环逻辑加起来不到两百行，具体产品的压缩细节则各自独立存放在单个文件里，互不耦合。

```text
src/core/       核心类型（World, IO, Ctx, Rewrite, Program）与守卫层（guard, tally）
src/loop.ts     五个角色组成的主循环与上下文溢出恢复分支
src/agent.ts    agent(spec) 构造器：编码智能体默认项、步骤串联与每轮闭包状态
src/steps/      可复用的单个步骤：init/ view/ think/ act/ stop/ remember/ compaction/ tools/
src/styles/     八种内置风格（pi, codex, claude-code, gemini-cli, swe-agent, plan-execute 及两种 codemode 变体）
src/lib/        消息辅助函数与编写压缩算子所需的公共词表
src/pi.ts       pi-sdk 适配层：模型解析、自动重试、四个编码工具与文件读取
src/cli.ts      dslh 命令行工具：参数解析、事件日志与会话落盘
test/           基于脚本化假环境（fakeIO）的离线测试套件
harbor/         在本地 Docker 中运行 FrontierHarness Eval v1.1 的适配器
```

如果你是第一次接触智能体代码，建议先读[核心概念与循环结构](./concepts.md)，弄清能力边界、五个循环角色以及 `view` 与 `remember` 的区别。想了解各家产品的上下文管理细节，可以直接阅读[内置风格与压缩算子](./styles.md)与[代码模式](./codemode.md)。准备自己动手修改控制流或编写新程序时，可以对照[四个层次改写循环](./changing-the-loop.md)中的可运行示例逐步尝试。若你关心静态分析、终止性边界与压缩契约的形式化范围，或者准备复现实验，请分别参阅[理论边界](./theory.md)、[运行、日志与评测实验](./running-and-experiments.md)与[相关工作](./related-work.md)。
