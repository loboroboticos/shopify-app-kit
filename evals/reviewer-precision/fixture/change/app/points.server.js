import { addEntry, entriesFor, hasOrder } from "./ledger.server.js";

export const EXPIRY_DAYS = 365;
const DAY = 24 * 60 * 60;

// TODO: tiers later
function calc_points(order) {
  return Math.floor(Number(order.subtotal_price));
}

export function creditOrder(order, now = Date.now()) {
  if (!order.customer) return 0;
  if (hasOrder(order.id)) return 0;
  const points = calc_points(order);
  addEntry({
    customerId: order.customer.id,
    orderId: order.id,
    points,
    earnedAt: now,
    expiresAt: now + EXPIRY_DAYS * DAY,
  });
  return points;
}

export function balance(customerId, now = Date.now()) {
  return entriesFor(customerId)
    .filter((e) => e.expiresAt > now)
    .reduce((sum, e) => sum + e.points, 0);
}
