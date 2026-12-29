"""Validate the standalone reader without opening the editor."""

import json
from pathlib import Path
import shutil
import tempfile
import unittest
import zipfile

from build import build


class ReaderPackage(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for name in ("extension.json", "reader.js", "project.js", "DETAILS.md"):
            shutil.copyfile(Path(__file__).with_name(name), self.root / name)
        self.manifest = self.root / "extension.json"

    def test_installed_details_and_entry_match_sources(self):
        path = build(self.root)
        with zipfile.ZipFile(path) as z:
            self.assertEqual(sorted(z.namelist()), ["README.md", "dist/index.js", "extension.json"])
            info = json.loads(z.read("extension.json"))
            self.assertEqual(info["name"], "jlceda-mcp-reader")
            self.assertEqual(info["engines"]["eda"], "*")
            self.assertNotIn(b"sys_Environment", z.read("dist/index.js"))
            self.assertEqual(path.name, f"{info['name']}_v{info['version']}.eext")
            self.assertTrue(info["keywords"])
            self.assertIsInstance(info["keywords"], list)
            self.assertEqual(z.read("README.md"), (self.root / "DETAILS.md").read_bytes())
            entry = (self.root / "reader.js").read_bytes()
            project = (self.root / "project.js").read_bytes()
            self.assertEqual(z.read("dist/index.js"), entry.replace(b"  // @project-reader", project))
            self.assertIn(b"async function query(", z.read("dist/index.js"))
            for path in (b"/pair", b"/connect", b"/poll", b"/continue", b"/reply", b"/disconnect"):
                self.assertIn(path, z.read("dist/index.js"))

    def test_missing_or_malformed_keywords_stop_before_packaging(self):
        info = json.loads(self.manifest.read_bytes())
        for value in (None, [], "MCP", [False], ["MCP", "   "]):
            with self.subTest(value=value):
                if value is None:
                    info.pop("keywords")
                else:
                    info["keywords"] = value
                self.manifest.write_text(json.dumps(info), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "keywords"):
                    build(self.root)
                self.assertFalse((self.root / "out").exists())


if __name__ == "__main__":
    unittest.main()
