import { checkReceipts, recordReceipt } from "./helpers/fixture-receipts.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium, until } from "./helpers/chromium.mjs";
import { withToolbar } from "./helpers/toolbar-reload.mjs";
import { inspectPackage, registerPackage } from "./helpers/packed-profile.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(join(root, "extension/manifest.json"), "utf8"));
const previousInput = process.env.NETWARDEN_PREVIOUS_CRX || join(root, "dist/netwarden-0.2.14.crx");
const currentInput = process.env.NETWARDEN_CRX || join(root, "dist/netwarden-" + manifest.version + ".crx");

function verifySignature(file, directory) {
  const result = spawnSync(process.env.CHROMIUM || "chromium-browser",
    ["--headless=new", "--no-first-run", "--disable-background-networking", "--user-data-dir=" + directory,
      "--validate-crx=" + file], {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000});
  assert.ifError(result.error);
  assert.equal(result.status, 0, "Chromium failed to validate the CRX");
  assert.ok([result.stdout, result.stderr].some(text => text.split(/\r?\n/).includes("ValidateCrx Success")),
    "Chromium rejected the CRX signature");
}

function packageJson(file, name) {
  const contents = execFileSync("python3", ["-c",
    `import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    entry = archive.getinfo(sys.argv[2])
    if entry.file_size > 64 * 1024:
        raise ValueError("Unexpected JSON entry size")
    with archive.open(entry) as stream:
        raw = stream.read(64 * 1024 + 1)
    if len(raw) != entry.file_size:
        raise ValueError("Invalid JSON entry size")
    sys.stdout.buffer.write(raw)`,
    file, name], {encoding: "utf8"});
  return JSON.parse(contents);
}

async function workerVersion(browser, extensionUrl) {
  const {targetInfos} = await browser.send("Target.getTargets");
  const target = targetInfos.find(item => item.type === "service_worker" && item.url === extensionUrl + "/background.js");
  if (!target) return;
  const {sessionId} = await browser.send("Target.attachToTarget", {targetId: target.targetId, flatten: true});
  try {
    const {result} = await browser.send("Runtime.evaluate", {expression: "chrome.runtime.getManifest().version"}, sessionId);
    return result.value;
  } finally {
    await browser.send("Target.detachFromTarget", {sessionId}).catch(() => {});
  }
}

test("a signed Chromium update preserves filter modes, configured protection, imported sources and original cache expiry", {timeout: 180000}, async t => {
  const temp = await mkdtemp(join(tmpdir(), "netwarden-update-"));
  t.after(() => rm(temp, {recursive: true, force: true, maxRetries: 3, retryDelay: 100}));
  const previousFile = join(temp, "previous.crx"), currentFile = join(temp, "current.crx");
  const previousId = await inspectPackage(previousInput, previousFile);
  const currentId = await inspectPackage(currentInput, currentFile);
  assert.equal(currentId, previousId, "The candidate must use the previous package identity");
  for (const file of [previousFile, currentFile]) verifySignature(file, join(temp, "validation"));
  const profile = join(temp, "profile");
  const previous = packageJson(previousFile, "manifest.json").version;
  const current = packageJson(currentFile, "manifest.json").version;
  assert.ok(current.localeCompare(previous, "en", {numeric: true}) > 0, "The update must have a newer version");
  const rules = [
    {name: "first.txt", text: "deny-feed.test\n@@||safe.deny-feed.test^\nhttp://path-feed.test/block?i=1"},
    {name: "second.txt", text: "second-feed.test\n@@||safe.second-feed.test^\nhttp://path-feed.test/Second"}
  ];
  const settings = {enabled: true, mode: "listed", language: "it", theme: "dark",
    allowlist: ["allow.deny-feed.test", "login.manual.test"], blocklist: ["manual.test", "deny.login.manual.test"],
    blockResources: true, blockDeceptive: false, webmailPrompt: false, cosmeticFiltering: false};
  if (previous.localeCompare("0.1.10", "en", {numeric: true}) >= 0) {
    settings.blockUnsafePasswords = true;
    settings.blockWebSockets = true;
  }
  if (previous.localeCompare("0.1.13", "en", {numeric: true}) >= 0) settings.restrictBaseUri = true;
  if (previous.localeCompare("0.1.20", "en", {numeric: true}) >= 0) settings.pausedSites = ["pause-update.test"];
  if (previous.localeCompare("0.1.21", "en", {numeric: true}) >= 0) {
    Object.assign(settings, {protectDomains: true, protectedDomains: ["bank.test"], guardPasswordDestination: true,
      restrictScriptSources: true, scriptProfiles: ["app-update.test cdn-update.test"]});
  }
  if (previous.localeCompare("0.2.14", "en", {numeric: true}) >= 0) {
    Object.assign(settings, {restrictOutbound: true, outboundProfiles: ["accounts.test api.accounts.test"]});
  }
  const sites = {enhanced: "enhanced-update.test", essential: "essential-update.test",
    pause: "pause-update.test", balanced: "balanced-update.test"};
  const hosts = [...Object.values(sites), "update-page.test", "deny-feed.test", "safe.deny-feed.test", "allow.deny-feed.test",
    "second-feed.test", "safe.second-feed.test", "manual.test", "path-feed.test", "ads.doubleclick.net"];
  const hits = [];
  const expectedHits = new Map();
  t.after(() => checkReceipts(hits));
  // Pin only this disposable loopback certificate in the temporary browser.
  const keyFile = join(temp, "fixture.key"), certFile = join(temp, "fixture.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-keyout", keyFile, "-out", certFile], {stdio: "ignore", timeout: 15000});
  const cert = await readFile(certFile);
  const der = new X509Certificate(cert).publicKey.export({type: "spki", format: "der"});
  const spki = createHash("sha256").update(der).digest("base64");
  const secure = createHttpsServer({cert, key: await readFile(keyFile)}, (request, response) => {
    recordReceipt(hits, "https://" + request.headers.host + request.url);
    response.writeHead(200, {"content-type": "application/javascript", "cache-control": "no-store"});
    response.end("/* Local update fixture */");
  });
  let browser;
  const server = createServer((request, response) => {
    recordReceipt(hits, "http://" + request.headers.host + request.url);
    response.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
    if (request.url === "/site-levels") {
      response.end('<!doctype html><a id="article" href="/news">Article</a>' +
        '<div id="common" data-ad-slot="simple"></div><div id="extra" data-ad-unit-id="unit" data-ad-size="300x250"></div>');
      return;
    }
    response.end("<!doctype html><title>Local signed update fixture</title><p>Ready</p>");
  });
  async function open(url) {
    const {targetId} = await browser.send("Target.createTarget", {url});
    return browser.page(targetId);
  }
  async function launch(profile, file, version, updating = false, beforeAttach) {
    const id = await registerPackage(profile, file, version);
    const origin = "chrome-extension://" + id;
    const maps = hosts.map(host => "MAP " + host + " 127.0.0.1:" + server.address().port);
    maps.push("MAP connect.facebook.net 127.0.0.1:" + secure.address().port);
    const start = () => launchChromium(["--headless=new", "--remote-debugging-pipe", "--no-first-run",
      "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--no-proxy-server", "--user-data-dir=" + profile, "--ignore-certificate-errors-spki-list=" + spki,
      "--host-resolver-rules=" + [...maps, "MAP * ~NOTFOUND"].join(","), "about:blank"]);
    browser = start();
    if (updating) {
      // The Linux provider can stage an update while the old worker is awake.
      // Let Chrome register it without attaching a debugger to that worker.
      const status = await until("accepted signed update " + version, async () => {
        const prefs = JSON.parse(await readFile(join(profile, "Default/Preferences"), "utf8"));
        const installed = prefs.extensions?.settings?.[id];
        if (installed?.manifest?.version === version) return "active";
        return installed?.idle_install_info?.manifest?.version === version && "pending";
      }, 40000);
      if (status === "pending") {
        await browser.close();
        browser = start();
      }
      if (beforeAttach) {
        await until("active signed package before network probes", async () => {
          const prefs = JSON.parse(await readFile(join(profile, "Default/Preferences"), "utf8"));
          return prefs.extensions?.settings?.[id]?.manifest?.version === version;
        }, 40000);
        await beforeAttach();
      }
    }
    await until("signed worker version " + version, async () => (await workerVersion(browser, origin)) === version, 40000);
    const options = await open(origin + "/options.html");
    await until("signed options page", () => options.evaluate("!!globalThis.chrome?.runtime?.id"));
    assert.deepEqual(await options.evaluate("chrome.management.getSelf().then(i=>[i.installType,i.version])"), ["sideload", version]);
    const page = await open("http://update-page.test/");
    await until("local update fixture", () => page.evaluate("document.title === 'Local signed update fixture'"));
    const send = async message => {
      const result = await options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(message) + ")");
      assert.equal(result?.ok, true, result?.error);
      return result;
    };
    return {id, origin, page, options, send};
  }
  async function closeProfile(instance) {
    await instance.page.close();
    await instance.options.close();
    await browser.close();
    browser = undefined;
  }
  async function fetchFrom(page, url, shouldLoad) {
    const before = hits.filter(hit => hit === url).length;
    const result = await page.evaluate("fetch(" + JSON.stringify(url) +
      ",{mode:'no-cors',cache:'no-store'}).then(()=>true,()=>false)");
    assert.equal(result, shouldLoad, url);
    assert.equal(hits.filter(hit => hit === url).length - before, Number(shouldLoad), url);
  }
  // Keep the worker detached. A network error alone is not evidence that DNR blocked a request.
  async function probeSites(stage) {
    await Promise.all(["balanced", "pause"].map(async level => {
      const tab = await open("about:blank");
      const site = "http://" + sites[level] + "/site-levels";
      const endpoints = [
        ["https://connect.facebook.net/fr_FR/fbevents.js", level === "pause"],
        ["https://connect.facebook.net/fr_FR/sdk.js", true],
        ["http://manual.test/blocked", false],
        ["http://update-page.test/editorial", true]
      ].map(([path, allowed]) => [path + "?stage=" + stage + "&level=" + level, allowed]);
      const urls = endpoints.map(([url]) => url);
      const requests = new Map(), failures = new Map();
      const offRequest = tab.on("Network.requestWillBeSent", ({requestId, request}) => {
        if (urls.includes(request.url)) requests.set(requestId, request.url);
      });
      const offFailure = tab.on("Network.loadingFailed", ({requestId, errorText}) => {
        if (requests.has(requestId)) failures.set(requests.get(requestId), errorText);
      });
      try {
        await tab.call("Network.enable");
        await tab.call("Page.navigate", {url: site});
        await until("network fixture on " + level, () => tab.evaluate(
          "location.href === " + JSON.stringify(site) + " && !!document.querySelector('#article')"));
        const observed = await tab.evaluate(`Promise.all(${JSON.stringify(urls)}.map(url =>
          fetch(url, {mode: "no-cors", credentials: "omit", cache: "no-store",
            signal: AbortSignal.timeout(4000)}).then(() => "loaded", error => error.name)))`);
        for (const [i, [url, allowed]] of endpoints.entries()) {
          const receipts = hits.filter(hit => hit === url).length;
          assert.equal(observed[i], allowed ? "loaded" : "TypeError",
            url + " (" + (failures.get(url) || "no refusal") + ", receipts " + receipts + ")");
          if (!allowed) await until("browser refusal for " + url, () => failures.has(url));
          assert.equal(failures.get(url), allowed ? undefined : "net::ERR_BLOCKED_BY_CLIENT", url);
          assert.equal(receipts, Number(allowed), url);
          expectedHits.set(url, Number(allowed));
        }
      } finally {
        offFailure();
        offRequest();
        await tab.close();
      }
    }));
  }
  try {
    secure.listen(0, "127.0.0.1");
    await once(secure, "listening");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const old = await launch(profile, previousFile, previous);
    const {settings: saved} = await old.send({type: "updateSettings", patch: settings});
    assert.deepEqual(saved, settings);
    for (const list of rules) await old.send({type: "importList", ...list});
    const {lists: initial} = await old.send({type: "getLists"});
    assert.deepEqual(initial, rules.map(({name}) => ({name, blocked: 1, exceptions: 1, urls: 1, skipped: 0})));
    const categories = previous.localeCompare("0.2.0", "en", {numeric: true}) >= 0;
    if (categories) {
      const url = await old.options.evaluate("NetwardenListSources.categories.gambling");
      await old.send({type: "importList", name: "Games", text: "policy.test", source: {type: "https", url, category: "gambling"}});
      await old.send({type: "importList", name: "Manual", text: "manual-feed.test",
        source: {type: "https", url: "https://hole.cert.pl/domains/v2/domains.txt"}});
    }
    const {lists, refresh} = await old.send({type: "getLists"});
    const observations = [
      ["http://deny-feed.test/first", "deny-feed.test", "imported"],
      ["http://path-feed.test/block?i=1", "path-feed.test", "imported"],
      ["http://ads.doubleclick.net/first", "ads.doubleclick.net", "ad"]
    ];
    for (const [url] of observations) await fetchFrom(old.page, url, false);
    const recorded = await until("all three original cache entries", async () => {
      const {entries} = await old.send({type: "getAutoBlocks"});
      return entries.length === 3 && entries;
    });
    for (const [,host,kind] of observations) {
      const entry = recorded.find(row => row.host === host);
      assert.equal(entry?.kind, kind);
      assert.ok(entry.expiresAt > Date.now());
    }
    await closeProfile(old);

    const updated = await launch(profile, currentFile, current, true);
    assert.equal(updated.id, old.id);
    assert.deepEqual((await updated.send({type: "getSettings"})).settings, {
      blockUnsafePasswords: false, blockWebSockets: false, restrictBaseUri: false,
      protectDomains: false, protectedDomains: [], guardPasswordDestination: false,
      restrictScriptSources: false, scriptProfiles: [], pausedSites: [], restrictOutbound: false, outboundProfiles: [], ...saved
    });
    // The catalog can be unchanged while the native conversion rule needs
    // replacement. Inspect the active backend before changing any setting.
    const backend = await updated.options.evaluate(`(async () => {
      const dnr = chrome.declarativeNetRequest;
      const rulesetId = "legacy_ad_routes";
      if ((await dnr.getEnabledRulesets()).includes(rulesetId)) {
        return (await dnr.getDisabledRuleIds({rulesetId})).includes(60) ? null : "packaged";
      }
      return (await dnr.getDynamicRules({ruleIds: [60]})).find(rule => rule.id === 60);
    })()`);
    const packaged = packageJson(currentFile, "legacy-ad-rules.json").find(rule => rule.id === 60);
    const conversion = backend === "packaged" ? packaged : backend;
    assert.equal(conversion?.action.type, "block");
    assert.equal(conversion.condition.regexFilter, packaged.condition.regexFilter);
    assert.equal(conversion.condition.isUrlFilterCaseSensitive, true);
    assert.ok(conversion.condition.requestDomains.includes("connect.facebook.net"));
    const pattern = new RegExp(conversion.condition.regexFilter);
    assert.ok(pattern.test("https://connect.facebook.net/en_US/fbevents.js"));
    assert.ok(!pattern.test("https://connect.facebook.net/en_US/sdk.js"));
    const after = await updated.send({type: "getLists"});
    assert.deepEqual(after.lists, lists);
    if (categories) {
      assert.equal(after.refresh.Games.viaCategory, true);
      assert.equal(after.refresh.Games.id, refresh.Games.id);
      assert.equal(after.refresh.Manual.category, "phishing");
      assert.equal(after.refresh.Manual.id, refresh.Manual.id);
      assert.equal(after.refresh.Manual.viaCategory, false);
      await until("original switches and manual subscriptions", () => updated.options.evaluate(
        "!!document.querySelector('#category-gambling:enabled:checked') && !!document.querySelector('#category-phishing:disabled:checked')"));
      assert.equal(await updated.options.evaluate("document.querySelectorAll('#category-controls :checked').length"), 2);
    }
    assert.deepEqual((await updated.send({type: "getAutoBlocks"})).entries, recorded);
    const local = await updated.options.evaluate("chrome.storage.local.get(['autoBlocks','autoNavigation'])");
    assert.equal(local.autoBlocks.format, 2);
    assert.equal(local.autoBlocks.entries, undefined);
    assert.deepEqual(local.autoNavigation.hosts, [{host: "deny-feed.test",
      expiresAt: recorded.find(row => row.host === "deny-feed.test").expiresAt}]);
    for (const [url, allowed] of [
      ["http://deny-feed.test/second", false], ["http://safe.deny-feed.test/control", true],
      ["http://allow.deny-feed.test/control", true], ["http://second-feed.test/blocked", false],
      ["http://safe.second-feed.test/control", true], ["http://manual.test/blocked", false],
      ["http://path-feed.test/block?i=1", false], ["http://path-feed.test/block?i=2", true],
      ["http://path-feed.test/Second", false], ["http://path-feed.test/second", true],
      ["http://ads.doubleclick.net/repeat", false]
    ]) await fetchFrom(updated.page, url, allowed);
    const {entries} = await updated.send({type: "getAutoBlocks"});
    for (const original of recorded) assert.deepEqual(entries.find(row => row.host === original.host), original);
    await closeProfile(updated);

    if (previous.localeCompare("0.2.5", "en", {numeric: true}) >= 0) {
      await t.test("preserves site levels and keeps a paused tab isolated across the signed update", async scenario => {
        scenario.after(async () => {
          await browser?.close();
          browser = undefined;
        });
        const siteProfile = join(temp, "site-levels");
        const original = await launch(siteProfile, previousFile, previous);
        await original.send({type: "updateSettings", patch: {enabled: true, blocklist: ["manual.test"]}});
        const targets = async () => (await browser.send("Target.getTargets")).targetInfos;

        async function checkSites(instance, configure) {
          const tabs = [];
          for (const [level, host] of Object.entries(sites)) {
            const url = "http://" + host + "/site-levels";
            const tab = await open(url);
            tabs.push({level, tab, url});
            await until("site fixture for " + level, () => tab.evaluate("!!document.querySelector('#article')"));
            if (configure && level !== "balanced") {
              const control = level === "pause" ? "#disable" : "#" + level;
              const before = await tab.evaluate("performance.timeOrigin");
              await withToolbar(browser, instance.options, targets, "chrome-extension://" + instance.id, tab, async popup => {
                await until("site control for " + host, () => popup.evaluate(
                  "document.querySelector('#scope')?.textContent === " + JSON.stringify(host) +
                  " && !!document.querySelector('" + control + ":enabled')?.getClientRects().length"));
                await popup.click(control);
                await until("site reload for " + host, () => tab.evaluate(
                  "performance.timeOrigin !== " + before + " && !!document.querySelector('#article')"));
              });
            }
          }
          // Check all four documents together once each has received its settings.
          // An uninitialized document must not pass as Essential or Pause.
          for (const {level, tab, url} of tabs) {
            const rendered = await until("applied site policy for " + level, () => instance.options.evaluate(`(async () => {
              const [target] = await chrome.tabs.query({url: ${JSON.stringify(url)}});
              const [frame] = await chrome.scripting.executeScript({target: {tabId: target.id}, func: () => {
                if (!globalThis.NetwardenInteractionSummary?.()) return null;
                return ["#common", "#extra", "#article"].map(s => !!document.querySelector(s).getClientRects().length);
              }});
              return frame.result;
            })()`));
            assert.deepEqual(rendered, [level === "essential" || level === "pause", level !== "enhanced", true], level);
            await fetchFrom(tab, "http://update-page.test/editorial", true);
            await fetchFrom(tab, "http://ads.doubleclick.net/placement", level === "pause");
            await fetchFrom(tab, "http://manual.test/blocked", false);
          }
          for (const {tab} of tabs) await tab.close();
          return (await instance.send({type: "getSettings"})).settings;
        }

        const before = await checkSites(original, true);
        if (previous.localeCompare("0.2.14", "en", {numeric: true}) >= 0) {
          assert.equal(before.restrictOutbound, false);
          assert.deepEqual(before.outboundProfiles, []);
        }
        assert.deepEqual(before.siteLevels, [sites.enhanced + " enhanced", sites.essential + " essential"]);
        assert.deepEqual(before.pausedSites, [sites.pause]);
        const inherited = previous.localeCompare("0.2.9", "en", {numeric: true}) >= 0;
        if (inherited) await probeSites("original");
        await closeProfile(original);
        const upgraded = await launch(siteProfile, currentFile, current, true,
          inherited ? () => probeSites("early") : undefined);
        assert.deepEqual(await checkSites(upgraded, false), {restrictOutbound: false, outboundProfiles: [], ...before});
        await probeSites("ready");
        // A signed same-version reload can omit onInstalled. Check the original
        // documents before opening another extension page or sending a message.
        if (await upgraded.options.evaluate("!!chrome.runtime.onExtensionLoaded")) {
          const openTabs = [];
          for (const level of ["balanced", "enhanced", "pause"]) {
            const tab = await open("http://" + sites[level] + "/site-levels");
            const worlds = new Set();
            tab.on("Runtime.executionContextCreated", ({context}) => {
              if (context.origin === upgraded.origin || context.name === upgraded.id) worlds.add(context.id);
            });
            await tab.call("Runtime.enable");
            const active = async contextId => {
              const {result} = await tab.call("Runtime.evaluate", {contextId, returnByValue: true,
                expression: "chrome.runtime?.id === " + JSON.stringify(upgraded.id) +
                  " && !!globalThis.NetwardenInteractionSummary?.()"});
              return result.value === true;
            };
            await until("initial guard on " + level, () => worlds.size && active([...worlds].at(-1)));
            const initial = new Set(worlds);
            await until("article on " + level, () => tab.evaluate("!!document.querySelector('#article')"));
            const epoch = await tab.evaluate("document.querySelector('#article').textContent = 'draft', performance.timeOrigin");
            openTabs.push({level, tab, worlds, initial, active, epoch});
          }
          await upgraded.options.evaluate("chrome.runtime.reload()").catch(() => {});
          for (const {level, tab, worlds, initial, active, epoch} of openTabs) {
            await until("replacement guard on " + level, () => {
              const latest = [...worlds].at(-1);
              return latest !== undefined && !initial.has(latest) && active(latest);
            }, 20000);
            assert.deepEqual(await tab.evaluate("[performance.timeOrigin, document.querySelector('#article').textContent]"),
              [epoch, "draft"]);
            await until("cosmetics after reload on " + level, async () => {
              const visible = await tab.evaluate("['#common','#extra'].map(s => !!document.querySelector(s).getClientRects().length)");
              return visible[0] === (level === "pause") && visible[1] === (level !== "enhanced");
            });
            await fetchFrom(tab, "http://manual.test/reloaded", false);
            await fetchFrom(tab, "http://ads.doubleclick.net/reloaded", level === "pause");
            await fetchFrom(tab, "http://update-page.test/reloaded", true);
            await tab.close();
          }
          return;
        }

        await closeProfile(upgraded);
      });
    }

    for (const mode of ["untouched", "external", "all"]) {
      await t.test("preserves the " + mode + " profile across the signed update", async scenario => {
        scenario.after(async () => {
          await browser?.close();
          browser = undefined;
        });
        const modeProfile = join(temp, mode);
        const old = await launch(modeProfile, previousFile, previous);
        if (mode !== "untouched") {
          // Saving another preference also persists an explicit choice of the old default.
          await old.send({type: "updateSettings", patch: {mode, theme: "dark"}});
        }
        const before = (await old.send({type: "getSettings"})).settings;
        const stored = await old.options.evaluate("chrome.storage.local.get('settings')");
        if (mode !== "untouched") {
          assert.equal(stored.settings.mode, mode);
        } else if (previous === "0.1.14") {
          assert.equal(before.mode, "external");
          assert.equal(stored.settings, undefined);
        }
        await closeProfile(old);

        const updated = await launch(modeProfile, currentFile, current, true);
        assert.equal(updated.id, old.id);
        assert.equal((await updated.send({type: "getSettings"})).settings.mode, before.mode);
        await until("saved mode visible in settings", () => updated.options.evaluate(
          "document.querySelector('input[name=mode]:checked')?.value === " + JSON.stringify(before.mode)));
      });
    }
  } finally {
    await browser?.close();
    for (const fixture of [secure, server]) {
      fixture.closeAllConnections();
      if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
    }
    for (const [url, count] of expectedHits) assert.equal(hits.filter(hit => hit === url).length, count, url);
  }
});
