"""Reproduce legacy failures and a fixture-only control without changing server files."""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main() -> None:
    node = os.environ.get("M1_NODE", "node")
    version = subprocess.check_output([node, "--version"], text=True).strip()
    if not version.startswith("v22."):
        raise SystemExit("Set M1_NODE to a Node 22 executable")
    env = {
        "PATH": os.environ["PATH"],
        "NODE_ENV": "test",
        "JWT_SECRET": "m1-synthetic-only",
        "DATABASE_URL": "postgresql://fixture:fixture@127.0.0.1:1/unreachable",
    }
    loader = str(ROOT / "server/node_modules/tsx/dist/loader.mjs")
    source = ROOT / "server/tests/feeSecurity.test.ts"
    results = {}
    with tempfile.TemporaryDirectory(prefix="mathlogs-m1-legacy-") as temp:
        control = Path(temp) / "fee-control.test.ts"
        body = source.read_text().replace("'../src/", f"'{ROOT}/server/src/")
        assert body.count("            batchId,\n") == 1
        control.write_text(
            body.replace(
                "            batchId,\n",
                "            batchId,\n            feeDecision: 'LEGACY',\n",
            )
        )
        for name, args in {
            "feeOriginal": ["--test", str(source)],
            "feeFixtureControl": ["--test", str(control)],
            "geminiExisting": ["--test", str(ROOT / "server/tests/geminiCompatibility.test.ts")],
            "receiptOffline": [str(ROOT / "backend/scripts/receipt_fixture.cjs")],
        }.items():
            run = subprocess.run(
                [node, "--import", loader, *args],
                cwd=temp,
                env=env,
                text=True,
                capture_output=True,
                timeout=120,
            )
            output = run.stdout + run.stderr
            results[name] = {
                "exitCode": run.returncode,
                "passed": re.findall(r"# pass (\d+)", output),
                "failed": re.findall(r"# fail (\d+)", output),
                "output": output,
            }
    print(json.dumps({"node": version, "results": results}, indent=2))
    assert results["feeOriginal"]["passed"] == ["7"]
    assert results["feeOriginal"]["failed"] == ["2"]
    assert results["feeFixtureControl"]["passed"] == ["9"]
    assert all(
        results[name]["exitCode"] == 0
        for name in ("feeFixtureControl", "geminiExisting", "receiptOffline")
    )


if __name__ == "__main__":
    main()
