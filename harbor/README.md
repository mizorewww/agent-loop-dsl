# Running FrontierHarness Eval locally with `dslh`

Runs the [FrontierHarness Eval](https://frontierharness.org) task set (`frontier-harness-eval/frontier-harness-eval@v1.1.0`,
terminal-bench tasks) on local Docker through [Harbor](https://pypi.org/project/harbor/). You don't need Runta or Baseten.
Models come from an OpenAI-compatible endpoint configured in `.env`. Our experiments use Ollama Cloud (`https://ollama.com/v1`).

## Setup

```bash
uv tool install harbor            # plain package is enough for -e docker (tested: 0.28.0)
docker info                       # Docker / OrbStack must be running
bun run build                     # or however dist/dslh-linux-{x64,arm64} get built
```

`.env` at the repo root (copy `.env.example`) defines the following, all passed into the container:
- `OPENAI_API_KEY` and `OPENAI_BASE_URL`.
- The model description `DSLH_MODEL_*`: context window, max tokens, reasoning, thinking levels and prices.
- `DSLH_MODEL`, the default `-m`.
`run.sh` sources it; the adapter passes both variables into the container through the exec env only.

## Run

```bash
harbor/run.sh oracle                       # reference solution on terminal-bench/regex-log (checks Docker)
harbor/run.sh stub                         # adapter test with harbor/stub/dslh-stub.sh (STUB, makes no model calls)
STYLE=pi harbor/run.sh smoke               # real dslh, one task, 1 attempt
STYLE=codex harbor/run.sh smoke '*/fix-git'
STYLE=pi CONCURRENCY=4 harbor/run.sh tasks 10
STYLES="pi codex" WINDOWS="131072 65536" N_TASKS=5 ATTEMPTS=2 CONCURRENCY=4 harbor/run.sh grid
harbor view jobs                           # browse results in a web UI
```

Knobs (env): `MODEL` (default `$DSLH_MODEL`), `STYLE`/`STYLES`, `WINDOW`/`WINDOWS` (default grid: 131072 65536 1048576),
`FUEL`, `TOOLS` (`direct|codemode-on|codemode-only`, default: the style's), `BOUNDED` (`--bounded` limit; default: faithful),
`ATTEMPTS` (`-k`), `CONCURRENCY` (`-n`), `TASKS` (space-separated globs), `N_TASKS` (`-l`), `JOBS_DIR`
(default `<repo>/jobs`, gitignored), `EXTRA` (extra harbor flags).

Results go to `jobs/<job-name>/`. `result.json` holds the mean reward. Each trial gets `<task>__<id>/`, which holds `result.json`,
`verifier/reward.txt` and `agent/`. Inside `agent/` are `dslh/` (the `--log` dir), `dslh.stdout.log`, `dslh.stderr.log` and `dslh-params.json`.

## Direct harbor call

```bash
set -a; source .env; set +a
PYTHONPATH=harbor harbor run -d frontier-harness-eval/frontier-harness-eval@v1.1.0 -e docker \
  -a dslh_agent:Dslh -m "$DSLH_MODEL" --ak style=pi --ak window=131072 [--ak fuel=3000] [--ak thinking=max] [--ak tools=codemode-only] [--ak bounded=0.6] \
  -i 'terminal-bench/regex-log' -k 1 -n 2 -o jobs -y
```

The adapter (`dslh_agent.py`) runs `uname -m` in the container and uploads `dist/dslh-linux-x64` or `-arm64`
to `/usr/local/bin/dslh`. It then runs `dslh --style … --instruction /tmp/dslh-harbor/instruction.md --model … --window …
--log /logs/agent/dslh --cwd $PWD` in the task's WORKDIR. To use a different binary, pass `--ak binary=<path>` or `--ak bin_dir=<dir>`.

## Notes

- Task images are amd64-only. On Apple Silicon they run under emulation, so the x64 binary is the one used. The first pull of an
  image can take minutes. Some later tasks have multi-GB images.
- Network: tasks default to public network, so the endpoint (`ollama.com` in our experiments) is reachable from the
  container. The exception is `batched-eval-parity`, which sets `allow_internet = false`. For that task, add
  `EXTRA="--allow-agent-host <endpoint host>"`. `job_config.py` adds `OPENAI_BASE_URL`'s host automatically;
  this goes through Harbor's Docker egress-control sidecar and hasn't been tested here.
- The bun-compiled `dslh` binary is dynamically linked against glibc. Every v1.1.0 task image is Debian/Ubuntu-based, so this works for all of them.
- The agent timeout is the task's `[agent].timeout_sec`: 900 s for many tasks, up to 8 h. Scale it with `EXTRA="--agent-timeout-multiplier 2"`.
- Each verifier downloads uv and a CPython build from GitHub inside the container. In the dslh smoke run that took about 15 min,
  just under regex-log's 900 s verifier timeout; in the oracle run it took 50 s. On a slow link, add
  `EXTRA="--verifier-timeout-multiplier 3"`.
- Verified on 2026-12-05 with harbor 0.28.0 on terminal-bench/regex-log. Oracle: reward 1.0. Stub: ran, reward 0. dslh `--style pi`
  (after the role-dataflow refactor) with `MODEL=deepseek-v4.1-flash:1017`: reward 1.0, 3 min 24 s total, 18 LLM calls.
