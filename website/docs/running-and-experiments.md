---
id: running-and-experiments
slug: /running-and-experiments
title: 实验设计与进展
description: FrontierHarness Eval 上的受控实验设计、前期试跑观察到的工程现象，以及当前运行状态。
---

本页记录用于在受控条件下对比各 compaction 策略的实验设计、开发阶段试跑发现的具体现象，以及当前评测任务的运行进度。如果你需要了解命令行录制回放或容器评测的操作步骤，请参阅[录制与回放运行](./guides/record-and-replay)与[在 Harbor 上评测](./guides/harbor)。

```python title="受控实验因子矩阵（harbor/job_config.py）"
# 所有实验组保持固定：
#   dataset  = "frontier-harness-eval/frontier-harness-eval@v1.1.0"  # 共 62 道题
#   model    = "deepseek-v4.1-flash:1017"
#   thinking = "max", fuel = 3000, system = CODING_AGENT
#   tools    = [bash, read, edit, write]  # 统一使用 direct 工具模式
#
# 实验自变量（view、remember 与触发线）：
#   style    in ["pi", "codex", "claude-code", "swe-agent", "gemini-cli", "plan-execute"]
#   window   in [65536, 1048576]          # 紧凑压缩窗口 vs 1M 极少压缩对照组
#   bounded  in ["none", 0.6]             # 忠实复现上游行为 vs 强制体积上界
```

## 受控实验设计

现成的开源或商业编程 harness 往往同时绑定了各自不同的提示词、工具实现、重试逻辑与 context compaction，直接跑分很难分清差异究竟来自 compaction 还是工具细节。

本项目的基准实验将模型、提示词与基础工具全部固定，只改变内置 `Program`（各 style）的上下文策略：

- **评测基准**：[FrontierHarness Eval](https://frontierharness.org) `v1.1.0`（共 `62` 道终端编程题，通过 Harbor 在各自的 Docker 容器内执行并判分）。
- **模型与推理配置**：统一通过 Ollama Cloud 的兼容 OpenAI 接口调用 `deepseek-v4.1-flash:1017`，固定开启 `thinking: "max"` 与 `fuel: 3000`。
- **共享模型、提示词与工具**：所有 style 共用完全一致的 `CODING_AGENT` system prompt 和四个 `pi-coding-agent` 工具（`bash`、`read`、`edit`、`write`）；除六个核心 style 外，仓库也内置了无压缩对照 `none` 与无模型截断基线 `truncate`。
- **双窗口对照**：将频繁触发压缩的 `--window 65536`（`64K`）与几乎不触发压缩的 `--window 1048576`（`1M`）配对，单独剥离出 compaction 带来的准确率变化与成本节省。
- **统计与剔除规则（`analysis/summarize.py`）**：
  - **有效计分（scored）与基础设施故障（infra）**：评分器正常产出得分，或因 agent 自身原因失败（已启动后的非零退出码、agent 超时、上下文/输出超限、`context_overflow`、`out_of_fuel`，无得分时记为 `0` 分）的试验均纳入计分；因 Docker 拉取/启动异常、评分器超时或缺失得分、agent 未启动（无日志且 0 次模型调用）或模型接口 `5xx`/`429`/网络断连中断的试验归为 `infra`，在同槽位有计分结果时自动剔除。
  - **成本核算**：默认使用 `events.jsonl` 中每条 `llm` 事件记录的费用（或通过 `--price-*` / `DSLH_MODEL_PRICE_*` 按 `deepseek-v4.1-flash` 单价——未缓存输入 `$0.30`、缓存读取 `$0.006`、输出 `$1.20` / 百万 token——重新核算），并将紧邻非 `view` `compaction` 事件前的无工具摘要调用从主循环开销中拆分出来统计。
  - **契约健康度**：统计 `no-shrink` 与 `thrash` 违约次数、`boundedFallbacks` 兜底次数以及压缩后平均窗口占比 `meanPostFraction`。

## 单题试跑中的前期观察

在实现与单题冒烟测试阶段，日志已经捕捉到三类促使我们完善监控指标的真实行为：

1. **忠实 style 的压缩抖动（16K 窗口下的 `pi`）**：在 `16_384` 小窗口试跑中，`pi` 在触发线 `12.3K` 处仅把上下文从 `12.7K` 压到 `11.9K` token，落在 5% 防抖余量之内并触发了 `thrash` 违约事件。
2. **为什么 `keepNewest` 必须保留最新一轮**：`bounded()` 早期的兜底实现只保留 `[task, note]`。在一次真实运行中，丢失最新一轮导致模型在 18 轮里把同一个大文件重复读取了 9 次；改为保留最新完整轮次（超长时二分截断其工具输出）后消除了重复重读。
3. **`codemode` 默认未主动过滤输出**：在使用 `deepseek-v4.1-flash:1017` 的冒烟运行中，模型编写的脚本几乎原样打印了嵌套工具返回的内容（`outputToNestedRatio` 接近 `1.0`），虽减少了轮次往返，尚未直接节省上下文体积。

## 当前实验进度

目前正式对比实验仍在运行中，暂不对各 style 的优劣下任何结论：

- **`pilot-v1`（已暂停）**：在合入 `codemode` 与 `bounded()` 之前，于 `--window 65536`（`thinking: max`，提交 `1571b92`）启动过一次小规模试跑，随后按计划暂停以补齐功能。暂停前完成评分的两道短题（`log-summary-date-ranges` 与 `fix-git`，共 `12` 个有效计分试验）全部通过（`12/12`），峰值上下文均低于 `29K` token，未触发 `remember` 压缩（其中 `swe-agent` 因每轮滑动 `view` 遮盖窗口，缓存命中率约为 `40.5%`，其余仅追加消息的轮次为 `81%` 至 `91.5%`；较长的 `batched-eval-parity` 在取消前多次触发了压缩）。同时发现两个作业叠加至约 20 路并发容器时会触发服务端 HTTP `429` 限流。
- **`pilot-v2`（正在运行）**：基于提交 `44235d1`，目前正在 FrontierHarness 全部 `62` 道题、六个核心 style（`pi`、`codex`、`claude-code`、`swe-agent`、`gemini-cli`、`plan-execute`）上以 `--window 65536`、`thinking: max`、`fuel: 3000` 运行合并并发池作业，并将并发数控制在 `n_concurrent_trials = 8` 以规避限流。完整结果将在整批试验跑完并完成判分后公布。
