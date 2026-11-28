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

function applyDiscount(totalCents, percent) {
  const totalYuan = Number(totalCents) / 100;
  const discountedYuan = totalYuan * (1 - Number(percent) / 100);
  return Math.round(discountedYuan) * 100;
}

module.exports = { toCents, formatCents, orderTotalCents, applyDiscount };
