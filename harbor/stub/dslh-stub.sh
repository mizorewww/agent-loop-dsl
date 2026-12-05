#!/bin/bash
# STUB -- NOT the real dslh. Stand-in used to test the Harbor adapter before
# dist/dslh-linux-* exists. Accepts the dslh CLI, logs what it got, probes
# network reachability of $OLLAMA_BASE_URL, and exits 0 without solving anything.
set -u
style= instruction= model= window= log= cwd=
while [ $# -gt 0 ]; do
  case "$1" in
    --version) echo "dslh-stub 0.0.0"; exit 0 ;;
    --style) style=$2; shift ;;
    --instruction) instruction=$2; shift ;;
    --model) model=$2; shift ;;
    --window) window=$2; shift ;;
    --log) log=$2; shift ;;
    --cwd) cwd=$2; shift ;;
    *) ;;
  esac
  shift
done
mkdir -p "${log:-/tmp/dslh-stub-log}"
out="${log:-/tmp/dslh-stub-log}/stub.txt"
{
  echo "STUB dslh"
  echo "style=$style model=$model window=$window cwd=$cwd pwd=$(pwd) user=$(id -un 2>/dev/null)"
  echo "arch=$(uname -m)"
  echo "instruction_bytes=$(wc -c < "$instruction" 2>/dev/null)"
  echo "OLLAMA_API_KEY set: $([ -n "${OLLAMA_API_KEY:-}" ] && echo yes || echo no)"
  echo "OLLAMA_BASE_URL=${OLLAMA_BASE_URL:-<unset>}"
  host=$(echo "${OLLAMA_BASE_URL:-https://ollama.com}" | sed -E 's#^[a-z]+://##; s#[/:].*##')
  if command -v curl >/dev/null 2>&1; then
    code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' \
      -H "Authorization: Bearer ${OLLAMA_API_KEY:-}" "${OLLAMA_BASE_URL%/}/models")
    echo "net: curl GET \$OLLAMA_BASE_URL/models -> HTTP $code"
  elif command -v python3 >/dev/null 2>&1; then
    python3 - "$host" <<'PY'
import socket, sys
try:
    socket.create_connection((sys.argv[1], 443), timeout=10).close(); print("net: tcp 443 ok", sys.argv[1])
except Exception as e:
    print("net: tcp 443 FAILED", sys.argv[1], e)
PY
  else
    if (exec 3<>"/dev/tcp/$host/443") 2>/dev/null; then echo "net: tcp 443 ok $host"; else echo "net: tcp 443 FAILED/unknown $host (no curl/python)"; fi
  fi
} > "$out" 2>&1
cat "$out"
exit 0
