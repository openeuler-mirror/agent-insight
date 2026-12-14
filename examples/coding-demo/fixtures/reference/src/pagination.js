'use strict';

function orderOrdinal(id) {
  const match = /^o_(\d+)$/.exec(String(id));
  return match ? Number(match[1]) : null;
}

function compareOrders(a, b) {
  const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
  if (timeDiff !== 0) return timeDiff;
  const left = orderOrdinal(a.id);
  const right = orderOrdinal(b.id);
  if (left !== null && right !== null && left !== right) return right - left;
  return String(b.id).localeCompare(String(a.id));
}

function listOrdersSorted(store) {
  return store.listOrders().sort(compareOrders);
}

function paginate(items, page, pageSize = 20) {
  const start = (page - 1) * pageSize;
  return {
    page,
    pageSize,
    total: items.length,
    items: items.slice(start, start + pageSize),
  };
}

function pageOrders(store, page, pageSize = 20) {
  return paginate(listOrdersSorted(store), page, pageSize);
}

module.exports = { paginate, pageOrders, listOrdersSorted, compareOrders };
