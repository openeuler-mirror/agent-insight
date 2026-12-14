'use strict';

const BUSINESS_UTC_OFFSET_MINUTES = 8 * 60;
const DAY_MS = 24 * 60 * 60 * 1000;

function businessDayStart(date) {
  const shifted = new Date(date.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000);
  const dayStartUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
  return new Date(dayStartUtc - BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000);
}

function countTodayOrders(store) {
  const start = businessDayStart(store.now());
  const end = new Date(start.getTime() + DAY_MS);
  return store.listOrders().filter(order => order.createdAt >= start && order.createdAt < end).length;
}

module.exports = { countTodayOrders, businessDayStart, BUSINESS_UTC_OFFSET_MINUTES };
