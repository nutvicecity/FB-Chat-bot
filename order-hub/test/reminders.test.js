const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');
const { Hub, fromSeed } = require('../src/core');
const { Auth } = require('../src/auth');
const { Reminders } = require('../src/reminders');
const seed = require('../data/seed.json');

const MIN = 60e3, HOUR = 3600e3;
// เวลาไทย hh:00 ของวันที่กำหนด (UTC+7)
const bkk = (day, h) => Date.parse(day + 'T00:00:00Z') + (h - 7) * HOUR;

function setup() {
  const base = bkk('2026-12-14', 9);
  const state = fromSeed(seed, base);
  const hub = new Hub(state);
  const db = new DatabaseSync(':memory:');
  const auth = new Auth(db);
  const owner = auth.addUser({ username: 'owner1', role: 'owner', password: 'password-1' });
  const packer = auth.addUser({ username: 'pack1', role: 'packer', password: 'password-1' });
  auth.consumeBindCode(auth.createBindCode(owner.id), 'Uowner');
  auth.consumeBindCode(auth.createBindCode(packer.id), 'Upacker');
  const sent = [];
  const line = { push: async (to, text) => { sent.push({ to, text }); return true; } };
  const r = new Reminders({ hub, db, auth, line, token: 'tok', save() {} });
  r.configure({ enabled: true, startHour: 8, endHour: 21, repeatMinutes: 120, dailySummaryHour: 20 });
  return { r, hub, sent, base, line, db };
}

test('เตือนเฉพาะเจ้าของ/แอดมินที่ผูก LINE ไม่ส่งให้คนแพ็ก และไม่เตือนซ้ำก่อนครบเวลา', async () => {
  const { r, sent, hub } = setup();
  const when = bkk('2026-12-15', 10);
  assert.ok(hub.overdue(when).length > 0, 'ข้อมูลตัวอย่างต้องมีงานค้าง');
  const a = await r.tick(when);
  assert.ok(a.overdue > 0);
  assert.deepEqual([...new Set(sent.map((s) => s.to))], ['Uowner']);
  assert.match(sent[0].text, /^⏰ งานค้าง \d+ รายการ/);
  const n = sent.length;
  await r.tick(when + 30 * MIN);
  assert.equal(sent.length, n); // ยังไม่ครบ 2 ชม.
  const b = await r.tick(when + 125 * MIN);
  assert.ok(b.overdue > 0 && sent.length > n); // ครบแล้วเตือนซ้ำ
});

test('ไม่เตือนนอกช่วงเวลา (กลางคืน) และเมื่อปิดระบบ', async () => {
  const { r, sent } = setup();
  assert.equal((await r.tick(bkk('2026-12-15', 3))).overdue, 0);
  assert.equal((await r.tick(bkk('2026-12-15', 22))).overdue, 0);
  assert.equal(sent.filter((s) => s.text.startsWith('⏰')).length, 0);
  const before = sent.length; // (22:00 เลยเวลาสรุปปิดวัน จึงมีสรุป 1 ข้อความ ซึ่งไม่ใช่การเตือนงานค้าง)
  r.configure({ enabled: false });
  await r.tick(bkk('2026-12-16', 10));
  assert.equal(sent.length, before);
});

test('ส่งไม่สำเร็จไม่นับว่าเตือนแล้ว รอบหน้าลองใหม่', async () => {
  const { r, sent, line } = setup();
  line.push = async () => false;
  const t = bkk('2026-12-15', 10);
  assert.equal((await r.tick(t)).overdue, 0);
  line.push = async (to, text) => { sent.push({ to, text }); return true; };
  assert.ok((await r.tick(t + MIN)).overdue > 0);
});

test('สรุปปิดวันส่งวันละครั้ง หลังเวลาที่ตั้ง', async () => {
  const { r, sent } = setup();
  await r.tick(bkk('2026-12-15', 19));
  assert.equal(sent.filter((s) => s.text.startsWith('📋')).length, 0);
  assert.equal((await r.tick(bkk('2026-12-15', 20))).summary, true);
  assert.equal((await r.tick(bkk('2026-12-15', 20) + 30 * MIN)).summary, false);
  assert.equal((await r.tick(bkk('2026-12-16', 20))).summary, true); // วันใหม่ส่งใหม่
  assert.match(sent.find((s) => s.text.startsWith('📋')).text, /ออเดอร์ \d+ · ยอดขาย/);
});

test('ตั้งค่าเตือนต้องผ่านการตรวจค่า', () => {
  const { r } = setup();
  assert.throws(() => r.configure({ startHour: 22, endHour: 9 }), /หลังเวลาเริ่ม/);
  assert.throws(() => r.configure({ repeatMinutes: 1 }), /เตือนซ้ำ/);
  assert.equal(r.configure({ repeatMinutes: 60 }).repeatMinutes, 60);
});

test('ไม่มีใครผูก LINE หรือไม่มีโทเคน: ไม่ส่งและไม่พัง', async () => {
  const { r, sent } = setup();
  r.token = '';
  assert.deepEqual(await r.tick(bkk('2026-12-15', 10)), { overdue: 0, summary: false });
  assert.equal(sent.length, 0);
});
