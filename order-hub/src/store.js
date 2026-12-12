// เก็บ state ทั้งหมดเป็นไฟล์ JSON เขียนแบบไฟล์ชั่วคราวแล้วเปลี่ยนชื่อ ไฟล์ไม่พังถ้าเครื่องดับกลางทาง
// พอใช้กับร้านเดียวช่วงทดลอง ถ้าออเดอร์เยอะขึ้นค่อยย้ายไป SQLite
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
    // สำรองรายวัน เก็บไว้ 14 วัน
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
module.exports = FileStore;
