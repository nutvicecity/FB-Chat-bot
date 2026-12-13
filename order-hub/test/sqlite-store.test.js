const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SqliteStore = require('../src/sqlite-store');
const FileStore = require('../src/store').FileStore;
const { Hub } = require('../src/core');
const SEED = path.join(__dirname, '..', 'data', 'seed.json');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ohs-'));

test('SQLite: สร้างจาก seed แล้วเปิดใหม่ได้ข้อมูลเหมือนเดิมทุกอย่าง', () => {
  const dir = tmp();
  const a = new SqliteStore(dir, SEED);
  const before = JSON.stringify(a.state);
  a.close();
  const b = new SqliteStore(dir, null);
  assert.equal(JSON.stringify(b.state), before);
  b.close();
});

test('SQLite: แก้ออเดอร์/เพิ่มข้อความแล้ว save เขียนเฉพาะแถวที่เปลี่ยน และข้อมูลอยู่ครบหลังเปิดใหม่', () => {
  const dir = tmp();
  const s = new SqliteStore(dir, SEED);
  const hub = new Hub(s.state);
  const msg = hub.receive({ member: s.state.members[0].id, channel: 'manual', text: 'ทดสอบ' });
  s.save();
  const writes = [];
  const orig = s.db.prepare.bind(s.db);
  s.db.prepare = (sql) => { const st = orig(sql); if (/^INSERT INTO orders/.test(sql)) { const r = st.run.bind(st); st.run = (...a) => { writes.push(a[0]); return r(...a); }; } return st; };
  const o = s.state.orders[0];
  o.trackingNo = 'TH123';
  s.save();
  assert.deepEqual(writes, [o.id]); // แถวเดียว
  s.close();
  const r = new SqliteStore(dir, null);
  assert.equal(r.state.orders[0].trackingNo, 'TH123');
  assert.ok(r.state.messages.some((m) => m.id === msg.id));
  r.close();
});

test('SQLite: ย้ายจาก state.json เดิมครั้งเดียว และไฟล์เก่าไม่ถูกลบทิ้ง', () => {
  const dir = tmp();
  const f = new FileStore(dir, SEED);
  const before = JSON.stringify(f.state);
  const s = new SqliteStore(dir, SEED);
  assert.equal(s.migrated, true);
  assert.equal(JSON.stringify(s.state), before);
  assert.ok(fs.existsSync(path.join(dir, 'state.json.migrated')));
  assert.ok(!fs.existsSync(path.join(dir, 'state.json')));
  s.close();
});

test('SQLite: ข้อความที่ externalId ซ้ำถูกฐานข้อมูลกันไว้อีกชั้น และ rollback ไม่ทิ้งของค้าง', () => {
  const dir = tmp();
  const s = new SqliteStore(dir, SEED);
  const hub = new Hub(s.state);
  const m = hub.receive({ channel: 'line', text: 'a', externalId: 'line:1' });
  s.save();
  s.state.messages.push(Object.assign({}, m, { id: 'M9999' })); // externalId ซ้ำ
  assert.throws(() => s.save());
  s.state.messages.pop();
  s.save(); // ใช้งานต่อได้หลังพลาด
  assert.equal(s.db.prepare('SELECT COUNT(*) c FROM messages WHERE external_id=?').get('line:1').c, 1);
  s.close();
});

test('SQLite: สำรองรายวันเป็นไฟล์ฐานข้อมูลที่เปิดอ่านได้', () => {
  const dir = tmp();
  const s = new SqliteStore(dir, SEED);
  const files = fs.readdirSync(path.join(dir, 'backup'));
  assert.equal(files.length, 1);
  const { DatabaseSync } = require('node:sqlite');
  const b = new DatabaseSync(path.join(dir, 'backup', files[0]));
  assert.equal(b.prepare('SELECT COUNT(*) c FROM orders').get().c, s.state.orders.length);
  b.close();
  s.close();
});
