import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchChromium, until } from "../tests/helpers/chromium.mjs";

// Measure page-side event handling independently of network and server latency.
const fixture = `<!doctype html><main></main><div data-ad-slot="sample">Ad</div><script>
  const targets = [];
  for (let i = 0; i < 32; i++) {
    const anchor = document.createElement("a");
    anchor.href = "https://candidate" + i + ".example.test/article";
    let node = anchor;
    for (let depth = 0; depth < 6; depth++) node = node.appendChild(document.createElement("span"));
    document.querySelector("main").append(anchor);
    targets.push(node);
  }
  document.addEventListener("click", event => event.preventDefault());
  window.measure = count => {
    const start = performance.now();
    for (let i = 0; i < count; i++) {
      targets[i % targets.length].dispatchEvent(new MouseEvent("click", {bubbles: true, composed: true, cancelable: true}));
    }
    return performance.now() - start;
  };
</script>`;

async function benchmark(directory, fixtureURL) {
  const extension = await realpath(directory);
  const manifest = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
  const idSource = manifest.key ? Buffer.from(manifest.key, "base64") : extension;
  const id = createHash("sha256").update(idSource).digest("hex").slice(0, 32)
    .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  const base = "chrome-extension://" + id + "/";
  const profile = await mkdtemp(join(tmpdir(), "netwarden-benchmark-"));
  const browser = launchChromium([
    "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-default-apps",
    "--no-proxy-server", "--host-resolver-rules=EXCLUDE 127.0.0.1, MAP * ~NOTFOUND", "--user-data-dir=" + profile,
    "--load-extension=" + extension, "--disable-extensions-except=" + extension, "about:blank"
  ]);
  try {
    await until("NETwarden worker", async () => (await browser.send("Target.getTargets")).targetInfos
      .some(target => target.url === base + manifest.background.service_worker));
    const open = async url => browser.page((await browser.send("Target.createTarget", { url })).targetId);
    const popup = await open(base + manifest.action.default_popup);
    await until("popup", () => popup.evaluate("!!chrome.runtime?.id && !!document.querySelector('#status-card')"));
    for (const listSize of [0, 256]) {
      const domains = prefix => Array.from({length: listSize}, (_, i) => prefix + i + ".test");
      const patch = { enabled: true, mode: "listed", allowlist: domains("allowed"), blocklist: domains("blocked") };
      const settings = await popup.evaluate("chrome.runtime.sendMessage(" + JSON.stringify({ type: "updateSettings", patch }) + ")");
      if (!settings.ok) throw new Error(settings.error);
      const page = await open(fixtureURL);
      await until("active content script", () => page.evaluate(
        "typeof measure === 'function' && document.querySelector('[data-ad-slot]').getClientRects().length === 0"));
      for (let i = 0; i < 3; i++) await page.evaluate("measure(2000)");
      const durations = [];
      for (let i = 0; i < 9; i++) durations.push(await page.evaluate("measure(10000)"));
      const median = durations.toSorted((a, b) => a - b)[4];
      console.log(JSON.stringify({ directory, version: manifest.version, domainsPerList: listSize,
        eventsPerRound: 10000, medianMs: +median.toFixed(1), roundsMs: durations.map(ms => +ms.toFixed(1)) }));
      await page.close();
    }
  } finally {
    try { await browser.close(); } finally { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

const directories = process.argv.slice(2);
const server = createServer((request, response) => {
  response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  response.end(fixture);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const fixtureURL = "http://127.0.0.1:" + server.address().port + "/";
  for (const directory of directories.length ? directories : ["extension"]) await benchmark(directory, fixtureURL);
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
