// เตือนงานค้างเข้า LINE ของเจ้าของ/แอดมินตามเวลา + สรุปปิดวัน
// - ส่งเฉพาะช่วงเวลาที่ตั้ง (เวลาไทย) ไม่ปลุกกลางดึก
// - เรื่องเดิมเตือนซ้ำไม่ถี่เกิน repeatMinutes; เรื่องที่แก้แล้วหายไปจากรายการ ถ้าค้างอีกจะเตือนใหม่
// - ส่งไม่สำเร็จจะไม่นับว่าเตือนแล้ว รอบถัดไปลองใหม่
const { dayKey, fmt } = require('./core');

const DEFAULTS = { enabled: false, startHour: 8, endHour: 21, repeatMinutes: 120, dailySummaryHour: 20 };
const MAX_LINES = 10;

class Reminders {
  constructor({ hub, db, auth, line, token, save, now = Date.now }) {
    Object.assign(this, { hub, db, auth, line, token, save, now });
    db.exec('CREATE TABLE IF NOT EXISTS reminder_log (key TEXT PRIMARY KEY, sent_at INTEGER NOT NULL)');
    this.timer = null;
  }

  config() { return Object.assign({}, DEFAULTS, this.hub.state.settings.reminders || {}); }

  configure(patch) {
    const c = Object.assign(this.config(), patch || {});
    const int = (v, lo, hi, name) => { v = Number(v); if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${name} ต้องเป็นเลข ${lo}-${hi}`); return v; };
    const out = {
      enabled: !!c.enabled,
      startHour: int(c.startHour, 0, 23, 'เริ่มเตือน'),
      endHour: int(c.endHour, 1, 24, 'หยุดเตือน'),
      repeatMinutes: int(c.repeatMinutes, 15, 1440, 'เตือนซ้ำ'),
      dailySummaryHour: int(c.dailySummaryHour, 0, 23, 'สรุปปิดวัน'),
    };
    if (out.endHour <= out.startHour) throw new Error('เวลาหยุดเตือนต้องหลังเวลาเริ่ม');
    this.hub.state.settings.reminders = out;
    this.save();
    return out;
  }

  bkkHour(t) { return new Date(t + 7 * 3600e3).getUTCHours(); }
  lastSent(key) { const r = this.db.prepare('SELECT sent_at FROM reminder_log WHERE key=?').get(key); return r ? r.sent_at : null; }
  mark(key, t) { this.db.prepare('INSERT INTO reminder_log(key,sent_at) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET sent_at=excluded.sent_at').run(key, t); }

  async push(text) {
    const targets = this.auth.lineTargets(['owner', 'admin']);
    let ok = 0;
    for (const to of targets) {
      try { if (await this.line.push(to, text, this.token)) ok++; } catch (e) { console.warn('[reminder] ส่งไม่สำเร็จ', e.message); }
    }
    return ok > 0;
  }

  summaryText(t) {
    const sm = this.hub.summary(dayKey(t));
    const toPack = this.hub.state.orders.filter((o) => o.status === 'paid').length;
    const lines = [
      `📋 สรุปวันนี้ ${this.hub.state.settings.shopName || ''}`,
      `ออเดอร์ ${sm.orders} · ยอดขาย ${fmt(sm.sales)} ฿`,
      `รอแพ็ก ${toPack} · ต้องตรวจ ${sm.review} · ค้างเกินเวลา ${sm.overdue}`,
      sm.reconcile.allAccounted
        ? `ข้อความวันนี้ ${sm.reconcile.total} ข้อความ ไปจบครบทุกข้อความ ✅`
        : `ข้อความวันนี้ ${sm.reconcile.total} ข้อความ ยังไม่ปิด ${sm.reconcile.open.length}: ${sm.reconcile.open.slice(0, 8).join(', ')}`,
    ];
    return lines.join('\n');
  }

  async tick(t = this.now()) {
    const c = this.config();
    const res = { overdue: 0, summary: false };
    if (!c.enabled || !this.token || !this.auth.lineTargets(['owner', 'admin']).length) return res;
    const hour = this.bkkHour(t);

    // เรื่องที่หายไปจากรายการค้างแล้ว ลบประวัติเตือน เผื่อกลับมาค้างอีกจะได้เตือนใหม่
    const items = this.hub.overdue(t).map((x) => Object.assign(x, { key: `od:${x.type}:${x.id}:${x.status || ''}` }));
    const live = new Set(items.map((x) => x.key));
    for (const r of this.db.prepare("SELECT key FROM reminder_log WHERE key LIKE 'od:%'").all()) {
      if (!live.has(r.key)) this.db.prepare('DELETE FROM reminder_log WHERE key=?').run(r.key);
    }

    if (hour >= c.startHour && hour < c.endHour) {
      const due = items.filter((x) => { const s = this.lastSent(x.key); return s == null || t - s >= c.repeatMinutes * 60e3; });
      if (due.length) {
        const text = `⏰ งานค้าง ${due.length} รายการ\n` + due.slice(0, MAX_LINES).map((x) => '• ' + x.text).join('\n') + (due.length > MAX_LINES ? `\nและอีก ${due.length - MAX_LINES} รายการ` : '');
        if (await this.push(text)) { due.forEach((x) => this.mark(x.key, t)); res.overdue = due.length; }
      }
    }

    const dkey = 'daily:' + dayKey(t);
    if (hour >= c.dailySummaryHour && this.lastSent(dkey) == null) {
      if (await this.push(this.summaryText(t))) { this.mark(dkey, t); res.summary = true; }
    }
    return res;
  }

  start(everyMs = 60e3) {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((e) => console.warn('[reminder]', e.message)), everyMs);
    this.timer.unref();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { Reminders, DEFAULTS };
