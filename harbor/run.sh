#!/usr/bin/env bash
# Run FrontierHarness Eval tasks locally (Docker) with the dslh Harbor agent.
#
#   harbor/run.sh smoke [task]          one task (default terminal-bench/regex-log), 1 attempt
#   harbor/run.sh tasks N               first N tasks of the dataset
#   harbor/run.sh grid                  STYLES x WINDOWS over TASKS (or N_TASKS), ATTEMPTS each
#   harbor/run.sh oracle [task]         reference solution, checks the Docker setup
#   harbor/run.sh stub [task]           smoke with harbor/stub/dslh-stub.sh (no model calls)
#
# Env knobs (defaults in brackets):
#   MODEL [$DSLH_MODEL]  STYLE [$DSLH_STYLE or first of STYLES]
#   STYLES [all 6: pi codex claude-code swe-agent gemini-cli plan-execute; also swe-agent-bounded, *-codemode]  WINDOWS ["131072 65536 1048576"]  WINDOW [131072]
#   ATTEMPTS [1]  CONCURRENCY [2]  N_TASKS []  TASKS [] (space-separated globs, e.g. "*/regex-log *fix-git")
#   FUEL []  TOOLS [] (direct|codemode-on|codemode-only; default: the style's)  BOUNDED [] (--bounded limit)  JOBS_DIR [<repo>/jobs]  DSLH_BINARY [] (override binary for all arches)
#   EXTRA [] extra harbor flags, e.g. EXTRA="--allow-agent-host api.example.com"
# The endpoint (OPENAI_API_KEY, OPENAI_BASE_URL) and the model description (DSLH_MODEL_*) come from <repo>/.env
# (never printed; see .env.example). MODEL defaults to DSLH_MODEL from .env.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$HERE")"
if [[ -f "$REPO/.env" ]]; then set -a; source "$REPO/.env"; set +a; fi
export PYTHONPATH="$HERE${PYTHONPATH:+:$PYTHONPATH}"

DATASET="${DATASET:-frontier-harness-eval/frontier-harness-eval@v1.1.0}"
MODEL="${MODEL:-${DSLH_MODEL:-}}"
STYLES="${STYLES:-pi codex claude-code swe-agent gemini-cli plan-execute}"
WINDOWS="${WINDOWS:-131072 65536 1048576}"
WINDOW="${WINDOW:-131072}"
ATTEMPTS="${ATTEMPTS:-1}"
CONCURRENCY="${CONCURRENCY:-2}"
JOBS_DIR="${JOBS_DIR:-$REPO/jobs}"
DEFAULT_TASK="terminal-bench/regex-log"

F=(-y)  # task filter args (starts with a harmless flag so bash 3.2 + set -u is happy)
task_filter() {
  set -f; for t in ${TASKS:-}; do F+=(-i "$t"); done; set +f
  if [[ -n "${N_TASKS:-}" ]]; then F+=(-l "$N_TASKS"); fi
}

harbor_dslh() {  # style window jobname [filter args...]
  local style=$1 window=$2 name=$3; shift 3
  local ak=(--ak "style=$style" --ak "window=$window")
  if [[ -n "${FUEL:-}" ]]; then ak+=(--ak "fuel=$FUEL"); fi
  if [[ -n "${TOOLS:-}" ]]; then ak+=(--ak "tools=$TOOLS"); fi
  if [[ -n "${BOUNDED:-}" ]]; then ak+=(--ak "bounded=$BOUNDED"); fi
  if [[ -n "${DSLH_BINARY:-}" ]]; then ak+=(--ak "binary=$DSLH_BINARY"); fi
  set -x
  harbor run -d "$DATASET" -e docker -a dslh_agent:Dslh -m "$MODEL" "${ak[@]}" \
    -k "$ATTEMPTS" -n "$CONCURRENCY" -o "$JOBS_DIR" --job-name "$name" -y \
    "$@" ${EXTRA:-}
  { set +x; } 2>/dev/null
}

stamp() { date +%Y%m%d-%H%M%S; }
style1() { echo "${STYLE:-${DSLH_STYLE:-${STYLES%% *}}}"; }

cmd="${1:-smoke}"; shift || true
case "$cmd" in
  oracle)
    harbor run -d "$DATASET" -e docker -a oracle -i "${1:-$DEFAULT_TASK}" \
      -o "$JOBS_DIR" --job-name "oracle-$(stamp)" -y ${EXTRA:-} ;;
  stub)
    DSLH_BINARY="$HERE/stub/dslh-stub.sh" ATTEMPTS=1 \
      harbor_dslh "$(style1)" "$WINDOW" "stub-$(stamp)" -i "${1:-$DEFAULT_TASK}" ;;
  smoke)
    ATTEMPTS=1 harbor_dslh "$(style1)" "$WINDOW" "smoke-$(style1)-$(stamp)" -i "${1:-$DEFAULT_TASK}" ;;
  tasks)
    N_TASKS="${1:?usage: run.sh tasks N}"
    task_filter
    harbor_dslh "$(style1)" "$WINDOW" "tasks${N_TASKS}-$(style1)-$(stamp)" "${F[@]}" ;;
  grid)
    task_filter
    ts=$(stamp)
    for s in $STYLES; do for w in $WINDOWS; do
      harbor_dslh "$s" "$w" "grid-$ts-$s-w$w" "${F[@]}" || echo "!! $s w$w failed" >&2
    done; done
    echo "results: $JOBS_DIR/grid-$ts-*  (harbor view $JOBS_DIR)" ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
