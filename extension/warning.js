"use strict";

(() => {
  const node = id => document.getElementById(id);
  const back = node("warning-back");
  const proceed = node("warning-continue");
  const details = node("warning-details");
  const footer = document.querySelector(".warning-footer");
  const reasons = {
    credentials: "warningCredentials", embeddedBrand: "warningEmbeddedBrand", lookalike: "warningLookalike"
  };
  let language = "auto";
  let targetHost;
  let busy = false;
  const t = (key, fields) => NetwardenI18n.t(language, key, fields);
  const send = type => chrome.runtime.sendMessage({type, historyLength: history.length});

  function heading(title, intro) {
    node("warning-title").textContent = t(title);
    document.title = t(title) + " | NETwarden";
    node("warning-summary").textContent = t(intro);
  }

  function evidenceRow(evidence) {
    const row = document.createElement("li");
    const source = document.createElement("div");
    source.className = "warning-source";
    const name = document.createElement("strong");
    name.dir = "auto";
    const imported = evidence.kind === "list";
    name.textContent = imported ? evidence.source || t(evidence.restored ? "restoredSnapshot" : "reasonFilterList") : t("warningBuiltIn");
    const rule = document.createElement("span");
    rule.className = "warning-rule";
    rule.textContent = t("warningRule", {id: evidence.ruleId});
    source.append(name, rule);
    const reason = document.createElement("p");
    reason.className = "warning-reason";
    reason.textContent = imported
      ? (evidence.exact ? t("warningListExact") : t("warningListDomain", {domain: evidence.domain}))
      : t(reasons[evidence.kind], {domain: evidence.domain});
    row.append(source, reason);
    return row;
  }

  function expired() {
    targetHost = undefined;
    heading("warningExpired", "warningExpiredHelp");
    details.hidden = proceed.hidden = node("warning-scope").hidden = true;
    node("warning-host").textContent = "";
    node("evidence-list").replaceChildren();
    back.querySelector("span").textContent = t("warningExit");
    footer.hidden = false;
  }

  async function refresh() {
    if (location.hash === "#private") {
      NetwardenUI.localize(language);
      expired();
      heading("blockedTitle", "blockedMessage");
      return;
    }
    try {
      const report = await send("getWarning");
      language = report?.language || "auto";
      NetwardenUI.setTheme(report?.theme);
      NetwardenUI.localize(language);
      if (!report?.ok || !report.host || !report.evidence?.length) return expired();
      targetHost = report.host;
      heading("warningTitle", "warningIntro");
      node("warning-host").textContent = targetHost;
      node("evidence-list").replaceChildren(...report.evidence.map(evidenceRow));
      details.hidden = footer.hidden = false;
      proceed.hidden = node("warning-scope").hidden = !report.canContinue;
      back.querySelector("span").textContent = t(report.canGoBack ? "warningBack" : "warningExit");
    } catch {
      NetwardenUI.localize(language);
      expired();
    }
  }

  async function act(event, continueVisit) {
    if (!event.isTrusted || busy || (continueVisit && (!targetHost || proceed.hidden))) return;
    busy = true;
    back.disabled = proceed.disabled = true;
    node("warning-feedback").textContent = "";
    try {
      const reply = await send(continueVisit ? "continueWarning" : "leaveWarning");
      if (continueVisit) {
        if (!reply?.ok) {
          if (reply?.error === "warningExpired") return expired();
          throw new Error("Continuation unavailable");
        }
        const url = new URL(reply.target);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
            url.hostname.replace(/\.+$/, "") !== targetHost.replace(/\.+$/, "")) {
          throw new Error("Unexpected warning destination");
        }
        location.replace(url.href);
      } else if (reply?.ok && [-1, -2].includes(reply.backSteps)) {
        history.go(reply.backSteps);
      } else if (!reply?.ok) {
        if (history.length > 1) history.back();
        else location.replace("about:blank");
      }
    } catch {
      node("warning-feedback").textContent = t("warningError");
    } finally {
      busy = false;
      back.disabled = proceed.disabled = false;
    }
  }

  back.addEventListener("click", event => act(event, false));
  proceed.addEventListener("click", event => act(event, true));
  addEventListener("pageshow", () => { void refresh(); });
})();
