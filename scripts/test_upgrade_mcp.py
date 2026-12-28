"""Exercise a client command upgrade with two trusted local Windows builds."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib


SCRIPT = Path(__file__).with_name("setup-mcp.ps1").resolve()
SERVICE = "exiaor-jlceda-mcp"
PRIVATE = "synthetic-value-never-echo"
SLOT = "@@selected-command@@"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fixture(client, service, old):
    """An earlier alias uses the same command. Only the selected literal may change."""
    literal = json.dumps(str(old), ensure_ascii=False)
    if client == "Codex":
        text = (
            f'# {PRIVATE}\n[mcp_servers.keep]\ncommand = {literal}\nargs = ["serve"]\n\n'
            f'[mcp_servers.{service}]\ncommand = {SLOT}\nargs = ["serve"]\n'
            f'startup_timeout_sec = 20\n[mcp_servers.{service}.env]\nKEY = "{PRIVATE}"\n'
        )
    else:
        vscode = client == "VSCode"
        group = "servers" if vscode else "mcpServers"
        stdio = '"type": "stdio", ' if vscode else ""
        note = f'    // {PRIVATE}  "command": {literal}\n' if vscode else ""
        text = (
            f'{{\n  "{group}": {{\n'
            f'    "keep": {{{stdio}"command": {literal}, "args": ["serve"]}},\n'
            f'{note}    "{service}": {{{stdio}"command" : {SLOT}, "args": ["serve"],\n'
            f'      "env": {{"KEY": "{PRIVATE}"}}}}\n  }},\n'
            '  "untouched": 123456789012345678901'
        )
        text = ('\ufeff' + text + ',\n}\n') if vscode else text + '\n}\n'
    prefix, suffix = text.replace('\n', '\r\n').encode().split(SLOT.encode())
    return prefix, literal.encode(), suffix


def exercise(root, pwsh, executable, previous):
    home = root / "隔离 主目录"
    clients = root / "客户端 [A]"
    home.mkdir()
    clients.mkdir()
    env = os.environ.copy()
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "CODEX_HOME",
                "EXIAOR_JLCEDA_STATE", "TEMP", "TMP"):
        env[key] = str(home)
    env.update(POWERSHELL_TELEMETRY_OPTOUT="1", DOTNET_CLI_TELEMETRY_OPTOUT="1",
               EXIAOR_JLCEDA_CLI="not-an-absolute-path", PSModuleAnalysisCachePath=str(home / "modules"))

    def copy(source, folder):
        path = root / folder / (SERVICE + ".exe")
        path.parent.mkdir()
        shutil.copyfile(source, path)
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        version = subprocess.run([path, "--version"], cwd=home, env=env, stdin=subprocess.DEVNULL,
                                 capture_output=True, timeout=15, encoding="utf-8", check=True)
        name, number = version.stdout.strip().split()
        assert name == SERVICE and re.fullmatch(r"\d+\.\d+\.\d+", number)
        return path, digest, number

    old, old_hash, old_version = copy(previous, "旧版 A")
    new, new_hash, new_version = copy(executable, "新版 B")
    assert old_hash != new_hash and tuple(map(int, old_version.split("."))) < tuple(map(int, new_version.split(".")))

    def invoke(*args, blocked=False):
        output = subprocess.run(
            [pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-File", SCRIPT, *args],
            cwd=home, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=75, encoding="utf-8",
        )
        assert PRIVATE not in output.stdout + output.stderr
        if output.stderr and not output.stderr.lstrip().startswith("{"):
            raise AssertionError((client, output.returncode, output.stderr[:200]))
        if blocked:
            assert output.returncode != 0 and not output.stdout and json.loads(output.stderr)["error"]
            assert all(p.name not in output.stderr for p in (clients, old.parent, new.parent))
            return
        if output.returncode or output.stderr:
            assert output.stderr, (client, output.returncode, "no diagnostic")
            problem = json.loads(output.stderr)
            raise AssertionError((client, problem.get("line"), problem.get("error")))
        return json.loads(output.stdout)

    for client, filename in (("Json", "client.json"), ("VSCode", "mcp.json"), ("Codex", "config.toml")):
        path = clients / filename
        service = "EDA-Review" if client == "VSCode" else SERVICE
        prefix, literal, suffix = fixture(client, service, old)
        original = prefix + literal + suffix
        path.write_bytes(original)
        options = ["-Client", client, "-ConfigPath", path]
        if service != SERVICE:
            options += ["-ServiceName", service]
        if client == "Codex":
            options += ["-Python", Path(sys.executable).resolve(strict=True)]
        upgrade = [*options, "-Executable", new, "-Sha256", new_hash, "-UpgradeFrom", old, "-FromSha256", old_hash]

        def refuse(args):
            before = path.read_bytes()
            invoke(*args, blocked=True)
            assert path.read_bytes() == before

        preview = invoke(*upgrade)
        assert path.read_bytes() == original and preview["applied"] is False
        assert preview["before_sha256"] == sha(original)
        assert re.fullmatch("[a-f0-9]{64}", preview["plan_id"])
        bind = ["-ExpectedConfig", sha(original), "-ExpectedPlan", preview["plan_id"], "-Apply"]
        if client == "Json":
            refuse([*upgrade, "-ExpectedConfig", sha(original), "-Apply"])
            refuse([*upgrade[:-1], "0" * 64])
            refuse([*upgrade, "-ExpectedConfig", sha(original), "-ExpectedPlan", "0" * 64, "-Apply"])
            path.write_bytes(original + b" ")
            refuse([*upgrade, *bind])
            path.write_bytes(prefix + json.dumps(str(new), ensure_ascii=False).encode() + suffix)
            refuse(upgrade)
            path.write_bytes(prefix + literal + suffix.replace(b'["serve"]', b'["serve", "extra"]', 1))
            refuse(upgrade)
            path.write_bytes(original)

        result = invoke(*upgrade, *bind)
        updated = path.read_bytes()
        assert result["applied"] is True and result["plan_id"] == preview["plan_id"]
        for row in (preview, result):
            assert row["operation"] == "upgrade" and row["change"] == "switch"
            assert row["service"] == service and row["sha256"] == new_hash and row["executable"] == str(new)
            assert row["previous_executable"] == str(old) and row["previous_sha256"] == old_hash
            assert row["previous_check"]["version"] == old_version and row["check"]["version"] == new_version
            assert row["previous_check"]["stdio_checked"] is False and row["check"]["ping"] is True
            assert row["before_sha256"] == sha(original) and row["after_sha256"] == sha(updated)
        assert updated.startswith(prefix) and updated.endswith(suffix)
        selected = updated[len(prefix):-len(suffix)].decode()
        if client == "Codex":
            assert tomllib.loads(updated.decode())["mcp_servers"][service]["command"] == str(new)
        else:
            assert json.loads(selected) == str(new)

        restore = ["-Restore", result["restore_token"], "-ConfigPath", path]
        if client == "Json":
            refuse([*options, "-Executable", old, "-Sha256", old_hash, "-UpgradeFrom", new, "-FromSha256", new_hash])
            check = invoke(*restore)
            assert check["operation"] == "restore" and check["applied"] is False and path.read_bytes() == updated
            path.write_bytes(updated + b" ")
            refuse([*restore, "-Apply"])
            path.write_bytes(updated)
            held = old.with_suffix(".held")
            old.rename(held)
            refuse([*restore, "-Apply"])
            shutil.copyfile(new, old)
            refuse([*restore, "-Apply"])
            held.replace(old)

        restored = invoke(*restore, "-Apply")
        assert restored["operation"] == "restore" and restored["applied"] is True
        assert path.read_bytes() == original
    print("JSON, JSONC and TOML: reviewed upgrade, guarded restore and preserved settings OK.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, required=True, help="Trusted newer Windows program")
    parser.add_argument("--previous", type=Path, required=True, help="Trusted older Windows program")
    parser.add_argument("--temp-parent", type=Path, required=True)
    cli = parser.parse_args()
    shell = shutil.which("pwsh.exe")
    if not shell or not __debug__ or sys.version_info < (3, 11):
        parser.error("Use PowerShell 7 on Windows and Python 3.11+ without -O")
    with tempfile.TemporaryDirectory(dir=cli.temp_parent.resolve(strict=True), prefix="upgrade-") as tmp:
        exercise(Path(tmp), shell, cli.executable.resolve(strict=True), cli.previous.resolve(strict=True))
