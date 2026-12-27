"""Prepare a local update.json for an already reviewed Windows build. No launch or upload."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tomllib

TARGET = "x86_64-pc-windows-msvc"
PROGRAM = "exiaor-jlceda-mcp.exe"
INVENTORY = "THIRD-PARTY-COMPONENTS.json"
NOTICES = "THIRD-PARTY-NOTICES.txt"


def check(value, message):
    if not value:
        raise ValueError(message)


def plain(path, directory=False):
    info = path.lstat()
    check(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode),
          "需使用普通目录和文件")
    check(not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT,
          "不能使用重分析点")
    return info.st_size


def member(folder, name, limit):
    path = folder / name
    size = plain(path)
    check(0 < size <= limit, "文件大小超出范围")
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    check(len(data) == size, "读取期间文件有变化")
    return {"bytes": size, "sha256": hashlib.sha256(data).hexdigest()}, data


def unique(rows):
    fields = dict(rows)
    check(len(fields) == len(rows), "成分清单含重名字段")
    return fields


def windows_drive_type(root):
    import ctypes
    from ctypes import wintypes

    query = ctypes.WinDLL("kernel32").GetDriveTypeW
    query.argtypes = [wintypes.LPCWSTR]
    query.restype = wintypes.UINT
    return query(root)


def check_windows_drive(folder):
    drive = folder.drive.removeprefix("\\\\?\\")
    check(re.fullmatch("[A-Za-z]:", drive), "仅接受本地盘符")
    # Removable, fixed and RAM disk. Other types include network and unknown.
    check(windows_drive_type(drive + "\\") in (2, 3, 6), "请选择可核实的本地磁盘，不能使用映射网络盘")


def prepare(folder, revision, expected):
    check(folder.is_absolute() and ".." not in folder.parts, "需使用本地绝对路径")
    if os.name == "nt":
        check_windows_drive(folder)
    for parent in reversed([folder, *folder.parents]):
        plain(parent, directory=True)
    check(set(p.name for p in folder.iterdir()) == {PROGRAM, INVENTORY, NOTICES},
          "请准备仅含本程序、许可与成分清单的新目录")
    check(re.fullmatch("[0-9a-f]{40}", revision) and revision != "0" * 40, "需核实完整提交")
    app = tomllib.loads((Path(__file__).resolve().parents[1] / "Cargo.toml").read_text("utf-8"))["package"]
    check(app["name"] + ".exe" == PROGRAM and
          re.fullmatch(r"(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}", app["version"]),
          "请使用本项目三段数字版本")
    inventory, data = member(folder, INVENTORY, 8 << 20)
    report = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    identity = report["application"]
    check(report["format_version"] == 1 and report["target"] == TARGET and
          all(identity[k] == app[k] for k in ("name", "version")) and
          isinstance(identity["desktop"], bool) and
          isinstance(report["components"], list) and report["components"], "成分清单与构建不符")
    notices, text = member(folder, NOTICES, 16 << 20)
    marker = f"{app['name']} {app['version']}  /  {TARGET}"
    check(any(marker in line for line in text.decode("utf-8").splitlines()[:6]), "许可文件不符")
    program, data = member(folder, PROGRAM, 256 << 20)
    check(program["sha256"] == expected, "程序与独立核实的构建摘要不符")
    offset = int.from_bytes(data[60:64], "little")
    check(data[:2] == b"MZ" and offset >= 64 and data[offset:offset + 6] == b"PE\0\0\x64\x86"
          and data[offset+24:offset+26] == b"\x0b\x02", "需要 Windows x64 程序")
    manifest = dict(schema=1, name=app["name"], repository=app["repository"],
                    version=app["version"], revision=revision, target=TARGET,
                    desktop=identity["desktop"], program=program, notices=notices, inventory=inventory)
    encoded = (json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode("utf-8")
    path = folder / "update.json"
    with path.open("xb") as stream:
        stream.write(encoded)
        stream.flush()
        os.fsync(stream.fileno())
    check(path.read_bytes() == encoded, "清单回读不符")
    return hashlib.sha256(encoded).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--program-sha256", required=True)
    args = parser.parse_args()
    try:
        digest = prepare(args.folder, args.revision, args.program_sha256)
        print(f"{digest}  update.json")
        return 0
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        print("未完成升级清单核验。请检查来源、授权文件、构建身份和新目录。", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
