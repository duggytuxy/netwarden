"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = readFileSync(join(__dirname, "../extension/youtube-player-data.js"), "utf8");

function documentContext(url) {
  const window = new EventTarget();
  window.top = window;
  window.fetch = () => { throw new Error("Unexpected request"); };
  return vm.createContext({window, location: new URL(url), Event});
}

test("YouTube live updates work from a Firefox background page and a Chromium worker", () => {
  const firefox = documentContext("moz-extension://fixture/_generated_background_page.html");
  for (const background of [firefox, vm.createContext({})]) {
    vm.runInContext(script, background);
    const configure = background.NetwardenConfigureYouTubePlayer;
    assert.equal(typeof configure, "function");
    // The browser serializes the function without its background scope.
    const page = documentContext("https://www.youtube.com/watch?v=fixture");
    const update = vm.runInContext("(" + configure.toString() + ")", page);
    const original = page.window.fetch;
    const response = () => ({playabilityStatus: {status: "OK"}, videoDetails: {videoId: "fixture"}, playerAds: [1]});
    update(true);
    assert.notEqual(page.window.fetch, original);
    page.window.ytInitialPlayerResponse = response();
    assert.equal(page.window.ytInitialPlayerResponse.playerAds.length, 0);
    update(false);
    assert.equal(page.window.fetch, original);
    page.window.ytInitialPlayerResponse = response();
    assert.equal(page.window.ytInitialPlayerResponse.playerAds.length, 1);
  }
});

test("page-world YouTube injection never publishes the background helper", () => {
  for (const [url, enabled] of [["https://m.youtube.com/", true], ["https://www.youtube.com:8443/", false],
    ["http://www.youtube.com/", false], ["https://unrelated.test/", false]]) {
    const page = documentContext(url);
    const original = page.window.fetch;
    vm.runInContext(script, page);
    assert.equal(page.NetwardenConfigureYouTubePlayer, undefined);
    assert.equal(page.window.fetch !== original, enabled, url);
  }
});
