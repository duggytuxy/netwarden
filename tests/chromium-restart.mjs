import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { launchChromium, until } from "./helpers/chromium.mjs";
import { registerPackage } from "./helpers/packed-profile.mjs";

test("the first document restored after a full restart observes durable policy, including standby", {timeout: 60000}, async () => {
  const profile = await mkdtemp(join(tmpdir(), "netwarden-restart-"));
  const extension = fileURLToPath(new URL("../extension", import.meta.url));
  const packed = process.env.NETWARDEN_CRX;
  const {version} = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
  const id = packed ? await registerPackage(profile, packed, version) : createHash("sha256").update(extension)
    .digest("hex").slice(0, 32).replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  const hosts = ["restore.test", "manual.test", "imported.test", "trusted.imported.test", "ads.doubleclick.net"];
  const hits = [];
  const server = createServer((request, response) => {
    const host = request.headers.host;
    if (request.url === "/document") {
      response.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
      response.end("<!doctype html><title>Restored tab</title>" + hosts.slice(1).map(name =>
        '<img src="http://' + name + '/resource">').join("") +
        "<script>onload=()=>fetch('/complete',{method:'POST'})</script>");
    } else {
      if (request.url === "/resource") hits.push(host);
      if (request.url === "/complete") hits.push("complete");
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
    async function configure(enabled) {
      const {targetId} = await browser.send("Target.createTarget", {url: optionsUrl});
      const options = await browser.page(targetId);
      await until("options ready", () => options.evaluate("!!globalThis.chrome?.runtime?.id"));
      const send = async message => {
        const result = await options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(message) + ")");
        assert.equal(result?.ok, true, result?.error);
      };
      if (enabled) {
        await send({type: "importList", name: "Restart fixture", text: "imported.test"});
        // Validate the legacy shared-quota alternative against Chromium's native RE2 limits.
        const supported = await options.evaluate(`(async () => {
          await import(chrome.runtime.getURL("protection-rules.js"));
          const rules = NetwardenProtectionRules.build({enabled:true,blockResources:true});
          NetwardenProtectionRules.combineAdRoutes(rules);
          const regex = rules.find(rule => rule.id === 53).condition.regexFilter;
          return (await chrome.declarativeNetRequest.isRegexSupported({regex,isCaseSensitive:true})).isSupported;
        })()`);
        assert.ok(supported);
      }
      await send({type: "updateSettings", patch: {enabled, mode: "listed", blocklist: ["manual.test"],
        allowlist: ["trusted.imported.test"], blockResources: true}});
      const durable = await options.evaluate("chrome.declarativeNetRequest.getDynamicRules().then(r=>r.map(x=>x.id))");
      if (enabled) assert.ok(durable.includes(3) && durable.includes(50) && durable.some(ruleId => ruleId >= 100));
      else assert.deepEqual(durable, []);
      await options.close();
    }

    browser = launch("http://restore.test/document");
    await until("initial request controls", () => hits.includes("complete"));
    assert.deepEqual(hits.filter(host => host !== "complete").sort(), hosts.slice(1).sort());
    // The local CRX provider can finish installing after the first page loads.
    // Wait here while setting up the profile, before either measured restart.
    await until("initial extension installation", async () =>
      (await browser.send("Target.getTargets")).targetInfos.some(target =>
        target.type === "service_worker" && target.url === "chrome-extension://" + id + "/background.js"), 40000);
    await configure(true);
    for (const enabled of [true, false]) {
      await browser.close();
      hits.length = 0;
      // Do not open an extension page or wait for the worker before collecting these requests.
      browser = launch("--restore-last-session");
      await until("restored document and all resource outcomes", () => hits.includes("complete"), 12000);
      assert.deepEqual(hits.filter(host => host !== "complete").sort(),
        enabled ? ["trusted.imported.test"] : hosts.slice(1).sort());
      if (enabled) await configure(false);
    }
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(profile, {recursive: true, force: true});
  }
});
