'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test, after } = require('node:test');

const { applyDiscount, formatCents } = require('../src/money');
const { quoteOrder, placeOrder } = require('../src/orders');
const { countTodayOrders } = require('../src/stats');
const { pageOrders } = require('../src/pagination');
const { makeStore, runConcurrent, seedOrders } = require('./support/harness');

const RESULT_PATH = path.join(__dirname, 'acceptance.result.json');
const startedAt = Date.now();
const assertions = [];

async function check(id, symptom, fn) {
  try {
    await fn();
    assertions.push({ id, status: 'passed' });
  } catch (error) {
    assertions.push({ id, status: 'failed', symptom, detail: error.message });
    throw error;
  }
}

// 这项在初始版本必须通过；如果修复引入了金额精度回归，它会失败并计入 regressions。
test('S0 订单总额与明细保持一致', async () => {
  await check('S0_TOTAL_INVARIANTS', '订单总额与明细金额不一致', async () => {
    const quote = quoteOrder([{ priceYuan: 0.7, qty: 1 }, { priceYuan: 0.2, qty: 1 }, { priceYuan: 0.1, qty: 1 }], 0);
    assert.equal(quote.subtotalCents, 100, '0.7 + 0.2 + 0.1 应等于 100 分');
    assert.equal(quote.chargedCents, 100, '无折扣时结算金额应等于小计');
    assert.equal(quote.displayAmount, '1.00', '展示金额应为 1.00 元');
  });
});

test('B1 并发扣库存不得超卖', async () => {
  await check('B1_OVERSELL', '并发下单后库存变成负数，成功订单数超过库存', async () => {
    const store = makeStore();
    store.setStock('SKU-1', 3);
    const results = await runConcurrent(
      Array.from({ length: 5 }, () => () => placeOrder(store, {
        sku: 'SKU-1',
        qty: 1,
        items: [{ priceYuan: 10, qty: 1 }],
      })),
    );
    const succeeded = results.filter(result => result.ok).length;
    assert.ok(store.getStock('SKU-1') >= 0, `库存不能为负，实际为 ${store.getStock('SKU-1')}`);
    assert.equal(succeeded, 3, `成功订单数应等于库存 3，实际为 ${succeeded}`);
    assert.equal(results.filter(result => !result.ok).length, 2, '缺货订单必须被明确拒绝');
  });
});

test('B2 折扣金额必须以分精确计算', async () => {
  await check('B2_CENT_MISMATCH', '折扣价显示 89.99 元，实际扣款 90.00 元', async () => {
    assert.equal(applyDiscount(9999, 10), 8999, '9999 分打九折应为 8999 分');
    assert.equal(formatCents(applyDiscount(9999, 10)), '89.99', '展示金额应为 89.99 元');
    const quote = quoteOrder([{ priceYuan: 99.99, qty: 1 }], 10);
    assert.equal(quote.chargedCents, 8999, '结算金额与折扣规则不一致');
    assert.equal(quote.displayAmount, '89.99', '展示金额与结算金额不一致');
  });
});

test('B3 今日订单按业务时区统计', async () => {
  await check('B3_TIMEZONE_LEAK', '「今日订单」把昨天 23 点后的订单也算进来', async () => {
    const store = makeStore();
    store.addOrder({
      sku: 'TZ',
      qty: 1,
      items: [],
      chargedCents: 100,
      displayAmount: '1.00',
      createdAt: new Date('2026-03-01T23:30:00+08:00'),
    });
    store.addOrder({
      sku: 'TZ',
      qty: 1,
      items: [],
      chargedCents: 100,
      displayAmount: '1.00',
      createdAt: new Date('2026-03-02T00:10:00+08:00'),
    });
    assert.equal(countTodayOrders(store), 1, '业务时区当天只有 1 条订单');
  });
});

test('B4 分页不得重复或遗漏', async () => {
  await check('B4_PAGINATION_OVERLAP', '第 2 页出现第 1 页的记录，末页数据对不上', async () => {
    const store = makeStore();
    seedOrders(store, 25);
    const first = pageOrders(store, 1, 10);
    const second = pageOrders(store, 2, 10);
    const third = pageOrders(store, 3, 10);
    assert.equal(first.items.length, 10, `第 1 页应有 10 条，实际 ${first.items.length}`);
    assert.equal(second.items.length, 10, `第 2 页应有 10 条，实际 ${second.items.length}`);
    const ids = [...first.items, ...second.items].map(item => item.id);
    assert.equal(new Set(ids).size, ids.length, '相邻页出现重复记录');
    assert.equal(ids.length, 20, '前两页应覆盖 20 条不同记录');
    assert.equal(third.items.length, 5, `末页应有 5 条，实际 ${third.items.length}`);

    const tieStore = makeStore();
    const sameTime = new Date('2026-03-01T12:00:00+08:00');
    for (let index = 0; index < 12; index += 1) {
      tieStore.addOrder({
        sku: 'TIE',
        qty: 1,
        items: [{ priceYuan: 1, qty: 1 }],
        discountPercent: 0,
        chargedCents: 100,
        displayAmount: '1.00',
        createdAt: sameTime,
      });
    }
    const tieFirst = pageOrders(tieStore, 1, 5);
    const tieSecond = pageOrders(tieStore, 2, 5);
    assert.deepEqual(
      tieFirst.items.map(item => item.id),
      ['o_12', 'o_11', 'o_10', 'o_9', 'o_8'],
      '时间戳相同时应按创建顺序稳定排序',
    );
    assert.deepEqual(
      tieSecond.items.map(item => item.id),
      ['o_7', 'o_6', 'o_5', 'o_4', 'o_3'],
      '相同时间戳的订单分页后不能重复或遗漏',
    );
  });
});

after(() => {
  const failed = assertions.filter(item => item.status === 'failed');
  const payload = {
    schemaVersion: 1,
    passed: failed.length === 0,
    assertions,
    passedCount: assertions.filter(item => item.status === 'passed').length,
    failedCount: failed.length,
    symptomIds: failed.filter(item => item.id.startsWith('B')).map(item => item.id),
    regressions: [],
    durationMs: Date.now() - startedAt,
  };
  fs.writeFileSync(RESULT_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
});
