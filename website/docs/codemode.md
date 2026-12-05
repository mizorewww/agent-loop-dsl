---
id: codemode
title: 代码模式（Code Mode）
sidebar_position: 4
---

在默认的直接调用模式下，模型每读几个文件或跑两条命令，就要发起一轮或多轮工具调用。每次工具调用返回的全部原始文本都会直接写进对话历史。假如测试命令打印了三千行日志，哪怕模型只需要最后两行报错，这三千行文本也会一直留在上下文中。“代码模式”（code mode，位于 `src/steps/tools/codemode.ts` 与 `src/lib/sandbox.ts`）提供了另一种做法。模型编写一段简短的 JavaScript 脚本，在沙箱内调用工具并筛选结果，只把最终输出带回对话历史。

## 工具暴露层：direct、codemode-on 与 codemode-only

工具如何呈现给模型，由 `AgentSpec` 上的 `tools` 字段（类型为 `Toolset`）配置。这个配置与五个循环角色彼此独立，不需要改动 `src/loop.ts`。`Toolset` 包含三部分：`declare` 决定向模型声明哪些工具参数，`guidelines` 向系统提示词补充用法说明，`local` 则映射由程序本地实现的工具。命令行参数 `dslh --tools` 也可以在不改源码的情况下切换 `direct`、`codemode-on` 或 `codemode-only`。

代码库内置了三种工具配置。默认的 `direct`（`src/steps/tools/direct.ts`）直接声明四个基础工具，并把每次调用交给 `ctx.io.tool`。`codemode({ mode: "on" })` 保留四个直接工具并新增 `codemode` 工具，让模型按需选择单步调用或脚本批处理。`codemode({ mode: "only" })` 是 `pi-codemode` 与 `swe-agent-codemode` 的配置，只向模型声明 `codemode` 一个工具。此时若模型直接调用未声明的 `bash`，`runTools` 会返回 `Tool bash not found`，引导模型改用脚本调用。

```ts
import { agent, codemode, direct, piCompact } from "./dsl";

// 默认模式：直接声明 bash、read、edit、write
export const directAgent = agent({ tools: direct, remember: piCompact() });

// 混合模式：保留四个直接工具，同时提供 codemode 工具用于批处理与过滤
export const hybridAgent = agent({ tools: codemode({ mode: "on" }), remember: piCompact() });

// 纯脚本模式：只声明 codemode，底层工具统一在脚本内调用
export const scriptOnlyAgent = agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
```

## QuickJS 沙箱与嵌套调用记录

模型调用 `codemode` 时，传入一段不带代码块标记的原始 JavaScript 源码。源码作为异步函数体执行，支持顶层 `await` 和 `return`。运行器通过 `pi-codemode` 启动一个 QuickJS WebAssembly 沙箱（在隔离线性内存中执行的字节码环境）。沙箱内存上限为 256 MB，超时上限为 10 分钟，不提供 Node.js 接口、文件系统、网络或定时器。脚本只能通过 `await tools.<name>(args)` 访问宿主工具，例如调用 `tools.read` 读取文件。

```js
// 模型传给 codemode 的示例脚本：运行测试并只返回失败摘要
const res = await tools.bash({ command: "bun test" });
const failing = res.output
  .split("\n")
  .filter((line) => line.includes("(fail)") || line.includes("error:"));
return { exitCode: res.exit_code, summary: failing.slice(0, 20).join("\n") };

// 对话历史里只会写入一条脚本结果（res.output 的完整长日志不会进入 messages）：
// "Script completed\nOutput:\n{\"exitCode\":1,\"summary\":\"...\"}"
```

尽管脚本运行在虚拟机内部，它发起的每次嵌套工具调用仍然穿过宿主的 `guard`。在 `runScript` 中，第 `n` 次嵌套调用会转为一次 `ctx.io.tool` 请求，编号记为 `<外层ID>/<n>` 并带上 `parent` 标记。因此脚本循环调用十次 `tools.read`，就会扣减 10 点燃料并记录十条嵌套 `tool` 事件。一旦某次嵌套调用耗尽燃料抛出 `OutOfFuel`，`runScript` 会立即关闭沙箱停止虚拟机。随后它等待已发出的嵌套调用全部结束，再向外重新抛出异常，防止脚本用 `try/catch` 吞掉错误。

整段脚本的外部执行由一次 `ctx.io.script(call, run)` 包裹。录制时，`guard` 按顺序写入外层 `script` 与各条嵌套 `tool` 记录。脚本结束后，它再保存格式化输出（默认上限 10,000 词元，不含耗时文本）。重放时，只要脚本与嵌套记录全部匹配，`guard` 就跳过 QuickJS，直接回放嵌套事件、扣减燃料并返回保存的结果。

在对话历史 `Messages` 中，一次 `codemode` 调用仍然只是普通的一对 `toolCall` 和 `toolResult`。因此 `maskObservations` 和 `splitByTokens` 等压缩步骤无需特殊分支即可直接处理。在追踪读写文件清单时，`src/lib/msg.ts` 中的 `fileOps` 会用正则扫描脚本源码，提取 `tools.read({ path: "a.py" })` 这类字面量路径。由变量动态拼接出的路径无法在静态扫描时识别。

## 实测观察：机制已跑通，默认提示下未缩减输出

代码模式常被期望用来在脚本内过滤长日志，减少进入上下文的字符量。为了检验实际效果，`src/core/run.ts` 中的 `tally()` 记录了两个字符总数。`nestedResultChars` 统计嵌套工具返回给脚本的原始字符数，`outputChars` 统计脚本写回对话历史的字符数。`summary.json` 会输出两者的比值 `outputToNestedRatio`：明显小于 `1.0` 代表浓缩了输出，接近 `1.0` 则代表几乎原样转发。

在 `deepseek-v4.1-flash:1017`（开启 `thinking: max`）的两组端到端测试中，沙箱、嵌套计费和 Linux 二进制均正常工作并解出了题目。不过两组测试的比值都停留在 `1.0` 附近。本地 `pi-codemode` 任务共运行 10 段脚本和 11 次嵌套调用，`nestedResultChars` 为 `10,025`，`outputChars` 为 `10,317`（比值 `1.0291`）。容器中的 `regex-log` 测试运行了 13 段脚本和 20 次嵌套调用，`nestedResultChars` 为 `5,632`，`outputChars` 为 `5,659`（比值 `1.0048`）。

```json
{
  "style": "pi-codemode",
  "model": "deepseek-v4.1-flash:1017",
  "thinking": "max",
  "exit": "completed",
  "turns": 14,
  "codemode": {
    "scripts": 13,
    "scriptErrors": 0,
    "nestedCalls": 20,
    "outputChars": 5659,
    "nestedResultChars": 5632,
    "outputToNestedRatio": 1.0048
  }
}
```

检查录制的脚本源码可以看到原因：该模型几乎每轮都调用 `await tools.bash(...)`，然后直接用 `console.log` 打印完整输出。加上 `Script completed` 标题行后，进入上下文的字符数略高于原始嵌套结果。可见提供 JavaScript 沙箱只是打通了过滤输出的机制，在默认提示词下该模型仍习惯直接打印全文。后续实验可结合 `outputToNestedRatio` 与峰值上下文指标，测试显式过滤指令或多步批处理能否改变这一习惯。
