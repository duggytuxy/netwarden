"use strict";

const assert = require("node:assert/strict");
const {webcrypto} = require("node:crypto");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const context = vm.createContext({crypto: webcrypto, URL, Blob, TextDecoder});
for (const name of ["policy", "list-sources", "list-parser", "import-rules", "settings-backup"]) {
  vm.runInContext(readFileSync(path.join(__dirname, "../extension", name + ".js"), "utf8"), context);
}
const backup = context.NetwardenSettingsBackup;
const settings = structuredClone(context.NetwardenPolicy.defaults());
const summary = {name:"portable.txt", blocked:1, exceptions:0, urls:0, skipped:0};
const rules = [{condition: {requestDomains:["example.test"]}}];

test("backups preserve each opt-in separately and keep the previous format when both are off", async () => {
  for (const blockUnsafePasswords of [false, true]) {
    for (const blockWebSockets of [false, true]) {
      const expected = {...settings, enabled: true, blockUnsafePasswords, blockWebSockets};
      const file = await backup.create(expected, [], async () => []);
      const header = JSON.parse(await file.text());
      assert.equal(header.version, blockUnsafePasswords || blockWebSockets ? 3 : 2);
      assert.equal(Object.hasOwn(header.settings, "blockWebSockets"), header.version === 3);
      assert.deepEqual(structuredClone((await backup.decode(file, 100)).settings), expected);
    }
  }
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
  const result = await backup.decode(blob, 100);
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

test("legacy backups restore snapshots and untrusted descriptors cannot specify handles, paths or non-HTTPS sources", async () => {
  const blob = await backup.create(settings, [{summary}], async () => rules);
  const [head, source] = (await blob.text()).trim().split("\n").map(row => JSON.parse(row));
  const encode = (header, row) => new Blob([JSON.stringify(header), "\n", JSON.stringify(row), "\n"]);
  const {subscription, ...old} = source;
  assert.equal((await backup.decode(encode({...head, version:1}, old), 100)).sources[0].entry.source, undefined);
  for (const invalid of [
    {type:"file", filename:"../../rules.txt"}, {type:"file", filename:"rules.txt", handle:"grant"},
    {type:"https", url:"file:///rules.txt"}, {type:"https", url:"https://user:pass@lists.example/file"},
    {type:"https", url:"https://lists.example/list", validators:{"If-None-Match":"private"}}
  ]) await assert.rejects(backup.decode(encode(head, {...source, subscription:invalid}), 100));
  for (const name of ["lists.example/list?secret=private", "lists.example/list#private"]) {
    await assert.rejects(backup.decode(encode(head, {...source, name,
      subscription: {type:"https", url:"https://lists.example/list?key=private"}}), 100));
  }
});
