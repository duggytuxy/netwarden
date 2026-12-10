import assert from "node:assert/strict";
import { constants } from "node:fs";
import { mkdir, open, realpath, writeFile } from "node:fs/promises";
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

const maxPackageBytes = 32 * 1024 * 1024;
const maxHeaderBytes = 1024 * 1024;

async function readExactly(file, length, position) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const {bytesRead} = await file.read(bytes, offset, length - offset, position + offset);
    assert.ok(bytesRead, "Incomplete CRX3 file");
    offset += bytesRead;
  }
  return bytes;
}

export async function inspectPackage(file, snapshot) {
  const input = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await input.stat();
    assert.ok(stat.isFile() && stat.size >= 12 && stat.size <= maxPackageBytes, "Unexpected CRX3 file size or type");
    const prefix = await readExactly(input, 12, 0);
    assert.equal(prefix.subarray(0, 4).toString(), "Cr24");
    assert.equal(prefix.readUInt32LE(4), 3);
    const length = prefix.readUInt32LE(8);
    assert.ok(length <= maxHeaderBytes && length <= stat.size - 12, "Invalid CRX3 header length");
    const header = await readExactly(input, length, 12);
    const identifier = bytesField(bytesField(header, 10000), 1);
    assert.equal(identifier.length, 16);
    if (snapshot) {
      // The update provider must load precisely the bytes whose identity was inspected.
      const copy = await open(snapshot, "wx", 0o600);
      try {
        await copy.writeFile(prefix);
        await copy.writeFile(header);
        for (let offset = 12 + length; offset < stat.size;) {
          const chunk = await readExactly(input, Math.min(64 * 1024, stat.size - offset), offset);
          await copy.writeFile(chunk);
          offset += chunk.length;
        }
      } finally {
        await copy.close();
      }
    }
    return identifier.toString("hex").replace(/[0-9a-f]/g,
      digit => String.fromCharCode(97 + parseInt(digit, 16)));
  } finally {
    await input.close();
  }
}

export async function registerPackage(profile, file, version) {
  const crx = await realpath(file);
  const id = await inspectPackage(crx);
  // Linux Chromium reads this directory inside its own isolated user data dir.
  const providers = join(profile, "External Extensions");
  await mkdir(providers, { recursive: true });
  await writeFile(join(providers, id + ".json"), JSON.stringify({external_crx: crx, external_version: version}));
  return id;
}
