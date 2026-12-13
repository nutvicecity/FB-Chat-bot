// บัญชีผู้ใช้ภายในระบบ 3 บทบาท: owner (เจ้าของ) admin (แอดมิน) packer (คนแพ็ก)
// เก็บในฐานข้อมูลเดียวกับออเดอร์ รหัสผ่านเก็บเป็น scrypt hash ไม่เก็บตัวจริง เซสชันเก็บเฉพาะ hash ของโทเคน
const crypto = require('crypto');

const ROLES = ['owner', 'admin', 'packer'];
const ROLE_TH = { owner: 'เจ้าของ', admin: 'แอดมิน', packer: 'คนแพ็ก' };
const SESSION_DAYS = 7;
const MIN_PASSWORD = 8;

// สิทธิ์ต่อคำสั่ง RPC; owner ทำได้ทุกอย่าง
const PERMS = {
  getState: ['owner', 'admin', 'packer'],
  setStatus: ['owner', 'admin', 'packer'],
  updateOrder: ['owner', 'admin', 'packer'],
  resolveMessage: ['owner', 'admin'],
  linkSlip: ['owner', 'admin'],
  addMember: ['owner', 'admin'],
  ingest: ['owner', 'admin'],
  setReminders: ['owner', 'admin'],
  listUsers: ['owner'],
  addUser: ['owner'],
  setUserRole: ['owner'],
  setUserActive: ['owner'],
  resetPassword: ['owner'],
  lineBindCode: ['owner', 'admin'],
};
// คนแพ็กทำได้แค่: ออเดอร์ที่ชำระแล้ว -> แพ็กแล้ว -> ส่งแล้ว และใส่เลขพัสดุ
const PACKER_STATUS = ['packed', 'shipped'];
const PACKER_FIELDS = ['trackingNo'];
const PACKER_ORDER_STATUS = ['paid', 'packed', 'shipped'];

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const h = crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const b = Buffer.from(hash, 'hex');
  return h.length === b.length && crypto.timingSafeEqual(h, b);
}

class Auth {
  constructor(db, now = Date.now) {
    this.db = db;
    this.now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, display TEXT NOT NULL, role TEXT NOT NULL, pass_hash TEXT NOT NULL, line_user_id TEXT, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
    `);
    this.fails = new Map(); // key -> [timestamps]
    this.bindCodes = new Map(); // code -> {userId, exp}
  }

  count() { return this.db.prepare('SELECT COUNT(*) c FROM users').get().c; }
  pub(u) { return u && { id: u.id, username: u.username, display: u.display, role: u.role, roleTh: ROLE_TH[u.role], active: !!u.active, lineBound: !!u.line_user_id }; }

  addUser({ username, display, role, password }) {
    username = String(username || '').trim();
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) throw new Error('ชื่อผู้ใช้ใช้ได้เฉพาะ a-z 0-9 . _ - ยาว 3-32 ตัว');
    if (!ROLES.includes(role)) throw new Error('บทบาทไม่ถูกต้อง');
    if (String(password || '').length < MIN_PASSWORD) throw new Error(`รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSWORD} ตัว`);
    try {
      const r = this.db.prepare('INSERT INTO users(username,display,role,pass_hash,created_at) VALUES(?,?,?,?,?)')
        .run(username, String(display || username).trim().slice(0, 60), role, hashPassword(password), this.now());
      return this.pub(this.byId(Number(r.lastInsertRowid)));
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new Error('มีชื่อผู้ใช้นี้แล้ว');
      throw e;
    }
  }
  byId(id) { return this.db.prepare('SELECT * FROM users WHERE id=?').get(id) || null; }
  byName(n) { return this.db.prepare('SELECT * FROM users WHERE username=?').get(String(n || '')) || null; }
  list() { return this.db.prepare('SELECT * FROM users ORDER BY id').all().map((u) => this.pub(u)); }

  ownersLeft(excludeId) { return this.db.prepare("SELECT COUNT(*) c FROM users WHERE role='owner' AND active=1 AND id<>?").get(excludeId).c; }
  setRole(id, role) {
    if (!ROLES.includes(role)) throw new Error('บทบาทไม่ถูกต้อง');
    const u = this.byId(id); if (!u) throw new Error('ไม่พบผู้ใช้');
    if (u.role === 'owner' && role !== 'owner' && !this.ownersLeft(id)) throw new Error('ต้องมีเจ้าของที่ใช้งานอยู่อย่างน้อย 1 คน');
    this.db.prepare('UPDATE users SET role=? WHERE id=?').run(role, id);
    this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); // บทบาทเปลี่ยน ให้ล็อกอินใหม่
    return this.pub(this.byId(id));
  }
  setActive(id, active) {
    const u = this.byId(id); if (!u) throw new Error('ไม่พบผู้ใช้');
    if (!active && u.role === 'owner' && !this.ownersLeft(id)) throw new Error('ต้องมีเจ้าของที่ใช้งานอยู่อย่างน้อย 1 คน');
    this.db.prepare('UPDATE users SET active=? WHERE id=?').run(active ? 1 : 0, id);
    if (!active) this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    return this.pub(this.byId(id));
  }
  setPassword(id, password) {
    if (String(password || '').length < MIN_PASSWORD) throw new Error(`รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSWORD} ตัว`);
    if (!this.byId(id)) throw new Error('ไม่พบผู้ใช้');
    this.db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(hashPassword(password), id);
    this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
  }

  // กันเดารหัส: ผิด 5 ครั้งใน 15 นาที (ต่อชื่อผู้ใช้+IP) ต้องรอ
  throttled(key) {
    const cut = this.now() - 15 * 60e3;
    const a = (this.fails.get(key) || []).filter((t) => t > cut);
    this.fails.set(key, a);
    return a.length >= 5;
  }
  login(username, password, ip = '') {
    const key = String(username).toLowerCase() + '|' + ip;
    if (this.throttled(key)) { const e = new Error('ลองผิดหลายครั้งเกินไป รอสักครู่แล้วลองใหม่'); e.status = 429; throw e; }
    const u = this.byName(username);
    // คำนวณ hash เสมอ แม้ไม่มีผู้ใช้ เพื่อไม่ให้เวลาตอบบอกว่าชื่อนี้มีอยู่จริงไหม
    const ok = checkPassword(password, u ? u.pass_hash : 'scrypt$00$00') && u && u.active;
    if (!ok) { this.fails.get(key).push(this.now()); const e = new Error('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'); e.status = 401; throw e; }
    this.fails.delete(key);
    const token = crypto.randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(this.now());
    this.db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(sha(token), u.id, this.now() + SESSION_DAYS * 86400e3);
    return { token, user: this.pub(u), maxAge: SESSION_DAYS * 86400 };
  }
  verifyBasic(username, password) {
    const u = this.byName(username);
    return u && u.active && checkPassword(password, u.pass_hash) ? this.pub(u) : null;
  }
  fromSession(token) {
    if (!token) return null;
    const r = this.db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1').get(sha(token), this.now());
    return r ? this.pub(r) : null;
  }
  logout(token) { if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(token)); }

  // รหัสผูก LINE ใช้ครั้งเดียว 10 นาที: ผู้ใช้ขอในแดชบอร์ด แล้วพิมพ์ "ผูก 123456" ใน LINE OA
  createBindCode(userId) {
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    this.bindCodes.set(code, { userId, exp: this.now() + 10 * 60e3 });
    return code;
  }
  consumeBindCode(code, lineUserId) {
    const b = this.bindCodes.get(String(code));
    this.bindCodes.delete(String(code));
    if (!b || b.exp < this.now()) return null;
    this.db.prepare('UPDATE users SET line_user_id=NULL WHERE line_user_id=?').run(lineUserId);
    this.db.prepare('UPDATE users SET line_user_id=? WHERE id=?').run(lineUserId, b.userId);
    return this.pub(this.byId(b.userId));
  }
  lineTargets(roles = ['owner', 'admin']) {
    return this.db.prepare('SELECT line_user_id FROM users WHERE active=1 AND line_user_id IS NOT NULL AND role IN (' + roles.map(() => '?').join(',') + ')').all(...roles).map((r) => r.line_user_id);
  }
}

const can = (role, method) => (PERMS[method] || []).includes(role);

// มุมมองข้อมูลของแต่ละบทบาท: คนแพ็กเห็นเฉพาะที่ต้องใช้แพ็ก ไม่เห็นยอดขาย ค่าคอม ข้อความดิบ ลิงก์ลับของลูกทีม
function viewFor(state, role) {
  if (role !== 'packer') return state;
  const orders = state.orders.filter((o) => PACKER_ORDER_STATUS.includes(o.status)).map((o) => ({
    id: o.id, status: o.status, statusAt: o.statusAt, customerName: o.customerName, phone: o.phone, address: o.address, postcode: o.postcode,
    items: o.items, note: o.note, trackingNo: o.trackingNo || '', cod: o.payment && o.payment.method === 'cod' ? o.total : 0,
  }));
  return { packerView: true, settings: { shopName: state.settings.shopName }, orders };
}

// ตรวจว่าคนแพ็กทำสิ่งที่ขอได้ไหม ก่อนส่งให้ Hub
function packerGuard(hub, method, args) {
  if (method !== 'setStatus' && method !== 'updateOrder') return; // คำสั่งอื่นคุมด้วยตาราง PERMS แล้ว
  const o = hub.order(args[0]);
  if (!o || !PACKER_ORDER_STATUS.includes(o.status)) throw new Error('ไม่มีสิทธิ์กับออเดอร์นี้');
  if (method === 'setStatus') {
    if (!PACKER_STATUS.includes(args[1])) throw new Error('คนแพ็กเปลี่ยนได้เฉพาะ แพ็กแล้ว / ส่งแล้ว');
    if (args[1] === 'shipped' && o.status === 'paid') throw new Error('ต้องแพ็กก่อนจึงจะส่งได้');
  } else if (method === 'updateOrder') {
    const keys = Object.keys(args[1] || {});
    if (!keys.length || keys.some((k) => !PACKER_FIELDS.includes(k))) throw new Error('คนแพ็กแก้ได้เฉพาะเลขพัสดุ');
  }
}

module.exports = { Auth, ROLES, ROLE_TH, PERMS, can, viewFor, packerGuard, hashPassword, checkPassword, MIN_PASSWORD };
