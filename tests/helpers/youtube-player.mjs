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

  const other = await open("https://first-load.example/watch?v=first");
  try {
    await until("unrelated watch page", () => other.evaluate("document.title === 'Local inbox fixture'"));
    await other.evaluate("(" + mountPlayer + ")()");
    await other.evaluate("document.getElementById('movie_player').classList.add('ad-showing')");
    await until("active cosmetics on unrelated host", () => other.evaluate("!document.getElementById('ad-slot').getClientRects().length"));
    await other.evaluate(afterPaint);
    assert.deepEqual(await other.evaluate("window.clickedControls"), []);
  } finally {
    await other.close();
  }
}
