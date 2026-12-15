'use strict';

const { createStore } = require('../../src/store');

const FIXED_NOW = new Date('2026-03-02T00:30:00+08:00');

function makeStore(options = {}) {
  return createStore({ now: () => FIXED_NOW, latencyMs: 5, ...options });
}

function runConcurrent(tasks) {
  return Promise.all(tasks.map(task => task()));
}

function seedOrders(store, count, base = new Date('2026-03-01T12:00:00+08:00')) {
  for (let index = 0; index < count; index += 1) {
    store.addOrder({
      sku: 'SEED',
      qty: 1,
      items: [{ priceYuan: 1, qty: 1 }],
      discountPercent: 0,
      chargedCents: 100,
      displayAmount: '1.00',
      createdAt: new Date(base.getTime() - index * 60 * 1000),
    });
  }
}

module.exports = { FIXED_NOW, makeStore, runConcurrent, seedOrders };
