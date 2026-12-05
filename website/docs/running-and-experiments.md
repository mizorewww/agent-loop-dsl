---
id: running-and-experiments
title: 运行、日志与评测实验
sidebar_position: 7
---

除了作为 TypeScript 库被导入使用，仓库还提供了一套从单任务调试到容器化批量评测的完整命令行链路。你可以用 `dslh` 在本地目录跑通单个任务、检视每一次调用与压缩生成的结构化日志，或者把运行轨迹录制成离线重放文件。在需要批量运行基准测试时，`harbor/` 目录下的适配器会把独立编译的 Linux 二进制送入隔离的 Docker 容器（一种打包了操作系统依赖的轻量级隔离运行环境）中执行任务。

## 构建与运行 dslh 命令行工具

在本地开发时，安装完依赖即可直接通过 `bun src/cli.ts` 启动运行器。如果需要在没有预装 Node.js 或 Bun 的评测容器里运行，可以执行 `bun run build` 编译本机二进制，或执行 `bun run build:linux` 交叉编译出 `dist/dslh-linux-x64` 与 `dist/dslh-linux-arm64` 两个独立可执行文件。编译脚本使用了两个打包细节来让代码模式在单文件二进制里正常工作：`src/lib/sandbox.ts` 通过 `with { type: "file" }` 将 QuickJS 的 WebAssembly 字节码内嵌进产物，同时把 `src/codemode-worker.ts` 作为第二个编译入口一并打入包内。

连接模型服务时，`--model` 支持两种写法。如果传入形如 `provider/id` 的名字，运行器会从 `pi-ai` 内置目录中查找对应厂商，并读取该厂商约定的环境变量凭证。如果传入不带斜杠的裸模型名（或 `ollama/<id>`），运行器则连接由 `--base-url`、`OLLAMA_BASE_URL` 或 `OPENAI_BASE_URL` 指定的兼容 OpenAI 接口地址（默认 `https://ollama.com/v1`），并从 `OLLAMA_API_KEY` 或 `OPENAI_API_KEY` 读取凭证。对于推理模型，`src/pi.ts` 配置了 `thinkingLevelMap`，使 `--thinking xhigh` 与 `--thinking max` 原样传给服务端而不会被降级截断。

```bash
# 编译本机与 Linux 容器所用的独立二进制文件
bun run build
bun run build:linux

# 运行一次任务：开启 bounded 上界保护，同时把外部 IO 录制到 trace.json
bun --env-file=.env src/cli.ts \
  --style claude-code \
  --model deepseek-v4.1-flash:1017 \
  --instruction task.md \
  --cwd ./repo \
  --window 65536 \
  --thinking max \
  --bounded 0.75 \
  --log runs/claude-code-demo \
  --record runs/claude-code-demo/trace.json

# 离线重放刚才的运行：只要请求未分叉就不会发起任何真实网络或终端调用
bun src/cli.ts \
  --style claude-code \
  --instruction task.md \
  --window 65536 \
  --replay runs/claude-code-demo/trace.json
```

| 参数 / 退出码 | 默认值 | 含义说明 |
| :--- | :--- | :--- |
| `--style <name>` | 必填其一 | 选择内置风格：`pi`、`codex`、`claude-code`、`swe-agent`、`gemini-cli`、`plan-execute`、`pi-codemode`、`swe-agent-codemode` |
| `--program <file.ts>` | 必填其一 | 加载自定义程序文件（导出 `default: Program` 或 `program(dsl): Program`） |
| `--instruction <file>` | 必填 | 存放任务描述文本的文件路径 |
| `--model <spec>` | `glm-5.3-flash` | 模型标识（裸 ID 走兼容 OpenAI 的 Ollama 端点，`provider/id` 走内置模型目录） |
| `--window <N>` | `131072` | 供压缩触发器度量的目标上下文窗口词元数 |
| `--fuel <N>` | `3000` | 单次运行允许的最大外部 `io` 调用次数 |
| `--thinking <level>` | `max` | 推理强度：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`（作用于含摘要在内的全部模型调用） |
| `--tools <mode>` | 沿用风格默认值 | 覆盖工具暴露模式：`direct`、`codemode-on`、`codemode-only` |
| `--bounded <limit>` | 关闭（忠实模式） | 用 `bounded()` 包裹 `remember` 阶段（`<= 1` 按窗口比例，`> 1` 按词元数） |
| `--log <dir>` | 不落盘 | 输出 `events.jsonl`、`summary.json` 与 `session/` 会话记录的目标目录 |
| `--cwd <dir>` | 当前目录 | 四个编程工具执行命令和读写文件的工作目录 |
| `--record` / `--replay` | 关闭 | 将 `IOLog` 写入指定 JSON 文件，或从该文件读取并执行确定性重放 |
| 退出码 `0` / `2` / `130` / `1` | 无 | `0` 正常结束（含 `completed` 与 `context_overflow`）；`2` 燃料耗尽；`130` 信号中断；`1` 其他异常；`64` 参数错误 |

## 日志目录结构与统计字段

传入 `--log <dir>` 后，运行器会在该目录下生成三份结构化产物，分别服务于时间线排查、批量聚合分析和完整上下文回看。第一份文件 `events.jsonl` 采用 JSONL 格式（每行一条独立 JSON 对象），按时间顺序记录带相对毫秒戳 `t` 的运行事件。事件类型涵盖启动参数（`start`）、模型用量（`llm`）、工具与脚本调用（`tool`、`codemode`、`read`）、网络重试（`retry`），以及压缩记录（`compaction`）、契约违约（`compaction-violation`）和有界兜底（`bounded-fallback`）。第三份产物 `session/*.jsonl` 由 `pi-coding-agent` 的 `SessionManager` 写入，完整保存了每一轮提交到主线的原始消息以及每次破坏性压缩生成的新上下文快照。

第二份文件 `summary.json` 在进程退出时写出，汇总了整次运行的核心计数。文件顶层记录总耗时、轮次数、消耗燃料、`peakContextTokens`（服务端报告过的单次最大输入加缓存词元数）与总费用。针对压缩与工具研究，它还细分了三个子块：`compactions` 列出历次破坏性压缩明细（`view` 阶段的临时遮盖单独计入整数 `projections`），`contracts` 统计 `no-shrink` 与 `thrash` 违约次数、`bounded` 兜底次数及压缩后窗口占比序列 `postFractions`。开启代码模式时，`codemode` 子块则会额外给出脚本执行数、嵌套调用数以及衡量输出过滤程度的 `outputToNestedRatio`。

```json
{
  "style": "claude-code",
  "bounded": 0.75,
  "window": 65536,
  "thinking": "max",
  "exit": "completed",
  "turns": 18,
  "fuelUsed": 41,
  "peakContextTokens": 58420,
  "compactionCount": 1,
  "projections": 0,
  "contracts": {
    "violations": { "no-shrink": 0, "thrash": 0 },
    "viewViolations": { "no-shrink": 0, "thrash": 0 },
    "boundedFallbacks": 0,
    "boundedExceeded": 0,
    "postFractions": [0.312],
    "meanPostFraction": 0.312
  }
}
```

## 用 Harbor 在本地容器运行 FrontierHarness Eval

为了在真实软件工程任务上公平对比不同风格，仓库的 `harbor/` 目录提供了对接 [Harbor](https://pypi.org/project/harbor/) 评测框架的已安装智能体适配器（`harbor/dslh_agent.py`）。每个任务的 Docker 容器启动后，适配器会自动检测容器架构（`x86_64` 或 `aarch64`），把宿主机 `dist/` 下对应的 Linux 二进制上传到容器内的 `/usr/local/bin/dslh`，因此容器内部不需要安装 Node.js 或 Bun。随后适配器把题目说明写入临时文件，通过进程环境变量把 `.env` 中的服务地址与凭证传给 `dslh`，并将容器内的 `/logs/agent/dslh` 同步回宿主机试验目录。

日常调试单个题目时可以直接运行 `harbor/run.sh`，它封装了参考解校验（`oracle`）、不调模型的空跑自检（`stub`）、单题冒烟（`smoke`）和串行网格运行。若要同时评测多种风格，推荐使用 `harbor/job_config.py` 生成单份合并作业配置交给 `harbor run -c` 执行。这样所有风格会共享同一个并发工作池，避免某一种风格在慢题上卡住时让其他并发槽位空转。该脚本还会自动配置 `extra_allowed_hosts: ["ollama.com"]`，为禁用了公网但仍需请求模型接口的题目（如 `batched-eval-parity`）放行模型域名。

```bash
# 1. 构建 Linux 容器二进制并跑一次单题冒烟测试
bun run build:linux
MODEL=deepseek-v4.1-flash:1017 STYLE=pi WINDOW=65536 harbor/run.sh smoke 'terminal-bench/regex-log'

# 2. 生成多风格共享并发池的 Harbor 作业配置并启动运行
uv run --no-project harbor/job_config.py \
  --job-name exp-w64k \
  --model deepseek-v4.1-flash:1017 \
  --styles pi codex claude-code swe-agent gemini-cli plan-execute \
  --windows 65536 \
  --thinking max \
  --concurrency 6 > /tmp/exp-w64k.json

set -a; source .env; set +a
PYTHONPATH=harbor harbor run -c /tmp/exp-w64k.json -y
```

## 实验设计与前期联调（Pilot v1）现状

围绕这套底座制定的主实验统一采用 `deepseek-v4.1-flash:1017` 模型，并全程开启最高推理档位 `thinking: max`。评测基准选用 [FrontierHarness Eval](https://frontierharness.org) v1.1 数据集的全部 62 道终端编程任务（`frontier-harness-eval@v1.1.0`），在固定模型、系统提示词与四个工具的前提下横向对比各内置风格。为了真正观察到上下文压缩的行为差异，主实验把触发窗口收紧到 `64K`（`65,536` 词元），同时设置一组 `1M`（`1,048,576` 词元，几乎不触发压缩）的对照窗口作为基线，测量解题通过率、词元成本、提示词缓存命中率与契约违约率。

在正式铺开全量网格之前，项目先运行了一轮小规模联调试跑（`pilot-v1`，在合入代码模式与 `bounded` 之前执行），目前已暂停以完成这些功能升级与参数调优。在这轮联调已跑完评分的两道短题（`log-summary-date-ranges` 与 `fix-git`）上，参与测试的风格取得了 `12/12` 全部通过的结果。由于这两道题步骤较少、峰值上下文均未超过 `29K` 词元，破坏性压缩在它们上面均未触发，只有耗时很长的 `batched-eval-parity` 任务在超时或取消前多次触发了各风格的压缩逻辑。联调同时测出了云端接口的并发边界：当两个作业叠加使总并发请求数接近 20 路时，Ollama 接口开始返回 HTTP `429`（`too many concurrent requests`），因此后续正式运行将总并发度限制在 `8` 路以内。除上述联调现象外，目前尚未得出任何关于各风格优劣的正式评测结论。
