---
id: quickstart
slug: /quickstart
title: 快速开始
description: 用 dslh 运行第一个编程 agent style 与自定义 Program，并查看事件与汇总日志。
---

本教程带你安装 `agent-loop-dsl`，在一个本地小任务上运行内置的 `pi` style，查看生成的 `events.jsonl` 和 `summary.json` 日志，再编写并运行一份自定义的 TypeScript `Program`。

如果你还不熟悉 agent loop 或 context compaction，可以先阅读[基础概念](./foundations)。

## 环境要求

- 本机已安装 [Bun](https://bun.sh) 1.3+。
- 一个可用的 API 密钥：可使用任意兼容 OpenAI 接口（chat completions）的服务，也可使用 `pi-ai` 内置目录支持的任意厂商（如 Anthropic、OpenAI 或 Google）。

## 安装与构建

克隆仓库并使用 Bun 安装依赖：

```bash
git clone https://github.com/mizorewww/agent-loop-dsl.git
cd agent-loop-dsl
bun install
```

你可以直接用 `bun src/cli.ts` 从源码运行，也可以编译出独立的单文件可执行程序 `./dist/dslh`：

```bash
bun run build
```

## 配置 API 密钥

`--model` 必填。不在 `pi-ai` 内置目录中的模型 ID（例如 `glm-5.3-flash`）会被当作兼容 OpenAI 接口上的模型：接口地址取自 `OPENAI_BASE_URL`（必填，无默认值），密钥取自 `OPENAI_API_KEY`。接口本身无法告诉 `dslh` 模型的上下文窗口与最大输出长度，因此这两项也必须配置；是否为推理模型、额外的推理档位与单价可选（完整列表见[命令行参考](./reference/cli-and-logs)与仓库根目录的 `.env.example`）。在终端导出，或复制 `.env.example` 为 `.env` 后填写：

```bash
export OPENAI_BASE_URL="https://api.example.com/v1"
export OPENAI_API_KEY="your-api-key"
export DSLH_MODEL_CONTEXT_WINDOW=131072
export DSLH_MODEL_MAX_TOKENS=32768
export DSLH_MODEL_REASONING=on
```

如果要使用 `pi-ai` 内置目录中的其他模型，只需向 `--model` 传入 `provider/id` 并配置对应厂商的标准环境变量（例如设置 `ANTHROPIC_API_KEY` 并传入 `--model anthropic/claude-sonnet-4-5`，或设置 `OPENAI_API_KEY` 并传入 `--model openai/gpt-4.1`）。

## 在本地小任务上运行 Style

创建一个带故意写错代码的临时目录和一份任务说明文件：

```bash
mkdir -p /tmp/demo-repo
printf 'export const add = (a, b) => a - b;\n' > /tmp/demo-repo/math.js
printf 'Fix the bug in math.js so add(2, 3) returns 5. Verify with bun -e.\n' > /tmp/demo-task.md
```

使用 `--style pi` 运行 `./dist/dslh`（或 `bun src/cli.ts`）：

```bash
./dist/dslh \
  --style pi \
  --model glm-5.3-flash \
  --instruction /tmp/demo-task.md \
  --cwd /tmp/demo-repo \
  --log /tmp/demo-log
```

`dslh` 会在 `stderr` 中按事件打印实时进度：

```text
[dslh] start pi openai-compatible/glm-5.3-flash window=131072 thinking=max
[dslh] llm in=869 out=33 calls=1 5285ms
[dslh] tool bash 17ms
[dslh] llm in=229 out=103 calls=1 1042ms
[dslh] tool edit 2ms
[dslh] llm in=219 out=75 calls=1 1032ms
[dslh] tool bash 19ms
[dslh] llm in=197 out=79 calls=0 732ms
[dslh] exit=completed turns=4 llm=4 tools=3 compactions=0 violations=0/0(no-shrink/thrash)
```

当模型返回的工具调用数为 `0`（`calls=0`）时，loop 以 `exit=completed` 结束并返回退出码 `0`。注意 `completed` 只表示模型不再请求工具，不代表任务结果已经自动验证通过；如需强制检查，可在自定义 `Program` 的退出分支中自行验证。

## 查看 `events.jsonl` 与 `summary.json`

传入 `--log /tmp/demo-log` 后，该目录下会生成三类文件：

- `events.jsonl`：每行一条 JSON 事件（涵盖 `start`、`llm`、`tool`、`codemode`、`read`、`retry`、`compaction`、`compaction-violation`、`bounded-fallback`、`error`），字段 `t` 为自启动以来的相对毫秒数。
- `summary.json`：进程退出时写出的整次运行统计指标。
- `session/*.jsonl`：采用 `pi` 会话格式保存的完整消息历史与每次 compaction 后的快照。

查看 `events.jsonl`：

```json title="/tmp/demo-log/events.jsonl"
{"t":2,"event":"start","style":"pi","tools":null,"bounded":null,"model":"openai-compatible/glm-5.3-flash","window":131072,"fuel":3000,"thinking":"max","cwd":"/tmp/demo-repo"}
{"t":5292,"event":"llm","model":"glm-5.3-flash","ms":5285,"stop":"toolUse","in":869,"out":33,"cacheRead":0,"cacheWrite":0,"cost":0,"calls":1,"replayed":false}
{"t":5311,"event":"tool","name":"bash","ms":17,"error":false,"replayed":false}
{"t":6353,"event":"llm","model":"glm-5.3-flash","ms":1042,"stop":"toolUse","in":229,"out":103,"cacheRead":768,"cacheWrite":0,"cost":0,"calls":1,"replayed":false}
{"t":6355,"event":"tool","name":"edit","ms":2,"error":false,"replayed":false}
{"t":7388,"event":"llm","model":"glm-5.3-flash","ms":1032,"stop":"toolUse","in":219,"out":75,"cacheRead":896,"cacheWrite":0,"cost":0,"calls":1,"replayed":false}
{"t":7407,"event":"tool","name":"bash","ms":19,"error":false,"replayed":false}
{"t":8143,"event":"llm","model":"glm-5.3-flash","ms":732,"stop":"stop","in":197,"out":79,"cacheRead":1024,"cacheWrite":0,"cost":0,"calls":0,"replayed":false}
```

查看 `summary.json`：

```json title="/tmp/demo-log/summary.json"
{
  "style": "pi",
  "tools": null,
  "bounded": null,
  "model": "glm-5.3-flash",
  "window": 131072,
  "thinking": "max",
  "exit": "completed",
  "durationMs": 8143,
  "turns": 4,
  "fuelUsed": 7,
  "finalContextTokens": 1300,
  "peakContextTokens": 1221,
  "llmCalls": 4,
  "toolCalls": 3,
  "toolErrors": 0,
  "fileReads": 0,
  "llmMs": 8091,
  "toolMs": 38,
  "cost": 0,
  "tokens": {
    "input": 1514,
    "output": 290,
    "cacheRead": 2688,
    "cacheWrite": 0,
    "total": 4492
  },
  "compactionCount": 0,
  "compactions": [],
  "projections": 0,
  "contracts": {
    "violations": { "no-shrink": 0, "thrash": 0 },
    "viewViolations": { "no-shrink": 0, "thrash": 0 },
    "boundedFallbacks": 0,
    "boundedExceeded": 0,
    "viewBoundedFallbacks": 0,
    "postFractions": [],
    "meanPostFraction": null
  },
  "codemode": {
    "scripts": 0,
    "scriptErrors": 0,
    "nestedCalls": 0,
    "outputChars": 0,
    "nestedResultChars": 0,
    "outputToNestedRatio": null
  }
}
```

## 运行自定义 `Program`

把 `--style` 换成 `--program` 即可运行你自己写的 TypeScript 文件。在仓库根目录创建 `my-agent.ts`，用 `start` 写出显式循环，同时组合 `session.view`（遮盖旧输出）与 `session.remember` / `session.recover`（截断历史）：

```ts title="my-agent.ts"
import { maskObservations, start, toolCalls, truncate, type Program } from "./src/dsl";

const main: Program = async (task, run) => {
  const session = start(task, run);
  const mask = maskObservations({ keepLast: 3 });
  const compact = truncate({ threshold: 0.7, target: 0.4 });
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const context = await session.view(history, turn, mask);
    const reply = await session.query(context);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn, compact);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, context, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
    history = await session.remember(history, turn, compact);
  }
};

export default main;
```

- `session.view` 只把遮盖后的消息放进 `context`，交给 `session.query` 与 `session.execute`；新回复和工具结果始终追加到未遮盖的 `history`。
- `session.execute` 会按实际模型输入 `context` 执行工具并记录这一轮，即便最后是纯文本回复也是如此；`toolCalls(reply).length === 0` 表示模型不再调用工具。
- 非结束轮调用 `session.remember` 改写 `history`，溢出时调用 `session.recover`（最多连续重试 2 次；两者都会应用 CLI 的 `--bounded`）。

在仓库根目录通过 `bun src/cli.ts` 运行（记得带上 `--model`）：

```bash
bun src/cli.ts \
  --program my-agent.ts \
  --model glm-5.3-flash \
  --instruction /tmp/demo-task.md \
  --cwd /tmp/demo-repo
```

### 独立二进制与可选的 `agent(spec)` 简写

如果你想把自定义文件交给编译后的单文件 `./dist/dslh` 运行（不依赖外部导入），可以改用 `export const program = (d) => ...`：`dslh` 会把整个 DSL 命名空间作为参数 `d` 传入（既可以返回使用 `d.start` 的显式循环，也可以在不需要自定义分支时使用可选的 `d.agent(spec)` 简写）：

```ts title="my-shortcut.ts"
import type * as DSL from "./src/dsl";

export const program = (d: typeof DSL) =>
  d.agent({
    view: d.maskObservations({ keepLast: 3 }),
    remember: d.truncate({ threshold: 0.7, target: 0.4 }),
  });
```

```bash
./dist/dslh \
  --program my-shortcut.ts \
  --model glm-5.3-flash \
  --instruction /tmp/demo-task.md \
  --cwd /tmp/demo-repo
```

## 下一步

- **[选择与组合 Style](./guides/choose-and-combine-styles)**：组合 `session.view` 投影与 `session.remember` 压缩，并调整各 rewrite 的参数。
- **[编写自定义 Compaction](./guides/write-compaction)**：在 30 分钟内用 `defineCompaction` 写出自己的 compaction `Rewrite`。
- **[命令行、事件与日志参考](./reference/cli-and-logs)**：查阅全部 `dslh` 参数、退出码与 `summary.json` 字段定义。
