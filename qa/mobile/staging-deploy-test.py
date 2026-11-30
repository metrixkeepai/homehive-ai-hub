"""Offline contract tests for the staging release gate. Cloud responses are fixtures."""
import json
import os
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
SHA = "a" * 40
DIGEST = "sha256:" + "b" * 64
ID = "deadbeef-baad-4444-baaa-121212121212"
PROJECT = "matrixkeep-staging"
SERVICE = "matrixkeep-staging-mobile-api"
IMAGE = "europe-west2-docker.pkg.dev/matrixkeep-staging/matrixkeep-mobile/mobile-api"
ORIGIN = "https://" + SERVICE + "-893477687403.europe-west2.run.app"
RUNTIME = "matrixkeep-mobile-runtime@" + PROJECT + ".iam.gserviceaccount.com"
BUILDER = "projects/" + PROJECT + "/serviceAccounts/matrixkeep-mobile-build@" + PROJECT + ".iam.gserviceaccount.com"
REV = SERVICE + "-00001-abc"


class ReleaseGate(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = pathlib.Path(self.temp.name)
        self.env = {**os.environ, "PATH": str(self.dir) + os.pathsep + os.environ["PATH"],
                    "GITHUB_SHA": SHA, "GITHUB_REF": "refs/heads/feature/matrixkeep-mobile"}
        self.write("build", {"id": ID, "status": "SUCCESS", "serviceAccount": BUILDER,
                   "substitutions": {"_SOURCE_SHA": SHA}, "results": {"images": [{"name": IMAGE + ":" + SHA + "-" + ID, "digest": DIGEST}]}})
        self.write("service", {"metadata": {"name": SERVICE, "namespace": "893477687403"},
                   "spec": {"template": {"spec": {"serviceAccountName": RUNTIME, "containers": [{"image": IMAGE + "@" + DIGEST}]}}},
                   "status": {"latestCreatedRevisionName": REV, "latestReadyRevisionName": REV, "url": ORIGIN,
                              "traffic": [{"revisionName": REV, "percent": 100}]}})
        flags = {"APP_ENV": "staging", "EXPECTED_SUPABASE_REF": "cdfpupivjjamhvmfcvry", "APP_ORIGIN": ORIGIN, "MOBILE_SOURCE_SHA": SHA}
        self.write("revision", {"status": {"imageDigest": IMAGE + "@" + DIGEST}, "spec": {"serviceAccountName": RUNTIME,
                   "containers": [{"env": [{"name": k, "value": v} for k, v in flags.items()]}]}})
        self.write("health", {"status": "ok", "source": SHA})
        self.write("receipt", {"source": SHA, "digest": DIGEST, "image": IMAGE + "@" + DIGEST, "buildId": ID})
        self.mock("gcloud", f"""case "$1 $2 $3" in
'builds submit --no-source') echo {ID} ;;
'builds describe {ID}') cat "$FIXTURES/build" ;;
'artifacts docker images') echo "${{REGISTRY_DIGEST:-{DIGEST}}}" ;;
'run services describe') cat "$FIXTURES/service" ;;
'run revisions describe') cat "$FIXTURES/revision" ;;
*) exit 40 ;; esac""")
        self.mock("curl", """case "${!#}" in
*/health/*) cat "$FIXTURES/health" ;;
*/askSera) echo 401 ;;
*/app) echo 404 ;;
*) exit 42 ;; esac""")

    def write(self, name, value):
        (self.dir / name).write_text(json.dumps(value))

    def mock(self, name, script):
        path = self.dir / name
        path.write_text("#!/usr/bin/env bash\nset -eu\n" + script)
        path.chmod(0o700)

    def execute(self, script, *args):
        return subprocess.run(["bash", str(ROOT / "mobile/scripts" / script), *map(str, args)],
                              cwd=ROOT, env={**self.env, "FIXTURES": str(self.dir)}, capture_output=True).returncode

    def verify(self):
        return self.execute("verify-staging-api.sh", self.dir / "receipt", self.dir / "evidence")

    def test_release(self):
        self.assertEqual(self.execute("build-staging-api.sh", self.dir / "receipt"), 0)
        self.assertEqual(self.verify(), 0)
        self.assertEqual(json.loads((self.dir / "evidence").read_text())["revision"], REV)

    def test_existing_build_uses_no_submit(self):
        self.mock("gcloud", f"""case "$1 $2 $3" in
'builds describe {ID}') cat "$FIXTURES/build" ;;
'artifacts docker images') echo {DIGEST} ;;
*) exit 70 ;; esac""")
        self.assertEqual(self.execute("build-staging-api.sh", self.dir / "receipt", ID), 0)

    def test_registry_mismatch(self):
        self.env["REGISTRY_DIGEST"] = "sha256:" + "c" * 64
        self.assertNotEqual(self.execute("build-staging-api.sh", self.dir / "output"), 0)
        self.assertFalse((self.dir / "output").exists())

    def test_wrong_worker(self):
        build = json.loads((self.dir / "build").read_text())
        build["serviceAccount"] = "another-staging-worker"
        self.write("build", build)
        self.assertNotEqual(self.execute("build-staging-api.sh", self.dir / "output"), 0)

    def test_revision_mismatch(self):
        revision = json.loads((self.dir / "revision").read_text())
        revision["status"]["imageDigest"] = "sha256:" + "c" * 64
        self.write("revision", revision)
        self.assertNotEqual(self.verify(), 0)

    def test_split_traffic(self):
        service = json.loads((self.dir / "service").read_text())
        service["status"]["traffic"][0]["percent"] = 50
        self.write("service", service)
        self.assertNotEqual(self.verify(), 0)

    def test_wrong_health_source(self):
        self.write("health", {"source": "c" * 40, "status": "ok"})
        self.assertNotEqual(self.verify(), 0)


if __name__ == "__main__":
    unittest.main()
