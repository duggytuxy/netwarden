import { checkReceipts, recordReceipt } from "./fixture-receipts.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { until } from "./chromium.mjs";

const origin = "https://first-load.example";
const other = "https://destination.test";
const catalog = "/base-uri/catalog/";

export function respondBaseUri(req, res) {
  if (!req.url.startsWith("/base-uri/")) return false;
  const url = new URL(req.url, origin);
  const visit = Number(url.searchParams.get("visit"));
  const headers = { "content-type": "text/html", "cache-control": "no-store" };
  let body = "<!doctype html><title>Receipt</title>";
  if (url.pathname === "/base-uri/frame-host") {
    body = `<!doctype html><iframe src="${origin}/base-uri/foreign?visit=${visit}"></iframe>`;
  } else if (["/base-uri/foreign", "/base-uri/local", "/base-uri/strict"].includes(url.pathname)) {
    const foreign = url.pathname === "/base-uri/foreign";
    if (url.pathname === "/base-uri/strict") headers["content-security-policy"] = "base-uri 'none'";
    else if (req.socket.encrypted) headers["content-security-policy"] = "object-src 'none'";
    body = `<!doctype html><meta charset="utf-8"><title>Library</title>
      <base href="${foreign ? other : ""}${catalog}"><link rel="stylesheet" href="style.css?visit=${visit}">
      <a id="chapter" href="chapter" target="receipt">Read chapter</a>
      <form action="reserve" method="post" target="receipt"><button>Reserve book</button></form>
      <iframe name="receipt" hidden></iframe>`;
  } else if (url.pathname.endsWith("/style.css")) {
    headers["content-type"] = "text/css";
    body = "body { color: black; }";
  }
  res.writeHead(200, headers);
  res.end(body);
  return true;
}

export async function testBaseUri(open, set, settings, site) {
  const { settings: before } = await settings();
  assert.equal(before.restrictBaseUri, false);
  const httpHits = [];
  const http = createServer((req, res) => {
    recordReceipt(httpHits, { host: req.headers.host, path: req.url });
    if (!respondBaseUri(req, res)) res.end();
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const plain = "http://127.0.0.1:" + http.address().port;
  const responsePolicies = new Map();
  let tab;
  let visit = 0;
  const styleRequests = () => [...site.hits, ...httpHits]
    .filter(hit => hit.path.endsWith("/style.css?visit=" + visit))
    .map(hit => [hit.host, hit.path]);

  async function navigate(url) {
    await tab.call("Page.navigate", { url });
    await until("loaded " + url, () => tab.evaluate(
      "location.href === " + JSON.stringify(url) + " && document.readyState === 'complete'"));
  }
  async function check(path, expectedBase, documentOrigin = origin) {
    const url = documentOrigin + "/base-uri/" + path + "?visit=" + ++visit;
    await navigate(url);
    const base = expectedBase || url;
    const href = relative => new URL(relative, base).href;
    assert.deepEqual(await tab.evaluate("[document.baseURI, document.links[0].href, document.forms[0].action]"),
      [base, href("chapter"), href("reserve")], url);
    const style = new URL("style.css?visit=" + visit, base);
    assert.deepEqual(styleRequests(), [[style.host, style.pathname + style.search]], url);
    assert.equal(responsePolicies.get(style.href), "", style.href);
    return responsePolicies.get(url);
  }
  try {
    await set({ enabled: true, mode: "listed", allowlist: [], blocklist: [] });
    tab = await open("about:blank");
    tab.on("Network.responseReceived", ({ response }) => {
      const policy = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "content-security-policy");
      responsePolicies.set(response.url, policy?.[1] || "");
    });
    await tab.call("Network.enable");
    assert.equal(await check("foreign", other + catalog), "object-src 'none'");
    await set({ restrictBaseUri: true });
    assert.equal(await tab.evaluate("document.baseURI"), other + catalog);
    await check("foreign", null);
    assert.equal(await check("foreign", null, plain), "base-uri 'self'");
    const strict = await check("strict", null);
    assert.match(strict, /base-uri 'none'/);
    assert.match(strict, /base-uri 'self'/);
    await check("local", origin + catalog);
    for (const [control, path] of [["#chapter", "chapter"], ["form button", "reserve"]]) {
      await tab.click(control);
      await until("receipt for " + path, () => tab.evaluate(
        "window.frames.receipt.location.href === " + JSON.stringify(origin + catalog + path)));
      assert.ok(site.hits.some(hit => hit.host === new URL(origin).host && hit.path === catalog + path));
    }

    await set({ allowlist: ["destination.test"] });
    await check("foreign", null);
    await navigate(other + "/base-uri/frame-host?visit=" + ++visit);
    assert.deepEqual(styleRequests(), [["first-load.example", "/base-uri/style.css?visit=" + visit]]);
    await set({ allowlist: ["first-load.example"] });
    await check("foreign", other + catalog);
    await set({ allowlist: [] });
    await check("foreign", null);
    await set({ enabled: false });
    await check("foreign", other + catalog);
    await set({ enabled: true, restrictBaseUri: false });
    await check("foreign", other + catalog);
  } finally {
    await tab?.close();
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
    checkReceipts(httpHits);
    await set(before);
  }
}
