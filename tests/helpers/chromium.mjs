import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

// The debugging pipe stays private to this process. No debugging port is opened.
export function launchChromium(args, env = process.env) {
  const child = spawn(process.env.CHROMIUM || "chromium-browser", args, {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"], env
  });
  const exited = once(child, "close").catch(() => {});
  const pending = new Map();
  const events = new EventEmitter();
  let nextId = 0;
  let buffer = "";
  let log = "";
  let stopped;

  function fail(error) {
    stopped = error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }

  child.stderr.setEncoding("utf8").on("data", data => { log = (log + data).slice(-4096); });
  child.on("error", fail);
  child.on("close", code => fail(new Error("Chromium exited (" + code + "). " + log)));
  child.stdio[3].on("error", fail);
  child.stdio[4].setEncoding("utf8").on("data", chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const packet = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (packet.method) {
        events.emit(packet.sessionId + ":" + packet.method, packet.params);
        continue;
      }
      const waiter = pending.get(packet.id);
      if (!waiter) continue;
      pending.delete(packet.id);
      if (packet.error) waiter.reject(new Error(packet.error.message));
      else waiter.resolve(packet.result);
    }
  });

  async function send(method, params = {}, sessionId) {
    if (stopped) throw stopped;
    const id = ++nextId;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        const timeout = new Error("Chromium timed out on " + method);
        timer = setTimeout(() => reject(timeout), 8000);
        child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }

  async function page(targetId) {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    function on(method, listener) {
      const event = sessionId + ":" + method;
      events.on(event, listener);
      return () => events.off(event, listener);
    }

    async function evaluate(expression) {
      const { result, exceptionDetails } = await call("Runtime.evaluate", {
        expression, returnByValue: true, awaitPromise: true
      });
      if (exceptionDetails) throw new Error(result.description || exceptionDetails.text);
      return result.value;
    }

    async function clickAt(x, y) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await call("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      }
    }

    async function click(selector) {
      const [x, y] = await evaluate(`(() => {
        const node = document.querySelector(${JSON.stringify(selector)});
        node.scrollIntoView({block: "center"});
        const r = node.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      })()`);
      await clickAt(x, y);
    }

    const close = () => send("Target.closeTarget", { targetId });
    return { call, evaluate, click, clickAt, close, on };
  }

  async function close() {
    if (!stopped) await send("Browser.close").catch(() => {});
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
  return { send, page, close };
}

export async function until(description, check, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(50);
  }
  throw new Error("Timed out waiting for " + description, { cause: lastError });
}
