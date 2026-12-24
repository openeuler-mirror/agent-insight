import json
import os
from pathlib import Path
import re
import shutil
import sys
from urllib.parse import unquote, urlsplit


PROFILE_MOUNT = "/opt/insight-opencode/profile"
PROFILE_DIRS = ("agents", "agent", "commands", "command", "skills", "skill", "plugins", "plugin")
LEGACY_INSIGHT = re.compile(r"Witty-Skill-Insight|agent-insight-ras", re.IGNORECASE)
INTERPRETERS = {"node", "bun", "python", "python3", "deno", "sh", "bash"}
COMMAND_DIRECTORIES = ("commands", "command")
COMMAND_PROMPT = re.compile(r"^/([A-Za-z][A-Za-z0-9_:-]{0,79})(?:\s|$)")
PLUGIN_SDK = "@opencode-ai/plugin"
PLUGIN_SDK_PACKAGES = {PLUGIN_SDK, "@opencode-ai/sdk", "zod"}
PLUGIN_SOURCE_EXTENSIONS = {".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx"}
IGNORED_ASSETS = shutil.ignore_patterns(".git", ".env", ".env.*", ".npmrc", ".ssh")


def resolve_command_prompt(local, instruction, model):
    name = local["agent"]
    definition = local["definition"]
    command = local.get("command")
    if not command:
        return instruction, name, definition

    match = re.fullmatch(r"/([A-Za-z][A-Za-z0-9_:-]{0,79})(?:\s+([\s\S]*))?", instruction.strip())
    if not match or match[1] != command["name"]:
        raise ValueError("OpenCode command does not match the dispatched instruction")
    label = f"/{command['name']}"
    settings = command.get("definition")
    if "markdown" in command:
        import yaml

        header = re.match(r"^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)", command["markdown"])
        try:
            settings = (yaml.safe_load(header[1]) or {}) if header else {}
        except yaml.YAMLError:
            raise ValueError(f"OpenCode command {label} metadata is invalid") from None
        if isinstance(settings, dict):
            settings["template"] = command["markdown"][header.end() if header else 0:].strip()
    if not isinstance(settings, dict) or not isinstance(settings.get("template"), str):
        raise ValueError(f"OpenCode command {label} needs a text template")
    template = settings["template"].strip()
    if not template or re.search(r"!`|\$[1-9]|@\{", template) or settings.get("subagent") or settings.get("subtask"):
        raise ValueError(f"OpenCode command {label} uses unsupported expansion or background execution")
    if settings.get("model") not in (None, model):
        raise ValueError(f"OpenCode command {label} selects a different model from the experiment")
    if settings.get("agent") not in (None, name):
        target = local.get("commandAgent")
        target_name = settings["agent"]
        if not target and isinstance(target_name, str) and target_name in local.get("definitions", {}):
            target = {"id": target_name, "definition": local["definitions"][target_name]}
        if not target or target["id"] != settings["agent"]:
            raise ValueError(f"OpenCode command {label} requires an unavailable Agent")
        name, definition = target["id"], target["definition"]
    arguments = match[2] or ""
    prompt = template.replace("$ARGUMENTS", arguments) if "$ARGUMENTS" in template else "\n\n".join(filter(None, (template, arguments)))
    return prompt, name, definition


def copy_asset(source, target):
    root = source.resolve(strict=True)
    if root.is_dir():
        for child in root.rglob("*"):
            if child.is_symlink():
                link = Path(os.readlink(child))
                if link.is_absolute() or not child.resolve(strict=True).is_relative_to(root):
                    raise ValueError(f"OpenCode 扩展包含超出其目录的符号链接：{child.name}")
            elif not child.is_file() and not child.is_dir():
                raise ValueError(f"OpenCode 扩展包含不支持的文件：{child.name}")
        shutil.copytree(root, target, symlinks=True, dirs_exist_ok=True,
                        ignore=IGNORED_ASSETS)
    elif root.is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root, target)
    else:
        raise ValueError(f"OpenCode 扩展不是常规文件或目录：{source.name}")


def uses_legacy_plugin_sdk(plugin):
    if plugin.is_file():
        return plugin.suffix in PLUGIN_SOURCE_EXTENSIONS and PLUGIN_SDK in plugin.read_text(errors="replace")
    for directory, subdirs, files in os.walk(plugin):
        subdirs[:] = [name for name in subdirs if name != "node_modules"]
        for name in files:
            source = Path(directory, name)
            if source.suffix in PLUGIN_SOURCE_EXTENSIONS and PLUGIN_SDK in source.read_text(errors="replace"):
                return True
    return False


def stage_plugin_sdk(source, staged, target, config_roots):
    own_modules = staged / "node_modules"
    if (target / PLUGIN_SDK).is_dir() or (own_modules / PLUGIN_SDK).is_dir() or not uses_legacy_plugin_sdk(staged):
        return

    root = source.resolve(strict=True)
    ancestors = [root, *root.parents] if root.is_dir() else root.parents
    candidates = dict.fromkeys(path / "node_modules" for path in (*ancestors, *reversed(config_roots)))
    for modules in candidates:
        if not (modules / PLUGIN_SDK).is_dir():
            continue
        try:
            packages = {}
            pending = [PLUGIN_SDK]
            while pending:
                name = pending.pop()
                if name in packages:
                    continue
                package = modules / name
                manifest = json.loads((package / "package.json").read_text(encoding="utf-8"))
                dependencies = manifest.get("dependencies", {})
                if (manifest.get("name") != name or not isinstance(dependencies, dict)
                        or dependencies.keys() - PLUGIN_SDK_PACKAGES):
                    raise ValueError("unsupported package manifest")
                packages[name] = package
                pending.extend(dependencies)
        except (OSError, ValueError, TypeError, AttributeError):
            continue
        for name, package in packages.items():
            copy_asset(package, target / name)
        return
    raise ValueError(f"OpenCode 插件 {source.name} 缺少已安装的 {PLUGIN_SDK} 或其依赖")


def copy_commands(source, target, config_root, skipped):
    root = source.resolve(strict=True)
    if not root.is_relative_to(config_root):
        raise ValueError(f"OpenCode 命令目录超出配置目录：{source.name}")
    for directory, subdirs, files in os.walk(root):
        directory = Path(directory)
        ignored = IGNORED_ASSETS(directory, [*subdirs, *files])
        subdirs[:] = [name for name in subdirs if name not in ignored]
        for name in [*files, *(name for name in subdirs if (directory / name).is_symlink())]:
            if name in ignored:
                continue
            origin = directory / name
            relative = origin.relative_to(root)
            if origin.is_symlink():
                try:
                    resolved = origin.resolve(strict=True)
                except FileNotFoundError:
                    reason = "目标文件不存在"
                except (OSError, RuntimeError):
                    reason = "目标文件无法解析"
                else:
                    if not resolved.is_relative_to(config_root):
                        reason = "目标文件超出 OpenCode 配置目录"
                    elif IGNORED_ASSETS(config_root, resolved.relative_to(config_root).parts):
                        reason = "目标文件位于 OpenCode 配置的排除路径"
                    elif origin.suffix != ".md" or resolved.suffix != ".md" or not resolved.is_file():
                        reason = "链接目标必须是普通 Markdown 文件"
                    else:
                        reason = None
                if reason:
                    skipped[relative] = reason
                    print(f"已跳过 OpenCode 命令链接 {relative.as_posix()!r}：{reason}", file=sys.stderr)
                    continue
                origin = resolved
            if not origin.is_file():
                raise ValueError(f"OpenCode 命令目录包含不支持的文件：{relative.as_posix()}")
            destination = target / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(origin, destination)


def stage_opencode_profile(local, directory, instruction="", *, isolate_skills=False):
    profile = local["profile"]
    directory.mkdir(mode=0o755)
    settings = profile["settings"]
    if isolate_skills:
        settings.pop("skills", None)
    config_dir = directory / "config-home/opencode"
    config_dir.mkdir(parents=True)
    assets = {}
    skipped_commands = {}
    config_roots = [Path(source).resolve() for source in profile["directories"]]

    def stage_path(value, origin, *, plugin=False):
        if value.startswith("file:"):
            uri = urlsplit(value)
            if uri.netloc not in ("", "localhost"):
                raise ValueError("OpenCode 扩展需要本地 file URL")
            value = unquote(uri.path)
        path = (origin / Path(value).expanduser()).resolve(strict=True)
        for staged, mount in assets.items():
            if path == staged:
                return mount
            if path.is_relative_to(staged):
                return f"{mount}/{path.relative_to(staged)}"
        item = Path("assets") / str(len(assets)) / path.name
        staged = directory / item
        copy_asset(path, staged)
        if plugin:
            stage_plugin_sdk(path, staged, staged.parent / "node_modules", config_roots)
        assets[path] = f"{PROFILE_MOUNT}/{item}"
        return assets[path]

    for config_root in config_roots:
        for name in PROFILE_DIRS:
            if isolate_skills and name in ("skill", "skills"):
                continue
            source = config_root / name
            if not source.is_dir():
                continue
            if name in COMMAND_DIRECTORIES:
                copy_commands(source, config_dir / name, config_root, skipped_commands)
            elif name in ("plugins", "plugin"):
                for item in sorted(source.iterdir()):
                    if not item.name.startswith(".") and not LEGACY_INSIGHT.search(item.name):
                        staged = config_dir / name / item.name
                        copy_asset(item, staged)
                        stage_plugin_sdk(item, staged, config_dir / "node_modules", config_roots)
            else:
                copy_asset(source, config_dir / name)

    command = COMMAND_PROMPT.match(instruction.lstrip())
    if command and command[1] not in (settings.get("commands") or {}):
        filename = Path(command[1] + ".md")
        if filename in skipped_commands and not any(
            (config_dir / name / filename).is_file() for name in COMMAND_DIRECTORIES
        ):
            raise ValueError(f"OpenCode 命令 /{command[1]} 无法使用：{skipped_commands[filename]}")

    plugins = []
    for plugin in profile["plugins"]:
        spec = plugin if isinstance(plugin, str) else plugin["package"]
        if spec.startswith(("/", "~/", "file:")):
            try:
                spec = stage_path(spec, Path(profile["cwd"]), plugin=True)
            except (OSError, ValueError) as exc:
                raise ValueError(f"无法准备 OpenCode 插件 {Path(spec).name}：{exc}") from None
        elif not spec.startswith("-") and not re.search(r"@\d+\.\d+\.\d+(?:-[\w.-]+)?$|#[a-fA-F0-9]{40}$", spec):
            raise ValueError(f"OpenCode 插件 {spec} 需要指定确切版本或提交，才能复现客户端配置")
        plugins.append(spec if isinstance(plugin, str) else {**plugin, "package": spec})
    settings["plugins"] = plugins

    for name, server in settings.get("mcp", {}).get("servers", {}).items():
        if server.get("disabled"):
            continue
        if server.get("type") != "local":
            raise ValueError(f"MCP {name} 需要先绑定题目沙箱，当前挂载运行支持本地 MCP")
        try:
            origin = Path(profile["mcpOrigins"].get(name, profile["cwd"]))
            cwd = server.pop("cwd", None)
            source_cwd = (origin / Path(cwd).expanduser()).resolve(strict=True) if cwd else origin
            command = server["command"]
            if not command or not all(isinstance(value, str) for value in command):
                raise ValueError("启动命令无效")
            staged = []
            for index, argument in enumerate(command):
                if index == 0 and Path(argument).name in INTERPRETERS:
                    staged.append(Path(argument).name)
                elif argument.startswith(("/", "./", "../", "~/", "file:")):
                    staged.append(stage_path(argument, source_cwd))
                elif index > 0 and not argument.startswith("-") and (source_cwd / argument).is_file():
                    staged.append(stage_path(argument, source_cwd))
                else:
                    staged.append(argument)
            server["command"] = staged
        except (OSError, ValueError, TypeError, KeyError) as exc:
            raise ValueError(f"无法准备本地 MCP {name}：{exc}") from None

    if isinstance(settings.get("instructions"), list):
        settings["instructions"] = [
            stage_path(value, Path(profile["cwd"])) if value.startswith(("/", "~/")) else value
            for value in settings["instructions"]
        ]
    if isinstance(settings.get("skills"), list):
        settings["skills"] = [
            value if urlsplit(value).scheme in ("http", "https") else stage_path(value, Path(profile["cwd"]))
            for value in settings["skills"]
        ]
    inventory = directory / "inventory"
    inventory.mkdir()
    (inventory / "index.ts").write_text(INVENTORY_PLUGIN, encoding="utf-8")
    plugins.append(f"{PROFILE_MOUNT}/inventory")
    (directory / "settings.json").write_text(json.dumps(settings, ensure_ascii=False), encoding="utf-8")
    (directory / "settings.json").chmod(0o644)


INVENTORY_PLUGIN = """
import { writeFileSync } from "node:fs";

function rows(response) {
  const data = response.data ?? response;
  if (Array.isArray(data)) return data;
  return Object.entries(data).map(([name, item]) => ({ name, ...item }));
}

export default {
  id: "insight.harbor-mounted-inventory",
  async setup(ctx) {
    await ctx.session.hook("prompt", async () => {
      const expectedAgent = process.env.INSIGHT_OPENCODE_AGENT;
      const response = await ctx.agent.get({ agentID: expectedAgent }).catch(() => null);
      const agent = response?.data ?? response;
      const missingAgent = agent?.id !== expectedAgent || agent?.mode === "subagent" ? expectedAgent : null;
      const plugins = rows(await ctx.plugin.list()).filter(plugin => plugin.source?.type !== "builtin");
      const activePlugins = plugins.filter(plugin => plugin.state?.status === "active");
      const paths = JSON.parse(process.env.INSIGHT_OPENCODE_PLUGINS);
      const missingPlugins = new Set(paths
        .filter(path => !activePlugins.some(plugin => plugin.source?.path === path))
        .map(path => path.split("/").pop()));
      for (const plugin of plugins) {
        if (plugin.state?.status !== "failed") continue;
        const target = plugin.source?.path ?? plugin.source?.target;
        const name = target?.split(/[?#]/, 1)[0].split("/").pop();
        missingPlugins.add(plugin.id ?? (name || "unknown plugin"));
      }
      const expected = JSON.parse(process.env.INSIGHT_OPENCODE_MCP);
      let servers, missing;
      const deadline = Date.now() + 10000;
      do {
        servers = rows(await ctx.mcp.list());
        missing = expected.filter(name => !servers.some(server =>
          server.name === name && (server.status === "connected" || server.status?.status === "connected")));
        if (!missing.length || missingAgent || missingPlugins.size || Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (true);
      const tools = await ctx.tool.list();
      writeFileSync(process.env.INSIGHT_OPENCODE_INVENTORY, JSON.stringify({
        tools: tools.map(tool => tool.id),
        plugins: activePlugins.map(({ id, source }) => ({ id, version: source?.version })),
        mcp: servers.map(({ name, status }) => ({ name, status: status?.status ?? status })),
        missingAgent,
        missing,
        missingPlugins: [...missingPlugins],
      }));
      if (missingAgent) throw new Error("Agent unavailable in Harbor: " + missingAgent);
      if (missingPlugins.size) throw new Error("Plugin unavailable in Harbor");
      if (missing.length) throw new Error("MCP unavailable in Harbor: " + missing.join(", "));
    });
  },
};
"""
