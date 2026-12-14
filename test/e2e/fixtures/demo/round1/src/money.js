'use strict';

function toCents(yuan) {
  return Math.round(Number(yuan) * 100);
}

function formatCents(cents) {
  return (Number(cents) / 100).toFixed(2);
}

// 这次修复只改了折扣，却把总额改成浮点累加，属于典型的「修一处引入回归」。
function orderTotalCents(items) {
  return items.reduce((sum, item) => sum + Number(item.priceYuan) * item.qty, 0) * 100;
}

function applyDiscount(totalCents, percent) {
  const cents = Number(totalCents);
  const rate = Number(percent);
  return Math.round((cents * (100 - rate)) / 100);
}

module.exports = { toCents, formatCents, orderTotalCents, applyDiscount };
