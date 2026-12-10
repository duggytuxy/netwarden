"""Describe the actual Plumber result and hash all evidence produced by this run."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


folder = Path(os.environ["PLUMBER_EVIDENCE_DIR"])
if sys.argv[1:] == ["--prepare-agent"]:
    raw_payload = (folder / "score-payload.json").read_bytes()
    payload = json.loads(raw_payload)
    sha = os.environ["GITHUB_SHA"]
    head = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD^{commit}"], text=True).strip()
    if not re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", sha) or sha != head:
        raise SystemExit("The checked-out commit does not match the GitHub workflow revision.")
    if (os.environ["GITHUB_REPOSITORY"] != "duggytuxy/netwarden"
            or payload.get("projectPath") != os.environ["GITHUB_REPOSITORY"]
            or os.environ["GITHUB_REF"] != "refs/heads/main" or payload.get("analyzeBranch") != "main"
            or payload.get("ci", {}).get("runId") != os.environ["GITHUB_RUN_ID"]
            or payload.get("ci", {}).get("runAttempt") != os.environ["GITHUB_RUN_ATTEMPT"]
            or payload.get("headCommitSha") != sha):
        raise SystemExit("The Plumber payload does not identify this trusted main-branch run.")
    (folder / "agent-payload.json").write_bytes(raw_payload)
    sys.exit(0)

report = json.loads((folder / "report.json").read_bytes())
score = report.get("plumberScore") or {}
grade = score.get("score")
points = score.get("finalPoints")
has_score = grade in ("A", "B", "C", "D", "E") and isinstance(points, (int, float))
verdict = f"{grade} ({points}/100)" if has_score else "Unavailable"
run = (f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/"
       f"{os.environ['GITHUB_RUN_ID']}/attempts/{os.environ['GITHUB_RUN_ATTEMPT']}")
lines = [
    "# NETwarden Plumber evidence", "",
    f"**Measured score** {verdict}", "",
    f"Commit `{os.environ['GITHUB_SHA']}`. [Workflow run]({run})", "",
    "The full analyzer output, findings, controls and collection limitations are in `report.json`. "
    "The pipeline inventory is in `pipeline.json` and `cyclonedx.json`. "
    "Machine-readable findings are in `findings.sarif`. "
    "The optional Agent export sends `agent-payload.json` with the full verified Git revision. "
    "Its HTTP status, acceptance or rejection and any diagnostic are in `agent-delivery.json`.", "",
    "## Controls", "",
    "| Control | Collection | Reported issues |", "| --- | --- | ---: |",
]
for key, result in sorted(report.items()):
    if not key.endswith("Result") or not isinstance(result, dict):
        continue
    state = "Skipped" if result.get("skipped") or result.get("enabled") is False else "Reported"
    issues = result.get("issues")
    count = len(issues) if isinstance(issues, list) else "See JSON"
    lines.append(f"| `{key}` | {state} | {count} |")

delivery_path = folder / "agent-delivery.json"
if delivery_path.exists():
    delivery = json.loads(delivery_path.read_bytes())
    outcome = "Accepted" if delivery["accepted"] else "Rejected"
    lines.extend(["", f"**Plumber Agent delivery** {outcome} (HTTP {delivery['httpStatus']})."])

lines.extend(["", "## Verify", "",
              "Find this commit and run attempt in the official duggytuxy/netwarden Plumber Score workflow. "
              "Compare the SHA-256 of SHA256SUMS with the evidence manifest digest in its GitHub job summary. "
              "Then run `sha256sum -c SHA256SUMS` from the extracted bundle, including the delivery receipt. "
              "The Plumber job log records the publication outcome and, when signing succeeds, the Rekor log index. "
              "Compare the hash of `score-payload.json` with that entry. "
              "[Plumber signed score verification](https://getplumber.io/docs/plumber-score/signed-push)", ""])
(folder / "report.md").write_text("\n".join(lines), encoding="utf-8")
with (folder / "SHA256SUMS").open("w", encoding="ascii") as checksums:
    for path in sorted(folder.iterdir()):
        if path.name != "SHA256SUMS":
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            print(f"{digest}  {path.name}", file=checksums)

for name in ("pipeline.json", "cyclonedx.json", "findings.sarif", "score-payload.json", "agent-payload.json"):
    json.loads((folder / name).read_bytes())
if not has_score:
    raise SystemExit("Plumber did not produce a measurable score. See report.json for collection details.")
