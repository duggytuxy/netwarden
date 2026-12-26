"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const refresh = byId("refresh"), download = byId("download");
  const report = byId("report"), feedback = byId("feedback");
  let epoch = 0;
  let exportData;
  let downloadUrl, pdfUrl;
  const pdf = byId("pdf");

  function reset() {
    exportData = undefined;
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    pdfUrl = undefined;
    pdf.disabled = stage.disabled = true;
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = undefined;
    download.disabled = true;
    report.hidden = true;
    byId("stamp").textContent = "";
    byId("stamp").removeAttribute("datetime");
    return ++epoch;
  }

  function display({snapshot, language, theme}) {
    NetwardenUI.setTheme(theme);
    NetwardenUI.localize(language);
    const locale = document.documentElement.lang;
    const t = key => NetwardenI18n.t(language, key);
    const {enabled, mode, protections, counts, lists} = snapshot;
    const {https} = lists;
    const number = new Intl.NumberFormat(locale);
    const percent = new Intl.NumberFormat(locale, {style: "percent", maximumFractionDigits: 2});
    const stamp = new Date(snapshot.capturedAt);
    const checks = Object.entries(protections);
    const selected = checks.filter(([, on]) => on).length;
    document.title = t("dashboardTitle") + " | NETwarden";
    byId("stamp").dateTime = stamp.toISOString();
    byId("stamp").textContent = stamp.toLocaleString(locale, {dateStyle: "medium", timeStyle: "medium"});
    byId("selected").textContent = number.format(selected);
    byId("possible").textContent = "/ " + number.format(checks.length);
    byId("global").textContent = t(enabled ? "statusOn" : "statusOff");
    byId("mode").textContent = t({listed: "modeListed", all: "modeAll", external: "modeExternal"}[mode]);
    byId("segments").replaceChildren(...checks.map((_, index) => {
      const segment = document.createElement("span");
      if (index < selected) segment.className = "filled";
      return segment;
    }));

    function ratio(valueId, fractionId, barId, n, d, attention) {
      byId(valueId).textContent = d > 0 ? percent.format(n / d) : t("dashNone");
      byId(fractionId).textContent = d > 0 ? number.format(n) + " / " + number.format(d) : "";
      const bar = byId(barId);
      bar.max = Math.max(1, d);
      bar.value = n;
      bar.classList.toggle("attention", attention);
    }

    ratio("fresh", "fraction", "fresh-bar", https.recent, https.total, https.recent < https.total);
    ratio("used", "quota", "quota-bar", lists.rules, lists.capacity, lists.rules >= lists.capacity * 0.8);
    ratio("recent-rules", "rule-fraction", "recent-bar", https.recentRules, https.rules, https.recentRules < https.rules);
    const {sample} = snapshot;
    const verified = byId("verified");
    verified.textContent = !sample.expected ? t(enabled ? "dashNone" : "statusOff") :
      sample.found === null ? t("unavailable") : number.format(sample.found) + " / " + number.format(sample.expected);
    verified.classList.toggle("attention", sample.expected > 0 && sample.found !== sample.expected);
    byId("sample-total").textContent = t("auditCompiled") + " · " + number.format(lists.rules);
    byId("budget-hint").textContent = t(lists.rules >= lists.capacity * 0.8 ? "dashHigh" : "dashBudgetHint");
    byId("checks").replaceChildren(...checks.map(([key, on]) => {
      const row = document.createElement("li");
      const empty = NetwardenAudit.noSites(snapshot, key);
      if (on) row.className = empty ? "attention" : "selected";
      const mark = document.createElement("span");
      mark.className = "indicator";
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = empty ? "!" : on ? "✓" : "−";
      const status = document.createElement("span");
      status.className = "sr-only";
      status.textContent = t(on ? "dashOn" : "dashOff") + " ";
      row.append(mark, status, empty ? t(key) + " · " + t("dashNoSites") : t(key));
      return row;
    }));

    function metrics(id, entries) {
      const rows = [];
      for (const [label, value, flag] of entries) {
        const name = document.createElement("dt");
        name.textContent = t(label);
        const count = document.createElement("dd");
        count.textContent = value === null ? t("unavailable") : number.format(value);
        if (flag && value > 0) count.className = "attention";
        rows.push(name, count);
      }
      byId(id).replaceChildren(...rows);
    }

    metrics("sources", [["listsTitle", lists.total], ["auditCategory", lists.categories], ["dashFailed", https.failed, true],
      ["dashOverdue", https.overdue, true], ["dashUnknown", https.unknown, true],
      ["dashOffline", lists.files + lists.snapshots]]);
    metrics("entries", [["dashDomains", lists.domains], ["dashUrls", lists.urls],
      ["dashExceptions", lists.exclusions], ["dashSkipped", lists.skipped]]);
    metrics("rules", [["blocklist", counts.blocklist], ["allowlist", counts.allowlist],
      ["pausedSites", counts.pausedSites]]);
    metrics("profiles", [["protectedDomains", counts.protectedDomains], ["dashScriptProfiles", counts.scriptProfiles],
      ["dashOutboundProfiles", counts.outboundProfiles]]);
    showReferences(t);
    pdf.disabled = stage.disabled = false;
    exportData = JSON.stringify({version: chrome.runtime.getManifest().version, ...snapshot}, null, 2);
    report.hidden = false;
    download.disabled = false;
  }

  async function update() {
    const current = reset();
    refresh.disabled = true;
    const t = key => NetwardenI18n.t(document.documentElement.lang, key);
    feedback.textContent = t("loading");
    try {
      if (chrome.extension?.inIncognitoContext) throw new Error("Restricted context");
      const response = await chrome.runtime.sendMessage({type: "getDashboard"});
      if (epoch !== current) return;
      if (!response?.ok || !NetwardenAudit.validSnapshot(response.snapshot)) throw new Error("Unavailable");
      display(response);
      feedback.textContent = "";
    } catch {
      if (epoch === current) feedback.textContent = t("dashError");
    } finally {
      if (epoch === current) refresh.disabled = false;
    }
  }

  const stage = byId("stage");
  function describeStage() {
    const lang = document.documentElement.lang;
    const choice = NetwardenAudit.stages[stage.value];
    byId("evidence").textContent = choice ? NetwardenI18n.t(lang, choice[1]) : "";
    byId("pdf-error").textContent = "";
  }

  function showReferences(t) {
    describeStage();
    byId("matrix").replaceChildren(...NetwardenAudit.references(t).map(item => {
      const row = document.createElement("article");
      const goal = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = item.name;
      const metrics = document.createElement("p");
      metrics.textContent = item.measures;
      goal.append(name, metrics);
      const codes = document.createElement("p");
      codes.className = "references";
      codes.textContent = [item.iso, item.nis].filter(Boolean).join("\n");
      const extra = document.createElement("p");
      extra.textContent = item.evidence;
      row.append(goal, codes, extra);
      return row;
    }));
  }

  stage.addEventListener("change", describeStage);
  pdf.addEventListener("click", async () => {
    const current = epoch;
    if (!exportData || pdf.disabled || !Object.hasOwn(NetwardenAudit.stages, stage.value)) return;
    const lang = document.documentElement.lang;
    const t = key => NetwardenI18n.t(lang, key);
    pdf.disabled = stage.disabled = true;
    byId("pdf-error").textContent = "";
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(exportData));
      if (current !== epoch) return;
      const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
      const data = JSON.parse(exportData);
      const bytes = NetwardenPdf.create({data, hash, stage: stage.value, lang, t});
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
      pdfUrl = URL.createObjectURL(new Blob([bytes], {type: "application/pdf"}));
      const link = document.createElement("a");
      link.href = pdfUrl;
      link.download = "NETwarden-" + data.version + "-" + stage.value + "-" + data.capturedAt + ".pdf";
      link.click();
    } catch {
      if (current === epoch) byId("pdf-error").textContent = t("auditFailure");
    } finally {
      if (current === epoch) pdf.disabled = stage.disabled = false;
    }
  });

  download.addEventListener("click", () => {
    if (!exportData) return;
    if (!downloadUrl) downloadUrl = URL.createObjectURL(new Blob([exportData], {type: "application/json"}));
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = "NETwarden-" + JSON.parse(exportData).capturedAt + ".json";
    link.click();
  });
  refresh.addEventListener("click", update);
  window.addEventListener("pagehide", reset);
  window.addEventListener("pageshow", event => { if (event.persisted) update(); });
  NetwardenUI.localize("auto");
  update();
})();
