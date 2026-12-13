// ที่เก็บข้อมูลแบบ SQLite (node:sqlite ในตัว Node ไม่ต้องติดตั้งแพ็กเกจ)
// Hub ยังทำงานกับ state ก้อนเดียวในหน่วยความจำเหมือนเดิม save() จะเขียนเฉพาะแถวที่เปลี่ยนใน transaction เดียว
// ถ้ามี state.json เดิมอยู่ จะย้ายเข้า SQLite ให้ครั้งเดียวแล้วเปลี่ยนชื่อไฟล์เก่าเป็น state.json.migrated
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { fromSeed, emptyState } = require('./core');

const COLLECTIONS = ['products', 'members', 'messages', 'orders', 'events'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, token TEXT, line_user_id TEXT, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, member_id TEXT, received_at INTEGER, external_id TEXT, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, member_id TEXT, status TEXT, phone TEXT, created_at INTEGER, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at INTEGER, type TEXT, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS orders_member ON orders(member_id, created_at);
CREATE INDEX IF NOT EXISTS orders_phone ON orders(phone);
CREATE INDEX IF NOT EXISTS messages_received ON messages(received_at);
CREATE UNIQUE INDEX IF NOT EXISTS messages_external ON messages(external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS members_token ON members(token);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
`;

// คอลัมน์ที่ใช้ค้นหา ดึงจากตัวข้อมูลเอง
const COLS = {
  products: { cols: [], f: () => [] },
  members: { cols: ['token', 'line_user_id'], f: (r) => [r.token || null, r.lineUserId || null] },
  messages: { cols: ['member_id', 'received_at', 'external_id'], f: (r) => [r.memberId || null, r.receivedAt || 0, r.externalId || null] },
  orders: { cols: ['member_id', 'status', 'phone', 'created_at'], f: (r) => [r.memberId || null, r.status || null, r.phone || null, r.createdAt || 0] },
  events: { cols: ['at', 'type'], f: (r) => [r.at || 0, r.type || null] },
};

class SqliteStore {
  constructor(dir, seedFile) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'orderhub.db');
    const fresh = !fs.existsSync(this.file);
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;');
    this.db.exec(SCHEMA);
    this.snap = new Map();
    const legacy = path.join(dir, 'state.json');
    if (fresh && fs.existsSync(legacy)) {
      this.state = JSON.parse(fs.readFileSync(legacy, 'utf8'));
      this.save();
      fs.renameSync(legacy, legacy + '.migrated');
      this.migrated = true;
    } else if (!fresh && this.hasData()) {
      this.state = this.load();
    } else if (seedFile && fs.existsSync(seedFile)) {
      this.state = fromSeed(JSON.parse(fs.readFileSync(seedFile, 'utf8')));
      this.save();
    } else {
      this.state = emptyState();
      this.save();
    }
  }

  hasData() { return !!this.db.prepare("SELECT 1 FROM meta WHERE key='settings'").get(); }

  load() {
    const st = emptyState();
    for (const r of this.db.prepare('SELECT key, data FROM meta').all()) st[r.key] = JSON.parse(r.data);
    for (const c of COLLECTIONS) {
      const order = c === 'events' ? 'id' : 'rowid';
      st[c] = this.db.prepare(`SELECT id, data FROM ${c} ORDER BY ${order}`).all().map((r) => {
        this.snap.set(c + ':' + r.id, r.data);
        return JSON.parse(r.data);
      });
    }
    for (const r of this.db.prepare('SELECT key, data FROM meta').all()) this.snap.set('meta:' + r.key, r.data);
    return st;
  }

  // เขียนเฉพาะสิ่งที่เปลี่ยนจากครั้งก่อน ทั้งหมดอยู่ใน transaction เดียว ไฟดับกลางทางก็ไม่ครึ่งๆ กลางๆ
  save() {
    const st = this.state;
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const key of ['version', 'settings', 'seq']) {
        const json = JSON.stringify(st[key]);
        if (this.snap.get('meta:' + key) !== json) {
          db.prepare('INSERT INTO meta(key,data) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data').run(key, json);
          this.snap.set('meta:' + key, json);
        }
      }
      for (const c of COLLECTIONS) {
        const { cols, f } = COLS[c];
        const names = ['id', ...cols, 'data'];
        const up = db.prepare(`INSERT INTO ${c}(${names.join(',')}) VALUES(${names.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${[...cols, 'data'].map((n) => `${n}=excluded.${n}`).join(',')}`);
        const live = new Set();
        for (const r of st[c]) {
          const json = JSON.stringify(r);
          const k = c + ':' + r.id;
          live.add(k);
          if (this.snap.get(k) !== json) {
            up.run(r.id, ...f(r), json);
            this.snap.set(k, json);
          }
        }
        const del = db.prepare(`DELETE FROM ${c} WHERE id=?`);
        for (const k of [...this.snap.keys()]) {
          if (k.startsWith(c + ':') && !live.has(k)) {
            const id = k.slice(c.length + 1);
            del.run(c === 'events' ? Number(id) : id);
            this.snap.delete(k);
          }
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    this.backupDaily();
  }

  // สำรองรายวัน เก็บไว้ 14 วัน (VACUUM INTO ได้ไฟล์ที่สมบูรณ์ในตัวเอง)
  backupDaily() {
    const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    if (this.lastBackupDay === day) return;
    const bdir = path.join(this.dir, 'backup');
    const bfile = path.join(bdir, `orderhub-${day}.db`);
    this.lastBackupDay = day;
    if (fs.existsSync(bfile)) return;
    fs.mkdirSync(bdir, { recursive: true });
    this.db.exec(`VACUUM INTO '${bfile.replace(/'/g, "''")}'`);
    const old = fs.readdirSync(bdir).filter((f) => f.startsWith('orderhub-')).sort();
    while (old.length > 14) fs.unlinkSync(path.join(bdir, old.shift()));
  }

  close() { this.db.close(); }
}

module.exports = SqliteStore;
