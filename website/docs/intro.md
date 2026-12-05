---
id: intro
title: 项目简介
sidebar_position: 1
---

大语言模型（LLM）本身是一个无状态的文本续写函数。你把一段对话历史发给它，它只返回下一条回复，本身不能运行程序或修改磁盘文件。要让模型独立修补软件缺陷，外围程序需要在回复里识别“工具调用”（tool call）。工具调用是模型按约定格式发出的结构化请求，比如请求运行一条命令或读取某个文件。

外围程序在本地执行这些请求，把输出追加回对话历史，然后再次调用模型。这个“请求模型、执行工具、追加输出、判断是否完成”的往复过程叫做主循环（agent loop）。[`pi-sdk`](https://github.com/earendil-works/pi) 是一个提供模型客户端和终端编程工具的开源 TypeScript 工具包。`agent-loop-dsl` 建立在 `pi-sdk` 之上，把智能体循环写成普通、可组合的函数。

当任务步骤变多时，每次调用都要重发先前对话与输出，很快接近单次请求上限。这个最大长度叫“上下文窗口”，按词元（token，约三到四个英文字符）计量。代码搜索与测试会产生大量日志。因此外围程序必须缩写、遮盖或删掉部分旧消息，这一步叫“上下文压缩”（context compaction）。

## 现有榜单为什么难以归因

常见的编程智能体榜单（如 SWE-bench 和 [FrontierHarness Eval](https://frontierharness.org)）评测的都是完整产品。业内把模型之外的整套外围控制软件统称为“脚手架”（harness）。不同脚手架产品跑出不同分数时，往往有四处设计同时发生了变化。

第一，各家产品的“系统提示词”（system prompt，即预先给模型的行为指令）不同。第二，暴露给模型的工具参数和输出截断规则不同。第三，外层循环何时规划或停止的控制流不同，第四则是窗口快满时的压缩办法不同。四个变量绑在一起评测，研究者很难判断得分差异来自提示词写法，还是来自某一种压缩规则。

`agent-loop-dsl` 把底层共用的部分固定下来，只把循环控制流和上下文压缩留作可替换代码。所有风格共用同一个 `pi-sdk` 模型客户端、同一段默认系统提示词和相同的四个编程工具。这四个工具是执行命令的 `bash`、读文件的 `read`、改文件的 `edit` 和写文件的 `write`。在这个固定底座上，研究者可以单独切换风格或收紧窗口大小，直接测量某一种循环或压缩规则的影响。

## 两种风格的代码对照

下面两段真实代码取自仓库中的 `src/styles/swe-agent.ts` 与 `src/styles/codex.ts`。两段代码都调用 `agent(...)` 构造完整智能体，共用相同的模型请求方式和四个工具。它们的唯一区别是如何处理不断增长的对话历史。

`swe-agent` 在每轮发给模型的临时视图（`view`）里遮盖早期工具输出。模型每轮只看到最近五条完整工具结果，而保存下来的历史原件保持不变。`codex` 则在每轮结束后的记忆更新阶段（`remember`）检查历史长度。一旦历史超过窗口的 90%，`codex` 就让模型写一份交接摘要来替换旧对话。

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

这两份文件都导出同一个函数类型 `Program`（输入任务文本和运行环境，输出执行结果）。命令行工具、离线测试套件和容器评测脚本都用同一种方式加载 `Program`。压缩步骤本身只是处理消息数组的普通函数，因此你可以把视图遮盖和历史摘要拼进同一个智能体。先写计划、连续报错后插入提示，或者调用子智能体分步执行，也都使用同一套函数接口。每次外部调用都会经过宿主侧的统一包装层，自动统计词元开销并支持离线重放。

## 快速上手与目录结构

仓库使用 [Bun](https://bun.sh) 作为运行时与包管理器，命令行入口叫做 `dslh`。安装依赖后即可直接运行离线测试。测试套件运行在脚本模拟的假环境（`fakeIO`）上，不需要配置任何模型密钥。

要在本地目录运行真实任务，先在 `.env` 中填入兼容 OpenAI 协议的地址 `OLLAMA_BASE_URL` 和密钥 `OLLAMA_API_KEY`。接着指定任务文件、目标目录、风格名以及触发压缩所参考的 `--window` 词元数。运行结束后，`--log` 目录下会生成按行记录事件的 JSONL 日志和汇总统计文件。

```bash
bun install
bun run typecheck && bun test

# 在 ./repo 目录上用 pi 风格执行 task.md，将压缩参考窗口设为 65536 词元
bun --env-file=.env src/cli.ts \
  --style pi \
  --model deepseek-v4.1-flash:1017 \
  --instruction task.md \
  --cwd ./repo \
  --window 65536 \
  --log runs/demo
```

仓库源码按职责拆成几个小目录，核心类型和主循环加起来不到两百行。阅读源码可以先看 `src/core/types.ts` 和 `src/loop.ts`，它们定义了全部消息流转结构。各产品的压缩规则以及用脚本调工具的“代码模式”（codemode）则各自存放在独立文件里。

```text
src/core/       核心类型（World, IO, Ctx, Rewrite, Program）与守卫统计层（guard, tally）
src/loop.ts     五个角色组成的主循环与上下文溢出恢复分支
src/agent.ts    agent(spec) 构造器：编码智能体默认项、步骤串联与每轮闭包状态
src/steps/      可复用的单个步骤：init/ view/ think/ act/ stop/ remember/ compaction/ tools/
src/styles/     八种内置风格（pi, codex, claude-code, gemini-cli, swe-agent, plan-execute 及两种 codemode 变体）
src/lib/        消息辅助函数与编写压缩算子所需的公共函数
src/pi.ts       pi-sdk 适配层：模型解析、自动重试、四个编码工具与文件读取
src/cli.ts      dslh 命令行工具：参数解析、JSONL 事件日志与会话记录
test/           基于脚本化假环境（fakeIO）的离线测试套件
harbor/         在本地 Docker 中运行 FrontierHarness Eval v1.1 的适配器
```

第一次阅读时，建议先看[核心概念与循环结构](./concepts.md)，了解外部调用接口、五个循环角色及 `view` 与 `remember` 的区别。想对比各内置风格的历史压缩方式或脚本工具调用，请阅读[内置风格与压缩算子](./styles.md)与[代码模式](./codemode.md)。准备自己修改控制流时，可以对照[四个层次改写循环](./changing-the-loop.md)中的示例逐步尝试。关于静态检查边界、压缩体积保证（压缩契约）和容器评测复现，请参阅[理论边界](./theory.md)、[运行、日志与评测实验](./running-and-experiments.md)与[相关工作](./related-work.md)。
