"use strict";

// Fixed, text-only A4 export. The only operands are constants and validated
// aggregate values. Text is always a hexadecimal PDF string, never a command.
globalThis.NetwardenPdf = (() => {
  const extra = "ĄąĆćĘęŁłŃńŚśŹźŻż";
  const names = "Aogonek aogonek Cacute cacute Eogonek eogonek Lslash lslash Nacute nacute Sacute sacute Zacute zacute Zdotaccent zdotaccent";
  const ink = "0.07 0.22 0.20", green = "0.09 0.38 0.29", muted = "0.27 0.36 0.34";
  const mint = "0.88 0.95 0.91", soft = "0.956 0.970 0.958", line = "0.79 0.85 0.81";
  const hex = (n, width) => n.toString(16).padStart(width, "0");

  function encode(text) {
    return Array.from(text, c => {
      const index = extra.indexOf(c);
      if (index >= 0) return hex(128 + index, 2);
      const n = c.codePointAt(0);
      if (n < 32 || (n > 126 && n < 160) || n > 255) throw new Error("Unsupported report glyph");
      return hex(n, 2);
    }).join("");
  }

  function stream(value) {
    return "<< /Length " + value.length + " >>\nstream\n" + value + "\nendstream";
  }

  function assemble(pages) {
    const font = name => "<< /Type /Font /Subtype /Type1 /BaseFont /" + name +
      " /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [128 " +
      names.split(" ").map(n => "/" + n).join(" ") + "] >> /ToUnicode 5 0 R >>";
    const cmap = [
      "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
      "/CMapName /NetwardenUnicode def /CMapType 2 def",
      "1 begincodespacerange <00> <ff> endcodespacerange",
      "2 beginbfrange <20> <7e> <0020> <a0> <ff> <00a0> endbfrange",
      extra.length + " beginbfchar",
      ...Array.from(extra, (c, i) => "<" + hex(i + 128, 2) + "> <" + hex(c.codePointAt(0), 4) + ">"),
      "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end"
    ];
    const page = id => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] " +
      "/Resources << /Font << /R 3 0 R /B 4 0 R >> >> /Contents " + id + " 0 R >>";
    const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [6 0 R 8 0 R] /Count 2 >>",
      font("Helvetica"), font("Helvetica-Bold"), stream(cmap.join("\n")),
      page(7), stream(pages[0]), page(9), stream(pages[1])];
    // All serialized bytes are ASCII, including the text streams.
    let pdf = "%PDF-1.4\n";
    const offsets = ["0000000000 65535 f "];
    for (const [i, object] of objects.entries()) {
      offsets.push(String(pdf.length).padStart(10, "0") + " 00000 n ");
      pdf += (i + 1) + " 0 obj\n" + object + "\nendobj\n";
    }
    const start = pdf.length;
    pdf += "xref\n0 " + offsets.length + "\n" + offsets.join("\n") +
      "\ntrailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF\n";
    return new TextEncoder().encode(pdf);
  }

  function create({data, stage, hash, lang, t, demo = false}) {
    const {protections, lists, counts} = data;
    const {https} = lists;
    const format = new Intl.NumberFormat(lang);
    const percentage = new Intl.NumberFormat(lang, {style: "percent", maximumFractionDigits: 2});
    const number = value => value === null ? t("unavailable") : format.format(value);
    const ratio = (value, total) => total ? percentage.format(value / total) : t("dashNone");
    const stageKeys = NetwardenAudit.stages[stage];
    const date = new Date(data.capturedAt).toISOString();
    const flags = Object.entries(protections);
    const total = flags.filter(([, on]) => on).length;
    const mode = t({external: "modeExternal", all: "modeAll", listed: "modeListed"}[data.mode]);
    const pages = [];
    let ops = [];
    function rect(x, top, width, height, color) {
      ops.push(color + " rg " + [x, 842 - top - height, width, height].join(" ") + " re f");
    }
    function text(x, top, value, size = 10, bold = false, color = ink, limit = 520) {
      const label = String(value).normalize("NFC").replace(/\s+/gu, " ").replace(/[‘’]/gu, "'")
        .replace(/[“”]/gu, '"').trim();
      // Leave space for renderer differences in standard PDF fonts.
      const units = Array.from(label).reduce((n, c) => n +
        (" iIl.,:;!'|".includes(c) ? 0.31 : "wWmM@%".includes(c) ? 0.94 : /[A-Z]/.test(c) ? 0.75 : 0.58), 0);
      const fontSize = Math.min(size, limit / Math.max(1, units)).toFixed(2);
      ops.push(color + " rg BT /" + (bold ? "B" : "R") + " " + fontSize + " Tf " +
        x + " " + (842 - top) + " Td <" + encode(label) + "> Tj ET");
    }
    function paragraph(y, value, size = 10) {
      let row = "";
      for (const word of value.split(/\s+/u)) {
        if (row && (row.length + word.length + 1) * size > 970) {
          text(38, y, row, size, false, muted);
          row = "";
          y += size + 4;
        }
        row = row ? row + " " + word : word;
      }
      if (row) text(38, y, row, size, false, muted);
    }
    function start(title) {
      ops = [];
      rect(0, 0, 595, 6, green);
      text(38, 42, "NETwarden", 19, true);
      text(156, 42, data.version, 10, true, green, 96);
      text(300, 41, "ISO/IEC 27001:2022   /   NIS2", 10, true, green, 204);
      text(530, 41, (pages.length + 1) + " / 2", 10, true, muted, 32);
      rect(38, 56, 519, 1, line);
      text(38, 93, title, 24, true, ink, 515);
      text(38, 115, t(stageKeys[0]), 12, true, green, 236);
      text(302, 115, t("dashScope") + "  ·  " + date, 9.5, false, muted, 255);
      if (demo) text(38, 133, t("auditDemo"), 10, true, "0.64 0.22 0.12");
    }
    function end() {
      rect(38, 763, 519, 1, line);
      text(38, 782, t("auditHash"), 9, true, green);
      text(38, 799, hash, 10, true, ink);
      text(38, 819, t("auditScope"), 8.6, false, muted);
      pages.push(ops.join("\n"));
    }
    function rowLabel(x, y, label, width, bold, color) {
      // Split long translations into two lines within the 22 point row.
      if (label.length * 5.2 > width && label.includes(" ")) {
        const spaces = [...label.matchAll(/ /g)].map(match => match.index);
        const mid = label.length / 2;
        const split = spaces.reduce((a, b) => Math.abs(a - mid) < Math.abs(b - mid) ? a : b);
        text(x, y - 7, label.slice(0, split), 8.5, bold, color, width);
        text(x, y + 2, label.slice(split + 1), 8.5, bold, color, width);
      } else {
        text(x, y, label, 9.5, bold, color, width);
      }
    }
    function column(x, y, title, rows) {
      text(x, y, t(title), 12, true, green, 245);
      for (const [key, value] of rows) {
        y += 22;
        rect(x, y + 6, 248, 0.6, line);
        const offset = value === null ? 137 : 190;
        rowLabel(x, y, t(key), offset - 6, false, ink);
        rowLabel(x + offset, y, number(value), 248 - offset, true, ink);
      }
    }

    start(t("auditTitle"));
    const tiles = [
      ["dashSelected", total + " / " + flags.length, t(data.enabled ? "statusOn" : "statusOff")],
      ["dashHttps", ratio(https.recent, https.total), https.recent + " / " + https.total],
      ["dashBudget", ratio(lists.rules, lists.capacity), number(lists.rules) + " / " + number(lists.capacity)]
    ];
    tiles.forEach(([key, value, detail], i) => {
      const x = 38 + i * 176;
      rect(x, 146, 167, 80, i === 0 ? mint : soft);
      text(x + 10, 164, t(key), 9, true, green, 147);
      text(x + 10, 193, value, 21, true, ink, 147);
      text(x + 10, 214, detail, 9, false, muted, 147);
    });
    text(38, 250, t("modeTitle") + "  ·  " + mode, 11, true);
    text(38, 276, t("protectionsTitle"), 12, true, green, 239);
    flags.forEach(([key, on], i) => {
      const y = 298 + i * 22;
      rect(38, y + 6, 248, 0.6, line);
      rowLabel(38, y, t(key), 160, false, ink);
      const empty = NetwardenAudit.noSites(data, key);
      rowLabel(204, y, t(empty ? "dashNoSites" : on ? "dashOn" : "dashOff"), 82, true, on && !empty ? green : muted);
    });
    column(309, 276, "dashSources", [["listsTitle", lists.total], ["auditCategory", lists.categories],
      ["dashFailed", https.failed], ["dashOverdue", https.overdue], ["dashUnknown", https.unknown],
      ["dashOffline", lists.files + lists.snapshots]]);
    column(309, 429, "dashProfiles", [["protectedDomains", counts.protectedDomains],
      ["dashScriptProfiles", counts.scriptProfiles], ["dashOutboundProfiles", counts.outboundProfiles]]);
    column(38, 517, "rulesTitle", [["blocklist", counts.blocklist], ["allowlist", counts.allowlist], ["pausedSites", counts.pausedSites]]);
    column(309, 517, "dashEntries", [["dashDomains", lists.domains], ["dashUrls", lists.urls], ["dashExceptions", lists.exclusions], ["dashSkipped", lists.skipped]]);
    const {sample} = data;
    const checked = !sample.expected ? t(data.enabled ? "dashNone" : "statusOff") :
      sample.found === null ? t("unavailable") : sample.found + " / " + sample.expected;
    rect(38, 622, 519, 46, mint);
    text(48, 640, t("auditInstalled"), 10, true, green, 330);
    text(390, 640, checked, 10, true, ink, 155);
    text(48, 658, t("auditCurrent"), 10, true, green, 330);
    text(390, 658, ratio(https.recentRules, https.rules) + "  ·  " + number(https.recentRules) +
      " / " + number(https.rules), 10, true, ink, 155);
    paragraph(683, t("auditSampling"), 9);
    text(38, 712, t("auditWeight"), 9, false, muted);
    text(38, 726, t("dashWindow") + "  ·  " + t("dashBudgetHint"), 9, false, muted);
    text(38, 740, t("dashDedup"), 9, false, muted);
    text(38, 754, t("dashLimit"), 9, false, muted);
    end();

    start(t("auditMapping"));
    for (const [index, item] of NetwardenAudit.references(t).entries()) {
      const y = 145 + index * 88;
      rect(38, y, 519, 81, index % 2 ? soft : mint);
      text(50, y + 18, item.name, 12, true, green, 490);
      text(50, y + 36, item.measures, 10.5, true, ink, 490);
      text(50, y + 53, [item.iso, item.nis].filter(Boolean).join("   /   "), 9.5, false, ink, 490);
      text(50, y + 70, item.evidence, 9.5, false, muted, 490);
    }
    text(38, 520, t("auditAttach"), 14, true, green);
    paragraph(542, t(stageKeys[1]));
    paragraph(584, t("auditHint"));
    rect(38, 625, 519, 1, line);
    text(38, 649, "NIS2  ·  (EU) 2022/2555   /   (EU) 2024/2690", 11.5, true, green);
    paragraph(670, t("auditNisScope"));
    text(38, 742, "ISO/IEC 27001:2022   ·   CELEX 32022L2555   ·   CELEX 32024R2690", 9.5, true, green);
    end();
    return assemble(pages);
  }
  return Object.freeze({create});
})();
