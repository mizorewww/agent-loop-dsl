---
id: harbor
slug: /guides/harbor
title: 在 Harbor 上评测
description: 使用 dslh Harbor 适配器在本地 Docker 容器中运行 FrontierHarness Eval 基准任务。
---

`harbor/` 目录将 `dslh` 接入 [Harbor](https://pypi.org/project/harbor/) 评测框架，用于在本地 Docker 容器中运行 [FrontierHarness Eval](https://frontierharness.org)（`frontier-harness-eval/frontier-harness-eval@v1.1.0`）任务集：

```bash
bun run build:linux
harbor/run.sh oracle
STYLE=pi WINDOW=65536 harbor/run.sh smoke 'terminal-bench/regex-log'
```

## 前置准备

1. 通过 `uv` 安装 Harbor，并确认本机 Docker（或 OrbStack）正在运行：

   ```bash
   uv tool install harbor
   docker info
   ```

2. 交叉编译供容器内使用的单文件 Linux 可执行程序（`dist/dslh-linux-x64` 与 `dist/dslh-linux-arm64`，已内嵌 QuickJS Wasm 与 `codemode` worker）：

   ```bash
   bun run build:linux
   ```

3. 复制 `.env.example` 为仓库根目录的 `.env`，配置接口、密钥与模型规格（以下是实验所用的值，接口为 Ollama Cloud；`DSLH_MODEL_*` 的含义见[命令行参考](../reference/cli-and-logs)）。`harbor/run.sh` 与 `harbor/dslh_agent.py` 在运行时直接通过容器进程环境变量传入这些配置，不会把密钥写入作业配置文件或 `dslh-params.json`：

   ```ini title=".env"
   OPENAI_BASE_URL=https://ollama.com/v1
   OPENAI_API_KEY=your-api-key
   DSLH_MODEL=deepseek-v4.1-flash:1017
   DSLH_MODEL_CONTEXT_WINDOW=1048576
   DSLH_MODEL_MAX_TOKENS=131072
   DSLH_MODEL_REASONING=on
   DSLH_MODEL_THINKING_LEVELS=xhigh=xhigh,max=max
   DSLH_MODEL_PRICE_INPUT=0.30
   DSLH_MODEL_PRICE_CACHED_INPUT=0.006
   DSLH_MODEL_PRICE_OUTPUT=1.20
   ```

## 用 `harbor/run.sh` 跑单题验证与网格评测

`harbor/run.sh` 封装了常用的检查与评测子命令：

```bash
# 在 terminal-bench/regex-log 上运行官方参考解，验证 Docker 环境
harbor/run.sh oracle

# 用本地桩脚本测试二进制上传与日志回收（不发起模型请求）
harbor/run.sh stub

# 指定真实模型与 style 跑单道题
MODEL=deepseek-v4.1-flash:1017 STYLE=codex WINDOW=65536 harbor/run.sh smoke '*/fix-git'

# 4 并发运行数据集前 10 道题
STYLE=pi CONCURRENCY=4 harbor/run.sh tasks 10

# 按顺序运行 style x window 网格
STYLES="pi codex" WINDOWS="65536 131072" N_TASKS=5 ATTEMPTS=1 CONCURRENCY=4 harbor/run.sh grid
```

`harbor/run.sh` 支持的环境变量：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `MODEL` | `$DSLH_MODEL` | 传给 `dslh --model` 的模型标识。 |
| `STYLE` / `STYLES` | `pi codex claude-code swe-agent gemini-cli plan-execute` | 单个 style（用于 `smoke`、`tasks`）或空格分隔列表（用于 `grid`）；也支持 `swe-agent-bounded`、`none`、`truncate`、`pi-codemode`、`swe-agent-codemode`。 |
| `WINDOW` / `WINDOWS` | `131072` / `131072 65536 1048576` | 单个窗口大小或 `grid` 使用的窗口列表。 |
| `FUEL` | `dslh` 默认值（`3000`） | 可选覆盖 `--fuel`。 |
| `TOOLS` | style 默认值 | 可选覆盖 `--tools`（`direct`、`codemode-on`、`codemode-only`）。 |
| `BOUNDED` | 未设置（保持原样） | 可选开启 `--bounded` 上界（`<= 1` 为窗口比例，`> 1` 为 token 数）。 |
| `ATTEMPTS` | `1` | 每道题重复试验次数（`harbor -k`）。 |
| `CONCURRENCY` | `2` | 并行容器数量（`harbor -n`）。 |
| `TASKS` / `N_TASKS` | 全部题目 | 空格分隔的题目通配符（`-i`）或题目数量上限（`-l`）。 |
| `JOBS_DIR` | `<repo>/jobs` | Harbor 结果输出目录（可用 `harbor view jobs` 在浏览器查看）。 |
| `EXTRA` | 空 | 透传给 `harbor run` 的附加参数（如 `--verifier-timeout-multiplier 3`）。 |

## 用 `harbor/job_config.py` 共享并发池运行多 Style

`run.sh grid` 按 style 顺序串行启动作业，慢题会让后续 style 空等空闲槽位。正式跑多组对比时，使用 `harbor/job_config.py` 生成单份合并 `JobConfig`，让所有 `(window, style, bounded)` 组合共享同一个并发工作池：

```bash
set -a; source .env; set +a

uv run --no-project harbor/job_config.py \
  --job-name exp-w64k \
  --jobs-dir jobs \
  --model "$DSLH_MODEL" \
  --styles pi codex claude-code swe-agent gemini-cli plan-execute \
  --windows 65536 \
  --bounded none 0.6 \
  --thinking max \
  --concurrency 8 > /tmp/exp-w64k.json

PYTHONPATH=harbor harbor run -c /tmp/exp-w64k.json -y
```

`job_config.py` 会从当前环境变量读取 `OPENAI_BASE_URL` 并将其主机名写入 `"extra_allowed_hosts"`（可用 `--allow-host` 覆盖；实验中为 `ollama.com`），让 `batched-eval-parity` 这类禁用公网的题目仍能访问模型接口；同时默认将评分器超时倍率 `verifier_timeout_multiplier` 设为 `3.0`（省略 `--jobs-dir` 时默认输出到 `/tmp/research/self-mod-agent-dsl/jobs`）。

## 用 `analysis/summarize.py` 汇总结果表

每个试验目录都包含 Harbor 生成的 `result.json` 以及 `<trial>/agent/dslh/{summary.json,events.jsonl}`。运行汇总脚本即可导出各 style 的通过率、费用与压缩统计表：

```bash
uv run --no-project analysis/summarize.py jobs/exp-w64k --out /tmp/exp-summary
```

脚本会在输出目录写出 `per_style.md`、`per_style.csv`、`trials.csv`、`matrix.csv` 与 `tasks.md`。在作业运行途中，也可以加 `--progress --expected <总试验数>` 快速查看当前完成进度与累计模型花费。

汇总按模型、推理档位、风格与窗口分组，再按完整任务名选取最近的 `--attempts` 次计分结果。预实验和正式实验分别指定作业目录，便于独立比较。

`trials.csv` 和 `per_style.csv` 分列规划费用 `plan_cost`、摘要费用 `comp_cost` 和排除回放的在线请求费用 `live_cost`。总成本包含整条轨迹。`--progress` 的 `spent` 统计所有尝试的在线请求，包括基础设施故障。旧日志没有请求用途，摘要费用按事件顺序估算，无法单独还原规划费用。

## 容器运行注意事项

- Harbor 适配器 `harbor/dslh_agent.py` 在容器内通过 `--style` 运行打包进 `dist/dslh-linux-*` 的内置 style（如需在 Harbor 中评测自定义 `Program`，需先在 `src/styles/` 注册并重新执行 `bun run build:linux`）。
- FrontierHarness v1.1 题目镜像均为 `linux/amd64`（基于 Debian/Ubuntu glibc）。在 Apple Silicon Mac 上容器通过模拟层运行，`dslh_agent.py` 会在容器内检查 `uname -m` 并自动上传 `dist/dslh-linux-x64`。
- 不少题目的评分器会在容器内现场下载 `uv` 与 CPython；网络较慢时请保持 `--verifier-timeout-multiplier 3`，避免评分阶段超时误判。
