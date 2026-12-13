---
id: cli-and-logs
slug: /reference/cli-and-logs
title: 命令行、事件与日志
description: dslh 命令行参数、退出码、环境变量、events.jsonl 事件结构与 summary.json 字段完整参考。
---

`dslh`（源码位于 `src/cli.ts`，编译产物为 `dist/dslh`）用于在单条任务说明上运行一个内置 style 或自定义 TypeScript `Program`：

```bash
dslh --style <pi|codex|claude-code|swe-agent|gemini-cli|plan-execute|swe-agent-bounded|none|truncate|pi-codemode|swe-agent-codemode> | --program <file.ts>
     --instruction <file> --model <provider/id | endpoint model id> [--window <tokens>] [--fuel 3000]
     [--thinking off|minimal|low|medium|high|xhigh|max] [--tools direct|codemode-on|codemode-only]
     [--bounded <limit>] [--log <dir>] [--cwd <dir>] [--timeout-ms N]
     [--record <file>] [--replay <file>]
     endpoint model: [--base-url URL] [--context-window N] [--max-tokens N] [--reasoning on|off]
                     [--thinking-levels LIST] [--price-input X] [--price-cached-input X] [--price-output X]
```

## 命令行参数

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `--style <name>` | 与 `--program` 二选一必填 | `styles` 中的内置 style 名称（`pi`、`codex`、`claude-code`、`swe-agent`、`gemini-cli`、`plan-execute`、`swe-agent-bounded`、`none`、`truncate`、`pi-codemode`、`swe-agent-codemode`）。 |
| `--program <file.ts>` | 与 `--style` 二选一必填 | 自定义 TypeScript 模块路径，需导出 `program(dsl): Program`（优先）或 `default: Program`。以**受信任代码**在宿主进程中直接 `import()` 执行，不做沙箱隔离。 |
| `--instruction <file>` | 必填 | 存放任务说明文本的文件路径。 |
| `--model <spec>` | 必填 | `<provider>/<id>` 从 `pi-ai` 内置目录解析；其他 ID 视为兼容 OpenAI 接口上的模型（见下方“接口模型配置”）。 |
| `--window <N>` | 模型的上下文窗口 | 通过 `run.window` 传给程序的目标窗口 token 数（供 compaction 触发器与 `bounded()` 使用）。 |
| `--fuel <N>` | `3000` | `guard()` 允许的最大计费 `run.io` 调用次数（`llm`、`tool`、`readFile`、`script` 及脚本嵌套 `tool`；`io.emit` 免费），耗尽时抛出 `OutOfFuel`。不拦截纯 JS 死循环或绕过 `run.io` 的调用。 |
| `--thinking <level>` | `max` | 作用于全部模型调用的推理档位：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。 |
| `--tools <mode>` | style 自身设置（`direct`） | 通过 `run.tools` 传入工具暴露模式：`direct`、`codemode-on` 或 `codemode-only`（`agent()` 自动采用；自定义 `Program` 按需读取 `run.tools`）。 |
| `--bounded <limit>` | 未启用 | 通过 `run.remember` 传入 `(r) => bounded(r, { limit })`（`agent()` 自动包裹 `remember`；自定义 `Program` 按需读取 `run.remember`）。正数：`<= 1` 为 `--window` 比例，`> 1` 为 token 数。 |
| `--log <dir>` | 未启用 | 写出 `events.jsonl`、`summary.json` 与 `session/*.jsonl` 的日志目录。 |
| `--cwd <dir>` | `process.cwd()` | `bash`、`read`、`edit`、`write` 四个工具执行时的工作目录。 |
| `--timeout-ms <N>` | 无限制 | 单次 HTTP 模型请求的超时毫秒数。 |
| `--record <file>` | 未启用 | 进程退出前（`finally`）将整次运行的 `IOLog` JSON 数组写入 `<file>`。 |
| `--replay <file>` | 未启用 | 从 `<file>` 读取 `IOLog`，在匹配已完成前缀期间直接返回录制结果，遇到分叉或未完成条目后永久切回在线调用（不复现前期文件副作用，非安全隔离）。 |
| `--help` | `false` | 向 `stderr` 打印用法说明并以退出码 `0` 退出。 |

## 接口模型配置

不在 `pi-ai` 内置目录中的 `--model` 会在兼容 OpenAI 接口（chat completions）上构造一个 `openai-compatible` provider 的模型。接口无法告知模型的规格，因此这些字段（对应 `pi-ai` `Model` 的同名字段）由参数或环境变量给出，参数优先。缺少必填项时，`dslh` 会报错并列出缺少的参数与变量名。仓库根目录的 `.env.example` 给出了一份完整示例。

| 参数 | 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `--base-url <URL>` | `OPENAI_BASE_URL` | 必填 | 接口地址。 |
| `--context-window <N>` | `DSLH_MODEL_CONTEXT_WINDOW` | 必填 | 模型真实的上下文窗口（`Model.contextWindow`），也是 `--window` 的默认值。 |
| `--max-tokens <N>` | `DSLH_MODEL_MAX_TOKENS` | 必填 | 最大输出 token 数（`Model.maxTokens`；推理与回答共用）。 |
| `--reasoning on\|off` | `DSLH_MODEL_REASONING` | `off` | 是否为推理模型。`on` 时 `--thinking` 以 `reasoning_effort` 发送。 |
| `--thinking-levels <list>` | `DSLH_MODEL_THINKING_LEVELS` | 未设置 | `pi-ai` 的 `thinkingLevelMap`，格式为 `level=value,…`，值为空表示不支持该档位，例如 `xhigh=xhigh,max=max`。 |
| `--price-input <X>` | `DSLH_MODEL_PRICE_INPUT` | `0` | 未缓存输入单价（美元 / 百万 token）。 |
| `--price-cached-input <X>` | `DSLH_MODEL_PRICE_CACHED_INPUT` | `0` | 缓存读取单价（`Model.cost.cacheRead`）。 |
| `--price-output <X>` | `DSLH_MODEL_PRICE_OUTPUT` | `0` | 输出单价。 |

`reasoning_effort` 是 OpenAI 的参数，标准取值只有 `minimal` 到 `high`。不设 `--thinking-levels` 时，`pi-ai` 会把 `xhigh` 和 `max` 降为 `high` 再发送。如果接口接受更高的档位，需要显式声明。

## 环境变量与进程退出码

- **接口鉴权**：接口模型读取 `OPENAI_API_KEY`；内置目录 `<provider>/<id>` 模型读取 `pi-ai` 约定的对应厂商环境变量（如 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`）。
- **接口与模型规格**：见上方“接口模型配置”。

| 退出码 | `summary.json` 中的 `exit` | 含义 |
| :--- | :--- | :--- |
| `0` | `"completed"` 或 `"context_overflow"` | `Program` 正常返回 `Result`（例如满足 `stop` 条件，或在 `loop()` 中连续溢出/无法缩小而优雅退出）。 |
| `1` | `"error"` | 未捕获的异常（含未知 `--style`、缺少接口必填项，或模型、工具、程序抛出的错误）。 |
| `2` | `"out_of_fuel"` | 耗尽 `--fuel` 限额且 `OutOfFuel` 抛出到顶层。 |
| `64` | （未生成文件） | 命令行必填参数缺失或 `--thinking`/`--tools`/`--bounded` 取值非法。 |
| `130` | `"aborted"` | 收到 `SIGINT` 或 `SIGTERM` 中断信号后异常退出。 |

## 历史、模型输入、录制 IO、结束条件与统计口径

阅读日志或编写自定义 `Program` 时，下面五个概念彼此独立：

- **对话历史（`messages`）**：程序在内存里维护并在结束时作为 `Result.messages` 返回的消息列表。每轮追加 `reply` 和工具结果，仅在 `remember`（或自定义代码主动替换）时改写；`summary.json` 的 `finalContextTokens` 测的就是最终返回的 `result.messages`。
- **单轮模型输入（`LLMRequest`）**：单次 `io.llm` 实际发给模型的 `{ system, messages, tools, options }`。在 `loop()` 中，`view` 每次基于历史生成临时 `context` 作为模型输入，不改动历史；而摘要函数（`summarize`、`askInContext`、`piCompact`、`geminiCompact`）也会发送各自的 `LLMRequest`。
- **录制 IO（`IOLog`）**：`--record` 写入的 `run.io` 边界调用序列（`llm`、`tool`、`read`、`script` 及嵌套 `tool`）。它不记录内存里的历史改写、`io.emit` 事件或磁盘文件副作用。
- **结束方式（`stop`）**：自定义 `Program` 随时用普通 `return { messages, turns, reason }` 结束。`agent()` 所用的 `loop()` 则在每轮执行工具、追加消息并发出 `turn` 事件后调用 `stop({ reply, results, messages, turn })`（默认 `noToolCalls`：`toolCalls(reply).length === 0`）；返回 `true` 时直接以 `"completed"` 返回，不再执行 `remember`。若真实窗口溢出，`loop()` 跳过工具执行并调用 `remember(..., { ...ctx, overflow: true })`，若连续溢出超过 2 次或 `messageTokens` 未缩小则返回 `"context_overflow"`。
- **统计口径（`tally()` 与 `summary.json`）**：
  - `tally()` 只聚合通过 `io.emit` 发出的事件（`guard()` 会为每次在线和回放的 `llm`、`tool`、`read`、`script` 自动发出事件）。
  - `llmCalls`、`llmMs`、`cost`、`tokens`、`peakContextTokens` 覆盖**全部** `io.llm` 调用（主循环、`init` 和压缩摘要一起计入）。
  - `toolCalls`、`toolErrors`、`toolMs` 覆盖**全部** `io.tool` 调用，**包含** `codemode` 脚本里的嵌套工具调用（嵌套调用同时计入 `codemode.nestedCalls`）；脚本本身发出 `script` 事件（计入 `codemode.scripts`），不计入 `toolCalls`。
  - `compactionCount`、`projections` 与 `contracts` 仅统计 `defineCompaction`/`bounded`（或程序手动 `io.emit`）发出的事件；自定义 `Program` 若直接改写 `messages` 而不发事件，这些计数会保持为 `0`，`<log>/session/*.jsonl` 也只会记录发出了 `turn`/`compaction`/`bounded-fallback` 事件的内容。
  - `turns` 与 `finalContextTokens` 来自 `Program` 返回的 `Result`（而非 `tally()`），因此异常、中断或耗尽 fuel 时为 `null`；`fuelUsed` 来自 `fuel - io.fuelLeft()`（不含免费的 `io.emit`）。

---

## `events.jsonl` 事件格式

`<log>/events.jsonl` 每行都是形如 `{ t: number, event: string, ... }` 的 JSON 对象，`t` 为距离进程启动的毫秒数：

- **`"start"`**：`{ style, tools, bounded, model, window, fuel, thinking, cwd }`
- **`"llm"`**：`{ model, ms, stop, in, out, cacheRead, cacheWrite, cost, calls, replayed, error? }`（存在 `error` 时最多截取前 300 字符）
- **`"tool"`**：`{ name, ms, error, replayed, parent? }`（`codemode` 嵌套调用会附带所属脚本的 `parent` 调用 ID）
- **`"codemode"`**（对应内存 `Event` 中的 `type: "script"`）：`{ id, error, outputChars, replayed }`
- **`"read"`**：`{ path, ok, replayed }`
- **`"retry"`**：`{ attempt, max, delayMs, error }`（`retryAssistantCall` 调度的网络重试事件）
- **`"compaction"`**：`{ type: "compaction", name, phase, turn, before, after, next, window, msgsBefore, msgsAfter, error? }`（为控制行体积，`events.jsonl` 中省去了完整 `messages` 数组；当 `phase === "remember"` 且未报错时，完整快照会作为 `"dslh.compaction"` 条目写入 `session/*.jsonl`）
- **`"compaction-violation"`**：`{ type: "compaction-violation", name, phase, turn, kind: "no-shrink" | "thrash", before, after, overhead, trigger, margin, window }`（`before` 与 `after` 均为 `messageTokens`；未配置 token 触发线时 `trigger` 为 `null`）
- **`"bounded-fallback"`**：`{ name, phase, turn, before, after, overhead, limit, window, exceeded }`（`before` 与 `after` 为 `messageTokens + overhead`；`remember` 阶段的完整消息快照同样写入 `session/*.jsonl`）
- **`"error"`**：`{ error }`（顶层捕获到致命异常时写出）

注：内存中 `io.emit` 还会发出 `{ type: "turn", turn, reply, results }` 事件，`dslh` 将其直接追加到 `<log>/session/*.jsonl` 会话记录中，不重复写入 `events.jsonl`。

---

## `summary.json` 字段说明

进程退出前由 `finally` 块写入 `<log>/summary.json`：

- **运行元数据**：`style` (`string`)、`tools` (`string | null`)、`bounded` (`number | null`)、`model` (`string`)、`window` (`number`)、`thinking` (`string`)、`exit` (`"completed" | "context_overflow" | "out_of_fuel" | "aborted" | "error"`)、`error?` (`string`)、`durationMs` (`number`)。
- **轮次与上下文指标**：
  - `turns` (`number | null`)：`Result` 返回的总轮数（异常、中断或耗尽 fuel 时为 `null`）。
  - `fuelUsed` (`number`)：实际消耗的 `io` fuel 单位数（`fuel - io.fuelLeft()`）。
  - `finalContextTokens` (`number | null`)：结束时 `tokens(result.messages)`。
  - `peakContextTokens` (`number`)：整次运行所有 `llm` 调用中 `input + cacheRead + cacheWrite` 的最大值。
- **调用次数、耗时、费用与 Token 汇总**：
  - `llmCalls`、`toolCalls`、`toolErrors`、`fileReads` (`number`)（`toolCalls` 包含 `codemode` 嵌套工具调用，不含脚本外壳本身）
  - `llmMs`、`toolMs` (`number`)：模型与工具报告的执行毫秒数总和。
  - `cost` (`number`)：按 `pi-ai` `calculateCost` 累加的美元花费（接口模型按 `DSLH_MODEL_PRICE_*` 计价，未配置单价时为 `0`；`analysis/summarize.py` 可用 `--price-*` 或同名环境变量重新核算）。
  - `tokens`：`{ input, output, cacheRead, cacheWrite, total }` 累计 token 用量。
- **Compaction 与契约汇总**：
  - `compactionCount` (`number`)：`compactions` 数组长度（统计 `remember` 与 `init` 阶段，不含 `view`）。
  - `compactions` (`Array`)：所有非 `view` 阶段的 `compaction` 事件明细（不含 `messages`）。
  - `projections` (`number`)：`phase === "view"` 期间发出的 `compaction` 事件总次数。
  - `contracts`：
    - `violations`：`{ "no-shrink": number, thrash: number }`（非 `view` 阶段违约次数）
    - `viewViolations`：`{ "no-shrink": number, thrash: number }`（`view` 阶段违约次数）
    - `boundedFallbacks` (`number`)：非 `view` 阶段触发 `bounded-fallback` 的次数。
    - `boundedExceeded` (`number`)：非 `view` 阶段 `bounded-fallback` 中 `exceeded: true` 的次数。
    - `viewBoundedFallbacks` (`number`)：`view` 阶段触发 `bounded-fallback` 的次数。
    - `postFractions` (`number[]`)：每次成功的 `remember` compaction 结束后上下文占窗口的比例 `next / window`（若该轮触发了 `bounded` 兜底，则更新为兜底后的 `after / window`）。
    - `meanPostFraction` (`number | null`)：`postFractions` 的四位小数均值（空数组时为 `null`）。
- **`codemode` 汇总**：
  - `scripts` (`number`)、`scriptErrors` (`number`)、`nestedCalls` (`number`)、`outputChars` (`number`)、`nestedResultChars` (`number`) 以及 `outputToNestedRatio`（`number | null`，当 `nestedResultChars > 0` 时为 `outputChars / nestedResultChars` 保留四位小数）。
