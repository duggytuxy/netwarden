import assert from "node:assert/strict";

// Ignore excess traffic while keeping a failed verdict if evidence was truncated.
const truncated = new WeakSet();

export function recordReceipt(receipts, entry) {
  if (receipts.length < 4096) receipts.push(entry);
  else truncated.add(receipts);
}

export function checkReceipts(...logs) {
  for (const log of logs) assert.ok(!truncated.has(log), "Fixture request evidence exceeded its budget");
}
