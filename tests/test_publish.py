"""Runs the starter template's publish script against real git repos, with a stand-in for `gh`."""

import base64
import importlib.util
import json
import os
import re
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

TEMPLATE = Path(__file__).resolve().parent.parent / "template"
ARCHIVES = json.loads((TEMPLATE.parent / "tests/archives.json").read_text("utf-8"))
spec = importlib.util.spec_from_file_location("publish", TEMPLATE / ".github/scripts/publish.py")
publish = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publish)


class PublishTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.remote, self.repo = base / "remote.git", base / "repo"
        self.git("init", "-q", "--bare", "-b", "main", str(self.remote), cwd=base)
        self.git("clone", "-q", str(self.remote), str(self.repo), cwd=base)
        for name in ("README.md", "UPDATING.md"):
            (self.repo / name).write_text((TEMPLATE / name).read_text("utf-8"), "utf-8")
        self.commit("start")
        event = base / "event.json"
        event.write_text(json.dumps({"repository": {"description": "Traps & more"}}), "utf-8")
        self.releases, self.issues = {}, []
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.repo)
        environment = {"GITHUB_REPOSITORY": "Fox/fox-trap", "GITHUB_EVENT_PATH": str(event), "REGISTRY": "me/list", "TEMPLATE": "me/starter"}
        patches = [mock.patch.dict(os.environ, environment), mock.patch.object(publish, "run", self.fake_run)]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def git(self, *args, cwd=None):
        identity = ("-c", "user.name=t", "-c", "user.email=t@example.com")
        return subprocess.run(("git", *identity, *args), cwd=cwd or self.repo, check=True,
                              text=True, capture_output=True).stdout

    def commit(self, text):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", text)
        self.git("push", "-q", "origin", "HEAD:main")

    def fake_run(self, *command):
        if command[0] == "git":
            return self.git(*command[1:])
        if command[1:3] == ("release", "list"):
            return json.dumps([{"tagName": tag} for tag in self.releases])
        if command[1:3] == ("release", "create"):
            with zipfile.ZipFile(command[4]) as archive:
                files = {name: archive.read(name) for name in archive.namelist()}
            self.releases[command[3]] = (Path(command[4]).name, files)
            return ""
        if command[1:3] == ("issue", "create"):
            self.issues.append((command[4], command[6]))
            return ""
        raise AssertionError(command)

    def upload(self, files, name="mod.zip"):
        with zipfile.ZipFile(self.repo / name, "w") as archive:
            for path, content in files.items():
                archive.writestr(path, content)

    def go(self):
        self.commit("Add files via upload")
        return publish.main()

    def remote_files(self):
        return self.git("ls-tree", "--name-only", "main", cwd=self.remote).split()

    def test_first_upload_without_manifest(self):
        self.upload({"Trap/romfs/nativeNX/plugins/trap.nro": "x"})
        self.assertEqual(self.go(), 0)
        name, files = self.releases["v1.0.0"]
        self.assertEqual(name, "fox-trap-1.0.0.zip")
        manifest = json.loads(files["Trap/manifest.json"])
        self.assertEqual(manifest["id"], "fox/fox-trap")
        self.assertEqual(manifest["name"], "Fox Trap")
        self.assertEqual(manifest["description"], "Traps & more")
        self.assertIn("fexty12573/forge", manifest["requires"])
        self.assertEqual(self.remote_files(), ["README.md", "UPDATING.md"])
        readme = (self.repo / "README.md").read_text("utf-8")
        self.assertTrue(readme.startswith("# Fox Trap"))
        # The registry finds mods by this sentence, so both sides have to agree on it.
        source = (Path(__file__).parent.parent / "scripts/src/submission.ts").read_text("utf-8")
        sentence = re.search(r'TEMPLATE_SENTENCE = "(.+)"', source).group(1)
        self.assertIn(sentence, readme)
        # Big zips are released by hand, which leaves the starter page as it is.
        self.assertIn(sentence, (TEMPLATE / "README.md").read_text("utf-8"))
        self.assertIn("github.com/me/list/issues/new?template=submit-mod.yml", self.issues[0][1])

    def test_second_upload_raises_version_and_keeps_readme(self):
        self.upload({"romfs/a.arc": "1"})
        self.go()
        (self.repo / "README.md").write_text("# Mine\n", "utf-8")
        self.upload({"romfs/a.arc": "2"}, "other.zip")
        self.assertEqual(self.go(), 0)
        self.assertEqual(list(self.releases), ["v1.0.0", "v1.0.1"])
        self.assertIn("manifest.json", self.releases["v1.0.1"][1])
        self.assertEqual((self.repo / "README.md").read_text("utf-8"), "# Mine\n")
        self.assertEqual(len(self.issues), 1)

    def test_own_manifest_is_kept_and_version_must_change(self):
        text = '\ufeff{ // mine\n "id": "kat/trap", "version": "0.3.0", "github_link": "https://x.y" }'
        self.upload({"Trap\\manifest.json": text, "Trap\\romfs\\a": "1"})
        self.assertEqual(self.go(), 0)
        self.assertEqual(len(self.releases["v0.3.0"][1]), 2)
        self.upload({"Trap/manifest.json": text})
        self.assertEqual(self.go(), 1)
        self.assertIn("already published", self.issues[-1][1])
        self.assertEqual(list(self.releases), ["v0.3.0"])

    def test_problems_are_explained_and_cleaned_up(self):
        cases = [
            ({"romfs/a": "1", "game.NSP": "x"}, "game file"),
            ({"manifest.json": '{"id": "a/b",,}'}, "mistake"),
            ({}, "empty"),
        ]
        for files, expected in cases:
            with self.subTest(expected):
                self.upload(files)
                self.assertEqual(self.go(), 1)
                self.assertIn(expected, self.issues[-1][1])
                self.assertNotIn("mod.zip", self.remote_files())
        (self.repo / "mod.zip").write_text("not a zip")
        self.assertEqual(self.go(), 1)
        self.assertIn("isn't a working zip", self.issues[-1][1])
        self.upload({"romfs/a": "1"}, "a.zip")
        self.upload({"romfs/a": "1"}, "b.zip")
        self.assertEqual(self.go(), 1)
        self.assertIn("more than one file", self.issues[-1][1])
        self.assertEqual(self.releases, {})

    def test_7z_and_rar_are_published_as_zips(self):
        for number, name in enumerate(("mod.7z", "mod.rar")):
            with self.subTest(name):
                (self.repo / name).write_bytes(base64.b64decode(ARCHIVES[name[4:]]))
                self.assertEqual(self.go(), 0)
                published, files = self.releases[f"v1.0.{number}"]
                self.assertEqual(published, f"fox-trap-1.0.{number}.zip")
                self.assertEqual(sorted(files), ["Trap/manifest.json", "Trap/romfs/nativeNX/é x.nro"])
                self.assertEqual(json.loads(files["Trap/manifest.json"])["id"], "fox/trap")
                self.assertNotIn(name, self.remote_files())
        for name, content, expected in (
            ("mod.7z", base64.b64decode(ARCHIVES["locked"]), "password"),
            ("mod.rar", b"not a rar", "isn't a working rar"),
        ):
            with self.subTest(expected):
                (self.repo / name).write_bytes(content)
                self.assertEqual(self.go(), 1)
                self.assertIn(expected, self.issues[-1][1])
                self.assertNotIn(name, self.remote_files())

    def test_pictures_added_while_publishing_are_kept(self):
        self.upload({"romfs/a": "1"})
        self.commit("Add files via upload")
        other = self.repo.parent / "other"
        self.git("clone", "-q", str(self.remote), str(other), cwd=self.repo.parent)
        (other / "screenshots").mkdir()
        (other / "screenshots/1.png").write_bytes(b"x")
        self.git("add", "-A", cwd=other)
        self.git("commit", "-q", "-m", "Add pictures", cwd=other)
        self.git("push", "-q", cwd=other)
        self.assertEqual(publish.main(), 0)
        self.assertEqual(self.remote_files(), ["README.md", "UPDATING.md", "screenshots"])

    def test_unclear_layout_is_published_without_a_manifest(self):
        self.upload({"A/romfs/x": "1", "B/romfs/x": "1"})
        self.assertEqual(self.go(), 0)
        self.assertEqual(len(self.releases["v1.0.0"][1]), 2)


if __name__ == "__main__":
    unittest.main()
