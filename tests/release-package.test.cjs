"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const project = path.resolve(__dirname, "..");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "netwarden-packaging-"));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const env = {...process.env};
  for (const key of ["GITHUB_SHA", "GITHUB_REF", "GITHUB_REF_TYPE", "GITHUB_REF_NAME"]) delete env[key];
  function write(name, bytes) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, bytes);
  }
  for (const name of ["scripts/package.py", ".github/scripts/verify-package.py", "extension/legacy-ad-rules.json", "LICENSE"]) {
    write(name, fs.readFileSync(path.join(project, name)));
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(project, "extension/manifest.json"), "utf8"));
  manifest.version = "1.2.3";
  write("extension/manifest.json", JSON.stringify(manifest));
  write("SECURITY.md", "## Supported versions\n[1.2.3](https://github.com/duggytuxy/netwarden/releases/tag/v1.2.3)\n");
  write("branding/watchcat/avatar.png", "artwork fixture");
  function run(program, args, expected = 0) {
    const result = spawnSync(program, args, {cwd: root, env, encoding: "utf8", timeout: 20000});
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stderr);
    return result;
  }
  run("git", ["init", "--quiet"]);
  run("git", ["add", "."]);
  run("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "commit", "--quiet", "-m", "Record packaging fixture"]);
  const python = (args, expected) => run("python3", args, expected);
  const build = (...args) => python(["scripts/package.py", ...args]);
  const verify = (args = [], expected = 0) => python([".github/scripts/verify-package.py", ...args], expected);
  return {root, manifest, write, python, build, verify};
}

test("complete ZIPs match their selected revision, including artwork and archive metadata", t => {
  const f = fixture(t);
  f.write("branding/watchcat/local-only.png", "untracked fixture");
  f.build();
  f.verify(["--tag", "v1.2.3"]);
  f.python(["-c", "import zipfile; assert 'local-only.png' not in zipfile.ZipFile('dist/netwarden-watchcat-kit.zip').namelist()"]);
  f.write("LICENSE", "Pending release edit");
  f.build();
  f.verify();
  assert.match(f.verify(["--tag", "v1.2.3"], 1).stderr, /trusted build/);
  f.build("--revision", "HEAD");
  f.verify(["--tag", "v1.2.3"]);
  f.python(["-c", "import zipfile\nwith zipfile.ZipFile('dist/netwarden-watchcat-kit.zip', 'a') as z: z.comment = b'fixture'"]);
  assert.match(f.verify(["--tag", "v1.2.3"], 1).stderr, /artwork|watchcat/);
});

test("release policy verifies every content script, browser settings and portable archive paths", t => {
  const f = fixture(t);
  function checkManifest(expected = 0) {
    f.write("extension/manifest.json", JSON.stringify(f.manifest));
    f.build();
    return f.verify([], expected);
  }
  f.manifest.content_scripts.push({matches: ["https://publisher.test/*"], js: ["content.js"]});
  checkManifest();
  f.manifest.content_scripts[1].matches = ["file:///*"];
  assert.match(checkManifest(1).stderr, /content script/);
  f.manifest.content_scripts.pop();
  f.manifest.chrome_settings_overrides = {};
  assert.match(checkManifest(1).stderr, /browser settings/);
  const load = "import sys; sys.path.insert(0, 'scripts'); from package import portable_names; ";
  f.python(["-c", load + "portable_names(['icons/a.png', 'icons/b.png'])"]);
  for (const names of [["a/F", "A/G"], ["folder", "folder/x"], ["CON.txt"], ["a."]]) {
    assert.match(f.python(["-c", load + "portable_names(" + JSON.stringify(names) + ")"], 1).stderr, /filename/);
  }
});
