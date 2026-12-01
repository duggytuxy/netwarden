import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

// The browser suite maps these hostnames to its own loopback HTTPS fixture.
const spotlight = '<div id="ads-container" data-creative="urn:li:sponsoredCreative:42">' +
  '<section class="da-card-creative"><h2>Example sponsored card</h2>' +
  '<a href="/li/tscp/sct?test=1">Ad destination</a></section></div>';
const spotlightDocument = '<!doctype html><meta name="adType" content="spotlight-right-rail">' +
  '<meta name="pageKey" content="d_flagship3_profile_view_base">' + spotlight;
// This local child can report its own layout across the browser's origin boundary.
export const foreignSpotlightFixture = spotlightDocument + `<script>
  window.addEventListener('message', event => {
    if (event.source === parent && event.origin === 'https://www.linkedin.com' && event.data === 'measure') {
      parent.postMessage({ height: document.querySelector('#ads-container').getBoundingClientRect().height }, event.origin);
    }
  });
</script>`;
const fixtures = [
  {
    host: "www.linkedin.com",
    markup: '<aside class="right-rail-ad-banner" id="slot"><a href="/li/tscp/sct?sample=1">Ad</a></aside>' +
      '<aside class="ad-banner-container" id="mixed"><a id="sponsor" href="https://www.linkedin.com/li/tscp/sct/?example=1">Ad</a>' +
      '<a id="job" href="/jobs/view/1">Job</a></aside>' +
      '<a id="other" href="/li/tscp/sct-more?example=1">Other path</a>' +
      '<a id="foreign" href="https://other.example/li/tscp/sct?example=1">Another service</a>' + spotlight +
      '<section id="profile"><h2>Profile language</h2><a href="/public-profile">Public profile and URL</a></section>',
    hidden: ["slot", "sponsor", "ads-container"], visible: ["mixed", "job", "other", "foreign", "profile"]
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
      '<div data-ad-zone="sample" id="zone">Section</div>' + spotlight,
    hidden: [], visible: ["link", "card", "zone", "ads-container"]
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
  await testSpotlightFrame(open, set);
}

async function testSpotlightFrame(open, set) {
  const page = await open("https://www.linkedin.com/in/example-owner/");
  try {
    await until("LinkedIn layout fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate(`(() => {
      document.body.innerHTML = '<aside><section id="profile"><h2>Profile language</h2>' +
        '<a href="/public-profile">Public profile and URL</a></section>' +
        '<div id="reservation" style="min-height:250px"><iframe id="rail-frame" width="300" height="250"></iframe></div>' +
        '<div id="following">Account settings</div></aside>';
      document.getElementById('rail-frame').srcdoc = ${JSON.stringify(spotlightDocument)};
    })()`);
    const layout = () => page.evaluate(`(() => {
      const rect = id => document.getElementById(id).getBoundingClientRect();
      const frame = document.getElementById('rail-frame');
      return {
        profile: rect('profile').height, gap: rect('following').top - rect('profile').bottom,
        frame: rect('rail-frame').height, creativeLoaded: !!frame.contentDocument?.querySelector('.da-card-creative')
      };
    })()`);
    const collapsed = async () => {
      const s = await layout();
      return s.creativeLoaded && s.profile > 0 && s.gap < 1 && s.frame === 0;
    };
    const shown = async () => {
      const s = await layout();
      return s.profile > 0 && s.gap >= 250 && s.frame >= 250;
    };
    await until("Spotlight card and its late iframe reservation disappear", collapsed);
    await page.evaluate(`(() => {
      history.pushState({}, '', '/in/example-member/');
      const replacement = document.createElement('iframe');
      replacement.id = 'rail-frame';
      replacement.width = '300';
      replacement.height = '250';
      replacement.srcdoc = ${JSON.stringify(spotlightDocument)};
      document.getElementById('rail-frame').replaceWith(replacement);
      document.querySelector('#profile h2').textContent = 'Member profile';
    })()`);
    await until("a second profile's new Spotlight frame collapses after same-tab navigation", collapsed);
    assert.ok(await page.evaluate("document.querySelector('#profile a').getClientRects().length > 0 && location.pathname === '/in/example-member/'"));
    await set({allowlist: ["www.linkedin.com"]});
    await until("allowlisting restores the ad frame and its reservation", shown);
    await set({allowlist: []});
    await until("removing the exception hides the confirmed ad", collapsed);
    await set({cosmeticFiltering: false});
    await until("turning off cosmetic filtering restores the frame", shown);
    await set({cosmeticFiltering: true});
    await until("turning cosmetics back on hides the ad again", collapsed);
    await page.evaluate("document.getElementById('rail-frame').srcdoc = '<!doctype html><h2>Profile settings</h2>'");
    await until("a reused frame displaying ordinary settings is visible", async () =>
      await shown() && await page.evaluate("document.getElementById('rail-frame').contentDocument?.querySelector('h2')?.textContent === 'Profile settings'"));
    await page.evaluate(`(() => {
      const frame = document.getElementById('rail-frame');
      window.measureForeign = () => frame.contentWindow.postMessage('measure', 'https://destination.test');
      window.addEventListener('message', event => {
        if (event.source === frame.contentWindow && event.origin === 'https://destination.test') {
          window.foreignHeight = event.data.height;
        }
      });
      frame.removeAttribute('srcdoc');
      frame.src = 'https://destination.test/local-spotlight-frame';
    })()`);
    const foreignHeight = () => page.evaluate("measureForeign(); window.foreignHeight");
    await until("the confirmed creative inside a third-party iframe is hidden", async () => await foreignHeight() === 0);
    await set({allowlist: ["www.linkedin.com"]});
    await until("allowlisting the LinkedIn parent restores the third-party card", async () => await foreignHeight() > 0);
    await set({allowlist: []});
    await until("removing the parent exception hides the third-party card", async () => await foreignHeight() === 0);
  } finally {
    await page.close();
    await set({cosmeticFiltering: true, allowlist: []});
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
