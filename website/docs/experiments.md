---
id: experiments
title: 运行与实验
sidebar_position: 6
---

# 运行与实验

本页说明 `dslh` 命令行工具的运行参数、结构化日志格式、Harbor 容器适配器，以及在 FrontierHarness Eval v1.1 上的实验设计。

---

## 1. `dslh` CLI 参考

本地开发可直接通过 `bun` 运行，也可编译为独立二进制（`bun run build` 生成宿主机 `dist/dslh`，`bun run build:linux` 交叉编译生成 `dist/dslh-linux-x64` 与 `dist/dslh-linux-arm64`）：

```text
dslh --style <pi|codex|claude-code|swe-agent|gemini-cli|openhands|plan-execute> | --program <file.ts>
     --instruction <file> [--model glm-5.3-flash | provider/id] [--window 131072] [--fuel 3000]
     [--thinking off|minimal|low|medium|high|xhigh|max (default max)]
     [--log <dir>] [--cwd <dir>] [--base-url URL] [--timeout-ms N] [--record <file>] [--replay <file>]
```

### 参数详解

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `--style <name>` | — | 选择 `src/styles/` 中的 7 种内置风格之一（与 `--program` 二选一）。 |
| `--program <file.ts>` | — | 加载外部 `.ts` 程序文件（导出 `program(dsl)` 或 `default: Program`）。 |
| `--instruction <file>` | （必填） | 任务描述 Markdown/文本文件路径，作为首条 `user` 消息传入 `Program`。 |
| `--model <spec>` | `glm-5.3-flash` | 裸模型 ID 或 `ollama/<id>` 走 OpenAI 兼容端点（读取 `OLLAMA_API_KEY` 或 `OPENAI_API_KEY`，默认 `maxTokens = 131072`）；`provider/id` 则从 `pi-ai` 内置目录解析并使用对应提供商的标准环境变量。 |
| `--thinking <level>` | `max` | 推理强度（`off\|minimal\|low\|medium\|high\|xhigh\|max`）。通过 `piWorld` 的 `withThinking` **统一作用于每一次模型调用**（包括主循环推理与所有 compaction 摘要请求），Ollama 映射保持 `xhigh`/`max` 原值作为 `reasoning_effort` 发送，不做截断。设为 `off` 则不发送推理参数。 |
| `--window <N>` | `131072` | 压缩触发器参照的逻辑上下文窗口大小（`ctx.window`）。 |
| `--fuel <N>` | `3000` | 最大外部 `IO` 调用次数上限（含 `llm`、`tool`、`readFile`）；耗尽时抛出 `OutOfFuel`。 |
| `--log <dir>` | — | 输出目录，写入 `events.jsonl`、`summary.json` 与 `session/*.jsonl`。 |
| `--cwd <dir>` | 当前目录 | 智能体工具（`bash`、`read`、`edit`、`write`）执行的工作目录。 |
| `--base-url <URL>` | `OLLAMA_BASE_URL` / `https://ollama.com/v1` | Ollama / OpenAI 兼容 API 的基础 URL。 |
| `--timeout-ms <N>` | 无限制 | 单次模型 HTTP 请求超时时间（毫秒）。 |
| `--record <file>` | — | 将整次运行的 `IOLog`（所有 `llm`/`tool`/`read` 请求与响应）保存为 JSON 文件。 |
| `--replay <file>` | — | 读取录制文件；在请求前缀匹配期间直接返回录制结果，分叉后自动切回在线调用。 |

### 退出码（Exit Codes）

- `0`：正常结束（`result.reason` 为 `"completed"` 或无法继续缩小上下文而干净退出的 `"context_overflow"`）
- `2`：燃料耗尽（`OutOfFuel`，`exit = "out_of_fuel"`）
- `130`：收到 `SIGINT` 或 `SIGTERM` 中断（`AbortSignal` 取消挂起的流或子进程，`exit = "aborted"`）
- `64`：命令行参数缺失或非法
- `1`：其他未恢复的模型或运行时错误

---

## 2. 日志与会话产物（`--log <dir>`）

指定 `--log runs/exp1` 后，`dslh` 会在该目录下生成三类互补的数据文件：

1. **`events.jsonl`**：按时间顺序逐行追加的轻量级遥测流，每行带相对启动毫秒数 `t` 与 `event` 类型：
   - `start`：记录 `style`、`model`、`window`、`fuel`、`thinking`、`cwd`。
   - `llm`：模型名、耗时 `ms`、`stop` 原因、`in` / `out` / `cacheRead` / `cacheWrite` tokens、`cost`、工具调用数 `calls`、是否重放 `replayed`。
   - `tool`：工具名 `name`、耗时 `ms`、是否报错 `error`、`replayed`。
   - `read`：`readFile` 读取路径 `path`、是否成功 `ok`、`replayed`。
   - `retry`：指数退避重试次数、延迟与错误信息摘要。
   - `compaction`：压缩器名 `name`、发生阶段 `phase`（`"view"` 或 `"remember"`）、轮次 `turn`、压缩前后 token 数 `before` / `after`、消息条数 `msgsBefore` / `msgsAfter`（若失败则附带 `error`）。
2. **`summary.json`**：运行结束时由 `tally()` 一次性写出的汇总对象，供下游评测与统计脚本直接读取：
   ```json
   {
     "style": "codex",
     "model": "deepseek-v4.1-flash:1017",
     "window": 65536,
     "thinking": "max",
     "exit": "completed",
     "turns": 14,
     "fuelUsed": 31,
     "finalContextTokens": 18420,
     "llmCalls": 15,
     "toolCalls": 16,
     "toolErrors": 1,
     "fileReads": 0,
     "llmMs": 94210,
     "toolMs": 4120,
     "cost": 0,
     "tokens": { "input": 142000, "output": 19500, "cacheRead": 310000, "cacheWrite": 0, "total": 471500 },
     "compactionCount": 1,
     "compactions": [{ "type": "compaction", "name": "codex", "phase": "remember", "turn": 11, "before": 61200, "after": 12400, "msgsBefore": 23, "msgsAfter": 2 }],
     "projections": 0
   }
   ```
3. **`session/*.jsonl`**：由 `@earendil-works/pi-coding-agent` 的 `SessionManager` 写入的完整会话树，保存每一条提交的 `user`、`assistant`、`toolResult` 消息原文，并在每次成功的 `remember` 压缩后写入一条 `customType: "dslh.compaction"` 记录（含压缩后的完整新上下文 `messages`），便于事后逐轮审计信息丢失。

---

## 3. Harbor 容器评测适配器

`harbor/` 目录将 `dslh` 接入 [Harbor](https://pypi.org/project/harbor/) 框架，用于在本地 Docker / OrbStack 上运行容器化基准测试：

- **`harbor/dslh_agent.py`（`dslh_agent:Dslh`）**：继承 `BaseInstalledAgent`。安装阶段在容器内执行 `uname -m`，自动上传对应架构的静态单文件二进制 `dist/dslh-linux-x64` 或 `dist/dslh-linux-arm64` 至 `/usr/local/bin/dslh`（容器内无需预装 Node.js 或 Bun）；运行阶段仅通过进程执行环境（exec env）透传宿主机的 `OLLAMA_API_KEY` 与 `OLLAMA_BASE_URL`（不落盘任何密钥），将日志写往 `/logs/agent/dslh`（由 Harbor 自动同步回宿主机 `<trial>/agent/dslh/`），并在结束后从 `summary.json` 回填 Harbor 的 `n_input_tokens`（`input + cacheRead`）、`n_cache_tokens` 与 `n_output_tokens`。为了在多风格混合任务中区分配置，`to_agent_info()` 会将 agent 名称编码为 `dslh-<style>-w<window>-t<thinking>`。
- **`harbor/job_config.py`**：生成单任务多智能体的 Harbor `JobConfig`。相比按风格串行跑多个独立 job，把所有 `(style, window)` 组合放进同一个 job 可以共享同一个并发池（避免慢任务拖尾闲置槽位），并自动为禁网任务（如 `batched-eval-parity`）配置 `"extra_allowed_hosts": ["ollama.com"]`。
- **`harbor/run.sh`**：封装 `oracle`（验证 Docker 与参考解）、`stub`（零模型调用验证适配器链路）、`smoke`、`tasks` 与 `grid` 快捷命令。

常用启动方式：

```bash
# 1. 编译 Linux 容器二进制
bun run build:linux

# 2. 生成共享并发池的 Harbor JobConfig 并启动评测
uv run --no-project harbor/job_config.py \
  --job-name pilot-w64k \
  --windows 65536 \
  --concurrency 4 > /tmp/job.json

set -a; source .env; set +a
PYTHONPATH=harbor harbor run -c /tmp/job.json -y
```

---

## 4. 实验设计：FrontierHarness Eval v1.1

### 基准、模型与窗口设置

- **评测集**：**FrontierHarness Eval v1.1**（`frontier-harness-eval/frontier-harness-eval@v1.1.0`），共 **62 个真实终端与软件工程任务**（基于 terminal-bench 容器环境，含独立验证脚本打分）。
- **底层模型**：通过 Ollama OpenAI 兼容端点调用 **`deepseek-v4.1-flash:1017`**，全程固定 **`--thinking max`**（`reasoning_effort: "max"`，最大输出 `131,072` tokens），保证主循环与摘要调用拥有同等的推理能力。
- **双窗口对照条件**：
  - **主实验条件（64K：`--window 65536`）**：人为施加中长程上下文压力，使多步探索、长命令输出与文件编辑频繁触及窗口边界，迫使各家 compaction 策略真实介入。
  - **对照条件（1M：`--window 1048576`）**：无压缩或极少压缩的原始上下文天花板对照（control），用于分离“模型+基础工具本身的解题上限”与“64K 压缩带来的退化或增益”。

### 研究问题（Research Questions）

1. **RQ1（表达力 Expressiveness）**：一个极简的 5 角色 + `Rewrite` TypeScript DSL 能否在不修改内核的前提下，简洁、忠实地表达主流生产级 coding agent（`pi`、`codex`、`claude-code`、`swe-agent`、`gemini-cli`、`openhands`）以及复合控制流（`plan-execute`）？
2. **RQ2（上下文压力下的关键角色与机制）**：严格固定模型（`deepseek-v4.1-flash:1017`）、提示词与工具集，在 64K 窗口相对于 1M 对照窗口的压力下，`view` 投影遮罩 vs. `remember` 破坏性摘要、切分与原文保留策略（保留用户指令 / 保留尾部 / 重读近期文件）、以及对话内（in-context）vs. 对话外（out-of-band）摘要各自对解题率与资源消耗产生多大影响？
3. **RQ3（跨风格组合与策略搜索）**：在统一的 DSL 程序空间上，将正交机制跨角色组合（例如在 `view` 层遮罩旧工具输出 + 在 `remember` 层执行增量摘要 + 错误反思）或对参数与步骤组合做系统搜索，能否超越单一现有产品的压缩风格？
4. **RQ4（受控自我修改 Self-Modification）**：在 `IO` 能力边界、`fuel` 终止保证与确定性 `record/replay` 反事实检验的保护下，智能体能否根据失败轨迹自主诊断并演化出更优的 `--program` 压缩/循环程序，而不触发目标劫持或改坏运行时？

### 核心评测指标（Metrics）

| 指标 | 计算口径（来自 Harbor `result.json` 与 `dslh` `summary.json`） | 关注点 |
| :--- | :--- | :--- |
| **Pass rate** | 通过容器独立 verifier 的任务比例（平均 reward） | 压缩后关键约束、文件路径与进度信息的保持能力 |
| **Cost / pass** | 总消耗 token（或折算成本）除以成功通过的任务数 | 达成单位有效解题所需的真实算力效率 |
| **Cache hit** | `cacheRead / (input + cacheRead)` | 策略对前缀 KV cache 的友好度（如 `askInContext` 与尾部追加 vs. 全量改写前缀） |
| **Compactions** | `compactionCount`（`remember` 破坏性重写次数）与 `projections`（`view` 投影轮数），及单次压缩前后 token 比 | 策略介入频率与实际压缩比 |
| **Turns** | 完成或终止时的总轮数 `turns`（及 `llmCalls`） | 检测摘要是否引发“轨迹拉长”（trajectory elongation，见 Complexity Trap, arXiv:2508.21433）或重复试错 |

---

## 5. 实验结果

> **Pilot running**
>
> 端到端链路已在 `terminal-bench/regex-log` 上完成冒烟验证（Harbor `0.28.0` + `deepseek-v4.1-flash:1017` + `--style pi`：verifier reward `1.0`，共 18 次 LLM 调用，耗时 3 分 24 秒）。面向 FrontierHarness Eval v1.1 的多风格 64K / 1M 先导实验（pilot）目前正在运行中，完整对比表格与消融分析将在运行结束后更新至本节。
