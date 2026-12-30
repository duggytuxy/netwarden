import { checkReceipts, recordReceipt } from "./helpers/fixture-receipts.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium, until } from "./helpers/chromium.mjs";

test("private initiators are scoped to private tabs and disappear on closure", {timeout: 60000}, async t => {
  const extension = fileURLToPath(new URL("../extension", import.meta.url));
  const id = createHash("sha256").update(extension).digest("hex").slice(0, 32)
    .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  const profile = await mkdtemp(join(tmpdir(), "netwarden-private-"));
  const privateHost = "private-intranet";
  const regularHost = "regular-intranet";
  const destination = "http://destination.example/leave";
  const hits = [];
  t.after(() => checkReceipts(hits));
  const server = createServer((request, response) => {
    recordReceipt(hits, request.headers.host + request.url);
    response.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
    response.end('<!doctype html><title>Local fixture</title><div data-ad-slot="sample">Ad</div>' +
      '<button id="leave">Visit another site</button><script>leave.onclick = () => location.assign("' + destination + '")</script>');
  });
  let browser;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // Chromium reloads the unpacked extension when its private browsing permission changes.
    await mkdir(join(profile, "Default"));
    await writeFile(join(profile, "Default", "Preferences"), JSON.stringify({extensions: {ui: {developer_mode: true}}}));
    const hosts = [regularHost, privateHost, "vault.example", new URL(destination).hostname];
    const maps = hosts.map(host => "MAP " + host + " 127.0.0.1:" + server.address().port);
    browser = launchChromium(["--headless=new", "--remote-debugging-pipe", "--no-first-run",
      "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--no-proxy-server", "--disable-default-apps", "--user-data-dir=" + profile, "--load-extension=" + extension,
      "--disable-extensions-except=" + extension, "--host-resolver-rules=" + [...maps, "MAP * ~NOTFOUND"].join(","), "about:blank"]);
    async function open(url) {
      return browser.page((await browser.send("Target.createTarget", {url})).targetId);
    }
    const manager = await open("chrome://extensions/");
    await until("extension visible in Chromium settings", () => manager.evaluate(
      "chrome.developerPrivate.getExtensionsInfo().then(items=>items.some(item=>item.id===" + JSON.stringify(id) + "))"));
    await manager.evaluate("chrome.developerPrivate.updateExtensionConfiguration(" +
      JSON.stringify({extensionId: id, incognitoAccess: true}) + ")");
    // Changing incognito access reloads an unpacked extension. Wait for the new copy.
    await until("incognito setting applied", () => manager.evaluate(
      "chrome.developerPrivate.getExtensionInfo(" + JSON.stringify(id) + ").then(item => item.incognitoAccess.isActive && item.state === 'ENABLED')"));
    await until("reloaded worker", async () => (await browser.send("Target.getTargets")).targetInfos.some(
      target => target.url === "chrome-extension://" + id + "/background.js"));
    const options = await open("chrome-extension://" + id + "/options.html");
    await until("extension allowed in incognito", () => options.evaluate(
      "new Promise(resolve => chrome.extension.isAllowedIncognitoAccess(resolve))"));
    const set = async patch => {
      const result = await options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify({type: "updateSettings", patch}) + ")");
      assert.equal(result.ok, true, result.error);
    };
    const storage = () => options.evaluate("chrome.storage.session.get(null)");
    const sessionRules = () => options.evaluate("chrome.declarativeNetRequest.getSessionRules()");
    const regular = await open("http://" + regularHost + "/");
    await set({enabled: true, mode: "listed"});
    const privateUrl = "http://" + privateHost + "/";
    const win = await options.evaluate("chrome.windows.create(" + JSON.stringify({incognito: true, url: privateUrl}) +
      ").then(w=>({id:w.id,tab:w.tabs[0].id,incognito:w.incognito}))");
    assert.equal(win.incognito, true);
    const target = await until("real private tab", async () =>
      (await browser.send("Target.getTargets")).targetInfos.find(item => item.url === privateUrl));
    const incognito = await browser.page(target.targetId);
    const active = tab => until("active content script", () => tab.evaluate(
      "document.querySelector('[data-ad-slot]')?.getClientRects().length === 0"));
    await Promise.all([active(regular), active(incognito)]);
    assert.ok(!JSON.stringify(await storage()).includes(privateHost));
    assert.ok(!JSON.stringify(await storage()).includes(regularHost));

    await set({restrictOutbound: true, outboundProfiles: ["vault.example"]});
    const vault = "http://vault.example/";
    const nav = await incognito.call("Page.navigate", {url: vault});
    assert.equal(nav.errorText, undefined);
    await until("scoped private fixture", () => incognito.evaluate("location.hostname === 'vault.example' && !!document.body"));
    const probe = "fetch('http://destination.example/private-flow',{mode:'no-cors'}).then(()=>true,()=>false)";
    assert.equal(await incognito.evaluate(probe), false);
    assert.ok(!hits.includes("destination.example/private-flow"));
    assert.doesNotMatch(JSON.stringify(await storage()), /private-flow|destination[.]example/);
    await set({restrictOutbound: false, outboundProfiles: []});
    assert.equal(await incognito.evaluate(probe), true);
    assert.ok(hits.includes("destination.example/private-flow"));
    await incognito.call("Page.navigate", {url: privateUrl});
    await until("original private fixture", () => incognito.evaluate("location.hostname === 'private-intranet' && !!document.body"));
    await active(incognito);

    await set({mode: "external"});
    const matches = (rule, host) => rule.condition.initiatorDomains?.includes(host);
    await until("both open documents registered after changing mode", async () => {
      const rules = await sessionRules();
      return rules.some(rule => matches(rule, regularHost)) && rules.some(rule => matches(rule, privateHost));
    });
    const rules = await sessionRules();
    for (const rule of rules.filter(rule => matches(rule, privateHost))) {
      assert.deepEqual(rule.condition.tabIds, [win.tab]);
    }
    await incognito.click("#leave");
    await until("private script navigation blocked", () => incognito.evaluate("location.protocol === 'chrome-error:' || document.documentURI.startsWith('chrome-error:')"));
    assert.ok(!hits.includes("destination.example/leave"));

    await options.evaluate("chrome.windows.remove(" + JSON.stringify(win.id) + ")");
    await until("private state cleared while regular filtering continues", async () => {
      const [current, saved] = await Promise.all([sessionRules(), storage()]);
      return !JSON.stringify(saved).includes(privateHost) &&
        !current.some(rule => matches(rule, privateHost)) && current.some(rule => matches(rule, regularHost));
    });
    await set({mode: "listed"});
    assert.ok(!JSON.stringify(await storage()).includes(regularHost));
  } finally {
    await browser?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(profile, {recursive: true, force: true, maxRetries: 3});
  }
});
