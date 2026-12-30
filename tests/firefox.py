"""Run NETwarden's packaged desktop add-on in a clean, headless Firefox profile."""

import argparse
import base64
from collections import Counter
from contextlib import closing
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile

SOURCE = "source.firefox.test"
SECOND = "second.other.test"
BLOCKED = "listed.firefox.test"
CONTROL = "allowed.example.test"
MISLEADING = "github.com.fixture.test"
CHILD = "cdn." + BLOCKED
READER = "fr.scribd.com"
READER_EVENTS = "wa.scribd.com"
META = "connect.facebook.net"
TV_GUIDE = "www.programme-tv.net"
TV_AD_SCRIPT = "/scds/advertising-core/5.240.0/core-ads.js"
IP_CHECK = "whatsmyip.com"
PROFILE = "www.linkedin.com"
PROFILE_CHILD = "destination.test"
EXCEPTION = "safe." + BLOCKED
HOSTS = (SOURCE, SOURCE + ".", SECOND, BLOCKED, CHILD, CONTROL, MISLEADING, READER, READER_EVENTS,
         BLOCKED + ".", CONTROL + ".", EXCEPTION, EXCEPTION + ".", CHILD + ".")


class Fixture(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def do_CONNECT(self):
        # The profile sends external HTTPS traffic to this closed proxy.
        self.server.receipts[(self.path.partition(":")[0], "CONNECT")] += 1
        self.send_error(403)

    def do_GET(self):
        host = self.headers.get("Host", "").partition(":")[0]
        if host not in self.server.fixture_hosts or not self.path.startswith("/"):
            self.send_error(403)
            return
        self.server.receipts[(host, self.path)] += 1
        if self.path.startswith("/outbound/"):
            self.server.outbound[(host, self.command, self.path)] += 1
        if self.headers.get("Upgrade", "").lower() == "websocket":
            key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
            self.send_response(101)
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", base64.b64encode(hashlib.sha1(key.encode()).digest()).decode())
            self.end_headers()
            self.connection.settimeout(4)
            self.connection.recv(128)
            self.wfile.write(bytes([0x88, 0]))
            self.close_connection = True
            return
        if host == READER and self.path == "/fixture-decline" and self.command == "POST":
            self.send_response(204)
            self.send_header("Set-Cookie", "fixture_declined=1; Path=/; Secure; HttpOnly; SameSite=Lax")
            self.end_headers()
            return
        if host == PROFILE_CHILD and self.path in ("/local-spotlight-frame", "/local-preview-frame"):
            body = (b'<!doctype html><meta name="adType" content="spotlight-right-rail">'
                    b'<div id="ads-container" data-creative="urn:li:sponsoredCreative:42">'
                    b'<section class="da-card-creative"><a href="/li/tscp/sct">Offer</a></section></div>'
                    if self.path == "/local-spotlight-frame" else b'<!doctype html><a href="/settings/">Settings</a>')
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if host == READER and self.path == "/document/fixture":
            # Expose only the presence of the synthetic choice in this disposable profile.
            declined = "fixture_declined=1" in self.headers.get("Cookie", "").split("; ")
            body = b"""<!doctype html><meta charset=utf-8><title>Local reader</title>
              <div id="bar" class="randomized">
                <div data-e2e="dismissible-ad-header-scribd_adhesion">Ad</div></div>
              <div id="provider" class="ad-placement"><div><ins data-revive-zoneid="1" data-revive-id="sample">Ad</ins></div></div>
              <div data-ad-unit="reused"><button id="play">Play</button></div>
              <main id="document_container"><div class="outer_page_container">
                <article id="page">Document text</article>
                <div class="between_page_portal_root" id="slot">
                  <a href="/oauth/signup" data-google-interstitial="false" data-google-vignette="false">Promo</a>
                </div>
                <div class="between_page_portal_root"><button id="next">Next page</button></div>
              </div></main>
              <div class="mixed">
                <div data-e2e="dismissible-ad-header-scribd_adhesion">Ad</div>
                <aside role="dialog" aria-label="Cookie choices">
                  <button id="decline">Decline</button><button id="accept">Accept</button>
                </aside>
              </div>
              <script>
                document.querySelector('#next').onclick = () => document.querySelector('#page').textContent = 'Page two';
                document.querySelector('#accept').onclick = () => document.body.dataset.accepted = 'true';
                document.querySelector('#decline').onclick = async () => {
                  const response = await fetch('/fixture-decline', {method:'POST'});
                  if (response.ok) document.body.dataset.saved = 'true';
                };
              </script>"""
            if declined:
                body += b'<span id="declined">Choice retained</span>'
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if host == META or self.path.startswith("/source-check.js") or (host == TV_GUIDE and self.path == TV_AD_SCRIPT):
            body = (b"document.currentScript.dataset.ran = 'yes'" if host == META else
                    b"window.executed.push(new URL(document.currentScript.src).hostname)")
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript")
            if host == META:
                self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        port = self.server.server_port
        body = f"""<!doctype html><meta charset=utf-8><title>Local NETwarden fixture</title>
          <a id=listed href="http://{BLOCKED}:{port}/link">Listed link</a>
          <a id=external href="http://{CONTROL}:{port}/external">External link</a>
          <a id=internal href="/internal">Internal link</a>
          <div id=guard-probe data-ad-slot="fixture"></div>
          <a id=misleading href="http://{MISLEADING}:{port}/warning">Built-in warning fixture</a>
          <form action="/unsafe" method=get target=fixture_result><input name=fixture type=password>
          <button id=submit>Submit fixture</button></form><iframe name=fixture_result></iframe>""".encode()
        self.send_response(200)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "text/html")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 128))
        self.do_GET()


class Marionette:
    """Use Firefox's length-prefixed WebDriver transport without installing a driver."""

    def __init__(self, process, port):
        self.sequence = 0
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f"Firefox exited with status {process.returncode}")
            try:
                self.socket = socket.create_connection(("127.0.0.1", port), timeout=.5)
                break
            except OSError:
                time.sleep(.1)
        else:
            raise TimeoutError("Firefox did not open its Marionette port")
        self.socket.settimeout(30)
        self.stream = self.socket.makefile("rb")
        assert self.read_packet()["applicationType"] == "gecko"
        # Direct Marionette sessions expect flat capabilities. Only the disposable
        # profile accepts self-signed TLS, behind the loopback-only fixture proxy.
        session = self.call("WebDriver:NewSession", {
            "acceptInsecureCerts": True, "timeouts": {"pageLoad": 10000, "script": 10000}
        })
        assert session["capabilities"]["acceptInsecureCerts"] is True

    def read_packet(self):
        length = bytearray()
        while True:
            char = self.stream.read(1)
            if char == b":":
                return json.loads(self.stream.read(int(length)))
            if not char or not char.isdigit() or len(length) > 8:
                raise ValueError("Invalid Marionette response length")
            length.extend(char)

    def call(self, operation, parameters=None):
        self.sequence += 1
        packet = json.dumps([0, self.sequence, operation, parameters or {}]).encode()
        self.socket.sendall(str(len(packet)).encode() + b":" + packet)
        kind, sequence, error, answer = self.read_packet()
        assert kind == 1 and sequence == self.sequence
        if error:
            raise RuntimeError(f"{operation}: {error['error']}: {error['message']}")
        return answer["value"] if isinstance(answer, dict) and set(answer) == {"value"} else answer

    def navigate(self, url):
        self.call("WebDriver:Navigate", {"url": url})

    def script(self, script, *args):
        return self.call("WebDriver:ExecuteScript", {"script": script, "args": list(args), "sandbox": None})

    def promise(self, expression, *args):
        script = """
          const done = arguments[arguments.length - 1];
          Promise.resolve().then(() => EXPRESSION).then(
            value => done({value}), error => done({error: String(error)}));
        """.replace("EXPRESSION", expression)
        reply = self.call("WebDriver:ExecuteAsyncScript", {"script": script, "args": list(args), "sandbox": None})
        if "error" in reply:
            raise RuntimeError(reply["error"])
        return reply.get("value")

    def element(self, selector):
        handle = self.call("WebDriver:FindElement", {"using": "css selector", "value": selector})
        return handle["element-6066-11e4-a52e-4f735466cecf"]

    def click(self, selector):
        self.call("WebDriver:ElementClick", {"id": self.element(selector)})

    def wait(self, expression, label):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if self.script("return " + expression):
                return
            time.sleep(.08)
        page = self.script("return [location.href, document.body?.innerText?.slice(0, 360)]")
        raise AssertionError(f"Timed out waiting for {label}. Page: {page}")

    def message(self, message):
        return self.promise("browser.runtime.sendMessage(arguments[0])", message)

    def set_options(self, patch):
        reply = self.message({"type": "updateSettings", "patch": patch})
        assert reply["ok"], reply

    def screenshot(self, path, selector=None):
        params = {"id": self.element(selector)} if selector else {"full": False}
        path.write_bytes(base64.b64decode(self.call("WebDriver:TakeScreenshot", params), validate=True))


def check_tv_guide(browser, address, seen, new_tab, loaded_document, toggle_action):
    # Keep the action popup on the selected fixture tab. The actual scripts
    # are served by the loopback TLS fixture, including the blocked path.
    tab = new_tab(address, True)
    try:
        document = loaded_document(tab, address)
        for control, level in [(None, "balanced"), ("#essential", "essential"), ("#enhanced", "enhanced"),
                               ("#enable", "balanced"), ("#disable", "pause"), ("#enable", "resume")]:
            if control:
                saved = {"essential": TV_GUIDE + " essential", "enhanced": TV_GUIDE + " enhanced",
                         "balanced": "balanced"}.get(level)
                toggle_action(control, True, [TV_GUIDE] if level == "pause" else [], saved)
                document = loaded_document(tab, address, document)

            visible = level in ("essential", "pause")
            before_ad, before_script = seen[TV_GUIDE, TV_AD_SCRIPT], seen[TV_GUIDE, "/source-check.js"]
            result = browser.promise("""browser.scripting.executeScript({
              target:{tabId:arguments[0]}, world:'MAIN', args:[arguments[1],arguments[2]],
              func:async (adScript, visible) => {
                const shown = id => document.getElementById(id).getBoundingClientRect().height > 0;
                const label = '<div class="ads-placeholder"><span class="ads-text">Ad</span></div>';
                const placer = '<div class="ads-core-placer" data-ads-core></div>';
                const box = '<div class="containerAds ads-paveHaut" id="ads-3">' + placer + '</div>';
                document.body.insertAdjacentHTML('beforeend', `
                  <style>.reservation {min-height:180px} .grid {display:grid;grid-template-columns:1fr 120px}</style>
                  <div class="ads-content coreads-skin-wrapper reservation" id="masthead">
                    <div class="ads-tabletDesktop"><div id="ads-1" class="containerAds ads-banniereHaute">
                      <div class="innerAds">${label}</div>
                    </div></div>
                  </div>
                  <div class="gridRow"><div class="gridRow-cards"><a id="show" href="/show">Film</a></div>
                    <div class="gridRow-ad reservation" id="row"><div class="gridRow-ads ads-tabletDesktop">
                      <div id="ads-2" class="containerAds ads-native"><div class="ads-lazyload" data-ads-core></div></div>
                    </div></div>
                  </div>
                  <div class="grid"><div class="grid-rows" id="listings">Film</div>
                    <div class="epgSidebar reservation" id="rail"><div class="ads-tabletDesktop">
                      <div class="ads-introText"></div>${box}</div></div>
                  </div>
                  <div id="ads-4" class="containerAds ads-outbrain reservation">
                    <div class="OUTBRAIN" data-widget-id="SF_1"></div>
                  </div>
                  <div class="prisma-player" data-ads-core><video id="player" controls></video></div>
                  <header><a id="search" class="headerTopbar-searchButton" data-lemrock-search href="/search">Search</a></header>
                  <div class="reservation" id="lemrock-edito-launcher-bubble" data-lemrock-component="edito-launcher-bubble"></div>
                  <div id="lemrock-chat" data-lemrock-component="chat"><button>Close</button></div>
                  <div class="containerAds" id="ads-5">${label}${placer}<button id="choice">Decline</button></div>`);
                window.executed = [];
                const load = src => new Promise(resolve => {
                  const script = document.createElement('script');
                  script.onload = () => resolve(true);
                  script.onerror = () => resolve(false);
                  script.src = src;
                  document.body.append(script);
                });
                const scripts = await Promise.all([load(adScript), load('/source-check.js')]);
                const slots = ['masthead','row','rail','ads-4'];
                for (let i=0; i<80 && !slots.every(id => shown(id) === visible); ++i) {
                  await new Promise(resolve => setTimeout(resolve, 25));
                }
                const layout = slots.map(shown);
                // Reuse an empty slot as a control, then as inventory again.
                // Check each element separately so opposite errors cannot cancel.
                const recycled = document.createElement('div');
                recycled.dataset.adSlot = 'local';
                recycled.className = 'reservation';
                document.body.append(recycled);
                const present = () => recycled.getBoundingClientRect().height > 0;
                const recycledStates = [present()];
                recycled.setAttribute('role', 'alert');
                recycledStates.push(present());
                recycled.removeAttribute('role');
                for (const tag of ['a', 'button', 'video', 'input']) {
                  const child = document.createElement(tag);
                  if (tag === 'a') child.href = '/story';
                  child.textContent = 'Local control';
                  recycled.append(child);
                  recycledStates.push(present());
                  child.remove();
                  recycledStates.push(present());
                }
                // A wrapper can switch from ad inventory to a nested editorial
                // link and back without being replaced or losing its classes.
                const wrapper = document.createElement('span');
                wrapper.className = 'ad-slot';
                document.body.append(wrapper);
                const hidden = () => getComputedStyle(wrapper).display === 'none';
                const emptyStates = [hidden()];
                wrapper.textContent = 'Local headline';
                const text = document.createRange();
                text.selectNodeContents(wrapper);
                emptyStates.push(text.getBoundingClientRect().width > 0);
                const button = document.createElement('button');
                button.textContent = 'Local action';
                wrapper.replaceChildren(button);
                emptyStates.push(button.getBoundingClientRect().width > 0);
                wrapper.replaceChildren();
                emptyStates.push(hidden());
                wrapper.append(recycled);
                const flattened = () => getComputedStyle(wrapper).display === 'contents';
                const wrapperStates = [flattened(), present()];
                const nested = document.createElement('div');
                const link = document.createElement('a');
                link.href = '/story';
                link.textContent = 'Local story';
                nested.append(link);
                recycled.append(nested);
                wrapperStates.push(flattened(), present(), link.getClientRects().length > 0);
                link.removeAttribute('href');
                wrapperStates.push(flattened(), present());
                nested.setAttribute('role', 'status');
                wrapperStates.push(flattened(), present());
                wrapper.remove();
                const listings = document.getElementById('listings');
                const gap = listings.parentElement.offsetWidth - listings.offsetWidth;
                // Rebuild the rail between frames instead of giving each
                // insertion an arbitrary timeout to settle.
                const rail = document.getElementById('rail');
                const cycles = [];
                for (let i=0; i<4; i++) {
                  await new Promise(resolve => requestAnimationFrame(resolve));
                  rail.innerHTML = box;
                  const placement = rail.querySelector('.ads-core-placer');
                  placement.innerHTML = '<a href="/offer" rel="sponsored" id="reused">Offer</a>';
                  const reserved = shown('rail');
                  const width = listings.parentElement.offsetWidth - listings.offsetWidth;
                  const link = document.getElementById('reused');
                  link.removeAttribute('rel');
                  link.setAttribute('href', '/story');
                  const usable = shown('reused') && shown('rail');
                  link.remove();
                  cycles.push([reserved, width, usable, shown('rail')]);
                }
                document.getElementById('ads-2').insertAdjacentHTML('beforeend','<a id="story" href="/story">News</a>');
                const bubble = shown('lemrock-edito-launcher-bubble');
                const search = document.getElementById('search');
                search.setAttribute('aria-disabled', 'true');
                const fallback = shown('lemrock-edito-launcher-bubble');
                search.removeAttribute('aria-disabled');
                return {scripts, ran:window.executed, layout, gap, cycles, bubble, fallback, recycledStates, wrapperStates, emptyStates,
                  controls:['player','choice','show','story','search','lemrock-chat'].map(shown)};
              }
            }).then(([frame]) => frame.result)""", tab, TV_AD_SCRIPT, visible)
            assert result["layout"] == [visible] * 4 and all(result["controls"]), (level, result)
            assert result["recycledStates"] == [visible, True] + [True, visible] * 4, (level, result)
            assert result["emptyStates"] == [not visible, True, True, not visible], (level, result)
            assert result["wrapperStates"] == [not visible, visible, False, True, True,
                                               not visible, visible, False, True], (level, result)
            assert result["bubble"] == visible and result["fallback"], (level, result)
            assert result["gap"] == (120 if visible else 0), (level, result)
            assert result["cycles"] == [[visible, result["gap"], True, visible]] * 4, (level, result)
            assert result["scripts"] == [level == "pause", True], (level, result)
            assert result["ran"] == [TV_GUIDE] * (1 + int(level == "pause")), (level, result)
            assert seen[TV_GUIDE, TV_AD_SCRIPT] == before_ad + int(level == "pause"), level
            assert seen[TV_GUIDE, "/source-check.js"] == before_script + 1, level
    finally:
        browser.promise("browser.tabs.remove(arguments[0])", tab)
    print("Verified TV guide scripts, late ad reservations, editorial content and site levels on Firefox", flush=True)


def check_outbound(browser, url, options, original, receipts):
    """Compare native cancellations with actual HTTP and HTTPS recipients."""
    expected = Counter()

    def send(host, label, allowed):
        prefix = f"/outbound/{label}/"
        results = browser.promise("""(async base => {
          async function sendFetch(method) {
            try {
              const response = await fetch(base + 'fetch-' + method, {method, cache:'no-store',
                body: method === 'POST' ? 'fixture' : undefined});
              return response.status;
            } catch (error) {
              if (error.name !== 'TypeError') throw error;
              return 0;
            }
          }
          function sendRequest(method) {
            return new Promise(resolve => {
              const request = new XMLHttpRequest();
              request.open(method, base + 'xhr-' + method);
              request.onload = () => resolve(request.status);
              request.onerror = () => resolve(0);
              request.send(method === 'POST' ? 'fixture' : null);
            });
          }
          // A queued beacon can still be refused by the browser.
          if (!navigator.sendBeacon(base + 'beacon', 'fixture')) throw Error('Beacon not queued');
          return Promise.all([sendFetch('GET'), sendFetch('POST'), sendRequest('GET'), sendRequest('POST')]);
        })(arguments[0])""", url(host, prefix))
        assert results == [200 if allowed else 0] * 4, (label, results)
        if allowed:
            for kind in ("fetch-", "xhr-"):
                for method in ("GET", "POST"):
                    expected[host, method, prefix + kind + method] += 1
            expected[host, "POST", prefix + "beacon"] += 1
            deadline = time.monotonic() + 4
            while expected - receipts.copy() and time.monotonic() < deadline:
                time.sleep(.05)
        actual = receipts.copy()
        assert actual == expected, (label, actual - expected, expected - actual)

    assert original["restrictOutbound"] is False and original["outboundProfiles"] == []
    try:
        browser.set_options({"blockResources": True, "blocklist": [BLOCKED], "allowlist": [CONTROL],
                             "outboundProfiles": [" ".join((SOURCE, SECOND, BLOCKED))]})
        browser.navigate(url(SOURCE, "/"))
        send(CONTROL, "off", True)
        send(PROFILE_CHILD, "off-tls", True)
        options()
        browser.wait("document.querySelector('#restrictOutbound:enabled') && document.querySelector('#outboundProfiles:enabled')",
                     "editable outbound profile")
        browser.click("#restrictOutbound")
        browser.wait("document.getElementById('save-status').dataset.state === 'saved'", "outbound activation")
        assert browser.message({"type": "getSettings"})["settings"]["restrictOutbound"] is True
        browser.navigate(url(SOURCE, "/"))
        send(CONTROL, "generic-allow", False)
        send(PROFILE_CHILD, "unlisted-tls", False)
        send(BLOCKED, "manual", False)
        send(SECOND, "approved", True)
        send(SOURCE, "same", True)
        browser.navigate(url(SOURCE + ".", "/"))
        send(CONTROL, "dotted-source", False)
        send(SECOND, "dotted-approved", True)
        browser.navigate(url(SECOND, "/"))
        send(CONTROL, "other-source", True)
        options()
        browser.set_options({"pausedSites": [SOURCE]})
        browser.navigate(url(SOURCE, "/"))
        send(BLOCKED, "manual-paused", False)
        send(CONTROL, "paused", True)
        options()
        browser.set_options({"pausedSites": [], "blockResources": False})
        browser.navigate(url(SOURCE, "/"))
        send(CONTROL, "independent", False)
        send(SECOND, "still-approved", True)
    finally:
        options()
        browser.set_options(original)
    print("Verified outbound Fetch, XHR and Beacon receipts, initiator scope, pauses and manual precedence", flush=True)
    return expected


def exercise(browser, server, reader, origin, screenshots, downloads, static_rules):
    def url(host, path):
        if host in reader.fixture_hosts:
            return f"https://{host}:{reader.server_port}{path}"
        return f"http://{host}:{server.server_port}{path}"

    def fetch(host, path):
        return browser.promise("fetch(arguments[0], {cache:'no-store'}).then(() => true, () => false)", url(host, path))

    def options():
        browser.navigate(origin + "/options.html")
        browser.wait("document.querySelector('#settings-form')?.hidden === false", "settings form")

    def popup(enabled):
        browser.navigate(origin + "/popup.html")
        browser.wait(f"document.querySelector('#status-card')?.dataset.enabled === '{str(enabled).lower()}'", "popup status")

    def check_socket(host, path):
        return browser.promise("""new Promise(resolve => {
          const socket = new WebSocket(arguments[0]);
          socket.onopen = () => { resolve(true); socket.close(); };
          socket.onerror = () => resolve(false);
        })""", url(host, path).replace("http:", "ws:", 1))

    seen = server.receipts
    source = url(SOURCE, "/")
    popup(False)
    expressions = [rule for rule in static_rules if rule["condition"].get("regexFilter")]
    assert expressions
    for rule in expressions:
        condition = rule["condition"]
        query = {"regex": condition["regexFilter"], "isCaseSensitive": condition.get("isUrlFilterCaseSensitive", False),
                 "requireCapturing": False}
        result = browser.promise("browser.declarativeNetRequest.isRegexSupported(arguments[0])", query)
        assert result["isSupported"], ("Rejected static rule", rule["id"], result)
    print("Verified packaged Firefox expressions with their declared case flags", flush=True)
    fresh = browser.message({"type": "getSettings"})
    assert fresh["settings"]["mode"] == "listed" and fresh["settings"]["enabled"] is False, fresh
    assert fresh.get("offerDefaultLists") is True
    assert browser.message({"type": "getLists"}) == {"ok": False, "error": "notAllowed"}
    browser.wait("document.querySelector('#default-lists-offer:not([hidden]) #use-default-lists:checked:enabled')",
                 "default lists offered before the first activation")
    browser.click("#use-default-lists")
    assert not browser.script("return document.getElementById('use-default-lists').checked")
    assert not browser.message({"type": "getSettings"})["settings"]["enabled"]
    browser.click("#enable")
    browser.wait("document.querySelector('#status-card').dataset.enabled === 'true'", "popup enable")
    options()
    browser.wait("document.querySelector('#add-default-lists:enabled')", "optional starter lists in a regular window")
    assert browser.script("return document.getElementById('default-lists-offer').hidden")
    assert browser.script("return document.getElementById('domain-count').hidden")
    assert "offerDefaultLists" not in browser.message({"type": "getSettings"})
    assert browser.message({"type": "getLists"})["lists"] == []
    providers = browser.script("return Object.values(NetwardenListSources.defaults).map(url => new URL(url).hostname)")
    assert len(providers) == 7 and all(not seen[host, "CONNECT"] for host in providers)
    assert browser.script("""return Object.entries(NetwardenListSources.defaults).every(([id, url]) =>
        !NetwardenListSources.needsDataConsent(url, undefined, id))""")
    assert "authenticationInfo" not in browser.promise("browser.permissions.getAll()").get("data_collection", [])
    print("Verified offline Firefox activation without subscriptions or optional data permissions", flush=True)
    assert browser.message({"type": "setPopupProtection", "enabled": False}) == {"ok": False, "error": "notAllowed"}
    assert browser.message({"type": "getDashboard"})["error"] == "notAllowed"
    browser.navigate(origin + "/dashboard.html")
    browser.wait("document.querySelector('#report')?.hidden === false", "local dashboard")
    assert browser.script("return document.querySelectorAll('#checks li').length") == 10
    assert browser.message({"type": "getSettings"})["error"] == "notAllowed"
    assert browser.message({"type": "getDashboard"})["snapshot"]["enabled"] is True
    browser.click("#download")
    browser.click("#pdf")
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        json_files = list(downloads.glob("NETwarden-*.json"))
        reports = list(downloads.glob("NETwarden-*.pdf"))
        if len(reports) == len(json_files) == 1 and reports[0].read_bytes().endswith(b"%%EOF\n"):
            break
        time.sleep(0.1)
    assert len(json_files) == len(reports) == 1, "Missing local dashboard download"
    snapshot = json_files[0].read_bytes()
    assert json.loads(snapshot)["scope"] == "local-configuration"
    pdf = reports[0].read_bytes()
    encoded_digest = hashlib.sha256(snapshot).hexdigest().encode().hex().encode()
    assert pdf.startswith(b"%PDF-1.4") and pdf.count(encoded_digest) == 2, "Unmatched audit exports"
    print("Verified local JSON and PDF downloads with matching SHA-256")
    options()
    print("Verified the dashboard and its dedicated message scope")
    browser.wait("document.querySelector('#category-gambling:enabled')", "category subscriptions")
    assert not browser.script("return document.querySelector('#category-controls :checked') !== null")
    # Keep the closed HTTPS proxy in place. The real transport failure must leave the switch off.
    browser.click("#category-gambling")
    browser.wait("document.querySelector('#category-status').dataset.error === 'true' && "
                 "document.querySelector('#category-gambling:enabled')", "failed category import")
    assert not browser.script("return document.querySelector('#category-gambling').checked")
    # Feed the packaged worker a synthetic publisher response and verify native rules on loopback.
    categories = browser.script("return Object.keys(NetwardenListSources.categories)")
    assert len(categories) == 18
    assert browser.script("return document.querySelectorAll('#category-controls [role=switch]:enabled').length") == len(categories)
    for category in categories:
        address = browser.script("return NetwardenListSources.categories[arguments[0]]", category)
        reply = browser.message({"type": "importList", "name": category, "text": "0.0.0.0 " + BLOCKED,
                                 "source": {"type": "https", "url": address, "category": category}})
        assert reply["ok"] and reply["refresh"][category]["viaCategory"], reply
        browser.navigate(origin + "/dashboard.html")
        browser.wait("document.querySelector('#verified')?.textContent === '1 / 1'", "native sample")
        summary = browser.message({"type": "getDashboard"})["snapshot"]
        assert summary["lists"]["categories"] == 1 and summary["lists"]["https"]["recentRules"] == 1
        browser.navigate(source)
        path = "/category-" + category
        assert fetch(CONTROL, path) and not fetch(BLOCKED, path)
        assert seen[CONTROL, path] == 1 and not seen[BLOCKED, path]
        if category == categories[0]:
            assert fetch(CONTROL + ".", path) and not fetch(BLOCKED + ".", path)
            assert seen[CONTROL + ".", path] == 1 and not seen[BLOCKED + ".", path]
        assert not fetch(CHILD, path) and not seen[CHILD, path]
        options()
        selector = "#category-" + category
        browser.wait(f"document.querySelector('{selector}:enabled:checked')", "installed category")
        browser.click(selector)
        browser.wait(f"document.querySelector('{selector}:enabled:not(:checked)')", "removed category")
        assert not browser.message({"type": "getLists"})["lists"]
        browser.navigate(source)
        assert fetch(BLOCKED, path) and seen[BLOCKED, path] == 1
        assert fetch(CHILD, path) and seen[CHILD, path] == 1
        options()
    print("Verified category import failure, domain and subdomain filtering and targeted removal")

    # Compare native decisions against the canonical list before and after a scope change.
    domains = [CHILD, BLOCKED, "@@||" + EXCEPTION + "^", "@@||sub." + EXCEPTION + "^"]
    reply = browser.message({"type": "importList", "name": "compact", "text": "\n".join(domains)})
    assert reply["ok"] and reply["lists"][0]["blocked"] == 2 and reply["lists"][0]["exceptions"] == 2
    for sockets in (True, False):
        browser.set_options({"blockWebSockets": sockets})
        installed = browser.promise("browser.declarativeNetRequest.getDynamicRules().then(rs => rs.filter(r => r.id >= 100))")
        assert len(installed) == 1
        condition = installed[0]["condition"]
        assert set(condition["requestDomains"]) == {BLOCKED, BLOCKED + "."}
        assert set(condition["excludedRequestDomains"]) == {EXCEPTION, EXCEPTION + "."}
        assert ("websocket" in condition["resourceTypes"]) == sockets
        browser.navigate(source)
        path = "/compact-" + str(sockets)
        for host in (BLOCKED, CHILD, EXCEPTION, CONTROL):
            for suffix in ("", "."):
                allowed = host in (EXCEPTION, CONTROL)
                assert fetch(host + suffix, path) == allowed
                assert seen[host + suffix, path] == int(allowed)
        options()
    # Preview the stored child even when its native parent also covers it.
    for host in (CHILD, EXCEPTION, CONTROL):
        destination = url(host, "/local-preview")
        result = browser.message({"type": "previewNavigation", "address": destination})
        assert result["ok"] and result["decision"] == ("blocked" if host == CHILD else "unmatched"), result
        if host == CHILD:
            assert result["evidence"][0]["domain"] == CHILD
        assert not seen[host, "/local-preview"]
    assert browser.message({"type": "removeList", "name": "compact"})["ok"]
    print("Verified native suffix compaction, scoped exceptions, both DNS forms and retained list counts", flush=True)

    # An exact URL entered manually must still require consent. Restoring an
    # existing switch subscription must offer a real offline choice.
    address = browser.script("return NetwardenListSources.categories.phishing")
    download = {"type": "downloadSubscription", "url": address}
    assert browser.message(download)["error"] == "customSubscriptionConsent"
    reply = browser.message({"type": "importList", "name": "topic", "text": BLOCKED,
                             "source": {"type": "https", "url": address, "category": "phishing"}})
    assert reply["ok"] and reply["refresh"]["topic"]["viaCategory"]
    token = str(uuid.uuid4())
    assert browser.message({"type": "exportBackup", "token": token})["ok"]
    restore = {"type": "restoreBackup", "token": token}
    preview = browser.message(restore)
    assert preview["error"] == "reviewSubscriptions" and preview["customSubscription"]
    result = browser.message({**restore, "decision": "offline", "approval": preview["approval"]})
    assert result["ok"] and result["refresh"]["topic"]["type"] == "snapshot"
    browser.navigate(source)
    assert not fetch(BLOCKED, "/restored-offline") and not seen[BLOCKED, "/restored-offline"]
    options()
    assert browser.message({"type": "removeList", "name": "topic"})["ok"]
    assert not browser.message({"type": "getLists"})["lists"]
    print("Verified same-profile restore consent and offline category filtering")
    if screenshots:
        for language in ("en", "fr"):
            browser.set_options({"language": language})
            popup(True)
            browser.wait("document.documentElement.lang === " + json.dumps(language), "localized popup")
            browser.screenshot(screenshots / f"popup-{language}.png", "body")
            options()
            browser.screenshot(screenshots / f"options-{language}.png")
            browser.screenshot(screenshots / f"protections-{language}.png", ".protection-panel")
        browser.set_options({"language": "auto"})
    browser.script("""
      const field = document.getElementById('blocklist');
      field.value = arguments[0];
      field.dispatchEvent(new Event('input', {bubbles:true}));""", BLOCKED)
    assert not browser.message({"type": "getSettings"})["settings"]["blocklist"]
    browser.script("document.querySelector('#blocklist').dispatchEvent(new Event('change', {bubbles:true}))")
    saved = "document.querySelector('#save-status')?.dataset.state === 'saved' && !document.querySelector('#editor').disabled"
    browser.wait(saved, "automatic blocklist save")
    for field in ("blockUnsafePasswords", "blockWebSockets", "restrictBaseUri"):
        browser.click("#" + field)
        browser.wait(saved, "automatic save for " + field)
        assert browser.message({"type": "getSettings"})["settings"][field] is True
    browser.wait("document.querySelector('#preview-panel')?.hidden === false", "local preview")
    before = browser.message({"type": "getSettings"})["settings"]
    path = "/preview-fixture?token=private-value"
    for host, decision in ((BLOCKED, "blocked"), (CONTROL, "unmatched")):
        browser.script("""
          const field = document.querySelector('#preview-address');
          field.value = arguments[0];
          field.dispatchEvent(new Event('input', {bubbles:true}));""", url(host, path))
        browser.click("#preview-run")
        browser.wait(f"document.querySelector('#preview-result:not([hidden])')?.dataset.decision === '{decision}'",
                     "local preview " + decision)
        result = browser.script("return document.querySelector('#preview-result').textContent")
        assert host in result and "preview-fixture" not in result and "private-value" not in result
        other = CONTROL if host == BLOCKED else BLOCKED
        browser.script("""
          const field = document.getElementById('preview-address');
          field.value = arguments[0] + encodeURIComponent(arguments[1]);
          field.dispatchEvent(new Event('input', {bubbles:true}));""",
                       url(host, "/preview-fixture?next="), url(other, path))
        browser.click("#preview-run")
        browser.wait("!!document.querySelector('#preview-result:not([hidden]) .preview-included[data-decision]')",
                     "independent check for the embedded address")
        pair = browser.script("""
          const box = document.getElementById('preview-result');
          return [box.dataset.decision, box.querySelector('.preview-included').dataset.decision,
            ...Array.from(box.querySelectorAll('bdi'), el => el.textContent), !!box.querySelector('a'), box.textContent];""")
        text = pair.pop()
        assert pair == [decision, "unmatched" if host == BLOCKED else "blocked", host, other, False], pair
        assert "preview-fixture" not in text and "private-value" not in text
    assert browser.message({"type": "getSettings"})["settings"] == before
    assert not any(route.startswith("/preview-fixture") for _, route in seen)
    print("Verified automatic saves and local previews without destination requests")
    browser.call("WebDriver:Refresh")
    browser.wait("document.querySelector('#blocklist')?.value === " + json.dumps(BLOCKED), "persisted private settings")
    assert browser.script("return document.querySelector('#preview-address').value === '' && document.querySelector('#preview-result').hidden")
    assert browser.promise("browser.storage.local.get(null)") == {}
    rules = browser.promise("browser.declarativeNetRequest.getDynamicRules().then(rules => rules.map(r => r.id))")
    assert 3 in rules and 6 in rules
    print("Verified clean installation, UI permissions, private settings and rule registration", flush=True)

    # Keep the original settings tab clean for the independent badge assertions below.
    original_tab = browser.call("WebDriver:GetWindowHandle")
    check_tab = browser.call("WebDriver:NewWindow", {"type": "tab"})["handle"]
    browser.call("WebDriver:SwitchToWindow", {"handle": check_tab})
    browser.navigate(url(IP_CHECK, "/"))
    browser.script("""
      const placement = '<div class="ad-label">Advertisement</div>' +
        '<div class="holidAds wmi-ad-slot" data-ad-unit="fixture" data-ad-format="banner"></div>';
      document.body.insertAdjacentHTML('beforeend', `
        <div class="home-top-ad" id="banner" style="min-height:180px">
          <aside class="ad-region">${placement}</aside>
        </div>
        <main><div class="ad-label" id="label">Result</div><output id="result">192.0.2.1</output></main>
        <aside class="ad-region">${placement}<button id="copy">Copy</button></aside>`);""")
    browser.wait("document.getElementById('banner').getBoundingClientRect().height === 0", "removed IP lookup banner")
    assert browser.script("""return ['label','result','copy'].every(id =>
        document.getElementById(id).getBoundingClientRect().height > 0)""")
    print("Verified IP lookup ad removal and preserved results and controls on Firefox", flush=True)

    # Live feeds can change the parent class and reuse a placement for a control.
    # Read each state immediately to catch missing style invalidations.
    transitions = browser.script("""
      const box = document.createElement('div');
      const inner = document.createElement('div');
      const slot = document.createElement('div');
      slot.id = 'div-gpt-ad-test';
      inner.append(slot);
      box.append(inner);
      document.body.append(box);
      const flattened = () => [box, inner].map(el => getComputedStyle(el).display === 'contents');
      const results = [flattened()];
      box.className = 'ad-placement';
      results.push(flattened());
      const link = document.createElement('a');
      link.href = '#editorial';
      link.textContent = 'Details';
      inner.append(link);
      results.push(flattened(), link.getBoundingClientRect().height > 0);
      link.remove();
      results.push(flattened());
      box.setAttribute('aria-live', 'polite');
      results.push(flattened());
      box.removeAttribute('aria-live');
      results.push(flattened());
      box.removeAttribute('class');
      results.push(flattened(), getComputedStyle(slot).display === 'none');
      box.remove();
      return results;
    """)
    normal, flat = [False, False], [True, True]
    assert transitions == [normal, flat, normal, True, flat, normal, flat, normal, True], transitions
    print("Verified recycled Firefox ad wrappers, editorial links and live regions", flush=True)

    # Keep the reader open while the settings tab changes one protection at a time.
    browser.navigate(url(READER, "/document/fixture"))
    reader_visible = """['page','next','decline','accept','play'].every(id =>
        document.getElementById(id)?.getBoundingClientRect().height > 0)"""
    ads_hidden = """['bar','slot','provider'].every(id => document.getElementById(id)?.getBoundingClientRect().height === 0)"""
    browser.wait(ads_hidden, "hidden reader promotion and adhesion bar")
    assert browser.script("return " + reader_visible)
    assert browser.script("return !document.body.dataset.accepted && !document.querySelector('#declined')")
    assert not seen[READER, "/fixture-decline"]
    assert fetch(READER, "/document/page-two") and seen[READER, "/document/page-two"] == 1
    assert not fetch(READER_EVENTS, "/log/dd") and not seen[READER_EVENTS, "/log/dd"]
    browser.click("#next")
    assert browser.script("return document.getElementById('page').textContent") == "Page two"
    browser.click("#decline")
    browser.wait("document.body.dataset.saved === 'true'", "explicit cookie choice")

    def change_reader_options(patch):
        browser.call("WebDriver:SwitchToWindow", {"handle": original_tab})
        browser.set_options(patch)
        browser.call("WebDriver:SwitchToWindow", {"handle": check_tab})

    def meta_script(path, allowed):
        before = seen[META, path]
        ran = browser.promise("""new Promise(resolve => {
          const node = document.createElement('script');
          node.onload = () => resolve(node.dataset.ran === 'yes');
          node.onerror = () => resolve(false);
          node.src = arguments[0];
          document.head.append(node);
        })""", url(META, path))
        assert ran == allowed and seen[META, path] == before + int(allowed), (path, ran, seen[META, path])

    pixel = "/en_US/fbevents.js?sample=1"
    assert not fetch(META, pixel) and not seen[META, pixel]
    meta_script(pixel, False)
    meta_script("/fr_FR/fbevents.js", False)
    meta_script("/fbevents.js", False)
    meta_script("/en_US/sdk.js", True)
    meta_script("/en_US/fbevents.js.map", True)
    change_reader_options({"cosmeticFiltering": False})
    browser.wait("['bar','slot','provider'].every(id => document.getElementById(id)?.getBoundingClientRect().height > 0)",
                 "restored reader promotions")
    assert not fetch(READER_EVENTS, "/log/dd") and not seen[READER_EVENTS, "/log/dd"]
    change_reader_options({"cosmeticFiltering": True, "blockResources": False})
    meta_script(pixel, True)
    assert fetch(META, pixel) and seen[META, pixel] == 2
    browser.wait(ads_hidden, "reapplied reader cosmetics")
    assert fetch(READER_EVENTS, "/log/dd") and seen[READER_EVENTS, "/log/dd"] == 1
    change_reader_options({"blockResources": True})
    meta_script(pixel, False)
    print("Verified Meta loader blocking, SDK delivery and reversible resource filtering", flush=True)
    browser.call("WebDriver:Refresh")
    browser.wait(ads_hidden, "restored reader protection")
    assert browser.script("return " + reader_visible + " && !!document.querySelector('#declined') && !document.body.dataset.accepted")
    assert seen[READER, "/fixture-decline"] == 1
    assert not fetch(READER_EVENTS, "/log/dd") and seen[READER_EVENTS, "/log/dd"] == 1
    print("Verified reader filtering, controls and explicit cookie choice on Firefox", flush=True)
    video_host = reader.video_host
    tag_host = "www.googletagmanager.com"
    browser.navigate(url(video_host, "/watch/local"))
    browser.wait("document.title === 'Local NETwarden fixture'", "local video fixture")
    for host, path in [(video_host, "/_xa/deep-ssp?local=1"), (tag_host, "/gtm.js?id=GTM-LOCAL")]:
        assert not fetch(host, path) and not seen[host, path]
    assert not browser.promise("fetch('/load/fail', {method:'POST'}).then(() => true, () => false)")
    assert not seen[video_host, "/load/fail"]
    for host, path in [(video_host, "/load/fail"), (video_host, "/_xa/tabinfo"), (tag_host, "/preview")]:
        assert fetch(host, path) and seen[host, path] == 1
    browser.script("""
        document.body.insertAdjacentHTML('beforeend',
            '<div id="slot"><ins data-spot-id="a" data-site-id="b">Ad</ins></div>' +
            '<div class="adblock-banner"><div class="adblock-message">Notice</div><button class="adblock-close">Close</button></div>' +
            '<video controls id="player"></video><button id="choice">Decline</button>');
    """)
    browser.wait("!document.querySelector('.adblock-banner').getClientRects().length && !document.querySelector('#slot ins').getClientRects().length",
                 "dismissible notice and marked ad")
    browser.script("document.querySelector('.adblock-banner').append(document.getElementById('choice'))")
    browser.wait("['choice','player'].every(id => document.getElementById(id).getClientRects().length)", "preserved controls")
    browser.script("""
        document.body.insertAdjacentHTML('beforeend', `<header class="site-header">
          <div id="adblock_tooltip" style="display:block!important;height:48px!important"><div class="warning_block">
            <template></template><div id="adblock_detected_message"><div class="detected-message-header">Notice</div>
            <a class="random" href="/premium_signup?type=AdBlock">Offer
            <a href="/support/tickets/new" target="_blank"><u>Support</u></a></a></div>
            <div id="adblock_close_button"><i>Close</i></div>
          </div></div><button id="account">Account</button></header>`);
    """)
    browser.wait("!document.querySelector('#adblock_tooltip').getBoundingClientRect().height && "
                 "!document.querySelector('#adblock_detected_message').getClientRects().length && "
                 "['account','player'].every(id => document.getElementById(id).getClientRects().length)",
                 "reconstructed header notice without a residual gap")
    browser.script("document.querySelector('.warning_block').setAttribute('data-consent', '')")
    browser.wait("document.querySelector('#adblock_detected_message').getClientRects().length", "preserved consent controls")
    print("Verified targeted delivery, tracking, notice and player controls on Firefox", flush=True)
    for step in range(1, 9):
        started = time.monotonic()
        address = url(video_host, "/watch/local-" + str(step))
        browser.script("""
            const link = document.createElement('a');
            link.id = 'next-program';
            link.href = arguments[0];
            link.textContent = 'Next video';
            if (arguments[1] > 4) link.onclick = event => {
              event.preventDefault();
              history.pushState({}, '', link.href);
              document.adoptedStyleSheets = [];
            };
            document.body.prepend(link);
        """, address, step)
        browser.click("#next-program")
        browser.wait("location.href === " + json.dumps(address) + " && document.readyState === 'complete'", "video transition")
        browser.script("""
            document.body.innerHTML = '<header class="site-header"><div id="adblock_tooltip">' +
              '<div class="warning_block"><div id="adblock_detected_message"><div class="detected-message-header">Notice</div>' +
              '<a href="/offer?type=AdBlock">Offer</a><a href="/support/tickets/new">Support</a></div>' +
              '<div id="adblock_close_button">Close</div></div></div></header>' +
              '<ins data-spot-id="a" data-site-id="b">Ad</ins><video id="program" controls></video>';
        """)
        denied = "/_xa/ads_batch?rapid=" + str(step)
        allowed = "/_xa/tabinfo?rapid=" + str(step)
        assert not fetch(video_host, denied) and not seen[video_host, denied]
        assert fetch(video_host, allowed) and seen[video_host, allowed] == 1
        time.sleep(max(0, .96 - (time.monotonic() - started)))
        assert browser.script("""return !document.querySelector('ins').getClientRects().length &&
          !document.querySelector('#adblock_tooltip').getClientRects().length &&
          !!document.querySelector('#program').getClientRects().length"""), step
    print("Verified eight rapid video transitions, blocked requests, visible controls and hidden placements", flush=True)
    browser.promise("""(async () => {
        history.pushState({}, '', '/watch/late');
        const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
        await tick(); await tick(); await tick();
        const theme = new CSSStyleSheet();
        theme.replaceSync('#program { padding-left: 13px }');
        document.adoptedStyleSheets = [theme];
    })()""")
    browser.wait("""!document.querySelector('#adblock_tooltip').getClientRects().length &&
        !document.querySelector('ins').getClientRects().length && document.getElementById('program').getClientRects().length &&
        getComputedStyle(document.getElementById('program')).paddingLeft === '13px'""", "late theme change before playback")
    browser.script("""
        document.body.insertAdjacentHTML('beforeend', '<aside id="fresh"><qrzvta><div><style></style>' +
          '<div id="rotated" class="fresh1700000000000">Ad</div></div></qrzvta></aside>');
    """)
    browser.wait("!document.getElementById('rotated').getClientRects().length", "late rail after a video transition")
    assert not fetch(video_host, "/_xa/ads_batch?late") and not seen[video_host, "/_xa/ads_batch?late"]
    assert fetch(video_host, "/_xa/tabinfo?late") and seen[video_host, "/_xa/tabinfo?late"] == 1
    print("Verified late style replacement and rotated placements without scrolling or playback", flush=True)
    options()
    original = browser.message({"type": "getSettings"})["settings"]
    assert not any(original[key] for key in ("protectDomains", "guardPasswordDestination", "restrictScriptSources"))
    expected_outbound = check_outbound(browser, url, options, original, server.outbound)
    browser.set_options({"restrictScriptSources": True, "scriptProfiles": [SOURCE + " " + SECOND],
                         "protectDomains": True, "protectedDomains": ["bank.test"], "guardPasswordDestination": True,
                         "blockUnsafePasswords": False, "allowlist": [CONTROL]})

    def run_scripts(host, expected):
        browser.navigate(url(host, "/script-profile"))
        executed = browser.promise("""
          (async () => {
            window.executed = [];
            for (const src of arguments[0]) {
              await new Promise(resolve => {
                const script = document.createElement('script');
                script.src = src;
                script.onload = script.onerror = resolve;
                document.body.append(script);
              });
            }
            return window.executed;
          })()""", [url(domain, "/source-check.js") for domain in [SOURCE, SECOND, CONTROL, BLOCKED]])
        assert executed == expected, executed

    run_scripts(SOURCE, [SOURCE, SECOND])
    assert not server.receipts[CONTROL, "/source-check.js"]
    browser.script("""
      document.getElementById("external").href = "http://bank.test.other.test/";
      const form = document.querySelector("form");
      form.method = "post";
      form.action = "https://login.example/form";
    """)
    browser.click("input[type=password]")
    browser.script("document.querySelector('form').action = 'https://other.example/changed'")
    browser.click("#submit")
    browser.wait("document.querySelector('[data-netwarden-notice=passwordDestination]')", "changed HTTPS origin")
    browser.click("#external")
    browser.wait("document.querySelector('[data-netwarden-notice=domainBlocked]')", "protected domain")
    run_scripts(SECOND, [SOURCE, SECOND, CONTROL])
    options()
    browser.set_options({"pausedSites": [SOURCE]})
    run_scripts(SOURCE, [SOURCE, SECOND, CONTROL])
    options()
    browser.set_options(original)
    browser.call("WebDriver:CloseWindow")
    browser.call("WebDriver:SwitchToWindow", {"handle": original_tab})
    print("Verified domain checks, password recipients and native script profiles on Firefox", flush=True)

    tab_id = browser.promise("browser.tabs.getCurrent().then(tab => tab.id)")

    def badge():
        return browser.promise("browser.action.getBadgeText({tabId:arguments[0]})", tab_id)

    def wait_for_guard():
        browser.wait("location.href === " + json.dumps(source) + " && document.readyState === 'complete' && "
                     "document.querySelector('#guard-probe') && "
                     "getComputedStyle(document.querySelector('#guard-probe')).display === 'none'",
                     "active protection on the current fixture document")

    assert badge() == ""
    browser.set_options({"blockUnsafePasswords": False})
    browser.navigate(source)
    wait_for_guard()
    # With password-root discovery off, the first trusted click must find the closed root itself.
    link = browser.script("""
      const host = document.createElement('div');
      const root = host.attachShadow({mode:'closed'});
      const link = document.createElement('a');
      link.textContent = 'Listed destination';
      link.href = arguments[0];
      root.append(link);
      document.body.prepend(host);
      return link;
    """, url(BLOCKED, "/closed-link"))
    browser.call("WebDriver:ElementClick", {"id": link["element-6066-11e4-a52e-4f735466cecf"]})
    browser.wait("document.querySelector('[data-netwarden-notice=blocked]')", "first click in closed root")
    assert browser.script("return location.href") == source and not seen[BLOCKED, "/closed-link"]
    options()
    deadline = time.monotonic() + 4
    while badge() != "1" and time.monotonic() < deadline:
        time.sleep(.05)
    assert badge() == "1", "The Firefox action badge must count the blocked click exactly once"

    browser.set_options({"blockUnsafePasswords": True})
    browser.navigate(source)
    wait_for_guard()
    # The page-world relay installs independently of the content settings.
    # Synchronize only on this local fixture, before creating the first root.
    browser.wait("Element.prototype[Symbol.for('NETwarden.formRoots')]?.wrapped === Element.prototype.attachShadow",
                 "closed-root notification relay on the password fixture")
    # requestSubmit fires inside the closed root. The fixture cancels both submissions before navigation.
    results = browser.script("""
      const host = document.createElement('section');
      document.body.append(host);
      const root = host.attachShadow({mode:'closed'});
      const form = document.createElement('form');
      form.innerHTML = '<input name="sample" type="password">';
      form.method = 'post';
      root.append(form);
      const results = [];
      form.addEventListener('submit', event => { results.push(event.defaultPrevented); event.preventDefault(); });
      for (const action of arguments[0]) {
        form.action = action;
        form.requestSubmit();
      }
      return results;
    """, [url(SOURCE, "/closed-form"), url(SOURCE, "/closed-form").replace("http:", "https:", 1)])
    assert results == [True, False], f"Expected an HTTP block and a permitted HTTPS submission, got {results}"
    assert not seen[SOURCE, "/closed-form"]
    print("Verified first click in a closed shadow root, exact Firefox badge count and HTTP/HTTPS password forms", flush=True)

    browser.navigate(source)
    assert fetch(CONTROL, "/fetch") and not fetch(BLOCKED, "/fetch")
    wait_for_guard()
    assert seen[CONTROL, "/fetch"] == 1 and seen[BLOCKED, "/fetch"] == 0
    assert fetch(CONTROL + ".", "/fetch") and not fetch(BLOCKED + ".", "/fetch")
    assert seen[CONTROL + ".", "/fetch"] == 1 and not seen[BLOCKED + ".", "/fetch"]
    print("Verified both DNS forms for manual and imported domain rules with positive controls", flush=True)
    for host in (BLOCKED, CONTROL):
        browser.script("""
          const img = document.createElement('img');
          img.srcset = arguments[0] + '/image 1x';
          document.body.append(img);
          navigator.sendBeacon(arguments[0] + '/beacon', 'fixture');
        """, url(host, ""))
    deadline = time.monotonic() + 4
    while not (seen[CONTROL, "/image"] and seen[CONTROL, "/beacon"]) and time.monotonic() < deadline:
        time.sleep(.05)
    assert seen[CONTROL, "/image"] and seen[CONTROL, "/beacon"]
    assert not seen[BLOCKED, "/image"] and not seen[BLOCKED, "/beacon"]
    browser.click("#listed")
    browser.wait("document.querySelector('[data-netwarden-notice=blocked]')", "blocked click notice")
    assert seen[BLOCKED, "/link"] == 0 and browser.script("return location.href") == source
    browser.click("#submit")
    browser.wait("document.querySelector('[data-netwarden-notice=unsafePassword]')", "unsafe password notice")
    assert not any(host == SOURCE and path.startswith("/unsafe") for host, path in seen)
    # Keep the web document alive while the helper opens the real action panel.
    helper = browser.call("WebDriver:NewWindow", {"type": "tab"})["handle"]
    browser.call("WebDriver:SwitchToWindow", {"handle": helper})
    try:
        options()
        gestures = browser.promise("""(async () => {
          await browser.tabs.update(arguments[0], {active:true});
          await browser.action.openPopup();
          for (let i=0; i<100; ++i) {
            const panel = browser.extension.getViews({type:'popup'})[0];
            const doc = panel?.document;
            const button = doc?.querySelector('#diagnose:enabled');
            if (button && button.getClientRects().length) button.click();
            if (doc?.querySelector('#report:not([hidden])')) {
              const rows = [...doc.querySelectorAll('#report-interactions dd')];
              const counts = Object.fromEntries(rows.map(node => [node.dataset.metric, Number(node.textContent)]));
              panel.close();
              return counts;
            }
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          throw new Error('Timed out waiting for the interaction breakdown');
        })()""", tab_id)
        assert gestures == {"blocklist": 1, "blockUnsafePasswords": 1}, gestures
        print("Verified separate link and password interaction counts in the Firefox panel", flush=True)
    finally:
        browser.call("WebDriver:CloseWindow")
        browser.call("WebDriver:SwitchToWindow", {"handle": original_tab})
    browser.script("const base = document.createElement('base');base.href=arguments[0];document.head.append(base);",
                   url(CONTROL, "/base/"))
    assert browser.script("return document.baseURI") == source
    assert check_socket(CONTROL, "/socket") and not check_socket(BLOCKED, "/socket")
    assert seen[CONTROL, "/socket"] == 1 and seen[BLOCKED, "/socket"] == 0
    print("Verified native HTTP, responsive image, beacon, WebSocket, form, base URI and click protections", flush=True)

    def click_warning_link():
        wait_for_guard()
        browser.click("#misleading")

    options()
    result = browser.message({"type": "importList", "name": "Local fixture", "text": url(CONTROL, "/imported")})
    assert result["ok"] and result["lists"][0]["urls"] == 1, result
    browser.navigate(source)
    assert not fetch(CONTROL, "/imported") and seen[CONTROL, "/imported"] == 0
    # Start a legitimate visit as soon as the guard acknowledges the blocked click.
    # A second, independent warning below also verifies the first one was discarded.
    follow_up = url(CONTROL, "/after-warning")
    browser.script("""
        const next = arguments[0];
        const observer = new MutationObserver(() => {
          if (!document.querySelector('[data-netwarden-notice]')) return;
          observer.disconnect();
          location.assign(next);
        });
        observer.observe(document, {childList: true, subtree: true});
    """, follow_up)
    click_warning_link()
    browser.wait("location.href === " + json.dumps(follow_up) + " && document.readyState === 'complete'",
                 "allowed destination after a blocked click")
    assert seen[CONTROL, "/after-warning"] == 1 and seen[MISLEADING, "/warning"] == 0
    browser.navigate(source)
    click_warning_link()
    browser.wait("location.pathname === '/warning.html' && document.querySelector('#warning-continue')?.hidden === false",
                 "built-in deceptive-link warning")
    assert browser.script("return document.querySelector('#warning-host').textContent") == MISLEADING
    assert seen[MISLEADING, "/warning"] == 0
    browser.click("#warning-continue")
    browser.wait("document.title === 'Local NETwarden fixture' && location.hostname === " + json.dumps(MISLEADING),
                 "single-visit authorization")
    assert seen[MISLEADING, "/warning"] == 1
    browser.navigate(source)
    click_warning_link()
    browser.wait("location.pathname === '/warning.html'", "second warning for same address")
    assert seen[MISLEADING, "/warning"] == 1
    browser.wait("document.querySelector('#warning-back') && !document.querySelector('.warning-footer').hidden",
                 "second warning controls")
    browser.click("#warning-back")
    browser.wait("location.href === " + json.dumps(source), "return from warning")
    assert seen[MISLEADING, "/warning"] == 1
    print("Verified rapid follow-up, imported rule, deceptive link evidence and single-use warning continuation", flush=True)

    options()
    for mode, selector in (("external", "#external"), ("all", "#internal")):
        browser.set_options({"mode": mode})
        session = browser.promise("browser.declarativeNetRequest.getSessionRules().then(rules => rules.map(r => r.id))")
        assert 1 in session
        browser.navigate(source)
        wait_for_guard()
        browser.click(selector)
        browser.wait("document.querySelector('[data-netwarden-notice=blocked]')", mode + " click guard")
        assert browser.script("return location.href") == source
        options()
    assert seen[CONTROL, "/external"] == 0 and seen[SOURCE, "/internal"] == 0
    browser.set_options({"mode": "listed"})

    def new_tab(address, active):
        return browser.promise("browser.tabs.create({active:arguments[1], url:arguments[0]}).then(tab => tab.id)",
                               address, active)

    def loaded_document(tab_id, address, previous=None):
        # A newly created tab can report about:blank as complete. A reload can briefly expose the old document.
        return browser.promise("""(async () => {
          const [tabId, address, previous] = arguments;
          for (let i=0; i<125; ++i) {
            const current = await browser.tabs.get(tabId);
            if (current.url === address && current.status === 'complete') {
              const [frame] = await browser.scripting.executeScript({target:{tabId}, func:() => location.href});
              if (frame.result === address && frame.documentId && frame.documentId !== previous) return frame.documentId;
            }
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          throw new Error('The Firefox tab did not finish loading ' + address);
        })()""", tab_id, address, previous)

    def toggle_action(selector, enabled, paused, level=None):
        # Keep Marionette on the options tab while the real action panel targets the selected web tab.
        settings = browser.promise("""(async () => {
          const [selector, enabled, paused, level] = arguments;
          const pause = () => new Promise(resolve => setTimeout(resolve, 40));
          await browser.action.openPopup();
          for (let i=0; i<100; ++i) {
            const panel = browser.extension.getViews({type:'popup'})[0];
            const control = panel?.document?.querySelector(selector);
            if (control && !control.disabled && !control.hidden) {
              if (level) {
                const doc = panel.document;
                doc.querySelector('#diagnose').click();
                for (let j=0; j<80 && doc.querySelector('#report').hidden; ++j) await pause();
                if (doc.activeElement?.id !== 'report-title' || doc.querySelector('#back').matches(':focus') ||
                    doc.querySelector('#back').getBoundingClientRect().height < 44) {
                  throw new Error('The diagnostic heading must receive initial focus and Back must remain touch accessible');
                }
                if (doc.querySelector('#report').hidden || doc.querySelector('#rules li') ||
                    !doc.querySelector('#report-totals [data-metric="hiddenSlots"]') ||
                    doc.querySelector('#report-totals dd:not([data-metric="hiddenSlots"],[data-metric="ofWhichEnhanced"])') ||
                    !doc.querySelector('.report-note').textContent.includes('Firefox')) {
                  throw new Error('Firefox must distinguish unavailable network counts from zero');
                }
                doc.querySelector('#back').click();
              }
              control.click();
              for (let j=0; j<100; ++j) {
                const {settings} = await browser.runtime.sendMessage({type:'getSettings'});
                if (settings.enabled === enabled && settings.pausedSites.length === paused.length &&
                    paused.every(host => settings.pausedSites.includes(host)) &&
                    (!level || (level === 'balanced' ? !settings.siteLevels :
                      settings.siteLevels?.length === 1 && settings.siteLevels[0] === level))) {
                  panel.close();
                  return settings;
                }
                await pause();
              }
              break;
            }
            await pause();
          }
          throw new Error('The real Firefox toolbar popup did not apply ' + selector);
        })()""", selector, enabled, paused, level)
        assert settings["enabled"] is enabled and settings["pausedSites"] == paused, settings

    def fetch_imported(tab_id, expected):
        # Fetch in the page itself so the browser uses its web initiator and the installed network rules.
        result = browser.promise("""browser.scripting.executeScript({
          target:{tabId:arguments[0]}, world:'MAIN', args:[arguments[1]],
          func:address => fetch(address, {cache:'no-store'}).then(response => response.ok, () => false)
        }).then(([frame]) => frame.result)""", tab_id, url(CONTROL, "/imported"))
        assert result is expected, (tab_id, result)

    check_tv_guide(browser, url(TV_GUIDE, "/guide"), seen, new_tab, loaded_document, toggle_action)
    address = url(PROFILE, "/in/example/")
    tab = new_tab(address, True)
    try:
        loaded_document(tab, address)
        probe = (Path(__file__).parent / "helpers" / "late-profile.js").read_text(encoding="utf-8")
        result = browser.promise("""browser.scripting.executeScript({
          target:{tabId:arguments[0]}, world:'MAIN', func:PROBE
        }).then(([frame]) => frame.result)""".replace("PROBE", probe), tab)
        assert result is True, "Late profile slot did not recover after theme replacement"
        print("Verified late profile recovery and theme preservation on Firefox", flush=True)
        containers = (Path(__file__).parent / "helpers" / "profile-containers.js").read_text(encoding="utf-8")
        for patch, state in [(None, "exercise"), ({"cosmeticFiltering": False}, "shown"),
                             ({"cosmeticFiltering": True}, "hidden"), ({"allowlist": [PROFILE]}, "shown"),
                             ({"allowlist": []}, "hidden")]:
            if patch:
                browser.set_options(patch)
            result = browser.promise("""browser.scripting.executeScript({
              target:{tabId:arguments[0]}, world:'MAIN', func:PROBE, args:[arguments[1]]
            }).then(([frame]) => frame.result)""".replace("PROBE", containers), tab, state)
            assert result is True, ("Profile container check failed", state)
        assert all(seen[PROFILE_CHILD, path] for path in ("/local-spotlight-frame", "/local-preview-frame"))
        print("Verified open and closed components, nested and cross-origin frames on Firefox", flush=True)
    finally:
        browser.promise("browser.tabs.remove(arguments[0])", tab)
    active_url, inactive_url = url(SOURCE, "/toolbar"), url(SECOND, "/inactive")
    inactive = new_tab(inactive_url, False)
    tab = new_tab(active_url, True)
    try:
        active_doc = loaded_document(tab, active_url)
        inactive_doc = loaded_document(inactive, inactive_url)
        probe = browser.promise("""browser.scripting.executeScript({target:{tabId:arguments[0]}, world:'ISOLATED',
          func:async () => ({
            stored: await browser.storage.local.get(null),
            mutation: await browser.runtime.sendMessage({type:'updateSettings', patch:{enabled:false}})
          })
        }).then(([frame]) => frame.result)""", tab)
        assert not probe["stored"] and probe["mutation"]["error"] == "notAllowed", probe
        fetch_imported(tab, False)
        fetch_imported(inactive, False)
        assert seen[CONTROL, "/imported"] == 0

        toggle_action("#disable", True, [SOURCE])
        active_doc = loaded_document(tab, active_url, active_doc)
        assert loaded_document(inactive, inactive_url) == inactive_doc
        browser.wait("document.querySelector('#pausedSites').value === " + json.dumps(SOURCE) +
                     " && !document.getElementById('paused-sites-panel').hidden", "visible site exception")
        assert browser.script("return !document.querySelector('#allowlist').value")
        fetch_imported(tab, True)
        assert seen[CONTROL, "/imported"] == 1
        fetch_imported(inactive, False)
        assert seen[CONTROL, "/imported"] == 1
        assert seen[SOURCE, "/toolbar"] == 2 and seen[SECOND, "/inactive"] == 1, seen

        for mode in ("external", "all"):
            browser.set_options({"mode": mode})
            strict = browser.promise("browser.declarativeNetRequest.getSessionRules().then(r => r.find(x => x.id === 1))")
            assert SOURCE in strict["condition"]["excludedInitiatorDomains"] and strict["priority"] > 4
            fetch_imported(tab, True)
            fetch_imported(inactive, False)
        browser.set_options({"mode": "listed"})
        assert seen[CONTROL, "/imported"] == 3
        toggle_action("#enable", True, [])
        browser.wait("document.getElementById('paused-sites-panel').hidden", "removed site exception")
        active_doc = loaded_document(tab, active_url, active_doc)
        assert loaded_document(inactive, inactive_url) == inactive_doc
        fetch_imported(tab, False)
        fetch_imported(inactive, False)
        assert seen[CONTROL, "/imported"] == 3
        assert seen[SOURCE, "/toolbar"] == 3 and seen[SECOND, "/inactive"] == 1, seen
        print("Verified site pause and resume with the real Firefox popup and an independent protected tab", flush=True)

        for control, level in [("#essential", SOURCE + " essential"), ("#enhanced", SOURCE + " enhanced"),
                               ("#enable", "balanced")]:
            toggle_action(control, True, [], level)
            active_doc = loaded_document(tab, active_url, active_doc)
            assert loaded_document(inactive, inactive_url) == inactive_doc
            fetch_imported(tab, False)
            fetch_imported(inactive, False)
        assert seen[CONTROL, "/imported"] == 3
        print("Verified site levels, diagnostics and independent network filtering on Firefox", flush=True)

        toggle_action("#global-toggle", False, [])
        loaded_document(tab, active_url, active_doc)
        assert loaded_document(inactive, inactive_url) == inactive_doc
        assert seen[SOURCE, "/toolbar"] == 7 and seen[SECOND, "/inactive"] == 1, seen
        fetch_imported(tab, True)
        fetch_imported(inactive, True)
        assert seen[CONTROL, "/imported"] == 5
    finally:
        browser.promise("browser.tabs.remove(arguments[0])", [tab, inactive])
    assert badge() == "", "Disabling protection must clear the Firefox action badge"
    browser.set_options({"enabled": True})
    print("Verified the real Firefox action popup toggles protection and reloads the active web tab", flush=True)

    browser.set_options({"restrictOutbound": True, "outboundProfiles": [SOURCE]})
    current = browser.call("WebDriver:GetWindowHandle")
    previous = set(browser.call("WebDriver:GetWindowHandles"))
    browser.promise("browser.windows.create({incognito:true, url:arguments[0]}).then(w => w.id)", origin + "/options.html")
    private, = set(browser.call("WebDriver:GetWindowHandles")) - previous
    browser.call("WebDriver:SwitchToWindow", {"handle": private})
    browser.wait("document.querySelector('#settings-form')?.hidden === false", "private options")
    browser.wait("!document.getElementById('outbound-private').hidden", "private outbound settings")
    assert browser.script("return document.getElementById('restrictOutbound').disabled && "
                          "document.getElementById('outboundProfiles').disabled")
    for patch in ({"restrictOutbound": False}, {"outboundProfiles": []}):
        assert browser.message({"type": "updateSettings", "patch": patch})["error"] == "notAllowed"
    assert browser.message({"type": "inspectScriptSources", "site": SOURCE}).get("error") == "notAllowed"
    private_report = browser.message({"type": "getAutoBlocks"})
    assert private_report["ok"] and not private_report["entries"]
    assert browser.message({"type": "getLists"})["subscriptionsAllowed"] is False
    browser.wait("document.querySelector('#import-editor:enabled') && !document.getElementById('private-lists-help').hidden",
                 "private list controls")
    assert browser.script("return document.getElementById('add-default-lists').disabled")
    assert browser.message({"type": "addDefaultLists"})["error"] == "notAllowed"
    assert browser.script("return document.getElementById('domain-count').hidden")
    assert browser.message({"type": "countListDomains"})["error"] == "notAllowed"
    browser.navigate(origin + "/dashboard.html")
    browser.wait("document.querySelector('#feedback')?.textContent && !document.querySelector('#refresh').disabled", "private dashboard refusal")
    assert browser.script("return document.querySelector('#report').hidden && document.querySelector('#download').disabled")
    browser.navigate(source)
    assert not fetch(CONTROL, "/private-denied") and not seen[CONTROL, "/private-denied"]
    assert fetch(SOURCE, "/private-allowed") and seen[SOURCE, "/private-allowed"] == 1
    browser.navigate(url(SECOND, "/"))
    assert fetch(CONTROL, "/private-control") and seen[CONTROL, "/private-control"] == 1
    browser.call("WebDriver:CloseWindow")
    browser.call("WebDriver:SwitchToWindow", {"handle": current})
    browser.set_options({"restrictOutbound": False, "outboundProfiles": []})
    print("Verified read-only private outbound profiles and enforcement in private tabs", flush=True)
    popup(True)
    browser.click("#disable")
    browser.wait("document.querySelector('#status-card').dataset.enabled === 'false'", "popup disable")
    browser.navigate(source)
    assert fetch(BLOCKED, "/after-off") and seen[BLOCKED, "/after-off"] == 1
    # Include any late Beacon deliveries after the earlier tab was closed.
    assert server.outbound == expected_outbound, server.outbound - expected_outbound
    print("Verified restrictive modes, private window restrictions and disabling protection", flush=True)


def check_upgrade(browser, server, origin, package, addon_id, previous_version, version):
    """Probe already open tabs directly, without opening extension pages after replacement."""
    # CHILD is the manual block. Its sibling EXCEPTION must still be reachable.
    targets = (CHILD, CONTROL, EXCEPTION)

    def address(host, path):
        return f"http://{host}:{server.server_port}{path}"

    def probe(host, phase, expected):
        path = f"/upgrade/{phase}/{host}"
        # A failed request alone cannot distinguish a block from a broken fixture.
        # Compare browser outcomes with the exact loopback receipts, including the sibling control.
        replies = browser.promise("""Promise.all(arguments[0].map(async url => {
          try { return (await fetch(url, {cache:'no-store', credentials:'omit'})).status; }
          catch (error) {
            if (error.name !== 'TypeError') throw error;
            return 0;
          }
        }))""", [address(target, path) for target in targets])
        receipts = [server.receipts[target, path] for target in targets]
        assert replies == [200 * n for n in expected] and receipts == expected, (path, replies, receipts)

    browser.navigate(address(SOURCE, "/upgrade/disabled"))
    probe(SOURCE, "disabled", [1, 1, 1])
    browser.navigate(origin + "/options.html")
    browser.wait("document.querySelector('#settings-form')?.hidden === false", "upgrade settings")
    browser.set_options({"enabled": True, "mode": "listed", "blockResources": True,
                         "blocklist": [CHILD], "pausedSites": [SECOND]})
    imported = browser.message({"type": "importList", "name": "Pause control", "text": CONTROL})
    assert imported["ok"], imported

    tabs = []
    for host in (SOURCE, SECOND):
        if tabs:
            handle = browser.call("WebDriver:NewWindow", {"type": "tab"})["handle"]
            browser.call("WebDriver:SwitchToWindow", {"handle": handle})
        else:
            handle = browser.call("WebDriver:GetWindowHandle")
        browser.navigate(address(host, "/upgrade/open"))
        stamp = browser.script("document.body.dataset.draft = arguments[0]; return performance.timeOrigin", host)
        tabs.append((handle, host, stamp))

    def chrome(script, *args):
        browser.call("Marionette:SetContext", {"value": "chrome"})
        try:
            return browser.script(script, *args)
        finally:
            browser.call("Marionette:SetContext", {"value": "content"})

    def installed_instance(expected_version):
        actual, temporary, instance = chrome("""
          const policy = WebExtensionPolicy.getByID(arguments[0]);
          return [policy?.version, policy?.temporarilyInstalled ?? policy?.extension?.temporarilyInstalled,
                  policy?.extension?.instanceId];
        """, addon_id)
        assert actual == expected_version and temporary is True and instance is not None, (actual, temporary, instance)
        return instance

    original = installed_instance(previous_version)
    # Observe only the exact synthetic channels. Gecko sets cancelledByExtension
    # when DNR cancels one. DNS failures and unrelated aborts must fail the test.
    blocked = [address(target, f"/upgrade/{phase}/{host}") for phase in ("before", "after")
               for host in (SOURCE, SECOND) for target in ((CHILD, CONTROL) if host == SOURCE else (CHILD,))]
    chrome("""
      const urls = new Set(arguments[0]), channels = [];
      const observer = subject => {
        const channel = subject.QueryInterface(Ci.nsIHttpChannel);
        if (urls.has(channel.URI.spec) && channels.length <= urls.size) channels.push(channel);
      };
      window.finishNetwardenProbe = () => {
        Services.obs.removeObserver(observer, "http-on-modify-request");
        delete window.finishNetwardenProbe;
        return channels.map(c => {
          const bag = c.QueryInterface(Ci.nsIPropertyBag2);
          const owner = bag.hasKey("cancelledByExtension") ? bag.getProperty("cancelledByExtension") : null;
          return [c.URI.spec, owner];
        });
      };
      Services.obs.addObserver(observer, "http-on-modify-request");
    """, blocked)
    try:
        for phase in ("before", "after"):
            if phase == "after":
                installed = browser.call("Addon:Install", {"path": str(package.resolve()), "temporary": True})
                assert installed == addon_id
            for handle, host, stamp in tabs:
                browser.call("WebDriver:SwitchToWindow", {"handle": handle})
                # A pause bypasses the imported rule but never the manual block.
                probe(host, phase, [0, int(host == SECOND), 1])
                assert browser.script("return [performance.timeOrigin, document.body.dataset.draft]") == [stamp, host]
                assert server.receipts[host, "/upgrade/open"] == 1, host
    finally:
        cancellations = chrome("return window.finishNetwardenProbe()")
    assert installed_instance(version) != original, "Firefox kept the original extension instance"
    assert Counter(map(tuple, cancellations)) == Counter((url, addon_id) for url in blocked), cancellations
    print("Verified manual blocking, site pause and legitimate requests before and after Firefox replacement", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--firefox", default=os.environ.get("FIREFOX_BINARY", "firefox"))
    parser.add_argument("--package", required=True, type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--screenshots", type=Path, help="Save English and French screenshots of the popup, settings and protections.")
    mode.add_argument("--upgrade-from", type=Path, metavar="ZIP",
                      help="Only check a temporary Firefox upgrade from a trusted older NETwarden package.")
    args = parser.parse_args()
    if not __debug__:
        parser.error("The Firefox checks require Python assertions.")
    binary = shutil.which(args.firefox)
    if not binary:
        parser.error("Pass --firefox with the path to the desktop Firefox executable.")
    with zipfile.ZipFile(args.package) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        static_rules = json.loads(archive.read("legacy-ad-rules.json"))
    addon_id = manifest["browser_specific_settings"]["gecko"]["id"]
    if args.upgrade_from:
        with zipfile.ZipFile(args.upgrade_from) as archive:
            info = archive.getinfo("manifest.json")
            if info.file_size > 65536 or archive.namelist().count(info.filename) != 1:
                parser.error("Unexpected Firefox source manifest.")
            previous = json.loads(archive.read(info))
        if addon_id != "netwarden@data-shield.eu" or previous["browser_specific_settings"]["gecko"]["id"] != addon_id:
            parser.error("Both packages must use the NETwarden Firefox ID.")
        if tuple(map(int, previous["version"].split("."))) >= tuple(map(int, manifest["version"].split("."))):
            parser.error("The source package must have an older version.")
    addon_uuid = str(uuid.uuid4())
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    with (tempfile.TemporaryDirectory(prefix="netwarden-firefox-") as directory,
          ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server,
          ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as reader):
        profile = Path(directory) / "profile"
        profile.mkdir()
        # Keep HSTS sites on a loopback TLS server without installing a CA.
        video_rule = next(rule for rule in static_rules if rule["id"] == 58)
        reader.video_host = "fr." + video_rule["condition"]["requestDomains"][0]
        reader.fixture_hosts = (READER, READER_EVENTS, META, TV_GUIDE, IP_CHECK, PROFILE, PROFILE_CHILD,
                                reader.video_host, "www.googletagmanager.com")
        server.fixture_hosts = tuple(host for host in HOSTS if host not in reader.fixture_hosts)
        local_domains = ",".join(server.fixture_hosts + reader.fixture_hosts)
        names = ",".join("DNS:" + host for host in reader.fixture_hosts)
        key, cert = Path(directory) / "reader.key", Path(directory) / "reader.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", f"/CN={READER}", "-addext", "subjectAltName=" + names,
                        "-keyout", key, "-out", cert], check=True, stderr=subprocess.DEVNULL)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        reader.socket = tls.wrap_socket(reader.socket, server_side=True)
        server.receipts = reader.receipts = Counter()
        server.outbound = reader.outbound = Counter()
        for fixture in (server, reader):
            threading.Thread(target=fixture.serve_forever, daemon=True).start()
        with closing(socket.socket()) as port:
            port.bind(("127.0.0.1", 0))
            marionette_port = port.getsockname()[1]
        downloads = Path(directory) / "reports"
        downloads.mkdir()
        prefs = {
            "browser.download.alwaysOpenPanel": False,
            "browser.download.folderList": 2, "browser.download.dir": str(downloads),
            "browser.download.useDownloadDir": True, "pdfjs.disabled": True,
            "browser.helperApps.neverAsk.saveToDisk": "application/json,application/pdf",
            "marionette.port": marionette_port, "extensions.webextensions.uuids": json.dumps({addon_id: addon_uuid}),
            "network.dns.localDomains": local_domains, "network.trr.mode": 5,
            "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": server.server_port,
            "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": server.server_port,
            "network.proxy.no_proxies_on": local_domains, "network.http.speculative-parallel-limit": 0,
            "browser.shell.checkDefaultBrowser": False, "browser.startup.homepage_override.mstone": "ignore",
            "browser.newtabpage.enabled": False, "intl.locale.requested": "en-US",
            "datareporting.healthreport.uploadEnabled": False, "datareporting.policy.dataSubmissionEnabled": False,
            "network.captive-portal-service.enabled": False, "network.connectivity-service.enabled": False,
        }
        (profile / "user.js").write_text("".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in prefs.items()))
        log = Path(directory) / "firefox.log"
        with log.open("w") as stream:
            process = subprocess.Popen([binary, "--headless", "--no-remote", "--profile", str(profile), "--marionette",
                                        "--remote-allow-system-access", "about:blank"], stdout=stream, stderr=stream,
                                       env={**os.environ, "MOZ_CRASHREPORTER_DISABLE": "1",
                                            "XDG_CACHE_HOME": str(Path(directory) / "cache")})
            try:
                browser = Marionette(process, marionette_port)
                first = args.upgrade_from or args.package
                installed = browser.call("Addon:Install", {"path": str(first.resolve()), "temporary": True,
                                                           "allowPrivateBrowsing": not args.upgrade_from})
                assert installed == addon_id
                if args.upgrade_from:
                    check_upgrade(browser, server, "moz-extension://" + addon_uuid, args.package, addon_id,
                                  previous["version"], manifest["version"])
                    return
                browser.call("WebDriver:SetWindowRect", {"width": 1440, "height": 1024})
                exercise(browser, server, reader, "moz-extension://" + addon_uuid, args.screenshots, downloads, static_rules)
            except Exception:
                print(log.read_text(errors="replace")[-4500:], flush=True)
                raise
            finally:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
                reader.shutdown()
                server.shutdown()


if __name__ == "__main__":
    main()
