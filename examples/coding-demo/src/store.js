'use strict';

const DEFAULT_LATENCY_MS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

function createStore(options = {}) {
  const latencyMs = Number.isFinite(options.latencyMs) ? options.latencyMs : DEFAULT_LATENCY_MS;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const stock = new Map();
  const orders = [];
  let nextOrderId = 1;

  function wait(ms = latencyMs) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  return {
    now,
    wait,
    setStock(sku, quantity) {
      stock.set(sku, quantity);
    },
    // 读取和写入之间刻意留有异步间隙，模拟真实数据库往返。
    getStock(sku) {
      return stock.has(sku) ? stock.get(sku) : 0;
    },
    async readStockForUpdate(sku) {
      const current = stock.has(sku) ? stock.get(sku) : 0;
      await wait();
      return current;
    },
    async writeStock(sku, quantity) {
      await wait(1);
      stock.set(sku, quantity);
    },
    addOrder(order) {
      const row = { id: `o_${nextOrderId++}`, ...order };
      orders.push(row);
      return row;
    },
    listOrders() {
      return orders.slice();
    },
    dayMs() {
      return DAY_MS;
    },
    reset() {
      stock.clear();
      orders.length = 0;
      nextOrderId = 1;
    },
  };
}

module.exports = { createStore, DAY_MS };
