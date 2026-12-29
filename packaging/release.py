"""Assemble and verify Windows x64 desktop release assets offline.

Run with Python 3.11+ in a reviewed source checkout. Supply the executable's
SHA-256 and revision from its build record. The bundled scripts/setup-mcp.ps1
is for client setup. This packager never runs the program or the scripts.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PureWindowsPath
import re
import stat
import sys
import tempfile
import zipfile

import update_manifest as update


ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = "https://github.com/onexs-xsi/exiaor-jlceda-mcp"
BASE = (update.PROGRAM, update.NOTICES, update.INVENTORY, "update.json")
LIMITS = dict(zip(BASE, (256 << 20, 16 << 20, 8 << 20, 1 << 20)))
DOCS = """
ai-setup batch-replace board-change-list board-eco-native board-eco-review
board-eco-workflow board-eco desktop diagnostics document-structure drc-reviews
file-batch file-board-batch file-diff file-manifest file-requirements github-update
offline-update operation-evidence parts-and-report parts-binding parts-selection
pcb-assembly pcb-placement pcb-route-bundle pcb-route-pair pcb-routing pcb-workflows
project-library-link project-library-placement project-library-recheck project-library
project-placement-check schematic-index schematic-workflows terminal-batch
""".split()
EXAMPLE = "examples/eprj-roundtrip.ps1"
GUIDES = {name: name for name in (
    "README.md", "QUICKSTART.zh-CN.md", "extension/README.md", "scripts/setup-mcp.ps1", EXAMPLE,
    *(f"docs/{name}.md" for name in DOCS),
)}
GUIDES["eprj-roundtrip.ps1"] = EXAMPLE
STAMP = (1980, 1, 1, 0, 0, 0)


def checked_path(path):
    update.check(path.is_absolute() and ".." not in path.parts, "请使用无回退段的本机绝对路径")
    if os.name == "nt":
        update.check_windows_drive(path)
        for part in path.parts[1:]:
            reserved = os.path.isreserved(part) if hasattr(os.path, "isreserved") else PureWindowsPath(part).is_reserved()
            update.check(not re.search(r'[<>:"|?*\x00-\x1f]', part) and
                         not part.endswith((".", " ")) and not reserved,
                         "Windows 路径须为普通文件名")


def directory(path):
    checked_path(path)
    for parent in reversed((path, *path.parents)):
        update.plain(parent, directory=True)


def transfer(stream, size, destination=None):
    """Bound, copy if requested, and hash exactly the declared number of bytes."""
    remaining = size
    sha = hashlib.sha256()
    while remaining:
        block = stream.read(min(1 << 20, remaining))
        update.check(block, "文件在读取期间缩短")
        if destination is not None:
            destination.write(block)
        sha.update(block)
        remaining -= len(block)
    update.check(not stream.read(1), "文件在读取期间增长")
    return sha.hexdigest()


def read_into(path, limit, destination=None):
    checked_path(path)
    directory(path.parent)
    size = update.plain(path)
    update.check(0 < size <= limit, "发布材料大小超出范围")
    with path.open("rb") as stream:
        status = os.fstat(stream.fileno())
        update.check(stat.S_ISREG(status.st_mode) and os.path.samestat(status, path.lstat()),
                     "读取时文件身份发生变化")
        digest = transfer(stream, size, destination)
    return size, digest


def pack(stage, prefix, flat, reader):
    sources = {name: (stage / name, LIMITS[name]) for name in BASE}
    sources.update({name: (ROOT / source, 4 << 20) for name, source in GUIDES.items()})
    sources["extension/" + reader] = (stage / reader, 8 << 20)
    name = prefix + ".zip"
    expected = {}
    with zipfile.ZipFile(stage / name, "x", allowZip64=False) as archive:
        for member, (path, limit) in sorted(sources.items()):
            key = prefix + "/" + member
            entry = zipfile.ZipInfo(key, STAMP)
            # Stored members give the same ZIP bytes independently of the zlib version.
            entry.compress_type = zipfile.ZIP_STORED
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            with archive.open(entry, "w") as dest:
                facts = read_into(path, limit, dest)
            if path.parent == stage:
                update.check(facts == flat[path.name], "发布附件在加入 ZIP 时发生变化")
            expected[key] = facts
    archive_facts = read_into(stage / name, 512 << 20)
    with zipfile.ZipFile(stage / name) as archive:
        update.check(archive.namelist() == list(expected), "ZIP 条目出现缺失、重复或额外内容")
        for entry in archive.infolist():
            size, sha = expected[entry.filename]
            update.check(entry.date_time == STAMP and entry.file_size == size and
                         entry.compress_type == zipfile.ZIP_STORED and not entry.is_dir(), "ZIP 条目属性不符")
            with archive.open(entry) as stream:
                update.check(transfer(stream, size) == sha, "ZIP 回读摘要不符")
    return name, archive_facts


def publish(stage, out):
    # Windows rename never replaces an existing directory. On POSIX reserve
    # the name exclusively before atomically filling that empty reservation.
    if os.name == "nt":
        stage.rename(out)
        return
    out.mkdir(mode=0o700)
    reserved = out.lstat()
    try:
        stage.rename(out)
    except OSError:
        try:
            if os.path.samestat(reserved, out.lstat()):
                out.rmdir()
        except OSError:
            pass
        raise


def stage_extension(source, stage):
    """Bind the bundled reader to the reviewed manifest, entry and details."""
    root = ROOT / "extension"
    data = io.BytesIO()
    script, project = io.BytesIO(), io.BytesIO()
    read_into(root / "reader.js", 4 << 20, script)
    read_into(root / "project.js", 4 << 20, project)
    marker = b"  // @project-reader"
    update.check(script.getvalue().count(marker) == 1 and project.getvalue().strip(), "工程采集入口不完整")
    entry = script.getvalue().replace(marker, project.getvalue())
    expected = {
        "extension.json": read_into(root / "extension.json", 4 << 20, data),
        "dist/index.js": (len(entry), hashlib.sha256(entry).hexdigest()),
        "README.md": read_into(root / "DETAILS.md", 4 << 20),
    }
    manifest = json.loads(data.getvalue(), object_pairs_hook=update.unique)
    version = manifest["version"]
    update.check(manifest["name"] == "jlceda-mcp-reader" and manifest["entry"] == "./dist/index" and
                 re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version), "只读扩展清单不匹配")
    keywords = manifest.get("keywords")
    update.check(isinstance(keywords, list) and keywords and
                 all(isinstance(word, str) and word.strip() for word in keywords),
                 "V3 扩展详情所需的 keywords 必须是非空字符串数组")
    name = f"jlceda-mcp-reader_v{version}.eext"
    update.check(source.name == name, "扩展附件名称与版本不匹配")
    with (stage / name).open("xb") as stream:
        facts = read_into(source, 8 << 20, stream)
    with zipfile.ZipFile(stage / name) as archive:
        update.check(sorted(archive.namelist()) == sorted(expected), "扩展条目缺失、重复或多余")
        for item in archive.infolist():
            size, digest = expected[item.filename]
            update.check(item.file_size == size and stat.S_ISREG(item.external_attr >> 16)
                         and item.compress_type == zipfile.ZIP_DEFLATED and not item.flag_bits & 1,
                         "扩展条目格式不符")
            with archive.open(item) as stream:
                update.check(transfer(stream, size) == digest, "扩展内容与本次源码不匹配")
    return name, facts


def assemble(program, notices_dir, revision, program_sha256, out, extension):
    checked_path(program)
    directory(program.parent)
    directory(notices_dir)
    checked_path(out)
    directory(out.parent)
    update.check(not os.path.lexists(out), "输出目录已存在，请选择全新目录")
    update.check(re.fullmatch(r"[0-9a-f]{64}", program_sha256), "需要独立核实的程序 SHA-256")
    update.check(re.fullmatch(r"[0-9a-f]{40}", revision) and revision != "0" * 40, "需要完整构建提交")
    with tempfile.TemporaryDirectory(dir=out.parent, prefix=".release-") as scratch:
        stage = Path(scratch) / "assets"
        stage.mkdir(mode=0o700)
        flat = {}
        for name in BASE[:3]:
            path = program if name == update.PROGRAM else notices_dir / name
            with (stage / name).open("xb") as stream:
                flat[name] = read_into(path, LIMITS[name], stream)
        digest = update.prepare(stage, revision, program_sha256)
        facts, data = update.member(stage, "update.json", LIMITS["update.json"])
        update.check(facts["sha256"] == digest, "更新清单摘要不符")
        manifest = json.loads(data, object_pairs_hook=update.unique)
        update.check(manifest["schema"] == 1 and manifest["name"] + ".exe" == update.PROGRAM and
                     manifest["repository"] == REPOSITORY and manifest["target"] == update.TARGET and
                     manifest["desktop"] is True and manifest["revision"] == revision and
                     flat[update.PROGRAM][1] == program_sha256, "需要同仓库、同提交的 Windows x64 桌面构建")
        for key, name in zip(("program", "notices", "inventory"), BASE[:3]):
            size, sha = flat[name]
            update.check(manifest[key] == {"bytes": size, "sha256": sha}, "清单与发布文件不一致")
        flat["update.json"] = (facts["bytes"], digest)
        prefix = f"{manifest['name']}-{manifest['version']}-windows-x64"
        reader, reader_facts = stage_extension(extension, stage)
        flat[reader] = reader_facts
        archive, archive_facts = pack(stage, prefix, flat, reader)
        flat[archive] = archive_facts
        # Standard sha256sum format, with LF on every platform.
        sums = "".join(f"{sha}  {name}\n" for name, (_, sha) in flat.items()).encode("ascii")
        with (stage / "SHA256SUMS.txt").open("xb") as stream:
            stream.write(sums)
        update.check((stage / "SHA256SUMS.txt").read_bytes() == sums and
                     {p.name for p in stage.iterdir()} == set(flat) | {"SHA256SUMS.txt"},
                     "发布文件清单回读不符")
        for name, (size, sha) in flat.items():
            update.check(read_into(stage / name, size) == (size, sha), "最终资产回读不符")
        publish(stage, out)
    return archive


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program", required=True, type=Path)
    parser.add_argument("--notices-dir", required=True, type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--program-sha256", required=True)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--extension", required=True, type=Path, help="随 ZIP 和独立附件提供的 V3 只读 .eext")
    args = parser.parse_args()
    try:
        name = assemble(args.program, args.notices_dir, args.revision, args.program_sha256, args.out, args.extension)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError,
            zipfile.BadZipFile, zipfile.LargeZipFile) as error:
        print(f"发布文件组装失败。{error}", file=sys.stderr)
        return 1
    print(f"已核对 7 个发布资产。{name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
