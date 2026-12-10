import { recordReceipt } from "./fixture-receipts.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { until } from "./chromium.mjs";

const domain = "ws-fixture.test";
// The shared HTTPS server serves a CORS-enabled text resource under this path.
const socketPath = "/preset-probe/socket?room=fixture";
export const webSocketMaps = [domain, "*." + domain].map(host => "MAP " + host + " 127.0.0.1");

// The fixture accepts only the short, masked text and close frames sent by the test.
function echoFrames(socket, head) {
  let pending = Buffer.alloc(0);
  function read(chunk) {
    if (pending.length + chunk.length > 64 * 1024) return socket.destroy();
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const opcode = pending[0], length = pending[1] & 127;
      if (![0x81, 0x88].includes(opcode) || !(pending[1] & 128) || length > 125) return socket.destroy();
      if (pending.length < 6 + length) return;
      const reply = Buffer.alloc(2 + length);
      reply[0] = opcode;
      reply[1] = length;
      for (let i = 0; i < length; i++) reply[2 + i] = pending[6 + i] ^ pending[2 + (i % 4)];
      pending = pending.subarray(6 + length);
      if (opcode === 0x88) return socket.end(reply);
      if (!socket.write(reply)) {
        socket.pause();
        socket.once("drain", () => { read(Buffer.alloc(0)); if (!socket.writableNeedDrain) socket.resume(); });
        return;
      }
    }
  }
  socket.on("data", read);
  read(head);
}

export async function startWebSocketFixture(httpsServer) {
  const handshakes = [], requests = [], connections = new Set();
  const httpServer = createServer((req, res) => {
    if (req.url === socketPath) {
      res.writeHead(200, {"content-type": "text/plain", "access-control-allow-origin": "*", "cache-control": "no-store"});
      res.end("Socket fixture resource");
      return;
    }
    res.writeHead(200, {"content-type": "text/html", "cache-control": "no-store"});
    res.end("<!doctype html><title>WebSocket fixture</title>");
  });
  function recordRequest(req) {
    if (req.url === socketPath) recordReceipt(requests, (req.socket.encrypted ? "https://" : "http://") + req.headers.host + req.url);
  }
  function upgrade(req, socket, head) {
    const key = req.headers["sec-websocket-key"];
    if (req.url !== socketPath || !key || req.headers.upgrade?.toLowerCase() !== "websocket") return socket.destroy();
    if (connections.size >= 32) return socket.destroy();
    recordReceipt(handshakes, (req.socket.encrypted ? "wss://" : "ws://") + req.headers.host + req.url);
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
    socket.on("error", () => socket.destroy());
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " + accept + "\r\n\r\n");
    echoFrames(socket, head);
  }
  httpServer.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  for (const server of [httpServer, httpsServer]) {
    server.on("upgrade", upgrade);
    server.on("request", recordRequest);
  }
  const ports = {ws: httpServer.address().port, wss: httpsServer.address().port};
  return {
    ports, handshakes, requests,
    async close() {
      httpsServer.off("upgrade", upgrade);
      httpsServer.off("request", recordRequest);
      for (const socket of connections) socket.destroy();
      httpServer.closeAllConnections();
      await new Promise(resolve => httpServer.close(resolve));
    }
  };
}

// This function runs inside the ordinary web page in Chromium.
function exchange(url, payload) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => { socket.close(); reject(new Error("Timed out exchanging data with " + url)); }, 5000);
    let opened = false, echo;
    socket.onopen = () => { opened = true; socket.send(payload); };
    socket.onmessage = event => { echo = event.data; socket.close(1000); };
    socket.onclose = () => { clearTimeout(timer); resolve({opened, echo}); };
  });
}

export async function testWebSocketFiltering(options, set, open, fixture) {
  const {ports, handshakes, requests} = fixture;
  const manual = "manual." + domain, child = "chat." + manual;
  const listed = "listed." + domain, importedChild = "live." + listed, exception = "public." + listed;
  const exactHost = "chat." + domain, unlisted = "notmanual." + domain;
  const listName = "websocket-fixture.txt";
  const message = payload => options.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(payload) + ")");
  const previous = (await message({type: "getSettings"})).settings;
  const url = (scheme, host) => scheme + "://" + host + ":" + ports[scheme] + socketPath;
  const httpUrl = (scheme, host) => url(scheme, host).replace(/^ws/, "http");
  const schemes = ["ws", "wss"];
  const list = [listed, "@@||" + exception + "^", ...schemes.map(scheme => httpUrl(scheme, exactHost))].join("\n");
  let page, imported = false, sequence = 0;
  async function checkSocket(scheme, host, allowed) {
    const target = url(scheme, host), payload = "NETwarden echo " + ++sequence;
    const before = handshakes.filter(hit => hit === target).length;
    const result = await page.evaluate("(" + exchange + ")(" + JSON.stringify(target) + "," + JSON.stringify(payload) + ")");
    assert.deepEqual(result, allowed ? {opened: true, echo: payload} : {opened: false}, target);
    assert.equal(handshakes.filter(hit => hit === target).length - before, Number(allowed), target + " upgrade requests");
  }
  async function checkResource(scheme, host, allowed) {
    const target = httpUrl(scheme, host);
    const before = requests.filter(hit => hit === target).length;
    const received = await page.evaluate("fetch(" + JSON.stringify(target) +
      ", {cache:'no-store'}).then(response => response.ok, () => false)");
    assert.equal(received, allowed, target);
    assert.equal(requests.filter(hit => hit === target).length - before, Number(allowed), target + " HTTP requests");
  }
  try {
    await set({enabled: true, mode: "listed", blockResources: false, blockWebSockets: true, blocklist: [manual], allowlist: []});
    const response = await message({type: "importList", name: listName, text: list});
    assert.equal(response.ok, true, response.error);
    imported = true;
    // A plain HTTP document can open both ws and wss without mixed-content blocking.
    page = await open("http://" + domain + ":" + ports.ws + "/");
    await until("WebSocket fixture ready", () => page.evaluate("document.title === 'WebSocket fixture'"));
    for (const scheme of schemes) {
      await checkSocket(scheme, manual, false);
      await checkSocket(scheme, child, false);
      await checkSocket(scheme, listed, false);
      await checkSocket(scheme, importedChild, false);
      await checkSocket(scheme, exception, true);
      await checkSocket(scheme, unlisted, true);
      await checkResource(scheme, child, true);
    }

    const secondList = "websocket-overlap.txt";
    const added = await message({type: "importList", name: secondList, text: exception});
    assert.equal(added.ok, true, added.error);
    try {
      for (const scheme of schemes) await checkSocket(scheme, exception, false);
    } finally {
      const removed = await message({type: "removeList", name: secondList});
      assert.equal(removed.ok, true, removed.error);
    }
    for (const scheme of schemes) await checkSocket(scheme, exception, true);

    await set({allowlist: [manual, listed], blocklist: [manual, exception]});
    for (const scheme of schemes) {
      await checkSocket(scheme, importedChild, true); // Manual allow overrides the imported domain.
      await checkSocket(scheme, child, false); // Manual block overrides manual allow.
      await checkSocket(scheme, exception, false); // Manual block overrides the list exception.
    }
    await set({allowlist: [], blocklist: [manual], blockResources: true});
    for (const scheme of schemes) {
      await checkResource(scheme, exactHost, false); // Exact HTTP(S) URL in the imported list.
      await checkSocket(scheme, exactHost, true); // Same host, port, path and query.
      await checkSocket(scheme, child, false);
    }
    await set({blockWebSockets: false});
    for (const scheme of schemes) {
      await checkSocket(scheme, child, true);
      await checkSocket(scheme, importedChild, true);
      await checkResource(scheme, child, false);
      await checkResource(scheme, importedChild, false);
    }
    const targets = schemes.map(scheme => url(scheme, importedChild));
    await page.evaluate(`Promise.all(${JSON.stringify(targets)}.map(url => new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.onopen = () => resolve(socket);
      socket.onerror = () => reject(new Error("Cannot establish socket to " + url));
    }))).then(sockets => { globalThis.establishedSockets = sockets; })`);
    await set({blockWebSockets: true});
    for (const scheme of schemes) await checkSocket(scheme, importedChild, false);
    const echoes = await page.evaluate(`Promise.all(establishedSockets.map(socket => new Promise((resolve, reject) => {
      socket.onclose = () => reject(new Error("Established socket closed before echo from " + socket.url));
      socket.onmessage = event => { resolve(event.data); socket.close(1000); };
      socket.send("still open " + socket.url);
    })))`);
    assert.deepEqual(echoes, targets.map(target => "still open " + target));
    await set({enabled: false, blockWebSockets: true});
    for (const scheme of schemes) {
      await checkSocket(scheme, child, true);
      await checkSocket(scheme, importedChild, true);
      await checkResource(scheme, exactHost, true);
    }
  } finally {
    await page?.close();
    if (imported) assert.equal((await message({type: "removeList", name: listName})).ok, true);
    await set({enabled: previous.enabled, mode: previous.mode, blockResources: previous.blockResources,
      blockWebSockets: previous.blockWebSockets, blocklist: previous.blocklist, allowlist: previous.allowlist});
  }
}
