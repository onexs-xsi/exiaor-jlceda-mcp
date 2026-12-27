"""Check the Windows setup helper with a trusted local server and disposable clients."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import tomllib


SCRIPT = Path(__file__).with_name("setup-mcp.ps1").resolve()
SERVICE = "exiaor-jlceda-mcp"
PRIVATE = "do-not-echo-this-value"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_config(base, pwsh):
    """Never start a server or refer to a real client. The expected EXE is inert."""
    root = base / "synthetic-config"
    root.mkdir()
    home = base / "synthetic-home"
    home.mkdir()
    env = os.environ.copy()
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME",
                "TMP", "TEMP"):
        env[key] = str(home)
    env.update(POWERSHELL_TELEMETRY_OPTOUT="1", DOTNET_CLI_TELEMETRY_OPTOUT="1",
               PSModuleAnalysisCachePath=str(home / "modules"))
    exe = root / "synthetic program.exe"
    exe.write_bytes(b"not an executable")
    expected = {"command": str(exe), "args": ["serve"]}

    def inspect(client, file, *options, issues=(), blocked=(), malformed=False, program=exe):
        def contents():
            return {p.relative_to(root): p.read_bytes() if p.is_file() else None for p in root.rglob("*")}
        before = contents()
        args = [pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-File", SCRIPT, "-CheckConfig",
                "-Client", client, "-Executable", program, "-ConfigPath", file, *options]
        res = subprocess.run(args, cwd=root, env=env, timeout=40, capture_output=True, encoding="utf-8")
        assert PRIVATE not in res.stdout + res.stderr
        assert str(root) not in res.stdout + res.stderr and str(exe.name) not in res.stdout + res.stderr
        assert contents() == before
        if malformed:
            assert res.returncode and not res.stdout
            return
        assert not res.stderr and res.returncode == (3 if issues else 0), res.stderr
        assert json.loads(res.stdout) == {
            "operation": "check_config", "client": client, "applied": False,
            "runtime_verified": False, "permissions_verified": False,
            "status": "attention" if issues else "match",
            "issues": list(issues), "blocked_tools": sorted(blocked),
        }

    path = root / "client.json"
    inspect("Json", path, issues=["config_missing"])
    entry = {"env": {"KEY": PRIVATE}, **expected}
    def config(item, group="mcpServers"):
        path.write_text(json.dumps({group: {SERVICE: item, PRIVATE: {"url": PRIVATE}},
                                    "other": PRIVATE}), encoding="utf-8")
    config(entry)
    inspect("Json", path)
    inspect("Json", path, program=root / "missing.exe", issues=["executable_missing", "command_mismatch"])
    inspect("Json", path, "-ServiceName", "Not-Selected", issues=["missing_service"])
    inspect("Json", path, "-ServiceName", SERVICE.upper(), issues=["name_conflict"])
    config(dict(entry, command=PRIVATE, args=[PRIVATE, "serve"], enabled=False, disabled=True, url=PRIVATE))
    inspect("Json", path, issues=["command_mismatch", "args_mismatch", "transport_mismatch", "disabled_setting"])
    config(dict(entry, enabled=PRIVATE, args="serve"))
    inspect("Json", path, issues=["args_mismatch", "invalid_switch"])
    config(entry, "servers")
    inspect("Json", path, issues=["wrong_group"])
    path.write_text('{"mcpServers":{},"mcpServers":{"entry":"' + PRIVATE + '"}}', encoding="utf-8")
    inspect("Json", path, malformed=True)

    path = root / "mcp.json"
    config(entry)
    inspect("VSCode", path, issues=["wrong_group"])
    config(dict(entry, type="stdio"), "servers")
    raw = path.read_text(encoding="utf-8")
    path.write_text("{// " + PRIVATE + "\n" + raw[1:-1] + ",}", encoding="utf-8-sig")
    inspect("VSCode", path)
    inspect("Json", path, malformed=True)
    config(dict(entry, type="http", args=[]), "servers")
    inspect("VSCode", path, issues=["args_mismatch", "transport_mismatch"])

    path = root / "config.toml"
    parser_args = ("-Python", sys.executable)
    stub = f'[mcp_servers.{SERVICE}]\ncommand = {json.dumps(str(exe))}\nargs = ["serve"]\n'
    # Match the console clipboard (LF and no final newline) as well as
    # the helper's native Windows form. No interpreter or command may run.
    copied = stub.removesuffix("\n").encode("utf-8")
    for original in (copied, copied + b"\n", copied.replace(b"\n", b"\r\n"),
                     b"# kept\r\n\n" + copied):
        path.write_bytes(original)
        inspect("Codex", path)
    path.write_bytes(copied + b"\nenabled = false\n")
    inspect("Codex", path, malformed=True)
    inspect("Codex", path, *parser_args, issues=["disabled_setting"])
    path.write_bytes(b"# commented " + copied)
    inspect("Codex", path, malformed=True)
    path.write_bytes(stub.replace("\n", os.linesep).encode("utf-8"))
    inspect("Codex", path)
    inspect("Codex", path, *parser_args)
    settings = f'[mcp_servers."{PRIVATE}"]\ncommand = "{PRIVATE}"\n'
    path.write_text(settings + stub + 'enabled = false\n' +
                    'enabled_tools = ["eda_find", "eda_schema", "eda_read"]\n' +
                    f'disabled_tools = ["{PRIVATE}", "eda_read"]\n', encoding="utf-8")
    inspect("Codex", path, *parser_args,
            issues=["disabled_setting", "allowlist_restricted", "denylist_restricted"],
            blocked=["eda_read", "eda_write"])
    inspect("Codex", path, malformed=True)
    path.write_text(stub + 'enabled_tools = []\n', encoding="utf-8")
    inspect("Codex", path, *parser_args, issues=["allowlist_restricted"],
            blocked=["eda_find", "eda_read", "eda_schema", "eda_write"])
    path.write_text(stub + 'enabled_tools = "bad"\n', encoding="utf-8")
    inspect("Codex", path, *parser_args, issues=["invalid_tool_policy"])
    path.write_text(stub + 'enabled = false\nenabled = true\n' + settings, encoding="utf-8")
    inspect("Codex", path, *parser_args, malformed=True)
    path.write_text(settings + f'[mcp_servers.{SERVICE}]\ncommand="{PRIVATE}"\nargs=["check"]\n',
                    encoding="utf-8")
    inspect("Codex", path, *parser_args, issues=["command_mismatch", "args_mismatch"])
    print("Explicit synthetic client checks: JSON, JSONC, TOML, restrictions, redaction and no changes OK.")


def exercise(base, pwsh, exe, also_check):
    home = base / "客户端 [A] & '目录'"
    home.mkdir()
    env = os.environ.copy()
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME",
                "EXIAOR_JLCEDA_STATE", "TMP", "TEMP"):
        env[key] = str(home)
    env.update(POWERSHELL_TELEMETRY_OPTOUT="1", DOTNET_CLI_TELEMETRY_OPTOUT="1",
               PSModuleAnalysisCachePath=str(home / "modules"))
    binary = home / "本机 server.exe"
    shutil.copyfile(exe, binary)
    sha = digest(binary.read_bytes())

    def invoke(*args, blocked=False):
        result = subprocess.run(
            [pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-File", SCRIPT, *args],
            env=env, cwd=home, capture_output=True, timeout=40, encoding="utf-8",
        )
        assert PRIVATE not in result.stdout + result.stderr
        if blocked:
            assert result.returncode and not result.stdout and json.loads(result.stderr)["error"]
            assert home.name not in result.stderr
            return json.loads(result.stderr)
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def setup(client, file, *extra):
        return ["-Client", client, "-Executable", binary, "-ConfigPath", file, *extra]

    def build_markers(program):
        probe = subprocess.run([program, "check"], env=env, cwd=home, timeout=30,
                               capture_output=True, encoding="utf-8", check=True)
        info = json.loads(probe.stdout)
        value = info.get("revision", "unknown")
        assert value == "unknown" or (len(value) == 12 and all(c in "0123456789abcdef" for c in value))
        assert "desktop" not in info or type(info["desktop"]) is bool
        return value, info.get("desktop")

    expected_markers = build_markers(binary)

    for desktop in (False, True):
        preflight = invoke("-Preflight", *(["-WithDesktop"] if desktop else []))
        assert preflight["operation"] == "preflight" and preflight["desktop"] == desktop
        assert preflight["build_verified"] is False and preflight["client_checked"] is False
        assert preflight["source_files"] == {"manifest": True, "lockfile": True}
        assert set(preflight["local_path_candidates"]) == {"git", "cargo", "rustc", "cl_and_link"}
        assert all(type(v) is bool for v in preflight["local_path_candidates"].values())
        assert preflight["webview2_registration"] in (
            {"seen", "not_seen", "unreadable"} if desktop else {"not_requested"}
        )
        assert not any(c in json.dumps(preflight, ensure_ascii=False) for c in ("/", "\\", home.name))

    def deploy(params, *, bind=True):
        preview = invoke(*params)
        assert preview["sha256"] == sha and not preview["applied"] and not preview["check"]
        assert len(preview["plan_id"]) == 64
        extra = ["-ExpectedPlan", preview["plan_id"]] if bind else []
        receipt = invoke(*params, "-ExpectedConfig", preview["before_sha256"],
                         "-Sha256", sha, *extra, "-Apply")
        assert receipt["service"] == preview["service"]
        assert receipt["check"]["entries"] == ["eda_find", "eda_read", "eda_schema", "eda_write"]
        assert receipt["check"]["ping"] and receipt["check"]["shutdown"]
        assert (receipt["check"]["revision"], receipt["check"]["desktop"]) == expected_markers
        assert receipt["plan_id"] == preview["plan_id"]
        assert receipt["applied"] and receipt["after_sha256"] == preview["after_sha256"]
        assert digest(Path(receipt["config_path"]).read_bytes()) == preview["after_sha256"]
        return ["-ConfigPath", receipt["config_path"], "-Restore", receipt["restore_token"]]

    invoke("-Client", "Json", "-Executable", pwsh, "-Sha256", digest(Path(pwsh).read_bytes()), blocked=True)
    if also_check:
        other = home / "第二个程序.exe"
        shutil.copyfile(also_check, other)
        verification = invoke("-Client", "Json", "-Executable", other, "-Sha256", digest(other.read_bytes()))
        assert verification["check"]["shutdown"] and not verification["applied"]
        assert (verification["check"]["revision"], verification["check"]["desktop"]) == build_markers(other)
        print("Additional stdio check:", verification["check"]["version"], verification["sha256"])

    path = home / "服务.json"
    original = b'{"mcpServers" : {"keep":{"env":{"key":"' + PRIVATE.encode() + b'"}}},"n":123456789012345678901}'
    path.write_bytes(original)
    params = setup("Json", path)
    pasted = invoke("-Client", "Json", "-Executable", f'"{binary}"', "-ConfigPath", f'"{path}"')
    assert pasted["executable"] == str(binary) and pasted["config_path"] == str(path)
    copy = home / "另一份.json"
    copy.write_bytes(original)
    invoke(*setup("Json", copy), "-Apply", "-Sha256", sha, "-ExpectedConfig", pasted["before_sha256"],
           "-ExpectedPlan", pasted["plan_id"], blocked=True)
    assert copy.read_bytes() == original
    invoke(*params, "-Sha256", "0" * 64, blocked=True)
    invoke(*params, "-Apply", "-Sha256", sha, "-ExpectedConfig", "absent", blocked=True)
    assert path.read_bytes() == original
    undo = deploy(params, bind=False)
    installed = path.read_bytes()
    expected = json.loads(original)
    expected["mcpServers"][SERVICE] = {"command": str(binary), "args": ["serve"]}
    assert json.loads(installed) == expected and invoke(*params)["change"] == "unchanged"
    path.write_bytes(installed + b" ")
    invoke(*undo, "-Apply", blocked=True)
    assert path.read_bytes() == installed + b" "
    path.write_bytes(installed)
    rollback = invoke(*undo)
    assert not rollback["applied"] and path.read_bytes() == installed
    # An existing archive blocks replacement. Keep the diagnostic local and path-free.
    occupied = Path(rollback["backup"]) / "after"
    with occupied.open("xb") as output:
        output.write(b"occupied")
    blocked = invoke(*undo, "-Apply", blocked=True)
    assert blocked["backup_name"] == occupied.parent.name and "backup" not in blocked
    assert path.read_bytes() == installed and occupied.read_bytes() == b"occupied"
    occupied.unlink()
    assert invoke(*undo, "-Apply")["applied"] and path.read_bytes() == original
    path.write_bytes(b'{"key":1,"k\\u0065y":2}')
    invoke(*params, blocked=True)
    path.write_text(json.dumps({"mcpServers": {SERVICE: {"command": "other.exe"}}}), encoding="utf-8")
    invoke(*params, "-Apply", "-ExpectedConfig", digest(path.read_bytes()), "-Sha256", sha, blocked=True)

    path = home / "mcp.json"
    params = setup("VSCode", path)
    wrong = invoke(*setup("Json", path))
    invoke(*params, "-Apply", "-Sha256", sha, "-ExpectedConfig", "absent",
           "-ExpectedPlan", wrong["plan_id"], blocked=True)
    assert not path.exists()
    workspace = home / ".vscode"
    workspace.mkdir()
    invoke(*setup("Json", workspace / "mcp.json"), blocked=True)
    undo = deploy(params)
    assert json.loads(path.read_bytes())["servers"][SERVICE]["type"] == "stdio"
    invoke(*undo, "-Apply")
    assert not path.exists()
    path.write_text('{// keep\n"servers": {},}', encoding="utf-8")
    assert invoke(*params)["change"] == "merge"

    path = home / "config.toml"
    comments = "# 说明文字\r\n# [mcp_servers.keep]".encode()
    path.write_bytes(comments)
    undo = deploy(setup("Codex", path))
    assert tomllib.loads(path.read_text(encoding="utf-8"))["mcp_servers"][SERVICE] == expected["mcpServers"][SERVICE]
    assert invoke(*setup("Codex", path))["change"] == "unchanged"
    invoke(*undo, "-Apply")
    assert path.read_bytes() == comments
    # No interpreter needed for our exact table, never skip parsing an
    # unrelated setting, a commented header or text inside a TOML string.
    params = setup("Codex", path, "-ServiceName", "Lab-A")
    path.unlink()
    undo = deploy(params)
    exact = path.read_bytes()
    assert invoke(*params)["change"] == "unchanged"
    invoke(*undo, "-Apply")
    # Previewing a pasted entry never replaces line endings, adds a newline
    # or drops the original comment prefix in the plan.
    copied = exact.replace(b"\r\n", b"\n").removesuffix(b"\n")
    for text in (copied, b"# keep\r\n" + copied):
        path.write_bytes(text)
        preview = invoke(*params)
        assert preview["change"] == "unchanged"
        assert preview["before_sha256"] == preview["after_sha256"] == digest(text)
        assert path.read_bytes() == text
    for text in (copied + b"\nenabled = false", b"enabled = true\r\n" + exact, b"# not a table: " + exact,
                 b"memo = '''\n# note\r\n" + exact + b"'''\r\n",
                 b"memo = '''\n# note\r\n" + exact):
        path.write_bytes(text)
        invoke(*params, blocked=True)
        assert path.read_bytes() == text
    original = ('# 其他服务\n[mcp_servers.keep]\ncommand = "' + PRIVATE + '"\n').encode()
    path.write_bytes(original)
    invoke(*setup("Codex", path), blocked=True)
    params = setup("Codex", path, "-Python", sys.executable)
    undo = deploy(params)
    assert path.read_bytes().startswith(original)
    assert tomllib.loads(path.read_text(encoding="utf-8"))["mcp_servers"][SERVICE] == expected["mcpServers"][SERVICE]
    assert invoke(*params)["change"] == "unchanged"
    invoke(*undo, "-Apply")
    assert path.read_bytes() == original

    # Another configured alias may have its own environment. Never name it
    # in an answer or reuse a plan that did not request a second service.
    alias_path = binary.as_posix().upper()
    alias = {"command": alias_path, "args": ["serve"], "env": {"key": PRIVATE}}
    for client, group, filename in (("Json", "mcpServers", "aliases.json"),
                                    ("VSCode", "servers", "mcp.json"),
                                    ("Codex", "mcp_servers", "config.toml")):
        path = home / filename
        params = setup(client, path)
        if client == "Codex":
            params += ["-Python", sys.executable]
            original = (f'[mcp_servers."{PRIVATE}"]\ncommand = {json.dumps(alias_path, ensure_ascii=False)}\n'
                        f'args = ["serve"]\nenv = {{key = "{PRIVATE}"}}\n').encode()
        else:
            entry = dict(alias, type="stdio") if client == "VSCode" else alias
            original = json.dumps({group: {PRIVATE: entry, "unrelated": {"url": PRIVATE},
                                           "different": dict(entry, args=["check"])}}).encode()
        path.write_bytes(original)
        preview = invoke(*params)
        assert preview["alias_count"] == 1 and not preview["allow_additional_service"]
        assert "-AllowAdditionalService" in preview["alias_warning"]
        apply = ["-Apply", "-ExpectedConfig", digest(original), "-Sha256", sha]
        invoke(*params, *apply, "-ExpectedPlan", preview["plan_id"], blocked=True)
        params += ["-AllowAdditionalService"]
        invoke(*params, *apply, blocked=True)
        invoke(*params, *apply, "-ExpectedPlan", preview["plan_id"], blocked=True)
        second = invoke(*params)
        assert second["allow_additional_service"] and second["plan_id"] != preview["plan_id"]
        assert path.read_bytes() == original
        undo = deploy(params)
        parsed = (tomllib if client == "Codex" else json).loads(path.read_text(encoding="utf-8"))
        assert parsed[group][PRIVATE]["env"] == {"key": PRIVATE}
        assert parsed[group][SERVICE]["command"] == str(binary)
        same = invoke(*params[:-1])
        assert same["alias_count"] == 1 and same["change"] == "unchanged"
        invoke(*undo, "-Apply")
        assert path.read_bytes() == original
    for invalid in ("__proto__", "Constructor", "prototype", "toString", "demo.one",
                    "hasOwnProperty", "Name]' ", "中文", "x"*33):
        invoke("-Client", "Json", "-Executable", binary, "-ServiceName", invalid, blocked=True)

    # Different program paths may coexist under distinct names. Test a
    # second local copy, never run an entry read out of an existing config.
    peer = home / "对照 server.exe"
    shutil.copyfile(binary, peer)
    key = "Lab_2-B"
    for client, group, filename in (("Json", "mcpServers", "named.json"),
                                    ("VSCode", "servers", "mcp.json"),
                                    ("Codex", "mcp_servers", "config.toml")):
        path = home / filename
        original = invoke("-Client", client, "-Executable", peer)["snippet"].encode()
        path.write_bytes(original)
        args = setup(client, path)
        if client == "Codex":
            args += ["-Python", sys.executable]
        invoke(*args, blocked=True)
        params = [*args, "-ServiceName", key]
        preview = invoke(*params)
        assert preview["service"] == key and preview["alias_count"] == 0
        apply = ["-Apply", "-ExpectedConfig", digest(original), "-Sha256", sha]
        invoke(*params, *apply, blocked=True)
        invoke(*args, "-ServiceName", key.lower(), *apply, "-ExpectedPlan", preview["plan_id"], blocked=True)
        assert path.read_bytes() == original
        undo = deploy(params)
        services = (tomllib if client == "Codex" else json).loads(path.read_text(encoding="utf-8"))[group]
        assert set(services) == {SERVICE,key}
        assert services[SERVICE]["command"] == str(peer) and services[key]["command"] == str(binary)
        assert services[key]["args"] == ["serve"] and (client != "VSCode" or services[key]["type"] == "stdio")
        assert invoke(*params)["change"] == "unchanged"
        for other_case in (key.lower(), key.swapcase()):
            invoke(*args, "-ServiceName", other_case, blocked=True)
        invoke(*undo, "-Apply")
        assert path.read_bytes() == original
    print(f"JSON, VS Code, Codex: stdio, revision, aliases, service names, plan binding, merge, refusal, restore OK. Server SHA-256 {sha}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, help="Trusted server for deployment integration checks")
    parser.add_argument("--config-only", action="store_true", help="Read-only diagnostics against synthetic configurations")
    parser.add_argument("--also-check", type=Path, help="Additional trusted local server for stdio only")
    parser.add_argument("--temp-parent", type=Path, required=True)
    cli = parser.parse_args()
    if (not cli.config_only and not cli.executable) or (cli.config_only and (cli.executable or cli.also_check)):
        parser.error("Use --config-only alone or specify --executable")
    shell = shutil.which("pwsh.exe")
    if not shell or not __debug__:
        parser.error("Use PowerShell 7 on Windows and Python 3.11+ without -O")
    with tempfile.TemporaryDirectory(dir=cli.temp_parent.resolve(strict=True), prefix="setup-") as tmp:
        check_config(Path(tmp), shell)
        if not cli.config_only:
            exercise(Path(tmp), shell, cli.executable.resolve(strict=True), cli.also_check)
