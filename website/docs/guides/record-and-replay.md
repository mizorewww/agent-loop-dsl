---
id: record-and-replay
slug: /guides/record-and-replay
title: 录制与回放运行
description: 将外部 IO 调用录制为 JSON，并执行确定性离线回放或分叉对比实验。
---

`agent-loop-dsl` 中的所有外部副作用（`llm`、`tool`、`readFile` 与 `script`）都经过 `guard()`。传入 `--record` 可将完整的 `IOLog` 保存为 JSON 文件；传入 `--replay` 则可在不访问模型接口、也不实际执行终端命令的情况下确定性重放整次运行：

```bash
# 1. 录制一次真实运行
dslh --style pi --instruction task.md --cwd ./repo --window 65536 \
  --record /tmp/trace.json --log /tmp/run-original

# 2. 离线确定性重放（在请求完全匹配期间无需 API 密钥与网络）
dslh --style pi --instruction task.md --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --log /tmp/run-replayed
```

## 前缀重放与反事实分叉续跑

在回放模式下，只要下一步请求的 `(kind, req)` 与 `IOLog` 中下一条已完成的记录一致（比对时会自动忽略 `timestamp` 字段，因此不同时间发起的运行依然能匹配），`guard()` 就会直接返回录制结果。

一旦某一步的请求内容与录制记录不同，`guard()` 会从该点起永久切换为真实在线执行：

```bash
# 复用 trace.json 中前若干轮完全相同的轨迹，直到 codex 与 pi 的压缩提示产生分叉，
# 从分叉那一刻起自动转为真实调用模型与工具：
dslh --style codex --instruction task.md --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --record /tmp/trace-codex.json --log /tmp/run-codex
```

这一机制非常适合做反事实（counterfactual）compaction 实验：两个 style 在首次产生不同上下文之前共享完全一致的模型回复与工具结果，消除了前期随机采样带来的噪声。

## 回放一致性与边界规则

- `user`、`handoffMessage` 和 `mask` 均通过 `stampAfter(msgs)` 生成单调递增时间戳，不调用 `Date.now()`，保证基于用量锚点的 `tokens()` 估算与 compaction 触发轮次在回放时完全一致。
- 如果录制进程在某次外部调用中途被中断（`SIGINT`、崩溃或异常退出），末尾条目的 `done` 为 `false`。回放器不会返回未完成的记录，而是直接转为在线调用。
- 一次 `codemode` 调用在日志中保存为一条 `script` 记录及其后紧跟的 `nested` 条嵌套 `tool` 记录（ID 为 `<callId>/1`、`<callId>/2` 等）。回放匹配成功时，`guard()` 不会重新执行 QuickJS（避免脚本内 `Math.random()` 或计时差异导致分叉），而是按序重放嵌套 `tool` 事件、扣除相同的 fuel，并直接返回录制的脚本输出。
- 重放调用同样会发出带 `replayed: true` 标记的 `llm`、`tool`、`read` 与 `script` 事件，因此 `summary.json` 中的 token、费用与契约统计与原运行一致。

## 在单元测试中直接调用 `guard()`

在 TypeScript 测试代码中，你可以把自定义假 `World` 传给 `guard()`，在不发网络请求的前提下验证自定义 loop 与 compaction：

```ts title="replay-test.ts"
import { agent, guard, tally, truncate, type IOLog, type World } from "./src/dsl";

const fakeWorld: World = {
  model: { contextWindow: 16_384, maxTokens: 4_096, reasoning: false } as World["model"],
  tools: [],
  async llm(req) {
    return {
      role: "assistant",
      content: [{ type: "text", text: `Echo (${req.messages.length} msgs)` }],
      stopReason: "stop",
      model: "fake",
      provider: "fake",
      api: "openai-completions",
      usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      timestamp: 1,
    };
  },
  async tool() { throw new Error("no tools declared"); },
  async readFile() { return undefined; },
};

const recorded: IOLog = [];
const { add, stats } = tally();
const io = guard(fakeWorld, { fuel: 100, record: recorded, emit: add });

const program = agent({ remember: truncate() });
const res = await program("Say hello", { io });
console.log(res.reason, stats.llmCalls, recorded.length); // "completed" 1 1
```
