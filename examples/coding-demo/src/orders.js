'use strict';

const { reserve } = require('./inventory');
const { applyDiscount, orderTotalCents, formatCents } = require('./money');

function quoteOrder(items, discountPercent = 0) {
  const subtotalCents = orderTotalCents(items);
  const chargedCents = applyDiscount(subtotalCents, discountPercent);
  return {
    subtotalCents,
    chargedCents,
    displayAmount: formatCents(chargedCents),
  };
}

async function placeOrder(store, input) {
  const reserved = await reserve(store, input.sku, input.qty);
  if (!reserved.ok) {
    return { ok: false, reason: reserved.reason, remaining: reserved.remaining };
  }
  const quote = quoteOrder(input.items, input.discountPercent);
  const order = store.addOrder({
    sku: input.sku,
    qty: input.qty,
    items: input.items,
    discountPercent: input.discountPercent || 0,
    chargedCents: quote.chargedCents,
    displayAmount: quote.displayAmount,
    createdAt: store.now(),
  });
  return { ok: true, order, quote, remaining: reserved.remaining };
}

module.exports = { quoteOrder, placeOrder };
