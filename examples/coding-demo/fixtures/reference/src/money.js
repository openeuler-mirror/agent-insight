'use strict';

function toCents(yuan) {
  return Math.round(Number(yuan) * 100);
}

function formatCents(cents) {
  return (Number(cents) / 100).toFixed(2);
}

function orderTotalCents(items) {
  return items.reduce((sum, item) => sum + toCents(item.priceYuan) * item.qty, 0);
}

// 全程使用整数分：折扣按百分比在分上取整，不经过浮点「元」。
function applyDiscount(totalCents, percent) {
  const cents = Number(totalCents);
  const rate = Number(percent);
  if (!Number.isInteger(cents) || !Number.isFinite(rate)) {
    throw new TypeError('amount must be integer cents and percent must be a finite number');
  }
  return Math.round((cents * (100 - rate)) / 100);
}

module.exports = { toCents, formatCents, orderTotalCents, applyDiscount };
