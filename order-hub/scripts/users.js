// จัดการบัญชีผู้ใช้จากบรรทัดคำสั่ง (ใช้ตอนตั้งเจ้าของคนแรก หรือกู้รหัสผ่านเมื่อเจ้าของลืม)
//   npm run user -- add <ชื่อผู้ใช้> <owner|admin|packer> [ชื่อที่แสดง]
//   npm run user -- passwd <ชื่อผู้ใช้>
//   npm run user -- list
// รหัสผ่านถามผ่านหน้าจอ (ไม่ใส่ในคำสั่ง จะได้ไม่ค้างในประวัติ) หรือส่งผ่านตัวแปร USER_PASSWORD เวลาเขียนสคริปต์
const path = require('path');
const readline = require('readline');
const openStore = require('../src/store');
const { Auth } = require('../src/auth');

const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data', 'live');
const store = openStore(dir, null);
if (!store.db) { console.error('ต้องใช้ SQLite (Node 22.5 ขึ้นไป)'); process.exit(1); }
const auth = new Auth(store.db);

function ask(q) {
  if (process.env.USER_PASSWORD) return Promise.resolve(process.env.USER_PASSWORD);
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); }; // ไม่แสดงรหัสที่พิมพ์
    rl.question(q, (a) => { rl.close(); console.log(); resolve(a); });
  });
}

(async () => {
  const [cmd, name, role, ...disp] = process.argv.slice(2);
  try {
    if (cmd === 'add') {
      if (!name || !role) throw new Error('ใช้: add <ชื่อผู้ใช้> <owner|admin|packer> [ชื่อที่แสดง]');
      const u = auth.addUser({ username: name, display: disp.join(' ') || name, role, password: await ask('รหัสผ่าน (8 ตัวขึ้นไป): ') });
      console.log('สร้างแล้ว:', u.username, u.roleTh);
    } else if (cmd === 'passwd') {
      const u = auth.byName(name);
      if (!u) throw new Error('ไม่พบผู้ใช้');
      auth.setPassword(u.id, await ask('รหัสผ่านใหม่: '));
      console.log('เปลี่ยนรหัสผ่านแล้ว เซสชันเก่าถูกยกเลิกทั้งหมด');
    } else if (cmd === 'list') {
      for (const u of auth.list()) console.log(u.username.padEnd(16), u.roleTh.padEnd(8), u.active ? 'ใช้งาน' : 'ปิด');
    } else {
      console.log('คำสั่ง: add | passwd | list');
    }
  } catch (e) { console.error(e.message); process.exitCode = 1; }
  store.close();
})();
