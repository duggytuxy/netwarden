import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

const players = [
  {
    page: "https://www.dailymotion.com/video/x123456",
    blocked: ["https://pebed.dm-event.net/", "https://secure-gl.imrworldwide.com/cgi-bin/m", "https://bidr.io/",
      "https://ep1.adtrafficquality.google/getconfig/sodar", "https://ep2.adtrafficquality.google/sodar/sodar2/257/runner.html"],
    allowed: ["https://geo.dailymotion.com/player/fixture.js", "https://dmxleo.dailymotion.com/cdn/manifest/video/fixture.m3u8",
      "https://imasdk.googleapis.com/js/core/bridge3.801.1_fr.html"],
    ad: '<div id="ad" class="AdBanner_fixture">Advertisement</div>'
  }, {
    page: "https://player.vimeo.com/video/123456",
    blocked: ["https://fresnel.vimeocdn.com/add/player-stats", "https://fresnel-events.vimeocdn.com/add/vimeo.play_video",
      "https://player-telemetry.vimeo.com/", "https://arclight.vimeo.com/add/player-stats",
      "https://arclight.vimeo.com/player-events", "https://arclight.vimeo.com/player-events/log/vimeo.play_video",
      "https://lensflare.vimeo.com/add/vimeo.play_video"],
    allowed: ["https://player.vimeo.com/video/123456/config", "https://i.vimeocdn.com/video/fixture.jpg",
      "https://arclight.vimeo.com/add/player-stats-preview", "https://arclight.vimeo.com/player-events-preview",
      "https://lensflare.vimeo.com/video/config"],
    ad: '<a href="/offer" rel="sponsored"><img id="ad" alt="Sponsor" width="32" height="32"></a>'
  }, {
    page: "https://www.twitch.tv/videos/123456",
    blocked: ["https://spade.twitch.tv/track", "https://edge.ads.twitch.tv/ads", "https://analytics.m7g.twitch.tv/"],
    allowed: ["https://gql.twitch.tv/gql", "https://usher.ttvnw.net/api/channel/hls/fixture.m3u8"],
    ad: '<div id="ad" class="stream-display-ad__wrapper">Advertisement</div>'
  }
];

export const streamingHosts = [...new Set(players.flatMap(player => [player.page, ...player.blocked, ...player.allowed])
  .map(url => new URL(url).hostname))];

const publisher = "https://destination.test";
const embedOrigin = "https://player.vimeo.com";
const embedPath = "/video/678901?embedded-exception";

export function respondStreamingEmbed(req, res) {
  if (req.url !== embedPath || req.headers.host !== "player.vimeo.com") return false;
  res.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
  res.end(`<!doctype html><title>Embedded player</title>
    <a href="/offer" rel="sponsored"><img id="creative" width="32" height="32" alt="Sponsor"></a>
    <video id="media" controls muted loop autoplay src="/media/blank.webm"></video>
    <script>
      window.addEventListener("message", event => {
        if (event.origin !== ${JSON.stringify(publisher)} || event.source !== parent || event.data !== "probe") return;
        parent.postMessage({creative: !!creative.getClientRects().length, playing: !media.paused && media.currentTime > 0},
          ${JSON.stringify(publisher)});
      });
    </script>`);
  return true;
}

export async function testEmbeddedException(open, set) {
  await set({enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: true, allowlist: [], blocklist: []});
  const page = await open(publisher + "/publisher");
  try {
    await until("publisher page", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate(`(() => {
      const frame = document.createElement('iframe');
      frame.id = "player-frame";
      frame.allow = "autoplay";
      frame.src = ${JSON.stringify(embedOrigin + embedPath)};
      const slot = document.createElement('ins');
      slot.id = 'publisher-slot';
      slot.className = 'adsbygoogle';
      slot.textContent = 'Local sponsored slot';
      document.body.append(slot, frame);
    })()`);
    const visible = expected => until("embedded creative visibility " + expected, () => page.evaluate(`new Promise(resolve => {
      const frame = document.getElementById('player-frame');
      const origin = ${JSON.stringify(embedOrigin)};
      const timeout = setTimeout(() => { removeEventListener('message', reply); resolve(false); }, 200);
      function reply(event) {
        if (event.origin !== origin || event.source !== frame.contentWindow) return;
        clearTimeout(timeout);
        removeEventListener('message', reply);
        resolve(event.data?.playing && event.data.creative === ${expected});
      }
      addEventListener('message', reply);
      frame.contentWindow.postMessage('probe', origin);
    })`));
    const publisherSlot = expected => until("publisher slot visibility " + expected, () => page.evaluate(
      "!!document.getElementById('publisher-slot').getClientRects().length === " + expected));
    await publisherSlot(false);
    await visible(false);
    await set({allowlist: ["destination.test"]});
    await publisherSlot(true);
    await visible(false);
    await set({allowlist: ["destination.test", "player.vimeo.com"]});
    await visible(true);
    await set({allowlist: []});
    await publisherSlot(false);
    await visible(false);
  } finally { await page.close(); }
}

async function testVimeoBeacon(page, site, expected, phase) {
  const url = "https://arclight.vimeo.com/add/player-stats?fixture=beacon-" + phase;
  const received = () => site.hits.some(hit => "https://" + hit.host + hit.path === url);
  let id, outcome;
  await page.call("Network.enable");
  const stopRequest = page.on("Network.requestWillBeSent", e => {
    if (e.request.url === url && e.type === "Ping") id = e.requestId;
  });
  const stopFailure = page.on("Network.loadingFailed", e => {
    if (e.requestId === id) outcome = e.errorText;
  });
  try {
    assert.equal(await page.evaluate("navigator.sendBeacon(" + JSON.stringify(url) + ", 'view')"), true);
    if (expected) await until("permitted Vimeo player beacon reaches the server", received);
    else await until("native rejection of the Vimeo player beacon", () => outcome === "net::ERR_BLOCKED_BY_CLIENT");
    assert.equal(received(), expected);
  } finally { stopRequest(); stopFailure(); }
}

export async function testStreamingRequests(open, set, site) {
  for (const player of players) {
    await set({ enabled: true, mode: "listed", blockResources: true, allowlist: [], blocklist: [] });
    const page = await open(player.page);
    try {
      await until("local streaming page", () => page.evaluate("document.title === 'Local inbox fixture'"));
      async function probe(address, expected, phase) {
        const url = new URL(address);
        url.searchParams.set("fixture", phase);
        const reached = await page.evaluate("fetch(" + JSON.stringify(url.href) +
          ", {mode:'no-cors', cache:'no-store'}).then(() => true, () => false)");
        assert.equal(reached, expected, "Browser result for " + url);
        assert.equal(site.hits.some(hit => hit.host === url.host && hit.path === url.pathname + url.search), expected,
          "HTTPS server receipt for " + url);
      }
      for (const address of player.blocked) await probe(address, false, "active");
      for (const address of player.allowed) await probe(address, true, "active");
      if (player.page.startsWith(embedOrigin + "/")) await testVimeoBeacon(page, site, false, "active");
      await set({allowlist: [new URL(player.blocked[0]).hostname]});
      await probe(player.blocked[0], true, "allowlisted");
      await probe(player.blocked[1], false, "still-blocked");
      await set({blockResources: false, allowlist: []});
      for (const address of player.blocked) await probe(address, true, "disabled");
      if (player.page.startsWith(embedOrigin + "/")) await testVimeoBeacon(page, site, true, "disabled");
    } finally { await page.close(); }
  }
}

async function mountMedia(ad) {
  document.body.innerHTML = '<div id="program"><video id="media" muted controls></video>' +
    '<button id="play">Play</button></div><a id="editorial" href="/article" rel="nofollow">' +
    '<img width="32" height="32" alt="Editorial"></a>' + ad;
  if (location.hostname.includes("twitch")) document.getElementById("program").className = "stream-display-ad__wrapper";
  if (location.hostname.includes("dailymotion")) document.getElementById("program").className = "AdBanner_fixture";
  const media = document.querySelector("video");
  media.muted = true;
  media.volume = 0.6;
  window.seekEvents = [];
  media.addEventListener("seeking", () => window.seekEvents.push(media.currentTime));
  document.getElementById("play").onclick = () => media.play();
  media.src = URL.createObjectURL(await (await fetch("/media/chapters.webm")).blob());
}

function mountTracks(captions) {
  const media = document.getElementById("media");
  function addTrack(kind, entries) {
    // Vimeo's player creates hidden chapter tracks and cues directly in JavaScript.
    if (kind === "chapters" && location.hostname === "player.vimeo.com") {
      const track = media.addTextTrack(kind, kind);
      track.mode = "hidden";
      for (const [start, end, title] of entries) track.addCue(new VTTCue(start, end, title));
      return;
    }
    const timecode = seconds => "00:00:" + String(seconds).padStart(2, "0") + ".000";
    const cues = entries.map(([start, end, title]) => timecode(start) + " --> " + timecode(end) + "\n" + title);
    const track = document.createElement("track");
    track.kind = kind;
    track.label = kind;
    track.src = URL.createObjectURL(new Blob(["WEBVTT\n\n" + cues.join("\n\n") + "\n"], {type: "text/vtt"}));
    media.append(track);
    track.track.mode = "hidden";
  }

  addTrack("subtitles", captions);
  addTrack("chapters", [[0, 4, "How sponsorship works"], [4, 12, "Sponsored by Example"],
    [12, 16, "Interview"], [16, 20, "Sponsor"], [24, 40, "Closing credits"]]);
}

async function playFixture(page, ad, skip) {
  await until("local video fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
  await page.call("Page.bringToFront");
  await page.evaluate("(" + mountMedia + ")(" + JSON.stringify(ad) + ")");
  // Finish selecting the media resource before attaching the two tracks.
  await until("visible player with metadata", () => page.evaluate(
    "document.visibilityState === 'visible' && media.readyState >= media.HAVE_METADATA && media.duration === 40"));
  // Stagger caption boundaries across the 4 s chapter transition. Chromium can
  // report the opening cue on the boundary until the next timed text update.
  // Keep the continuous 12 s caption on the disabled and live controls.
  const captions = skip ? [[0, 3, "Sponsored by Example"], [3, 5, "Sponsored by Example"],
    [5, 7, "Sponsored by Example"], [7, 12, "Sponsored by Example"]] : [[0, 12, "Sponsored by Example"]];
  await page.evaluate("(" + mountTracks + ")(" + JSON.stringify(captions) + ")");
  await until("seekable media and loaded WebVTT tracks", () => page.evaluate(
    "media.seekable.length > 0 && media.seekable.end(0) === 40 && media.textTracks.length === 2" +
    " && [...media.textTracks].every(t => t.cues?.length)"));
  if (skip) {
    // The extension installs its media listener and ad styles together after settings arrive.
    await until("streaming protection applied", () => page.evaluate("!document.getElementById('ad').getClientRects().length"));
  }
  // Observe the browser's real cues for diagnostics. Never synthesize a cue or a seek.
  await page.evaluate(`(() => {
    const track = [...media.textTracks].find(t => t.kind === "chapters");
    window.chapterChanges = [];
    track.addEventListener("cuechange", () => {
      if (window.chapterChanges.length < 8) window.chapterChanges.push([media.currentTime, track.activeCues?.[0]?.startTime]);
    });
  })()`);
  await page.click("#play");
  await until("ordinary video and captions advance", () => page.evaluate(
    "media.currentTime > 0.15 && media.videoWidth > 0 && [...media.textTracks].every(t => t.activeCues?.length === 1)"));
  assert.deepEqual(await page.evaluate("window.seekEvents"), [], "an editorial title and sponsored subtitle must keep playing");
  // Play across the real cue boundary. A setup seek could leave Chromium
  // reporting the opening cue long after the playhead entered the sponsor.
  if (skip) {
    try {
      await until("active sponsor chapter skipped to the next chapter", () => page.evaluate(
        "Math.abs(window.seekEvents[0] - 12) < 0.25 && media.currentTime > 12.1"));
    } catch (error) {
      const state = await page.evaluate(`({
        host: location.hostname, paused: media.paused, seeking: media.seeking, time: media.currentTime,
        ready: media.readyState, seeks: window.seekEvents.slice(-6),
        visibility: document.visibilityState, changes: window.chapterChanges,
        chapter: [...media.textTracks].find(t => t.kind === "chapters")?.activeCues?.[0]?.startTime
      })`);
      throw new Error(error.message + " " + JSON.stringify(state), {cause: error});
    }
    await page.evaluate("media.currentTime = 5");
    await until("manual replay advances", () => page.evaluate("media.currentTime > 5.3"));
    assert.ok(await page.evaluate("media.currentTime < 7"), "the viewer can intentionally revisit the same chapter");
    await page.evaluate("media.currentTime = 16");
    await until("a chapter with conflicting end markers keeps playing", () => page.evaluate("media.currentTime > 16.4"));
    assert.ok(await page.evaluate("media.currentTime < 18"), "a gap before the next chapter must not move the playhead");
  } else {
    await until("sponsor plays when automatic skipping is inactive", () => page.evaluate("media.currentTime > 4.5"));
    assert.ok(await page.evaluate("media.currentTime < 6"), "there must be no automatic seek");
    assert.deepEqual(await page.evaluate("window.seekEvents"), [], "inactive filtering must never move the playhead");
  }
  assert.ok(await page.evaluate("media.getVideoPlaybackQuality().totalVideoFrames > 0 && media.controls && !media.paused" +
    " && media.playbackRate === 1 && media.volume === 0.6" +
    " && media.muted && media.getBoundingClientRect().height > 0 && document.querySelector('#editorial img').getClientRects().length > 0"), "the program and its controls stay intact");
}

export async function testStreamingChapters(open, set) {
  await set({enabled: true, mode: "listed", blockResources: true, cosmeticFiltering: true, allowlist: [], blocklist: []});
  for (const player of players) {
    const page = await open(player.page);
    try {
      await playFixture(page, player.ad, true);
      assert.equal(await page.evaluate("document.getElementById('ad').getClientRects().length"), 0);
      await set({cosmeticFiltering: false});
      await until("normal ad container is restored", () => page.evaluate("document.getElementById('ad').getClientRects().length > 0"));
    } finally { await page.close(); }

    const disabled = await open(player.page);
    try { await playFixture(disabled, player.ad, false); } finally {
      await disabled.close();
      await set({cosmeticFiltering: true});
    }
  }

  const live = await open("https://www.twitch.tv/fixturechannel");
  try { await playFixture(live, players[2].ad, false); } finally { await live.close(); }
}
