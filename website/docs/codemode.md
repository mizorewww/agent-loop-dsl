---
id: codemode
slug: /codemode
title: 使用 Code Mode
description: 让模型在 QuickJS 沙箱中编写 JavaScript 来批量调用、串联与过滤工具输出。
---

要在 `Program` 中直接启用代码模式，启动时调用 `start(task, run, { tools: codemode({ mode: "only" }) })` 即可。`Program` 主体无需改动，工具仅通过代码接口暴露。

在 **code mode** 下，模型可以把多个工具调用写进一段在 QuickJS WebAssembly 沙箱（`@earendil-works/pi-codemode`）中运行的 JavaScript 脚本。只有脚本主动输出或返回的内容才会进入对话 context：

```ts title="codemode-agent.ts"
import { agent, codemode, piCompact } from "./src/dsl";

export default agent({
  tools: codemode({ mode: "only" }),
  remember: piCompact(),
});
```

你可以通过命令行 `--tools` 为任意内置 style 开启 code mode，或直接使用内置的 `pi-codemode` 与 `swe-agent-codemode`：

```bash
dslh --style pi --tools codemode-only --model glm-5.3-flash --instruction task.md --cwd ./repo --log runs/cm
```

## 选择 `"only"` 或 `"on"` 模式

`codemode({ mode })` 提供两种工具暴露方式：

- **`mode: "only"`**（`codemode()` 默认值，对应命令行 `--tools codemode-only`）：只向模型声明 `codemode` 一个工具。对 `bash`、`read`、`edit`、`write` 的所有调用都必须在脚本内通过 `await tools.<name>(...)` 发起；直接调用原工具会按未知工具报错。
- **`mode: "on"`**（对应命令行 `--tools codemode-on`）：同时保留四个直接工具声明与 `codemode`，模型可按需选择单步直接调用或用脚本批量处理。

## 沙箱脚本能力与全局对象

模型在 `codemode` 的 `code` 参数中传入裸 JavaScript 源码（不带 Markdown 代码块围栏）。代码作为 `async` 函数体在 QuickJS 中执行（256 MB 内存上限，无 Node 接口、无直接文件系统、无网络、无定时器）：

```js
// @options: {"max_output_tokens": 4000, "timeout_ms": 60000}
const files = ["src/agent.ts", "src/loop.ts", "src/cli.ts"];
const reads = await Promise.all(
  files.map(async (path) => ({ path, body: await tools.read({ path }) })),
);

for (const { path, body } of reads) {
  const exports = body.split("\n").filter((line) => line.startsWith("export "));
  text(`${path}:\n${exports.join("\n")}`);
}

const testRun = await tools.bash({ command: "bun test" });
if (testRun.exit_code !== 0) {
  return `Tests failed (exit ${testRun.exit_code}):\n${testRun.output.slice(-1500)}`;
}
return "All tests passed.";
```

沙箱内的调用规则与全局函数：

- **`await tools.<name>(args)`**：通过宿主 `ctx.io.tool` 调用底层工具。无 `outputSchema` 的工具（`read`、`edit`、`write`）成功时解析为字符串，失败时抛出 `Error`。带 `outputSchema` 的工具（如返回 `{ output, exit_code, ... }` 结构化对象的 `bash`）即使命令退出码非零也会正常 resolve 返回该对象，脚本内应主动检查 `exit_code`。
- **`text(value)` / `console.log(...)` / `return`**：将结果输出给模型。多段 `text()` 会冠以 `==> text N/M <==` 分隔头，`console.log` 输出则合并附在末尾的 `<console_output>` 块中。
- **`exit()`**：立即结束脚本。脚本退出时仍在运行中的嵌套工具调用会被取消，沙箱会等待所有已发起的嵌套调用全部收尾后再返回。
- **`ALL_TOOLS`**：列出所有可用工具 `{ name, description }` 的数组。
- **`// @options: {...}`**：可选的首行 JSON 注释，支持配置 `max_output_tokens`（默认 `10_000`，按每 token 4 字符折算，超出时保留首尾截断中间）与 `timeout_ms`（默认值与硬上限均为 `600_000` 毫秒，即 10 分钟）。

## Fuel 计费、回放与 `summary.json` 指标

Code mode 与普通直接工具调用遵循同一套 `io` 约束：

- 启动一次脚本消耗 1 单位 fuel（`io.script`），脚本内每次调用 `await tools.<name>(...)` 再各消耗 1 单位 fuel（嵌套调用 ID 形如 `<callId>/<n>`）。若嵌套调用中途耗尽 fuel，QuickJS 虚拟机会立即关闭，防止脚本用 `try/catch` 吞掉 `OutOfFuel` 继续运行。
- `fileOps()` 会从脚本源码的 `tools.read/edit/write({ path: "..." })` 字面量参数中提取路径，使 `piCompact` 和 `claudeCodeCompact` 仍能记录读写过的文件（动态拼接的路径不会被静态提取）。
- 执行 `--replay` 时，若脚本调用及其所有嵌套工具记录均匹配，`guard()` 不会重新运行 QuickJS，而是直接重放嵌套 `tool` 事件并返回录制的脚本输出。

在 `summary.json` 的 `codemode` 字段中，可以检查脚本是否真正过滤了工具输出：

```json title="summary.json（codemode 节选）"
"codemode": {
  "scripts": 6,
  "scriptErrors": 0,
  "nestedCalls": 19,
  "outputChars": 8420,
  "nestedResultChars": 41200,
  "outputToNestedRatio": 0.2044
}
```

`outputToNestedRatio` 度量进入模型 context 的字符数（`outputChars`）与嵌套工具原始返回字符数（`nestedResultChars`）的比值。注意模型并不会天然过滤输出：在前期试跑中，`deepseek-v4.1-flash` 几乎原样打印了嵌套结果（比值接近 `1.0`），详见[实验设计与进展](./running-and-experiments)。
