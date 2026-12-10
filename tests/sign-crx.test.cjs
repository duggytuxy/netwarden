"use strict";

const assert = require("node:assert/strict");
const {execFileSync, spawnSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const linuxOnly = {skip: process.platform !== "linux"};

function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "netwarden-sign-test-"));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const script = path.join(root, "scripts", "sign_crx.py");
  fs.mkdirSync(path.dirname(script));
  fs.copyFileSync(path.join(__dirname, "../scripts/sign_crx.py"), script);
  fs.copyFileSync(path.join(__dirname, "../scripts/package.py"), path.join(root, "scripts", "package.py"));
  fs.mkdirSync(path.join(root, "extension"));
  fs.writeFileSync(path.join(root, "extension", "manifest.json"),
    JSON.stringify({manifest_version: 3, name: "Signing fixture", version: "1.0"}));
  const license = path.join(root, "LICENSE");
  fs.writeFileSync(license, "Fixture license\n");
  execFileSync("git", ["init", "--quiet"], {cwd: root});
  execFileSync("git", ["add", "--", "extension", "LICENSE"], {cwd: root});
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "commit", "--quiet", "-m", "Record signing inputs"], {cwd: root});
  const dist = path.join(root, "dist");
  fs.mkdirSync(dist, {mode: 0o700});
  const published = path.join(dist, "netwarden-1.0.crx");
  fs.writeFileSync(published, "Previous artifact\n");

  const chromium = path.join(root, "chromium");
  const calls = path.join(root, "chromium-arguments");
  fs.writeFileSync(chromium, '#!/bin/sh\nprintf "%s\\n" "$@" > "$CHROMIUM_CALLS"\nexit 1\n', {mode: 0o700});
  function sign() {
    const result = spawnSync("python3", [script, "--init-key"], {
      cwd: root,
      env: {...process.env, CHROMIUM: chromium, CHROMIUM_CALLS: calls},
      encoding: "utf8",
      timeout: 30000
    });
    assert.ifError(result.error);
    return result;
  }
  return {root, license, dist, calls, published, sign};
}

function assertRejectedBeforePacking(fixture, diagnostic) {
  const result = fixture.sign();
  assert.equal(result.status, 1, result.stderr);
  assert.equal(fs.existsSync(fixture.calls), false, "Chromium must not be invoked");
  assert.match(result.stderr, diagnostic);
  assert.equal(fs.readFileSync(fixture.published, "utf8"), "Previous artifact\n");
}

test("the CRX signer rejects a symlinked root LICENSE before packing", linuxOnly, t => {
  const fixture = createFixture(t);
  const sample = path.join(fixture.root, "sample.txt");
  fs.renameSync(fixture.license, sample);
  fs.symlinkSync(sample, fixture.license);
  assertRejectedBeforePacking(fixture, /license/i);
});

for (const [label, mode] of [["its group", 0o770], ["other users", 0o707]]) {
  test(`the CRX signer refuses an output directory writable by ${label} before packing`, linuxOnly, t => {
    const fixture = createFixture(t);
    fs.chmodSync(fixture.dist, mode);
    assertRejectedBeforePacking(fixture, /output directory|dist/i);
  });
}

test("the CRX signer keeps Chromium staging and its profile outside the release output", linuxOnly, t => {
  const fixture = createFixture(t);
  const result = fixture.sign();
  assert.equal(fs.existsSync(fixture.calls), true, result.stderr);
  const args = fs.readFileSync(fixture.calls, "utf8").trimEnd().split("\n");
  for (const prefix of ["--pack-extension=", "--user-data-dir="]) {
    const option = args.find(arg => arg.startsWith(prefix));
    assert.ok(option, `Missing ${prefix} argument`);
    const relative = path.relative(fixture.dist, option.slice(prefix.length));
    assert.equal(relative.split(path.sep)[0], "..", `${prefix} points inside dist`);
  }
  assert.equal(fs.readFileSync(fixture.published, "utf8"), "Previous artifact\n");
});


test("the release signer requires tracked inputs and an exact revision", linuxOnly, t => {
  const extra = createFixture(t);
  fs.writeFileSync(path.join(extra.root, "extension", "draft.txt"), "Local note");
  assertRejectedBeforePacking(extra, /untracked/i);
  const changed = createFixture(t);
  fs.writeFileSync(changed.license, "Edited fixture license");
  assertRejectedBeforePacking(changed, /differs from HEAD/);
});
