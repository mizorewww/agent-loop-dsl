"""Write one Harbor JobConfig that runs several dslh styles (and windows) in a single job.

One job with N agents shares a single concurrency pool, so slow styles don't leave slots idle
the way sequential per-style jobs (run.sh grid) do. Secrets are not written: the adapter reads
OPENAI_API_KEY, OPENAI_BASE_URL and DSLH_MODEL_* from the env of the `harbor run` process (see .env.example).
The model and the allowed host default to DSLH_MODEL and OPENAI_BASE_URL's host from that env.

    uv run --no-project harbor/job_config.py --job-name pilot-w64k --windows 65536 \
        --tasks 'terminal-bench/fix-git' --concurrency 4 > /tmp/job.json
    set -a; source .env; set +a
    PYTHONPATH=harbor harbor run -c /tmp/job.json -y
"""

import argparse
import json
import os
from urllib.parse import urlparse

STYLES = "pi codex claude-code swe-agent gemini-cli plan-execute".split()  # also: swe-agent-bounded none truncate pi-codemode swe-agent-codemode

p = argparse.ArgumentParser()
p.add_argument("--job-name", required=True)
p.add_argument("--jobs-dir", default="/tmp/research/self-mod-agent-dsl/jobs")
p.add_argument("--dataset", default="frontier-harness-eval/frontier-harness-eval@v1.1.0")
# Experiment defaults: the model the pilot runs use, on the endpoint configured in .env (Ollama Cloud).
p.add_argument("--model", default=os.environ.get("DSLH_MODEL") or "deepseek-v4.1-flash:1017")
p.add_argument("--allow-host", nargs="*", default=None,
               help="hosts the agent may reach when a task disallows internet (default: OPENAI_BASE_URL's host)")
p.add_argument("--styles", nargs="+", default=STYLES)
p.add_argument("--windows", nargs="+", type=int, default=[65536])
p.add_argument("--tasks", nargs="*", default=None, help="task name globs (default: all)")
p.add_argument("--exclude", nargs="*", default=None, help="task name globs to skip")
p.add_argument("--attempts", type=int, default=1)
p.add_argument("--concurrency", type=int, default=4)
p.add_argument("--verifier-timeout-multiplier", type=float, default=3.0)
p.add_argument("--agent-timeout-multiplier", type=float, default=1.0)
p.add_argument("--max-retries", type=int, default=3)
p.add_argument("--fuel", type=int, default=None)
p.add_argument("--thinking", default="max")
p.add_argument("--tools", default=None, help="direct|codemode-on|codemode-only (default: each style's own)")
p.add_argument("--bounded", nargs="*", default=None,
               help="--bounded limits as an experiment factor; 'none' = faithful (e.g. --bounded none 0.6)")
a = p.parse_args()

name, _, ref = a.dataset.partition("@")
allowed = a.allow_host if a.allow_host is not None else [
    h for h in [urlparse(os.environ.get("OPENAI_BASE_URL", "")).hostname] if h]
agents = []
for w in a.windows:
    for s in a.styles:
        for b in a.bounded or ["none"]:
            kwargs = {"style": s, "window": w, "thinking": a.thinking}
            if a.fuel is not None:
                kwargs["fuel"] = a.fuel
            if a.tools:
                kwargs["tools"] = a.tools
            if b != "none":
                kwargs["bounded"] = b
            agents.append({
                "name": "dslh_agent:Dslh", "model_name": a.model, "kwargs": kwargs,
                # batched-eval-parity has allow_internet = false; the agent still needs the model API.
                "extra_allowed_hosts": allowed,
            })

config = {
    "job_name": a.job_name, "jobs_dir": a.jobs_dir, "n_samples": a.attempts,
    "n_concurrent_trials": a.concurrency,
    "agent_timeout_multiplier": a.agent_timeout_multiplier,
    "verifier_timeout_multiplier": a.verifier_timeout_multiplier,
    # Infra errors (docker, image pull, environment start) are retried by Harbor's default policy;
    # agent timeouts / non-zero exits are graded and not retried.
    "retry": {"max_retries": a.max_retries, "min_wait_sec": 10, "max_wait_sec": 120},
    "environment": {"type": "docker", "delete": True},
    "agents": agents,
    "datasets": [{"name": name, "ref": ref or None, "task_names": a.tasks or None,
                  "exclude_task_names": a.exclude or None}],
}
print(json.dumps(config, indent=2))
