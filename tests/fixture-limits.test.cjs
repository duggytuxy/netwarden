"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("fixture receipts retain their budget and flag incomplete evidence", async () => {
  const {recordReceipt, checkReceipts} = await import("./helpers/fixture-receipts.mjs");
  const sample = [];
  for (let i = 0; i < 4096; i++) recordReceipt(sample, i);
  checkReceipts(sample);
  recordReceipt(sample, "another sample");
  assert.equal(sample.length, 4096);
  assert.throws(() => checkReceipts(sample), /budget/);
});

test("optional publisher fixtures read regular files under the parser byte budget", async t => {
  const {presetFixtures} = await import("./helpers/preset-filtering.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "netwarden-preset-budget-"));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const samples = await presetFixtures();
  for (const {id,text} of samples) await fs.writeFile(path.join(directory, id + ".txt"), text);
  assert.deepEqual(await presetFixtures(directory), samples);
  const target = path.join(directory, samples[0].id + ".txt");
  if (process.platform !== "win32") {
    const saved = target + ".saved";
    await fs.rename(target, saved);
    await fs.symlink(saved, target);
    await assert.rejects(presetFixtures(directory), /regular publisher snapshot/);
    await fs.unlink(target);
    await fs.rename(saved, target);
  }
  await fs.truncate(target, NetwardenListParser.maxBytes + 1);
  await assert.rejects(presetFixtures(directory), /bounded regular publisher snapshot/);
});
