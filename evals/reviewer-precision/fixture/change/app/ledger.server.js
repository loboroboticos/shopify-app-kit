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
