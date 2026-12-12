import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { launchChromium, until } from "./helpers/chromium.mjs";
import { registerPackage } from "./helpers/packed-profile.mjs";

test("the first document restored after a full restart observes durable policy, including standby", {timeout: 60000}, async t => {
  const profile = await mkdtemp(join(tmpdir(), "netwarden-restart-"));
  const extension = fileURLToPath(new URL("../extension", import.meta.url));
  const packed = process.env.NETWARDEN_CRX;
  const {version} = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
  const id = packed ? await registerPackage(profile, packed, version) : createHash("sha256").update(extension)
    .digest("hex").slice(0, 32).replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  const hosts = ["restore.test", "manual.test", "imported.test", "trusted.imported.test", "ads.doubleclick.net"];
  const tabPath = "/document/" + randomUUID();
  let phase = randomUUID();
  const hits = new Set();
  const probeHosts = ["ads.doubleclick.net", "restore.test"];
  const probeHits = new Set();
  let probePath;
  const server = createServer((request, response) => {
    const host = request.headers.host;
    if (request.method === "GET" && host === hosts[0] && request.url === tabPath) {
      response.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
      response.end("<!doctype html><title>Restored tab</title>" + hosts.slice(1).map(name =>
        '<img src="http://' + name + '/resource/' + phase + '">').join("") +
        "<script>onload=()=>document.documentElement.dataset.phase='" + phase + "'</script>");
    } else {
      if (request.method === "GET" && request.url === "/resource/" + phase && hosts.slice(1).includes(host)) hits.add(host);
      if (request.method === "GET" && request.url === probePath && probeHosts.includes(host)) probeHits.add(host);
      response.writeHead(200, {"cache-control": "no-store"});
      response.end();
    }
  });
  let browser;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await mkdir(join(profile, "Default"), {recursive: true});
    await writeFile(join(profile, "Default", "Preferences"), JSON.stringify({
      extensions: {ui: {developer_mode: true}}, session: {restore_on_startup: 1}
    }));
    const mappings = hosts.map(host => "MAP " + host + " 127.0.0.1:" + server.address().port);
    const launch = (...tabs) => launchChromium(["--headless=new", "--remote-debugging-pipe", "--no-first-run",
      "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--no-proxy-server", "--user-data-dir=" + profile, "--host-resolver-rules=" + [...mappings, "MAP * ~NOTFOUND"].join(","),
      ...(packed ? [] : ["--disable-default-apps", "--load-extension=" + extension, "--disable-extensions-except=" + extension]),
      ...tabs]);
    const optionsUrl = "chrome-extension://" + id + "/options.html";
    async function configure(enabled, page, paused = false) {
      const {targetId} = await browser.send("Target.createTarget", {url: optionsUrl});
      const options = await browser.page(targetId);
      await until("options ready", () => options.evaluate("!!globalThis.chrome?.runtime?.id"));
      const send = async message => {
        const result = await options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(message) + ")");
        assert.equal(result?.ok, true, result?.error);
      };
      if (enabled && !paused) {
        await send({type: "importList", name: "Restart fixture", text: "imported.test"});
        await t.test("the packaged legacy ad rules block only the expected loopback resource while enabled", async () => {
          const ruleset = "legacy_ad_routes";
          const enabledSets = () => options.evaluate("chrome.declarativeNetRequest.getEnabledRulesets()");
          async function probe(blockAds) {
            probePath = "/legacy-probe/" + randomUUID();
            probeHits.clear();
            const urls = probeHosts.map(host => "http://" + host + probePath);
            const results = await page.evaluate(`Promise.all(${JSON.stringify(urls)}.map(url =>
              fetch(url, {mode:"no-cors",cache:"no-store"}).then(() => true, () => false)))`);
            assert.deepEqual(results, [!blockAds, true]);
            assert.deepEqual([...probeHits].sort(), blockAds ? ["restore.test"] : [...probeHosts].sort());
          }
          assert.ok(!(await enabledSets()).includes(ruleset));
          await probe(false);
          try {
            await options.evaluate("chrome.declarativeNetRequest.updateEnabledRulesets({enableRulesetIds:['legacy_ad_routes']})");
            assert.ok((await enabledSets()).includes(ruleset));
            await probe(true);
          } finally {
            await options.evaluate("chrome.declarativeNetRequest.updateEnabledRulesets({disableRulesetIds:['legacy_ad_routes']})");
          }
          assert.ok(!(await enabledSets()).includes(ruleset));
          await probe(false);
        });
      }
      await send({type: "updateSettings", patch: {enabled, mode: "listed", blocklist: ["manual.test"],
        allowlist: ["trusted.imported.test"], pausedSites: paused ? ["restore.test"] : [], blockResources: true}});
      const durable = await options.evaluate("chrome.declarativeNetRequest.getDynamicRules().then(r=>r.map(x=>x.id))");
      assert.equal(durable.includes(5), paused);
      if (enabled) assert.ok(durable.includes(3) && durable.includes(50) && durable.some(ruleId => ruleId >= 100));
      else assert.deepEqual(durable, []);
      await options.close();
    }

    const tabUrl = "http://restore.test" + tabPath;
    async function waitForRestoredDocument() {
      const target = await until("restored document", async () =>
        (await browser.send("Target.getTargets")).targetInfos.find(item => item.type === "page" && item.url === tabUrl));
      const tab = await browser.page(target.targetId);
      await until("document completion over the browser debugging pipe",
        () => tab.evaluate("document.documentElement?.dataset.phase === " + JSON.stringify(phase)), 12000);
      return tab;
    }

    browser = launch(tabUrl);
    const firstPage = await waitForRestoredDocument();
    assert.deepEqual([...hits].sort(), hosts.slice(1).sort());
    // The local CRX provider can finish installing after the first page loads.
    // Wait here while setting up the profile, before the measured restarts.
    await until("initial extension installation", async () =>
      (await browser.send("Target.getTargets")).targetInfos.some(target =>
        target.type === "service_worker" && target.url === "chrome-extension://" + id + "/background.js"), 40000);
    await configure(true, firstPage);
    for (const scope of ["protected", "paused", "off"]) {
      await browser.close();
      phase = randomUUID();
      hits.clear();
      // Do not open an extension page or wait for the worker before collecting these requests.
      browser = launch("--restore-last-session");
      await waitForRestoredDocument();
      const expected = scope === "protected" ? ["trusted.imported.test"] :
        scope === "paused" ? hosts.slice(2) : hosts.slice(1);
      assert.deepEqual([...hits].sort(), expected.sort(), scope);
      if (scope === "protected") await configure(true, undefined, true);
      if (scope === "paused") await configure(false);
    }
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(profile, {recursive: true, force: true});
  }
});
