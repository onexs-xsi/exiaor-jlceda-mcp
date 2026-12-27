"""Offline regression for examples/eprj-roundtrip.ps1. All project data is synthetic."""

import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "eprj-roundtrip.ps1"
PROGRAM = "exiaor-jlceda-mcp.exe"


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def snapshot(folder):
    return {
        p.relative_to(folder): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in folder.rglob("*") if p.is_file()
    }


def check_delivery(folder, stdout):
    source = folder / "renamed"
    revised = folder / "batch"
    before, after = snapshot(source), snapshot(revised)
    pages = {
        Path("sch", "接口板", "接口页.esch2"): b"TEST-C",
        Path("sch", "接口板", "扩展页.esch2"): b"SIG_EXT",
    }
    require(before.keys() == after.keys() and
            {p for p in after if after[p] != before[p]} == pages.keys(), "batch changed unrelated files")
    for page, value in pages.items():
        old, new = (source / page).read_bytes(), (revised / page).read_bytes()
        require(new.startswith(old) and value not in old and new[len(old):].count(value) == 1,
                "batch revision missing or history lost")

    raw = (folder / "manifest.json").read_bytes()
    require(hashlib.sha256(raw).hexdigest() in "".join(stdout.split()), "manifest receipt missing")
    manifest = json.loads(raw)
    files = manifest["files"]
    require(manifest["ignored_entries"] == 0 and len(files) == len(after), "manifest coverage")
    require({row["file"]: (row["bytes"], row["sha256"]) for row in files} ==
            {p.as_posix(): ((revised / p).stat().st_size, digest) for p, digest in after.items()},
            "manifest does not describe the batch output")
    fingerprint = json.dumps([[row["file"], row["sha256"]] for row in files],
                             ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    require(hashlib.sha256(fingerprint).hexdigest() == manifest["source_sha256"], "source fingerprint")
    require(snapshot(folder / "moved") == after, "relocated copy changed")
    altered = folder / "tampered"
    diff = snapshot(altered)
    page = Path("sch", "接口板", "接口页.esch2")
    require(diff.keys() == after.keys() and {p for p in diff if diff[p] != after[p]} == {page},
            "unexpected tampering scope")
    require((altered / page).read_bytes() == (revised / page).read_bytes().replace(b"TEST-C", b"TEST-X"),
            "expected equal-length value change")


def check_files(folder):
    stages = [folder / name for name in ("design", "wired", "renamed")]
    for a, b, title in zip(stages, stages[1:], ("扩展页", "接口页")):
        before, after = snapshot(a), snapshot(b)
        # The copy keeps the same entry name. Only the requested sheet can change.
        page = Path("sch", "接口板", title + ".esch2")
        require(before.keys() == after.keys(), "source file set changed")
        require({p for p in before if after[p] != before[p]} == {page}, "unrelated revision")
        require((b / page).read_bytes().startswith((a / page).read_bytes()), "history lost")

    report = json.loads((folder / "connections.json").read_bytes())
    require(report["units"] == {"coordinates": "10 mil", "rotation": "degree"}
            and not report["issues"], "geometry")
    pins = {(p["designator"], p["number"]): p for p in report["pins"]}
    require(len(pins) == len(report["pins"]) == 6, "pin identities")
    for ref, angle, mirror, left, right in [
        ("J1", 0, False, [200, 170], [320, 180]),
        ("J2", 180, True, [400, 180], [520, 170]),
        ("J3", 90, True, [310, 60], [320, 180]),
    ]:
        for number, local, point in [("01", [-60, 0], left), ("02", [60, 10], right)]:
            pin = pins[ref, number]
            require(pin["rotation"] == angle and pin["mirrored"] is mirror and
                    pin["local"] == local and pin["point"] == point and
                    pin["pad_mapping"] == "number_match", f"{ref}.{number} pose and pin")
    first, second, third = pins["J1", "02"], pins["J2", "01"], pins["J3", "02"]
    require(first["document_id"] == second["document_id"] != third["document_id"], "sheets")
    require(first["pin_id"] == third["pin_id"] and first["point"] == third["point"] == [320, 180],
            "shared symbol pin")
    require(first["net"] == second["net"] == "SIG_MAIN" and third["net"] == "SIG", "net names")
    require(first["group_id"] == second["group_id"] is not None, "first sheet endpoints")
    require(third["group_id"] is not None and third["component_id"] != first["component_id"],
            "second sheet endpoint")
    require(len(report["groups"]) == 2 and sum(p["net"] is not None for p in pins.values()) == 3,
            "unexpected connections")

    csv_path = folder / "parts.csv"
    require(csv_path.read_bytes().startswith(b"\xef\xbb\xbf"), "CSV BOM")
    with csv_path.open(encoding="utf-8-sig", newline="") as stream:
        rows = sorted(csv.DictReader(stream), key=lambda r: r["designator"])
    require([r["value"] for r in rows] == ["TEST-A", "TEST-B", "TEST-A"], "placement values")
    require(len({r["component_id"] for r in rows}) == 3, "placement identities")
    for row, pin in zip(rows, (first, second, third)):
        require(row["project_snapshot_sha256"] == report["project"]["sha256"], "mixed exports")
        require(row["device"] == first["device_id"] == pin["device_id"], "template")
        require(all(row[k] == pin[k] for k in ("designator", "document_id", "component_id")),
                "CSV placement mismatch")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", type=Path, required=True)
    parser.add_argument("--temp-dir", type=Path, help="existing parent for a disposable test folder")
    args = parser.parse_args()
    pwsh = shutil.which("pwsh")
    if not pwsh:
        parser.error("PowerShell 7 (pwsh) is required")
    exe = args.executable.resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=args.temp_dir, prefix="roundtrip-") as tmp:
        base = Path(tmp).resolve()
        caller = base / "调用 目录"
        caller.mkdir()

        def shell(cmd, answers="", **env):
            return subprocess.run([pwsh, "-NoLogo", "-NoProfile", *cmd], input=answers,
                                  cwd=caller, env={**os.environ, **env}, capture_output=True,
                                  timeout=90, encoding="utf-8", errors="replace")

        def run(path, answers=None, script=EXAMPLE, executable=exe):
            cmd = ["-NonInteractive"] if answers is None else []
            cmd += ["-File", str(script), "-OutputDir", str(path)]
            if executable is not None:
                cmd += ["-Executable", str(executable)]
            if answers is None:
                cmd.append("-ConfirmWrites")
            return shell(cmd, answers or "")

        def change_at_prompt(folder, step, relative_name):
            # Simulate another writer while the user reviews a preview or export.
            result = shell(["-NonInteractive", "-Command", """
                $ErrorActionPreference = 'Stop'
                $global:step = 0
                function Read-Host {
                    $global:step++
                    if ($global:step -eq [int]$env:DEMO_STEP) {
                        [IO.File]::AppendAllText($env:DEMO_MUTATE, '   ')
                    }
                    'Y'
                }
                & $env:DEMO_SCRIPT -Executable $env:DEMO_EXE -OutputDir $env:DEMO_DIR
            """], DEMO_SCRIPT=str(EXAMPLE), DEMO_EXE=str(exe), DEMO_DIR=str(folder),
                           DEMO_STEP=str(step), DEMO_MUTATE=str(folder / relative_name))
            altered = folder / relative_name
            require(result.returncode != 0 and altered.is_file() and
                    altered.read_bytes().endswith(b"   "), f"change at prompt {step} ignored")

        cancelled = base / "未确认"
        require(run(cancelled, "N\n").returncode != 0 and not cancelled.exists(), "ignored cancellation")
        interrupted = base / "中途取消"
        require(run(interrupted, "Y\nY\nN\n").returncode != 0 and
                {p.name for p in interrupted.iterdir()} == {"design"}, "ignored wiring cancellation")
        repo = base / "仓库"
        example = repo / "examples" / EXAMPLE.name
        target = repo / "target" / "x86_64-pc-windows-msvc" / "release" / PROGRAM
        for file in (example, target):
            file.parent.mkdir(parents=True)
        shutil.copyfile(EXAMPLE, example)
        shutil.copyfile(exe, target)
        interactive = base / "逐步确认"
        result = run(interactive, "Y\n" * 10, example, None)
        require(result.returncode == 0, result.stdout + result.stderr)
        check_files(interactive)
        check_delivery(interactive, result.stdout)
        second = repo / "target" / "release" / PROGRAM
        second.parent.mkdir()
        second.touch()
        ambiguous = base / "多个构建"
        require(run(ambiguous, script=example, executable=None).returncode != 0 and not ambiguous.exists(),
                "ambiguous builds were selected")

        portable = base / "便携 目录"
        portable.mkdir()
        bundle = portable / EXAMPLE.name
        shutil.copyfile(EXAMPLE, bundle)
        shutil.copyfile(exe, portable / PROGRAM)
        folder = base / "双页 示例"
        result = run(folder, script=bundle, executable=None)
        require(result.returncode == 0, result.stdout + result.stderr)
        check_files(folder)
        check_delivery(folder, result.stdout)
        before = snapshot(folder)
        require(run(folder).returncode != 0 and snapshot(folder) == before, "existing output changed")
        require(run(base / "missing" / "project").returncode != 0 and not (base / "missing").exists(),
                "created missing parent")
        relative = Path("相对路径")
        require(run(relative).returncode != 0 and not (caller / relative).exists(), "relative output")
        occupied = base / "目标冲突"
        change_at_prompt(occupied, 2, "design")
        require((occupied / "design").read_bytes() == b"   ", "occupied destination overwritten")
        changed = base / "预览后变化"
        change_at_prompt(changed, 3, "design/design.eprj3")
        require({p.name for p in changed.iterdir()} == {"design"}, "stale wiring was committed")
        changed = base / "导出前变化"
        change_at_prompt(changed, 5, "renamed/design.eprj3")
        require(not (changed / "parts.csv").exists() and not (changed / "connections.json").exists(),
                "stale exports written")
        changed = base / "整批预览后变化"
        change_at_prompt(changed, 7, "renamed/design.eprj3")
        require(not (changed / "batch").exists(), "stale batch published")
        changed = base / "搬移前清单变化"
        change_at_prompt(changed, 9, "manifest.json")
        require(not (changed / "tampered").exists(), "untrusted manifest accepted")
        require(not any(caller.iterdir()), "unexpected output in caller directory")
    print("PASS: discovery, rotated pins, wiring, exports, batch, requirements, relocation and tampering")


if __name__ == "__main__":
    main()
