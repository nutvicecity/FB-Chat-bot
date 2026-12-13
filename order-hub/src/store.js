// เลือกที่เก็บข้อมูล: SQLite เป็นค่าเริ่มต้น (ต้อง Node 22.5+) ถ้าไม่มี หรือตั้ง STORE=file จะใช้ไฟล์ JSON แบบเดิม
const fs = require('fs');
const path = require('path');
const { fromSeed, emptyState } = require('./core');

class FileStore {
  constructor(dir, seedFile) {
    this.dir = dir;
    this.file = path.join(dir, 'state.json');
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(this.file)) {
      this.state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } else if (seedFile && fs.existsSync(seedFile)) {
      this.state = fromSeed(JSON.parse(fs.readFileSync(seedFile, 'utf8')));
      this.save();
    } else {
      this.state = emptyState();
      this.save();
    }
  }
  save() {
    const tmp = this.file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state));
    fs.renameSync(tmp, this.file);
    const day = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
    const bdir = path.join(this.dir, 'backup');
    const bfile = path.join(bdir, `state-${day}.json`);
    if (!fs.existsSync(bfile)) {
      fs.mkdirSync(bdir, { recursive: true });
      fs.copyFileSync(this.file, bfile);
      const old = fs.readdirSync(bdir).filter((f) => f.startsWith('state-')).sort();
      while (old.length > 14) fs.unlinkSync(path.join(bdir, old.shift()));
    }
  }
}

function openStore(dir, seedFile, kind = process.env.STORE || 'sqlite') {
  if (kind !== 'file') {
    try {
      const Sqlite = require('./sqlite-store');
      return new Sqlite(dir, seedFile);
    } catch (e) {
      if (e.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw e;
      console.warn('[store] Node รุ่นนี้ไม่มี node:sqlite ใช้ไฟล์ JSON แทน (แนะนำ Node 22.5 ขึ้นไป)');
    }
  }
  return new FileStore(dir, seedFile);
}

module.exports = openStore;
module.exports.FileStore = FileStore;
