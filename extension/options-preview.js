"use strict";

globalThis.NetwardenOptionsPreview = (() => {
  const panel = document.getElementById("preview-panel");
  const input = document.getElementById("preview-address");
  const button = document.getElementById("preview-run");
  const output = document.getElementById("preview-result");
  const titles = {
    blocked: "previewBlocked", paused: "previewPaused", allowed: "previewAllowed",
    unmatched: "previewUnmatched", off: "previewOff"
  };
  const t = (key, fields) => NetwardenI18n.t(document.documentElement.lang, key, fields);
  let revision = 0;
  let waitingForWrites = false;

  function clear() {
    revision++;
    waitingForWrites = false;
    button.disabled = false;
    input.removeAttribute("aria-invalid");
    output.hidden = true;
    output.replaceChildren();
    delete output.dataset.decision;
  }

  function invalidate() {
    // Leaving a rule field can start a save just before the user clicks Test.
    // The pending request will use the saved rules once that write completes.
    if (!waitingForWrites) clear();
  }

  function show(decision, title, ...details) {
    const heading = document.createElement("h3");
    heading.textContent = t(title);
    output.replaceChildren(heading, ...details);
    output.dataset.decision = decision;
    output.hidden = false;
  }

  function listName({source, restored}) {
    if (restored) return t("restoredSnapshot");
    // Only names from the packaged catalog and preset selector are public.
    if (source && (Object.values(NetwardenListSources.catalog).some(entry => entry.name === source) ||
        Array.from(document.getElementById("list-source").options).some(option =>
          Object.hasOwn(NetwardenListSources.presets, option.value) && option.textContent === source))) return source;
    return t("reasonFilterList");
  }

  function reason(item) {
    if (item.kind === "builtin") return t("warningBuiltIn");
    if (item.kind === "list" && item.exact) return listName(item) + " · " + t("warningListExact");
    const domain = NetwardenPolicy.normalizeHost(item.domain);
    if (!domain || domain !== item.domain) throw new Error("Invalid domain");
    switch (item.kind) {
      case "manual": return t("blocklist") + " · " + domain;
      case "allowed": return t("allowlist") + " · " + domain;
      case "paused": return t("pausedSites") + " · " + domain;
      case "list": return listName(item) + " · " + t("warningListDomain", {domain});
      case "embeddedBrand": return t("warningEmbeddedBrand", {domain});
      case "lookalike": return t("warningLookalike", {domain});
      default: throw new Error("Invalid rule");
    }
  }

  function decisionDetails(reply, host) {
    const {decision, evidence} = reply;
    if (reply.ok !== true || reply.host !== host || typeof decision !== "string" || !Object.hasOwn(titles, decision) ||
        !Array.isArray(evidence) || evidence.length > 8) throw new Error("Invalid preview");
    const name = document.createElement("bdi");
    name.dir = "ltr";
    name.textContent = host;
    const details = [name];
    if (evidence.length) {
      const list = document.createElement("ul");
      for (const item of evidence) {
        if (!Number.isSafeInteger(item.ruleId) || item.ruleId < 1) throw new Error("Invalid rule number");
        const row = document.createElement("li");
        row.textContent = t("warningRule", {id: item.ruleId}) + " · " + reason(item);
        list.append(row);
      }
      details.push(list);
    }
    if (reply.truncated) details.push(t("previewLimited"));
    return details;
  }

  function render(reply, url) {
    const details = decisionDetails(reply, url.hostname);
    const included = NetwardenListSources.includedAddress(url);
    if (included !== undefined) {
      const section = document.createElement("section");
      section.className = "preview-included";
      const heading = document.createElement("h4");
      heading.textContent = t("previewIncluded");
      section.append(heading);
      if (included) {
        try {
          const extra = decisionDetails(reply.included, included.hostname);
          const verdict = document.createElement("strong");
          verdict.textContent = t(titles[reply.included.decision]);
          section.dataset.decision = reply.included.decision;
          section.append(verdict, ...extra);
        } catch {
          section.append(t("previewFailed"));
        }
      } else {
        section.append(t("previewAmbiguous"));
      }
      const note = document.createElement("p");
      note.textContent = t("previewNoRedirect");
      section.append(note);
      details.push(section);
    }
    show(reply.decision, titles[reply.decision], ...details);
  }

  function start(waitForWrites) {
    if (!panel.hidden || chrome.extension.inIncognitoContext) return;
    input.addEventListener("input", clear);
    window.addEventListener("pagehide", () => {
      clear();
      input.value = "";
    });
    document.getElementById("preview-form").addEventListener("submit", async event => {
      event.preventDefault();
      if (button.disabled) return;
      clear();
      const url = NetwardenListSources.previewAddress(input.value);
      if (!url) {
        input.setAttribute("aria-invalid", "true");
        show("error", "previewInvalid");
        return;
      }
      const current = revision;
      button.disabled = true;
      waitingForWrites = true;
      show("loading", "loading");
      try {
        await waitForWrites();
        if (current !== revision) return;
        waitingForWrites = false;
        const reply = await chrome.runtime.sendMessage({type: "previewNavigation", address: url.href});
        if (current === revision) render(reply, url);
      } catch {
        if (current === revision) show("error", "previewFailed");
      } finally {
        if (current === revision) {
          waitingForWrites = false;
          button.disabled = false;
        }
      }
    });
    panel.hidden = false;
  }

  return Object.freeze({start, clear, invalidate});
})();
