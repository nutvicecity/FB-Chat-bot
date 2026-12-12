const fs = require('fs');
const path = require('path');

// เก็บข้อมูลเป็นไฟล์ JSON (เขียนแบบ atomic) เหมาะกับร้านขนาดเล็ก
// ถ้าออเดอร์เยอะให้เปลี่ยนเป็น DB จริงโดยคง interface เดิม
class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.sessions = this._read('sessions.json', {});
    this.orders = this._read('orders.json', []);
  }
  _read(name, def) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8')); }
    catch { return def; }
  }
  _write(name, data) {
    const f = path.join(this.dir, name);
    fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 2));
    fs.renameSync(f + '.tmp', f);
  }
  getSession(psid) {
    return this.sessions[psid] || { step: 'idle', cart: [] };
  }
  saveSession(psid, s) {
    this.sessions[psid] = s;
    this._write('sessions.json', this.sessions);
  }
  addOrder(order) {
    const id = 'A' + String(this.orders.length + 1).padStart(4, '0');
    const rec = { id, status: 'new', createdAt: new Date().toISOString(), ...order };
    this.orders.push(rec);
    this._write('orders.json', this.orders);
    return rec;
  }
  listOrders() { return this.orders; }
  setStatus(id, status) {
    const o = this.orders.find(x => x.id === id);
    if (!o) return null;
    o.status = status;
    this._write('orders.json', this.orders);
    return o;
  }
}
module.exports = Store;
