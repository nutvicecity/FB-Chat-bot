const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { handle } = require('../src/bot');
const { verifySignature } = require('../src/messenger');

const products = [{ id: 'p1', name: 'เสื้อ', price: 250 }, { id: 'p2', name: 'หมวก', price: 190 }];
let session = { step: 'idle', cart: [] };
const say = (input) => { const r = handle({ session, products, input }); session = r.session; return r; };

test('full order flow', () => {
  say({ text: 'สวัสดี' });
  assert.equal(session.step, 'browsing');
  say({ text: '1' });
  assert.equal(session.step, 'ask_qty');
  assert.match(say({ text: 'abc' }).replies[0].text, /ตัวเลข/);
  say({ payload: 'QTY:2' });
  say({ payload: 'ADD:p2' }); say({ text: '1' });
  assert.equal(session.cart.length, 2);
  say({ payload: 'CHECKOUT' });
  say({ text: 'สมชาย ใจดี' });
  assert.match(say({ text: '123' }).replies[0].text, /ไม่ถูกต้อง/);
  say({ text: '081-234-5678' });
  say({ text: '99/1 ถ.สุขุมวิท กรุงเทพ 10110' });
  assert.equal(session.step, 'confirm');
  const r = say({ payload: 'CONFIRM' });
  assert.equal(r.order.total, 690);
  assert.equal(r.order.customer.phone, '0812345678');
  assert.deepEqual(session.cart, []);
});

test('cancel clears cart', () => {
  say({ payload: 'ADD:p1' }); say({ text: '1' });
  say({ text: 'ยกเลิก' });
  assert.deepEqual(session.cart, []);
});

test('signature verification', () => {
  const body = Buffer.from('{"a":1}');
  const sig = 'sha256=' + crypto.createHmac('sha256', 's').update(body).digest('hex');
  assert.ok(verifySignature(body, sig, 's'));
  assert.ok(!verifySignature(body, sig, 'x'));
  assert.ok(!verifySignature(body, undefined, 's'));
});

test('names starting with "hi" are not treated as commands', () => {
  session = { step: 'ask_name', cart: [{ id: 'p1', name: 'เสื้อ', price: 250, qty: 1 }], customer: {} };
  say({ text: 'Hiroshi Tanaka' });
  assert.equal(session.step, 'ask_phone');
});
