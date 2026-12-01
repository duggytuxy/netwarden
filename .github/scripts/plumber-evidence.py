"""Describe the actual Plumber result and hash all evidence produced by this run."""

import hashlib
import json
import os
from pathlib import Path


folder = Path("plumber-evidence")
report = json.loads((folder / "report.json").read_bytes())
score = report.get("plumberScore") or {}
grade = score.get("score")
points = score.get("finalPoints")
has_score = grade in ("A", "B", "C", "D", "E") and isinstance(points, (int, float))
verdict = f"{grade} ({points}/100)" if has_score else "Unavailable"
run = f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
lines = [
    "# NETwarden Plumber evidence", "",
    f"**Measured score** {verdict}", "",
    f"Commit `{os.environ['GITHUB_SHA']}`. [Workflow run]({run})", "",
    "The full analyzer output, findings, controls and collection limitations are in `report.json`. "
    "The pipeline inventory is in `pipeline.json` and `cyclonedx.json`. "
    "Machine-readable findings are in `findings.sarif`. "
    "The separate Agent invocation records `agent-report.json` and `agent-payload.json`.", "",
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

lines.extend(["", "## Verify", "",
              "Run `sha256sum -c SHA256SUMS` from the extracted bundle. "
              "The Plumber job log records the publication outcome and, when signing succeeds, the Rekor log index. "
              "Compare the hash of `score-payload.json` with that entry. "
              "[Plumber signed score verification](https://getplumber.io/docs/plumber-score/signed-push)", ""])
(folder / "report.md").write_text("\n".join(lines), encoding="utf-8")
with (folder / "SHA256SUMS").open("w", encoding="ascii") as checksums:
    for path in sorted(folder.iterdir()):
        if path.name != "SHA256SUMS":
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            print(f"{digest}  {path.name}", file=checksums)

for name in ("pipeline.json", "cyclonedx.json", "findings.sarif", "score-payload.json", "agent-report.json", "agent-payload.json"):
    json.loads((folder / name).read_bytes())
if not has_score:
    raise SystemExit("Plumber did not produce a measurable score. See report.json for collection details.")
