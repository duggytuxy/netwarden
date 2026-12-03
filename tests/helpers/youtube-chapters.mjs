import assert from "node:assert/strict";
import { until } from "./chromium.mjs";

export async function testYouTubeSponsorChapters(open, set) {
  await set({ enabled: true, mode: "listed", cosmeticFiltering: true, allowlist: [] });
  const page = await open("https://www.youtube.com/watch?v=chapters");
  try {
    await until("watch fixture", () => page.evaluate("document.title === 'Local inbox fixture'"));
    await page.evaluate(`(() => {
      document.body.innerHTML = '<ytd-watch-flexy video-id="chapters"><div id="movie_player" class="html5-video-player">' +
        '<video class="html5-main-video" muted></video><span class="ytp-chapter-title-content">Introduction</span></div>' +
        '<div id="description-inline-expander"><div id="expanded"></div></div>' +
        '<button id="play">Play</button></ytd-watch-flexy><div id="ad" data-ad-slot="sample">Ad</div>';
      window.media = document.querySelector("video");
      window.chapterTitle = document.querySelector(".ytp-chapter-title-content");
      window.list = document.createElement("yt-attributed-string");
      for (const [t, name] of [[0,"Introduction"], [10,"Sponsor\\u00a0: Example"], [20,"Interview"]]) {
        const anchor = document.createElement("a");
        anchor.href = "/watch?v=chapters" + (t ? "&t=" + t + "s" : "");
        anchor.textContent = t === 0 ? "0:00" : "0:" + t;
        list.append(anchor, " " + name + "\\n");
      }
      document.getElementById("play").onclick = () => media.play();
      fetch("/media/chapters.webm").then(r => r.blob()).then(blob => media.src = URL.createObjectURL(blob));
    })()`);
    await until("chapter fixture loaded", () => page.evaluate("media.seekable.length && media.seekable.end(0) === 40 && !ad.getClientRects().length"));
    await page.click("#play");
    await until("program playing", () => page.evaluate("media.currentTime > 0.1"));
    // The client-side watch page replaces the expander after playback has already started.
    await page.evaluate(`(() => {
      const old = document.getElementById("description-inline-expander");
      const replacement = old.cloneNode();
      replacement.innerHTML = '<button id="expand">More</button><div id="expanded"></div>';
      replacement.querySelector("button").onclick = () => replacement.querySelector("#expanded").append(list);
      old.replaceWith(replacement);
    })()`);
    await page.click("#expand");
    const seek = start => page.evaluate("media.currentTime = " + start);
    const pass = value => until("program passes " + value, () => page.evaluate("media.currentTime > " + value));
    await seek(10);
    await pass(10.4);
    assert.ok(await page.evaluate("media.currentTime < 15"), "an unrelated active chapter must keep playing");
    await page.evaluate("chapterTitle.textContent = 'Sponsor: Example'; document.querySelector('ytd-watch-flexy').setAttribute('video-id','previous')");
    await pass(10.9);
    assert.ok(await page.evaluate("media.currentTime < 15"), "stale episode metadata must keep playing");
    await page.evaluate("document.querySelector('ytd-watch-flexy').setAttribute('video-id','chapters')");
    await pass(20);
    assert.ok(await page.evaluate("media.currentTime < 22 && !media.paused"), "resume at the next chapter");
    await seek(11);
    await pass(11.5);
    assert.ok(await page.evaluate("media.currentTime < 15"), "the user can replay the sponsor");
    await set({ enabled: true, mode: "listed", cosmeticFiltering: false, allowlist: [] });
    await until("cosmetic protection off", () => page.evaluate("ad.getClientRects().length > 0"));
    await page.evaluate(`history.replaceState(null,"","/watch?v=other");
      document.querySelector("ytd-watch-flexy").setAttribute("video-id","other");
      for(const a of list.querySelectorAll("a")) a.href = a.href.replace("chapters","other");
      document.dispatchEvent(new Event("yt-navigate-finish"))`);
    await seek(10);
    await pass(10.5);
    assert.ok(await page.evaluate("media.currentTime < 15"));
    await page.evaluate('for (const a of list.querySelectorAll("a")) a.href = a.href.replace("other","unrelated")');
    await set({cosmeticFiltering: true});
    await until("cosmetic protection restored", () => page.evaluate("!ad.getClientRects().length"));
    await pass(11);
    assert.ok(await page.evaluate("media.currentTime < 15"), "timestamps for recommended videos must be ignored");
    const changeAttribution = title => page.evaluate(`(() => {
      for (const a of list.querySelectorAll("a")) a.href = a.href.replace("unrelated", "other");
      list.querySelectorAll("a")[1].nextSibling.data = " " + ${JSON.stringify(title)} + "\\n";
      chapterTitle.textContent = ${JSON.stringify(title)};
    })()`);
    await changeAttribution("How to get sponsored by a company");
    await seek(10);
    await pass(10.5);
    assert.ok(await page.evaluate("media.currentTime < 15"), "a discussion of sponsorship is an ordinary chapter");
    await changeAttribution("Sponsorisé par Example");
    await pass(20);
    assert.ok(await page.evaluate("media.currentTime < 22 && !media.paused"), "an explicit sponsor attribution skips to the next chapter");
  } finally { await page.close(); }
}
