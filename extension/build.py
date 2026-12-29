"""Package the V3 manifest, local detail page and self-contained reader."""

import hashlib
import json
from pathlib import Path
import zipfile


def build(root):
    manifest = (root / "extension.json").read_bytes()
    info = json.loads(manifest)
    # V3.2.212 maps this array when an installed extension is selected.
    keywords = info.get("keywords")
    if not isinstance(keywords, list) or not keywords or not all(
        isinstance(word, str) and word.strip() for word in keywords
    ):
        raise ValueError("V3 扩展详情页需要非空的 keywords 字符串数组")
    details = (root / "DETAILS.md").read_bytes()
    if not details.decode("utf-8").strip() or info["entry"] != "./dist/index":
        raise ValueError("请检查扩展详情与入口脚本")
    output = root / "out" / f"{info['name']}_v{info['version']}.eext"
    output.parent.mkdir(exist_ok=True)
    marker = b"  // @project-reader"
    entry = (root / "reader.js").read_bytes()
    project = (root / "project.js").read_bytes()
    if entry.count(marker) != 1 or not project.strip():
        raise ValueError("无法组装工程采集入口")
    files = {
        "extension.json": manifest,
        "README.md": details,
        "dist/index.js": entry.replace(marker, project),
    }
    with zipfile.ZipFile(output, "w") as archive:
        for name, content in files.items():
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, content, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(output) as archive:
        if archive.namelist() != list(files) or any(archive.read(k) != v for k, v in files.items()):
            raise ValueError("Invalid extension package")
    return output


def main():
    output = build(Path(__file__).resolve().parent)
    print(f"{output}\nSHA256 {hashlib.sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
