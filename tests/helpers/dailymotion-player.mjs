import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

export async function testDailymotionSkip(open, set) {
  await set({enabled: true, mode: "listed", cosmeticFiltering: true, allowlist: []});
  const page = await open("https://geo.dailymotion.com/player/x8lr5.html?video=x84sh87");
  try {
    await until("Dailymotion embed fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate(`(() => {
      const signature = 'class="ad_button ad_button_skip" data-testid="ad-button"';
      document.body.innerHTML = '<main><div class="player">' +
        '<div class="video_view"><video id="video" width="160" height="90" muted controls src="/media/chapters.webm"></video></div>' +
        '<div class="companion_ad_slot"><div class="np_CompanionAdContainer" id="companion">Ad</div></div>' +
        '<button id="play">Play</button><button id="details" data-testid="ad-button">Learn more</button>' +
        '<button id="countdown" class="ad_button" data-testid="ad-button" disabled>Skip in 5</button>' +
        '<a href="#advertiser"><button id="link" ' + signature + '>Sponsor</button></a>' +
        '<button id="info" popovertarget="details" ' + signature + '>Info</button>' +
        '<button id="command" commandfor="details" command="--open" ' + signature + '>Open</button>' +
        '<form><button id="form" ' + signature + '>Submit</button></form></div></main>' +
        '<button id="outside" ' + signature + '>Unrelated</button>';
      window.clicked = [];
      document.addEventListener("click", event => {
        if (event.target.id === "play") return document.getElementById("video").play();
        event.preventDefault();
        window.clicked.push(event.target.id);
      });
    })()`);
    const visible = id => page.evaluate("!!document.getElementById(" + JSON.stringify(id) + ").getClientRects().length");
    await until("companion creative collapses", async () => !await visible("companion"));
    await until("media metadata and play control are ready", () => page.evaluate("video.readyState >= 2 && video.videoWidth > 0"));
    await page.click("#play");
    await until("program advances during the skip countdown", () => page.evaluate(
      "video.currentTime > 0.1 && video.getVideoPlaybackQuality().totalVideoFrames > 0"));
    assert.deepEqual(await page.evaluate("window.clicked"), []);
    assert.ok(await visible("play"));
    assert.ok(await visible("video"));

    await page.evaluate(`(() => {
      window.skip = document.getElementById("countdown");
      skip.style.visibility = "hidden";
      skip.classList.add("ad_button_skip");
      skip.disabled = false;
      skip.textContent = "Skip";
    })()`);
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.deepEqual(await page.evaluate("window.clicked"), [], "a hidden control must remain untouched");
    await page.evaluate(`(() => {
      const area = skip.getBoundingClientRect();
      const cover = document.createElement('div');
      cover.id = 'cover';
      Object.assign(cover.style, {position:'fixed', zIndex:'2', left:area.left+'px', top:area.top+'px',
        width:area.width+'px', height:area.height+'px', background:'white'});
      document.body.append(cover);
      skip.style.visibility = 'visible';
    })()`);
    await page.evaluate("new Promise(resolve => video.addEventListener('timeupdate', () => resolve(true), {once:true}))");
    assert.deepEqual(await page.evaluate("window.clicked"), [], "a covered button must remain untouched");
    await page.evaluate("document.getElementById('cover').remove()");
    await until("only the now-available skip control is activated", () => page.evaluate(
      "window.clicked.length === 1 && window.clicked[0] === 'countdown'"));
    await page.evaluate("skip.title = 'Skip advertisement'");
    assert.deepEqual(await page.evaluate("window.clicked"), ["countdown"]);
    assert.ok(await page.evaluate("!video.paused && video.playbackRate === 1 && video.controls"));

    await page.evaluate(`(() => {
      history.replaceState(null, "", "/details");
      const next = skip.cloneNode(true);
      skip.replaceWith(next);
      window.skip = next;
    })()`);
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.deepEqual(await page.evaluate("window.clicked"), ["countdown"], "ignore a player retained on an unrelated route");
    await page.evaluate("history.replaceState(null, '', '/player/x8lr5.html?video=x84sh87')");
    await until("replacement skip control on the restored player route", () => page.evaluate("window.clicked.length === 2"));
    await set({cosmeticFiltering: false});
    await until("companion returns on opt-out", () => visible("companion"));
    await page.evaluate("skip.replaceWith(skip.cloneNode(true))");
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.deepEqual(await page.evaluate("window.clicked"), ["countdown", "countdown"], "opt-out leaves the replacement control untouched");
  } finally { await page.close(); }
}
