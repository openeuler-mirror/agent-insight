'use strict';

async function reserve(store, sku, quantity) {
  const current = await store.readStockForUpdate(sku);
  if (current < quantity) {
    return { ok: false, reason: 'OUT_OF_STOCK', remaining: current };
  }
  // 基于本次读到的快照写回，读取与写入之间没有互斥。
  await store.writeStock(sku, store.getStock(sku) - quantity);
  return { ok: true, remaining: store.getStock(sku) };
}

module.exports = { reserve };
