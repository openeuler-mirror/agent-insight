"""Harbor agents with a per-trial reliability hook service and their bridge attached.

Installation and execution stay the wrapped agent's; this layer only extends
``configure`` (start the hook service, upload the bridge) and names the bridge as
a sandbox plugin. Only Harbor's public installed-agent API is used.
"""
from __future__ import annotations
import json
from pathlib import Path
import shlex

from pydantic import Field

from opencode_v2 import OpenCodeMounted, OpenCodeMountedOptions
from xiaoo_agent import XiaoO, XiaoOOptions
from jiuwen_agent import JiuwenSwarm, JiuwenOptions

from . import DEFAULT_FEEDBACK_LIMIT, REMOTE_ROOT
from .hook.opencode_completion import FILENAME

PACKAGE = Path(__file__).resolve().parent
DISCOVERY = "/tmp/reliability-hook.json"
OPENCODE_PLUGIN = f"{REMOTE_ROOT}/opencode"


def hook_settings(agent, rules, agent_timeout_sec):
    """Describe one trial's hook service.

    Args:
        agent: The Harbor installed agent being configured.
        rules: agent-hook/v1 rules of this trial's condition.
        agent_timeout_sec: Answer budget; the service stops the Agent shortly before it ends (None: no watchdog).
    Returns:
        JSON-serializable settings for ``hook/service.py``.
    """
    return {"run_id": agent.logs_dir.parent.name, "rules": rules, "logs": str(agent.environment_logs_dir),
            "discovery": DISCOVERY, "agent_timeout_sec": agent_timeout_sec,
            "feedback_limit": DEFAULT_FEEDBACK_LIMIT}


async def deploy_hook(agent, environment, rules, agent_timeout_sec, bridge):
    """Upload the hook service and a bridge, start the service and wait until it publishes its address.

    Args:
        agent: The Harbor installed agent being configured.
        environment: The trial's Harbor environment.
        rules: agent-hook/v1 rules of this trial's condition.
        agent_timeout_sec: Answer budget in seconds, or None.
        bridge: Bridge directory name in this package (e.g. ``opencode``).
    """
    await agent.ensure_system_dependencies(environment, ("python3",))
    await environment.upload_dir(PACKAGE / "hook", f"{REMOTE_ROOT}/hook")
    await environment.upload_dir(PACKAGE / bridge, f"{REMOTE_ROOT}/{bridge}")
    local = agent.logs_dir / "reliability-hook-settings.json"
    local.parent.mkdir(parents=True, exist_ok=True)
    local.write_text(json.dumps(hook_settings(agent, rules, agent_timeout_sec), indent=2))
    await environment.upload_file(local, f"{REMOTE_ROOT}/settings.json")
    await agent.exec_as_root(environment, command=f"chmod -R a+rX {REMOTE_ROOT}")
    logs = shlex.quote(str(agent.environment_logs_dir))
    result = await agent.exec_as_agent(environment, timeout_sec=30, command=(
        f"mkdir -p {logs} && rm -f {DISCOVERY} && "
        f"(setsid nohup python3 {REMOTE_ROOT}/hook/service.py {REMOTE_ROOT}/settings.json "
        f"> {logs}/hook-service.log 2>&1 < /dev/null &) && "
        f"for i in $(seq 1 100); do [ -s {DISCOVERY} ] && exit 0; sleep 0.1; done; "
        f"cat {logs}/hook-service.log >&2; exit 1"))
    if getattr(result, "return_code", 0):
        raise RuntimeError("可靠性 hook 服务未能在题目沙箱启动")


class ReliableOpenCodeMountedOptions(OpenCodeMountedOptions):
    """Reliability settings carried in Harbor's ordinary agent kwargs."""
    reliability_condition: str
    reliability_rules: list[dict] = Field(default_factory=list)
    agent_timeout_sec: float | None = None


class ReliableOpenCodeMounted(OpenCodeMounted):
    """The mounted local OpenCode v2 with the reliability plugin loaded and checked like the user's plugins."""
    options_model = ReliableOpenCodeMountedOptions

    @staticmethod
    def name():
        """Identify the hooked agent separately from the plain mounted OpenCode in trial results."""
        return "reliable-opencode-mounted"

    def sandbox_plugins(self):
        """Load the reliability bridge after the user's plugins."""
        return [*super().sandbox_plugins(), OPENCODE_PLUGIN]

    def _cli_completion_command(self, output):
        """Collect session success only when OpenCode returns 1 and tee succeeds."""
        receipt = shlex.quote(str(self.environment_logs_dir / FILENAME))
        return (
            'if [ "$cli_status" = 1 ] && [ "$output_status" = 0 ]; then '
            f'python3 {REMOTE_ROOT}/hook/opencode_completion.py "$XDG_DATA_HOME/opencode/opencode.db" '
            f'{shlex.quote(str(output))} {receipt} 2>/dev/null; fi; '
        )

    async def configure(self, environment):
        """Run the mounted agent's configure, then deploy and start this trial's hook service."""
        await super().configure(environment)
        await deploy_hook(self, environment, self.options.reliability_rules, self.options.agent_timeout_sec, "opencode")


class ReliableXiaoOMountedOptions(XiaoOOptions):
    """Reliability settings for a mounted xiaoO trial."""

    reliability_condition: str
    reliability_rules: list[dict] = Field(default_factory=list)
    agent_timeout_sec: float | None = None


class ReliableXiaoOMounted(XiaoO):
    """Start the hook service for the xiaoO plugin registered in the staged profile."""

    options_model = ReliableXiaoOMountedOptions

    @staticmethod
    def name():
        """Identify the hooked adapter separately in the Harbor receipt."""
        return "reliable-xiaoo-mounted"

    async def configure(self, environment):
        """Configure xiaoO normally before starting its per-trial hook service."""
        await super().configure(environment)
        await deploy_hook(self, environment, self.options.reliability_rules, self.options.agent_timeout_sec, "xiaoo")


class ReliableJiuwenOptions(JiuwenOptions):
    """Frozen reliability settings for one personal JiuwenSwarm Trial."""

    reliability_condition: str
    reliability_rules: list[dict] = Field(default_factory=list)
    agent_timeout_sec: float | None = None


class ReliableJiuwenSwarm(JiuwenSwarm):
    """Run a personal JiuwenSwarm Trial with the native reliability Rail enabled."""

    options_model = ReliableJiuwenOptions
    reliability_bridge = f"{REMOTE_ROOT}/jiuwen"

    @staticmethod
    def name():
        return "reliable-jiuwenswarm"

    async def configure(self, environment):
        """Configure the shared sandbox and start the per-trial hook before Gateway starts."""
        await super().configure(environment)
        await deploy_hook(self, environment, self.options.reliability_rules, self.options.agent_timeout_sec, "jiuwen")
