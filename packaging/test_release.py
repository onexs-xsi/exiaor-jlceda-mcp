"""Offline synthetic checks for the portable release assembler."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import tomllib
import unittest
from unittest.mock import patch
import zipfile

import release
import update_manifest as update


class PortableReleaseTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.docs = self.base / "checkout"
        self.notices = self.base / "notices"
        self.notices.mkdir()
        app = tomllib.loads((release.ROOT / "Cargo.toml").read_text("utf-8"))["package"]
        self.version = app["version"]
        self.revision = "a2" * 20
        self.program = self.base / "application.exe"
        data = bytearray(128)
        data[:2] = b"MZ"
        data[60:64] = (64).to_bytes(4, "little")
        data[64:70] = b"PE\0\0\x64\x86"
        data[88:90] = b"\x0b\x02"
        self.program.write_bytes(data)
        self.digest = hashlib.sha256(data).hexdigest()
        self.inventory = {"format_version": 1, "target": update.TARGET,
                          "application": {"name": app["name"], "version": self.version, "desktop": True},
                          "components": [{"name": "example"}]}
        self.write_inventory()
        (self.notices / update.NOTICES).write_text(
            f"{app['name']} {self.version}  /  {update.TARGET}\n", encoding="utf-8")
        for name in set(release.GUIDES.values()):
            path = self.docs / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(f"使用说明 {name}\n".encode())
        (self.docs / "docs" / "private-draft.md").write_bytes(b"unlisted")
        (self.notices / "local-build.log").write_bytes(b"unlisted")
        self.reader = self.reader_package(keywords=["原理图", "PCB"])

    def write_inventory(self):
        (self.notices / update.INVENTORY).write_text(json.dumps(self.inventory), encoding="utf-8")

    def assemble(self, name="result", digest=None, extension=None):
        folder = self.base / name
        with patch.object(release, "ROOT", self.docs):
            archive = release.assemble(self.program, self.notices, self.revision, digest or self.digest,
                                       folder, extension or self.reader)
        return folder, archive

    def test_flat_downloads_and_single_root_zip_match_and_are_reproducible(self):
        folder, archive = self.assemble()
        prefix = f"exiaor-jlceda-mcp-{self.version}-windows-x64"
        self.assertEqual(archive, prefix + ".zip")
        names = set(release.BASE) | {archive, self.reader.name}
        self.assertEqual({p.name for p in folder.iterdir()}, names | {"SHA256SUMS.txt"})
        sums = (folder / "SHA256SUMS.txt").read_bytes()
        self.assertNotIn(b"\r", sums)
        expected = {hashlib.sha256((folder / n).read_bytes()).hexdigest() + "  " + n for n in names}
        self.assertEqual(set(sums.decode("ascii").splitlines()), expected)
        self.assertEqual(len(sums.splitlines()), 6)
        manifest = json.loads((folder / "update.json").read_bytes())
        self.assertIs(manifest["desktop"], True)
        self.assertEqual(manifest["revision"], self.revision)
        self.assertEqual(manifest["repository"], release.REPOSITORY)
        self.assertEqual(manifest["program"]["sha256"], self.digest)
        with zipfile.ZipFile(folder / archive) as z:
            keys = {prefix + "/" + n for n in (*release.BASE, *release.GUIDES)}
            keys.add(prefix + "/extension/" + self.reader.name)
            self.assertEqual(set(z.namelist()), keys)
            self.assertEqual(len(z.infolist()), len(keys))
            self.assertTrue(all(i.date_time == release.STAMP for i in z.infolist()))
            for name in release.BASE:
                self.assertEqual(z.read(prefix + "/" + name), (folder / name).read_bytes())
            self.assertEqual(z.read(prefix + "/eprj-roundtrip.ps1"), z.read(prefix + "/" + release.EXAMPLE))
            self.assertEqual(len([n for n in keys if n.startswith(prefix + "/docs/")]), 36)
            self.assertIn(prefix + "/docs/github-update.md", keys)
            self.assertIn(prefix + "/extension/README.md", keys)
            self.assertFalse(any("private-draft" in n or "local-build" in n for n in keys))
        os.utime(self.docs / "QUICKSTART.zh-CN.md", (1680000000, 1680000000))
        other, _ = self.assemble("another")
        for name in names | {"SHA256SUMS.txt"}:
            self.assertEqual((folder / name).read_bytes(), (other / name).read_bytes())

    def reader_package(self, *, include_readme=True, **fields):
        ext = self.docs / "extension"
        manifest = {"name": "jlceda-mcp-reader", "version": "0.3.0", "entry": "./dist/index", **fields}
        (ext / "extension.json").write_text(json.dumps(manifest), encoding="utf-8")
        (ext / "reader.js").write_bytes(b"// reader\n  // @project-reader")
        (ext / "project.js").write_bytes(b"// project")
        (ext / "bundle.js").write_bytes(b"// reader\n// project")
        (ext / "DETAILS.md").write_bytes("# 只读采集\n".encode())
        package = self.base / "jlceda-mcp-reader_v0.3.0.eext"
        files = {"extension.json": "extension.json", "dist/index.js": "bundle.js"}
        if include_readme:
            files["README.md"] = "DETAILS.md"
        with zipfile.ZipFile(package, "w", compression=zipfile.ZIP_DEFLATED) as z:
            for name, source in files.items():
                item = zipfile.ZipInfo(name)
                item.external_attr = 0o100644 << 16
                z.writestr(item, (ext / source).read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
        return package

    def test_bundled_reader_matches_attachment_and_source(self):
        ext = self.docs / "extension"
        package = self.reader
        out, archive = self.assemble(extension=package)
        self.assertEqual((out / package.name).read_bytes(), package.read_bytes())
        lines = (out / "SHA256SUMS.txt").read_text("ascii").splitlines()
        self.assertEqual(len(lines), 6)
        self.assertIn(hashlib.sha256(package.read_bytes()).hexdigest() + "  " + package.name, lines)
        with zipfile.ZipFile(out / archive) as z:
            entry = Path(archive).stem + "/extension/" + package.name
            self.assertEqual([n for n in z.namelist() if n.endswith(".eext")], [entry])
            self.assertEqual(z.read(entry), (out / package.name).read_bytes())
        self.assertNotIn(package.name, (out / "update.json").read_text("utf-8"))
        (ext / "project.js").write_bytes(b"// edited")
        with self.assertRaises(ValueError):
            self.assemble("stale", extension=package)
        self.assertFalse((self.base / "stale").exists())

    def test_reader_requires_nonempty_keyword_strings(self):
        for fields in [{}, {"keywords": None}, {"keywords": "PCB"}, {"keywords": []},
                       {"keywords": ["PCB", " "]}, {"keywords": ["PCB", 1]}]:
            with self.subTest(fields=fields):
                package = self.reader_package(**fields)
                with self.assertRaisesRegex(ValueError, "keywords"):
                    self.assemble(extension=package)
                self.assertFalse((self.base / "result").exists())

    def test_reader_requires_current_details_as_root_readme(self):
        package = self.reader_package(keywords=["PCB"], include_readme=False)
        with self.assertRaisesRegex(ValueError, "扩展条目缺失"):
            self.assemble(extension=package)
        package = self.reader_package(keywords=["PCB"])
        (self.docs / "extension" / "DETAILS.md").write_bytes(b"# Modified\n")
        with self.assertRaises(ValueError):
            self.assemble(extension=package)
        self.assertFalse((self.base / "result").exists())

    def test_destination_is_exclusive_and_failed_inputs_leave_no_output(self):
        kept = self.base / "result"
        kept.mkdir()
        with self.assertRaises(ValueError):
            self.assemble()
        (kept / "keep").write_bytes(b"original")
        with self.assertRaises(ValueError):
            self.assemble()
        self.assertEqual((kept / "keep").read_bytes(), b"original")
        with self.assertRaises(ValueError):
            self.assemble("bad-hash", "f" * 64)
        self.inventory["application"]["desktop"] = False
        self.write_inventory()
        with self.assertRaises(ValueError):
            self.assemble("console-free")
        self.inventory["application"]["desktop"] = True
        self.write_inventory()
        (self.docs / "docs/github-update.md").unlink()
        with self.assertRaises(OSError):
            self.assemble("missing-guide")
        for name in ["bad-hash", "console-free", "missing-guide"]:
            self.assertFalse((self.base / name).exists())
        self.assertFalse(list(self.base.glob(".release-*")))

    def test_zip_changed_after_member_verification_is_not_published(self):
        pack = release.pack

        def tampered(stage, prefix, flat, reader):
            name, facts = pack(stage, prefix, flat, reader)
            with (stage / name).open("r+b") as stream:
                stream.write(b"XX")
            return name, facts

        with patch.object(release, "pack", tampered), self.assertRaises(ValueError):
            self.assemble()
        self.assertFalse((self.base / "result").exists())


if __name__ == "__main__":
    unittest.main()
