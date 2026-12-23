import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { until } from "./chromium.mjs";

// The browser suite maps these hostnames to its own loopback HTTPS fixture.
const spotlight = '<div id="ads-container" data-creative="urn:li:sponsoredCreative:42">' +
  '<section class="da-card-creative"><h2>Example sponsored card</h2>' +
  '<a href="/li/tscp/sct?test=1">Ad destination</a></section></div>';
const spotlightDocument = '<!doctype html><meta name="adType" content="spotlight-right-rail">' +
  '<meta name="pageKey" content="d_flagship3_profile_view_base">' + spotlight;
const workWithUs = `<div id="react-root" data-ssr-props='{"contentType":"SAS_DYNAMIC_AD_FOLLOW_COMPANY","creative":"urn:li:sponsoredCreative:42"}'>` +
  '<main id="wwu-container" data-testid="wwu-profile-and-company-container" aria-label="Work With Us Container" style="width:300px;height:250px">' +
  '<p>Company updates</p><a data-testid="wwu-profile-and-company-container__cta" href="https://www.linkedin.com/li/tscp/sct?test=1">Follow</a>' +
  '<div data-testid="promoted-badge"><button data-testid="promoted-badge__button">Ad options</button></div></main></div>';
const workWithUsDocument = '<!doctype html><title>Work With Us</title>' + workWithUs;
// This profile slot exposes its ad controls in the parent, even with an empty frame.
function feedbackSlot(id) {
  return `<div id="${id}-shell"><div id="${id}-reservation">` +
    `<iframe id="${id}-frame" src="about:blank" width="300" height="250" scrolling="no" title="publicité"></iframe>` +
    '<dialog><button data-dialog-dismiss></button><div><header><h2>Ad options</h2></header>' +
    '<div data-testid="dialog-content"><button>Hide this ad</button></div></div></dialog>' +
    '<dialog><button data-dialog-dismiss></button><div><form><div data-testid="dialog-content"><fieldset>' +
    '<input type="radio" name="reason" value="MemberDisinterestReason_ANNOYING_OR_NOT_INTERESTING">' +
    '<input type="radio" name="reason" value="MemberDisinterestReason_SEEN_TOO_OFTEN">' +
    '</fieldset></div></form></div></dialog></div></div>';
}
const profileAds = [
  {name: "Spotlight", cardId: "ads-container", path: "/local-spotlight-frame", document: spotlightDocument},
  {name: "Work With Us", cardId: "wwu-container", path: "/local-work-with-us-frame", document: workWithUsDocument}
];

// Each local child reports its own card height across the browser's origin boundary.
export const foreignProfileAds = new Map(profileAds.map(ad => [ad.path, ad.document + `<script>
  window.addEventListener('message', event => {
    if (event.source === parent && event.origin === 'https://www.linkedin.com' && event.data === 'measure') {
      parent.postMessage({ height: document.getElementById(${JSON.stringify(ad.cardId)}).getBoundingClientRect().height }, event.origin);
    }
  });
</script>`]));
foreignProfileAds.set("/local-preview-frame", '<!doctype html><a href="/settings/">Account settings</a>');
const notice = '<div id="adblock_tooltip"><div class="warning_block" id="notice">' +
  '<div id="adblock_detected_message"><div class="detected-message-header">Ad blocker detected</div>' +
  '<a href="/offer?type=AdBlock">Offer</a></div><div id="adblock_close_button"><i>Close</i></div></div></div>';
const reader = '<div data-testid="sticky-wrapper"><button id="toolbar" data-e2e="doc-reader-toolbar">Page</button></div>' +
  '<div id="adhesion" class="rotating" style="position:fixed;bottom:0;min-height:90px">' +
  '<div data-e2e="dismissible-ad-header-scribd_adhesion"><button>Dismiss ad</button></div></div>' +
  '<div id="document_container"><div class="outer_page_container">' +
  '<article id="first" class="outer_page" style="height:960px">First page</article>' +
  '<div id="insert" class="between_page_portal_root" style="min-height:143px"><div><div>' +
  '<a href="/oauth/signup?offer=1" data-google-interstitial="false" data-google-vignette="false">Offer</a></div></div></div>' +
  '<article id="second" class="outer_page" style="height:960px">Second page</article>' +
  '<div class="between_page_portal_root"><a id="related" href="/document/other">Related reading</a></div></div></div>' +
  '<div id="sidebar"><div id="rail"><div><div data-e2e="dismissible-ad-header-scribd_sidebar">Ad</div></div></div>' +
  '<div data-testid="sticky-wrapper"><div data-e2e="recommender-list" id="recommendations">Recommendations</div></div></div>' +
  '<div class="mixed"><div data-e2e="dismissible-ad-header-scribd_adhesion">Ad</div>' +
  '<div role="dialog" id="access"><button id="login">Sign in to continue</button></div></div>';
const readerAds = ["adhesion", "insert", "rail"];
const readerControls = ["first", "second", "related", "recommendations", "toolbar", "access", "login"];
const publishers = [
  ["www.lemonde.fr", '<div class="ds-ad-slot-ctn"><p>Ad</p><div class="dfp-slot ds-ad-slot" data-format="wide"></div></div>'],
  ["www.lefigaro.fr", '<div class="fig-ad-content" data-format="top"><div data-figtag="wide"></div></div>'],
  ["www.7sur7.be", '<div class="advertising-container-top"><div><div class="dfp-space"><div class="dfp" data-advert-orig-id="a"></div></div></div></div>'],
  ["www.clubic.com", '<div class="ad-container"><div class="ad-content" data-slot="a"><div data-optidigital-slot="a">' +
    '<a href="/provider" class="optidigital-brand-logo-link">Vendor</a></div></div></div>'],
  ["www.theverge.com", '<div class="m-ad m-ad__dynamic_ad_unit" data-concert-ads-name="wide"></div>'],
  ["www.theguardian.com", '<div class="top-banner-ad-container"><aside class="ad-slot-container" data-ad-slot="wide"></aside></div>'],
  ["www.marmiton.org", '<div class="adslot__container"><div class="adslot__content" data-ad="top"></div></div>'],
  ["www.allocine.fr", '<div class="main-banner"><div id="dfp-masthead" class="ad-masthead ad-item"></div></div>'],
  ["www.techradar.com", '<div class="widget-ads" data-widget-type="a"><div data-ads-type="wide"></div></div>']
];
const fixtures = [
  {host: "fr.scribd.com", markup: reader, hidden: readerAds, visible: readerControls},
  {host: "scribd.com.example", markup: reader + notice, hidden: [], visible: [...readerControls, ...readerAds, "notice"]},
  {
    host: "www.linkedin.com",
    markup: '<aside class="right-rail-ad-banner" id="slot"><a href="/li/tscp/sct?sample=1">Ad</a></aside>' +
      '<aside class="ad-banner-container" id="mixed"><a id="sponsor" href="https://www.linkedin.com/li/tscp/sct/?example=1">Ad</a>' +
      '<a id="job" href="/jobs/view/1">Job</a></aside>' +
      '<a id="other" href="/li/tscp/sct-more?example=1">Other path</a>' +
      '<a id="foreign" href="https://other.example/li/tscp/sct?example=1">Another service</a>' + spotlight +
      workWithUs + '<section id="profile"><h2>Profile language</h2><a href="/public-profile">Public profile and URL</a>' +
      '<a id="follow" href="/company/example/">Follow</a><span id="badge" data-testid="promoted-badge">Label</span></section>',
    hidden: ["slot", "sponsor", "ads-container", "wwu-container"], visible: ["mixed", "job", "other", "foreign", "profile", "follow", "badge"]
  },
  {
    host: "www.youtube.com",
    markup: '<video id="player" controls></video>' +
      '<ytd-rich-item-renderer id="slot"><div id="content"><ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer></div></ytd-rich-item-renderer>' +
      '<ytd-rich-item-renderer id="mixed"><a id="video" href="/watch?v=sample">Video</a>' +
      '<ytd-ad-slot-renderer id="sponsor">Ad</ytd-ad-slot-renderer></ytd-rich-item-renderer>' +
      '<ytd-rich-item-renderer id="paid-card"><ytd-promoted-video-renderer>Ad</ytd-promoted-video-renderer></ytd-rich-item-renderer>' +
      '<ytd-promoted-sparkles-text-search-renderer id="paid-search">Ad</ytd-promoted-sparkles-text-search-renderer>' +
      '<ytd-companion-slot-renderer id="rail"><ytd-action-companion-ad-renderer id="companion">Ad</ytd-action-companion-ad-renderer>' +
      '<button id="playlist">Playlist</button></ytd-companion-slot-renderer>',
    hidden: ["slot", "sponsor", "paid-card", "paid-search", "companion"], visible: ["player", "mixed", "video", "rail", "playlist"]
  },
  {
    host: "m.youtube.com",
    markup: '<ytm-companion-slot id="mobile-slot"><ytm-companion-ad-renderer>Offer</ytm-companion-ad-renderer></ytm-companion-slot>' +
      '<ytm-companion-slot id="mixed"><ytm-companion-ad-renderer id="mobile-ad">Offer</ytm-companion-ad-renderer>' +
      '<a href="/watch?v=sample" id="related">Another video</a></ytm-companion-slot>',
    hidden: ["mobile-slot", "mobile-ad"], visible: ["mixed", "related"]
  },
  {
    host: "www.youporn.com",
    markup: notice + '<div id="security" class="warning_block">Account warning</div><video id="player" controls></video>' +
      '<div class="ad-container" id="slot"><div data-ad-zone="local">Ad</div></div>' +
      '<aside id="panel"><a class="ad-remove">Ad settings</a><div data-ad-zone="sample">Ad</div></aside>' +
      '<aside id="mixed"><a class="ad-remove">Ad settings</a><a href="/content" id="ordinary">Page</a></aside>' +
      '<div id="ts_ad_native_sample">Sponsored placement</div>' +
      '<div class="playWrapper"><div id="videoWrapper" style="position:relative;width:320px;height:180px"><video controls></video>' +
      '<button id="player-control" style="position:absolute;bottom:0;left:0">Player control</button>' +
      '<div id="pb_template" hidden style="position:absolute;inset:0;background:#111"><div id="pb_block" style="height:100%">' +
      '<div id="pb_top"><button id="pb_close_button">Close</button></div>' +
      '<div id="pb_content"><iframe class="pb_iframe" width="300" height="60"></iframe></div>' +
      '<button id="pb_bottom" class="resume_button">Resume</button></div></div></div>' +
      '<div id="beside-player"><ins class="adsbytrafficjunky">Sponsor</ins></div></div>' +
      '<div id="rail"><div class="top_bottom_wrapper"><ins data-spot-id="a" data-site-id="b">Ad one</ins>' +
      '<ins data-spot-id="c" data-site-id="b">Ad two</ins></div></div>' +
      '<div class="full-row-thumbs" id="grid"><div class="video-box pc" id="paid-tile">' +
      '<ins data-spot-id="demo" data-site-id="local">Promotion</ins></div>' +
      '<article class="video-box pc" id="tile"><a href="/watch/local">Video</a></article></div>' +
      '<ul><li class="js_paidTab" id="promo"><a class="js_tracking-link">Sponsor</a><a class="tabs_addon">Info</a></li>' +
      '<li class="js_paidTab" id="menu"><a class="js_tracking-link" id="paid-link">Partner</a><a id="library" href="/browse">Library</a></li></ul>' +
      '<ul><li id="rotated"><a data-event="header_paid_tabs">Offer</a><a class="tabs_addon">Info</a></li></ul>' +
      '<div class="upgradeButtonContainer"><span><a id="upgradeButton" href="/_xa/ads?zone_id=1">Offer</a>' +
      '<a class="tabs_addon" id="offer-info">Info</a><a href="/account" id="account">Account</a></span></div>' +
      '<ins data-spot-id="annotation" id="annotation">Updated description</ins>',
    hidden: ["notice", "adblock_tooltip", "slot", "panel", "ts_ad_native_sample", "beside-player", "rail", "paid-tile",
      "promo", "paid-link", "rotated", "upgradeButton", "offer-info"],
    visible: ["security", "player", "videoWrapper", "grid", "tile", "mixed", "ordinary", "menu", "library", "annotation", "account"]
  },
  {
    host: "fr.youporn.com",
    markup: '<div id="tile" class="video-box pc"><ins id="inventory" data-spot-id="local" data-site-id="demo">Ad</ins></div>' +
      '<article id="ordinary" class="video-box pc"><a href="/watch/local">Video</a></article>',
    hidden: ["tile", "inventory"], visible: ["ordinary"]
  },
  {
    host: "first-load.example",
    markup: '<a href="/li/tscp/sct?sample=1" id="link">Link</a><ytd-ad-slot-renderer id="card">Card</ytd-ad-slot-renderer>' +
      '<div data-ad-zone="sample" id="zone">Section</div><ins data-spot-id="a" data-site-id="b" id="annotation">Update</ins>' + spotlight + workWithUs + feedbackSlot("ad"),
    hidden: [], visible: ["link", "card", "zone", "annotation", "ads-container", "wwu-container", "ad-frame"]
  }
];

export async function testSiteCosmetics(open, set) {
  await set({ enabled: true, mode: "listed", cosmeticFiltering: true, allowlist: [], blocklist: [] });
  for (const { host, markup, hidden, visible } of fixtures) {
    const url = "https://" + host + (host === "www.linkedin.com" ? "/in/example-owner/" : "/local-cosmetic-test");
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
      if (host === "fr.scribd.com") await testReader(page, set, host);
      if (host === "www.linkedin.com") {
        const probe = await readFile(new URL("./late-profile.js", import.meta.url), "utf8");
        assert.equal(await page.evaluate("(" + probe + ")()"), true);
        const containers = await readFile(new URL("./profile-containers.js", import.meta.url), "utf8");
        const check = state => page.evaluate("(" + containers + ")(" + JSON.stringify(state) + ")");
        assert.equal(await check("exercise"), true);
        for (const [patch, state] of [
          [{cosmeticFiltering: false}, "shown"], [{cosmeticFiltering: true}, "hidden"],
          [{allowlist: [host]}, "shown"], [{allowlist: []}, "hidden"]
        ]) {
          await set(patch);
          assert.equal(await check(state), true);
        }
        await testProfileFeedbackSlot(page, set);
        await testLinkedInFeed(page, set);
      }
      if (host === "www.youtube.com") {
        await testYouTubeLayout(page, set);
        await testYouTubePanels(page, set);
      }
      if (host === "first-load.example") {
        await testDismissibleNotices(page, set, host);
        await testProviderSlots(page, set);
        await testEnhancedSlots(page);
        await page.evaluate(`document.body.insertAdjacentHTML("beforeend",
          '<amp-sticky-ad id="sticky" style="display:block;min-height:90px"><style></style>' +
          '<amp-embed type="doubleclick">Ad</amp-embed></amp-sticky-ad><div class="ad-slot">' +
          '<ins id="responsive" data-ad-client="ca-pub-42" data-ad-slot="sample">Ad</ins>' +
          '<a id="editorial" href="/articles">More articles</a></div>' +
          '<amp-embed type="video" id="embed">Video</amp-embed><ins data-ad-slot="note" id="revision">Amendment</ins>')`);
        assert.deepEqual(await page.evaluate(`["sticky", "responsive", "editorial", "embed", "revision"]
          .map(id => !!document.getElementById(id).getClientRects().length)`), [false, false, true, true, true]);
      }
      if (host === "www.youporn.com") {
        await page.evaluate(`(() => {
          const panel = document.getElementById("pb_template");
          window.showPauseAd = () => { panel.hidden = false; };
          for (const id of ["player-control", "pb_close_button", "pb_bottom"]) {
            document.getElementById(id).onclick = () => { document.body.dataset.clicked = id; panel.hidden = true; };
          }
        })()`);
        for (const id of ["player-control", "pb_close_button", "pb_bottom"]) {
          assert.ok(await page.evaluate("document.getElementById('pb_bottom').getClientRects().length === 0"));
          await page.evaluate("showPauseAd()");
          assert.ok(await page.evaluate("document.getElementById('pb_content').getClientRects().length === 0"));
          await page.click("#" + id);
          assert.equal(await page.evaluate("document.body.dataset.clicked"), id);
        }
        await set({cosmeticFiltering: false});
        await page.evaluate("showPauseAd()");
        await until("disabling cosmetics restores the pause ad frame", () => page.evaluate(
          "document.querySelector('#pb_content .pb_iframe').getBoundingClientRect().height >= 60"));
        await set({cosmeticFiltering: true});
        await testEmbeddedCreatives(page, set);
        await testDetectionNotice(page, set);
      }
      if (host === "fr.youporn.com") {
        const height = id => page.evaluate("document.getElementById(" + JSON.stringify(id) + ").getBoundingClientRect().height");
        await page.evaluate("document.getElementById('tile').insertAdjacentHTML('beforeend', '<a id=\"next\" href=\"/next\">Play next</a>')");
        await until("a reused tile keeps its new navigation link while the ad stays hidden", async () =>
          await height("next") > 0 && await height("inventory") === 0);
        await set({allowlist: [host]});
        await until("allowlisting restores the ad inventory", async () => await height("inventory") > 0);
        await set({allowlist: []});
        await until("removing the exception hides the inventory again", async () => await height("inventory") === 0);
      }
    } finally {
      await page.close();
    }
  }
  for (const [host, markup] of publishers) await testPublisher(open, host, markup);
  for (const ad of profileAds) await testProfileFrame(open, set, ad);
}

async function testPublisher(open, host, markup) {
  const page = await open("https://" + host + "/publisher");
  try {
    await until("publisher content", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate("document.body.innerHTML = " + JSON.stringify(
      '<style>main>div {min-height:250px}</style><main>' + markup + '</main><button id="outside">Read</button>'));
    const layout = () => page.evaluate("['main > div', '#outside'].map(s=>document.querySelector(s).getBoundingClientRect().height>0)");
    await until(host + " drops the ad reservation", async () => !(await layout())[0]);
    assert.deepEqual(await layout(), [false, true]);
    await page.evaluate("document.querySelector('main > div').insertAdjacentHTML('beforeend', '<a href=\"/article\">Article</a>')");
    assert.deepEqual(await layout(), [true, true], host + " preserves new editorial content");
  } finally {
    await page.close();
  }
}

async function testProviderSlots(page, set) {
  const layout = () => page.evaluate("Array.from(document.querySelectorAll('#provider-test [id]'), n=>n.getClientRects().length>0)");
  await page.evaluate("document.body.insertAdjacentHTML('beforeend'," + JSON.stringify(
    '<section id="provider-test"><div class="ad-placeholder" id="large"><div id="inner">' +
    '<ins id="revive" data-revive-zoneid="1" data-revive-id="a">Ad</ins></div></div>' +
    '<div id="native" data-ea-publisher="demo" data-ea-type="text">Ad</div>' +
    '<div id="yandex_rtb_R-A-123">Ad</div><ins id="unfilled" data-ad-client="ca-pub-demo" data-ad-status="unfilled">Ad</ins>' +
    '<amp-embed id="amp" type="adskeeper" data-widget="demo" data-website="test">Ad</amp-embed>' +
    '<div class="ad-placement" id="mixed"><ins data-revive-id="demo">Note</ins><a href="/read">Read</a></div>' +
    '<div id="control" data-ad-unit="reused"><button>Play</button></div><div id="notice-region" aria-live="polite" class="ad-container">Status</div>' +
    '<div id="partial" data-ea-publisher="demo">Article</div></section>') + ")");
  assert.deepEqual(await layout(), [false, false, false, false, false, false, false, true, true, true, true]);
  await page.evaluate("document.getElementById('inner').insertAdjacentHTML('afterbegin','<button>Open</button>')");
  assert.deepEqual((await layout()).slice(0, 3), [true, true, false]);
  await set({cosmeticFiltering: false});
  await until("restored provider slots", async () => (await layout()).every(Boolean));
  await set({cosmeticFiltering: true});
  await until("reactivated provider rules", async () => !(await layout())[2]);
  await page.evaluate("document.getElementById('native').innerHTML = '<button>Keep</button>'");
  assert.equal((await layout())[3], true, "provider markup recycled as an interactive widget");
  // Chromium collapses frames rejected by DNR. Isolate the cosmetic verdict
  // by loading these advertising and lookalike paths on the loopback server.
  await set({blockResources: false});
  await page.evaluate("document.getElementById('provider-test').innerHTML = " + JSON.stringify(
    '<iframe id="ad" src="https://securepubads.g.doubleclick.net/gampad/ads?fixture"></iframe>' +
    '<iframe id="adsense" src="//googleads.g.doubleclick.net/pagead/ads"></iframe>' +
    '<iframe id="similar" src="https://securepubads.g.doubleclick.net/gampad/ads-guide"></iframe>' +
    '<iframe id="embedded" src="https://first-load.example/?next=https://googleads.g.doubleclick.net/pagead/ads"></iframe>' +
    '<iframe id="override" src="https://googleads.g.doubleclick.net/pagead/ads" srcdoc="Preferences"></iframe>' +
    '<aside id="reused" class="ad-slot-container" data-ad-slot="a"><iframe srcdoc="Player"></iframe></aside>' +
    '<div id="alert" data-ad-unit="live"><p role="alert">Important message</p></div>' +
    '<button id="empty" class="ad-container" aria-label="Settings"></button>' +
    '<div id="label" class="ad-slot" data-ad-slot="confirmed">Ad</div>'));
  try {
    assert.deepEqual(await layout(), [false, false, true, true, true, true, true, true, false]);
  } finally {
    await page.evaluate("document.getElementById('provider-test').remove()");
    await set({blockResources: true});
  }
}

function visibleIds(page, ids) {
  return page.evaluate(JSON.stringify(ids) +
    ".filter(id => document.getElementById(id).getBoundingClientRect().height > 0)");
}

export async function testIPLookup(open) {
  const page = await open("https://whatsmyip.com/");
  try {
    await until("local IP lookup", () => page.evaluate("document.title === 'Local inbox fixture'"));
    const apply = await cosmeticFilter(page);
    const railAd = '<div class="ad-label">Advertisement</div>' +
      '<div class="holidAds wmi-ad-slot" data-ad-unit="rail" data-ad-format="banner"></div>';
    const markup = `
      <style>.home-top-ad,.ad-region,.wmi-ad-slot {min-height:120px}
        .page-layout {display:grid;grid-template-columns:360px 120px;width:480px}
        main.container {max-width:360px}</style>
      <div class="home-top-ad" id="top"><aside class="ad-region" id="region">
        <div class="ad-label" id="label">Advertisement</div>
        <div class="holidAds wmi-ad-slot" id="slot" data-ad-unit="top" data-ad-format="auto"></div>
      </aside></div>
      <div class="ad-label" id="plain">Label</div>
      <div class="page-layout with-ads">
        <main class="container"><output id="result">192.0.2.1</output><button id="refresh">Refresh</button></main>
        <div class="ad-rail" id="rail"><aside class="ad-region" id="first">${railAd}</aside>
          <aside class="ad-region" id="second">${railAd}</aside></div>
      </div>`;
    const offset = () => page.evaluate("document.querySelector('main').offsetLeft - document.querySelector('.page-layout').offsetLeft");
    const slots = ["top", "region", "label", "slot", "rail", "first", "second"];
    const content = ["plain", "result", "refresh"];
    for (const level of ["balanced", "enhanced"]) {
      await apply(level);
      await page.evaluate("document.body.innerHTML = " + JSON.stringify(markup));
      assert.deepEqual(await visibleIds(page, [...slots, ...content]), content, level);
      await page.evaluate("document.querySelectorAll('.holidAds').forEach(node => node.classList.remove('holidAds'))");
      assert.deepEqual(await visibleIds(page, [...slots, ...content]), content, level);
      assert.equal(await offset(), 60, level);
      await page.evaluate(`document.getElementById('rail').insertAdjacentHTML('beforeend',
        '<aside class="ad-region" id="extra"><div class="ad-label" id="standalone">Result</div></aside>')`);
      assert.deepEqual(await visibleIds(page, ["standalone", "first", "second"]), ["standalone"], level);
      assert.equal(await offset(), 0, level);
      await page.evaluate("document.getElementById('extra').remove()");
      assert.equal(await offset(), 60, level);
      await page.evaluate(`document.getElementById('second').innerHTML = '<output id="reused">192.0.2.2</output>'`);
      assert.deepEqual(await visibleIds(page, ["reused", "first"]), ["reused"], level);
      assert.equal(await offset(), 0, level);
      await page.evaluate(`document.getElementById('region').insertAdjacentHTML('beforeend', '<button id="choice">Decline</button>')`);
      assert.deepEqual(await visibleIds(page, ["choice", "slot"]), ["choice"], level);
      await apply(level, {cosmeticFiltering: false});
      assert.deepEqual(await visibleIds(page, slots), slots, level);
    }
  } finally {
    await page.close();
  }
}

const guide = "https://www.programme-tv.net";
// Whether the script should execute when the guide requests it.
export const tvGuideScripts = new Map([
  [guide + "/scds/advertising-core/5.240.0/core-ads.js", false],
  ["https://html-load.com/_runtime~app/fixture.js", true],
  ["https://www.wysistat.com/ws.jsa", false],
  ["https://www.googletagmanager.com/gtm.js?id=GTM-GUIDE", false],
  ["https://www.datadoghq-browser-agent.com/eu1/v5/datadog-rum.js", false],
  [guide + "/scds/sourcepoint/6.44.0/sourcepoint.esm.min.js", true],
  [guide + "/scds/gql-factory/1.0.0/gql-factory.esm.min.js", true]
]);

export async function testTVGuide(open, set, site) {
  async function scripts(page, filtered) {
    for (const [url, allowed] of tvGuideScripts) {
      const start = site.hits.length;
      const ran = await page.evaluate(`new Promise(resolve => {
        const script = document.createElement('script');
        script.onload = script.onerror = () => {
          script.remove();
          resolve(script.dataset.executed === 'yes');
        };
        script.src = ${JSON.stringify(url)};
        document.head.append(script);
      })`);
      const hits = site.hits.slice(start).filter(hit => "https://" + hit.host + hit.path === url);
      assert.deepEqual(hits.map(hit => hit.method), !filtered || allowed ? ["GET"] : [], url);
      assert.equal(ran, !filtered || allowed, url);
    }
  }
  const markup = `
    <style>.grid {display:grid;grid-template-columns:1fr 240px}
      .gridRow-ad,.epgSidebar,.ads-content,.containerAds {min-height:180px}</style>
    <div id="skin" class="ads-content coreads-skin-wrapper"><div class="ads-tabletDesktop">
      <div class="containerAds"><div class="innerAds">
        <div class="ads-placeholder"><span class="ads-text">Advertisement</span></div>
      </div></div></div></div>
    <div class="grid"><div class="grid-rows">
      <a id="show" href="/show">Film</a>
      <div id="row" class="gridRow-ad"><div class="gridRow-ads ads-mobile">
        <div id="lazy" class="containerAds"><div class="ads-lazyload" data-ads-core></div></div></div></div>
    </div><div id="rail" class="epgSidebar"><div class="ads-tabletDesktop">
      <div class="containerAds"><div class="ads-core-placer" data-ads-core></div></div></div></div></div>
    <div id="native" class="containerAds"><div class="OUTBRAIN" data-widget-id="SF_1"></div></div>
    <div class="prisma-player" data-ads-core><video id="player" controls></video></div>
    <div class="containerAds"><div class="ads-core-placer" data-ads-core></div><button id="choice">Decline</button></div>
    <div id="plain" class="containerAds">Guide</div>
    <header><a id="search" class="headerTopbar-searchButton" data-lemrock-search href="/search">Search</a></header>
    <div id="lemrock-edito-launcher-bubble" data-lemrock-component="edito-launcher-bubble" style="height:100px"></div>
    <div id="lemrock-chat" data-lemrock-component="chat"><button>Close</button></div>`;
  const slots = ["skin", "row", "rail", "native"];
  const content = ["show", "player", "choice", "plain", "search", "lemrock-chat"];
  const bubble = ["lemrock-edito-launcher-bubble"];
  await set({enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: true,
    allowlist: [], pausedSites: [], blocklist: []});
  const page = await open(guide + "/guide");
  try {
    await until("local TV guide", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await scripts(page, true);
    const apply = await cosmeticFilter(page);
    const gap = () => page.evaluate("document.querySelector('.grid').clientWidth - document.querySelector('.grid-rows').offsetWidth");
    for (const level of ["balanced", "enhanced"]) {
      await apply(level);
      await page.evaluate("document.body.innerHTML = " + JSON.stringify(markup));
      assert.deepEqual(await visibleIds(page, [...slots, ...content]), content, level);
      assert.deepEqual(await visibleIds(page, bubble), [], level);
      await page.evaluate("document.getElementById('search').parentElement.inert = true");
      assert.deepEqual(await visibleIds(page, bubble), bubble, level);
      await page.evaluate("document.getElementById('search').parentElement.inert = false");
      await page.evaluate("document.getElementById('search').setAttribute('aria-disabled', 'true')");
      assert.deepEqual(await visibleIds(page, bubble), bubble, level);
      await page.evaluate("document.getElementById('search').removeAttribute('aria-disabled')");
      await page.evaluate("document.getElementById('lemrock-edito-launcher-bubble').innerHTML = '<button>Open</button>'");
      assert.deepEqual(await visibleIds(page, bubble), bubble, level);
      await page.evaluate("document.getElementById('lemrock-edito-launcher-bubble').replaceChildren()");
      assert.deepEqual(await visibleIds(page, bubble), [], level);
      await page.evaluate("document.getElementById('search').hidden = true");
      assert.deepEqual(await visibleIds(page, bubble), bubble);
      assert.equal(await gap(), 0, level);
      await page.evaluate(`
        document.querySelector('#rail .ads-core-placer').innerHTML = '<a id="paid" rel="nofollow Sponsored" href="/offer">Offer</a>';`);
      assert.deepEqual(await visibleIds(page, ["paid", "rail", "show"]), ["show"], level);
      assert.equal(await gap(), 0, level);
      await page.evaluate("document.getElementById('paid').removeAttribute('rel')");
      assert.deepEqual(await visibleIds(page, ["paid", "rail"]), ["paid", "rail"], level);
      assert.equal(await gap(), 240, level);
      await page.evaluate(`
        document.getElementById('paid').remove();
        document.body.insertAdjacentHTML('beforeend', '<div class="grid"><div id="last" class="grid-rows">Film</div>' +
          '<div id="end" class="epgSidebar">   </div></div>');`);
      const endGap = () => page.evaluate("document.getElementById('last').parentNode.clientWidth - document.getElementById('last').offsetWidth");
      assert.equal(await endGap(), 0, level);
      await page.evaluate("document.getElementById('end').innerHTML = '<p>More news</p>'");
      assert.equal(await endGap(), 240, level);
      await page.evaluate(`document.getElementById('end').innerHTML =
        '<div id="ads-12" class="containerAds ads-paveBas"></div>'`);
      assert.equal(await endGap(), 0, level);
      await page.evaluate("document.getElementById('ads-12').innerHTML = '<iframe title=Guide></iframe>'");
      assert.equal(await endGap(), 240, level);
      await page.evaluate(`document.getElementById('last').parentNode.remove();
        document.querySelector('#rail .ads-core-placer').innerHTML = '<p id="guide-note">Details</p>'`);
      assert.deepEqual(await visibleIds(page, ["guide-note"]), ["guide-note"], level);
      assert.equal(await gap(), 240, level);
      await page.evaluate("document.getElementById('guide-note').remove()");
      await page.evaluate("document.getElementById('rail').setAttribute('role', 'link')");
      assert.deepEqual(await visibleIds(page, ["rail"]), ["rail"], level);
      assert.equal(await gap(), 240, level);
      await page.evaluate("document.getElementById('rail').removeAttribute('role')");
      await page.evaluate("document.getElementById('lazy').classList.add('prisma-player')");
      assert.deepEqual(await visibleIds(page, ["lazy", "row"]), ["lazy", "row"], level);
      await page.evaluate("document.getElementById('lazy').classList.remove('prisma-player')");
      for (const damage of ["disabled", "removed", "empty", "scroll"]) {
        await page.evaluate(`(() => {
          const owned = document.adoptedStyleSheets.find(s => Array.from(s.cssRules).some(r => r.cssText.includes(".epgSidebar")));
          const other = new CSSStyleSheet();
          other.replaceSync("#show { font-weight: 700 }");
          document.adoptedStyleSheets = [owned, other];
          if ("${damage}" === "disabled") owned.disabled = true;
          if (["removed", "scroll"].includes("${damage}")) document.adoptedStyleSheets = [other];
          if ("${damage}" === "empty") owned.replaceSync("");
        })()`);
        assert.equal(await gap(), 240, damage);
        if (damage === "scroll") {
          await page.evaluate("document.body.style.minHeight = '300vh'; window.scrollTo(0, window.scrollY ? 0 : 120)");
        } else {
          await page.evaluate("history.replaceState(null, '', '?guide=" + damage + "')");
        }
        await until("guide styling restored after " + damage, async () => await gap() === 0);
        assert.equal(await page.evaluate("getComputedStyle(document.getElementById('show')).fontWeight"), "700");
        assert.equal(await page.evaluate("document.adoptedStyleSheets.length"), 2);
      }
      await page.evaluate(`document.getElementById('lazy').insertAdjacentHTML('beforeend', '<a id="story" href="/news">News</a>');
        document.getElementById('rail').insertAdjacentHTML('beforeend', '<button id="next">Next</button>')`);
      assert.deepEqual(await visibleIds(page, ["story", "next"]), ["story", "next"], level);
      assert.equal(await gap(), 240, level);
    }
    await page.evaluate("document.getElementById('search').hidden = false");
    await apply("essential");
    assert.deepEqual(await visibleIds(page, [...slots, ...bubble]), [...slots, ...bubble]);
    await apply("balanced");
    assert.deepEqual(await visibleIds(page, bubble), []);
    await set({cosmeticFiltering: false, blockResources: false});
    await until("original TV guide reservations", async () => (await visibleIds(page, slots)).length === slots.length);
    await page.evaluate("document.getElementById('next').remove(); document.getElementById('story').remove()");
    await page.evaluate("history.replaceState(null, '', '?guide=off')");
    assert.equal(await gap(), 240);
    assert.deepEqual(await visibleIds(page, [...slots, ...bubble]), [...slots, ...bubble]);
    assert.equal(await page.evaluate("document.adoptedStyleSheets.length"), 1);
    await scripts(page, false);
  } finally {
    await page.close();
    await set({cosmeticFiltering: true, blockResources: true});
  }
}

async function cosmeticFilter(page) {
  // Exercise the real isolated document directly. Only the toolbar can save
  // a per-site preference; this fixture never writes a preference.
  const {frameTree} = await page.call("Page.getFrameTree");
  let contextId;
  const stop = page.on("Runtime.executionContextCreated", ({context}) => {
    if (context.auxData?.frameId === frameTree.frame.id && context.origin.startsWith("chrome-extension://")) {
      contextId = context.id;
    }
  });
  try {
    await page.call("Runtime.enable");
    assert.ok(contextId, "NETwarden content script is installed");
  } finally { stop(); }
  async function apply(filterLevel, patch = {}) {
    const settings = {enabled: true, cosmeticFiltering: true, filterLevel, ...patch};
    const {result, exceptionDetails} = await page.call("Runtime.evaluate", {contextId, returnByValue: true,
      expression: "NetwardenCosmetic.apply({...NetwardenPolicy.defaults(),..." + JSON.stringify(settings) +
        "},location);NetwardenCosmetic.summary()"});
    assert.equal(exceptionDetails, undefined, result.description);
    return result.value;
  }
  return apply;
}

async function testEnhancedSlots(page) {
  const apply = await cosmeticFilter(page);
  const before = await apply("balanced");
  const markup = '<section id="adaptive-fixture">' +
    '<div id="adaptive" data-ad-unit-id="rail" data-ad-size="300x250" style="min-height:250px"></div>' +
    '<div id="one" data-ad-unit-id="rail"></div><div id="two" data-ad-size="300x250"></div>' +
    '<div id="consent" role="dialog" data-ad-position="sticky" data-ad-format="fluid"></div>' +
    '<ins id="adaptive-responsive" data-ad-client="ca-pub-demo" data-ad-format="auto"></ins>' +
    '<div class="ad-banner" id="adaptive-box" style="min-height:180px">' +
    '<iframe id="adaptive-frame" title="3rd party ad content" data-google-container-id="1"></iframe></div>' +
    '<iframe id="title-only" title="3rd party ad content"></iframe>' +
    '<ins class="adsbygoogle" id="ordinary-ad"></ins></section>';
  const layout = () => page.evaluate("Array.from(document.querySelectorAll('#adaptive-fixture [id]'), n=>n.getClientRects().length>0)");
  const enhanced = [false, true, true, true, false, false, false, true, false];
  const balanced = [true, true, true, true, true, true, true, true, false];
  await page.evaluate("document.body.insertAdjacentHTML('beforeend'," + JSON.stringify(markup) + ")");
  try {
    assert.deepEqual(await layout(), balanced);
    const summary = await apply("enhanced");
    assert.deepEqual(await layout(), enhanced);
    assert.deepEqual(summary, {hidden: before.hidden + 4, enhanced: 3, limited: false});
    await page.evaluate("document.querySelector('#adaptive').innerHTML = '<button>Accept</button>';" +
      "document.querySelector('#adaptive-frame').srcdoc = 'Player'");
    assert.deepEqual(await layout(), [true, true, true, true, false, true, true, true, false]);
    await page.evaluate("document.querySelector('#adaptive').replaceChildren();" +
      "document.querySelector('#adaptive-frame').removeAttribute('srcdoc')");
    assert.deepEqual(await layout(), enhanced);
    await page.evaluate("document.querySelector('#adaptive').removeAttribute('data-ad-unit-id')");
    assert.equal((await layout())[0], true);
    await page.evaluate("document.querySelector('#adaptive').setAttribute('data-gpt-slot','top')");
    assert.deepEqual(await layout(), enhanced);
    for (const patch of [{allowlist: ["first-load.example"]}, {enabled: false}, {cosmeticFiltering: false}, {filterLevel: "essential"}]) {
      assert.deepEqual(await apply("enhanced", patch), {hidden: 0, enhanced: 0, limited: false});
      assert.ok((await layout()).every(Boolean));
      await apply("enhanced");
      assert.deepEqual(await layout(), enhanced);
    }
  } finally {
    await apply("balanced");
    assert.deepEqual(await layout(), balanced);
    await page.evaluate("document.querySelector('#adaptive-fixture').remove()");
  }
}

async function testDismissibleNotices(page, set, host) {
  const banner = '<aside class="adblock-banner"><p class="adblock-message">Ad blocker detected</p>' +
    '<button data-dismiss="adblock">Dismiss</button></aside>';
  await page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(
    '<section id="notices">' + banner + '<div role="dialog">' + banner + '</div>' +
    '<form>' + banner + '</form><div data-consent>' + banner + '</div><div aria-live="polite">' +
    banner + '</div><div>' + banner.replace('data-dismiss="adblock"', 'data-dismiss="other"') + '</div></section>')})`);
  const layout = () => page.evaluate("Array.from(document.querySelectorAll('#notices aside'), e => !!e.getClientRects().length)");
  const filtered = [false, true, true, true, true, true];
  assert.deepEqual(await layout(), filtered);
  for (const attribute of ["hidden", "disabled", "aria-disabled", "aria-hidden"]) {
    const button = "document.querySelector('#notices aside button')";
    await page.evaluate(button + ".setAttribute('" + attribute + "', 'true')");
    assert.ok((await layout()).every(Boolean));
    await page.evaluate(button + ".removeAttribute('" + attribute + "')");
    assert.deepEqual(await layout(), filtered);
  }
  for (const html of ['<a href="/continue">Continue</a>', '<input type="date">', '<button>Confirm age</button>',
    '<select></select>', '<details><summary>Privacy</summary></details>', '<span role="link">Continue</span>']) {
    await page.evaluate("document.querySelector('#notices aside').insertAdjacentHTML('beforeend'," + JSON.stringify(html) + ")");
    assert.ok((await layout()).every(Boolean));
    await page.evaluate("document.querySelector('#notices aside').lastElementChild.remove()");
    assert.deepEqual(await layout(), filtered);
  }
  for (const [field, value, reset] of [["pausedSites", [host], []], ["enabled", false, true],
    ["cosmeticFiltering", false, true], ["allowlist", [host], []]]) {
    await set({[field]: value});
    await until("notices return for " + field, async () => (await layout()).every(Boolean));
    await set({[field]: reset});
    await until("dismissible banner hides again", async () => !(await layout())[0]);
    assert.deepEqual(await layout(), filtered);
  }
  await page.evaluate("document.getElementById('notices').remove()");
}

async function testDetectionNotice(page, set) {
  // The HTML parser repairs the nested support link. Rotating link classes
  // and a later header replacement must not affect the control or the player.
  const alert = '<header class="site-header"><div id="adblock_tooltip" class="clearfix">' +
    '<div class="warning_block"><div id="adblock_detected_message">' +
    '<div class="detected-message-header">Ad blocker detected</div>' +
    '<a class="random" href="https://offers.example.test/premium_signup?type=AdBlock">Offer ' +
    '<a href="https://support.example.test/support/tickets/new" target="_blank"><u>Support</u></a></a></div>' +
    '<div id="adblock_close_button"><i class="icon-thin-x">Close</i></div></div></div>' +
    '<button id="account">Account</button></header><video id="program" controls></video>';
  await page.evaluate("document.body.innerHTML = " + JSON.stringify(alert));
  const layout = () => page.evaluate(`(() => {
    const height = selector => document.querySelector(selector).getBoundingClientRect().height > 0;
    return ['#adblock_tooltip', '#adblock_detected_message', '#adblock_close_button',
      '#account', '#program'].map(height);
  })()`);
  const filtered = [false, false, false, true, true];
  assert.deepEqual(await layout(), filtered);
  await page.evaluate(`(() => {
    const old = document.querySelector('#adblock_tooltip');
    const replacement = old.cloneNode(true);
    replacement.querySelector('a').className = 'rotated';
    replacement.querySelector('.warning_block').prepend(document.createElement('template'));
    replacement.querySelector('.warning_block').append(document.createElement('script'));
    for (const node of [replacement, replacement.firstElementChild]) {
      node.style.cssText = 'display:block !important; height:48px !important; visibility:visible !important';
    }
    replacement.onclick = () => { document.body.dataset.noticeClicked = 'true'; };
    old.replaceWith(replacement);
  })()`);
  assert.deepEqual(await layout(), filtered);
  for (const marker of ['data-consent', 'data-paywall', 'aria-live']) {
    await page.evaluate(`document.querySelector('.warning_block').setAttribute('${marker}', 'polite')`);
    assert.ok((await layout()).every(Boolean));
    await page.evaluate(`document.querySelector('.warning_block').removeAttribute('${marker}')`);
  }
  await page.evaluate("document.querySelector('.warning_block').append(document.createElement('button'))");
  assert.ok((await layout()).every(Boolean));
  await page.evaluate("document.querySelector('.warning_block > button').remove()");
  await set({cosmeticFiltering: false});
  await until("restored video header", async () => (await layout()).every(Boolean));
  await set({cosmeticFiltering: true});
  await until("reapplied video header rule", async () => !(await layout())[1]);
  assert.equal(await page.evaluate("document.body.dataset.noticeClicked"), undefined);
  await page.evaluate("document.body.innerHTML = " + JSON.stringify(notice));
  const visible = id => page.evaluate("!!document.getElementById(" + JSON.stringify(id) + ").getClientRects().length");
  assert.equal(await visible("notice"), false);
  await page.evaluate("document.querySelector('#notice a').href = '/continue'");
  assert.equal(await visible("notice"), true);
  await page.evaluate("document.querySelector('#notice a').href = '/offer?type=AdBlock'");
  assert.equal(await visible("notice"), false);
  await page.evaluate("document.getElementById('adblock_close_button').hidden = true");
  assert.equal(await visible("notice"), true);
  await page.evaluate("document.getElementById('adblock_close_button').hidden = false");
  assert.equal(await visible("notice"), false);
  await page.evaluate("document.querySelector('#adblock_tooltip').appendChild(document.createElement('button')).textContent = 'Settings'");
  assert.equal(await visible("adblock_tooltip"), true);
  await page.evaluate("document.body.appendChild(document.querySelector('#notice'))");
  assert.equal(await visible("notice"), false);
  await set({cosmeticFiltering: false});
  await until("restored notice", () => visible("notice"));
  await set({cosmeticFiltering: true});
  await until("hidden notice", async () => !await visible("notice"));
  await page.evaluate("document.getElementById('adblock_close_button').remove()");
  assert.equal(await visible("notice"), true);
  await page.evaluate("document.body.innerHTML = " + JSON.stringify(notice) +
    "; document.querySelector('#adblock_detected_message').appendChild(document.createElement('form'))");
  assert.equal(await visible("notice"), true);
}

async function testReader(page, set, host) {
  const layout = () => page.evaluate("(() => {" +
    "const rect = id => document.getElementById(id).getBoundingClientRect();" +
    "return [rect('second').top - rect('first').bottom, rect('adhesion').height, rect('toolbar').height > 0]})()");
  assert.deepEqual(await layout(), [0, 0, true]);
  await page.evaluate("document.getElementById('adhesion').insertAdjacentHTML('beforeend', '<a href=\"/next\">Next</a>')");
  assert.ok(await page.evaluate("document.querySelector('#adhesion a').getBoundingClientRect().height > 0"));
  await page.evaluate("document.querySelector('#adhesion a').remove();document.getElementById('adhesion').setAttribute('role','dialog')");
  assert.equal((await layout())[1], 90);
  await page.evaluate("document.getElementById('adhesion').removeAttribute('role')");
  assert.equal((await layout())[1], 0);
  await page.evaluate("window.scrollTo(0, 780);document.getElementById('insert').replaceChildren()");
  await page.evaluate("document.getElementById('insert').innerHTML = '<div data-e2e=\"dismissible-ad-header-reader\">Ad</div>'");
  assert.deepEqual(await layout(), [0, 0, true]);
  assert.ok(await page.evaluate("scrollY > 0"));
  for (const [field, value, reset] of [["allowlist", [host], []], ["pausedSites", [host], []],
    ["cosmeticFiltering", false, true], ["enabled", false, true]]) {
    await set({[field]: value});
    await until("restored reader slots for " + field, async () => (await layout())[0] === 143);
    assert.deepEqual(await layout(), [143, 90, true]);
    await set({[field]: reset});
    await until("collapsed reader slots for " + field, async () => (await layout())[0] === 0);
  }
  await page.evaluate("document.getElementById('insert').innerHTML = '<button>Next page</button>'");
  assert.deepEqual(await layout(), [143, 0, true]);
}

async function testLinkedInFeed(page, set) {
  const badge = '<span data-testid="promoted-badge">Promoted</span>';
  const link = '<a href="/li/tscp/sct?campaign=local">Offer</a>';
  const signals = badge + link;
  const post = 'class="feed-shared-update-v2"';
  const markup = `
    <main style="height:420px;overflow:hidden">
      <div id="label" ${post}>${badge}<a href="/li/tscp/sct-more">Other route</a></div>
      <ul><li id="paid-item" data-is-sponsored="true">Placement</li></ul>
      <div id="paid-post" data-view-name="feed-full-update">${signals}Paid post</div>
      <div id="paid-card" ${post}>${signals}Paid card</div>
      <div id="paid-component" componentkey="item:urn:li:sponsoredContentV2:123">Placement</div>
      <ul><li id="organic" data-is-sponsored="false">Update</li></ul>
      <div id="unpaid" componentkey="item:urn:li:sponsoredContentV2-other">Article</div>
      <div id="shared" ${post}>${link}Shared link</div>
      <div id="quoted" ${post}><article>${signals}Quoted article</article></div>
      <div ${post}>${signals}<div id="reply" role="textbox">Draft reply</div></div>
      <div id="draft" ${post} contenteditable="true">${signals}Draft post</div>
      <div ${post}>${signals}<textarea id="input-draft">Draft</textarea></div>
      <div role="dialog"><div id="preview" ${post}>${signals}Post preview</div></div>
    </main>`;
  const paid = ["paid-post", "paid-card", "paid-item", "paid-component"];
  const controls = ["organic", "unpaid", "shared", "label", "quoted", "reply", "draft", "input-draft", "preview"];
  const visible = () => visibleIds(page, [...paid, ...controls]);
  // Start with the feed already mounted, as on replacement of an open tab.
  await set({cosmeticFiltering: false});
  await until("profile stylesheet removed", () => page.evaluate("!document.adoptedStyleSheets.length"));
  await page.evaluate("document.body.innerHTML = " + JSON.stringify(markup));
  assert.deepEqual(await visible(), [...paid, ...controls]);
  await set({cosmeticFiltering: true});
  await until("all paid posts collapse", async () => !(await visibleIds(page, paid)).length);
  assert.deepEqual(await visible(), controls);

  // Keep the viewport and root height constant. The post itself must signal
  // both losses, without a scroll, a navigation or another settings message.
  const repairs = await page.evaluate(`(async () => {
    // Let the one-time hydration check finish so it cannot hide a missed repair.
    await new Promise(resolve => setTimeout(resolve, 1100));
    const theme = new CSSStyleSheet();
    theme.replaceSync('#shared { font-weight: 700 }');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    let paid = document.getElementById('paid-item');
    const results = [];
    for (let pass = 0; pass < 2; pass++) {
      if (pass) {
        // A virtualized feed recycles the whole list after hydration.
        const list = paid.parentElement;
        list.replaceWith(list.cloneNode(true));
        paid = document.getElementById('paid-item');
        await new Promise(resolve => setTimeout(resolve, 350));
      }
      // Let the observer see the collapsed state before each theme swap.
      await frame();
      await frame();
      document.adoptedStyleSheets = [theme];
      const exposed = paid.getClientRects().length > 0;
      const limit = performance.now() + 2000;
      while (paid.getClientRects().length && performance.now() < limit) await frame();
      results.push([exposed, !paid.getClientRects().length, document.adoptedStyleSheets.includes(theme),
        document.adoptedStyleSheets.length, getComputedStyle(document.getElementById('shared')).fontWeight]);
    }
    return results;
  })()`);
  assert.deepEqual(repairs, [[true, true, true, 2, "700"], [true, true, true, 2, "700"]]);
  assert.deepEqual(await visible(), controls);
  const overridden = await page.evaluate(`(() => {
    const paid = document.getElementById('paid-card');
    paid.style.setProperty('display', 'block', 'important');
    const style = getComputedStyle(paid);
    return [style.visibility, style.pointerEvents, paid.getBoundingClientRect().height];
  })()`);
  assert.deepEqual(overridden, ["hidden", "none", 0]);
  await page.evaluate("document.querySelector('#paid-card a').href = '/jobs/view/1'");
  assert.deepEqual(await visible(), ["paid-card", ...controls], "reusing a sponsored card restores ordinary content");
  assert.equal(await page.evaluate("getComputedStyle(document.getElementById('paid-card')).visibility"), "visible");
  await set({cosmeticFiltering: false});
  await until("the feed is restored with its original theme", () => page.evaluate(
    "document.adoptedStyleSheets.length === 1 && getComputedStyle(document.getElementById('shared')).fontWeight === '700'"));
  assert.deepEqual(await visible(), [...paid, ...controls]);
  await set({cosmeticFiltering: true});
}

async function testProfileFeedbackSlot(page, set) {
  const top = feedbackSlot("ad");
  const bottom = '<div id="lower-slot"><div id="auto-component-example" componentkey="auto-component-example">' +
    feedbackSlot("lower") + '</div></div>';
  const rail = '<style>#ad-shell, #ad-reservation, #lower-shell, #lower-reservation, #lower-slot, ' +
    '[componentkey] { min-height:250px; padding:4px; }</style>' +
    '<form id="rail"><input type="hidden" name="parentElement"><aside><section id="profile">Profile language</section>' + top +
    '<section id="suggestions">People you may know</section>' + bottom +
    '<section id="following">Account settings</section></aside></form>' +
    '<iframe id="preview" title="Profile preview" src="about:blank" width="300" height="250" scrolling="no"></iframe>';
  await page.evaluate("document.body.innerHTML = " + JSON.stringify(rail));
  const layoutMatches = (showTop, showBottom) => page.evaluate(`(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    const slotMatches = (frame, before, after, shown) => {
      const gap = rect(after).top - rect(before).bottom;
      return shown ? rect(frame).height >= 250 && gap >= 250 : rect(frame).height === 0 && gap < 1;
    };
    return ['profile', 'suggestions', 'following'].every(id => rect(id).height > 0) && rect('preview').height >= 250 &&
      slotMatches('ad-frame', 'profile', 'suggestions', ${showTop}) &&
      slotMatches('lower-frame', 'suggestions', 'following', ${showBottom});
  })()`);
  const collapsed = () => layoutMatches(false, false);
  const restored = () => layoutMatches(true, true);
  await until("both French profile ads and their two or four reservations collapse", collapsed);
  await page.evaluate(`history.pushState({}, '', '/in/example-member/');
    document.getElementById('ad-shell').remove();
    document.getElementById('lower-slot').remove();
    document.getElementById('suggestions').insertAdjacentHTML('beforebegin', ${JSON.stringify(top)});
    document.getElementById('following').insertAdjacentHTML('beforebegin', ${JSON.stringify(bottom)})`);
  await until("both replacement feedback slots collapse on another profile", collapsed);
  await page.evaluate(`(async () => {
    document.documentElement.style.height = '100vh';
    await new Promise(resolve => setTimeout(resolve, 1100));
    const rail = document.getElementById('rail');
    rail.replaceWith(rail.cloneNode(true));
    await new Promise(resolve => setTimeout(resolve, 350));
    document.adoptedStyleSheets = [];
  })()`);
  await until("a recycled fixed-height profile recovers both placements without scrolling", collapsed);
  await page.evaluate("document.getElementById('ad-frame').style.setProperty('display', 'block', 'important')");
  await until("an inline display override cannot reopen the paid frame", collapsed);
  await page.evaluate("document.getElementById('ad-frame').style.removeProperty('display')");
  await set({allowlist: ["www.linkedin.com"]});
  await until("allowlisting restores the profile feedback slot", restored);
  await set({allowlist: []});
  await until("removing the profile exception collapses the slot again", collapsed);
  await set({cosmeticFiltering: false});
  await until("disabling cosmetics restores the profile feedback slot", restored);
  await set({cosmeticFiltering: true});
  await until("re-enabling cosmetics collapses the profile feedback slot", collapsed);
  await page.evaluate("document.getElementById('ad-frame').title = 'Advertisement feedback preview'");
  await until("ad feedback fields identify the blank frame when its label changes", collapsed);
  await page.evaluate(`for (const input of document.querySelectorAll('#ad-reservation input')) input.setAttribute('value', 'ordinary');
    document.getElementById('ad-reservation').lastElementChild.open = true`);
  await until("a regular blank frame and feedback form are visible without ad evidence", () => layoutMatches(true, false));
  await page.evaluate("document.getElementById('ad-frame').title = 'publicité'");
  assert.ok(await page.evaluate("document.querySelector('#ad-reservation dialog[open]').getClientRects().length > 0"));
  await page.evaluate("document.getElementById('ad-reservation').lastElementChild.open = false");
  await until("restoring the ad title hides the frame", collapsed);
  await page.evaluate(`document.getElementById('ad-reservation').insertAdjacentHTML('beforeend',
    '<a id="settings" href="/settings">Profile settings</a>');
    document.getElementById('auto-component-example').insertAdjacentHTML('beforeend',
    '<a id="news" href="/news">Company news</a>')`);
  assert.deepEqual(await page.evaluate(`['settings', 'news', 'ad-frame', 'lower-frame'].map(id =>
    document.getElementById(id).getClientRects().length > 0)`), [true, true, false, false]);
  await page.evaluate(`document.getElementById('ad-frame').removeAttribute('title');
    document.querySelector('#ad-reservation input').setAttribute('value', 'MemberDisinterestReason_SEEN_TOO_OFTEN')`);
  assert.deepEqual(await page.evaluate(`['ad-frame', 'settings', 'lower-frame'].map(id =>
    document.getElementById(id).getClientRects().length > 0)`), [true, true, false],
  "a feedback dialog in a mixed section must not identify an untitled blank frame as an ad");
}

async function testYouTubeLayout(page, set) {
  const markup = `<style>
    #grid { display:grid; grid-template-columns:repeat(2, 120px); gap:10px; }
    .reservation, #grid > article { display:block; min-height:80px; margin-bottom:12px; }
    #grid > article { margin:0; }
    #watch > * { display:block; }
    ytd-carousel-ad-renderer { display:block; height:80px; }
  </style>
  <div id="grid">
    <article id="first">First video</article>
    <ytd-rich-item-renderer id="tile" class="reservation"><template></template><button hidden id="later">Details</button>
      <div id="content" class="reservation"><ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer><template></template></div>
    </ytd-rich-item-renderer>
    <article id="next">Next video</article>
  </div>
  <ytd-item-section-renderer class="reservation" id="search"><div id="contents" class="reservation">
    <ytd-carousel-ad-renderer>Ad carousel</ytd-carousel-ad-renderer>
  </div></ytd-item-section-renderer>
  <ytd-item-section-renderer id="results"><ytd-search-pyv-renderer id="promoted-result" class="reservation">Promoted video</ytd-search-pyv-renderer>
    <ytd-video-renderer><button id="organic-result">Search result</button></ytd-video-renderer></ytd-item-section-renderer>
  <div id="shorts-inner-container">
    <ytd-reel-video-renderer class="reservation" id="paid-short"><div class="ytd-reel-video-renderer reservation"><ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer></div></ytd-reel-video-renderer>
    <ytd-reel-video-renderer class="reservation" id="organic-short"><div class="ytd-reel-video-renderer"><video controls></video><ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer>
      <yt-overlay-product-sticker class="reservation" id="shopping-sticker"><button>Shop product</button></yt-overlay-product-sticker>
      <button id="short-info">Details</button></div></ytd-reel-video-renderer>
  </div>
  <div id="watch"><div id="player-ads" class="reservation"><ytd-player-legacy-desktop-watch-ads-renderer>
    <ytd-companion-legal-text-renderer>Ad terms</ytd-companion-legal-text-renderer><ytd-companion-slot-renderer></ytd-companion-slot-renderer>
  </ytd-player-legacy-desktop-watch-ads-renderer></div><ytd-item-section-renderer><div id="contents">
    <ytd-ad-slot-renderer>Ad</ytd-ad-slot-renderer><yt-lockup-view-model><button id="related">Related video</button></yt-lockup-view-model>
  </div></ytd-item-section-renderer></div>
  <ytd-companion-slot-renderer id="captioned" class="reservation">Creator note<ytd-action-companion-ad-renderer>Ad</ytd-action-companion-ad-renderer></ytd-companion-slot-renderer>
  <ytd-rich-item-renderer id="creator" class="reservation"><div id="content">
    <button id="sponsored-title">Sponsored video essay</button><ytd-paid-content-overlay-renderer id="paid-disclosure">Includes paid promotion</ytd-paid-content-overlay-renderer>
    <ytd-display-ad-renderer>Ad</ytd-display-ad-renderer>
  </div></ytd-rich-item-renderer>`;
  await page.evaluate("document.body.innerHTML = " + JSON.stringify(markup));
  const layout = () => page.evaluate(`(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const reservations = ["#tile", "#tile > #content", "#search", "#search > #contents", "#player-ads",
      "#paid-short", "#paid-short > div", "#promoted-result", "#shopping-sticker"];
    return { dx: box("#next").x - box("#first").x, dy: box("#next").y - box("#first").y,
      heights: reservations.map(selector => box(selector).height) };
  })()`);
  const collapsed = async () => {
    const { dx, dy, heights } = await layout();
    return dx === 130 && dy === 0 && heights.every(height => height === 0);
  };
  assert.ok(await collapsed(), "organic videos fill adjacent grid cells and ad-only reservations collapse");
  assert.ok(await page.evaluate(`(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("captioned").firstChild);
    return range.getBoundingClientRect().width > 0 && document.getElementById("paid-disclosure").getBoundingClientRect().width > 0;
  })()`), "direct text and creator disclosures stay visible");
  assert.ok(await page.evaluate('document.querySelector("#organic-short video").getBoundingClientRect().width > 0 && document.getElementById("organic-short").offsetHeight >= 80'),
    "a Short containing both a video and a separate ad retains its player and scroll space");
  await page.evaluate("document.body.addEventListener('click', event => { document.body.dataset.clicked = event.target.id; })");
  for (const id of ["related", "sponsored-title", "organic-result", "short-info"]) {
    await page.click("#" + id);
    assert.equal(await page.evaluate("document.body.dataset.clicked"), id);
  }
  await set({cosmeticFiltering: false});
  await until("disabling cosmetics restores the grid, search and companion reservations", async () => {
    const { dx, dy, heights } = await layout();
    return dx === 0 && dy > 0 && heights.every(height => height >= 80);
  });
  await set({cosmeticFiltering: true});
  await until("re-enabling cosmetics closes the gaps in the current document", collapsed);
  await page.evaluate(`document.getElementById("player-ads").insertAdjacentHTML("beforeend", '<button id="playlist">Playlist</button>');
    document.getElementById("later").hidden = false;`);
  for (const id of ["playlist", "later"]) {
    await page.click("#" + id);
    assert.equal(await page.evaluate("document.body.dataset.clicked"), id);
  }
  await page.evaluate('document.getElementById("later").hidden = true;');
  await page.evaluate("document.querySelector('#tile > #content').insertAdjacentHTML('beforeend', '<a href=\"/watch?v=local\" id=\"reused\">Another video</a>')");
  assert.ok(await page.evaluate(`document.getElementById("tile").getBoundingClientRect().height >= 80 &&
    document.getElementById("reused").getBoundingClientRect().width > 0 &&
    document.querySelector("#tile ytd-ad-slot-renderer").getClientRects().length === 0`),
  "a recycled YouTube tile regains its grid cell when organic content arrives");
}

async function testYouTubePanels(page, set) {
  const tag = "ytd-engagement-panel-section-list-renderer";
  const hidden = "ENGAGEMENT_PANEL_VISIBILITY_HIDDEN";
  const open = "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";
  const markup = `<style>#panels { display:flex; flex-direction:column; }
    ${tag} { display:block; } ${tag}[visibility="${hidden}"] { display:none; }
    [target-id="engagement-panel-ads"] { display:flex; width:320px; height:360px; margin-bottom:16px; }
  </style><div id="secondary-inner"><div id="panels">
    <${tag} id="ad" target-id="engagement-panel-ads" visibility="${open}">
      <div id="header"><panel-ad-header-image-lockup-view-model>Advertiser</panel-ad-header-image-lockup-view-model></div>
      <div id="content"><ytd-ads-engagement-panel-content-renderer>Offer</ytd-ads-engagement-panel-content-renderer></div>
      <div id="footer"></div>
    </${tag}>
    <${tag} id="comments" target-id="engagement-panel-comments-section" visibility="${hidden}"><button>Comment</button></${tag}>
    <${tag} visibility="${hidden}"></${tag}>
    <${tag} id="transcript" target-id="engagement-panel-searchable-transcript" visibility="${hidden}"><button>Transcript</button></${tag}>
  </div><div id="related"><button>Related video</button></div></div>
  <${tag} id="other" target-id="engagement-panel-ads">Outside the watch rail</${tag}>`;
  await page.evaluate("document.body.innerHTML = " + JSON.stringify(markup));
  const geometry = () => page.evaluate(`(() => {
    const box = id => document.getElementById(id).getBoundingClientRect();
    return [box("ad").height, box("panels").height, box("related").top - box("secondary-inner").top];
  })()`);
  assert.deepEqual(await geometry(), [0, 0, 0], "the post-ad panel and its spacing collapse above related videos");
  assert.ok(await page.evaluate('document.getElementById("other").offsetHeight > 0'));
  await set({cosmeticFiltering: false});
  await until("disabling cosmetics restores the full engagement ad panel", async () =>
    (await geometry()).join(",") === "360,376,376");
  await set({cosmeticFiltering: true});
  await until("remounting the stylesheet removes only the ad panel reservation", async () =>
    (await geometry()).every(value => value === 0));
  await page.evaluate("document.body.addEventListener('click', event => { document.body.dataset.clicked = event.target.parentElement.id; })");
  for (const id of ["comments", "transcript"]) {
    await page.evaluate(`document.getElementById("${id}").setAttribute("visibility", "${open}")`);
    const [adHeight, railHeight, offset] = await geometry();
    assert.ok(adHeight === 0 && railHeight > 0 && offset === railHeight, "open " + id + " restores the normal rail box");
    await page.click("#" + id + " button");
    assert.equal(await page.evaluate("document.body.dataset.clicked"), id);
    await page.evaluate(`document.getElementById("${id}").setAttribute("visibility", "${hidden}")`);
    assert.deepEqual(await geometry(), [0, 0, 0]);
  }
  await page.evaluate('document.getElementById("ad").setAttribute("target-id", "engagement-panel-comments-section")');
  assert.ok((await geometry())[0] > 0, "a panel recycled on navigation regains its content");
  await page.click("#related button");
  assert.equal(await page.evaluate("document.body.dataset.clicked"), "related");
}

async function testEmbeddedCreatives(page, set) {
  const clip = await readFile(new URL("../fixtures/blank.webm", import.meta.url), "base64");
  const image = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  function creative(tag, surface, content) {
    return "<" + tag + "><div><style>." + surface + "{width:160px;height:90px;display:block}</style>" +
      '<div class="' + surface + '">' + content + "</div></div></" + tag + ">";
  }
  const imageCreative = creative("qzvte", "slotA1700000000000",
    '<style>.slotA1700000000000::before{content:"";display:block;width:160px;height:90px;background-image:url(' +
    image + ')}</style>');
  const ordinaryClip = creative("kxzvt", "unrelated1700000000000", "<video loop muted></video>");
  const videoCreative = creative("zqvta", "slotB1700000000000", "");
  const railCreative = creative("qvxyz", "sideRail1700000000000", "<video loop muted></video>");
  const height = selector => page.evaluate("document.querySelector(" + JSON.stringify(selector) + ").getBoundingClientRect().height");
  await set({cosmeticFiltering: false});
  try {
    await page.evaluate("document.body.innerHTML = " + JSON.stringify(
      '<div id="slotA" style="min-height:90px">' + imageCreative + '</div>' +
      '<div id="slotB"><ins data-spot-id="a" data-site-id="b"></ins><a id="sibling" href="/browse">Browse</a></div>' +
      '<div id="sideRail" style="min-height:180px">' + railCreative + railCreative + '</div>' +
      '<div id="preview">' + ordinaryClip + '</div>'));
    await page.evaluate(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(clip)}), c => c.charCodeAt(0));
      window.previewClip = URL.createObjectURL(new Blob([bytes], {type:"video/webm"}));
      document.querySelector('#preview video').src = window.previewClip;
    })()`);
    await until("a locally embedded image creative is visible with cosmetics off", async () =>
      await height(".slotA1700000000000") >= 90);
    await set({cosmeticFiltering: true});
    await until("an already mounted image creative and its reservation collapse", async () =>
      await height(".slotA1700000000000") === 0 && await height("#slotA") === 0);
    await page.evaluate(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(
      '<div id="rotating">' + creative("qvtzeaz", "new rotating1700000000000 promo", "Ad") + '</div>' +
      '<div id="ordinary">' + creative("aside", "ordinary1700000000000", "Page controls") + '</div>')})`);
    await until("rotated host with multiple class tokens collapses", async () => await height(".rotating1700000000000") === 0);
    assert.ok(await height(".ordinary1700000000000") > 0);
    await page.evaluate(`(() => {
      const host = document.createElement('xvt7ab');
      document.getElementById('rotating').replaceChildren(host);
      host.innerHTML = '<div><style></style><div class="preview">Loading</div></div>';
    })()`);
    await until("an unrelated replacement remains visible", async () => await height("#rotating .preview") > 0);
    await page.evaluate("document.querySelector('#rotating .preview').classList.add('rotating1700000000001')");
    await until("a late creative collapses without another style load", async () => await height("#rotating .preview") === 0);
    assert.ok(await page.evaluate(`(() => {
      const rail = document.getElementById('sideRail');
      const videos = rail.querySelectorAll('video');
      return rail.getBoundingClientRect().height === 0 && videos.length === 2 &&
        Array.from(videos).every(video => !video.getClientRects().length);
    })()`));
    const markedTiles = id => page.evaluate("document.getElementById(" + JSON.stringify(id) +
      ").querySelectorAll(':scope > [data-netwarden-inline-ad]').length");
    await page.evaluate("document.querySelector('#sideRail style + div').className = 'ordinary-preview'");
    await until("changing one creative restores only that tile", async () => await markedTiles("sideRail") === 1);
    await page.evaluate("document.getElementById('sideRail').id = 'renamedRail'");
    await until("renaming the slot rechecks its other tile", async () => await markedTiles("renamedRail") === 0);
    await page.evaluate("document.getElementById('renamedRail').id = 'sideRail'");
    await until("restoring the slot ID identifies the remaining ad", async () => await markedTiles("sideRail") === 1);
    await page.evaluate("document.getElementById('preview').append(document.querySelector('#sideRail qvxyz:last-child'))");
    await until("moving the tile out of its slot restores it", async () => await markedTiles("preview") === 0);

    await page.evaluate("document.querySelector('#slotB ins').outerHTML = " + JSON.stringify(videoCreative));
    await page.evaluate(`(() => {
      const video = document.createElement('video');
      video.loop = true;
      video.muted = true;
      document.querySelector('.slotB1700000000000').append(video);
      video.src = window.previewClip;
    })()`);
    await until("a late blob creative collapses while ordinary media and its neighboring link remain visible", async () =>
      await height(".slotB1700000000000") === 0 && await height("#sibling") > 0 && await height("#preview video") > 0);
    await page.evaluate(`(async () => {
      const ad = document.querySelector('#slotB video');
      ad.addEventListener('play', () => { window.attemptedAdPlayback = true; }, { once: true });
      ad.play().catch(() => {});
      await document.querySelector('#preview video').play();
    })()`);
    await until("only the confirmed ad video pauses", () => page.evaluate(
      "window.attemptedAdPlayback && document.querySelector('#slotB video').paused && document.querySelector('#preview video').currentTime > 0"));
    await set({cosmeticFiltering: false});
    await until("disabling cosmetics restores both embedded creatives", async () =>
      await height(".slotB1700000000000") >= 90 && await height(".slotA1700000000000") >= 90);
    await set({cosmeticFiltering: true});
    await until("re-enabling cosmetics recognizes both mounted creatives", async () =>
      await height(".slotB1700000000000") === 0 && await height(".slotA1700000000000") === 0);
    await page.evaluate("document.querySelector('.slotA1700000000000').className = 'reader-panel'");
    await until("reusing a sponsored card for ordinary content restores its layout", async () => await height("#slotA") >= 90);
    // A publisher policy can reject the inline sheet while still displaying
    // the ad content. A failed sheet must also lead to checking the slot.
    await page.evaluate(`(() => {
      const policy = document.createElement('meta');
      policy.httpEquiv = 'Content-Security-Policy';
      policy.content = "style-src 'none'";
      document.head.append(policy);
      const slot = document.createElement('div');
      slot.id = 'slotC';
      slot.innerHTML = ${JSON.stringify(creative("qvzet", "slotC1700000000000", "Sponsored content"))};
      document.body.append(slot);
    })()`);
    await until("a rejected inline stylesheet still identifies the embedded ad", async () =>
      await height(".slotC1700000000000") === 0);
  } finally {
    await page.evaluate("if (window.previewClip) URL.revokeObjectURL(window.previewClip)");
    await set({cosmeticFiltering: true});
  }
}

async function testProfileFrame(open, set, ad) {
  const page = await open("https://www.linkedin.com/in/example-owner/");
  try {
    await until("LinkedIn layout fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate(`(() => {
      document.body.innerHTML = '<aside><section id="profile"><h2>Profile language</h2>' +
        '<a href="/public-profile">Public profile and URL</a></section>' +
        '<div id="reservation" style="min-height:250px"><iframe id="rail-frame" width="300" height="250"></iframe></div>' +
        '<div id="following">Account settings</div></aside>';
      document.getElementById('rail-frame').srcdoc = ${JSON.stringify(ad.document)};
    })()`);
    const layout = () => page.evaluate(`(() => {
      const rect = id => document.getElementById(id).getBoundingClientRect();
      const frame = document.getElementById('rail-frame');
      return {
        profile: rect('profile').height, gap: rect('following').top - rect('profile').bottom,
        frame: rect('rail-frame').height, childLoaded: !!frame.contentDocument?.body?.firstElementChild
      };
    })()`);
    const collapsed = async () => {
      const s = await layout();
      return s.childLoaded && s.profile > 0 && s.gap < 1 && s.frame === 0;
    };
    const shown = async () => {
      const s = await layout();
      return s.profile > 0 && s.gap >= 250 && s.frame >= 250;
    };
    await until(ad.name + " card and its iframe reservation disappear on the owner profile", collapsed);
    await page.evaluate(`(() => {
      history.pushState({}, '', '/in/example-member/');
      const replacement = document.createElement('iframe');
      replacement.id = 'rail-frame';
      replacement.width = '300';
      replacement.height = '250';
      replacement.srcdoc = ${JSON.stringify(ad.document)};
      document.getElementById('rail-frame').replaceWith(replacement);
      document.querySelector('#profile h2').textContent = 'Member profile';
    })()`);
    await until(ad.name + " frame collapses after same-tab navigation to another profile", collapsed);
    assert.ok(await page.evaluate("document.querySelector('#profile a').getClientRects().length > 0 && location.pathname === '/in/example-member/'"));
    await set({allowlist: ["www.linkedin.com"]});
    await until("allowlisting restores the ad frame and its reservation", shown);
    await set({allowlist: []});
    await until("removing the exception hides the confirmed ad", collapsed);
    await set({cosmeticFiltering: false});
    await until("turning off cosmetic filtering restores the frame", shown);
    await set({cosmeticFiltering: true});
    await until("turning cosmetics back on hides the ad again", collapsed);
    const inChild = body => page.evaluate(`(child => { ${body} })(document.getElementById('rail-frame').contentDocument)`);
    const card = "child.getElementById(" + JSON.stringify(ad.cardId) + ")";
    await inChild(card + `.insertAdjacentHTML('afterend', '<a id="settings" href="/settings">Profile settings</a>')`);
    await until(ad.name + " preserves adjacent settings in a mixed frame", async () =>
      await shown() && await inChild("return child.getElementById('settings').getClientRects().length > 0 && !" + card + ".getClientRects().length"));
    await inChild("child.getElementById('settings').remove()");
    await until(ad.name + " collapses the frame again when it contains only the ad", collapsed);
    if (ad.cardId === "wwu-container") {
      await inChild(`child.body.innerHTML = '<div id="react-root"><main id="wwu-container">' +
        '<a id="follow" href="/company/example/">Follow</a><span id="label">Label</span></main></div>';`);
      await until("the reused ad frame restores an ordinary follow action", async () =>
        await shown() && await inChild("return child.getElementById('follow').getClientRects().length > 0"));

      await inChild("child.getElementById('label').dataset.testid = 'promoted-badge'");
      await until("the container ID and a late promoted badge identify the card", collapsed);
      await inChild(`const main = child.querySelector('main');
        main.removeAttribute('id');
        main.dataset.testid = 'wwu-profile-and-company-container';
        child.getElementById('label').removeAttribute('data-testid');
        child.getElementById('follow').href = '/li/tscp/sct-more?test=1';`);
      await until("the endpoint prefix alone leaves the follow card visible", async () =>
        await shown() && await inChild("return child.getElementById('follow').getClientRects().length > 0"));
      await inChild("child.getElementById('follow').href = 'https://www.linkedin.com/li/tscp/sct?test=1'");
      await until("the container test ID and an updated sponsored URL identify the card", collapsed);

      await inChild(`child.querySelector('main').removeAttribute('data-testid');
        child.getElementById('follow').dataset.testid = 'company-actions__cta';`);
      await until("an anonymous main with only a paid destination stays visible", shown);
      await inChild("child.getElementById('label').dataset.testid = 'promoted-badge'");
      await until("a direct promoted badge and paid CTA identify a dedicated ad after its container hooks change", collapsed);
      await inChild(`child.querySelector('main').insertAdjacentHTML('beforeend', '<a id="news" href="/news">Company news</a>')`);
      await until("a regular destination inside an anonymous main preserves the mixed content", async () =>
        await shown() && await inChild("return child.getElementById('news').getClientRects().length > 0"));
    }
    await page.evaluate("document.getElementById('rail-frame').srcdoc = '<!doctype html><h2>Profile settings</h2>'");
    await until("a reused frame displaying ordinary settings is visible", async () =>
      await shown() && await page.evaluate("document.getElementById('rail-frame').contentDocument?.querySelector('h2')?.textContent === 'Profile settings'"));
    await page.evaluate(`(() => {
      const frame = document.getElementById('rail-frame');
      window.measureForeign = () => new Promise(resolve => {
        const timeout = setTimeout(() => { removeEventListener('message', reply); resolve(null); }, 200);
        function reply(event) {
          if (event.source !== frame.contentWindow || event.origin !== 'https://destination.test') return;
          clearTimeout(timeout);
          removeEventListener('message', reply);
          resolve(event.data.height);
        }
        addEventListener('message', reply);
        frame.contentWindow.postMessage('measure', 'https://destination.test');
      });
      frame.removeAttribute('srcdoc');
      frame.src = ${JSON.stringify("https://destination.test" + ad.path)};
    })()`);
    const foreignHeight = () => page.evaluate("measureForeign()");
    await until(ad.name + " creative inside a third-party iframe is hidden", async () => await foreignHeight() === 0);
    await set({allowlist: ["www.linkedin.com"]});
    await until("allowlisting the LinkedIn parent preserves third-party filtering", async () => await foreignHeight() === 0);
    await set({allowlist: ["destination.test"]});
    await until("the frame's own exception restores its card", async () => await foreignHeight() > 0);
    await set({allowlist: []});
    await until("removing the frame exception hides the card again", async () => await foreignHeight() === 0);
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
