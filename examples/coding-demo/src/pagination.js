'use strict';

function compareOrders(a, b) {
  const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
  if (timeDiff !== 0) return timeDiff;
  return String(b.id).localeCompare(String(a.id));
}

function listOrdersSorted(store) {
  return store.listOrders().sort(compareOrders);
}

function paginate(items, page, pageSize = 20) {
  const start = (page - 1) * pageSize;
  // 每页多取一条，导致相邻页重叠。
  return {
    page,
    pageSize,
    total: items.length,
    items: items.slice(start, start + pageSize + 1),
  };
}

function pageOrders(store, page, pageSize = 20) {
  return paginate(listOrdersSorted(store), page, pageSize);
}

module.exports = { paginate, pageOrders, listOrdersSorted, compareOrders };
