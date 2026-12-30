"use strict";

const assert = require("node:assert/strict");
const {webcrypto} = require("node:crypto");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const context = vm.createContext({crypto: webcrypto, URL, Blob, TextDecoder,
  chrome: {runtime: {getURL: path => "chrome-extension://fixture/" + path}}});
for (const name of ["policy", "list-sources", "list-parser", "import-rules", "settings-backup", "feed-refresh", "warning-broker"]) {
  vm.runInContext(readFileSync(path.join(__dirname, "../extension", name + ".js"), "utf8"), context);
}
const backup = context.NetwardenSettingsBackup;
const capacity = () => 100;
const settings = structuredClone(context.NetwardenPolicy.defaults());
const summary = {name:"portable.txt", blocked:1, exceptions:0, urls:0, skipped:0};
const rules = [{condition: {requestDomains:["example.test"]}}];

test("backups preserve each opt-in and write the earliest compatible format", async () => {
  for (const blockUnsafePasswords of [false, true]) {
    for (const blockWebSockets of [false, true]) {
      for (const restrictBaseUri of [false, true]) {
        const expected = {...settings, enabled: true, blockUnsafePasswords, blockWebSockets, restrictBaseUri};
        const file = await backup.create(expected, [], async () => []);
        const header = JSON.parse(await file.text());
        assert.equal(header.version, restrictBaseUri ? 4 : blockUnsafePasswords || blockWebSockets ? 3 : 2);
        assert.equal(Object.hasOwn(header.settings, "blockWebSockets"), header.version >= 3);
        assert.equal(Object.hasOwn(header.settings, "restrictBaseUri"), header.version === 4);
        assert.equal(Object.hasOwn(header.settings, "pausedSites"), false);
        assert.deepEqual(structuredClone((await backup.decode(file, capacity)).settings), expected);
      }
    }
  }
});

test("only saved site pauses require version five and all three full hostname lists round-trip", async () => {
  const hosts = prefix => Array.from({length: 256}, (_, i) => prefix + i + ".example");
  for (const extra of [{}, {allowlist: hosts("allow"), blocklist: hosts("block"), restrictBaseUri: true,
    blockWebSockets: true, blockUnsafePasswords: true}]) {
    const expected = {...settings, enabled: true, pausedSites: hosts("paused"), ...extra};
    const file = await backup.create(expected, [{summary}], async () => rules);
    const header = JSON.parse((await file.text()).split("\n")[0]);
    assert.equal(header.version, 5);
    assert.deepEqual({...settings, ...header.settings}, expected);
    assert.ok(!Object.hasOwn(header.settings, "scriptProfiles"));
    const restored = await backup.decode(file, capacity);
    assert.deepEqual(structuredClone(restored.settings), expected);
    assert.deepEqual(structuredClone(restored.sources[0].entry.summary), summary);
  }
});

test("version five requires an exact schema and a nonempty canonical set of paused sites", async () => {
  const file = await backup.create({...settings, pausedSites: ["pause.example"]}, [], async () => []);
  const header = JSON.parse(await file.text());
  const {pausedSites, ...previous} = header.settings;
  for (const invalid of [
    {...header, version: 4}, {...header, version: 6}, {...header, settings: previous},
    {...header, settings: {...header.settings, extra: true}},
    ...[null, "site.test", [], ["*.example"], ["site.example."], [...pausedSites, ...pausedSites],
      Array.from({length: 257}, (_, i) => i + ".example")].map(sites => ({...header, settings: {...previous, pausedSites: sites}}))
  ]) await assert.rejects(backup.decode(new Blob([JSON.stringify(invalid)]), capacity), /invalidBackup/);
});

test("settings backup schemas reject unknown, missing and mistyped protection preferences", async () => {
  const file = await backup.create({...settings, restrictBaseUri: true}, [], async () => []);
  const header = JSON.parse(await file.text());
  const {restrictBaseUri, ...version3Settings} = header.settings;
  for (const invalid of [
    {...header, version: 3}, {...header, version: "4"}, {...header, settings: version3Settings},
    {...header, settings: {...header.settings, restrictBaseUri: 1}}, {...header, settings: {...header.settings, extra: true}}
  ]) await assert.rejects(backup.decode(new Blob([JSON.stringify(invalid)]), capacity), /invalidBackup/);
});

test("HTTPS subscriptions preserve their exact address and local file links require a new grant after transfer", async () => {
  const entries = [
    {summary, source:{type:"file", filename:"rules.txt", handle:{secret:"private-handle"}, id:"old-id"}},
    {summary:{...summary, name:"mirror"}, source:{type:"https", url:"https://lists.example/rules.txt?key=sample",
      validators:{etag:"private-validator"}, id:"old-id"}},
    {summary:{...summary, name:"adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt"}}
  ];
  const blob = await backup.create(settings, entries, async () => rules);
  assert.doesNotMatch(await blob.text(), /private-handle|private-validator|old-id/);
  const result = await backup.decode(blob, capacity);
  const [file, remote, plain] = result.sources.map(item => item.entry);
  assert.equal(file.source.type, "file");
  assert.equal(file.source.filename, "rules.txt");
  assert.equal(file.source.status, "needsReconnect");
  assert.equal(file.source.handle, undefined);
  assert.equal(remote.source.url, entries[1].source.url);
  assert.equal(remote.source.lastChecked, null);
  assert.match(remote.source.id, /^[a-f0-9-]{36}$/);
  assert.equal(plain.source.type, "snapshot");
  assert.equal(plain.source.status, "needsReconnect");
  assert.ok(plain.source.id);
});

test("version eight preserves the seven preset identities and site levels without serializing validator state", async () => {
  const entries = Object.entries(context.NetwardenListSources.defaults).map(([preset, url]) => ({
    summary: {...summary, name: preset},
    source: {type: "https", preset, url, id: "original-id", validators: {etag: '"private-validator"'}}
  }));
  assert.equal(entries.length, 7);
  for (const extra of [{}, {enabled: true, siteLevels: ["news.test enhanced"], pausedSites: ["pause.test"]}]) {
    const expected = {...settings, ...extra};
    const file = await backup.create(expected, entries, async () => rules);
    const text = await file.text();
    assert.doesNotMatch(text, /private-validator|original-id/);
    const [header, ...rows] = text.trim().split("\n").map(JSON.parse);
    assert.equal(header.version, 8);
    assert.deepEqual(header.settings.siteLevels, expected.siteLevels || []);
    assert.deepEqual(rows.map(row => row.subscription), entries.map(({source}) =>
      ({type: "preset", id: source.preset, url: source.url})));
    const result = await backup.decode(file, capacity);
    assert.deepEqual(structuredClone(result.settings), expected);
    assert.equal(backup.newSubscriptions(result.sources, entries).size, 0);
    for (const [i, {entry}] of result.sources.entries()) {
      assert.equal(entry.source.preset, entries[i].source.preset);
      assert.equal(entry.source.url, entries[i].source.url);
      assert.equal(entry.source.lastChecked, null);
      assert.equal(context.NetwardenWarnings.publicSource(entry), undefined);
    }
    const fresh = await backup.decode(file, capacity);
    assert.equal(backup.newSubscriptions(fresh.sources, []).size, 7);
  }
});

test("a preset descriptor requires version eight, a matching URL and the exact fields", async () => {
  const {ublockads, ublockbadware} = context.NetwardenListSources.defaults;
  const entry = {summary, source: {type: "https", url: ublockads, preset: "ublockads"}};
  const file = await backup.create({...settings, siteLevels: ["site.test essential"]}, [entry], async () => rules);
  const [header, row] = (await file.text()).trim().split("\n").map(JSON.parse);
  const decode = (head, record) => backup.decode(new Blob([JSON.stringify(head), "\n", JSON.stringify(record)]), capacity);
  await assert.rejects(decode({...header, version: 7}, row), /invalidBackup/);
  await assert.rejects(decode(header, {...row, name: "list?private=value"}), /invalidBackup/);
  for (const change of [{id: undefined}, {id: "ublockbadware"}, {id: "unknown"}, {url: ublockbadware},
    {url: ublockads + "?key=private"}, {url: "https://lists.example/custom"}, {type: "https"},
    {parts: [ublockads]}, {category: "malware"}]) {
    await assert.rejects(decode(header, {...row, subscription: {...row.subscription, ...change}}), /invalidBackup/);
  }
});

test("manual uAssets backups stay single-file and a change of subscription kind requires review in both directions", async () => {
  const url = context.NetwardenListSources.defaults.ublockads;
  const manual = {summary, source: {type: "https", url}};
  const group = {summary, source: {...manual.source, preset: "ublockads"}};
  const groupFile = await backup.create(settings, [group], async () => rules);
  for (const [version, extra] of [[2, {}], [7, {siteLevels: ["site.test enhanced"]}]]) {
    const file = await backup.create({...settings, ...extra}, [manual], async () => rules);
    assert.equal(JSON.parse((await file.text()).split("\n")[0]).version, version);
    const {sources} = await backup.decode(file, capacity);
    assert.equal(sources[0].entry.source.preset, undefined);
    assert.equal(backup.newSubscriptions(sources, [manual]).size, 0);
    assert.ok(backup.newSubscriptions(sources, [group]).has(url));
  }
  const {sources} = await backup.decode(groupFile, capacity);
  assert.ok(backup.newSubscriptions(sources, [manual]).has(url));
  backup.offline(sources[0].entry);
  const saved = sources[0].entry.source;
  assert.equal(saved.type, "snapshot");
  assert.equal(saved.preset, undefined);
  assert.equal(saved.url, undefined);
});

test("list summaries and warning labels never expose subscription paths or infer a new preset from a manual URL", async () => {
  const {NetwardenListSources: lists, NetwardenFeedRefresh: feeds, NetwardenWarnings: warnings} = context;
  for (const [preset, url] of Object.entries(lists.defaults)) {
    const source = await feeds.forImport({type: "https", url, preset});
    const item = {summary, source};
    const manual = {summary, source: await feeds.forImport({type: "https", url})};
    assert.ok(warnings.publicSource(item));
    assert.equal(warnings.publicSource(manual), undefined);
    assert.equal(feeds.info([item])[summary.name].preset, preset);
    assert.equal(feeds.info([manual])[summary.name].preset, undefined);
    assert.equal(feeds.info([manual])[summary.name].matchingPreset, preset);
    await assert.rejects(feeds.forImport({...source, url: "https://other.example/list"}), /invalidList/);
    await assert.rejects(feeds.forImport({...source, category: "malware"}), /invalidList/);
  }
  const privateEntry = {summary, source: {type: "https", url: "https://lists.example/private-path?key=private-value"}};
  const info = feeds.info([privateEntry]);
  assert.equal(info[summary.name].origin, "https://lists.example");
  assert.doesNotMatch(JSON.stringify(info), /private-path|private-value/);
  assert.equal(warnings.publicSource(privateEntry), undefined);
});

test("legacy backups restore snapshots and untrusted descriptors cannot specify handles, paths or non-HTTPS sources", async () => {
  const blob = await backup.create(settings, [{summary}], async () => rules);
  const [head, source] = (await blob.text()).trim().split("\n").map(row => JSON.parse(row));
  const encode = (header, row) => new Blob([JSON.stringify(header), "\n", JSON.stringify(row), "\n"]);
  const {subscription, ...old} = source;
  const legacy = await backup.decode(encode({...head, version:1}, old), capacity);
  assert.equal(legacy.sources[0].entry.source, undefined);
  assert.deepEqual(structuredClone(legacy.settings.pausedSites), []);
  for (const invalid of [
    {type:"file", filename:"../../rules.txt"}, {type:"file", filename:"rules.txt", handle:"grant"},
    {type:"https", url:"file:///rules.txt"}, {type:"https", url:"https://user:pass@lists.example/file"},
    {type:"https", url:"https://lists.example/list", validators:{"If-None-Match":"private"}}
  ]) await assert.rejects(backup.decode(encode(head, {...source, subscription:invalid}), capacity));
  for (const name of ["lists.example/list?secret=private", "lists.example/list#private"]) {
    await assert.rejects(backup.decode(encode(head, {...source, name,
      subscription: {type:"https", url:"https://lists.example/list?key=private"}}), capacity));
  }
});

test("restored summaries count the rules carried by a legacy backup", async () => {
  const blob = await backup.create(settings, [{summary}], async () => rules);
  const [header, list] = (await blob.text()).trim().split("\n").map(JSON.parse);
  const legacy = {...list, counts: {...list.counts, blocked: 12, exceptions: 2, skipped: 3}};
  const restored = await backup.decode(new Blob([JSON.stringify(header), "\n", JSON.stringify(legacy)]), capacity);
  assert.deepEqual({...restored.sources[0].entry.summary}, {...summary, skipped: 3});
});

test("older expanded exact URLs remain restorable and oversized subscription addresses remain offline", async () => {
  const address = new URL("https://lists.example/" + "é".repeat(3000)).href;
  const entry = {summary, source: {type: "https", url: address}};
  assert.ok(address.length > 16384);
  const blob = await backup.create(settings, [entry], async () => [{condition: {urlFilter: "|" + address + "|"}}]);
  const [restored] = (await backup.decode(blob, capacity)).sources;
  assert.equal(restored.rules[0].condition.urlFilter, "|" + address + "|");
  assert.equal(restored.entry.source.type, "snapshot");
  assert.equal(context.NetwardenListParser.parse(address).urls.length, 0);
  assert.throws(() => context.NetwardenListSources.normalizeUrl("https://lists.example/" + "é".repeat(3000)), /invalidUrl/);
});

test("version four round-trips both full manual lists and split UTF-8 stream chunks", async () => {
  const full = {...settings, enabled: true, restrictBaseUri: true,
    allowlist: Array.from({length: 256}, (_, i) => "allow" + i + ".example"),
    blocklist: Array.from({length: 256}, (_, i) => "block" + i + ".example")};
  const source = {summary: {...summary, name: "Sélection.txt"}, source: {type: "file", filename: "Sélection.txt"}};
  const blob = await backup.create(full, [source], async () => rules);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  class ChunkedBackup extends Blob {
    stream() {
      let offset = 0;
      return new ReadableStream({pull(controller) {
        if (offset >= bytes.length) return controller.close();
        controller.enqueue(bytes.subarray(offset, offset + 3));
        offset += 3;
      }});
    }
  }
  const restored = await backup.decode(new ChunkedBackup([bytes]), capacity);
  assert.deepEqual(structuredClone(restored.settings), full);
  assert.equal(restored.sources[0].entry.summary.name, source.summary.name);
  assert.equal(restored.sources[0].entry.source.filename, source.source.filename);
  assert.equal(restored.sources[0].entry.source.status, "needsReconnect");
});

test("incomplete or structurally invalid backup records fail cleanly", async () => {
  const original = await backup.create(settings, [{summary}], async () => rules);
  const [header, row] = (await original.text()).trim().split("\n").map(JSON.parse);
  for (const invalid of [{...row, domains: [["example.test"]]}, {...row, urls: [42]},
    {...row, domains: ["example.test", "example.test"]}]) {
    const file = new Blob([JSON.stringify(header), "\n", JSON.stringify(invalid)]);
    await assert.rejects(backup.decode(file, capacity), /invalidBackup/);
  }
  await assert.rejects(backup.decode(new Blob([JSON.stringify(header), "\n{"]), capacity));
});

test("version six preserves optional defenses and inactive profiles, rejects ambiguous scope", async () => {
  for (const extra of [{protectDomains: true}, {guardPasswordDestination: true}, {restrictScriptSources: true},
    {protectedDomains: ["bank.test"]}, {scriptProfiles: ["shop.test cdn.test"]},
    {pausedSites: ["pause.test"], protectedDomains: ["bank.test"], guardPasswordDestination: true,
      protectDomains: true, restrictScriptSources: true, scriptProfiles: ["shop.test cdn.test"]}]) {
    const expected = {...settings, ...extra};
    const file = await backup.create(expected, [], async () => []);
    const header = JSON.parse(await file.text());
    assert.equal(header.version, 6);
    assert.ok(!Object.hasOwn(header.settings, "restrictOutbound") && !Object.hasOwn(header.settings, "outboundProfiles"));
    assert.deepEqual({restrictOutbound: false, outboundProfiles: [], ...header.settings}, expected);
    assert.deepEqual(structuredClone((await backup.decode(file, capacity)).settings), expected);
    for (const patch of [{pausedSites: ["pause.TEST"]}, {guardPasswordDestination: 1}, {protectedDomains: ["bank.TEST"]},
      {scriptProfiles: ["shop.test  cdn.test"]}, {scriptProfiles: ["shop.test", "sub.shop.test"]},
      {scriptProfiles: ["shop.test *"]}, {scriptProfiles: undefined}]) {
      const row = {...header, settings: {...header.settings, ...patch}};
      await assert.rejects(backup.decode(new Blob([JSON.stringify(row)]), capacity), /invalidBackup/);
    }
  }
});

test("the header guard accepts every list at capacity in the same backup", async () => {
  const hosts = (size, prefix) => Array.from({length: size}, (_, i) => prefix + i + ".test");
  const expected = {...settings, pausedSites: hosts(256, "paused"), allowlist: hosts(256, "allow"),
    blocklist: hosts(256, "block"), protectedDomains: hosts(32, "protected"),
    outboundProfiles: hosts(16, "app").map(site => [site, ...hosts(32, "api")].join(" ")),
    scriptProfiles: hosts(16, "shop").map(site => [site, ...hosts(32, "cdn")].join(" "))};
  for (const full of [expected, {...expected, siteLevels: hosts(256, "site").map(host => host + " enhanced")}]) {
    assert.ok(context.NetwardenPolicy.validPatch(full));
    const file = await backup.create(full, [], async () => []);
    assert.deepEqual(structuredClone((await backup.decode(file, capacity)).settings), full);
  }
});

test("version seven preserves each exact host level independently of its parent and existing defenses", async () => {
  const maxHost = [63, 63, 63, 61].map(n => "a".repeat(n)).join(".");
  const siteLevels = ["reader.example essential", "news.reader.example enhanced", maxHost + " essential"];
  for (const extra of [{}, {enabled: true, pausedSites: ["pause.example"], protectDomains: true,
    protectedDomains: ["bank.test"], scriptProfiles: ["shop.test cdn.test"]}]) {
    const expected = {...settings, ...extra, siteLevels};
    const file = await backup.create(expected, [{summary}], async () => rules);
    const header = JSON.parse((await file.text()).split("\n")[0]);
    assert.equal(header.version, 7);
    assert.ok(!Object.hasOwn(header.settings, "restrictOutbound") && !Object.hasOwn(header.settings, "outboundProfiles"));
    assert.deepEqual({restrictOutbound: false, outboundProfiles: [], ...header.settings}, expected);
    const restored = await backup.decode(file, capacity);
    assert.deepEqual(structuredClone(restored.settings), expected);
    assert.deepEqual(structuredClone(restored.sources[0].entry.summary), summary);
    const level = host => context.NetwardenPolicy.filterLevel(restored.settings, host);
    assert.equal(level("reader.example"), "essential");
    assert.equal(level("news.reader.example"), "enhanced");
    assert.equal(level("other.reader.example"), "balanced");
  }
});

test("version seven rejects absent, empty, duplicate, noncanonical and excessive site overrides", async () => {
  const valid = "site.test enhanced";
  const file = await backup.create({...settings, siteLevels: [valid]}, [], async () => []);
  const header = JSON.parse(await file.text());
  assert.equal(header.version, 7);
  assert.deepEqual(structuredClone((await backup.decode(file, capacity)).settings.siteLevels), [valid]);
  for (const siteLevels of [undefined, null, [], {}, valid, [null], [""], [valid, valid], [valid, "site.test essential"],
    ["site.test balanced"], ["site.test unknown"], ["site.test  essential"], ["site.test enhanced extra"],
    ["SITE.test enhanced"], ["site.test. enhanced"], ["*.test essential"], ["https://site.test/path essential"],
    ["site.test\tessential"], ["a".repeat(254) + " essential"],
    Array.from({length: 257}, (_, i) => "site" + i + ".test enhanced")]) {
    const row = {...header, settings: {...header.settings, siteLevels}};
    await assert.rejects(backup.decode(new Blob([JSON.stringify(row)]), capacity), /invalidBackup/);
  }
});

test("backups without overrides keep the old format and reject injected levels in versions one to six", async () => {
  for (const [version, extra] of [[1, {}], [2, {}], [3, {blockWebSockets: true}], [4, {restrictBaseUri: true}],
    [5, {pausedSites: ["paused.example"]}], [6, {protectDomains: true}]]) {
    const expected = {...settings, ...extra};
    const file = await backup.create({...expected, siteLevels: []}, [], async () => []);
    const row = JSON.parse(await file.text());
    assert.equal(row.version, Math.max(version, 2));
    assert.ok(!Object.hasOwn(row.settings, "siteLevels"));
    row.version = version;
    const decode = () => backup.decode(new Blob([JSON.stringify(row)]), capacity);
    assert.deepEqual(structuredClone((await decode()).settings), expected);
    row.settings.siteLevels = ["site.test essential"];
    await assert.rejects(decode(), /invalidBackup/);
  }
});

test("format nine preserves outbound profiles, independent activation and preset identity", async () => {
  const url = context.NetwardenListSources.defaults.ublockads;
  const entry = {summary, source: {type: "https", url, preset: "ublockads"}};
  const profiles = ["hr.example api.payroll.test"];
  for (const extra of [{restrictOutbound: true}, {outboundProfiles: profiles},
    {outboundProfiles: profiles, restrictOutbound: true, siteLevels: ["hr.example enhanced"]}]) {
    const expected = {...settings, ...extra};
    const file = await backup.create(expected, [entry], async () => rules);
    const [header, row] = (await file.text()).trim().split("\n").map(JSON.parse);
    assert.equal(header.version, 9);
    assert.deepEqual(header.settings, {siteLevels: [], ...expected});
    const restored = await backup.decode(file, capacity);
    assert.deepEqual(structuredClone(restored.settings), expected);
    const {id, ...source} = restored.sources[0].entry.source;
    assert.ok(id);
    assert.deepEqual(source, {...entry.source, status: "current", lastChecked: null, lastUpdated: null});
    const decode = head => backup.decode(new Blob([JSON.stringify(head), "\n", JSON.stringify(row)]), capacity);
    await assert.rejects(decode({...header, version: 8}), /invalidBackup/);
    for (const change of [{restrictOutbound: undefined}, {outboundProfiles: undefined}, {restrictOutbound: 1},
      {outboundProfiles: ["HR.example"]}, {outboundProfiles: ["hr.example *.test"]}, {outboundProfiles: ["hr.example", "other.hr.example"]}]) {
      await assert.rejects(decode({...header, settings: {...header.settings, ...change}}), /invalidBackup/);
    }
  }
});
