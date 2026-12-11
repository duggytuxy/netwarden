"""Record the outcome of the Plumber Agent export for this revision."""

import json
import os
from pathlib import Path
import re
import sys


folder = Path(os.environ["PLUMBER_EVIDENCE_DIR"])
status = int(sys.argv[1])
transfer = int(sys.argv[3])
sha = os.environ["GITHUB_SHA"]
payload = json.loads((folder / "agent-payload.json").read_bytes())
if payload.get("headCommitSha") != sha:
    raise SystemExit("The Agent payload does not match the workflow commit.")

receipt = {"httpStatus": status, "commit": sha, "ref": os.environ["GITHUB_REF"],
           "accepted": transfer == 0 and 200 <= status < 300}
if transfer:
    receipt["error"] = "response_too_large" if transfer == 63 else "transport_error"
elif not receipt["accepted"]:
    with Path(sys.argv[2]).open("rb") as stream:
        body = stream.read(8192)
    try:
        reply = json.loads(body)
    except (ValueError, UnicodeError):
        reply = {}
    if isinstance(reply, dict):
        for field in ("error", "detail", "message", "reason"):
            value = reply.get(field)
            if isinstance(value, str):
                # The public bundle contains only bounded, human-readable
                # diagnostics. Never copy a response body or credentials to it.
                value = re.sub(r"(?i)(?:bearer|token|password|secret|authorization)\s*[:= ]\s*\S+",
                               "[redacted]", value)
                value = re.sub(r"\S{32,}|https?://\S+|\S+@\S+", "[redacted]", value)
                receipt[field] = " ".join(value.split())[:220]

(folder / "agent-delivery.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
if receipt["accepted"]:
    print(f"Plumber Agent accepted the release revision (HTTP {status}).")
else:
    print("Agent response:", json.dumps({k: receipt.get(k) for k in ("httpStatus", "error", "detail", "message", "reason")}))
    raise SystemExit("Plumber Agent rejected the export. See agent-delivery.json.")
