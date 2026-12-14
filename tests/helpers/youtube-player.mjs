import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

// All URLs in this fixture are served by the browser suite's loopback server.
function mountPlayer() {
  document.body.innerHTML = `
    <div id="movie_player" class="html5-video-player">
      <video class="html5-main-video" src="/media/blank.webm" preload="auto"></video>
      <button id="play">Play</button>
      <div class="video-ads ytp-ad-module">
        <button id="advertiser">Visit advertiser</button>
        <a id="sponsor-link" href="#advertiser"><button class="ytp-skip-ad-button">Visit advertiser</button></a>
        <form id="survey"><button class="ytp-skip-ad-button" type="button">Survey</button></form>
        <button class="ytp-skip-ad-button" type="button" form="survey">Save</button>
        <button class="ytp-skip-ad-button" popovertarget="info">Info</button>
        <button class="ytp-skip-ad-button" commandfor="info" command="--open">Open</button>
        <button class="ytp-skip-ad-button" data-url="/details">Details</button>
        <div id="skip-wrap"><button id="skip" class="ytp-skip-ad-button">Skip</button></div>
      </div>
    </div>
    <button id="outside" class="ytp-skip-ad-button">Skip</button>
    <a id="playlist" href="#playlist">Playlist</a><div id="ad-slot" data-ad-slot="sample">Ad</div>`;
  window.clickedControls = [];
  document.body.addEventListener("click", event => {
    window.clickedControls.push(event.target.id);
    if (event.target.id === "play") document.querySelector("video").play();
  });
}

const afterPaint = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";

// Model the modern player: its visible Skip handler ignores DOM clicks.
async function checkSeparateMedia(open, entry) {
  const search = entry === "search";
  const ambiguous = entry === "shared" || entry === "stale";
  const page = await open("https://www.youtube.com/" + (search ? "results?search_query=local" : "watch?v=episode"));
  try {
    await until("YouTube media fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate("(" + mountPlayer + ")()");
    await until("active YouTube protection", () => page.evaluate("!document.getElementById('ad-slot').getClientRects().length"));
    if (search) {
      await page.evaluate(`(() => {
        document.body.insertAdjacentHTML("afterbegin", '<ytd-video-renderer><a href="/watch?v=episode">' +
          '<ytd-thumbnail-overlay-time-status-renderer><div class="ytBadgeShapeText">57:20</div>' +
          '<span>57:20</span></ytd-thumbnail-overlay-time-status-renderer></a>' +
          '<a id="open-episode" href="/watch?v=episode">Episode</a></ytd-video-renderer>');
        document.getElementById("open-episode").onclick = event => {
          event.preventDefault();
          history.pushState({}, "", "/watch?v=episode");
          event.target.closest("ytd-video-renderer").remove();
        };
      })()`);
      await page.click("#open-episode");
    } else {
      const duration = entry === "shared" ? "PT1S" : "PT57M20S";
      const identifier = entry === "stale" ? "previous-episode" : "episode";
      await page.evaluate(`document.body.insertAdjacentHTML("beforeend", '<div id="watch7-content">' +
        '<meta itemprop="identifier" content="${identifier}"><meta itemprop="duration" content="${duration}"></div>')`);
    }
    await page.evaluate(`(async () => {
      const player = document.getElementById("movie_player");
      const button = document.getElementById("skip");
      button.insertAdjacentHTML("afterend", '<span class="ytp-time-duration">0:01</span>');
      window.skipClicks = 0;
      window.adSeeks = 0;
      button.onclick = event => {
        window.skipClicks++;
        if (event.isTrusted) player.classList.remove("ad-showing");
      };
      const v = player.querySelector("video");
      v.src = URL.createObjectURL(await (await fetch("/media/blank.webm")).blob());
      v.playbackRate = 0.25;
      v.muted = true;
      v.addEventListener("seeking", () => window.adSeeks++);
      v.onended = () => player.classList.remove("ad-showing");
    })()`);
    await until("seekable local ad media", () => page.evaluate("document.querySelector('video').seekable.length > 0"));
    await page.click("#play");
    await page.evaluate("document.getElementById('movie_player').classList.add('ad-showing')");
    if (ambiguous) {
      await until("main media advancing after ignored click", () => page.evaluate(
        "window.skipClicks === 1 && document.querySelector('video').currentTime > 0.4"));
      assert.equal(await page.evaluate("window.adSeeks"), 0, "ambiguous media must keep playing at the original position");
    } else {
      await until("separate skippable media ended", () => page.evaluate("document.querySelector('video').ended"));
      assert.equal(await page.evaluate("window.adSeeks"), 1, "the fallback must seek only the separate ad");
      assert.equal(await page.evaluate("window.skipClicks"), 1);
      assert.equal(await page.evaluate("document.querySelector('video').playbackRate"), 0.25);
    }
  } finally { await page.close(); }
}

export async function testYouTubePlayer(open, set) {
  await set({ enabled: true, mode: "listed", cosmeticFiltering: true, allowlist: [], blocklist: [] });
  const page = await open("https://www.youtube.com/watch?v=first");
  async function expectClicks(expected) {
    await page.evaluate(afterPaint);
    assert.deepEqual(await page.evaluate("window.clickedControls"), expected);
  }
  const skipCount = count => until("YouTube skip click " + count, () => page.evaluate(
    "window.clickedControls.filter(id => id === 'skip').length === " + count));
  const sheetActive = active => until("cosmetic setting " + active, () => page.evaluate(
    "(document.getElementById('ad-slot').getClientRects().length === 0) === " + active));
  try {
    await until("YouTube watch fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate("(" + mountPlayer + ")()");
    await sheetActive(true);
    await until("local video metadata", () => page.evaluate("document.querySelector('video').readyState >= 2"));
    await page.evaluate(`(() => {
      const video = document.querySelector("video");
      video.volume = 0.75;
      video.playbackRate = 1.25;
    })()`);
    await page.click("#play");
    await until("fixture playback", () => page.evaluate("document.querySelector('video').currentTime > 0.1"));
    const playhead = await page.evaluate(`(() => {
      const video = document.querySelector("video");
      video.pause();
      window.clickedControls.length = 0;
      return video.currentTime;
    })()`);
    await expectClicks([]);
    await page.evaluate(`(() => {
      document.getElementById("skip").disabled = true;
      document.getElementById("movie_player").classList.add("ad-showing");
    })()`);
    await expectClicks([]);
    await page.evaluate(`(() => {
      document.getElementById("skip-wrap").hidden = true;
      document.getElementById("skip").disabled = false;
    })()`);
    await expectClicks([]);
    await page.evaluate("document.getElementById('skip-wrap').hidden = false");
    await skipCount(1);
    await page.evaluate("document.getElementById('skip').classList.add('visible')");
    await expectClicks(["skip"]);
    assert.deepEqual(await page.evaluate(`(v => [v.currentTime, v.volume, v.playbackRate, v.muted, v.paused])
      (document.querySelector("video"))`), [playhead, 0.75, 1.25, false, true]);

    await page.evaluate("document.getElementById('movie_player').classList.remove('ad-showing')");
    await expectClicks(["skip"]);
    await page.evaluate("document.getElementById('movie_player').classList.add('ad-showing')");
    await skipCount(2);
    await page.evaluate("document.getElementById('skip').hidden = true");
    await expectClicks(["skip", "skip"]);
    await page.evaluate("document.getElementById('skip').hidden = false");
    await skipCount(3);

    await page.evaluate("document.getElementById('movie_player').classList.remove('ad-showing')");
    await page.click("#play");
    await until("normal playback advances", () => page.evaluate("document.querySelector('video').currentTime > " + playhead));
    await page.click("#playlist");
    await until("playlist control", () => page.evaluate("location.hash === '#playlist'"));
    await expectClicks(["skip", "skip", "skip", "play", "playlist"]);

    await page.evaluate(`(() => {
      history.pushState({}, "", "/watch?v=next");
      const previous = document.getElementById("movie_player");
      const next = previous.cloneNode(true);
      next.classList.add("ad-showing");
      next.querySelector("#skip").className = "ytp-ad-skip-button-modern";
      previous.replaceWith(next);
      window.clickedControls.length = 0;
    })()`);
    await skipCount(1);
    await page.evaluate("document.querySelector('video').dispatchEvent(new Event('loadedmetadata'))");
    await expectClicks(["skip"]);
    await set({allowlist: ["www.youtube.com"]});
    await sheetActive(false);
    await page.evaluate(`(() => {
      const skip = document.getElementById("skip");
      skip.replaceWith(skip.cloneNode(true));
      window.clickedControls.length = 0;
    })()`);
    await expectClicks([]);
    await set({cosmeticFiltering: false, allowlist: []});
    await expectClicks([]);
    await set({cosmeticFiltering: true});
    await sheetActive(true);
    await skipCount(1);
    await expectClicks(["skip"]);

    await page.evaluate(`(() => {
      const frame = document.createElement("iframe");
      frame.id = "embedded";
      frame.src = "/embed/local";
      document.body.append(frame);
    })()`);
    await until("embedded player fixture", () => page.evaluate(
      "document.getElementById('embedded').contentDocument?.title === 'Local inbox fixture'"));
    await page.evaluate(`(() => {
      const doc = document.getElementById("embedded").contentDocument;
      doc.body.innerHTML = '<div id="movie_player" class="html5-video-player ad-showing">' +
        '<button class="ytp-skip-ad-button">Skip</button></div><div data-ad-slot="sample">Ad</div>';
      doc.querySelector("button").onclick = () => window.clickedControls.push("embedded");
    })()`);
    await until("active cosmetics in the nested document", () => page.evaluate(
      "!document.getElementById('embedded').contentDocument.querySelector('[data-ad-slot]').getClientRects().length"));
    await expectClicks(["skip"]);
  } finally {
    await page.close();
  }

  for (const origin of ["https://first-load.example", "https://www.youtube.com:8443"]) {
    const other = await open(origin + "/watch?v=first");
    try {
      await until("unrelated watch page", () => other.evaluate("document.title === 'Local inbox fixture'"));
      assert.equal(await other.evaluate("location.origin"), origin);
      await other.evaluate("(" + mountPlayer + ")()");
      await other.evaluate("document.getElementById('movie_player').classList.add('ad-showing')");
      await until("active cosmetics on unrelated origin", () => other.evaluate("!document.getElementById('ad-slot').getClientRects().length"));
      await other.evaluate(afterPaint);
      assert.deepEqual(await other.evaluate("window.clickedControls"), []);
    } finally { await other.close(); }
  }
  for (const entry of ["watch", "search", "shared", "stale"]) await checkSeparateMedia(open, entry);
}
