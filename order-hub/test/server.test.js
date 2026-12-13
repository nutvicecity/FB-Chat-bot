const test = require('node:test');
const { after } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/server');

const opened = [];
// ปิดเซิร์ฟเวอร์ทุกตัวหลังจบไฟล์ แม้เทสต์ล้มกลางทาง ไม่ให้ค้าง
after(() => opened.forEach((a) => { a.server.closeAllConnections(); a.server.close(); }));
function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-'));
  const sent = [];
  const app = createApp(Object.assign({
    dataDir: dir, host: '127.0.0.1', adminPassword: 'pw', lineSecret: 'sec', lineToken: 'tok',
    line: Object.assign({}, require('../src/line'), { reply: async (rt, t) => { sent.push(t); return true; }, getImage: async () => null }),
    parse: async ({ text, imageMeta, products }) => require('../src/core').parseMessage(text, products, imageMeta),
  }, opts));
  opened.push(app);
  return new Promise((r) => app.server.listen(0, '127.0.0.1', () => r({ app, sent, url: 'http://127.0.0.1:' + app.server.address().port, dir })));
}
const auth = { Authorization: 'Basic ' + Buffer.from('a:pw').toString('base64') };

test('แดชบอร์ดต้องใช้รหัสผ่าน', async () => {
  const { app, url } = await start();
  assert.equal((await fetch(url + '/admin')).status, 401);
  assert.equal((await fetch(url + '/admin', { headers: auth })).status, 200);
  const r = await fetch(url + '/api/call', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth), body: JSON.stringify({ method: 'getState' }) });
  const j = await r.json();
  assert.ok(j.state.orders.length > 5);
  const bad = await fetch(url + '/api/call', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth), body: JSON.stringify({ method: 'constructor' }) });
  assert.equal(bad.status, 400);
  app.server.close();
});

test('ลูกทีมส่งออเดอร์ผ่านลิงก์ส่วนตัว และเก็บลงดิสก์', async () => {
  const { app, url, dir } = await start();
  const mem = app.hub.state.members[0];
  assert.equal((await fetch(url + '/api/m/wrongtoken123')).status, 404);
  const r = await fetch(url + '/api/m/' + mem.token + '/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'ชื่อ ทดสอบ ระบบ\nโทร 0812223333\nที่อยู่ 1 ถ.สุขุมวิท แขวงคลองเตย เขตคลองเตย กทม 10110\nกันแดด 1' }) });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.match(j.reply, /รับออเดอร์ A\d{4}/);
  app.store.close();
  const saved = new (require('../src/sqlite-store'))(dir).state; // เปิดฐานข้อมูลจากดิสก์ใหม่
  assert.ok(saved.orders.some((o) => o.customerName === 'ทดสอบ ระบบ' && o.memberId === mem.id));
  app.server.close();
});

function lineReq(url, body, secret = 'sec') {
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  return fetch(url + '/line/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': sig }, body: raw });
}

test('LINE: ลายเซ็นผิดถูกปฏิเสธ ผูกรหัสแล้วส่งออเดอร์ได้', async () => {
  const { app, url, sent } = await start();
  assert.equal((await lineReq(url, { events: [] }, 'wrong')).status, 401);
  const ev = (id, text) => ({ type: 'message', replyToken: 'r' + id, source: { type: 'user', userId: 'Uabc' }, message: { id: String(id), type: 'text', text } });
  await lineReq(url, { events: [ev(1, 'รหัส T02')] });
  await new Promise((r) => setTimeout(r, 30));
  assert.match(sent[0], /T02/);
  await lineReq(url, { events: [ev(2, 'สมใจ ดีดี 0899990000 9 ถ.นิมมานเหมินท์ ต.สุเทพ อ.เมือง จ.เชียงใหม่ 50200 โลชั่น 1 เก็บปลายทาง')] });
  await lineReq(url, { events: [ev(2, 'สมใจ ดีดี 0899990000 9 ถ.นิมมานเหมินท์ ต.สุเทพ อ.เมือง จ.เชียงใหม่ 50200 โลชั่น 1 เก็บปลายทาง')] });
  await new Promise((r) => setTimeout(r, 30));
  const os_ = app.hub.state.orders.filter((o) => o.customerName === 'สมใจ ดีดี');
  assert.equal(os_.length, 1); // LINE ส่งซ้ำ ไม่สร้างซ้ำ
  assert.equal(os_[0].memberId, app.hub.member('T02').id);
  assert.equal(os_[0].status, 'paid');
  app.server.close();
});

test('ถ้า AI พัง ข้อความยังถูกเก็บและอ่านด้วยกติกา', async () => {
  const { app, url } = await start({ parse: async () => { throw new Error('boom'); } });
  const mem = app.hub.state.members[1];
  const r = await fetch(url + '/api/m/' + mem.token + '/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'ชื่อ ก ข\nโทร 0812223334\nที่อยู่ 1 ถ.สุขุมวิท แขวงคลองเตย เขตคลองเตย กทม 10110\nสบู่ 2' }) });
  assert.equal(r.status, 200);
  assert.ok(app.hub.state.orders.some((o) => o.phone === '0812223334'));
  app.server.close();
});

// ---------- รูป ----------
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

test('รูปจากเว็บลูกทีม: เก็บลงดิสก์ ตรวจชนิดจากไบต์ ไม่รับไฟล์ที่ไม่ใช่รูป', async () => {
  const { app, url, dir } = await start();
  const mem = app.hub.state.members[0];
  const post = (b) => fetch(url + '/api/m/' + mem.token + '/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  const bad = await post({ text: '', image: { base64: Buffer.from('<script>alert(1)</script>').toString('base64') } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /JPG, PNG/);
  const big = await post({ text: '', image: { base64: Buffer.concat([PNG, Buffer.alloc(5.1 * 1024 * 1024)]).toString('base64') } });
  assert.equal(big.status, 400);
  const ok = await post({ text: '', imageKind: 'chat', image: { base64: PNG.toString('base64') } });
  assert.equal(ok.status, 200);
  const m = app.hub.state.messages.at(-1);
  assert.equal(m.image.kind, 'chat');
  assert.equal(m.image.mediaType, 'image/png');
  assert.ok(fs.existsSync(path.join(dir, 'images', m.image.file)));
  assert.ok(m.problems.length); // ไม่มีตัวอ่านรูป: รอให้คนดู ไม่เดาเอง
  // แอดมินดูรูปได้ ต้องล็อกอิน
  assert.equal((await fetch(url + '/api/image/' + m.id)).status, 401);
  const r = await fetch(url + '/api/image/' + m.id, { headers: auth });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
  assert.equal((await fetch(url + '/api/image/M9999', { headers: auth })).status, 404);
});

test('สลิปที่อ่านยอดไม่ได้ ห้ามตัดเป็น "ชำระแล้ว" เอง และต้องรอคนยืนยัน', async () => {
  const { app, url } = await start();
  const mem = app.hub.state.members[2];
  const post = (b) => fetch(url + '/api/m/' + mem.token + '/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  const o = await (await post({ text: 'ชื่อ ทดสอบ สลิป\nโทร 0877776666\nที่อยู่ 5 ถ.สุขุมวิท แขวงคลองเตย เขตคลองเตย กทม 10110\nกันแดด 1\nโอน' })).json();
  const id = o.orders[0];
  assert.equal(app.hub.order(id).status, 'awaiting_payment');
  await post({ text: '', imageKind: 'slip', image: { base64: PNG.toString('base64') } });
  const ord = app.hub.order(id);
  assert.equal(ord.status, 'awaiting_payment'); // ยังไม่ paid
  assert.ok(ord.flags.some((f) => f.startsWith('สลิปยังไม่ได้อ่านยอด')));
  assert.ok(app.hub.reviewQueue().orders.some((x) => x.id === id));
  // คนดูรูปแล้วกดยืนยันว่าชำระแล้ว: ธงหาย
  const r = await fetch(url + '/api/call', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth), body: JSON.stringify({ method: 'setStatus', args: [id, 'paid'] }) });
  assert.equal(r.status, 200);
  assert.ok(!app.hub.order(id).flags.some((f) => f.startsWith('สลิปยังไม่ได้อ่านยอด')));
});

test('รูปผ่านตัวอ่านรูป (VISION): แยกสลิปกับแคปแชต จับคู่ยอดจริง', async () => {
  const parse = async ({ image }) => ({ kind: 'slip', orders: [], slip: { isSlip: true, amount: 590 }, parser: 'ai', gotImage: !!image });
  const { app, url } = await start({ parse });
  const mem = app.hub.state.members[3];
  const m0 = app.hub.state.messages.length;
  const r = await fetch(url + '/api/m/' + mem.token + '/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '', image: { base64: PNG.toString('base64') } }) });
  assert.equal(r.status, 200);
  const m = app.hub.state.messages.at(-1);
  assert.equal(app.hub.state.messages.length, m0 + 1);
  assert.equal(m.image.kind, 'slip');
  assert.equal(m.image.guessed, false);
  assert.equal(m.image.amount, 590);
});

test('LINE: รูปที่ส่งมาถูกเก็บ ตรวจชนิดจากไบต์ และไม่ตัดเป็นชำระแล้วเองถ้าอ่านยอดไม่ได้', async () => {
  const { app, url, sent } = await start({
    line: Object.assign({}, require('../src/line'), { reply: async (rt, t) => { return true; }, getImage: async () => ({ mediaType: 'image/jpeg', base64: PNG.toString('base64') }) }),
  });
  const crypto = require('crypto');
  const send = (body) => { const raw = JSON.stringify(body); return fetch(url + '/line/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': crypto.createHmac('sha256', 'sec').update(raw).digest('base64') }, body: raw }); };
  await send({ events: [{ type: 'message', replyToken: 'r', source: { type: 'user', userId: 'Uimg' }, message: { id: '77', type: 'image' } }] });
  await new Promise((r) => setTimeout(r, 60));
  const m = app.hub.state.messages.at(-1);
  assert.equal(m.externalId, 'line:77');
  assert.equal(m.image.mediaType, 'image/png'); // ไม่เชื่อ header ที่บอกว่า jpeg
  assert.ok(m.image.file);
  assert.ok(m.problems.length);
  assert.equal(sent.length, 0);
});
