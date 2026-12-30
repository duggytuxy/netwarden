import { checkReceipts, recordReceipt } from "./helpers/fixture-receipts.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdir, readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium, until } from "./helpers/chromium.mjs";
import { adPrivacyHosts, respondAdPrivacy, testAdPrivacy, testPlayerReports } from "./helpers/ad-privacy.mjs";
import { foreignProfileAds, testIPLookup, testReservedSpaces, testSiteCosmetics,
  testTVGuide, tvGuideScripts } from "./helpers/site-cosmetics.mjs";
import { testDailymotionSkip } from "./helpers/dailymotion-player.mjs";
import { testYouTubePlayer } from "./helpers/youtube-player.mjs";
import { respondYouTubePlayerData, testYouTubePlayerData } from "./helpers/youtube-player-data.mjs";
import { testYouTubeSponsorChapters } from "./helpers/youtube-chapters.mjs";
import { respondStreamingEmbed, streamingHosts, testEmbeddedException, testStreamingRequests,
  testStreamingChapters } from "./helpers/streaming-players.mjs";
import { testLinkedFiles } from "./helpers/linked-files.mjs";
import { testPasswordForms } from "./helpers/password-forms.mjs";
import { respondBaseUri, testBaseUri } from "./helpers/base-uri.mjs";
import { testToolbarReload } from "./helpers/toolbar-reload.mjs";
import { testWarningNavigation, warningControls } from "./helpers/warning-navigation.mjs";
import { startWebSocketFixture, testWebSocketFiltering, webSocketMaps } from "./helpers/websocket-filtering.mjs";
import { httpsSubscriptions, testHttpsRefresh } from "./helpers/https-refresh.mjs";
import { testCatalogTransfer, testSettingsTransfer } from "./helpers/settings-transfer.mjs";
import { registerPackage } from "./helpers/packed-profile.mjs";
import { categoryFixtures, checkPresetDownloads, presetFixtures, presetHosts, presetIds,
  testDefaultLists, testPresetFiltering, testCategoryDiagnostics } from "./helpers/preset-filtering.mjs";

const extension = fileURLToPath(new URL("../extension", import.meta.url));
const packed = process.env.NETWARDEN_CRX;
const inbox = "https://mail.google.com/mail/u/0/";
const other = "https://destination.test";
const embeddedFixture = "paypal.com.account.test";
const packagedRoutes = JSON.parse(await readFile(join(extension, "legacy-ad-rules.json"), "utf8"));
const videoDomain = packagedRoutes.find(rule => rule.id === 58).condition.requestDomains[0];
const videoHost = "www." + videoDomain;
const localizedVideoHost = "fr." + videoDomain;
const adRelay = "https://delivery.trafficjunky.net";
const idnFixture = new URL("https://g\u043eogle.com").hostname;
const doubleIdnFixture = new URL("https://g\u043e\u03bfgle.com").hostname;
const metaHost = "connect.facebook.net";
const conversionPixels = [
  ["px.ads.linkedin.com", "/collect/?pid=fixture", "/collection"],
  ["ct.pinterest.com", "/v3/?event=pagevisit", "/v30/"],
  ["s.pinimg.com", "/ct/core.js", "/media/photo.jpg"],
  [metaHost, "/en_US/fbevents.js?sample=1", "/en_US/sdk.js"],
  ["pub.dv.tech", "/dvtag/sample/pub.js", "/dvtag-preview/example.js"]
];
const fixture = `<!doctype html><meta charset="utf-8"><title>Local inbox fixture</title>
  <a id="direct" href="${other}/cached">Direct link</a>
  <a id="source" href="${other}/article">Article source</a>
  <a id="local" href="/local">Local</a>
  <a id="bounce" href="/bounce">Redirect</a>
  <a id="nested" href="${other}/nested"><button>External link</button></a>
  <form action="${other}/form"><button id="submit">Submit</button></form>
  <button id="script">Visit another site</button>
  <script>document.getElementById("script").onclick = () => location.assign("${other}/script")</script>`;

async function localServer(temp) {
  const keyFile = join(temp, "fixture.key");
  const certFile = join(temp, "fixture.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-keyout", keyFile, "-out", certFile
  ], { stdio: "ignore" });
  const cert = await readFile(certFile);
  const der = new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" });
  const spki = createHash("sha256").update(der).digest("base64");
  // One second of locally generated black VP8 video, playable by Chromium.
  const clip = await readFile(new URL("./fixtures/blank.webm", import.meta.url));
  const chapters = await readFile(new URL("./fixtures/chapters.webm", import.meta.url));
  const presets = await presetFixtures(process.env.NETWARDEN_PRESET_FIXTURES);
  const feeds = new Map([...presets, ...categoryFixtures].map(preset => [new URL(preset.address).href, preset.text]));
  // The main uBlock file contains the probe. Serve its four companions locally too.
  for (const url of NetwardenListSources.ublockParts) if (!feeds.has(url)) feeds.set(url, "! Fixture\n");
  feeds.set("https://destination.test/custom.txt", "https://destination.test/nested?custom=1\n");
  const hits = [];
  const subscription = httpsSubscriptions();
  const followUp = Promise.withResolvers();
  let stalledImage;
  const server = createServer({ key: await readFile(keyFile), cert }, (req, res) => {
    recordReceipt(hits, { host: req.headers.host, path: req.url, method: req.method });
    if (req.headers.host === metaHost) {
      res.writeHead(200, {"content-type": "text/javascript", "cache-control": "no-store"});
      res.end("document.currentScript.dataset.ran = 'yes';");
      return;
    }
    if (req.headers.host === "safe.destination.test" && req.url === "/warning-follow-up") {
      followUp.promise.then(() => {
        res.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
        res.end("<!doctype html><title>Allowed follow-up</title>");
      });
      return;
    }
    if (req.headers.host === "fr.scribd.com" && req.url === "/reader-choice") {
      const declined = (req.headers.cookie || "").split("; ").includes("reader_choice=declined");
      if (req.method === "POST") res.setHeader("Set-Cookie", "reader_choice=declined; Path=/; Secure; HttpOnly; SameSite=Lax");
      res.writeHead(200, {"cache-control": "no-store"});
      res.end(String(declined));
      return;
    }
    if (respondAdPrivacy(req, res)) return;
    if (respondBaseUri(req, res)) return;
    if (respondStreamingEmbed(req, res)) return;
    if (subscription.respond(req, res)) return;
    if (respondYouTubePlayerData(req, res)) return;
    if (req.url.startsWith("/preset-probe/")) {
      res.writeHead(200, {"content-type": "text/plain", "cache-control": "no-store", "access-control-allow-origin": "*"});
      res.end("Preset probe");
      return;
    }
    if (req.url === "/media/blank.webm" || req.url === "/media/chapters.webm") {
      const media = req.url === "/media/chapters.webm" ? chapters : clip;
      res.writeHead(200, { "content-type": "video/webm", "content-length": media.length });
      res.end(media);
      return;
    }
    if (foreignProfileAds.has(req.url)) {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(foreignProfileAds.get(req.url));
      return;
    }
    if (req.url === "/loading-badge") {
      res.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
      res.end('<!doctype html><title>Loading</title><button id="unchanged" onclick="this.dataset.clicked=1">Read</button><img src="/stalled-image">');
      return;
    }
    if (req.url === "/stalled-image") {
      stalledImage = res;
      return;
    }
    const feed = feeds.get("https://" + req.headers.host + req.url);
    if (feed !== undefined) {
      res.writeHead(200, { "content-type": "text/plain", "access-control-allow-origin": "*" });
      res.end(feed);
      return;
    }
    if (tvGuideScripts.has("https://" + req.headers.host + req.url)) {
      res.writeHead(200, {"content-type": "text/javascript", "cache-control": "no-store"});
      res.end("document.currentScript.dataset.executed = 'yes'");
      return;
    }
    if (req.url.startsWith("/source-check.js")) {
      res.writeHead(200, {"content-type": "text/javascript", "cache-control": "no-store"});
      res.end("window.executed.push(new URL(document.currentScript.src).hostname)");
      return;
    }
    if (req.url === "/script-profile") {
      res.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
      res.end(`<!doctype html><title>Local script profile</title><form name="scripts"></form>
        <script>window.executed = []</script>
        <script src="/source-check.js"></script>
        <script src="https://safe.destination.test/source-check.js?sample=1"></script>
        <script src="https://destination.test/source-check.js"></script>
        <script>window.fixtureReady = true</script>`);
      return;
    }
    if (req.url === "/layout") {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(`<!doctype html><title>Layout fixture</title><article id="story">Keep this story.</article>
        <div class="ad-wrapper" style="min-height:180px"><ins class="adsbygoogle"></ins></div>
        <img id="pixel" src="https://ads.doubleclick.net/pixel" onerror="this.dataset.finished=1" onload="this.dataset.finished=1">
        <a id="userinfo" href="https://inbox.example@destination.test/path">Account</a>`);
      return;
    }
    if (req.url === "/first-click") {
      res.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
      res.end('<!doctype html><title>First navigation</title><a id="first-link" href="/bounce">Open article</a>');
      return;
    }
    if (req.url === "/bounce") {
      res.writeHead(302, { location: other + "/after-redirect", "cache-control": "no-store" });
      res.end();
      return;
    }
    if (req.url === "/sharing/compose") {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      res.end(`<!doctype html><title>Local composer fixture</title>
        <form id="compose"><label>Post <input id="draft"></label><button type="submit">Post</button></form>
        <form id="probe" action="https://destination.test/probe"></form>
        <span id="closed-host"></span><script>
        const form = document.getElementById("compose");
        const probe = document.getElementById("probe");
        probe.onsubmit = event => { event.preventDefault(); probe.dataset.received = "yes"; };
        form.onsubmit = event => {
          event.preventDefault();
          form.dataset.submissions = Number(form.dataset.submissions || 0) + 1;
        };
        const host = document.getElementById("closed-host");
        const link = document.createElement("button");
        link.textContent = "External destination";
        link.dataset.url = "https://destination.test/shadow";
        link.onclick = () => host.dataset.clicked = "yes";
        host.attachShadow({mode:"closed"}).append(link);
        </script>`);
      return;
    }
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    res.end(fixture);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, spki, hits, subscription, presets, port: server.address().port,
    finishImage() { stalledImage?.end(); }, finishFollowUp: followUp.resolve };
}

// The seven chapter fixtures play the full opening, adding about 26 seconds to the suite.
test((packed ? "signed CRX3" : "unpacked extension") + " in an isolated Chromium profile", { timeout: 180000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "netwarden-chromium-"));
  let browser;
  let server;
  let sockets;
  try {
    const site = await localServer(temp);
    server = site.server;
    sockets = await startWebSocketFixture(server);
    t.after(() => checkReceipts(site.hits, site.subscription.requests, sockets.requests, sockets.handshakes));
    const maps = ["fr.scribd.com", "wa.scribd.com", "scribd.com.example", "first-click.org", "mail.google.com", "destination.test", "safe.destination.test", "ads.doubleclick.net", "script.hotjar.com", "first-load.example",
      "www.linkedin.com", "www.youtube.com", videoHost, localizedVideoHost, "www.it-connect.fr",
      new URL(adRelay).hostname, "flffetre.net", embeddedFixture, idnFixture,
      "youtube.com", "m.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com", "media.googlevideo.com",
      "securepubads.g.doubleclick.net", "googleads.g.doubleclick.net",
      "www.lemonde.fr", "www.lefigaro.fr", "www.theverge.com", "www.theguardian.com", "whatsmyip.com",
      ...new Set(Array.from(tvGuideScripts.keys(), url => new URL(url).hostname)),
      "www.marmiton.org", "www.clubic.com", "www.allocine.fr", "www.7sur7.be", "www.techradar.com", ...adPrivacyHosts,
      doubleIdnFixture, ...streamingHosts, ...conversionPixels.map(([host]) => host), ...presetHosts([...site.presets, ...categoryFixtures])]
      .map(host => "MAP " + host + " 127.0.0.1:" + site.port);
    const profile = join(temp, "profile");
    // Chromium requires Developer mode to reload a command-line unpacked extension.
    await mkdir(join(profile, "Default"), { recursive: true });
    await writeFile(join(profile, "Default", "Preferences"), JSON.stringify({ extensions: { ui: { developer_mode: true } } }));
    const {version} = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
    // Unpacked installs use a path-derived ID. The signed package keeps its public key identity.
    const id = packed ? await registerPackage(profile, packed, version) :
      createHash("sha256").update(extension).digest("hex").slice(0, 32)
        .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
    // Disabling default apps also disables the external CRX provider on Fedora.
    const installFlags = packed ? [] : ["--disable-default-apps", "--load-extension=" + extension,
      "--disable-extensions-except=" + extension];
    browser = launchChromium([
      "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check",
      "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--no-proxy-server", "--lang=fr",
      "--user-data-dir=" + profile, ...installFlags, "--ignore-certificate-errors-spki-list=" + site.spki,
      "--host-resolver-rules=" + [...maps, ...webSocketMaps, "EXCLUDE 127.0.0.1", "MAP * ~NOTFOUND"].join(","), "about:blank"
    ], { ...process.env, LANG: "fr_FR.UTF-8", LC_ALL: "fr_FR.UTF-8", LANGUAGE: "fr" });
    const targets = async () => (await browser.send("Target.getTargets")).targetInfos;
    const extensionUrl = "chrome-extension://" + id;
    await until("NETwarden service worker", async () =>
      (await targets()).some(target => target.url === extensionUrl + "/background.js"));
    async function open(url) {
      const { targetId } = await browser.send("Target.createTarget", { url });
      return browser.page(targetId);
    }
    const popup = await open(extensionUrl + "/popup.html");
    const page = await open(inbox);
    const enabled = state => until("popup protection state " + state, () =>
      popup.evaluate("document.getElementById('status-card')?.dataset.enabled === '" + state + "'"));
    const atInbox = () => until("the local inbox", () =>
      page.evaluate("location.href === " + JSON.stringify(inbox) + " && !!document.getElementById('nested')"));
    const notice = kind => "document.querySelector('[data-netwarden-notice=\"" + kind + "\"]')";
    const goInbox = async () => {
      const navigation = await page.call("Page.navigate", { url: inbox });
      assert.equal(navigation.errorText, undefined);
      assert.ok(navigation.loaderId, "A new inbox document must load");
      await until("the committed inbox document", async () =>
        (await page.call("Page.getFrameTree")).frameTree.frame.loaderId === navigation.loaderId);
      await atInbox();
    };
    async function goProtectedInbox() {
      await goInbox();
      // Content settings arrive asynchronously after each fresh document starts.
      await until("saved protection applied in the new inbox", () => page.evaluate(`(() => {
        const slot = document.createElement('ins');
        slot.className = 'adsbygoogle';
        document.body.append(slot);
        const active = getComputedStyle(slot).display === 'none';
        slot.remove();
        return active;
      })()`));
    }

    async function expectBlockedNavigation(url, action, tab = page) {
      const deliveries = () => site.hits.filter(hit => "https://" + hit.host + hit.path === url).length;
      const before = deliveries();
      let requestId, networkError;
      const stopRequests = tab.on("Network.requestWillBeSent", event => {
        if (event.type === "Document" && event.request.url === url) requestId = event.requestId;
      });
      const stopErrors = tab.on("Network.loadingFailed", event => {
        if (requestId && event.requestId === requestId) networkError = event.errorText;
      });
      try {
        await tab.call("Network.enable");
        await action();
        // A network verdict can precede the native error document.
        await until("Chromium's network verdict for " + url, () => networkError || deliveries() > before);
        assert.equal(deliveries(), before, "The blocked destination was reached: " + url);
        assert.equal(networkError, "net::ERR_BLOCKED_BY_CLIENT");
      } finally {
        stopRequests();
        stopErrors();
        await tab.call("Network.disable");
      }
    }
    const settings = () => popup.evaluate("chrome.runtime.sendMessage({type:'getSettings'})");
    const set = async patch => {
      const sender = "outboundProfiles" in patch || "restrictOutbound" in patch ? options : popup;
      const r = await sender.evaluate("chrome.runtime.sendMessage(" +
        JSON.stringify({ type: "updateSettings", patch }) + ")");
      assert.equal(r.ok, true, r.error);
    };
    const count = path => site.hits.filter(hit => hit.host === "destination.test" && hit.path.split("?")[0] === path).length;
    await atInbox();

    assert.equal(await popup.evaluate("chrome.runtime?.getManifest().name"), "NETwarden");
    assert.equal(await popup.evaluate("chrome.runtime.getManifest().version"), version);
    if (packed) {
      const installType = await popup.evaluate("chrome.management.getSelf().then(info => info.installType)");
      assert.equal(installType, "sideload");
    }

    await t.test("Chromium accepts all packaged static expressions with their declared case flags", async () => {
      const packaged = JSON.parse(await readFile(join(extension, "legacy-ad-rules.json"), "utf8"));
      const expressions = packaged.filter(rule => rule.condition.regexFilter);
      assert.ok(expressions.length);
      for (const {id, condition} of expressions) {
        const query = {regex: condition.regexFilter, isCaseSensitive: condition.isUrlFilterCaseSensitive === true,
          requireCapturing: false};
        const result = await popup.evaluate("chrome.declarativeNetRequest.isRegexSupported(" + JSON.stringify(query) + ")");
        assert.equal(result.isSupported, true, "Rejected static rule " + id + " (" + result.reason + ")");
      }
    });

    await t.test("a fresh French Chromium profile localizes the popup, settings and inbox prompt automatically", async () => {
      await enabled(false);
      assert.equal((await settings()).settings.language, "auto");
      assert.equal((await settings()).settings.mode, "listed");
      assert.equal((await settings()).offerDefaultLists, true);
      assert.equal(await popup.evaluate("document.querySelector('#active-mode').innerText"),
        await popup.evaluate("NetwardenInterfaceMessages.fr.modeListed"));
      assert.match(await popup.evaluate("chrome.i18n.getUILanguage()"), /^fr(?:[-_]|$)/i);
      assert.equal(await popup.evaluate("document.documentElement.lang"), "fr");
      assert.equal(await popup.evaluate("document.querySelector('#enable').textContent"), "Activer");
      const localizedOptions = await open(extensionUrl + "/options.html");
      try {
        await until("settings localized from the browser", () => localizedOptions.evaluate(
          "document.getElementById('settings-form')?.hidden === false && document.documentElement.lang === 'fr'"));
        for (const panel of [popup, localizedOptions]) {
          assert.equal(await panel.evaluate("document.querySelector('[data-i18n=installedVersion]').innerText"), "Version " + version);
          await until("first activation offers the default lists", () => panel.evaluate(
            "document.querySelector('#default-lists-offer:not([hidden]) #use-default-lists:checked:enabled')?.checkVisibility()"));
        }
        assert.deepEqual(await localizedOptions.evaluate(
          "Array.from(document.querySelectorAll('a[data-i18n=githubRepository]'), link => [link.innerText, link.href])"),
          [["Dépôt GitHub", "https://github.com/duggytuxy/netwarden"]]);
        const donationLabel = "Faire un don via PayPal";
        assert.deepEqual(await localizedOptions.evaluate(`Array.from(document.querySelectorAll("a.donation-link"), link => {
          const label = link.querySelector("[data-i18n=donatePaypal]");
          return {
            href: link.href, target: link.target, rel: [...link.relList].sort(),
            label: label?.innerText, visible: label?.checkVisibility({checkOpacity: true, checkVisibilityCSS: true}),
            decorativeIcon: !!link.querySelector('svg[aria-hidden="true"]')
          };
        })`), [{
          href: "https://www.paypal.com/donate/?hosted_button_id=MHZQVBNAVDEDE", target: "_blank",
          rel: ["noopener", "noreferrer"], label: donationLabel, visible: true, decorativeIcon: true
        }]);
        const { nodes: settingsNodes } = await localizedOptions.call("Accessibility.getFullAXTree");
        assert.ok(settingsNodes.some(n => n.role?.value === "link" && n.name?.value === donationLabel));
        assert.equal(await localizedOptions.evaluate("document.querySelector('#language').value"), "auto");
        assert.equal(await localizedOptions.evaluate("document.querySelector('input[name=mode]:checked').value"), "listed");
        assert.equal(await localizedOptions.evaluate("document.querySelector('h1').textContent"),
          await localizedOptions.evaluate("NetwardenInterfaceMessages.fr.settingsTitle"));
        const title = await popup.evaluate("NetwardenPageMessages.fr.webmailTitle");
        await until("French webmail notice and enable button", async () => {
          const { nodes } = await page.call("Accessibility.getFullAXTree");
          return nodes.some(n => n.name?.value === title) &&
            nodes.some(n => n.role?.value === "button" && n.name?.value === "Activer");
        });
      } finally {
        await localizedOptions.close();
      }
    });

    await t.test("disabled links work and webmail activation requires confirmation on the extension page", async () => {
      await enabled(false);
      await set({ language: "en" });
      await until("webmail prompt", () => page.evaluate("!!" + notice("webmail")));
      await page.click("#nested button");
      await until("unfiltered link request", () => count("/nested") === 1);
      await goInbox();
      const inboxDocument = await page.evaluate("performance.timeOrigin");
      const existing = new Set((await targets()).map(target => target.targetId));
      await until("the trusted enable control", async () => {
        const { nodes } = await page.call("Accessibility.getFullAXTree");
        const button = nodes.find(n => n.role?.value === "button" && n.name?.value === "Enable");
        if (!button) return false;
        const { model } = await page.call("DOM.getBoxModel", { backendNodeId: button.backendDOMNodeId });
        const [x1, y1, , , x2, y2] = model.content;
        await page.clickAt((x1 + x2) / 2, (y1 + y2) / 2);
        return true;
      });
      const panelTarget = await until("extension-owned confirmation tab", async () =>
        (await targets()).find(target => !existing.has(target.targetId) && target.url === extensionUrl + "/popup.html"));
      const panel = await browser.page(panelTarget.targetId);
      try {
        assert.equal((await settings()).settings.enabled, false);
        await until("confirmation controls ready", () => panel.evaluate("!!document.querySelector('#enable:enabled')"));
        assert.equal(await panel.evaluate("document.getElementById('use-default-lists').checked"), true);
        checkPresetDownloads(site, 0);
        await panel.click("#enable");
        await enabled(true);
      } finally {
        await panel.close();
      }
      assert.equal((await settings()).settings.enabled, true);
      assert.equal(await page.evaluate("performance.timeOrigin"), inboxDocument);
    });

    await t.test("first activation fetches seven lists and only an explicit request restores a removed source",
      () => testDefaultLists(site, open, extensionUrl, set));

    await t.test("the initial mode allows an external link until its destination is listed", async () => {
      await page.click("#source");
      await until("ordinary external article opens", () => page.evaluate("location.href === " + JSON.stringify(other + "/article")));
      assert.equal(count("/article"), 1);
      await set({ blocklist: ["destination.test"], cosmeticFiltering: true });
      try {
        await goProtectedInbox();
        await page.click("#source");
        await until("blocklisted article shows a notice", () => page.evaluate("!!" + notice("blocked")));
        assert.equal(await page.evaluate("location.href"), inbox);
        assert.equal(count("/article"), 1);
      } finally {
        await set({ blocklist: [] });
      }
    });

    await t.test("toolbar pauses stay on the selected site and reload only the active web tab", () =>
      testToolbarReload(browser, popup, open, targets, extensionUrl, set, site));

    await t.test("a protected page cannot navigate to a paused host in either restrictive mode", async () => {
      const url = "https://first-load.example/paused-navigation";
      try {
        for (const mode of ["external", "all"]) {
          await set({mode, pausedSites: ["first-load.example"]});
          const tab = await open(other + "/paused-origin");
          try {
            await until("protected navigation source", () => tab.evaluate("document.title === 'Local inbox fixture'"));
            await expectBlockedNavigation(url, () => tab.evaluate("location.assign(" + JSON.stringify(url) + ")"), tab);
          } finally {
            await tab.close();
          }
        }
      } finally {
        await set({mode: "listed", pausedSites: []});
      }
    });

    await t.test("programmatic web links keep their native click behavior and network filtering", async () => {
      await set({enabled: true, mode: "listed", blocklist: ["destination.test"]});
      try {
        await goInbox();
        const path = "/programmatic-article";
        const address = other + path;
        const clickLink = cancel => page.evaluate(`(() => {
          const a = document.createElement('a');
          a.href = ${JSON.stringify(address)};
          let result;
          a.onclick = event => {
            result = [event.defaultPrevented, !!document.querySelector('[data-netwarden-notice="blocked"]')];
            if (${cancel}) event.preventDefault();
          };
          document.body.append(a);
          a.click();
          return result;
        })()`);
        assert.deepEqual(await clickLink(true), [false, false]);
        await expectBlockedNavigation(address, () => clickLink(false));
        assert.equal(count(path), 0);
        await set({blocklist: []});
        await goInbox();
        assert.deepEqual(await clickLink(true), [false, false]);
        await clickLink(false);
        await until("permitted scripted link reaches the server", () => count(path) === 1);
      } finally {
        await set({blocklist: []});
        await goInbox();
      }
    });

    await t.test("external nested links and form submissions stop before leaving the inbox", async () => {
      await set({ enabled: true, mode: "external", cosmeticFiltering: true });
      for (const [selector, path] of [["#nested button", "/nested"], ["#submit", "/form"]]) {
        const before = count(path);
        await goProtectedInbox();
        await page.click(selector);
        await until("blocked interaction on " + selector, () => page.evaluate("!!" + notice("blocked")));
        assert.equal(await page.evaluate("location.href"), inbox);
        assert.equal(count(path), before);
      }
    });

    await t.test("a script-only button is blocked by Chromium and direct navigation stays usable", async () => {
      await goProtectedInbox();
      await expectBlockedNavigation(other + "/script", () => page.click("#script"));
      assert.equal(count("/script"), 0);
      await page.call("Page.navigate", { url: other + "/typed" });
      await until("direct navigation to destination", () => count("/typed") === 1);
    });

    await t.test("a same-origin redirect cannot fetch an external landing page", async () => {
      await goInbox();
      const receipts = () => site.hits.filter(hit => hit.host === new URL(inbox).host && hit.path === "/bounce").length;
      const before = receipts();
      await expectBlockedNavigation(other + "/after-redirect", () => page.click("#bounce"));
      assert.equal(receipts(), before + 1);
      assert.equal(count("/after-redirect"), 0);
    });

    await t.test("the first inbox click can follow a local link but cannot deliver its external redirect", async () => {
      await set({enabled: true, mode: "external", blocklist: [], allowlist: []});
      const host = "first-click.org";
      const prepared = await popup.evaluate(`chrome.declarativeNetRequest.getSessionRules().then(rules =>
        rules.some(rule => rule.action.type === "block" && rule.condition.resourceTypes.includes("main_frame") &&
          rule.condition.domainType === "thirdParty" && !rule.condition.tabIds &&
          rule.condition.initiatorDomains?.some(domain => ${JSON.stringify(host)} === domain ||
            ${JSON.stringify(host)}.endsWith("." + domain))))`);
      assert.ok(prepared, "The active policy must already cover an ordinary public origin before its first visit");
      const fresh = await open("about:blank");
      try {
        await fresh.call("Page.enable");
        const source = "https://" + host + "/first-click";
        const redirects = () => site.hits.filter(hit => hit.host === host && hit.path === "/bounce").length;
        const before = redirects();
        await expectBlockedNavigation(other + "/after-redirect", async () => {
          let click;
          // Dispatch the first real pointer click as soon as the new document is interactive.
          const stop = fresh.on("Page.domContentEventFired", () => {
            if (!click) click = fresh.click("#first-link").then(() => ({}), error => ({error}));
          });
          try {
            const navigation = await fresh.call("Page.navigate", {url: source});
            assert.equal(navigation.errorText, undefined);
            const result = await until("the first document click", () => click);
            if (result.error) throw result.error;
          } finally { stop(); }
        }, fresh);
        assert.equal(redirects(), before + 1, "The ordinary same-origin link must reach the redirect");
      } finally { await fresh.close(); }
    });

    await t.test("allowlist, explicit deny precedence and all-links mode", async () => {
      await set({ allowlist: ["destination.test"], cosmeticFiltering: true });
      await goProtectedInbox();
      await page.click("#nested button");
      await until("allowlisted destination", () => count("/nested") === 2);
      await set({ blocklist: ["destination.test"], mode: "listed" });
      await goProtectedInbox();
      await page.click("#nested button");
      await until("explicit deny notice", () => page.evaluate("!!" + notice("blocked")));
      assert.equal(count("/nested"), 2);
      await page.click("#local");
      await until("local navigation in listed mode", () => page.evaluate("location.pathname === '/local'"));
      await set({ mode: "all" });
      await goProtectedInbox();
      await page.click("#local");
      await until("blocked same-origin link", () => page.evaluate("!!" + notice("blocked")));
      assert.equal(await page.evaluate("location.href"), inbox);
    });

    await t.test("popup controls and settings survive reopening", async () => {
      await popup.click("#disable");
      await enabled(false);
      await popup.click("#enable");
      await enabled(true);
      await popup.click("#open-settings");
      const entry = await until("options tab", async () => (await targets())
        .find(x => x.type === "page" && x.url === extensionUrl + "/options.html"));
      const options = await browser.page(entry.targetId);
      await until("settings form", () => options.evaluate("document.querySelector('#settings-form')?.hidden === false"));
      await options.evaluate(`(() => {
        const select = document.querySelector('option[value="fr"]').parentElement;
        select.value = 'fr';
        select.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await until("persisted French UI", async () => (await settings()).settings.language === "fr");
      const reopened = await open(extensionUrl + "/popup.html");
      await until("localized and persisted popup", () =>
        reopened.evaluate("document.documentElement.lang === 'fr' && document.querySelector('#enable').textContent === 'Activer' && document.getElementById('status-card').dataset.enabled === 'true'"));
    });

    const options = await open(extensionUrl + "/options.html");
    await until("settings controls", () => options.evaluate("document.getElementById('settings-form')?.hidden === false"));

    await t.test("the local dashboard is isolated, localized and readable in a narrow tab", async () => {
      assert.equal(await options.evaluate("document.querySelector('.dashboard-link').href"), extensionUrl + "/dashboard.html");
      const dashboard = await open(extensionUrl + "/dashboard.html");
      try {
        await until("dashboard ready", () => dashboard.evaluate("document.querySelector('#report')?.hidden === false"));
        assert.equal(await dashboard.evaluate("document.documentElement.lang"), "fr");
        assert.equal(await dashboard.evaluate("document.querySelectorAll('#checks li').length"), 10);
        assert.equal(await dashboard.evaluate("document.querySelector('#download').disabled"), false);
        assert.equal(await dashboard.evaluate("chrome.runtime.sendMessage({type:'getLists'}).then(r => r.ok)"), false);
        assert.equal(await options.evaluate("chrome.runtime.sendMessage({type:'getDashboard'}).then(r => r.ok)"), false);
        await dashboard.call("Emulation.setDeviceMetricsOverride", {width: 360, height: 780, deviceScaleFactor: 1, mobile: true});
        assert.ok(await dashboard.evaluate("document.documentElement.scrollWidth <= 360"));
        const stamp = await dashboard.evaluate("document.querySelector('#stamp').dateTime");
        await dashboard.evaluate("document.querySelector('#refresh').click()");
        await until("updated snapshot", () => dashboard.evaluate("!document.querySelector('#report').hidden && " +
          "document.querySelector('#stamp').dateTime !== " + JSON.stringify(stamp)));
      } finally { await dashboard.close(); }
    });

    await t.test("extension pages retain settings access while page content scripts have restricted storage", async () => {
      const probeUrl = "https://first-load.example/isolated-storage";
      const probe = await open(probeUrl);
      try {
        await until("ordinary probe document", () => probe.evaluate("document.title === 'Local inbox fixture'"));
        const stored = await options.evaluate("chrome.storage.local.get('settings').then(v=>v.settings)");
        assert.ok(stored && stored.language === "fr");
        assert.equal((await settings()).settings.language, stored.language);
        const receipt = await options.evaluate(`(async () => {
          const [tab] = await chrome.tabs.query({url:${JSON.stringify(probeUrl)}});
          const [frame] = await chrome.scripting.executeScript({target:{tabId:tab.id},world:"ISOLATED",
            func:async () => {
              try {
                await chrome.storage.local.get("settings");
                return [chrome.runtime.id, true];
              } catch { return [chrome.runtime.id, false]; }
            }});
          return frame.result;
        })()`);
        assert.deepEqual(receipt, [id, false]);
      } finally { await probe.close(); }
    });

    await t.test("filter modes run from least to most restrictive and each describes a use case", async () => {
      const modes = await options.evaluate(`Array.from(document.querySelectorAll('input[name="mode"]'), radio => {
        const label = radio.labels[0];
        const example = label.querySelector('.mode-example');
        return {
          value: radio.value,
          name: document.getElementById(radio.getAttribute('aria-labelledby'))?.innerText,
          example: example?.innerText,
          describesExample: radio.getAttribute('aria-describedby')?.split(' ').includes(example?.id)
        };
      })`);
      assert.deepEqual(modes.map(mode => mode.value), ["listed", "external", "all"]);
      for (const mode of modes) {
        assert.ok(mode.name?.trim() && mode.example?.trim() && mode.describesExample, mode.value);
      }
    });

    async function selectValue(selector, value) {
      await options.evaluate(`(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        node.value = ${JSON.stringify(value)};
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    }

    const saved = () => until("completed automatic save", () => options.evaluate(
      "document.getElementById('save-status')?.dataset.state === 'saved' && !document.getElementById('editor').disabled"));

    await t.test("direct navigation previews keep addresses local even in all-links mode", async () => {
      const {mode, blocklist, allowlist} = (await settings()).settings;
      try {
        await set({mode: "listed", blocklist: ["destination.test"], allowlist: []});
        await until("preview and filter modes ready", () => options.evaluate(
          "!document.querySelector('#preview-panel')?.hidden && document.querySelector('input[value=listed]')?.checked"));
        await options.click('input[name="mode"][value="all"]');
        await saved();
        const before = (await settings()).settings;
        assert.equal(before.mode, "all");
        for (const [host, decision] of [["destination.test", "blocked"], ["first-load.example", "unmatched"]]) {
          await selectValue("#preview-address", "https://" + host + "/preview-fixture?token=private-value");
          await options.click("#preview-run");
          await until("local preview " + decision, () => options.evaluate(
            "document.querySelector('#preview-result:not([hidden])')?.dataset.decision === " + JSON.stringify(decision)));
          const result = await options.evaluate("document.getElementById('preview-result').textContent");
          assert.ok(result.includes(host));
          assert.doesNotMatch(result, /preview-fixture|private-value/);
          const other = decision === "blocked" ? "first-load.example" : "destination.test";
          const embedded = "https://" + other + "/preview-fixture-inner?token=private-value";
          await selectValue("#preview-address", "https://" + host + "/preview-fixture?next=" + encodeURIComponent(embedded));
          await options.click("#preview-run");
          await until("separate local destination checks", () => options.evaluate(
            "!!document.querySelector('#preview-result:not([hidden]) .preview-included[data-decision]')"));
          const pair = await options.evaluate(`(() => {
            const box = document.getElementById("preview-result");
            return [box.dataset.decision, box.querySelector(".preview-included").dataset.decision,
              ...Array.from(box.querySelectorAll("bdi"), item => item.textContent), !!box.querySelector("a"), box.textContent];
          })()`);
          assert.doesNotMatch(pair.pop(), /preview-fixture|private-value/);
          assert.deepEqual(pair, [decision, decision === "blocked" ? "unmatched" : "blocked", host, other, false]);
        }
        await options.evaluate("document.getElementById('preview-address').select()");
        await options.call("Input.insertText", {text: "https://first-load.example/".padEnd(2048, "a") + "\u{1f512}tail"});
        assert.ok(await options.evaluate("document.getElementById('preview-address').value.length > 2048"));
        await options.click("#preview-run");
        assert.equal(await options.evaluate("document.getElementById('preview-result').dataset.decision"), "error");
        await selectValue("#preview-address", "");
        assert.deepEqual((await settings()).settings, before);
        assert.equal(site.hits.some(hit => hit.path.startsWith("/preview-fixture")), false);
      } finally {
        await set({mode, blocklist, allowlist});
      }
    });

    await t.test("accessible protection switches persist independently with keyboard and pointer input", async () => {
      const expected = {blockResources: true, blockDeceptive: true, cosmeticFiltering: true,
        blockUnsafePasswords: false, blockWebSockets: false, restrictBaseUri: false,
        protectDomains: false, guardPasswordDestination: false, restrictScriptSources: false, restrictOutbound: false};
      const ids = Object.keys(expected);
      const readSwitches = () => options.evaluate(
        JSON.stringify(ids) + ".map(id => document.getElementById(id).checked)");
      const ready = () => until("saved settings displayed", () => options.evaluate(
        "document.querySelector('#settings-form')?.hidden === false && !document.querySelector('#editor').disabled && " +
        "['saved', 'autosave'].includes(document.querySelector('#save-status')?.dataset.state)"));
      await ready();
      assert.deepEqual(await readSwitches(), Object.values(expected));
      const {nodes} = await options.call("Accessibility.getFullAXTree");
      const switches = nodes.filter(node => node.role?.value === "switch");
      assert.equal(switches.length, ids.length + categoryFixtures.length);
      const messages = await options.evaluate("NetwardenInterfaceMessages.fr");
      for (const fixture of categoryFixtures) {
        const id = "category" + fixture.id[0].toUpperCase() + fixture.id.slice(1);
        const node = switches.find(item => item.name.value === messages[id]);
        assert.ok(node, id);
        assert.equal(node.properties.find(prop => prop.name === "checked").value.value, "false");
      }
      for (const id of ids) {
        const node = switches.find(item => item.name.value === messages[id]);
        assert.ok(node, id);
        assert.equal(node.description.value, messages[id + "Help"]);
        assert.equal(node.properties.find(prop => prop.name === "checked").value.value, String(expected[id]));
      }
      for (const input of ["keyboard", "pointer"]) {
        for (const id of ids) {
          if (input === "keyboard") {
            await options.evaluate("document.getElementById(" + JSON.stringify(id) + ").focus()");
            for (const type of ["keyDown", "keyUp"]) {
              await options.call("Input.dispatchKeyEvent", {type, key: " ", code: "Space", windowsVirtualKeyCode: 32});
            }
          } else {
            await options.click("#" + id);
          }
          expected[id] = !expected[id];
          await saved();
          await until("persisted " + id, async () => {
            const current = (await settings()).settings;
            return ids.every(key => current[key] === expected[key]);
          });
          await ready();
          await options.call("Page.reload");
          await ready();
          assert.deepEqual(await readSwitches(), Object.values(expected));
        }
      }
    });

    await t.test("automatic, light and dark themes apply to options and popup", async () => {
      await set({ theme: "auto" });
      await options.call("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: "dark" }]
      });
      const appearance = (tab, mode) => until(mode + " appearance", () =>
        tab.evaluate("document.documentElement.dataset.appearance === " + JSON.stringify(mode)));
      await appearance(options, "dark");
      const canvas = () => options.evaluate("getComputedStyle(document.documentElement).backgroundColor");
      const dark = await canvas();
      await selectValue("#theme", "light");
      await saved();
      await appearance(options, "light");
      await appearance(popup, "light");
      assert.equal(await options.evaluate("document.querySelector('#theme').value"), "light");
      assert.notEqual(await canvas(), dark);
      await selectValue("#theme", "dark");
      await saved();
      await appearance(popup, "dark");
      assert.equal((await settings()).settings.theme, "dark");
    });

    const listRecords = () => options.evaluate("chrome.runtime.sendMessage({type:'getLists'}).then(r => r.lists)");
    const controls = warningControls(browser, options, targets, extensionUrl);
    await t.test("native refusals keep the next visit intact and offer explicit review in the blocked tab", () =>
      testWarningNavigation(open, options, set, site, extensionUrl, targets, controls));

    await t.test("direct navigation enforces manual domains and exact imported URLs", async () => {
      const exact = other + "/direct-exact?item=1";
      const nearby = other + "/direct-exact?item=2";
      const blocked = async (url) => {
        const before = site.hits.filter(hit => "https://" + hit.host + hit.path === url).length;
        const result = await page.call("Page.navigate", {url});
        assert.match(result.errorText || "", /ERR_BLOCKED_BY_CLIENT/);
        assert.equal(site.hits.filter(hit => "https://" + hit.host + hit.path === url).length, before);
      };
      const allowed = async (url) => {
        const reached = () => site.hits.filter(hit => "https://" + hit.host + hit.path === url).length;
        const before = reached();
        const result = await page.call("Page.navigate", {url});
        assert.equal(result.errorText, undefined);
        await until("direct navigation reaching the fixture", () => reached() > before);
      };
      const list = (type, text) => options.evaluate("chrome.runtime.sendMessage(" +
        JSON.stringify({type, name: "direct-navigation.txt", text}) + ")");
      await set({enabled: true, mode: "listed", blocklist: ["destination.test"], allowlist: []});
      try {
        await blocked(other + "/direct-manual");
        await controls.noReview(page);
        await set({blocklist: []});
        assert.equal((await list("importList", exact)).ok, true);
        await blocked(exact);
        await allowed(nearby);
        await set({allowlist: ["destination.test"]});
        await allowed(exact);
      } finally {
        assert.equal((await list("removeList")).ok, true);
        await set({blocklist: [], allowlist: []});
      }
    });

    await t.test("a text file blocks the exact URL until removed", async () => {
      await set({ mode: "listed", blocklist: [], allowlist: [] });
      const name = "my-rules.txt";
      const file = join(temp, name);
      const exact = other + "/nested";
      await writeFile(file, exact + "\n");
      try {
        const { root } = await options.call("DOM.getDocument");
        const { nodeId } = await options.call("DOM.querySelector", { nodeId: root.nodeId, selector: "#list-file" });
        await options.call("DOM.setFileInputFiles", { files: [file], nodeId });
        await options.click("#import-list");
        await until("the imported file contains the exact URL", async () =>
          (await listRecords()).some(entry => entry.name === name && entry.urls === 1));
        await goInbox();
        const before = count("/nested");
        await expectBlockedNavigation(exact, () => page.click("#nested button"));
        await controls.review(page, exact);
        await until("warning for the imported exact URL", () => page.evaluate(
          "document.querySelector('#warning-host')?.textContent === 'destination.test' && " +
          "document.querySelector('#evidence-list')?.textContent.includes('my-rules.txt')"));
        assert.equal(count("/nested"), before);
        await goInbox();
        const scriptBefore = count("/script");
        await page.click("#script");
        await until("a different path on the same host", () => count("/script") === scriptBefore + 1);
        await options.click('#imported-lists button[aria-label*="my-rules.txt"]');
        await until("file list removed", async () => !(await listRecords()).some(entry => entry.name === name));
        await goInbox();
        await page.click("#nested button");
        await until("unblocked link after removal", () => count("/nested") === before + 1);
      } finally {
        if ((await listRecords()).some(entry => entry.name === name)) {
          const removed = await options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify({type:"removeList", name}) + ")");
          assert.equal(removed.ok, true, removed.error);
        }
      }
    });

    await t.test("a custom HTTPS text source imports standalone URLs", async () => {
      const name = "destination.test/custom.txt";
      try {
        await selectValue("#list-source", "url");
        await options.evaluate("document.getElementById('list-url').value = 'https://destination.test/custom.txt'");
        await options.click("#import-list");
        await until("custom direct HTTPS import", async () =>
          (await listRecords()).some(entry => entry.urls === 1 && entry.name === name));
        await until("private subscription label", () => options.evaluate(`
          document.querySelector('#imported-lists button[aria-label*="destination.test"]') &&
          !document.querySelector('#imported-lists').textContent.includes('custom.txt') &&
          !document.querySelector('#imported-lists [aria-label*="custom.txt"]') &&
          !document.querySelector('#list-url').value`));
        await options.click('#imported-lists button[aria-label*="destination.test"]');
        await until("custom import removed", async () => !(await listRecords()).some(entry => entry.name === name));
      } finally {
        if ((await listRecords()).some(entry => entry.name === name)) {
          const removed = await options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify({type:"removeList", name}) + ")");
          assert.equal(removed.ok, true, removed.error);
        }
      }
    });

    await t.test("linked files update hourly and reconnect after transfer", () => testLinkedFiles(options));
    await t.test("password form submissions follow the transport, method and destination exceptions",
      () => testPasswordForms(open, set, site, settings));
    await t.test("document and frame base URI policies preserve relative links, forms and server restrictions",
      () => testBaseUri(open, set, settings, site));
    await t.test("native script profiles isolate sites and source inspection cannot silently add exceptions", async () => {
      const before = (await settings()).settings;
      const inspect = () => options.evaluate(
        "chrome.runtime.sendMessage({type:'inspectScriptSources',site:'first-load.example'})");
      const check = async (host, expected, preview = false) => {
        const tab = await open("https://" + host + "/script-profile");
        try {
          await until("script fixture completion", () => tab.evaluate("!!window.fixtureReady"));
          assert.deepEqual(await tab.evaluate("window.executed"), expected);
          if (!preview) return;
          assert.deepEqual(await inspect(), {ok: true, sources: ["safe.destination.test", "destination.test"]});
          await tab.evaluate('for (let i=0; i<513; i++) document.body.append(document.createElement("script"))');
          assert.equal((await inspect()).ok, false);
          assert.deepEqual((await settings()).settings.scriptProfiles, [host + " safe.destination.test"]);
        } finally {
          await tab.close();
        }
      };
      const host = "first-load.example";
      const full = [host, "safe.destination.test", "destination.test"];
      try {
        await set({enabled: true, mode: "listed", blockResources: true, allowlist: ["destination.test"],
          restrictScriptSources: true, scriptProfiles: [host + " safe.destination.test"], blocklist: [], pausedSites: []});
        const initial = count("/source-check.js");
        await check(host, full.slice(0, 2), true);
        assert.equal(count("/source-check.js"), initial);
        await check("first-click.org", ["first-click.org", ...full.slice(1)]);
        await set({blocklist: ["safe.destination.test"]});
        await check(host, [host]);
        await set({blocklist: [], pausedSites: [host]});
        await check(host, full);
        await set({pausedSites: [], restrictScriptSources: false});
        await check(host, full);
      } finally {
        await set(before);
      }
    });
    await t.test("outbound controls distinguish an empty list, a rejected draft and a saved profile", async () => {
      const before = (await settings()).settings;
      const ready = condition => until("outbound settings state", () => options.evaluate(condition));
      const saved = "document.getElementById('save-status').dataset.state === 'saved'";
      const status = "document.getElementById('outbound-status')";
      const toggle = "document.getElementById('restrictOutbound')";
      const box = "document.getElementById('outboundProfiles')";
      const click = () => options.evaluate(toggle + ".click()");
      const edit = text => options.evaluate(`(() => {
        const input = ${box};
        input.value = ${JSON.stringify(text)};
        for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, {bubbles:true}));
      })()`);
      try {
        await set({enabled: true, language: "fr", restrictOutbound: false, outboundProfiles: []});
        await ready("document.documentElement.lang === 'fr' && !" + toggle + ".disabled && !" + toggle + ".checked");
        await click();
        await ready(saved + " && " + status + ".textContent === NetwardenI18n.t('fr', 'outboundEmpty')");
        const dashboard = await open(extensionUrl + "/dashboard.html");
        try {
          await until("dashboard identifies an empty profile", () => dashboard.evaluate(
            "document.querySelector('#checks li.attention')?.textContent.includes(NetwardenI18n.t('fr', 'dashNoSites'))"));
        } finally { await dashboard.close(); }
        await edit("App.team.test team.test");
        await ready(saved + " && " + status + ".dataset.warning === 'true' && " + box + ".value === 'app.team.test team.test'");
        await click();
        await ready(saved + " && !" + toggle + ".checked");
        await edit("app.team.test https://invalid.test/path");
        await click();
        assert.equal(await options.evaluate(toggle + ".checked"), false);
        assert.equal(await options.evaluate(box + ".getAttribute('aria-invalid')"), "true");
        const rejected = (await settings()).settings;
        assert.equal(rejected.restrictOutbound, false);
        assert.deepEqual(rejected.outboundProfiles, ["app.team.test team.test"]);
        await edit("HR.example    API.example");
        await click();
        await ready(saved + " && " + toggle + ".checked && " + status + ".dataset.warning === 'false'");
        const accepted = (await settings()).settings;
        assert.equal(accepted.restrictOutbound, true);
        assert.deepEqual(accepted.outboundProfiles, ["hr.example api.example"]);
      } finally { await set(before); }
    });
    await t.test("outbound rules follow the initiator and never turn profile exclusions into permits", async () => {
      const before = (await settings()).settings;
      const host = "first-load.example", peer = "safe.destination.test", external = "destination.test";
      const tabs = [];
      const load = async origin => {
        const tab = await open("https://" + origin + "/outbound");
        tabs.push(tab);
        await until("outbound fixture ready", () => tab.evaluate("document.title === 'Local inbox fixture'"));
        return tab;
      };
      const expected = [];
      let sequence = 0;
      const send = async (tab, target, type, permitted) => {
        const path = "/preset-probe/outbound-" + (++sequence);
        const url = JSON.stringify("https://" + target + path);
        if (permitted) expected.push(target + path);
        if (type === "beacon") {
          // A true return value means queued. The receiver below decides whether it arrived.
          assert.equal(await tab.evaluate("navigator.sendBeacon(" + url + ", 'fixture')"), true);
        } else {
          const result = await tab.evaluate(type === "xhr" ?
            "new Promise(resolve => {const r = new XMLHttpRequest(); r.open('POST'," + url +
              "); r.onload = () => resolve(r.status === 200); r.onerror = () => resolve(false); r.send('fixture');})" :
            "fetch(" + url + ",{cache:'no-store'}).then(r=>r.ok,()=>false)");
          assert.equal(result, permitted, type + " to " + target);
        }
      };
      const receipts = () => site.hits.filter(hit => hit.path.startsWith("/preset-probe/outbound-"))
        .map(hit => hit.host + hit.path).sort();
      try {
        await set({enabled: true, mode: "listed", blockResources: true, blocklist: [], allowlist: [external],
          pausedSites: [], restrictOutbound: false, outboundProfiles: [host + " " + peer]});
        const app = await load(host), otherTab = await load("first-click.org");
        await send(app, external, "fetch", true);
        await set({restrictOutbound: true});
        for (const type of ["fetch", "xhr", "beacon"]) {
          await send(app, host, type, true);
          await send(app, peer, type, true);
          await send(app, external, type, false);
          await send(otherTab, external, type, true);
        }
        await set({blocklist: [peer]});
        await send(app, peer, "xhr", false);
        await set({pausedSites: [host]});
        const paused = await load(host);
        await send(paused, external, "fetch", true);
        await send(paused, peer, "fetch", false);
        await set({pausedSites: [], blocklist: [], blockResources: false});
        await send(app, external, "xhr", false);
        await set({restrictOutbound: false});
        await send(app, external, "fetch", true);
        await until("all expected outbound deliveries", () => receipts().length >= expected.length);
        assert.deepEqual(receipts(), expected.sort());
      } finally {
        for (const tab of tabs) await tab.close();
        await set(before);
      }
    });
    await t.test("native WebSocket filtering applies domain rules and preserves ordinary connections",
      () => testWebSocketFiltering(options, set, open, sockets));
    await t.test("a background list download holds one scoped exception until its response completes", async () => {
      const {subscription} = site;
      await options.evaluate(`globalThis.downloadResult = chrome.runtime.sendMessage(
        {type:"downloadSubscription",url:${JSON.stringify(subscription.probeUrl)}}); true`);
      try {
        await until("background download reached the fixture", () => subscription.probePending());
        const permits = () => options.evaluate(`chrome.declarativeNetRequest.getSessionRules()
          .then(rules => rules.filter(rule => rule.action.type === "allow" && rule.condition.tabIds?.includes(-1) &&
            rule.condition.requestDomains?.includes("destination.test")))`);
        const live = await permits();
        assert.equal(live.length, 1);
        assert.deepEqual(live[0].condition.tabIds, [-1]);
        assert.deepEqual(live[0].condition.initiatorDomains, [id]);
        assert.deepEqual(live[0].condition.resourceTypes, ["xmlhttprequest"]);
        assert.deepEqual(live[0].condition.requestMethods, ["get"]);
        subscription.finishProbe();
        assert.equal((await options.evaluate("downloadResult")).ok, true);
        assert.deepEqual(await permits(), []);
      } finally { subscription.finishProbe(); }
    });

    await t.test("hourly HTTPS subscriptions refresh native blocks and retain valid rules on failure",
      () => testHttpsRefresh(options, site, set, open));

    await t.test("first-load ad blocking, reversible cosmetic cleanup and deceptive links", async () => {
      await set({ enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: true, blockDeceptive: true });
      const url = "https://first-load.example/layout";
      const adHits = () => site.hits.filter(hit => hit.host === "ads.doubleclick.net" && hit.path === "/pixel").length;
      await page.call("Page.navigate", { url });
      await until("completed ad request and collapsed ad wrapper", () =>
        page.evaluate("document.getElementById('pixel')?.dataset.finished === '1' && document.querySelector('.ad-wrapper').offsetHeight === 0"));
      assert.equal(adHits(), 0);
      assert.equal(await page.evaluate("document.querySelector('#story').offsetHeight > 0"), true);
      assert.equal(await page.evaluate(`(() => {
        const slot = document.createElement('div');
        slot.dataset.adSlot = 'local-fixture';
        slot.style.height = '150px';
        document.body.append(slot);
        return slot.offsetHeight;
      })()`), 0);
      await page.click("#userinfo");
      await until("credential warning without a continuation", () => page.evaluate(
        "document.querySelector('#warning-host')?.textContent === 'destination.test' && " +
        "document.querySelector('.warning-rule')?.textContent.includes('52') && document.querySelector('#warning-continue').hidden"));
      assert.ok(!(await page.evaluate("document.body.innerText")).includes("inbox.example"));
      await page.click("#warning-back");
      await until("return to the original layout", () => page.evaluate("location.href === " + JSON.stringify(url)));
      await set({ cosmeticFiltering: false, blockResources: false });
      await until("restored ad wrapper", () => page.evaluate("document.querySelector('.ad-wrapper').offsetHeight === 180"));
      await page.call("Page.reload");
      await until("restored resource request", () => adHits() === 1);
      await set({ cosmeticFiltering: true, blockResources: true });
    });

    await t.test("the toolbar counts this tab's blocks through 9999, then displays 9999+", async () => {
      await set({ enabled: true, mode: "listed", blocklist: ["destination.test"], blockResources: true });
      const cache = type => options.evaluate("chrome.runtime.sendMessage({type:" + JSON.stringify(type) + "})");
      assert.deepEqual((await cache("clearAutoBlocks")).entries, []);
      const tab = await open("https://first-load.example/counts");
      await tab.call("Page.bringToFront");
      await until("count fixture", () => tab.evaluate("!!document.querySelector('#nested')"));
      const tabId = await popup.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(t => t[0].id)");
      const badge = () => popup.evaluate("chrome.action.getBadgeText({tabId:" + tabId + "})");
      const n = value => until("toolbar badge " + value, async () => (await badge()) === value, 15000);
      const block = async (count, host = "ads.doubleclick.net") => {
        await tab.evaluate(`Promise.all(Array.from({length: ${count}}, (_, i) =>
          fetch("https://" + ${JSON.stringify(host)} + "/metric?event=" + i, {mode:"no-cors",cache:"no-store"})
            .catch(() => null))).then(() => true)`);
      };
      // The resolver denies this unknown host. A DNS failure and an ordinary
      // successful fetch must both leave the first real block at exactly one.
      await tab.evaluate("Promise.allSettled([fetch('https://unlisted.invalid/missing'), fetch('/allowed')]).then(() => true)");
      await tab.click("#nested button");
      await n("1");
      assert.equal((await cache("getAutoBlocks")).entries.length, 0);
      await block(1, "script.hotjar.com");
      await n("2");
      await block(997);
      await n("999");
      await block(1);
      await n("1000");
      await block(1);
      await n("1001");
      // Exercise the existing batch path to avoid thousands of redundant network requests.
      const target = (await targets()).find(t => t.url === extensionUrl + "/background.js");
      const worker = await browser.page(target.targetId);
      await worker.evaluate(`serialized(() => NetwardenBlockCount.increment(${tabId}, serialized, 8997))`);
      await n("9998");
      await block(1);
      await n("9999");
      await until("exact four-digit popup total", () => popup.evaluate("document.querySelector('#block-count')?.textContent === '9999'"));
      await block(1);
      await n("⁹⁹⁹⁹⁺");
      const r = await cache("getAutoBlocks");
      assert.equal(r.available, true);
      assert.deepEqual(r.entries.map(e => [e.host,e.kind]).sort(), [
        ["ads.doubleclick.net","ad"], ["script.hotjar.com","tracker"]
      ]);
      await until("popup total follows the same tab", () => popup.evaluate("document.querySelector('#block-count')?.textContent === '9999+'"));
      const title = () => popup.evaluate("chrome.action.getTitle({tabId:" + tabId + "})");
      for (const [language, displayed] of [["it", "it"], ["auto", "fr"]]) {
        await set({ language });
        const label = await popup.evaluate("NetwardenPageMessages." + displayed + ".blockedTab");
        await until("localized toolbar title in " + displayed, async () => {
          const current = await title();
          return current.includes(label) && current.includes("9999+");
        });
      }
      await tab.call("Page.reload");
      await until("reloaded counted page", () => tab.evaluate("!!document.querySelector('#nested')"));
      await n("⁹⁹⁹⁹⁺");
      await tab.call("Page.navigate", {url: "https://first-load.example/loading-badge"});
      try {
        await until("committed document with a stalled subresource", () =>
          site.hits.some(hit => hit.path === "/stalled-image") && tab.evaluate("document.readyState === 'interactive'"));
        await n("⁹⁹⁹⁹⁺");
        assert.equal(await popup.evaluate("chrome.tabs.get(" + tabId + ").then(t => t.status)"), "loading");
        await worker.evaluate(`(() => {
          let paints = 0;
          const methods = ["setBadgeText", "setTitle"].map(name => {
            const original = chrome.action[name];
            chrome.action[name] = function(details) {
              if (details.tabId === ${tabId}) paints++;
              return original.call(chrome.action, details);
            };
            return [name, original];
          });
          globalThis.stopPaintCount = () => {
            for (const [name, original] of methods) chrome.action[name] = original;
            delete globalThis.stopPaintCount;
            return paints;
          };
        })()`);
        await tab.click("#unchanged");
        assert.equal(await tab.evaluate("document.querySelector('#unchanged').dataset.clicked"), "1");
        await n("⁹⁹⁹⁹⁺");
        assert.equal(await worker.evaluate("stopPaintCount()"), 0, "an allowed in-page action repainted the toolbar");
      } finally {
        site.finishImage();
      }
      assert.deepEqual((await cache("clearAutoBlocks")).entries, []);
      await set({ enabled: false, blocklist: [] });
      await n("");
      await set({ enabled: true });
    });

    await t.test("confirmed imported hosts show the source for repeat links and respect a removed list", async () => {
      await set({ enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: [] });
      const manage = message => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(message) + ")");
      assert.equal((await manage({ type: "importList", name: "domain-cache.txt", text: "destination.test\n" })).ok, true);
      await goInbox();
      await page.evaluate("fetch('https://destination.test/cache-seed', {mode:'no-cors'}).catch(() => null)");
      await until("verified early block entry", () => options.evaluate(
        "chrome.storage.local.get('autoNavigation').then(v=>v.autoNavigation?.hosts.some(x=>x.host==='destination.test'))"));
      await expectBlockedNavigation(other + "/cached", () => page.click("#direct"));
      await controls.review(page, other + "/cached");
      await until("warning for the cached host", () => page.evaluate(
        "document.querySelector('#evidence-list')?.innerText.includes('domain-cache.txt')"));
      assert.equal(count("/cache-seed"), 0);
      assert.equal(count("/cached"), 0);
      await page.click("#warning-back");
      await atInbox();
      await manage({ type: "removeList", name: "domain-cache.txt" });
      await page.click("#direct");
      await until("released link after removing the source", () => count("/cached") === 1);
    });

    await t.test("site ad endpoints stop before the network while regular destinations still load", async () => {
      await set({ enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: [], cosmeticFiltering: false });
      const request = (tab, url) => tab.evaluate("fetch(" + JSON.stringify(url) +
        ",{mode:'no-cors',cache:'no-store'}).then(()=>true,()=>false)");
      const recent = () => options.evaluate("chrome.runtime.sendMessage({type:'getAutoBlocks'})");
      for (const [siteHost, blocked, allowed] of [
        ["www.linkedin.com", "/li/tscp/sct?destinationUrl=local&trackingEvent=test", "/jobs/view/local"],
        ["www.linkedin.com", "/li/tscp/sct?fixture=2", "/_xa/ads"],
        ["www.youtube.com", "/youtubei/v1/player/ad_break?local=1", "/youtubei/v1/player?local=1"],
        ["www.youtube.com", "/api/stats/ads?local=1", "/api/timedtext?local=1"],
        ["www.youtube.com", "/get_midroll_info?local=1", "/watch?v=local&list=test"],
        ["www.youtube.com", "/get_video_info?el=adunit&local=1", "/get_video_info?el=detailpage&local=1"],
        ["www.youtube.com", "https://media.googlevideo.com/initplayback?source=youtube&c=TVHTML5&oad=1",
          "https://media.googlevideo.com/initplayback?source=youtube&c=TVHTML5"],
        [videoHost, adRelay + "/creative", "/media/local"]
      ]) {
        const origin = "https://" + siteHost;
        const tab = await open(origin + "/ad-endpoints-fixture");
        try {
          await until("local fixture on " + siteHost, () => tab.evaluate("document.title === 'Local inbox fixture'"));
          const attempted = new URL(blocked, origin);
          assert.equal(await request(tab, attempted.href), false, attempted.pathname);
          assert.equal(site.hits.some(hit => hit.host === attempted.hostname &&
            hit.path === attempted.pathname + attempted.search), false);
          assert.equal(await request(tab, new URL(allowed, origin).href), true, allowed);
          await until("ad host reported for " + siteHost, async () =>
            (await recent()).entries.some(entry => entry.host === attempted.hostname && entry.kind === "ad"));
        } finally {
          await tab.close();
        }
      }
      await set({ allowlist: ["www.linkedin.com"] });
      const linkedin = await open("https://www.linkedin.com/ad-allowlist-fixture");
      try {
        await until("allowed LinkedIn fixture", () => linkedin.evaluate("document.title === 'Local inbox fixture'"));
        assert.equal(await request(linkedin, "/li/tscp/sct?allowlist-test"), true);
      } finally { await linkedin.close(); }
      await set({allowlist: []});
      const youtube = await open("https://m.youtube.com/watch?v=tracker-fixture");
      try {
        await until("YouTube measurement fixture", () => youtube.evaluate("document.title === 'Local inbox fixture'"));
        const beacons = ["/ytcs/adview", "/ytcs/adinteraction", "/pcs/activeview", "/ptracking",
          "/api/stats/qoe?ns=yt&event=streamingstats", "/youtubei/v1/log_event?alt=json",
          "https://www.youtube-nocookie.com/ptracking?cpn=embed"];
        for (const path of beacons) {
          const url = new URL(path, "https://m.youtube.com");
          assert.equal(await request(youtube, url.href), false, path);
          assert.equal(site.hits.some(hit => hit.host === url.hostname && hit.path === url.pathname + url.search), false);
        }
        await until("YouTube measurement reported as a tracker", async () =>
          (await recent()).entries.some(entry => entry.host === "m.youtube.com" && entry.kind === "tracker"));
        for (const path of ["/results?search_query=local", "/youtubei/v1/get_watch", "/youtubei/v1/player",
          "/youtubei/v1/log_eventual", "/api/timedtext?lang=en", "/api/stats/watchtime/extra", "/api/stats/qoe?event=play",
          "https://media.googlevideo.com/videoplayback"]) {
          const url = new URL(path, "https://m.youtube.com");
          assert.equal(await request(youtube, url.href), true, path);
          assert.ok(site.hits.some(hit => hit.host === url.hostname && hit.path === url.pathname + url.search), path);
        }
        await set({allowlist: ["m.youtube.com", "www.youtube-nocookie.com"]});
        for (const path of beacons) assert.equal(await request(youtube, path), true, path);
      } finally { await youtube.close(); }
      await set({ allowlist: [], cosmeticFiltering: true });
    });

    await t.test("YouTube watch pages can save progress while privacy-enhanced playback telemetry stays blocked", async () => {
      await set({enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: []});
      for (const [pageUrl, allowProgress] of [
        ["https://youtube.com/watch?v=fixture", true],
        ["https://www.youtube.com/watch?v=fixture", true],
        ["https://m.youtube.com/watch?v=fixture", true],
        ["https://youtube-nocookie.com/embed/fixture", false],
        ["https://www.youtube-nocookie.com/embed/fixture", false],
        ["https://www.youtube.com:" + site.port + "/watch?v=fixture", true],
        ["https://www.youtube-nocookie.com:" + site.port + "/embed/fixture", false]
      ]) {
        const tab = await open(pageUrl);
        const host = new URL(pageUrl).host;
        try {
          await until("YouTube progress fixture", () => tab.evaluate("document.title === 'Local inbox fixture'"));
          for (const [path, method, allowed] of [
            ["/api/stats/playback?docid=fixture", "GET", allowProgress],
            ["/api/stats/watchtime?docid=fixture&st=20&et=35", "GET", allowProgress],
            ["/youtubei/v1/log_event?fixture=history", "POST", false],
            ["/api/stats/ads?fixture=history", "GET", false]
          ]) {
            const fetchOptions = JSON.stringify({method, cache: "no-store"});
            const arrived = await tab.evaluate("fetch(" + JSON.stringify(path) + "," + fetchOptions + ").then(r=>r.ok,()=>false)");
            assert.equal(arrived, allowed, host + path);
            assert.equal(site.hits.some(hit => hit.host === host && hit.path === path), allowed, host + path);
          }
        } finally { await tab.close(); }
      }
    });

    await t.test("rapid video changes keep network filtering, inline placements and the current player independent", async () => {
      await set({enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: true, allowlist: [], blocklist: []});
      const tab = await open("https://" + videoHost + "/watch/local-0");
      try {
        await tab.call("Page.bringToFront");
        const ready = index => until("loaded video " + index, () => tab.evaluate(
          "location.pathname === '/watch/local-" + index + "' && document.readyState === 'complete'"));
        await ready(0);
        const outcomes = [];
        for (let i = 1; i <= 8; i++) {
          const start = performance.now();
          await tab.evaluate(`(() => {
            const link = document.createElement('a');
            link.id = 'next-program';
            link.href = '/watch/local-${i}';
            link.textContent = 'Next video';
            if (${i} > 4) link.onclick = event => {
              event.preventDefault();
              history.pushState({}, '', link.href);
              if (${i} === 6) {
                const siteSheet = new CSSStyleSheet();
                siteSheet.replaceSync('#account { padding-left: 13px; }');
                document.adoptedStyleSheets = [siteSheet];
              }
              if (${i} === 7) {
                document.open();
                document.write('<!doctype html><title>Replacement</title><body>Replacement</body>');
                document.close();
              }
            };
            document.body.prepend(link);
          })()`);
          await tab.click("#next-program");
          await ready(i);
          const denied = "/_xa/ads_batch?rapid=" + i;
          const allowed = "/_xa/tabinfo?rapid=" + i;
          await tab.evaluate(`(() => {
            document.body.innerHTML = '<header class="site-header"><div id="adblock_tooltip">' +
              '<div class="warning_block"><div id="adblock_detected_message"><div class="detected-message-header">Notice</div>' +
              '<a href="/offer?type=AdBlock">Offer</a><a href="/support/tickets/new">Support</a></div>' +
              '<div id="adblock_close_button">Close</div></div></div><button id="account">Settings</button></header>' +
              '<video id="program" muted loop controls src="/media/blank.webm"></video>' +
              '<div id="sponsor"><ins data-spot-id="a" data-site-id="b">Ad</ins></div>' +
              '<aside id="rail"><qrzvta><div><style>.rail170000000000${i}{height:90px}</style>' +
              '<div id="creative" class="rail170000000000${i}">Ad</div></div></qrzvta></aside>';
          })()`);
          if (i === 6) {
            await until("route recovery before any playback event", () => tab.evaluate(
              "!document.querySelector('#adblock_tooltip').getClientRects().length && !document.querySelector('ins').getClientRects().length"));
          }
          const results = await tab.evaluate(`(async () => {
            await document.getElementById('program').play();
            return Promise.all(['${denied}', '${allowed}'].map(path => fetch(path).then(r => r.ok, () => false)));
          })()`);
          assert.deepEqual(results, [false, true], "network decisions for video " + i);
          assert.ok(!site.hits.some(hit => hit.host === videoHost && hit.path === denied));
          assert.ok(site.hits.some(hit => hit.host === videoHost && hit.path === allowed));
          await until("decoded video " + i, () => tab.evaluate("document.getElementById('program').currentTime > 0"));
          await new Promise(resolve => setTimeout(resolve, Math.max(0, 960 - (performance.now() - start))));
          const state = await tab.evaluate(`(() => {
            const visible = selector => document.querySelector(selector).getBoundingClientRect().height > 0;
            return ['#program', '#account', 'ins', '#creative', '#adblock_tooltip'].map(visible);
          })()`);
          outcomes.push(state);
          if (i === 6) assert.ok(await tab.evaluate("getComputedStyle(document.getElementById('account')).paddingLeft === '13px'"));
        }
        assert.deepEqual(outcomes, Array.from({length: 8}, () => [true, true, false, false, false]));
        await tab.evaluate(`(async () => {
          document.getElementById('program').pause();
          history.pushState({}, '', '/watch/late');
          const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
          await tick(); await tick(); await tick();
          const theme = new CSSStyleSheet();
          theme.replaceSync('#account { padding-left: 17px }');
          document.adoptedStyleSheets = [theme];
        })()`);
        await until("late theme change without playback, scroll or DOM changes", () => tab.evaluate(`(() => {
          const visible = id => document.getElementById(id).getBoundingClientRect().height > 0;
          return visible('program') && visible('account') && !visible('creative') && !visible('adblock_tooltip') &&
            !document.querySelector('ins').getClientRects().length &&
            getComputedStyle(document.getElementById('account')).paddingLeft === '17px';
        })()`));
        await tab.evaluate(`(() => {
          document.getElementById('rail').outerHTML = '<aside id="fresh"><qrzvta><div><style></style>' +
            '<div id="rotated" class="fresh1700000000000">Ad</div></div></qrzvta></aside>';
        })()`);
        await until("a whole rail mounted after navigation is recognized", () => tab.evaluate(
          "!document.getElementById('rotated').getClientRects().length"));
        await tab.evaluate(`(async () => {
          const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
          const notice = document.getElementById('adblock_tooltip');
          notice.remove();
          document.getElementById('fresh').remove();
          const grid = document.getElementById('sponsor');
          grid.innerHTML = '<div><ins data-spot-id="a" data-site-id="b">Ad</ins></div>'.repeat(48);
          await tick(); await tick();
          for (const slot of grid.children) slot.replaceChildren();
          // Removal records can precede a burst larger than the discovery budget.
          for (let i = 0; i < 200; i++) grid.append(document.createElement('span'));
          grid.insertAdjacentHTML('beforeend', '<div><ins data-spot-id="c" data-site-id="d">Ad</ins></div>');
          await tick(); await tick(); await tick();
          document.adoptedStyleSheets = [document.adoptedStyleSheets[0]];
        })()`);
        await until("recycled reservations release their size observers", () => tab.evaluate(
          "!document.querySelector('ins').getClientRects().length && document.getElementById('program').getClientRects().length > 0"));
      } finally {
        await tab.close();
      }
    });

    await t.test("first-party pre-roll and batch requests are blocked while a video plays", async () => {
      const host = localizedVideoHost;
      await set({ enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: true, allowlist: [] });
      const tab = await open("https://" + host + "/watch/local");
      try {
        await until("local player page", () => tab.evaluate("document.title === 'Local inbox fixture'"));
        await tab.call("Page.bringToFront");
        const tabId = await popup.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(t => t[0].id)");
        const request = path => tab.evaluate("fetch(" + JSON.stringify(path) + ",{cache:'no-store'}).then(r=>r.ok,()=>false)");
        const ads = ["/_xa/ads?placement=pre", "/_xa/ads_batch?slots=two", "/_xa/deep-ssp?local=1"];
        for (const path of ads) {
          assert.equal(await request(path), false);
          assert.ok(!site.hits.some(hit => hit.host === host && hit.path === path));
        }
        await until("all first-party ad requests are counted", async () =>
          await popup.evaluate("chrome.action.getBadgeText({tabId:" + tabId + "})") === String(ads.length));
        for (const path of ["/_xa/ads-info", "/_xa/tabinfo", "/_xa/deep-ssp-more", "/li/tscp/sct"]) {
          assert.equal(await request(path), true, path);
          assert.ok(site.hits.some(hit => hit.host === host && hit.path === path));
        }
        await tab.evaluate(`(() => {
          const video = document.createElement('video');
          video.controls = true;
          video.muted = true;
          video.src = '/media/blank.webm';
          document.body.append(video);
          return video.play();
        })()`);
        await until("a visible player decodes a frame and advances", () => tab.evaluate(
          "Array.from(document.querySelectorAll('video')).some(v => v.controls && v.videoWidth === 16 && v.currentTime > 0 && v.getBoundingClientRect().height > 0)"));
        assert.ok(site.hits.some(hit => hit.host === host && hit.path === "/media/blank.webm"));
        const { entries } = await options.evaluate("chrome.runtime.sendMessage({type:'getAutoBlocks'})");
        assert.ok(!entries.some(entry => entry.host === host));
        await set({ allowlist: [host] });
        assert.equal(await request("/_xa/ads_batch?excepted"), true);
        await set({ allowlist: [], blockResources: false });
        assert.equal(await request("/_xa/ads?disabled"), true);
      } finally {
        await tab.close();
        await set({ allowlist: [], blockResources: true });
      }
    });

    await t.test("placement reports and tag containers are blocked only within the protected player",
      () => testPlayerReports({open, set, site, host: localizedVideoHost, popup, options}));

    await t.test("creative clicks and popup navigations stop before the ad relay", async () => {
      await set({ enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: false, allowlist: [], blocklist: [] });
      const popunder = adRelay + "/ads?zone_id=123&redirect=1&format=popunder";
      for (const [source, url, scripted, blocked] of [
        [videoHost, "https://flffetre.net/_z/example", false, true],
        [localizedVideoHost, "https://flffetre.net/_x/example", true, true],
        [videoHost, "https://flffetre.net/_z-preview/example", false, false],
        ["first-load.example", "https://flffetre.net/_x/from-elsewhere", true, false],
        [videoHost, popunder, true, true],
        [localizedVideoHost, popunder.replace("/ads?", "/deep-ssp?") + "&extra=1", false, true],
        [videoHost, popunder + "2", true, false],
        [videoHost, popunder.replace("redirect=1", "redirect=0"), true, false],
        ["first-load.example", popunder, true, false]
      ]) {
        const start = site.hits.length;
        const opener = await open("https://" + source + "/relay-fixture");
        let destination;
        try {
          await until("local relay fixture", () => opener.evaluate("document.title === 'Local inbox fixture'"));
          await opener.evaluate(`(() => {
            const url = ${JSON.stringify(url)};
            const trigger = document.createElement(${scripted ? "'button'" : "'a'"});
            trigger.id = 'visit-relay';
            trigger.textContent = 'Continue';
            if (trigger.localName === 'button') trigger.onclick = () => window.open(url, '_blank', 'noopener');
            else Object.assign(trigger, { href: url, target: '_blank', rel: 'noopener' });
            document.body.append(trigger);
          })()`);
          const known = new Set((await targets()).map(target => target.targetId));
          await opener.click("#visit-relay");
          const next = await until("destination tab", async () =>
            (await targets()).find(target => target.type === "page" && !known.has(target.targetId)));
          destination = await browser.page(next.targetId);
          if (blocked) {
            await until("browser rejects " + url, async () =>
              (await destination.call("Page.getFrameTree")).frameTree.frame.unreachableUrl === url);
          } else {
            await until("ordinary destination loads", () =>
              destination.evaluate("location.href === " + JSON.stringify(url) + " && document.title === 'Local inbox fixture'"));
          }
          assert.equal(site.hits.slice(start).some(hit => "https://" + hit.host + hit.path === url), !blocked, url);
        } finally {
          await destination?.close();
          await opener.close();
        }
      }
      await set({ cosmeticFiltering: true });
    });

    await t.test("advertising requests and cookie sync stop before transmission while consent and account resources load",
      () => testAdPrivacy(open, set, site));

    await t.test("reader telemetry stops before transmission without changing an explicit cookie preference", async () => {
      await set({enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: true, allowlist: [], blocklist: []});
      const tab = await open("https://fr.scribd.com/document/fixture");
      try {
        await until("reader fixture", () => tab.evaluate("document.title === 'Local inbox fixture'"));
        const choice = () => tab.evaluate("fetch('/reader-choice').then(r=>r.text())");
        const event = () => tab.evaluate("fetch('https://wa.scribd.com/log/dd', {mode:'no-cors',cache:'no-store'}).then(()=>true,()=>false)");
        const arrivals = () => site.hits.filter(hit => hit.host === "wa.scribd.com" && hit.path === "/log/dd").length;
        await tab.evaluate("document.body.innerHTML = '<div role=dialog><button id=decline>Decline</button></div>';" +
          "document.getElementById('decline').onclick = () => fetch('/reader-choice', {method:'POST'}).then(()=>document.title='Saved')");
        assert.equal(await choice(), "false");
        assert.equal(await event(), false);
        assert.equal(arrivals(), 0);
        await tab.click("#decline");
        await until("recorded a deliberate choice", () => tab.evaluate("document.title === 'Saved'"));
        await set({blockResources: false});
        assert.equal(await event(), true);
        assert.equal(arrivals(), 1);
        await set({blockResources: true, cosmeticFiltering: false});
        assert.equal(await event(), false);
        assert.equal(arrivals(), 1);
        assert.equal(await choice(), "true");
      } finally {
        await tab.close();
        await set({cosmeticFiltering: true});
      }
    });

    await t.test("conversion tags stop before the network while other resources on each host load", async () => {
      await set({ enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: [] });
      const tab = await open("https://first-load.example/tag-fixture");
      try {
        await until("conversion tag fixture", () => tab.evaluate("document.title === 'Local inbox fixture'"));
        for (const [host, tracker, asset] of conversionPixels) {
          for (const [path, allowed] of [[tracker, false], [asset, true]]) {
            const url = "https://" + host + path;
            assert.equal(await tab.evaluate("fetch(" + JSON.stringify(url) +
              ", {mode:'no-cors', cache:'no-store'}).then(()=>true,()=>false)"), allowed, url);
            assert.equal(site.hits.some(hit => hit.host === host && hit.path === path), allowed, url);
          }
        }
        async function script(path, allowed) {
          const hits = () => site.hits.filter(hit => hit.host === metaHost && hit.path === path).length;
          const before = hits();
          const observed = await tab.evaluate(`new Promise(resolve => {
            const node = document.createElement('script');
            node.onload = () => resolve(node.dataset.ran === 'yes');
            node.onerror = () => resolve(false);
            node.src = ${JSON.stringify("https://" + metaHost + path)};
            document.head.append(node);
          })`);
          assert.equal(observed, allowed, path);
          assert.equal(hits(), before + Number(allowed), path);
        }
        const pixel = "/fr_FR/fbevents.js?version=1";
        await script(pixel, false);
        await script("/fbevents.js", false);
        await script("/en_US/sdk.js", true);
        await script("/en_US/fbevents.js.map", true);
        await set({allowlist: [metaHost]});
        await script(pixel, true);
        await set({blocklist: [metaHost]});
        await script(pixel, false);
        await set({blocklist: [], allowlist: [], blockResources: false});
        await script(pixel, true);
        await set({blockResources: true, allowlist: [conversionPixels[0][0]]});
        await script(pixel, false);
        assert.ok(await tab.evaluate("fetch('https://px.ads.linkedin.com/collect/?exception', {mode:'no-cors'}).then(()=>true,()=>false)"));
      } finally {
        await tab.close();
        await set({allowlist: [], blocklist: [], blockResources: true});
      }
    });

    await t.test("native lookalike rules block address-bar visits before loading and respect an explicit allow", async () => {
      await set({enabled: true, mode: "listed", blockDeceptive: true, allowlist: [], blocklist: []});
      const recent = () => options.evaluate("chrome.runtime.sendMessage({type:'getAutoBlocks'})");
      for (const host of [embeddedFixture, idnFixture, doubleIdnFixture]) {
        const url = "https://" + host + "/lookalike-fixture";
        const reached = () => site.hits.some(hit => hit.host === host && hit.path === "/lookalike-fixture");
        const denied = await page.call("Page.navigate", {url});
        assert.equal(denied.errorText, "net::ERR_BLOCKED_BY_CLIENT");
        assert.equal(reached(), false);
        const rule = host === embeddedFixture ? "56" : "57";
        await controls.review(page, url);
        await until("warning for built-in rule " + rule, () => page.evaluate(
          "document.querySelector('#warning-host')?.textContent === " + JSON.stringify(host) +
          " && document.querySelector('.warning-rule')?.textContent.includes(" + JSON.stringify(rule) + ")"));
        await until("cached deceptive destination", async () =>
          (await recent()).entries.some(entry => entry.host === host && entry.kind === "deceptive"));
        await set({allowlist: [host]});
        await page.call("Page.navigate", {url});
        await until("allowlisted loopback fixture", reached);
      }
      await set({allowlist: []});
    });

    await t.test("popup, options and warning fit narrow touch screens and landscape with a mouse", async () => {
      // Use a real blocked navigation so that both warning actions and rule evidence are present.
      const warning = await open("https://first-load.example/touch-layout");
      try {
        await until("touch fixture loaded", () => warning.evaluate("document.title === 'Local inbox fixture'"));
        const denied = await warning.call("Page.navigate", {url: "https://" + embeddedFixture + "/touch-layout"});
        assert.equal(denied.errorText, "net::ERR_BLOCKED_BY_CLIENT");
        await controls.review(warning, "https://" + embeddedFixture + "/touch-layout");
        await until("touch warning ready", () => warning.evaluate(
          "document.querySelector('.warning-rule')?.checkVisibility() && document.querySelector('#warning-continue')?.checkVisibility()"));
        for (const [tab, name, required] of [
          [popup, "popup", ["#open-settings", "#enable", "#disable"]],
          [options, "options", ["#save-status", "#language", ".protection-option", "#preview-address", "#preview-run", "#import-list", "#restore-backup"]],
          [warning, "warning", ["#warning-host", ".warning-rule", "#warning-back", "#warning-continue"]]
        ]) {
          try {
            const sizes = [[320, 740, true], [360, 740, true], [412, 740, true], [640, 300, false]];
            if (tab === popup) sizes.unshift([190, 600, false]);
            for (const [width, height, touch] of sizes) {
              const label = name + " at " + width + "x" + height;
              await tab.call("Emulation.setTouchEmulationEnabled", {enabled: touch});
              await tab.call("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 2, mobile: true});
              await until(label, () => tab.evaluate("document.documentElement.clientWidth === " + width +
                " && matchMedia('(pointer: coarse)').matches === " + touch));
              const result = await tab.evaluate(`(() => {
                const controls = 'button, a[href], select, textarea, input[type=url], #preview-address, .choice, .check-option, .protection-option';
                const invalid = Array.from(document.querySelectorAll(controls)).filter(node => {
                  if (!node.checkVisibility()) return false;
                  const box = node.getBoundingClientRect();
                  return box.width < 44 || box.height < 44 || box.left < 0 || box.right > document.documentElement.clientWidth;
                }).map(node => node.id || node.className || node.tagName);
                return {
                  hidden: ${JSON.stringify(required)}.filter(selector => !document.querySelector(selector)?.checkVisibility()),
                  overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                  invalid
                };
              })()`);
              assert.deepEqual(result, {hidden: [], overflow: false, invalid: []}, label);
            }
          } finally {
            await tab.call("Emulation.clearDeviceMetricsOverride");
            await tab.call("Emulation.setTouchEmulationEnabled", {enabled: false});
          }
        }
      } finally {
        await warning.close();
      }
    });

    await t.test("site-specific ad slots collapse while adjacent content and players stay visible", () => testSiteCosmetics(open, set));
    await t.test("TV guide ad scripts and reservations stop while schedules and controls remain usable",
      () => testTVGuide(open, set, site));
    await t.test("the IP lookup page releases the ad space and keeps its results and controls", () => testIPLookup(open));
    await t.test("YouTube activates available ad skip controls and preserves ordinary playback", () => testYouTubePlayer(open, set));
    await t.test("YouTube player metadata suppresses the initial ad request and respects live exceptions",
      () => testYouTubePlayerData(open, set, site));
    await t.test("YouTube skips only verified sponsor chapters and allows intentional replay", () => testYouTubeSponsorChapters(open, set));
    await t.test("streaming measurement and ad requests stop while playback endpoints stay reachable",
      () => testStreamingRequests(open, set, site));
    await t.test("streaming VODs skip marked sponsor chapters and keep ordinary playback and live controls",
      () => testStreamingChapters(open, set));
    await t.test("Dailymotion only activates an available player skip control and preserves the program",
      () => testDailymotionSkip(open, set));
    await t.test("publisher and embedded player exceptions apply independently while playback continues",
      () => testEmbeddedException(open, set));
    await t.test("IT-Connect reserves no ad space around its article and sidebar when cleanup is active", () => testReservedSpaces(open, set));
    await t.test("the options page exports and restores a complete local settings file", () =>
      testSettingsTransfer(browser, options, set, temp, site.subscription));

    await t.test("allowed request bursts complete with protection on and off", async () => {
      const tab = await open("https://first-load.example/performance-fixture");
      try {
        await until("request burst fixture", () => tab.evaluate("document.title === 'Local inbox fixture'"));
        const samples = {on: [], off: []};
        for (const [round, active] of [false, true, true, false, false, true, true, false].entries()) {
          await set({enabled: active, mode: "listed", blockResources: true});
          const before = site.hits.length;
          const elapsed = await tab.evaluate(`(async () => {
            const start = performance.now();
            await Promise.all(Array.from({length: 100}, async (_, n) => {
              const response = await fetch('/ordinary-resource?round=${round}&n=' + n, {cache:'no-store'});
              if (!response.ok) throw new Error('Allowed request failed');
              await response.text();
            }));
            return performance.now() - start;
          })()`);
          assert.equal(site.hits.slice(before).filter(hit => hit.path.startsWith("/ordinary-resource?")).length, 100);
          if (round >= 2) samples[active ? "on" : "off"].push(elapsed);
        }
        const median = list => list.sort((a, b) => a - b)[1].toFixed(1);
        t.diagnostic("Median for 100 allowed loopback requests, 3 warm runs: enabled " +
          median(samples.on) + " ms, disabled " + median(samples.off) + " ms");
      } finally {
        await tab.close();
        await set({enabled: true});
      }
    });

    for (const preset of [...site.presets, ...categoryFixtures]) {
      await t.test(preset.id + " alone blocks listed subresources and navigations until removal", async () => {
        await set({enabled: true, mode: "listed", blockResources: true, blockDeceptive: false, blocklist: [], allowlist: []});
        await testPresetFiltering(preset, site, open, options, selectValue, listRecords);
      });
    }

    await t.test("the real toolbar attributes one blocked request to each of the 18 category sources", () =>
      testCategoryDiagnostics(browser, options, open, targets, extensionUrl, set, site, listRecords));

    await t.test("all twelve HTTPS presets import through the options page and survive reopening", async () => {
      // Returning from the probe tabs refreshes the list panel and temporarily disables its controls.
      await options.call("Page.bringToFront");
      await until("visible list controls ready for import", () => options.evaluate(
        "document.visibilityState === 'visible' && document.querySelector('#import-list:enabled') !== null"));
      for (const [index, preset] of presetIds.entries()) {
        await selectValue("#list-source", preset);
        await options.click("#import-list");
        // Poll the DOM so the worker is free to compile a large catalog.
        await until("imported " + preset, () => options.evaluate(
          "document.querySelectorAll('#imported-lists li').length === " + (index + 1) +
          " && !document.getElementById('import-editor').disabled"), 60000);
      }
      const records = await listRecords();
      assert.equal(records.length, presetIds.length);
      assert.ok(records.some(r => r.blocked > 256));
      for (const preset of site.presets) {
        const url = new URL(preset.address);
        const record = records.find(item => item.name === url.host + url.pathname);
        assert.equal(record.blocked, preset.domainCount);
        if (process.env.NETWARDEN_PRESET_FIXTURES) {
          if (!preset.starter) assert.ok(record.blocked > (preset.id === "stevenblack" ? 10000 : 100000));
          t.diagnostic(JSON.stringify(record));
        }
      }
      const reopened = await open(extensionUrl + "/options.html");
      try {
        await until("saved imported sources", () =>
          reopened.evaluate("document.querySelectorAll('#imported-lists li').length === " + presetIds.length));
        // Dates and long source names must wrap before the localized remove action.
        for (const width of [1280, 481, 360]) {
          await reopened.call("Emulation.setDeviceMetricsOverride", {width, height: 900, deviceScaleFactor: 1, mobile: false});
          const failures = await reopened.evaluate(`(() => {
            const failed = [];
            for (const language of Object.keys(NetwardenPageMessages)) {
              NetwardenListsPanel.localize(language);
              const buttons = document.querySelectorAll('#imported-lists button[aria-label]');
              const clipped = [...buttons].some(button => {
                const text = document.createRange();
                text.selectNodeContents(button);
                return text.getClientRects().length !== 1 || button.scrollWidth > button.clientWidth;
              });
              if (buttons.length !== ${presetIds.length} || clipped || document.documentElement.scrollWidth > innerWidth) {
                failed.push(language);
              }
            }
            return failed;
          })()`);
          assert.deepEqual(failures, [], "Subscription actions must fit at width " + width);
        }
      } finally { await reopened.close(); }
    });

    await t.test("all twelve installed filter lists round-trip with their original summaries", () => testCatalogTransfer(options, presetIds.length));

    await t.test("saving each interface language localizes settings and fits the toolbar panel", async () => {
      await popup.call("Emulation.setDeviceMetricsOverride", {
        width: 360, height: 600, deviceScaleFactor: 1, mobile: false
      });
      await set({ language: "auto" });
      await until("automatic language selected", () => options.evaluate("document.querySelector('#language').value === 'auto'"));
      const languages = await options.evaluate("Array.from(document.querySelectorAll('#language option[lang]'), option => option.value)");
      assert.deepEqual(languages.toSorted(), ["de", "en", "es", "fr", "it", "nl", "pl", "pt"]);
      for (const language of languages) {
        await selectValue("#language", language);
        await saved();
        assert.equal(await options.evaluate("document.documentElement.lang"), language);
        await until("localized popup in " + language, () =>
          popup.evaluate("document.documentElement.lang === " + JSON.stringify(language)));
        assert.equal((await settings()).settings.language, language);
        assert.equal(await popup.evaluate("document.body.scrollWidth <= document.documentElement.clientWidth"), true);
      }
    });

    const reloadScenario = packed
      ? "a signed same-version reload preserves the draft and protects newly opened pages"
      : "open tabs regain protection after an update without replacing the draft or its selection";
    await t.test(reloadScenario, async () => {
      await set({ enabled: true, mode: "external", cosmeticFiltering: true, allowlist: [], blocklist: [] });
      const backgroundTab = await open("https://first-load.example/sharing/compose");
      const tab = await open("https://www.linkedin.com/sharing/compose");
      const errors = [];
      let extensionWorld;
      const stopContexts = tab.on("Runtime.executionContextCreated", ({ context }) => {
        if (context.name === id || context.origin === extensionUrl) extensionWorld = context.id;
      });
      const unsubscribe = tab.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
        errors.push(exceptionDetails.exception?.description || exceptionDetails.text);
      });
      // Check a real form submission without moving focus from the user's draft.
      const guardReady = page => until("active guard in the existing document", () => page.evaluate(`(() => {
        const probe = document.querySelector('#probe');
        if (!probe) return false;
        delete probe.dataset.received;
        probe.requestSubmit();
        return !probe.dataset.received;
      })()`));
      try {
        await tab.call("Runtime.enable");
        await guardReady(backgroundTab);
        await guardReady(tab);
        await tab.call("Page.bringToFront");
        await tab.click("#draft");
        await tab.call("Input.insertText", { text: "My unfinished post" });
        await tab.evaluate("document.querySelector('#draft').setSelectionRange(3, 13, 'backward')");
        const draftState = () => tab.evaluate(`(() => {
          const draft = document.querySelector('#draft');
          return [performance.timeOrigin, document.activeElement === draft, draft.value,
            draft.selectionStart, draft.selectionEnd, draft.selectionDirection];
        })()`);
        const before = await draftState();
        assert.deepEqual(before.slice(1), [true, "My unfinished post", 3, 13, "backward"]);
        const previousWorld = extensionWorld;
        assert.ok(previousWorld, "Chromium reported an isolated extension world");
        const runtimeId = () => tab.call("Runtime.evaluate", {
          expression: "chrome.runtime?.id", contextId: previousWorld, returnByValue: true
        });
        assert.equal((await runtimeId()).result.value, id);
        // Let DevTools acknowledge the command before the reload destroys the popup.
        await popup.evaluate("setTimeout(() => chrome.runtime.reload(), 0); true");
        await until("invalidated content script", async () => (await runtimeId()).result.value !== id);
        // Chromium reports an unpacked reload as an update. Reloading a signed
        // package at the same version does not dispatch the update event.
        if (!packed) {
          await guardReady(tab);
          await guardReady(backgroundTab);
        }
        assert.deepEqual(await draftState(), before);
        await tab.call("Input.insertText", { text: "finished" });
        for (const type of ["keyDown", "keyUp"]) {
          await tab.call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
            text: type === "keyDown" ? "\r" : "" });
        }
        await tab.click("#compose button");
        assert.equal(await tab.evaluate("document.querySelector('#draft').value"), "My finished post");
        assert.equal(await tab.evaluate("document.querySelector('#compose').dataset.submissions"), "2");
        assert.equal(site.hits.filter(hit => hit.host === "www.linkedin.com" && hit.path === "/sharing/compose").length, 1);
        const statusPage = await open(extensionUrl + "/options.html");
        await until("updated extension page", () => statusPage.evaluate("!!globalThis.chrome?.runtime?.id"));
        const protectedTab = packed ? await open("https://first-load.example/sharing/compose") : tab;
        await guardReady(protectedTab);
        await protectedTab.call("Page.bringToFront");
        const tabId = await statusPage.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(t => t[0].id)");
        const badge = () => statusPage.evaluate("chrome.action.getBadgeText({ tabId:" + tabId + " })");
        const start = Number(await badge());
        for (const increment of [1, 2]) {
          await protectedTab.click("#closed-host");
          assert.equal(await protectedTab.evaluate("document.querySelector('#closed-host').dataset.clicked"), undefined);
          await until("one block per trusted click", async () => Number(await badge()) === start + increment);
        }
        assert.equal(await protectedTab.evaluate("document.querySelectorAll('[data-netwarden-notice=blocked]').length"), 1);
        if (packed) await protectedTab.close();
        await statusPage.close();
        assert.deepEqual(errors, []);
      } finally {
        stopContexts();
        unsubscribe();
        await tab.close();
        await backgroundTab.close();
      }
    });
  } finally {
    try { if (browser) await browser.close(); }
    finally {
      await sockets?.close();
      if (server) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
      await rm(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
