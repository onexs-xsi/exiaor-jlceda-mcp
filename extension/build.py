"""Package only the manifest and the self-contained JLCEDA extension entry."""

import hashlib
import json
from pathlib import Path
import zipfile


def main():
    root = Path(__file__).resolve().parent
    manifest = (root / "extension.json").read_bytes()
    info = json.loads(manifest)
    output = root / "out" / f"{info['name']}_v{info['version']}.eext"
    output.parent.mkdir(exist_ok=True)
    files = {
        "extension.json": manifest,
        "dist/index.js": (root / "reader.js").read_bytes(),
    }
    with zipfile.ZipFile(output, "w") as archive:
        for name, content in files.items():
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, content, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(output) as archive:
        if archive.testzip() or archive.read(info["entry"].removeprefix("./") + ".js") != files["dist/index.js"]:
            raise ValueError("Invalid extension package")
    print(f"{output}\nSHA256 {hashlib.sha256(output.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
