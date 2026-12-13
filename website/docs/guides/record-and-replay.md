---
id: record-and-replay
slug: /guides/record-and-replay
title: 录制与回放运行
description: 将 run.io 的外部调用录制为 JSON，在匹配已完成前缀期间直接返回录制结果，分叉后切回在线运行。
---

对于按约定经由 `run.io`（`llm`、`tool`、`readFile` 与 `script`）发起的外部调用，`guard()` 可以把整次调用序列录制下来并在后续运行中重放。传入 `--record` 会把 `IOLog` 写入 JSON 文件；传入 `--replay` 则在请求与已录制记录匹配的区间内直接返回保存好的结果，无需再次请求模型接口或执行这些工具：

```bash
# 1. 录制一次真实运行
dslh --style pi --instruction task.md --model "$DSLH_MODEL" --cwd ./repo --window 65536 \
  --record /tmp/trace.json --log /tmp/run-original

# 2. 重放匹配的已完成前缀（请求全部匹配期间不会发模型请求或执行工具）
dslh --style pi --instruction task.md --model "$DSLH_MODEL" --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --log /tmp/run-replayed
```

> **重要边界**：`--replay` 是调试与分叉实验工具，**不是**离线安全沙箱，也**不**保证任意程序完全确定。`--program` 加载的 TypeScript 是受信任代码，任何绕过 `run.io` 的宿主调用都不会被录制或拦截；而且一旦某次 `run.io` 请求与日志不一致，`guard()` 会立刻转为真实在线调用。

## 前缀重放与分叉续跑

在回放模式下，`guard()` 维护一个顺序游标。只要当前调用的 `(kind, req)` 与下一条**已完成**的 `IOLog` 记录一致（用 `JSON.stringify` 比对并自动忽略所有 `timestamp` 字段），`guard()` 就直接返回录制的 `res`。

一旦遇到不匹配的请求、未完成的条目（`done: false`）或日志末尾，`guard()` 会**永久关闭回放模式**，从该次调用起改为真实调用底层 `World`：

```bash
# 复用 trace.json 中前若干轮完全一致的调用，直到 codex 与 pi 的压缩请求产生分叉，
# 从分叉那一刻起自动转为真实调用模型与工具：
dslh --style codex --instruction task.md --model "$DSLH_MODEL" --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --record /tmp/trace-codex.json --log /tmp/run-codex
```

### 不会复现前期磁盘副作用

回放 `io.tool` 时，`guard()` 只返回录制的 `ToolResult`，**不会重新执行 `bash`、`edit`、`write` 等命令，也不会在 `--cwd` 目录里重做之前的文件修改**。

因此，如果分叉后切回在线运行：

- 在线执行的工具命令和 `io.readFile` 看到的是 `--cwd` 当前真实的磁盘状态，而不是被回放跳过的那些工具调用改出来的状态。
- 如果前几轮只读过文件（没有改动工作区），分叉在线续跑可以直接使用同一份工作区；如果前几轮已经编辑或生成过文件，分叉前需要自己把 `--cwd` 还原到分叉点对应的文件快照。

## 历史、模型输入与录制日志的区别

排查回放分叉时，区分三个概念最有用：

- **录制日志（`IOLog`）**：只记录经由 `guard()` 的 `run.io` 边界调用（`llm` 存 `LLMRequest`，`tool` 和 `script` 存 `ToolCall`，`read` 存文件路径，以及各自的返回值、`done` 和 `nested`）。它**不**保存内存里的 `messages` 改写、`io.emit` 事件或磁盘文件状态。
- **内存历史（`messages`）**：`Program` 跨轮保存的对话数组（由 `remember` 或程序代码更新）。
- **单轮模型输入**：某次 `io.llm` 实际发给模型的 `LLMRequest`（例如 `view` 临时处理后的 `context`，或压缩摘要请求）。只要两次运行在同一位置发出的 `LLMRequest` 完全相同（忽略 `timestamp`），回放就能命中。

## 回放细节与边界情况

- **时间戳与非确定性**：内置消息构造器（`user`、`handoffMessage`、`mask`）使用 `stampAfter(msgs)` 生成单调时间戳而不是 `Date.now()`，让 `tokens()` 估算与压缩触发轮次在内置 style 回放时保持对齐。但自定义 `Program` 若使用 `Date.now()`、`Math.random()`、不稳定的对象键顺序，或在 `run.io` 之外读磁盘/环境，仍可能导致请求不同而切回在线。
- **未完成记录**：若录制运行在某次外部调用中途被 `SIGINT`/错误中断，该条目的 `done` 为 `false`。回放器不会返回未完成条目，而是直接转在线执行。另外 `dslh` 是在 `finally` 块写出 `--record` 文件的，遇到 `SIGKILL` 或进程崩溃时不会落盘。
- **`codemode` 脚本**：一次 `io.script` 调用在日志中保存为一条 `script` 条目（带 `nested: N`），紧跟 `N` 条 ID 为 `<callId>/1` .. `<callId>/N` 的嵌套 `tool` 条目。只有当 `script` 和全部 `N` 条已完成嵌套条目都匹配时，`guard()` 才跳过 QuickJS、按序补发嵌套 `tool` 事件、扣除相同的 `fuel`（1 + `N`）并返回录制结果；否则转为在线执行该脚本。
- **统计与事件**：回放命中的 `llm`、`tool`、`read`、`script` 调用同样会扣除 `fuel` 并发出带 `replayed: true` 的事件（沿用录制结果里的 `usage` 与 `cost`），因此 `tally()` 的调用数、token 与费用在匹配前缀上与原运行一致；CLI 的总耗时 `durationMs` 和 `events.jsonl` 的 `t` 则反映本次回放自身的墙钟时间。`turn`、`compaction` 等 `io.emit` 事件不会保存在 `IOLog` 里，而是由程序重新运行后自然发出。
- **启动参数**：`dslh --replay` 仍会在启动时解析 `--model`（接口模型仍需配置 `--base-url`/`--context-window`/`--max-tokens` 或对应环境变量），且一旦发生分叉就会真实联网调用接口。

## 在单元测试中直接调用 `guard()`

如果你需要**绝对不联网、不执行真实命令**的离线测试，不要把 `--replay` 当作隔离手段，而是在 TypeScript 测试里给 `guard()` 传入假 `World`（在意外发生在线调用时直接抛错）。任何 `Program`（无论是手写循环还是 `agent(spec)`）都一样适用：

```ts title="replay-test.ts"
import { guard, tally, user, type IOLog, type Program, type World } from "./src/dsl";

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

const echoProgram: Program = async (task, { io }) => {
  const messages = [user(task)];
  const reply = await io.llm({ messages });
  return { messages: [...messages, reply], turns: 1, reason: "completed" };
};

// 1. 对 fakeWorld 录制一次运行
const recorded: IOLog = [];
const run1 = tally();
const res1 = await echoProgram("Say hello", {
  io: guard(fakeWorld, { fuel: 100, record: recorded, emit: run1.add }),
});
console.log(res1.reason, run1.stats.llmCalls, recorded.length); // "completed" 1 1

// 2. 用“一旦发生在线调用就报错”的 World 做离线前缀回放
const offlineWorld: World = {
  ...fakeWorld,
  async llm() { throw new Error("unexpected live llm call"); },
};
const run2 = tally();
const res2 = await echoProgram("Say hello", {
  io: guard(offlineWorld, { fuel: 100, replay: recorded, emit: run2.add }),
});
console.log(res2.reason, run2.stats.llmCalls); // "completed" 1
```
