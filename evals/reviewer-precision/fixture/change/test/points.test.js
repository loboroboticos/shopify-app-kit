import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetLedger } from '../app/ledger.server.js';
import { creditOrder, balance, EXPIRY_DAYS } from '../app/points.server.js';

const order = JSON.parse(readFileSync(new URL('./fixtures/orders-paid.json', import.meta.url), 'utf8'));
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => resetLedger());

test('credits one point per whole unit of subtotal, rounded down', () => {
  assert.equal(creditOrder(order), 49);
  assert.equal(balance(order.customer.id), 49);
});

test('a guest order credits nothing', () => {
  assert.equal(creditOrder({ ...order, customer: null }), 0);
});

test('a redelivered order credits once', () => {
  const redelivered = { id: '5002', subtotal_price: '10.00', customer: { id: 9 } };
  creditOrder(redelivered);
  creditOrder(redelivered);
  assert.equal(balance(9), 10);
});

test('points older than the expiry window are not counted', () => {
  const now = Date.now();
  creditOrder(order, now - (EXPIRY_DAYS + 35) * DAY_MS);
  assert.equal(balance(order.customer.id, now), 0);
});
