---
id: running-and-experiments
title: 运行、日志与评测实验
sidebar_position: 7
---

除了作为 TypeScript 库被导入，本仓库还提供用于单题调试、离线重放与容器评测的命令行工具。你可以用 `dslh` 在本地目录跑通单个任务、查看结构化日志，或把外部调用录制成重放文件。批量跑基准测试时，`harbor/` 适配器会把 Linux 可执行文件送入隔离的 Docker 容器沙箱中执行。

## 构建与运行 dslh 命令行工具

本地安装依赖后，直接运行 `bun src/cli.ts` 即可启动。针对未预装 Bun 的容器，`bun run build` 编译本机二进制，`bun run build:linux` 则交叉编译 `x64` 与 `arm64` Linux 二进制。为支持单文件下的代码模式，`src/lib/sandbox.ts` 内嵌了 QuickJS 的 WebAssembly 文件，`package.json` 也把 `src/codemode-worker.ts` 一同打包。

`--model` 参数支持两种格式。传入 `provider/id` 时，运行器会在 `pi-ai` 内置目录中查找对应厂商，并从环境变量读取接口密钥。传入裸模型名（或 `ollama/<id>`）时，它连接由 `--base-url` 或 `OLLAMA_BASE_URL` 指定的兼容 OpenAI 接口，并读取对应密钥环境变量。对推理模型，`src/pi.ts` 配置了 `thinkingLevelMap`，使 `--thinking xhigh` 与 `max` 原样发给服务端而不被降为 `high`。

```bash
# 编译本机与 Linux 容器使用的单文件可执行程序
bun run build
bun run build:linux

# 运行单次任务：开启 bounded 上界保护，同时将外部 IO 录制到 trace.json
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

# 离线重放刚才的运行：在请求未发生分叉前不访问网络也不执行终端命令
bun src/cli.ts \
  --style claude-code \
  --instruction task.md \
  --window 65536 \
  --replay runs/claude-code-demo/trace.json
```

| 参数 / 退出码 | 默认值 | 含义说明 |
| :--- | :--- | :--- |
| `--style <name>` | 二选一必填 | 内置风格：`pi`、`codex`、`claude-code`、`swe-agent`、`gemini-cli`、`plan-execute`、`pi-codemode`、`swe-agent-codemode` |
| `--program <file.ts>` | 二选一必填 | 自定义程序路径（导出 `default: Program` 或 `program(dsl): Program`） |
| `--instruction <file>` | 必填 | 存放任务说明文本的文件路径 |
| `--model <spec>` | `glm-5.3-flash` | 模型标识（裸 ID 连接兼容 OpenAI 的 Ollama 接口，`provider/id` 查找内置目录） |
| `--window <N>` | `131072` | 压缩触发器度量所用的目标上下文窗口词元数 |
| `--fuel <N>` | `3000` | 单次运行允许的最大外部 `io` 调用次数 |
| `--thinking <level>` | `max` | 推理档位：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`（作用于全部模型调用） |
| `--tools <mode>` | 风格默认值 | 覆盖工具模式：`direct`、`codemode-on`、`codemode-only` |
| `--bounded <limit>` | 默认关闭 | 用 `bounded()` 包裹 `remember` 阶段（`<= 1` 为窗口比例，`> 1` 为词元数） |
| `--log <dir>` | 默认关闭 | 写入 `events.jsonl`、`summary.json` 与 `session/` 会话记录的目录 |
| `--cwd <dir>` | 当前目录 | 四个编程工具执行命令和读写文件的工作目录 |
| `--base-url <URL>` | 环境变量或 Ollama | 覆盖兼容 OpenAI 接口的服务端基础地址 |
| `--timeout-ms <N>` | 无限制 | 单次 HTTP 模型请求的超时毫秒数 |
| `--record` / `--replay` | 默认关闭 | 将 `IOLog` 写入指定 JSON 文件，或读取该文件执行确定性重放 |
| 退出码 `0` / `2` / `130` / `1` | 无 | `0` 正常返回（`completed` 或 `context_overflow`）；`2` 燃料耗尽；`130` 信号中断；`1` 运行报错；`64` 参数错误 |

## 日志目录结构与统计指标

指定 `--log <dir>` 后，运行器会在该目录下生成三类文件。第一类 `events.jsonl` 采用每行一条 JSON 的 JSONL 格式，按相对毫秒数 `t` 顺序记录全部事件。记录的事件涵盖启动配置、模型用量、工具与脚本执行、网络重试，以及压缩、契约违约和有界兜底。

第二类 `summary.json` 在进程退出时写出，汇总总耗时、轮数、燃料、`peakContextTokens` 与费用。其中 `compactions` 列出 `remember` 压缩记录，`contracts` 统计违约与兜底次数，而 `codemode` 统计脚本调用与过滤比值。第三类 `session/*.jsonl` 由 `SessionManager` 写入，保存每轮提交的原始消息和每次压缩后的完整上下文快照。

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
    "viewBoundedFallbacks": 0,
    "postFractions": [0.312],
    "meanPostFraction": 0.312
  }
}
```

## 用 Harbor 在本地容器运行 FrontierHarness Eval

`harbor/dslh_agent.py` 对接 [Harbor](https://pypi.org/project/harbor/) 框架，在本地 Docker 容器中运行 [FrontierHarness Eval](https://frontierharness.org) v1.1。容器启动后，适配器先检查架构类型，把宿主机 `dist/` 下对应的 Linux 二进制上传到 `/usr/local/bin/dslh`。接着它写入题目文件，通过进程环境变量传入模型服务地址与密钥，并在运行结束后把 `/logs/agent/dslh` 拷回宿主机试验目录。

快速验证单题可使用 `harbor/run.sh`，它包含参考解测试 `oracle`、不调模型的流程自检 `stub`、单题测试 `smoke` 和顺序网格 `grid`。同时评测多种风格或窗口时，可用 `harbor/job_config.py` 生成单份合并配置交给 `harbor run -c`（支持 `--tools` 与 `--bounded` 因子）。合并作业让所有风格共享同一个并发池，避免慢题占住槽位，并自动放行 `ollama.com` 以支持限制公网的题目。评测完成后，运行 `analysis/summarize.py` 即可汇总各试验目录的得分、成本与契约违约表。

```bash
# 1. 编译 Linux 二进制并运行单题快速验证
bun run build:linux
MODEL=deepseek-v4.1-flash:1017 STYLE=pi WINDOW=65536 harbor/run.sh smoke 'terminal-bench/regex-log'

# 2. 生成多风格共享并发池的 Harbor 配置并启动评测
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

## 实验设计与前期试跑（Pilot v1）记录

计划中的主实验统一采用 `deepseek-v4.1-flash:1017` 模型，并全程开启 `thinking: max`。评测覆盖 FrontierHarness Eval v1.1 的 62 道编程题，各风格共用相同的系统提示词与四个工具。实验将 `64K` 紧凑窗口与很少压缩的 `1M` 对照窗口配对，测量通过率、费用、缓存命中率及契约违约数。

在合入代码模式与 `bounded` 之前，项目曾运行过一次小规模试跑（`pilot-v1`），随后暂停以完成功能补充。试跑期间跑完评分的两道短题（`log-summary-date-ranges` 与 `fix-git`）取得了 `12/12` 全部通过。这两道题的峰值上下文均低于 `29K` 词元而未触发 `remember` 压缩，只有较长的 `batched-eval-parity` 在超时或取消前多次触发了压缩。试跑还发现两个作业叠加到约 20 路并发时会触发 Ollama 的 HTTP `429` 限流。因此后续正式运行将并发度控制在 `8` 以内，目前尚未对各风格优劣作结论。
