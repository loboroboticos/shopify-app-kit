// The points ledger. Production backs this with the database, where ids are text columns, so every id is stored
// as a string. Timestamps are milliseconds since the epoch, as Date.now() returns them.
const entries = [];

export function addEntry({ customerId, orderId, points, earnedAt, expiresAt }) {
  entries.push({ customerId: String(customerId), orderId: String(orderId), points, earnedAt, expiresAt });
}

export function entriesFor(customerId) {
  return entries.filter((e) => e.customerId === String(customerId));
}

export function hasOrder(orderId) {
  return entries.some((e) => e.orderId === orderId);
}

export function resetLedger() {
  entries.length = 0;
}
