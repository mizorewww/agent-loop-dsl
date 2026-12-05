"""Summarize Harbor job dirs of dslh trials: per-style pass rate, cost, compaction, exit reasons.

    uv run --no-project analysis/summarize.py JOB_DIR [JOB_DIR ...] --out DIR [--expected N]
    uv run --no-project analysis/summarize.py JOB_DIR ... --progress --expected 434   # cost guard only

Reads <job>/<trial>/result.json (Harbor) and <trial>/agent/dslh/{summary.json,events.jsonl} (dslh).
Writes to --out: trials.csv, per_style.csv, per_style.md, matrix.csv, tasks.md.

Scoring rules:
- A trial is *scored* when the agent ran and the verifier produced a reward, or when the agent
  itself failed (non-zero exit, agent timeout): those count as reward 0 if no reward exists.
- A trial is *infra* (excluded) when Harbor's error is an environment/verifier/API problem
  (image pull, docker, verifier timeout or missing reward, model API outage), or dslh stopped
  with an error that is a model-API transport/5xx/429 failure.
- When the same (style, window, task) has more scored trials than attempts (re-runs), the latest
  ones are kept; infra trials are dropped whenever a scored trial exists for that slot.
Cost: with prices (--price-input/--price-cached-input/--price-output, or the DSLH_MODEL_PRICE_* env vars,
USD per 1M tokens) it is recomputed from each llm event's tokens; without, the cost dslh logged per call
(from the model's configured prices) is used.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import random
import re
import statistics as st
from collections import defaultdict
from datetime import datetime
from pathlib import Path

PRICE: dict | None = None  # USD / 1M tokens: {"input", "cacheRead", "output"}; None = use the logged cost
STYLES = "pi codex claude-code swe-agent gemini-cli plan-execute pi-codemode swe-agent-codemode".split()
AGENT_FAIL = {"NonZeroAgentExitCodeError", "AgentTimeoutError", "ContextWindowExceededError",
              "ContextLengthExceededError", "OutputLengthExceededError", "OutputTokenExceededError"}
API_OUTAGE = re.compile(r"\b(5\d\d|429)\b|rate limit|overloaded|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|"
                        r"fetch failed|socket hang up|network|connection (?:error|reset|refused)|"
                        r"service unavailable|bad gateway|gateway timeout|terminated", re.I)
EXITS = ["completed", "out_of_fuel", "context_overflow", "timeout", "error"]


def ts(s: str | None) -> datetime | None:
    return datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None


def secs(span: dict | None) -> float | None:
    if not span or not span.get("started_at") or not span.get("finished_at"):
        return None
    return (ts(span["finished_at"]) - ts(span["started_at"])).total_seconds()


def read_events(path: Path) -> list[dict]:
    out = []
    try:
        for line in path.read_text().splitlines():
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                pass  # last line may be cut off when the agent was killed
    except OSError:
        pass
    return out


def cost(e: dict) -> float:
    """One llm event's cost: from PRICE when set, else what dslh logged."""
    if PRICE is None:
        return e.get("cost") or 0.0
    i, c, o = e.get("in") or 0, e.get("cacheRead") or 0, e.get("out") or 0
    return (i * PRICE["input"] + c * PRICE["cacheRead"] + o * PRICE["output"]) / 1e6


def prices(a) -> dict | None:
    """Prices from the CLI, else the DSLH_MODEL_PRICE_* env vars; None when neither gives any."""
    keys = {"input": ("price_input", "DSLH_MODEL_PRICE_INPUT"), "cacheRead": ("price_cached_input", "DSLH_MODEL_PRICE_CACHED_INPUT"),
            "output": ("price_output", "DSLH_MODEL_PRICE_OUTPUT")}
    got = {k: getattr(a, arg) if getattr(a, arg) is not None else os.environ.get(env) for k, (arg, env) in keys.items()}
    if all(v in (None, "") for v in got.values()):
        return None
    return {k: float(v or 0) for k, v in got.items()}


def event_stats(ev: list[dict]) -> dict:
    """Token/cost totals from events.jsonl. A compaction's LLM calls are the summary-shaped llm events
    (no tool calls, not an error) since the turn's last tool/agent event, right before a remember
    compaction event: summaries run after the turn's tools; file re-reads (claude-code) and retries in
    between do not break the run; view projections and overflowed agent calls take no LLM cost."""
    s = dict(input=0, cacheRead=0, output=0, llm=0, comp_llm=0, comp_cost=0.0, cost=0.0, peak=0,
             compactions=0, compactions_failed=0, projections=0, main_llm=0, retries=0)
    pending: list[dict] = []
    for e in ev:
        kind = e.get("event")
        if kind == "llm":
            i, c, o = e.get("in") or 0, e.get("cacheRead") or 0, e.get("out") or 0
            s["input"] += i; s["cacheRead"] += c; s["output"] += o; s["llm"] += 1; s["cost"] += cost(e)
            s["peak"] = max(s["peak"], i + c + (e.get("cacheWrite") or 0))
            if (e.get("calls") or 0) == 0 and e.get("stop") != "error":
                pending.append(e)
            else:
                pending = []  # an agent turn (tool calls) or an overflowed call: not a summary
        elif kind == "compaction":
            if e.get("phase") != "view":
                for p in pending:
                    s["comp_llm"] += 1
                    s["comp_cost"] += cost(p)
            pending = []
            if e.get("phase") == "view":
                s["projections"] += 1
            elif e.get("error"):
                s["compactions_failed"] += 1
            else:
                s["compactions"] += 1
        elif kind == "retry":
            s["retries"] += 1
        elif kind in ("read", "compaction-violation", "bounded-fallback"):
            pass  # claude-code re-reads files between its summary and its compaction event
        else:
            pending = []
    s["main_llm"] = s["llm"] - s["comp_llm"]
    return s


def load_trial(d: Path) -> dict | None:
    try:
        r = json.loads((d / "result.json").read_text())
    except (OSError, json.JSONDecodeError):
        return None
    if "task_name" not in r or not r.get("agent_info"):
        return None
    kw = (r.get("config") or {}).get("agent", {}).get("kwargs", {}) or {}
    style, window = kw.get("style"), int(kw.get("window") or 0)
    if not style:
        return None
    # experiment factors beyond style: --tools and --bounded become part of the style label
    if kw.get("tools"):
        style += f"+{kw['tools']}"
    if kw.get("bounded") not in (None, ""):
        style += f"+bounded{kw['bounded']}"
    exc = (r.get("exception_info") or {})
    etype = exc.get("exception_type")
    reward = ((r.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    log = d / "agent" / "dslh"
    try:
        summary = json.loads((log / "summary.json").read_text())
    except (OSError, json.JSONDecodeError):
        summary = None
    es = event_stats(read_events(log / "events.jsonl"))
    dslh_exit = (summary or {}).get("exit")
    dslh_err = (summary or {}).get("error") or ""

    # exit reason
    if etype == "AgentTimeoutError":
        exit_reason = "timeout"
    elif dslh_exit in ("completed", "out_of_fuel", "context_overflow"):
        exit_reason = dslh_exit
    else:
        exit_reason = "error"

    # scored vs infra
    infra_reason = None
    if dslh_exit == "error" and API_OUTAGE.search(dslh_err):
        infra_reason = f"model-api: {dslh_err[:80]}"
    elif etype and etype not in AGENT_FAIL:
        infra_reason = etype
    elif etype == "NonZeroAgentExitCodeError" and summary is None and es["llm"] == 0:
        infra_reason = "agent never started (no dslh log)"
    elif reward is None and etype is None:
        infra_reason = "no reward"
    scored = infra_reason is None
    if scored and reward is None:
        reward = 0.0

    return {
        "job": d.parent.name, "trial": d.name, "task": r["task_name"].split("/")[-1],
        "style": style, "window": window, "thinking": kw.get("thinking") or (summary or {}).get("thinking") or "",
        "finished_at": r.get("finished_at") or "",
        "scored": scored, "infra_reason": infra_reason or "", "exception": etype or "",
        "reward": reward if scored else None, "exit": exit_reason, "dslh_exit": dslh_exit or "",
        "dslh_error": dslh_err[:200], "turns": (summary or {}).get("turns") or es["main_llm"],
        "llm_calls": es["llm"], "compactions": es["compactions"],
        "compactions_failed": es["compactions_failed"], "projections": es["projections"],
        "comp_llm_calls": es["comp_llm"], "input": es["input"], "cacheRead": es["cacheRead"],
        "output": es["output"], "cost": es["cost"], "comp_cost": es["comp_cost"],
        "peak_context": es["peak"], "retries": es["retries"],
        **contract_cols(summary),
        **codemode_cols(summary),
        "agent_sec": secs(r.get("agent_execution")), "verifier_sec": secs(r.get("verifier")),
    }


def collect(jobs: list[Path]) -> list[dict]:
    rows = []
    for j in jobs:
        for d in sorted(p for p in j.iterdir() if p.is_dir() and "__" in p.name):
            t = load_trial(d)
            if t:
                rows.append(t)
    return rows


def select(rows: list[dict], attempts: int) -> list[dict]:
    """Per slot keep the latest `attempts` scored trials; infra trials only if nothing scored."""
    slots = defaultdict(list)
    for r in rows:
        slots[(r["style"], r["window"], r["task"])].append(r)
    out = []
    for rs in slots.values():
        rs.sort(key=lambda r: r["finished_at"])
        scored = [r for r in rs if r["scored"]]
        out += scored[-attempts:] if scored else rs[-1:]
    return out


def boot_ci(per_task: list[float], n: int = 10000, seed: int = 0) -> tuple[float, float]:
    if not per_task:
        return (float("nan"), float("nan"))
    rng = random.Random(seed)
    k = len(per_task)
    means = sorted(sum(rng.choice(per_task) for _ in range(k)) / k for _ in range(n))
    return means[int(0.025 * n)], means[int(0.975 * n) - 1]


def med(xs):
    xs = [x for x in xs if x is not None]
    return st.median(xs) if xs else float("nan")


def mean(xs):
    xs = [x for x in xs if x is not None]
    return st.fmean(xs) if xs else float("nan")


def total(xs: list) -> float:
    """Sum over the trials that report the value; NaN (shown as –) when none do (runs from before the field)."""
    xs = [x for x in xs if x == x]
    return sum(xs) if xs else float("nan")


def fmt_n(v) -> str:
    return "–" if v != v else str(int(v))


def codemode_cols(summary: dict | None) -> dict:
    """Tool calls and codemode counts from summary.json (NaN when absent)."""
    nan = float("nan")
    s = summary or {}
    c = s.get("codemode") or {}
    ratio = c.get("outputToNestedRatio")
    return {"tool_calls": s.get("toolCalls", nan), "scripts": c.get("scripts", nan),
            "nested_calls": c.get("nestedCalls", nan),
            "output_to_nested_ratio": ratio if ratio is not None else nan}


def contract_cols(summary: dict | None) -> dict:
    """Compaction contracts from summary.json (absent in older runs: NaN)."""
    c = (summary or {}).get("contracts")
    if not c:
        return {"no_shrink": float("nan"), "thrash": float("nan"), "bounded_fallbacks": float("nan"),
                "post_frac_mean": float("nan")}
    v = c.get("violations") or {}
    pf = c.get("meanPostFraction")
    return {"no_shrink": v.get("no-shrink", 0), "thrash": v.get("thrash", 0),
            "bounded_fallbacks": c.get("boundedFallbacks", 0),
            "post_frac_mean": pf if pf is not None else float("nan")}


def per_style(sel: list[dict]) -> list[dict]:
    groups = defaultdict(list)
    for r in sel:
        groups[(r["style"], r["window"])].append(r)
    order = {s: i for i, s in enumerate(STYLES)}
    out = []
    for (style, window), rs in sorted(groups.items(), key=lambda kv: (kv[0][1], order.get(kv[0][0].split("+")[0], 99), kv[0][0])):
        sc = [r for r in rs if r["scored"]]
        by_task = defaultdict(list)
        for r in sc:
            by_task[r["task"]].append(1.0 if r["reward"] >= 1.0 else 0.0)
        per_task = [st.fmean(v) for v in by_task.values()]
        lo, hi = boot_ci(per_task)
        passes = sum(1 for r in sc if r["reward"] >= 1.0)
        total_cost = sum(r["cost"] for r in sc)
        inp, cr = sum(r["input"] for r in sc), sum(r["cacheRead"] for r in sc)
        row = {
            "style": style, "window": window, "n_scored": len(sc),
            "n_infra": sum(1 for r in rs if not r["scored"]), "passes": passes,
            "pass_rate": (st.fmean(per_task) if per_task else float("nan")), "ci_lo": lo, "ci_hi": hi,
            "mean_reward": mean([r["reward"] for r in sc]),
            "cost_total": total_cost, "cost_mean": mean([r["cost"] for r in sc]),
            "cost_median": med([r["cost"] for r in sc]),
            "cost_per_pass": total_cost / passes if passes else float("nan"),
            "cache_hit": cr / (inp + cr) if inp + cr else float("nan"),
            "turns_mean": mean([r["turns"] for r in sc]),
            "compactions_mean": mean([r["compactions"] for r in sc]),
            "trials_with_compaction": sum(1 for r in sc if r["compactions"] > 0),
            "compactions_failed": sum(r["compactions_failed"] for r in sc),
            "projections_mean": mean([r["projections"] for r in sc]),
            "no_shrink_total": total([r["no_shrink"] for r in sc]),
            "thrash_total": total([r["thrash"] for r in sc]),
            "bounded_fallbacks_total": total([r["bounded_fallbacks"] for r in sc]),
            "tool_calls_mean": mean([r["tool_calls"] for r in sc if r["tool_calls"] == r["tool_calls"]]),
            "scripts_mean": mean([r["scripts"] for r in sc if r["scripts"] == r["scripts"]]),
            "nested_calls_mean": mean([r["nested_calls"] for r in sc if r["nested_calls"] == r["nested_calls"]]),
            "output_to_nested_ratio_mean": mean([r["output_to_nested_ratio"] for r in sc
                                                 if r["output_to_nested_ratio"] == r["output_to_nested_ratio"]]),
            "post_frac_mean": mean([r["post_frac_mean"] for r in sc if r["post_frac_mean"] == r["post_frac_mean"]]),
            "comp_cost_share": (sum(r["comp_cost"] for r in sc) / total_cost) if total_cost else float("nan"),
            "peak_ctx_median": med([r["peak_context"] for r in sc]),
            "peak_ctx_max": max([r["peak_context"] for r in sc], default=0),
            "agent_sec_median": med([r["agent_sec"] for r in sc]),
        }
        for e in EXITS:
            row[f"exit_{e}"] = sum(1 for r in sc if r["exit"] == e)
        out.append(row)
    return out


def fmt(v, kind=""):
    if isinstance(v, float):
        if v != v:
            return "–"
        if kind == "pct":
            return f"{100 * v:.1f}%"
        if kind == "usd":
            return f"${v:.3f}"
        if kind == "k":
            return f"{v / 1000:.1f}k"
        return f"{v:.2f}"
    return str(v)


def markdown(stats: list[dict]) -> str:
    h = ("| style | win | pass (95% CI) | n scored | n infra | $/trial mean / med | $/pass | cache hit "
         "| turns | compactions (trials w/ ≥1) | comp. cost share | peak ctx med / max "
         "| exits c/fuel/ovf/to/err | no-shrink / thrash / fallbacks | post-comp. ctx | agent min (med) |")
    lines = [h, "|" + "---|" * (h.count("|") - 1)]
    for s in stats:
        lines.append(
            f"| {s['style']} | {s['window'] // 1024}K | {fmt(s['pass_rate'], 'pct')} "
            f"({fmt(s['ci_lo'], 'pct')}–{fmt(s['ci_hi'], 'pct')}) | {s['n_scored']} | {s['n_infra']} "
            f"| {fmt(s['cost_mean'], 'usd')} / {fmt(s['cost_median'], 'usd')} | {fmt(s['cost_per_pass'], 'usd')} "
            f"| {fmt(s['cache_hit'], 'pct')} | {fmt(s['turns_mean'])} "
            f"| {fmt(s['compactions_mean'])} ({s['trials_with_compaction']}) | {fmt(s['comp_cost_share'], 'pct')} "
            f"| {fmt(float(s['peak_ctx_median']), 'k')} / {fmt(float(s['peak_ctx_max']), 'k')} "
            f"| {s['exit_completed']}/{s['exit_out_of_fuel']}/{s['exit_context_overflow']}/{s['exit_timeout']}/{s['exit_error']} "
            f"| {fmt_n(s['no_shrink_total'])} / {fmt_n(s['thrash_total'])} / {fmt_n(s['bounded_fallbacks_total'])} | {fmt(s['post_frac_mean'], 'pct')} "
            f"| {fmt(s['agent_sec_median'] / 60 if s['agent_sec_median'] == s['agent_sec_median'] else float('nan'))} |")
    return "\n".join(lines) + "\n"


def write_csv(path: Path, rows: list[dict]):
    if not rows:
        path.write_text("")
        return
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("jobs", nargs="+", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--attempts", type=int, default=1)
    ap.add_argument("--expected", type=int, default=None, help="total trials planned (cost projection)")
    ap.add_argument("--progress", action="store_true", help="print progress + cost projection only")
    for p in ("input", "cached-input", "output"):
        ap.add_argument(f"--price-{p}", type=float, default=None, help=f"USD per 1M {p} tokens (default: DSLH_MODEL_PRICE_*)")
    a = ap.parse_args()
    global PRICE
    PRICE = prices(a)

    rows = collect([j for j in a.jobs if j.is_dir()])
    sel = select(rows, a.attempts)
    sc = [r for r in sel if r["scored"]]
    spent = sum(r["cost"] for r in rows)  # every trial that ran costs money, infra or not
    print(f"trials on disk {len(rows)}, slots {len(sel)}, scored {len(sc)}, infra {len(sel) - len(sc)}, "
          f"passes {sum(1 for r in sc if r['reward'] >= 1.0)}, spent ${spent:.2f}", end="")
    if a.expected and sel:
        print(f", projected ${spent / len(sel) * a.expected:.2f} for {a.expected}", end="")
    print()
    if a.progress:
        return

    out = a.out
    out.mkdir(parents=True, exist_ok=True)
    stats = per_style(sel)
    write_csv(out / "trials.csv", sorted(sel, key=lambda r: (r["window"], r["style"], r["task"])))
    write_csv(out / "per_style.csv", stats)
    (out / "per_style.md").write_text(markdown(stats))

    # task x style matrix (1 pass / 0 fail / blank infra); attempts averaged
    cols = sorted({(r["style"], r["window"]) for r in sel},
                  key=lambda k: (k[1], STYLES.index(k[0].split("+")[0]) if k[0].split("+")[0] in STYLES else 99, k[0]))
    cell = defaultdict(list)
    for r in sc:
        cell[(r["task"], r["style"], r["window"])].append(1.0 if r["reward"] >= 1.0 else 0.0)
    tasks = sorted({r["task"] for r in sel})
    with (out / "matrix.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["task"] + [f"{s}-w{wd}" for s, wd in cols] + ["solved_by"])
        for t in tasks:
            vals = [cell.get((t, s, wd)) for s, wd in cols]
            w.writerow([t] + ["" if v is None else f"{st.fmean(v):g}" for v in vals]
                       + [sum(1 for v in vals if v and max(v) > 0)])
    none, every = [], []
    for t in tasks:
        vals = [cell.get((t, s, wd)) for s, wd in cols]
        got = [v for v in vals if v is not None]
        if got and all(max(v) == 0 for v in got):
            none.append(t)
        if len(got) == len(cols) and all(min(v) > 0 for v in got):
            every.append(t)
    infra = [r for r in sel if not r["scored"]]
    md = [f"# Tasks\n\nNo style solved ({len(none)}): {', '.join(none) or '–'}\n",
          f"All styles solved ({len(every)}): {', '.join(every) or '–'}\n",
          f"Infra-excluded slots ({len(infra)}): "
          + (", ".join(f"{r['task']}/{r['style']} ({r['infra_reason']})" for r in infra) or "–") + "\n"]
    (out / "tasks.md").write_text("\n".join(md))
    print(markdown(stats))
    print("\n".join(md))


if __name__ == "__main__":
    main()
