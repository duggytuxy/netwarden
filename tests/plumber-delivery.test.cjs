"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const script = path.join(__dirname, "../.github/scripts/plumber-delivery.py");
const sha = "0123456789abcdef".repeat(4);
const ref = "refs/heads/main";

for (const [label, status, transfer, response, accepted] of [
  ["accepted delivery", 202, 0, {}, true],
  ["refused ref", 400, 0, {error: "ref_refused"}, false],
  ["missing commit diagnostic", 400, 0, {detail: "The report names no commit SHA"}, false],
  ["40-character diagnostic", 400, 0, {message: "Expected a SHA of 40 hex characters"}, false],
  ["interrupted transfer", 202, 18, {}, false]
]) {
  test(`Plumber delivery records and enforces the result for ${label}`, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "netwarden-plumber-"));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    fs.writeFileSync(path.join(dir, "agent-payload.json"), JSON.stringify({headCommitSha: sha}));
    const body = path.join(dir, "response.json");
    fs.writeFileSync(body, JSON.stringify(response));
    const result = spawnSync("python3", [script, String(status), body, String(transfer)], {
      env: {...process.env, PLUMBER_EVIDENCE_DIR: dir, GITHUB_SHA: sha, GITHUB_REF: ref, GITHUB_EVENT_NAME: "push"},
      encoding: "utf8"
    });
    assert.ifError(result.error);
    const receipt = JSON.parse(fs.readFileSync(path.join(dir, "agent-delivery.json"), "utf8"));
    const diagnostic = transfer ? {error: "transport_error"} : response;
    assert.deepEqual(receipt, {httpStatus: status, commit: sha, ref, accepted, ...diagnostic});
    assert.equal(result.status, accepted ? 0 : 1, result.stdout + result.stderr);
  });
}
