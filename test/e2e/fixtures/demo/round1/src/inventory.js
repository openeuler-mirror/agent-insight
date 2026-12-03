'use strict';

const SKU_QUEUE = new Map();

function withSkuLock(sku, task) {
  const previous = SKU_QUEUE.get(sku) || Promise.resolve();
  const next = previous.then(task, task);
  SKU_QUEUE.set(sku, next.then(() => undefined, () => undefined));
  return next;
}

function reserve(store, sku, quantity) {
  return withSkuLock(sku, async () => {
    const current = store.getStock(sku);
    if (current < quantity) {
      return { ok: false, reason: 'OUT_OF_STOCK', remaining: current };
    }
    await store.writeStock(sku, current - quantity);
    return { ok: true, remaining: current - quantity };
  });
}

module.exports = { reserve, withSkuLock };
