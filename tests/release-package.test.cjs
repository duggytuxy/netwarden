"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const project = path.resolve(__dirname, "..");

test("the release documentation and installation examples match the extension manifest", () => {
  const read = file => fs.readFileSync(path.join(project, file), "utf8");
  const {version} = JSON.parse(read("extension/manifest.json"));
  const packages = [".zip", ".crx", "-firefox.zip"].map(suffix => "netwarden-" + version + suffix);
  for (const file of ["README.md", "CONTRIBUTING.md", "docs/development.md", "docs/verify-releases.md"]) {
    const text = read(file);
    for (const name of packages) assert.ok(text.includes(name), file + " should reference " + name);
  }
  for (const file of ["docs/user-guide.md", ".github/ISSUE_TEMPLATE/bug_report.yml"]) {
    assert.ok(read(file).includes("NETwarden " + version), file + " should reference NETwarden " + version);
  }
  assert.ok(read("README.md").includes('"external_version": "' + version + '"'));
  assert.ok(read("PRIVACY.md").includes("through " + version + " for Chrome"));
  assert.ok(read("PRIVACY.md").includes("through " + version + " for desktop Firefox"));
});

function fixture(t, {firefox = false, mainWorld = false, ladybird = false} = {}) {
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
  if (firefox) {
    if (mainWorld) manifest.content_scripts.push({world: "MAIN", matches: ["https://publisher.test/*"], js: ["player.js"]});
    for (const name of ["firefox-api.js", "firefox-storage.js", "firefox-update.js"]) write("firefox/" + name, "// Firefox fixture\n");
    write("firefox/browser-api.js", "// Firefox adapter fixture\n");
    write("extension/browser-api.js", "// Chromium adapter fixture\n");
    for (const name of ["first.js", "second.js", "player.js"]) write("extension/" + name, "// Module fixture\n");
    write("extension/background.js", 'if (typeof importScripts === "function") {\n  importScripts("browser-api.js", "second.js", "first.js");\n}\n');
    for (const page of ["options.html", "popup.html", "warning.html"]) {
      write("extension/" + page, '<head>\n  <script defer src="first.js"></script>\n</head>\n');
    }
  }
  if (ladybird) {
    write("ladybird/ladybird-dnr.js", "// Local engine fixture\n");
    write("extension/background.js", 'importScripts("browser-api.js", "auto-blocks.js", "warning-broker.js");\n' +
      "const dnr = chrome.declarativeNetRequest;\n" +
      "async function handle(message, source) {\n  let current;\n  try {\n    current = await load();\n" +
      '  } catch (error) {\n    const read = message.type === "getSettings";\n    throw error;\n  }\n}\n');
    write("extension/auto-blocks.js", "void chrome.declarativeNetRequest;\n");
    write("extension/warning-broker.js", "void chrome.declarativeNetRequest;\n".repeat(4));
  }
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

test("the Ladybird engine is isolated and requires an explicit, complete binding", t => {
  const f = fixture(t, {firefox: true, ladybird: true});
  const archive = "dist/netwarden-1.2.3-ladybird.zip";
  f.write("ladybird/untracked.js", "throw Error('unexpected');");
  f.build("--ladybird", "--revision", "HEAD");
  f.verify(["--ladybird"]);
  f.python(["-c", `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    m = json.loads(z.read('manifest.json'))
    assert m['browser_specific_settings'] == {'gecko': {'id': 'netwarden-ladybird@data-shield.eu'}}
    assert 'webRequestBlocking' in m['permissions'] and 'declarativeNetRequest' not in m['permissions']
    assert 'declarative_net_request' not in m
    assert m['background']['scripts'][-2:] == ['ladybird-dnr.js', 'background.js']
    assert 'firefox-update.js' not in z.namelist() and 'untracked.js' not in z.namelist()
    assert all('ladybird-dnr.js' not in group.get('js', []) for group in m['content_scripts'])
    assert z.read('warning-broker.js').count(b'globalThis.NetwardenLadybird.dnr') == 4
    assert z.read('background.js').count(b'NetwardenLadybird.documentPolicy') == 1
`, archive]);
  for (const script of ["scripts/package.py", ".github/scripts/verify-package.py"]) {
    f.python([script, "--ladybird", "--firefox"], 2);
  }
  for (const suffix of ["", "-firefox"]) {
    f.build(...(suffix ? ["--firefox"] : []));
    f.python(["-c", `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert 'ladybird-dnr.js' not in z.namelist()
    assert 'webRequestBlocking' not in json.loads(z.read('manifest.json'))['permissions']
`, "dist/netwarden-1.2.3" + suffix + ".zip"]);
  }
  f.python(["-c", "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'a') as z: z.comment = b'changed'", archive]);
  assert.match(f.verify(["--ladybird"], 1).stderr, /trusted build/);
  const buildFailure = () => f.python(["scripts/package.py", "--ladybird"], 1).stderr;
  const source = fs.readFileSync(path.join(f.root, "extension/background.js"), "utf8");
  f.write("extension/background.js", source.replace("getSettings", "changed"));
  assert.match(buildFailure(), /document recovery binding/);
  f.write("extension/background.js", source);
  f.write("extension/auto-blocks.js", "// Removed binding\n");
  assert.match(buildFailure(), /network binding/);
  f.write("extension/background.js", 'importScripts("browser-api.js");\n');
  assert.match(buildFailure(), /network modules/);
});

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

test("Firefox packages preserve script order, content isolation and supported network rule types", t => {
  // The converter must never put the isolated adapter in a page-world script, even in a rejected build.
  const f = fixture(t, {firefox: true, mainWorld: true});
  const archive = "dist/netwarden-1.2.3-firefox.zip";
  const read = (file, zip = archive) => f.python(["-c",
    "import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))", zip, file]).stdout;
  f.build("--firefox", "--revision", "HEAD");
  assert.deepEqual(fs.readdirSync(path.join(f.root, "dist")), [path.basename(archive)]);
  const manifest = JSON.parse(read("manifest.json"));
  const api = "firefox-api.js", storage = "firefox-storage.js";
  assert.deepEqual(manifest.background, {scripts: [api, storage, "browser-api.js", "second.js", "first.js", "background.js", "firefox-update.js"]});
  assert.equal(read("browser-api.js"), "// Firefox adapter fixture\n");
  assert.equal(manifest.minimum_chrome_version, undefined);
  assert.equal(manifest.browser_specific_settings.gecko.id, "netwarden@data-shield.eu");
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, "153.0");
  assert.deepEqual(manifest.browser_specific_settings.gecko_android, {strict_min_version: "153.0"});
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions,
    {required: ["none"], optional: ["authenticationInfo"]});
  assert.deepEqual(manifest.permissions, f.manifest.permissions);
  assert.deepEqual(manifest.host_permissions, f.manifest.host_permissions);
  assert.deepEqual(manifest.content_scripts[0].js, [api, ...f.manifest.content_scripts[0].js]);
  assert.deepEqual(manifest.content_scripts[1], f.manifest.content_scripts[1]);
  assert.ok(manifest.content_scripts.every(group => !group.js.includes(storage) && !group.js.includes("firefox-update.js")));
  assert.match(f.verify(["--firefox"], 1).stderr, /isolated world/);
  for (const page of ["options.html", "popup.html", "warning.html"]) {
    const scripts = [...read(page).matchAll(/<script defer src="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(scripts, page === "warning.html" ? [api, "first.js"] : [api, storage, "first.js"]);
  }
  const rules = JSON.parse(read("legacy-ad-rules.json"));
  const types = rules.find(rule => rule.id === 50).condition.resourceTypes;
  assert.ok(types.includes("imageset") && types.includes("beacon") && types.includes("web_manifest"));
  assert.ok(!types.includes("webtransport") && !types.includes("webbundle"));

  const first = fs.readFileSync(path.join(f.root, archive));
  f.write("firefox/" + storage, "// Pending Firefox changes\n");
  f.build("--firefox", "--revision", "HEAD");
  assert.deepEqual(fs.readFileSync(path.join(f.root, archive)), first);
  f.build("--firefox");
  assert.equal(read(storage), "// Pending Firefox changes\n");
  f.build();
  assert.equal(read("browser-api.js", "dist/netwarden-1.2.3.zip"), "// Chromium adapter fixture\n");
  assert.deepEqual(JSON.parse(read("manifest.json", "dist/netwarden-1.2.3.zip")), f.manifest);
  f.python(["-c", "import zipfile; assert {'firefox-api.js', 'firefox-update.js'}.isdisjoint(zipfile.ZipFile('dist/netwarden-1.2.3.zip').namelist())"]);
});

test("Firefox verification rejects the Chromium load event even in an unused script", t => {
  const f = fixture(t, {firefox: true});
  const api = "chrome.runtime.onExtensionLoaded.addListener(listener);";
  f.write("extension/browser-api.js", api);
  f.build();
  f.verify();
  f.build("--firefox");
  f.verify(["--firefox"]);
  for (const file of ["extension/first.js", "extension/player.js", "firefox/browser-api.js"]) {
    const original = fs.readFileSync(path.join(f.root, file));
    f.write(file, api);
    f.build("--firefox");
    assert.match(f.verify(["--firefox"], 1).stderr, /Chromium-only load event in Firefox script/);
    f.write(file, original);
  }
});

test("Chromium packages join only reviewed local scripts and keep the Firefox loader", t => {
  const f = fixture(t, {firefox: true});
  const read = zip => f.python(["-c", "import sys, zipfile; sys.stdout.buffer.write(" +
    "zipfile.ZipFile(sys.argv[1]).read('background.js'))", zip]).stdout;
  const marker = "// Inline local worker dependencies in the Chromium package.";
  const loader = '"use strict";\n\n' + marker + '\nif (typeof importScripts === "function") {\n' +
    '  importScripts("second.js", "first.js");\n}\nrun();\n';
  f.write("extension/background.js", loader);
  f.write("extension/second.js", "// Second");
  f.write("extension/first.js", "(function() {})()");
  f.build();
  f.verify();
  assert.equal(read("dist/netwarden-1.2.3.zip"), '"use strict";\n\n// second.js\n// Second\n;\n' +
    "// first.js\n(function() {})()\n;\n\nrun();\n");
  f.build("--firefox");
  f.verify(["--firefox"]);
  assert.equal(read("dist/netwarden-1.2.3-firefox.zip"), loader);
  for (const name of ["second.js", "../policy.js", "background.js", "https://other.test/x.js", "absent.js"]) {
    f.write("extension/background.js", loader.replace("first.js", name));
    assert.match(f.python(["scripts/package.py"], 1).stderr, /distinct tracked local worker scripts/);
  }
});

test("Firefox verification checks the selected revision and every ZIP byte without a Chromium build", t => {
  const f = fixture(t, {firefox: true});
  const tagged = ["--firefox", "--tag", "v1.2.3"];
  f.build("--firefox", "--revision", "HEAD");
  f.verify(tagged);
  f.write("firefox/firefox-storage.js", "// Pending Firefox changes\n");
  f.build("--firefox");
  f.verify(["--firefox"]);
  assert.match(f.verify(tagged, 1).stderr, /trusted build/);
  f.python(["-c", "import zipfile\nwith zipfile.ZipFile('dist/netwarden-1.2.3-firefox.zip', 'a') as z: z.comment = b'fixture'"]);
  assert.match(f.verify(["--firefox"], 1).stderr, /trusted build/);
});

test("release verification restricts capabilities, external access and extension page policy", t => {
  const f = fixture(t);
  const {permissions, host_permissions: hosts, content_security_policy: policy} = f.manifest;
  for (const [change, reason] of [
    [{permissions: [...permissions, "history"]}, /required permissions/],
    [{permissions: permissions.slice(1)}, /required permissions/],
    [{permissions: [...permissions.slice(1), permissions[1]]}, /required permissions/],
    [{host_permissions: [...hosts, "file:///*"]}, /required host_permissions/],
    [{optional_permissions: ["storage"]}, /optional_permissions/],
    [{optional_host_permissions: hosts}, /optional_host_permissions/],
    [{externally_connectable: {matches: ["https://publisher.test/*"]}}, /externally_connectable/],
    [{web_accessible_resources: [{resources: ["*.js"], matches: hosts}]}, /web_accessible_resources/],
    [{content_security_policy: {extension_pages: policy.extension_pages.replace("connect-src https:", "connect-src *")}},
      /content security policy/]
  ]) {
    f.write("extension/manifest.json", JSON.stringify({...f.manifest, ...change}));
    assert.match(f.verify([], 1).stderr, reason);
  }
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
