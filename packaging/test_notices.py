"""Offline unit tests. Synthetic build messages and source trees live in memory."""

import json
from pathlib import Path, PureWindowsPath
import unittest
from unittest.mock import patch

import notices as n


def stream(rows):
    return "\n".join(json.dumps(r) for r in rows).encode("utf-8")


def fake_crate(name, version, license_name="MIT"):
    return f'[package]\nname = "{name}"\nversion = "{version}"\nlicense = "{license_name}"\n'


def artifact(name="example", version="1.2.3", kind="lib"):
    base = Path(Path.cwd().anchor) / "synthetic-private-root"
    first = kind == "bin"
    manifest = base / ("removed" if first else f"{name}-{version}") / "Cargo.toml"
    return {
        "reason": "compiler-artifact",
        "package_id": f"path+file:///removed#{version}" if first else f"{n.REGISTRY}#{name}@{version}",
        "manifest_path": str(manifest), "target": {"name": name, "kind": [kind]},
        "fresh": True, "features": [], "profile": {"test": False, "opt_level": "3"},
        "executable": "private-build-location" if first else None,
    }


FIRST = artifact("product", "0.1.0", "bin")
DONE = {"reason": "build-finished", "success": True}
DEMO = artifact()
MIT = (n.LEGAL / "webview2-rs-MIT.txt").read_text("utf-8").strip()


class NoticesTest(unittest.TestCase):
    def setUp(self):
        self.project = Path("example")
        self.crate = Path(DEMO["manifest_path"]).parent
        self.files = {
            self.project / "Cargo.toml": fake_crate("product", "0.1.0"),
            self.project / "Cargo.lock": f"""
                version = 4
                [[package]]
                name = "product"
                version = "0.1.0"

                [[package]]
                name = "example"
                version = "1.2.3"
                source = "{n.REGISTRY}"
                checksum = "{'c'*64}"

                [[package]]
                name = "unused"
                version = "4.5.6"
                source = "{n.REGISTRY}"
                checksum = "{'d'*64}"
                """,
            self.crate / "Cargo.toml": fake_crate("example", "1.2.3") + 'authors = ["private-address"]',
            self.crate / "license-mit": MIT,
            self.crate / "COPYRIGHT": "An additional copyright notice.",
            self.crate / "README.md": "private-data",
        }
        for method, fn in [
            ("read_text", lambda path, *a: self.files[path]),
            ("iterdir", lambda path: (file for file in self.files if file.parent == path)),
            ("is_file", lambda path: path in self.files),
            ("is_symlink", lambda path: False),
        ]:
            mock = patch.object(Path, method, fn)
            mock.start()
            self.addCleanup(mock.stop)

    def test_actual_artifacts_only_with_stable_paths_and_deduplication(self):
        host = artifact(kind="custom-build")
        warning = {"reason": "compiler-message", "message": {"rendered": "private-diagnostic"}}
        raw = stream([warning, host, DEMO, DEMO, FIRST, DONE])
        notices, report = n.generate(raw, self.project)
        self.assertEqual(report["application"]["name"], "product")
        self.assertEqual([p["name"] for p in report["components"]], ["example"])
        self.assertEqual(report["native"], [])
        component = report["components"][0]
        self.assertEqual(component["kinds"], ["custom-build", "lib"])
        self.assertEqual(component["crate_sha256"], "c" * 64)
        self.assertIn("COPYRIGHT", component["notices"])
        self.assertEqual(notices.count(MIT), 1)
        self.assertIn(n.digest(MIT.encode()), notices)
        self.assertNotIn("private-", notices + json.dumps(report))
        self.assertNotIn(str(self.crate), notices + json.dumps(report))
        encoded = stream([DEMO, FIRST, host, DONE]).decode().encode("utf-16")
        self.assertEqual((notices, report), n.generate(encoded, self.project))

    def test_no_partial_log_or_foreign_project(self):
        for rows in [
            [DEMO, FIRST], [DEMO, DONE], [FIRST, DONE], [DEMO, FIRST, DONE, DONE],
            [DEMO, FIRST, {"reason": "build-finished", "success": False}],
            [DEMO, dict(FIRST, features=["desktop"]), DONE],
            [DEMO, dict(FIRST, profile={"test": True}), DONE],
            [DEMO, dict(FIRST, package_id="path+file:///other#0.2.0"), DONE],
            [DEMO, dict(DEMO, package_id="git+https://invalid.example#pkg@1.2.3"), FIRST, DONE],
            [DEMO, artifact("foreign"), FIRST, DONE],
            [DEMO, dict(DEMO, manifest_path="Cargo.toml"), FIRST, DONE],
            [DEMO, dict(DEMO, manifest_path=str(self.crate.parent/"other"/"Cargo.toml")), FIRST, DONE],
        ]:
            with self.assertRaises(n.Invalid):
                n.generate(stream(rows), self.project)
        with self.assertRaises(n.Invalid):
            n.generate(b'{"reason":"build-finished","success":false,"success":true}', self.project)

    def test_source_versions_terms_and_private_paths_fail_closed(self):
        for file, value in [
            ("Cargo.toml", fake_crate("example", "2.0.1")),
            ("Cargo.toml", fake_crate("example", "1.2.3", "Proprietary")),
            ("license-mit", ""),
            ("license-mit", "MIT"),
            ("license-mit", MIT + "\n" + str(PureWindowsPath("X:", "/", "private-data", "folder"))),
            ("license-mit", MIT + "\n/home/synthetic/data"),
        ]:
            with patch.dict(self.files, {self.crate / file: value}):
                with self.assertRaises(n.Invalid):
                    n.generate(stream([DEMO, FIRST, DONE]), self.project)
        del self.files[self.crate / "license-mit"]
        with self.assertRaises(n.Invalid):
            n.generate(stream([DEMO, FIRST, DONE]), self.project)

    def test_multiple_required_terms_and_old_cargo_syntax(self):
        self.assertEqual(n.select_license("MIT/Apache-2.0"), "MIT")
        self.assertEqual(n.select_license("0BSD OR MIT OR Apache-2.0"), "MIT")
        self.assertEqual(n.select_license("MIT OR Zlib OR Apache-2.0"), "MIT")
        with self.assertRaises(n.Invalid):
            n.select_license("0BSD")
        self.assertEqual(n.select_license("CC0-1.0 OR MIT-0 OR Apache-2.0"), "CC0-1.0")
        self.assertEqual(n.select_license("(MIT OR Apache-2.0) AND Unicode-3.0"), "MIT AND Unicode-3.0")
        with self.assertRaises(n.Invalid):
            n.materials("dpi", "0.1.2", self.crate, "Apache-2.0 AND MIT")
        with self.assertRaises(n.Invalid):
            n.materials("other", "0.1.2", self.crate, "(MIT OR Apache-2.0) AND Unicode-3.0")

    def test_embedded_sources_cannot_leak_implementation_bytes(self):
        for name, (version, rel, start, end, first, last, _) in n.EMBEDDED.items():
            header = ["// comment"] * (end - start + 1)
            header[0], header[-1] = "// " + first, "// " + last
            lines = ["private-content"] * (start - 1) + header + ["private-content"]
            self.files[self.crate / rel] = "\n".join(lines)
            _, block = n.embedded(name, version, self.crate)
            self.assertIn(first, block)
            self.assertIn(last, block)
            self.assertNotIn("private-content", block)
            with self.assertRaises(n.Invalid):
                n.embedded(name, "99.0.0", self.crate)
            self.files[self.crate / rel] = "\n".join(lines[1:])
            with self.assertRaises(n.Invalid):
                n.embedded(name, version, self.crate)


class OfficialTextTest(unittest.TestCase):
    def test_pinned_license_supplements(self):
        self.assertEqual(MIT, n.supplement("webview2-rs-MIT.txt", n.MIT_HASH))
        self.assertIn("2021 Bill Avery", MIT)
        sdk = n.supplement(f"Microsoft.Web.WebView2-{n.SDK}.txt", n.SDK_HASH)
        self.assertIn("Microsoft Corporation", sdk)
        self.assertIn("Redistributions in binary form", sdk)
        self.assertIn("POSSIBILITY OF SUCH DAMAGE", sdk)
        with self.assertRaises(n.Invalid):
            n.supplement("webview2-rs-MIT.txt", "0" * 64)


if __name__ == "__main__":
    unittest.main()
