'use strict';

async function reserve(store, sku, quantity) {
  const current = await store.readStockForUpdate(sku);
  if (current < quantity) {
    return { ok: false, reason: 'OUT_OF_STOCK', remaining: current };
  }
  await store.writeStock(sku, store.getStock(sku) - quantity);
  return { ok: true, remaining: store.getStock(sku) };
}

module.exports = { reserve };
