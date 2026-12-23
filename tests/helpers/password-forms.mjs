import { checkReceipts, recordReceipt } from "./fixture-receipts.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { until } from "./chromium.mjs";

export async function testPasswordForms(open, set, site, settings) {
  const { settings: before } = await settings();
  const httpHits = [];
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://127.0.0.1");
    recordReceipt(httpHits, {method: request.method, path: route.pathname,
      hasPassword: route.searchParams.has("sample"), hasAccount: route.searchParams.has("elements")});
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
    response.end("<!doctype html><title>Local form fixture</title><body></body>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const http = "http://127.0.0.1:" + server.address().port;
  const https = "https://first-load.example";
  let tab;
  try {
    await set({ enabled: true, mode: "listed", blockUnsafePasswords: false, cosmeticFiltering: false, allowlist: [], blocklist: [],
      guardPasswordDestination: false, protectDomains: false });
    tab = await open(http + "/password-fixture");
    await until("local password form document", () => tab.evaluate("document.title === 'Local form fixture'"));
    // Existing SVG and MathML nodes must not interrupt discovery of a later
    // HTML host or prevent the cosmetic rules from being installed.
    await tab.evaluate(`(() => {
      document.body.innerHTML = '<math><mi>x</mi></math><svg><path/><foreignObject><div id="host"></div></foreignObject></svg>' +
        '<ins class="adsbygoogle" id="ad">Ad</ins><a id="regular" href="/settings">Settings</a>';
      const root = document.getElementById("host").attachShadow({mode: "closed"});
      root.innerHTML = '<form method="post"><input type="password" name="sample"></form>';
      const form = root.querySelector("form");
      window.checkForm = url => {
        let blocked;
        form.action = url;
        form.addEventListener("submit", event => {
          blocked = event.defaultPrevented;
          event.preventDefault();
        }, {once: true});
        form.requestSubmit();
        return blocked;
      };
    })()`);
    await set({blockUnsafePasswords: true, cosmeticFiltering: true});
    await until("cosmetic rules after password form discovery", () => tab.evaluate(
      "!document.getElementById('ad').getClientRects().length && document.getElementById('regular').getClientRects().length"));
    assert.deepEqual(await tab.evaluate(`[checkForm('/empty-probe'), checkForm('${https}/empty-probe')]`), [true, false]);
    await tab.evaluate(`(() => {
      document.body.innerHTML = '<iframe name="receipt" hidden></iframe>' +
        '<form id="login" target="receipt"><input name="elements" type="hidden">' +
        '<button id="submitter">Sign in</button></form>' +
        '<fieldset id="fields"><input id="credential" type="password" form="login" name="sample"></fieldset>';
      const form = document.getElementById('login');
      form.addEventListener('submit', event => {
        form.dataset.canceled = String(event.defaultPrevented);
        event.stopPropagation();
      });
    })()`);
    assert.ok(await tab.evaluate("document.getElementById('login').elements instanceof HTMLInputElement"));
    // A login that handles the click or key itself never starts a native submission.
    await tab.evaluate(`(() => {
      for (const [id, type] of [['submitter', 'click'], ['credential', 'keydown']]) {
        document.getElementById(id).addEventListener(type, event => {
          event.preventDefault();
          document.body.dataset.handled = type;
        }, { once: true });
      }
    })()`);
    await tab.click("#submitter");
    assert.equal(await tab.evaluate("document.body.dataset.handled"), "click");
    await tab.click("#credential");
    await tab.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await tab.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    assert.equal(await tab.evaluate("document.body.dataset.handled"), "keydown");
    assert.equal(await tab.evaluate("!!document.querySelector('[data-netwarden-notice]')"), false);
    const seen = (origin, path) => origin === http ? httpHits.some(hit => hit.path === path) :
      site.hits.some(hit => hit.host === new URL(origin).hostname && hit.path.split("?")[0] === path);
    const denied = [];
    async function attempt(name, origin, method, blocked, enter = false, reason = "unsafePassword") {
      const path = "/form-check/" + name;
      await tab.evaluate(`(() => {
        const form = document.getElementById("login");
        form.action = ${JSON.stringify(origin + path)};
        form.method = ${JSON.stringify(method)};
        delete form.dataset.canceled;
      })()`);
      if (enter) {
        await tab.click("#credential");
        for (const type of ["keyDown", "keyUp"]) {
          await tab.call("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13,
            text: type === "keyDown" ? "\r" : "" });
        }
      } else {
        await tab.click("#submitter");
      }
      assert.equal(await tab.evaluate("document.getElementById('login').dataset.canceled"), String(blocked), name);
      if (blocked) {
        assert.ok(await tab.evaluate("!!document.querySelector('[data-netwarden-notice=" + reason + "]')"), name);
        denied.push([origin, path]);
      } else {
        await until(name + " reaches the local server", () => seen(origin, path));
      }
    }

    await attempt("http-post", http, "post", true);
    await attempt("https-get-enter", https, "get", true, true);
    await attempt("https-post", https, "post", false);
    await tab.evaluate("document.getElementById('submitter').setAttribute('formmethod', 'GET')");
    await attempt("button-get", https, "post", true);
    await tab.evaluate("document.getElementById('submitter').removeAttribute('formmethod')");
    await tab.evaluate("document.getElementById('fields').disabled = true");
    await attempt("disabled-fieldset", http, "post", false);
    await tab.evaluate(`(() => {
      const legend = document.createElement('legend');
      document.getElementById('fields').prepend(legend);
      legend.append(document.getElementById('credential'));
    })()`);
    await attempt("enabled-legend", http, "post", true);
    await tab.evaluate("document.getElementById('credential').removeAttribute('name')");
    await attempt("unnamed-input", https, "get", false);
    await tab.evaluate("document.getElementById('credential').name = 'sample'");
    await set({ allowlist: ["127.0.0.1"] });
    await attempt("allowed-host", http, "post", false);
    await set({ allowlist: [], blockUnsafePasswords: false });
    await attempt("disabled-check", http, "post", false);
    assert.ok(httpHits.some(hit => hit.method === "POST" && hit.path === "/form-check/disabled-check"));
    await set({guardPasswordDestination: true, protectDomains: true, protectedDomains: ["example.test"]});
    await tab.evaluate('document.getElementById("login").action = "' + https + '/initial"');
    await tab.click("#credential");
    await attempt("pinned-post", https, "post", false);
    await attempt("changed-origin", http, "post", true, true, "passwordDestination");
    await tab.evaluate('document.getElementById("submitter").setAttribute("formaction", "/form-check/override")');
    await attempt("override", https, "post", true, false, "passwordDestination");
    denied.push([http, "/form-check/override"]);
    // The local receiver records the presence of fixture names only, never values.
    await tab.evaluate('document.getElementById("submitter").removeAttribute("formaction")');
    for (const phase of ["submit", "formdata"]) {
      const path = "/form-check/late-" + phase;
      await tab.evaluate('(() => {' +
        'const form = document.getElementById("login"); form.method = "get";' +
        'form.action = "' + https + path + '";' +
        'form.addEventListener("' + phase + '", () => { form.action = "' + http + path + '"; }, {once: true});' +
        '})()');
      await tab.click("#submitter");
      // Chromium can retain the original action when a formdata listener changes it.
      // Regardless of the receiving server, only the ordinary field may be present.
      await until("late " + phase + " receipt", () => seen(http, path) || seen(https, path));
      const hit = httpHits.find(record => record.path === path);
      if (hit) {
        assert.ok(hit.hasAccount && !hit.hasPassword, phase);
      } else {
        const receipt = site.hits.find(record => record.host === "first-load.example" && record.path.split("?")[0] === path);
        const names = new URL(receipt.path, https).searchParams;
        assert.ok(names.has("elements") && !names.has("sample"), phase);
      }
      assert.ok(await tab.evaluate("!!document.querySelector('[data-netwarden-notice=passwordRemoved]')"));
    }

    await tab.evaluate('(() => {' +
      'const link = document.createElement("a"); link.id = "domain"; link.textContent = "example.test";' +
      'link.href = "https://example.test.other.test/"; link.target = "receipt";' +
      'link.addEventListener("click", event => { event.preventDefault(); link.dataset.handled = "true"; }, {once: true});' +
      'document.body.append(link);' +
      '})()');
    await tab.click("#domain");
    assert.ok(await tab.evaluate("!!document.querySelector('[data-netwarden-notice=domainBlocked]')"));
    assert.equal(await tab.evaluate("document.getElementById('domain').dataset.handled"), undefined);
    await tab.evaluate('document.getElementById("domain").href = "' + https + '/form-check/advice"');
    await tab.click("#domain");
    assert.equal(await tab.evaluate("document.getElementById('domain').dataset.handled"), "true");
    assert.ok(await tab.evaluate("!!document.querySelector('[data-netwarden-notice=domainAdvice]')"));
    await tab.click("#domain");
    await until("advisory permits ordinary navigation", () => seen(https, "/form-check/advice"));
    for (const [origin, path] of denied) assert.equal(seen(origin, path), false, path);
    await set({enabled: true, blockUnsafePasswords: true, guardPasswordDestination: false, protectDomains: false});
    await tab.evaluate(`(() => {
      document.open();
      document.write('<!doctype html><title>Updated form</title><form><input type="password" name="sample"></form>');
      document.close();
      document.forms[0].addEventListener("submit", event => {
        document.documentElement.dataset.guarded = String(event.defaultPrevented);
        event.preventDefault();
      });
    })()`);
    await tab.evaluate("document.forms[0].requestSubmit()");
    assert.equal(await tab.evaluate("document.documentElement.dataset.guarded"), "true",
      "The protected document must retain its guard after replacement");
    for (const mode of ["open", "closed"]) {
      // Disallow navigation in every fixture listener, including the safe control.
      const checks = await tab.evaluate(`(() => {
        const sample = document.createElement('section');
        document.body.append(sample);
        const root = sample.attachShadow({mode:${JSON.stringify(mode)}});
        const form = document.createElement('form');
        form.innerHTML = '<input name="sample" type="password">';
        root.append(form);
        form.method = 'post';
        const results = [];
        form.addEventListener('submit', event => { results.push(event.defaultPrevented); event.preventDefault(); });
        form.action = ${JSON.stringify(http + "/empty-probe")};
        form.requestSubmit();
        form.action = ${JSON.stringify(https + "/empty-probe")};
        form.requestSubmit();
        return results;
      })()`);
      assert.deepEqual(checks, [true, false], "First local submission and secure control in " + mode + " root");
    }
  } finally {
    await tab?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    checkReceipts(httpHits);
    await set({ enabled: before.enabled, mode: before.mode, blockUnsafePasswords: before.blockUnsafePasswords,
      cosmeticFiltering: before.cosmeticFiltering,
      guardPasswordDestination: before.guardPasswordDestination, protectDomains: before.protectDomains,
      protectedDomains: before.protectedDomains, allowlist: before.allowlist, blocklist: before.blocklist });
  }
}
