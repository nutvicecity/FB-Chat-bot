const test = require('node:test');
const assert = require('node:assert');
const { toParsed } = require('../src/ai');
const P = require('../data/seed.json').products;

test('ผลจาก AI ถูกตรวจซ้ำ: รหัสสินค้าแปลก ๆ ไม่ถูกยอมรับ', () => {
  const r = toParsed({ kind: 'order', slip: { isSlip: false, amount: null }, orders: [{ customerName: 'ก ข', phone: '081-222-3333', address: '1 ถ.สุขุมวิท แขวงคลองเตย เขตคลองเตย กทม 10110', postcode: '', items: [{ productId: 'P01', qty: 2 }, { productId: 'P99', qty: 1 }], unknownItems: [], payment: 'transfer', note: '' }] }, P);
  const o = r.orders[0];
  assert.equal(o.phone, '0812223333');
  assert.equal(o.postcode, '10110');
  assert.deepEqual(o.items, [{ productId: 'P01', qty: 2 }]);
  assert.deepEqual(o.unknownItems, ['P99']);
  assert.ok(o.missing.length);
  assert.equal(r.parser, 'claude');
});
