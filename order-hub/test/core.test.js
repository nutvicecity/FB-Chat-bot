const test = require('node:test');
const assert = require('node:assert');
const H = require('../src/core');
const seed = require('../data/seed.json');
const P = seed.products;

test('อ่านออเดอร์หลายบรรทัดครบทุกช่อง', () => {
  const r = H.parseMessage('ชื่อ: วิภา ศรีสุข\nโทร 089-555-0142\nที่อยู่ 12/7 หมู่ 4 ต.หนองปรือ อ.บางละมุง จ.ชลบุรี 20150\nเซรั่มหน้าใส x2\nกันแดด 1\nโอนแล้ว', P);
  assert.equal(r.orders.length, 1);
  const o = r.orders[0];
  assert.equal(o.customerName, 'วิภา ศรีสุข');
  assert.equal(o.phone, '0895550142');
  assert.equal(o.postcode, '20150');
  assert.deepEqual(o.items.map((i) => [i.productId, i.qty]), [['P01', 2], ['P02', 1]]);
  assert.equal(o.payment, 'transfer');
  assert.deepEqual(o.missing, []);
});

test('ข้อความบรรทัดเดียว ไม่เอาเลขรหัสไปรษณีย์ไปเป็นจำนวนสินค้า', () => {
  const o = H.parseMessage('คุณมาลี ทองดี 0812340021 55 ซ.ลาดพร้าว 71 แขวงลาดพร้าว เขตลาดพร้าว กทม 10230 สบู่ขมิ้น 5 ก้อน เก็บปลายทาง', P).orders[0];
  assert.equal(o.customerName, 'มาลี ทองดี');
  assert.equal(o.postcode, '10230');
  assert.match(o.address, /10230$/);
  assert.deepEqual(o.items.map((i) => [i.productId, i.qty]), [['P03', 5]]);
  assert.equal(o.payment, 'cod');
});

test('เลขไทยและเบอร์ที่มีขีด', () => {
  const o = H.parseMessage('ชื่อ: นภัสสร\nโทร: ๐๘๑-๙๙๙-๒๓๔๕\nที่อยู่ 45/9 ถ.พระราม 3 แขวงบางโพงพาง เขตยานนาวา กทม ๑๐๑๒๐\nเซรั่ม 1', P).orders[0];
  assert.equal(o.phone, '0819992345');
  assert.equal(o.postcode, '10120');
});

test('แยกสองออเดอร์ที่คั่นด้วยเส้น', () => {
  const r = H.parseMessage('ชื่อ ก\nโทร 0811112222\nที่อยู่ 8 ซ.รามอินทรา 5 เขตบางเขน กทม 10220\nโลชั่น 2\n-----\nชื่อ ข\nโทร 0933334444\nที่อยู่ 60 ต.ในเมือง อ.เมือง จ.ราชบุรี 70000\nเซ็ตหน้าใส 1', P);
  assert.equal(r.orders.length, 2);
  assert.equal(r.orders[1].items[0].productId, 'P07');
});

test('สินค้าที่ไม่รู้จักทำให้ต้องตรวจ ไม่เดา', () => {
  const o = H.parseMessage('ชื่อ ก\nโทร 0856662211\nที่อยู่ 77 ถ.ราชดำเนิน ต.ในเมือง อ.เมือง จ.นครศรีธรรมราช 80000\nลิป 2 แท่ง\nกันแดด 1', P).orders[0];
  assert.deepEqual(o.unknownItems, ['ลิป 2 แท่ง']);
  assert.ok(o.missing.some((m) => m.includes('ไม่รู้จัก')));
});

test('ข้อความขอแก้ไม่กลายเป็นออเดอร์ปลอม', () => {
  const r = H.parseMessage('ขอเพิ่มกันแดดอีก 1 ให้ลูกค้าคุณนภัสสรนะคะ', P);
  assert.equal(r.orders.length, 0);
  assert.equal(r.kind, 'other');
});

function hubFromSeed() { return new H.Hub(H.fromSeed(seed, Date.parse('2026-12-12T08:00:00Z'))); }

test('ข้อมูลตัวอย่าง: ทุกข้อความมีที่ไป และสลิปจับคู่ถูก', () => {
  const hub = hubFromSeed();
  const s = hub.state;
  assert.equal(s.messages.length, seed.messages.length);
  assert.ok(s.messages.every((m) => m.orderIds.length || m.slipFor || m.problems.length));
  const a6 = s.orders.find((o) => o.customerName === 'นภัสสร ใจงาม');
  assert.equal(a6.status, 'paid');
  assert.equal(a6.payment.amount, a6.total);
  const edit = s.messages.find((m) => m.text.startsWith('ขอเพิ่มกันแดด'));
  assert.equal(edit.relatedOrderId, a6.id);
});

test('ออเดอร์ซ้ำถูกพักไว้ ยืนยันแล้วไปต่อได้', () => {
  const hub = hubFromSeed();
  const dup = hub.state.orders.find((o) => o.duplicateOf);
  assert.ok(dup);
  assert.equal(dup.status, 'incomplete');
  assert.throws(() => hub.setStatus(dup.id, 'packed'));
  hub.updateOrder(dup.id, { clearFlags: true, confirm: true });
  assert.equal(hub.order(dup.id).status, 'paid'); // เก็บปลายทาง
});

test('แก้สินค้าแล้วยอดสลิปที่เคยไม่ตรงกลับมาตรง', () => {
  const hub = hubFromSeed();
  const o = hub.state.orders.find((x) => x.customerName === 'กมลชนก ดีมาก');
  assert.ok(o.payment.mismatch);
  hub.updateOrder(o.id, { items: [{ productId: 'P02', qty: 1 }, { productId: 'P06', qty: 2 }], confirm: true });
  assert.equal(o.payment.mismatch, false);
  assert.equal(o.status, 'paid');
  assert.ok(o.history.length >= 3);
});

test('งานค้างเกินเวลาและรายการแพ็ก', () => {
  const now = Date.parse('2026-12-12T08:00:00Z');
  const hub = hubFromSeed();
  const od = hub.overdue(now);
  assert.ok(od.some((x) => x.status === 'awaiting_payment'));
  assert.ok(od.some((x) => x.status === 'paid'));
  const pack = hub.packList();
  assert.ok(pack.orders.every((o) => o.status === 'paid'));
});

test('รับข้อความซ้ำจากช่องทางเดิม (externalId) ไม่สร้างซ้ำ', () => {
  const hub = new H.Hub(H.emptyState({ products: P, members: [{ id: 'U001', code: 'T01', name: 'ก' }] }));
  const a = hub.receive({ member: 'T01', text: 'x', externalId: 'line:1' });
  const b = hub.receive({ member: 'T01', text: 'x', externalId: 'line:1' });
  assert.equal(a.id, b.id);
  assert.equal(hub.state.messages.length, 1);
});
