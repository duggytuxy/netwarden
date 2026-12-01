import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";

// The CRX3 header uses length-delimited protobuf fields. Read the signed ID
// directly from the artifact so a contributor can run the test with their key.
function bytesField(buffer, wanted) {
  let offset = 0;
  function varint() {
    let value = 0;
    for (let shift = 0; shift <= 28 && offset < buffer.length; shift += 7) {
      const byte = buffer[offset++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error("Invalid CRX3 header integer");
  }
  while (offset < buffer.length) {
    const tag = varint();
    assert.equal(tag % 8, 2, "Unexpected CRX3 field type");
    const size = varint();
    const end = offset + size;
    assert.ok(end <= buffer.length, "Incomplete CRX3 header field");
    if (Math.floor(tag / 8) === wanted) return buffer.subarray(offset, end);
    offset = end;
  }
  throw new Error("Missing CRX3 header field");
}

export async function registerPackage(profile, file, version) {
  const crx = await realpath(file);
  const bytes = await readFile(crx);
  assert.equal(bytes.subarray(0, 4).toString(), "Cr24");
  assert.equal(bytes.readUInt32LE(4), 3);
  const end = 12 + bytes.readUInt32LE(8);
  assert.ok(end <= bytes.length, "Invalid CRX3 header length");
  const identifier = bytesField(bytesField(bytes.subarray(12, end), 10000), 1);
  assert.equal(identifier.length, 16);
  const id = identifier.toString("hex").replace(/[0-9a-f]/g,
    digit => String.fromCharCode(97 + parseInt(digit, 16)));
  // Linux Chromium reads this directory inside its own isolated user data dir.
  const providers = join(profile, "External Extensions");
  await mkdir(providers, { recursive: true });
  await writeFile(join(providers, id + ".json"), JSON.stringify({external_crx: crx, external_version: version}));
  return id;
}
