---
id: cli-and-logs
slug: /reference/cli-and-logs
title: 命令行、事件与日志
description: dslh 命令行参数、退出码、环境变量、events.jsonl 事件结构与 summary.json 字段完整参考。
---

`dslh`（源码位于 `src/cli.ts`，编译产物为 `dist/dslh`）用于在单条任务说明上运行一个内置 style 或自定义 TypeScript `Program`：

```bash
dslh --style <pi|codex|claude-code|swe-agent|gemini-cli|plan-execute|swe-agent-bounded|pi-codemode|swe-agent-codemode> | --program <file.ts>
     --instruction <file> [--model glm-5.3-flash | provider/id] [--window 131072] [--fuel 3000]
     [--thinking off|minimal|low|medium|high|xhigh|max] [--tools direct|codemode-on|codemode-only]
     [--bounded <limit>] [--log <dir>] [--cwd <dir>] [--base-url URL] [--timeout-ms N]
     [--record <file>] [--replay <file>]
```

## 命令行参数

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `--style <name>` | 与 `--program` 二选一必填 | `styles` 中的内置 style 名称（`pi`、`codex`、`claude-code`、`swe-agent`、`swe-agent-bounded`、`gemini-cli`、`plan-execute`、`pi-codemode`、`swe-agent-codemode`）。 |
| `--program <file.ts>` | 与 `--style` 二选一必填 | 自定义 TypeScript 模块路径，需导出 `program(dsl): Program` 或 `default: Program`。 |
| `--instruction <file>` | 必填 | 存放任务说明文本的文件路径。 |
| `--model <spec>` | `glm-5.3-flash` | 裸模型 ID 或 `ollama/<id>` 连接 `--base-url` 指定的兼容 OpenAI 接口；`<provider>/<id>` 从 `pi-ai` 内置目录解析。 |
| `--window <N>` | `131072` | 传给 compaction 触发器与 `bounded()` 的目标窗口 token 数（`ctx.window`）。 |
| `--fuel <N>` | `3000` | 单次运行允许的最大外部 `io` 调用次数（含 `llm`、`tool`、`readFile`、`script` 及脚本嵌套工具调用），超限抛出 `OutOfFuel`。 |
| `--thinking <level>` | `max` | 作用于全部模型调用的推理档位：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。 |
| `--tools <mode>` | style 自身设置（`direct`） | 覆盖 `AgentSpec.tools`：`direct`、`codemode-on` 或 `codemode-only`。 |
| `--bounded <limit>` | 未启用 | 用 `bounded(r, { limit })` 包裹 `remember` 阶段。正数：`<= 1` 表示 `--window` 的比例，`> 1` 表示明确 token 数。 |
| `--log <dir>` | 未启用 | 写出 `events.jsonl`、`summary.json` 与 `session/*.jsonl` 的日志目录。 |
| `--cwd <dir>` | `process.cwd()` | `bash`、`read`、`edit`、`write` 四个工具执行时的工作目录。 |
| `--base-url <URL>` | 环境变量或 `https://ollama.com/v1` | 裸模型 ID 或 `ollama/<id>` 使用的接口地址；未传时依次读取 `OPENAI_BASE_URL`、`OLLAMA_BASE_URL`（旧名），最后回退到 `https://ollama.com/v1`。 |
| `--timeout-ms <N>` | 无限制 | 单次 HTTP 模型请求的超时毫秒数。 |
| `--record <file>` | 未启用 | 进程退出时将整次运行的 `IOLog` JSON 数组写入 `<file>`。 |
| `--replay <file>` | 未启用 | 从 `<file>` 读取 `IOLog` JSON 数组，请求匹配期间执行确定性重放，分叉后自动转在线调用。 |
| `--help` | `false` | 向 `stderr` 打印用法说明并以退出码 `0` 退出。 |

## 环境变量与进程退出码

- **接口鉴权**：裸 ID 与 `ollama/<id>` 模型优先读取 `OPENAI_API_KEY`，未设置时回退读取旧名 `OLLAMA_API_KEY`（适用于任何兼容 OpenAI 接口的服务）；内置目录 `<provider>/<id>` 模型读取 `pi-ai` 约定的对应厂商环境变量（如 `ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`）。
- **服务地址**：`OPENAI_BASE_URL`（或回退旧名 `OLLAMA_BASE_URL`）用于指定默认 `--base-url`。

| 退出码 | `summary.json` 中的 `exit` | 含义 |
| :--- | :--- | :--- |
| `0` | `"completed"` 或 `"context_overflow"` | `Program` 正常返回（满足 `stop` 条件结束，或连续窗口溢出无法压缩而优雅退出）。 |
| `1` | `"error"` | 未捕获的模型、工具或程序异常。 |
| `2` | `"out_of_fuel"` | 耗尽 `--fuel` 限额抛出 `OutOfFuel`。 |
| `64` | （未生成文件） | 命令行参数缺失或取值非法。 |
| `130` | `"aborted"` | 收到 `SIGINT` 或 `SIGTERM` 中断信号。 |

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
  - `llmCalls`、`toolCalls`、`toolErrors`、`fileReads` (`number`)
  - `llmMs`、`toolMs` (`number`)：模型与工具报告的执行毫秒数总和。
  - `cost` (`number`)：按 `pi-ai` `calculateCost` 累加的美元花费（自定义 Ollama 模型单价配置为 `0` 时该字段为 `0`；基准评测由 `analysis/summarize.py` 按真实 token 单价核算）。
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
