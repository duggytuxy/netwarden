import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

// The browser suite maps these hostnames to its own loopback HTTPS fixture.
const fixtures = [
  {
    host: "www.linkedin.com",
    markup: '<aside class="right-rail-ad-banner" id="slot"><a href="/li/tscp/sct?sample=1">Ad</a></aside>' +
      '<aside class="ad-banner-container" id="mixed"><a id="sponsor" href="https://www.linkedin.com/li/tscp/sct/?example=1">Ad</a>' +
      '<a id="job" href="/jobs/view/1">Job</a></aside>' +
      '<a id="other" href="/li/tscp/sct-more?example=1">Other path</a>' +
      '<a id="foreign" href="https://other.example/li/tscp/sct?example=1">Another service</a>',
    hidden: ["slot", "sponsor"], visible: ["mixed", "job", "other", "foreign"]
  },
  {
    host: "www.youtube.com",
    markup: '<video id="player" controls></video>' +
      '<ytd-rich-item-renderer id="slot"><div id="content"><ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer></div></ytd-rich-item-renderer>' +
      '<ytd-rich-item-renderer id="mixed"><a id="video" href="/watch?v=sample">Video</a>' +
      '<ytd-ad-slot-renderer id="sponsor">Ad</ytd-ad-slot-renderer></ytd-rich-item-renderer>',
    hidden: ["slot", "sponsor"], visible: ["player", "mixed", "video"]
  },
  {
    host: "www.youporn.com",
    markup: '<video id="player" controls></video>' +
      '<div class="ad-container" id="slot"><div data-ad-zone="local">Ad</div></div>' +
      '<aside id="panel"><a class="ad-remove">Ad settings</a><div data-ad-zone="sample">Ad</div></aside>' +
      '<aside id="mixed"><a class="ad-remove">Ad settings</a><a href="/content" id="ordinary">Page</a></aside>' +
      '<div id="ts_ad_native_sample">Sponsored placement</div>',
    hidden: ["slot", "panel", "ts_ad_native_sample"], visible: ["player", "mixed", "ordinary"]
  },
  {
    host: "first-load.example",
    markup: '<a href="/li/tscp/sct?sample=1" id="link">Link</a><ytd-ad-slot-renderer id="card">Card</ytd-ad-slot-renderer>' +
      '<div data-ad-zone="sample" id="zone">Section</div>',
    hidden: [], visible: ["link", "card", "zone"]
  }
];

export async function testSiteCosmetics(open, set) {
  await set({ enabled: true, mode: "listed", cosmeticFiltering: true, allowlist: [], blocklist: [] });
  for (const { host, markup, hidden, visible } of fixtures) {
    const url = "https://" + host + "/local-cosmetic-test";
    const page = await open(url);
    try {
      await until("local fixture on " + host, () => page.evaluate(
        "location.href === " + JSON.stringify(url) + " && document.title === 'Local inbox fixture'"));
      await page.evaluate("document.body.innerHTML = " + JSON.stringify(markup + '<div data-ad-slot="sample" id="ready">Ad</div>'));
      await until("active cosmetic stylesheet on " + host, () => page.evaluate(
        "document.getElementById('ready').getClientRects().length === 0"));
      const displayed = await page.evaluate("Object.fromEntries(Array.from(document.querySelectorAll('[id]'), " +
        "node => [node.id, node.getClientRects().length > 0]))");
      for (const id of hidden) assert.equal(displayed[id], false, host + " should hide " + id);
      for (const id of visible) assert.equal(displayed[id], true, host + " should preserve " + id);
    } finally {
      await page.close();
    }
  }
}

export async function testReservedSpaces(open, set) {
  const host = "www.it-connect.fr";
  await set({enabled: true, mode: "listed", cosmeticFiltering: false, allowlist: [], blocklist: []});
  const page = await open("https://" + host + "/local-cosmetic-test");
  try {
    await until("IT-Connect layout fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
    // The article places a separate Ezoic reservation after a marker. Its
    // display and margins use inline !important. The in-article slot shares
    // a paragraph with text and the sidebar may populate after first paint.
    await page.evaluate(`(() => {
      document.body.innerHTML = '<header id="menu">Menu</header><main id="cm-content"><span id="ezoic-pub-ad-placeholder-117" class="ezoic-adpicker-ad"></span>' +
        '<span data-ez-ph-id="117" style="display:block!important; min-height:90px; margin:25px auto 50px!important"></span>' +
        '<nav id="crumbs">Navigation</nav><div style="display:flex"><article><h1>Article title</h1><p id="story"><span data-ez-ph-id="132" style="display:block!important;min-height:250px"></span>Editorial text <a href="/news">Source</a></p></article>' +
        '<aside id="rail"><h2>Guides &amp; Tutorials</h2><a href="/guide">Guide</a></aside></div></main>';
      const late = document.createElement('span');
      late.dataset.ezPhId = '201';
      late.style.cssText = 'display:block!important;min-height:250px;margin-bottom:32px!important';
      document.querySelector('#rail').prepend(late);
    })()`);
    const measure = () => page.evaluate(`(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('#story').childNodes[1]);
      return {gap:rect('#crumbs').top - rect('#menu').bottom, body:rect('#story').height,
        sidebar:rect('#rail h2').top - rect('#rail').top, text:range.getBoundingClientRect().width,
        content:['#menu','#crumbs','article h1','#story a','#rail h2','#rail a'].every(s => rect(s).height > 0)};
    })()`);
    const original = await measure();
    assert.ok(original.gap >= 165 && original.body >= 250 && original.sidebar >= 250);
    const collapsed = async () => {
      const result = await measure();
      return result.gap <= 1 && result.body < 50 && result.sidebar < 50 && result.text > 0 && result.content;
    };
    await set({cosmeticFiltering: true});
    await until("top, paragraph and late sidebar slots collapse while editorial text stays visible", collapsed);
    await set({allowlist: [host]});
    await until("original article layout on an allowed site", async () => (await measure()).gap === original.gap);
    await set({allowlist: []});
    await until("cosmetic layout after removing the exception", collapsed);
    await set({cosmeticFiltering: false});
    await until("restored original reservations", async () => (await measure()).sidebar === original.sidebar);
  } finally {
    await page.close();
    await set({cosmeticFiltering: true, allowlist: []});
  }
}
