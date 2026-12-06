import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addEntry, entriesFor, resetLedger } from '../app/ledger.server.js';

test('entries are stored and read back per customer', () => {
  resetLedger();
  addEntry({ customerId: 7, orderId: 1, points: 3, earnedAt: 0, expiresAt: 1 });
  assert.equal(entriesFor(7).length, 1);
  assert.equal(entriesFor('7')[0].orderId, '1');
});
