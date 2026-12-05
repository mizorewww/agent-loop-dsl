---
id: codemode
title: 代码模式（Code Mode）
sidebar_position: 4
---

在默认的直接工具调用模式下，语言模型每次想查看几个文件或跑两条命令，都必须发起一轮或多轮结构化工具调用，而每一次工具调用的完整原始输出都会原封不动地写进对话历史。如果一个命令打印了三千行测试日志，哪怕模型只需要其中最后两行报错信息，这三千行文本也会一直留在上下文里消耗窗口额度。“代码模式”（code mode，实现在 `src/steps/tools/codemode.ts` 与 `src/lib/sandbox.ts`）提供了另一种工具暴露方式：让模型直接写一段简短的 JavaScript 脚本，在沙箱里调用底层工具、处理返回值，最后只把筛选后的输出带回对话历史。

## 工具暴露层：direct、codemode-on 与 codemode-only

工具如何呈现给模型，在 `agent-loop-dsl` 里由 `AgentSpec` 上的 `tools` 字段控制（类型名 `Toolset`），它与五个循环角色正交，不需要改动 `loop.ts` 的任何一行代码。一个 `Toolset` 负责三件事：告诉 `llm` 这一轮向模型声明哪些工具定义（`declare`），往系统提示词末尾补充什么使用说明（`guidelines`），以及哪些工具调用由程序自己在本地拦截执行（`local`）。命令行工具 `dslh` 也提供了 `--tools direct|codemode-on|codemode-only` 参数，可以在不改代码的情况下覆盖任意内置风格的工具模式。

系统目前内置了三种配置。默认的 `direct`（`src/steps/tools/direct.ts`）把宿主环境的 `bash`、`read`、`edit`、`write` 四个工具原样声明给模型，所有调用直接走 `ctx.io.tool`。`codemode({ mode: "on" })`（对应命令行 `--tools codemode-on`）保留这四个直接工具，同时额外增加一个名为 `codemode` 的脚本执行工具，由模型自行决定何时写脚本批处理、何时直接调单个工具。`codemode({ mode: "only" })`（对应 `--tools codemode-only`，也是 `pi-codemode` 与 `swe-agent-codemode` 的默认配置）则只向模型声明 `codemode` 一个工具；此时如果模型试图直接调用未声明的 `bash`，`runTools` 会按标准协议返回 `Tool bash not found` 错误，引导模型把调用写进脚本里。

```ts
import { agent, codemode, direct, piCompact } from "./dsl";

// 默认模式：直接声明 bash、read、edit、write
export const directAgent = agent({ tools: direct, remember: piCompact() });

// 混合模式：保留四个直接工具，同时提供 codemode 工具用于批处理与过滤
export const hybridAgent = agent({ tools: codemode({ mode: "on" }), remember: piCompact() });

// 纯代码模式：模型只能通过 codemode 脚本访问底层工具
export const scriptOnlyAgent = agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
```

## QuickJS 沙箱与嵌套 IO 记录

当模型调用 `codemode` 工具时，它传入的参数是一段不带 Markdown 围栏的原始 JavaScript 源码（作为异步函数体执行，支持顶层 `await` 和 `return`）。程序通过 `@earendil-works/pi-codemode` 启动一个隔离的 QuickJS WebAssembly 沙箱来执行这段脚本（WebAssembly 是一种在严格内存隔离下运行代码的便携字节码格式）。沙箱内存上限为 256 MB，默认超时时间为 10 分钟，内部没有 Node.js 标准库、文件系统、网络接口或定时器。脚本接触外部世界的唯一办法，是调用沙箱注入的 `await tools.<name>(args)`（例如 `await tools.read({ path: "src/loop.ts" })` 或 `await tools.bash({ command: "bun test" })`）。

```js
// 模型传给 codemode 工具的一段示例脚本：运行测试并只返回失败行
const res = await tools.bash({ command: "bun test" });
const failing = res.output
  .split("\n")
  .filter((line) => line.includes("(fail)") || line.includes("error:"));
return { exitCode: res.exit_code, summary: failing.slice(0, 20).join("\n") };
```

虽然脚本运行在隔离的 WebAssembly 虚拟机内部，它发起的每一次嵌套工具调用依然严格穿过宿主的 `guard` 守卫层。在 `src/steps/tools/codemode.ts` 的 `runScript` 中，脚本第 `n` 次调用 `tools.<name>` 会被包装成一条普通 `ctx.io.tool` 请求，调用 ID 记为 `<codemode调用ID>/<n>`，并带上 `parent: call.id` 标记。这意味着脚本里调十次 `read` 就会诚实地消耗十点燃料、触发十条带缩进标记的 `tool` 事件，绝不会成为绕过预算统计的后门；一旦燃料耗尽（`OutOfFuel`），异常会被捕获并在关闭沙箱后立即向外抛出，防止脚本里的 `try/catch` 吞掉终止信号。

与此同时，整个脚本的外部执行被包裹在一次 `ctx.io.script(call, run)` 调用里。录制日志会先记下 `script` 条目，再按顺序记下里面所有的嵌套 `tool` 条目，最后填上脚本格式化后的最终输出（单次脚本输出默认截断上限为 `10,000` 词元，并且去掉了真实耗时字样以保持输出文本稳定）。重放时，只要脚本请求与录制记录匹配，`guard` 会跳过可能受时间或随机数影响的沙箱重跑，直接按序回放录下的嵌套工具事件、照常扣减燃料，并返回录下的脚本最终结果。对于上下文压缩而言，一次 `codemode` 调用在对话历史里只是一对普通的 `toolCall` 与 `toolResult`，遮盖与切点算法无需做任何特殊适配。至于 `pi` 和 `claude-code` 的文件追踪逻辑，则会通过正则识别脚本里形如 `tools.read({ path: "a.py" })` 的字面量路径（动态拼接出来的路径无法静态识别）。

## 实测观察：机制已跑通，默认提示下尚未节省上下文

代码模式在设计上的一个自然预期是“用脚本过滤大输出以节省上下文”：嵌套调用产生的长文本留在沙箱变量里，只有脚本 `return` 或 `console.log` 的简短结论进入对话历史。为了检验模型在真实任务中会不会主动这样做，`src/core/run.ts` 的 `tally()` 专门统计了两个字符数指标：`nestedResultChars`（所有嵌套工具返回给脚本的原始文本总长度）和 `outputChars`（脚本最终输出并真正进入模型上下文的文本总长度），并在 `summary.json` 中计算两者的比值 `outputToNestedRatio = outputChars / nestedResultChars`。只有当这个比值明显小于 `1.0` 时，代码模式才真正起到了压缩工具输出的作用。

在基于 `deepseek-v4.1-flash:1017`（开启 `thinking: max`）的两组端到端实测中，代码模式的沙箱执行、嵌套工具调用和容器独立二进制打包全部工作正常，任务也都顺利通过测试，但模型并没有主动过滤输出。在本地端到端测试（`pi-codemode`）中，模型写了 10 段脚本、发起 11 次嵌套工具调用，`nestedResultChars` 为 `10,025`，而打印回上下文的 `outputChars` 反而略高，达到 `10,317`（`outputToNestedRatio = 1.0291`）。在 FrontierHarness Eval 的 `terminal-bench/regex-log` 容器冒烟测试中（得分 `1.0`），模型写了 13 段脚本、发起 20 次嵌套调用，`nestedResultChars` 为 `5,632`，`outputChars` 为 `5,659`（`outputToNestedRatio = 1.0048`）。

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

检查这些运行日志里的脚本源码可以看到，该模型几乎每次都写出先调用 `tools.bash` 再原样 `console.log` 打印结果的透传代码，加上 `Script completed` 等少量包装头后，输出与嵌套输入之比就稳定在 `1.0` 左右。这说明把工具接口换成 JavaScript 沙箱只是提供了表达过滤逻辑的通道，并不等于模型会自动写出精简输出的脚本。在后续对比实验中，是否需要更明确的脚本过滤指令，或者代码模式在批处理多步调用上能否减少轮次，都需要依靠 `outputToNestedRatio` 和峰值上下文指标如实测量。
