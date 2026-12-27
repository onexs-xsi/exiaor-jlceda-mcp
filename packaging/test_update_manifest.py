"""Synthetic offline checks for the update packager's local drive boundary."""
import unittest
from pathlib import PureWindowsPath
from unittest.mock import patch

import update_manifest as updater


class UpdateDriveTest(unittest.TestCase):
    def test_regular_and_verbatim_disk_use_the_same_drive_root(self):
        base = PureWindowsPath("C:", "\\")
        for folder in [base / "package", PureWindowsPath(r"\\?\C:", "\\") / "package"]:
            for kind in [2, 3, 6]:
                with self.subTest(folder=folder, kind=kind):
                    with patch.object(updater, "windows_drive_type", return_value=kind) as query:
                        updater.check_windows_drive(folder)
                        query.assert_called_once_with(str(base))

    def test_unc_and_device_paths_are_rejected_without_querying_a_share(self):
        with patch.object(updater, "windows_drive_type") as query:
            device = PureWindowsPath(r"\\.\C:", "\\") / "package"
            for name in [r"\\server\share\package", r"\\?\UNC\server\share\package", device]:
                with self.subTest(name=name), self.assertRaises(ValueError):
                    updater.check_windows_drive(PureWindowsPath(name))
            query.assert_not_called()

    def test_rejected_drive_is_not_opened_or_used_to_generate_a_manifest(self):
        with patch.object(updater.os, "name", "nt"), patch.object(updater, "plain") as inspect:
            for kind in [0, 1, 4, 5]:
                with self.subTest(kind=kind), patch.object(updater, "windows_drive_type", return_value=kind):
                    with self.assertRaises(ValueError):
                        updater.prepare(PureWindowsPath("Z:", "\\") / "package", "a" * 40, "b" * 64)
            inspect.assert_not_called()


if __name__ == "__main__":
    unittest.main()
