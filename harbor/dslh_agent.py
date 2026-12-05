"""Harbor installed agent for the `dslh` CLI.

Use with `-a dslh_agent:Dslh` and `PYTHONPATH=<repo>/harbor`.

install: uploads the self-contained `dslh` Linux binary that matches the
container's architecture to /usr/local/bin/dslh (no Node/Bun in the container).
run: writes the task instruction to a file and runs

    dslh --style S --instruction F --model M --window N --log /logs/agent/dslh --cwd $PWD

with the endpoint settings passed through from the host env (PASSTHROUGH_ENV: OPENAI_API_KEY, OPENAI_BASE_URL and
the DSLH_MODEL_* model description; see <repo>/.env.example).
/logs/agent is Harbor's agent log dir and is synced to <trial>/agent/ on the host.

Agent kwargs (`--ak key=value`), each falling back to an env var:
  style   DSLH_STYLE   (required)
  window  DSLH_WINDOW  (default 131072)
  fuel    DSLH_FUEL    (optional; passed as --fuel N when set; dslh's default is 3000)
  thinking DSLH_THINKING (default max; off|minimal|low|medium|high|xhigh|max, every model call)
  tools   DSLH_TOOLS   (optional; direct|codemode-on|codemode-only, passed as --tools; default: the style's own)
  bounded DSLH_BOUNDED (optional; limit for --bounded, a fraction of the window or tokens; default: faithful, unbounded)
  binary  DSLH_BINARY  (optional; host path of one binary used for every arch)
  bin_dir DSLH_BIN_DIR (default <repo>/dist; holds dslh-linux-x64 / dslh-linux-arm64)
  extra_args DSLH_EXTRA_ARGS (optional; appended verbatim to the command line)
Model: `-m <id>`, passed to dslh as is: a pi catalog `provider/id`, or a model id on the OpenAI-compatible endpoint.
"""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO = Path(__file__).resolve().parent.parent
REMOTE_BIN = "/usr/local/bin/dslh"
STATE = "/tmp/dslh-harbor"
LOG_SUBDIR = "dslh"
# The endpoint and the model's description (dslh's flags read these env vars; see src/pi.ts ENDPOINT_SETTINGS).
PASSTHROUGH_ENV = (
    "OPENAI_API_KEY", "OPENAI_BASE_URL",
    "DSLH_MODEL_CONTEXT_WINDOW", "DSLH_MODEL_MAX_TOKENS", "DSLH_MODEL_REASONING", "DSLH_MODEL_THINKING_LEVELS",
    "DSLH_MODEL_PRICE_INPUT", "DSLH_MODEL_PRICE_CACHED_INPUT", "DSLH_MODEL_PRICE_OUTPUT",
)
ARCH_SUFFIX = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}


def _pick(value, env_key: str, default=None):
    if value not in (None, ""):
        return value
    return os.environ.get(env_key) or default


class Dslh(BaseInstalledAgent):
    def __init__(
        self,
        *args,
        style: str | None = None,
        window: int | str | None = None,
        fuel: int | str | None = None,
        thinking: str | None = None,
        tools: str | None = None,
        bounded: float | str | None = None,
        binary: str | None = None,
        bin_dir: str | None = None,
        extra_args: str | None = None,
        **kwargs,
    ):
        super().__init__(*args, **kwargs)
        style = _pick(style, "DSLH_STYLE")
        if not style:
            raise ValueError("dslh needs a style: --ak style=<name> or DSLH_STYLE")
        self._style = str(style)
        self._window = int(_pick(window, "DSLH_WINDOW", 131072))
        fuel = _pick(fuel, "DSLH_FUEL")
        self._fuel = int(fuel) if fuel not in (None, "") else None
        self._thinking = str(_pick(thinking, "DSLH_THINKING", "max"))
        self._tools = _pick(tools, "DSLH_TOOLS") or None
        bounded = _pick(bounded, "DSLH_BOUNDED")
        self._bounded = str(bounded) if bounded not in (None, "") else None
        self._binary = _pick(binary, "DSLH_BINARY")
        self._bin_dir = Path(_pick(bin_dir, "DSLH_BIN_DIR", str(REPO / "dist")))
        self._extra_args = _pick(extra_args, "DSLH_EXTRA_ARGS", "")

    @staticmethod
    def name() -> str:
        return "dslh"

    def to_agent_info(self):
        # Make style/window/thinking visible in result.json so grid runs are distinguishable.
        info = super().to_agent_info()
        tools = f"-{self._tools}" if self._tools else ""
        bounded = f"-b{self._bounded}" if self._bounded else ""
        return info.model_copy(update={"name": f"dslh-{self._style}{tools}{bounded}-w{self._window}-t{self._thinking}"})

    def get_version_command(self) -> str | None:
        # The binary's content hash identifies the build (dslh has no --version).
        return f"sha256sum {REMOTE_BIN} | cut -c1-12"

    def parse_version(self, stdout: str) -> str:
        lines = stdout.strip().splitlines()
        return lines[-1].strip() if lines else "unknown"

    def _local_binary(self, uname_m: str) -> Path:
        if self._binary:
            path = Path(self._binary).expanduser()
        else:
            suffix = ARCH_SUFFIX.get(uname_m)
            if suffix is None:
                raise RuntimeError(f"unsupported container arch: {uname_m!r}")
            path = self._bin_dir / f"dslh-linux-{suffix}"
        if not path.is_file():
            raise FileNotFoundError(f"dslh binary not found: {path}")
        return path

    async def install(self, environment: BaseEnvironment) -> None:
        result = await self.exec_as_root(environment, "uname -m")
        uname_m = (result.stdout or "").strip().splitlines()[-1].strip()
        local = self._local_binary(uname_m)
        self.logger.info(f"dslh: container arch {uname_m}, uploading {local}")
        await environment.upload_file(local, REMOTE_BIN)
        await self.exec_as_root(
            environment, f"chmod 755 {REMOTE_BIN} && mkdir -p {STATE} && chmod 777 {STATE}"
        )

    def _model_id(self) -> str:
        if not self.model_name:
            raise ValueError("dslh needs a model: -m <id> (see .env.example)")
        return self.model_name

    def _env(self) -> dict[str, str]:
        env = {}
        for key in PASSTHROUGH_ENV:
            value = self._get_env(key)
            if value:
                env[key] = value
        return env

    @with_prompt_template
    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        instruction_file = f"{STATE}/instruction.md"
        await self._upload_config_text(
            environment,
            content=instruction,
            remote_path=instruction_file,
            filename="instruction.md",
        )
        logs = self.environment_logs_dir.as_posix()
        log_dir = f"{logs}/{LOG_SUBDIR}"
        flags = [
            "--style", shlex.quote(self._style),
            "--instruction", instruction_file,
            "--model", shlex.quote(self._model_id()),
            "--window", str(self._window),
            "--thinking", shlex.quote(self._thinking),
            *(["--tools", shlex.quote(self._tools)] if self._tools else []),
            *(["--bounded", shlex.quote(self._bounded)] if self._bounded else []),
            "--log", log_dir,
            "--cwd", '"$PWD"',
        ]
        if self._fuel is not None:
            flags += ["--fuel", str(self._fuel)]
        if self._extra_args:
            flags.append(self._extra_args)
        meta = json.dumps(
            {"style": self._style, "window": self._window, "fuel": self._fuel, "thinking": self._thinking, "tools": self._tools, "bounded": self._bounded,
             "model": self._model_id()}
        )
        # tee keeps output when the CLI fails; the CLI's exit status is the run's.
        command = (
            f"mkdir -p {log_dir} && echo {shlex.quote(meta)} > {logs}/dslh-params.json && "
            f"{REMOTE_BIN} {' '.join(flags)} </dev/null 2>{logs}/dslh.stderr.log "
            f"| tee {logs}/dslh.stdout.log; status=${{PIPESTATUS[0]}}; "
            f"tail -c 4000 {logs}/dslh.stderr.log >&2; exit \"$status\""
        )
        await self.exec_as_agent(environment, command, env=self._env())

    def populate_context_post_run(self, context: AgentContext) -> None:
        """Copy token totals from dslh's summary.json (written to the --log dir)."""
        path = self.logs_dir / LOG_SUBDIR / "summary.json"
        try:
            summary = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            return
        tokens = summary.get("tokens") or {}
        cache_read = int(tokens.get("cacheRead") or 0)
        # Harbor counts cache reads inside n_input_tokens.
        context.n_input_tokens = int(tokens.get("input") or 0) + cache_read
        context.n_cache_tokens = cache_read
        context.n_output_tokens = int(tokens.get("output") or 0)
        context.metadata = {**(context.metadata or {}), "dslh": summary}
