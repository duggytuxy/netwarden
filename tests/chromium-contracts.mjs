import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {launchChromium, until} from "./helpers/chromium.mjs";

// A disposable extension observes standard browser APIs using inert loopback pages.
test("Chromium document, request and rule matching contracts", async t => {
  const temp = await mkdtemp(join(tmpdir(), "netwarden-contracts-"));
  const extension = join(temp, "observer");
  const permissions = ["declarativeNetRequest", "declarativeNetRequestFeedback", "scripting", "webRequest"];
  const host = "origin.test";
  const hosts = ["http://" + host + "/*", "http://" + host + "./*"];
  const server = createServer((request, response) => {
    response.writeHead(200, {"Content-Type": "text/html", "Cache-Control": "no-store"});
    response.end("<!doctype html><title>Fixture ready</title><p>Local document</p>");
  });
  let browser;
  try {
    await mkdir(extension);
    await writeFile(join(extension, "manifest.json"), JSON.stringify({
      manifest_version: 3, name: "Browser contract observer", version: "1", permissions, host_permissions: hosts
    }));
    await writeFile(join(extension, "observer.html"), "<!doctype html><title>Observer</title>");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    browser = launchChromium(["--headless=new", "--remote-debugging-pipe", "--no-first-run",
      "--disable-background-networking", "--no-proxy-server", "--disable-features=BackForwardCache",
      "--load-extension=" + extension, "--disable-extensions-except=" + extension, "--user-data-dir=" + join(temp, "profile"),
      "--host-resolver-rules=MAP origin.test 127.0.0.1, MAP origin.test. 127.0.0.1, MAP * ~NOTFOUND", "about:blank"]);
    async function open(url) {
      const {targetId} = await browser.send("Target.createTarget", {url});
      return browser.page(targetId);
    }
    const id = createHash("sha256").update(extension).digest("hex").slice(0,32)
      .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
    const observer = await open("chrome-extension://" + id + "/observer.html");
    await until("observer API available", () => observer.evaluate("!!globalThis.chrome?.runtime?.id"));
    const base = "http://" + host + ":" + port;
    const dot = "http://" + host + ".:" + port;
    const page = await open(base + "/document");
    await until("first document", () => page.evaluate("document.title === 'Fixture ready'"));
    await t.test("document replacement resets ordinary event listeners", async () => {
      const evidence = await page.evaluate(`(() => {
        let calls = 0;
        const listener = () => calls++;
        document.addEventListener("fixture-event", listener);
        document.dispatchEvent(new Event("fixture-event"));
        document.open(); document.write("<title>Replacement</title>"); document.close();
        document.dispatchEvent(new Event("fixture-event"));
        const afterReplacement = calls;
        document.addEventListener("fixture-event", listener);
        document.dispatchEvent(new Event("fixture-event"));
        return [afterReplacement, calls];
      })()`);
      assert.deepEqual(evidence, [1,2]);
    });
    const exact = base + "/article";
    await observer.evaluate("chrome.declarativeNetRequest.updateSessionRules(" + JSON.stringify({addRules:[
      {id: 1, action:{type:"block"}, condition:{urlFilter:"|" + exact + "|",resourceTypes:["main_frame"]}},
      {id: 2, action:{type:"block"}, condition:{initiatorDomains:[host],resourceTypes:["image"]}},
      {id: 3, priority:2, action:{type:"allow"}, condition:{initiatorDomains:[id],tabIds:[-1],
        urlFilter:"|https://",requestDomains:[host],resourceTypes:["xmlhttprequest"],requestMethods:["get"]}}
    ]}) + ")");
    async function matches(input,ruleId) {
      const result = await observer.evaluate("chrome.declarativeNetRequest.testMatchOutcome(" + JSON.stringify(input) + ")");
      return result.matchedRules.some(rule => rule.ruleId === ruleId);
    }
    await t.test("an initiator domain matches both HTTP and HTTPS origins", async () => {
      for (const scheme of ["http","https"]) {
        assert.equal(await matches({url:base + "/image",initiator:scheme + "://" + host,type:"image"},2),true);
      }
      const download = {url:"https://" + host + "/list",initiator:"chrome-extension://" + id,
        tabId:-1,type:"xmlhttprequest",method:"get"};
      assert.equal(await matches(download, 3), true);
      assert.equal(await matches({...download, tabId:1}, 3), false);
      assert.equal(await matches({...download, method:"post"}, 3), false);
    });
    await t.test("exact navigation filters use the native representation of a fragment", async sub => {
      const basic = await matches({url:exact,type:"main_frame"},1);
      const fragment = await matches({url:exact+"#section",type:"main_frame"},1);
      const navigation = await page.call("Page.navigate", {url:exact+"#section"});
      sub.diagnostic("Native exact URL control " + basic + ", fragment match " + fragment +
        ", navigation " + (navigation.errorText || "loaded"));
      assert.equal(basic,true);
      assert.equal(fragment,false);
      assert.equal(navigation.errorText === "net::ERR_BLOCKED_BY_CLIENT",fragment);
    });
    await t.test("request events preserve the origin spelling of a trailing DNS dot", async sub => {
      await observer.evaluate(`globalThis.originReceipt = new Promise(resolve => {
        const listener = details => {
          if (!details.url.endsWith("/item")) return;
          chrome.webRequest.onBeforeRequest.removeListener(listener);
          resolve(details.initiator);
        };
        chrome.webRequest.onBeforeRequest.addListener(listener, {urls: ["http://*/*"],types:["xmlhttprequest"]});
      }); true`);
      await page.call("Page.navigate", {url:dot + "/new-document"});
      await until("dotted origin", () => page.evaluate("location.hostname === 'origin.test.' && document.title === 'Fixture ready'"));
      await page.evaluate("fetch('/item').then(r=>r.ok)");
      const initiator = await observer.evaluate("originReceipt");
      sub.diagnostic("Native initiator " + initiator);
      assert.equal(initiator,dot);
    });
    await t.test("document-targeted scripts follow a single committed document", async () => {
      const inspect = "(async () => { const [tab] = await chrome.tabs.query({url:" + JSON.stringify(dot + "/*") +
        "}); const result = await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>document.title});" +
        "return {tabId:tab.id, documentId:result[0].documentId}; })()";
      const before = await observer.evaluate(inspect);
      await page.call("Page.navigate", {url:dot + "/next"});
      await until("next document", () => page.evaluate("location.pathname === '/next' && document.title === 'Fixture ready'"));
      const after = await observer.evaluate(inspect);
      assert.equal(after.tabId,before.tabId);
      assert.notEqual(after.documentId,before.documentId);
      const readTitle = target => observer.evaluate("chrome.scripting.executeScript({target:" +
        JSON.stringify({tabId:target.tabId,documentIds:[target.documentId]}) +
        ",world:'MAIN',func:()=>document.title}).then(r=>r[0]?.result ?? null,()=>null)");
      assert.equal(await readTitle(before),null);
      assert.equal(await readTitle(after),"Fixture ready");
    });
  } finally {
    await browser?.close();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp,{recursive:true,force:true,maxRetries:3});
  }
});
