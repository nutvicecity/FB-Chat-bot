const test = require('node:test');
const { after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { Auth, checkPassword } = require('../src/auth');
const { createApp } = require('../src/server');

const opened = [];
after(() => opened.forEach((a) => { a.server.closeAllConnections(); a.server.close(); }));
const mem = () => new DatabaseSync(':memory:');

test('บัญชี: ตรวจชื่อ/รหัส เก็บเป็น hash ไม่เก็บรหัสจริง', () => {
  const db = mem(); const a = new Auth(db);
  assert.throws(() => a.addUser({ username: 'a b', role: 'admin', password: 'longenough1' }), /ชื่อผู้ใช้/);
  assert.throws(() => a.addUser({ username: 'somchai', role: 'boss', password: 'longenough1' }), /บทบาท/);
  assert.throws(() => a.addUser({ username: 'somchai', role: 'admin', password: 'short' }), /8 ตัว/);
  a.addUser({ username: 'somchai', role: 'admin', password: 'longenough1' });
  assert.throws(() => a.addUser({ username: 'SomChai', role: 'admin', password: 'longenough1' }), /มีชื่อผู้ใช้นี้แล้ว/);
  const row = db.prepare('SELECT pass_hash FROM users').get();
  assert.ok(row.pass_hash.startsWith('scrypt$') && !row.pass_hash.includes('longenough1'));
  assert.ok(checkPassword('longenough1', row.pass_hash));
  assert.ok(!checkPassword('wrong', row.pass_hash));
});

test('ล็อกอิน: เซสชันเก็บแต่ hash, ปิดบัญชี/เปลี่ยนรหัส/ออก แล้วใช้ไม่ได้, ผิด 5 ครั้งถูกล็อก', () => {
  let t = 1e12; const db = mem(); const a = new Auth(db, () => t);
  const u = a.addUser({ username: 'owner1', role: 'owner', password: 'password-1' });
  assert.throws(() => a.login('owner1', 'nope', '1.1.1.1'), /ไม่ถูกต้อง/);
  assert.throws(() => a.login('ghost', 'nope', '1.1.1.1'), /ไม่ถูกต้อง/); // ข้อความเดียวกัน ไม่บอกว่ามีชื่อนี้ไหม
  const s = a.login('owner1', 'password-1', '1.1.1.1');
  assert.equal(a.fromSession(s.token).username, 'owner1');
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM sessions').all()).includes(s.token));
  t += 8 * 86400e3;
  assert.equal(a.fromSession(s.token), null); // หมดอายุ 7 วัน
  const s2 = a.login('owner1', 'password-1');
  a.logout(s2.token);
  assert.equal(a.fromSession(s2.token), null);
  const s3 = a.login('owner1', 'password-1');
  a.setPassword(u.id, 'password-2');
  assert.equal(a.fromSession(s3.token), null);
  for (let i = 0; i < 5; i++) assert.throws(() => a.login('owner1', 'bad', '9.9.9.9'));
  assert.throws(() => a.login('owner1', 'password-2', '9.9.9.9'), (e) => e.status === 429);
  a.login('owner1', 'password-2', '8.8.8.8'); // IP อื่นไม่โดนล็อก
});

test('บัญชี: ต้องเหลือเจ้าของที่ใช้งานอยู่อย่างน้อย 1 คน และบทบาท/ปิดบัญชีตัดเซสชัน', () => {
  const a = new Auth(mem());
  const o = a.addUser({ username: 'owner1', role: 'owner', password: 'password-1' });
  const p = a.addUser({ username: 'pack1', role: 'packer', password: 'password-1' });
  assert.throws(() => a.setRole(o.id, 'admin'), /เจ้าของ/);
  assert.throws(() => a.setActive(o.id, false), /เจ้าของ/);
  const s = a.login('pack1', 'password-1');
  a.setRole(p.id, 'admin');
  assert.equal(a.fromSession(s.token), null);
  const s2 = a.login('pack1', 'password-1');
  a.setActive(p.id, false);
  assert.equal(a.fromSession(s2.token), null);
  assert.throws(() => a.login('pack1', 'password-1'), /ไม่ถูกต้อง/);
});

test('รหัสผูก LINE: ใช้ได้ครั้งเดียว หมดอายุใน 10 นาที', () => {
  let t = 1e12; const a = new Auth(mem(), () => t);
  const u = a.addUser({ username: 'owner1', role: 'owner', password: 'password-1' });
  const c = a.createBindCode(u.id);
  assert.match(c, /^\d{6}$/);
  assert.equal(a.consumeBindCode(c, 'Uline1').username, 'owner1');
  assert.equal(a.consumeBindCode(c, 'Uline2'), null);
  assert.deepEqual(a.lineTargets(), ['Uline1']);
  const c2 = a.createBindCode(u.id); t += 11 * 60e3;
  assert.equal(a.consumeBindCode(c2, 'Uline3'), null);
});

// ---------- ผ่านเซิร์ฟเวอร์จริง ----------
async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oha-'));
  const app = createApp({ dataDir: dir, host: '127.0.0.1', adminPassword: '', lineSecret: 'sec', lineToken: 'tok' });
  opened.push(app);
  app.auth.addUser({ username: 'boss', display: 'เจ้าของ', role: 'owner', password: 'boss-pass-1' });
  app.auth.addUser({ username: 'adm', display: 'แอดมิน', role: 'admin', password: 'adm-pass-12' });
  app.auth.addUser({ username: 'pack', display: 'คนแพ็ก', role: 'packer', password: 'pack-pass-1' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + app.server.address().port;
  async function login(u, p) {
    const r = await fetch(url + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    return { r, cookie, j: await r.json() };
  }
  const call = (cookie, method, ...args) => fetch(url + '/api/call', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ method, args }) }).then(async (r) => ({ status: r.status, j: await r.json() }));
  return { app, url, login, call };
}

test('เซิร์ฟเวอร์: ไม่ล็อกอินเข้าไม่ได้, ล็อกอินแล้วได้คุกกี้ HttpOnly SameSite=Strict', async () => {
  const { url, login } = await start();
  const r0 = await fetch(url + '/admin', { headers: { Accept: 'text/html' }, redirect: 'manual' });
  assert.equal(r0.status, 302); assert.equal(r0.headers.get('location'), '/login');
  assert.equal((await fetch(url + '/api/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"method":"getState"}' })).status, 401);
  const bad = await login('boss', 'wrong-pass');
  assert.equal(bad.r.status, 401);
  const ok = await login('boss', 'boss-pass-1');
  assert.equal(ok.r.status, 200);
  const sc = ok.r.headers.get('set-cookie');
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/);
  assert.equal((await fetch(url + '/admin', { headers: { Cookie: ok.cookie } })).status, 200);
});

test('เซิร์ฟเวอร์: สิทธิ์ตามบทบาท', async () => {
  const { app, login, call, url } = await start();
  const boss = (await login('boss', 'boss-pass-1')).cookie;
  const adm = (await login('adm', 'adm-pass-12')).cookie;
  const pack = (await login('pack', 'pack-pass-1')).cookie;

  // เจ้าของจัดการผู้ใช้ได้ แอดมิน/คนแพ็กไม่ได้
  assert.equal((await call(boss, 'listUsers')).j.result.length, 3);
  assert.equal((await call(adm, 'listUsers')).status, 403);
  assert.equal((await call(adm, 'addUser', { username: 'x1234', role: 'owner', password: 'password-1' })).status, 403);
  assert.equal((await call(pack, 'addMember', { code: 'Z9', name: 'z' })).status, 403);
  assert.equal((await call(adm, 'addMember', { code: 'Z9', name: 'z' })).status, 200);

  // คนแพ็กเห็นเฉพาะที่ต้องใช้แพ็ก: ไม่มีข้อความ ลูกทีม ค่าคอม ลิงก์ลับ
  const st = (await call(pack, 'getState')).j.state;
  assert.equal(st.packerView, true);
  assert.ok(!('members' in st) && !('messages' in st) && !('events' in st));
  assert.ok(st.orders.length > 0 && st.orders.every((o) => ['paid', 'packed', 'shipped'].includes(o.status)));
  assert.ok(!JSON.stringify(st).includes(app.hub.state.members[0].token));
  assert.ok(!('payment' in st.orders[0]) && !('history' in st.orders[0]) && !('memberId' in st.orders[0]));

  // คนแพ็กเปลี่ยนสถานะได้เฉพาะ แพ็กแล้ว/ส่งแล้ว และแก้ได้แค่เลขพัสดุ
  const paid = app.hub.state.orders.find((o) => o.status === 'paid');
  assert.ok(paid);
  assert.equal((await call(pack, 'setStatus', paid.id, 'cancelled')).status, 400);
  assert.equal((await call(pack, 'setStatus', paid.id, 'shipped')).status, 400); // ข้ามขั้นแพ็ก
  assert.equal((await call(pack, 'updateOrder', paid.id, { address: 'ที่อื่น' })).status, 400);
  assert.equal((await call(pack, 'setStatus', paid.id, 'packed')).status, 200);
  assert.equal((await call(pack, 'updateOrder', paid.id, { trackingNo: 'TH123' })).status, 200);
  assert.equal((await call(pack, 'setStatus', paid.id, 'shipped')).status, 200);
  const o = app.hub.order(paid.id);
  assert.equal(o.trackingNo, 'TH123');
  assert.equal(o.history.at(-1).by, 'คนแพ็ก'); // ประวัติบันทึกว่าใครทำ
  const awaiting = app.hub.state.orders.find((o2) => o2.status === 'awaiting_payment');
  if (awaiting) assert.equal((await call(pack, 'setStatus', awaiting.id, 'packed')).status, 400); // ไม่ใช่ออเดอร์ของคนแพ็ก

  // คนแพ็กถูกพาไปหน้าแพ็ก
  const r = await fetch(url + '/admin', { headers: { Cookie: pack }, redirect: 'manual' });
  assert.equal(r.headers.get('location'), '/pack');
});

test('เซิร์ฟเวอร์: กัน CSRF (ต้องเป็น JSON, Origin ต้องตรง), ออกจากระบบแล้วใช้คุกกี้เดิมไม่ได้, Basic ด้วยบัญชีผู้ใช้ได้', async () => {
  const { login, call, url } = await start();
  const { cookie } = await login('adm', 'adm-pass-12');
  const form = await fetch(url + '/api/call', { method: 'POST', headers: { 'Content-Type': 'text/plain', Cookie: cookie }, body: '{"method":"getState"}' });
  assert.equal(form.status, 403);
  const evil = await fetch(url + '/api/call', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Cookie: cookie }, body: '{"method":"getState"}' });
  assert.equal(evil.status, 403);
  assert.equal((await call(cookie, 'getState')).status, 200);
  const basic = await fetch(url + '/admin', { headers: { Authorization: 'Basic ' + Buffer.from('adm:adm-pass-12').toString('base64') } });
  assert.equal(basic.status, 200);
  await fetch(url + '/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
  assert.equal((await call(cookie, 'getState')).status, 401);
});

test('LINE: เจ้าของ/แอดมินผูก LINE ด้วยรหัสครั้งเดียว', async () => {
  const { app, login, call, url } = await start();
  const sent = [];
  app.line = null;
  const { cookie } = await login('adm', 'adm-pass-12');
  const code = (await call(cookie, 'lineBindCode')).j.result;
  assert.match(code, /^\d{6}$/);
  const crypto = require('crypto');
  const raw = JSON.stringify({ events: [{ type: 'message', replyToken: 'r', source: { type: 'user', userId: 'Ustaff' }, message: { id: '1', type: 'text', text: 'ผูก ' + code } }] });
  const sig = crypto.createHmac('sha256', 'sec').update(raw).digest('base64');
  await fetch(url + '/line/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': sig }, body: raw });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(app.auth.lineTargets(), ['Ustaff']);
});
