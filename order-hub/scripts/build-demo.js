// รวมแดชบอร์ด ตัวอ่าน และข้อมูลตัวอย่างเป็นไฟล์ HTML ไฟล์เดียว เปิดดูได้โดยไม่ต้องมีเซิร์ฟเวอร์
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'dashboard.html'), 'utf8');
const core = fs.readFileSync(path.join(root, 'src', 'core.js'), 'utf8');
const seed = JSON.parse(fs.readFileSync(path.join(root, 'data', 'seed.json'), 'utf8'));
const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
const inject = `<script>window.__DEMO_SEED__ = ${safe(JSON.stringify(seed))};</script>\n<script>\n${safe(core)}\n</script>`;
if (!html.includes('<script src="/core.js"></script>')) throw new Error('ไม่พบจุดใส่ core.js');
const out = html.replace('<script src="/core.js"></script>', () => inject).replace('<title>กล่องออเดอร์</title>', '<title>กล่องออเดอร์ (เดโม)</title>');
const dest = process.argv[2] || path.join(root, 'dist', 'demo.html');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, out);
console.log('เขียนแล้ว', dest, Math.round(out.length / 1024) + ' KB');
