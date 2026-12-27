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
    sha = digest(exe.read_bytes())

    def invoke(*args, blocked=False):
        result = subprocess.run(
            [pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-File", SCRIPT, *args],
            env=env, cwd=home, capture_output=True, timeout=40, encoding="utf-8",
        )
        assert PRIVATE not in result.stdout + result.stderr
        if blocked:
            assert result.returncode and not result.stdout and json.loads(result.stderr)["error"]
            return
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    def setup(client, file, *extra):
        return ["-Client", client, "-Executable", binary, "-ConfigPath", file, *extra]

    def deploy(params, *, bind=True):
        preview = invoke(*params)
        assert preview["sha256"] == sha and not preview["applied"] and not preview["check"]
        assert len(preview["plan_id"]) == 64
        extra = ["-ExpectedPlan", preview["plan_id"]] if bind else []
        receipt = invoke(*params, "-ExpectedConfig", preview["before_sha256"],
                         "-Sha256", sha, *extra, "-Apply")
        assert receipt["check"]["entries"] == ["eda_find", "eda_read", "eda_schema", "eda_write"]
        assert receipt["check"]["ping"] and receipt["check"]["shutdown"]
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
    assert not invoke(*undo)["applied"] and path.read_bytes() == installed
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
    invoke(*undo, "-Apply")
    assert path.read_bytes() == comments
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
    print(f"JSON, VS Code, Codex: stdio, merge, refusal, restore OK. Server SHA-256 {sha}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--also-check", type=Path, help="Additional trusted local server for stdio only")
    parser.add_argument("--temp-parent", type=Path, required=True)
    cli = parser.parse_args()
    shell = shutil.which("pwsh.exe")
    if not shell or not __debug__:
        parser.error("Use PowerShell 7 on Windows and Python 3.11+ without -O")
    with tempfile.TemporaryDirectory(dir=cli.temp_parent.resolve(strict=True), prefix="setup-") as tmp:
        exercise(Path(tmp), shell, cli.executable.resolve(strict=True), cli.also_check)
