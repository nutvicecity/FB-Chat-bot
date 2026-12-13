// เก็บรูปที่ลูกทีมส่งมา (สลิป/แคปแชต) ลงดิสก์ก่อนอ่านเสมอ เหมือนข้อความต้นฉบับ
// ตรวจชนิดไฟล์จากไบต์แรก ไม่เชื่อ Content-Type ที่ผู้ส่งบอก และรับเฉพาะ jpeg/png/webp
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function detectType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

// รับ { base64 } จากเว็บ หรือ { buffer } จาก LINE คืน { mediaType, base64, bytes } หรือโยน error ที่อ่านรู้เรื่อง
function normalize(input) {
  if (!input) return null;
  const buf = input.buffer || Buffer.from(String(input.base64 || '').replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length) throw new Error('รูปว่างเปล่า');
  if (buf.length > MAX_BYTES) throw new Error('รูปใหญ่เกิน 5 MB');
  const mediaType = detectType(buf);
  if (!mediaType) throw new Error('รับเฉพาะรูป JPG, PNG หรือ WebP');
  return { mediaType, base64: buf.toString('base64'), bytes: buf.length };
}

class ImageStore {
  constructor(dir) { this.dir = path.join(dir, 'images'); fs.mkdirSync(this.dir, { recursive: true }); }
  save(messageId, img) {
    if (!/^M\d{4,}$/.test(messageId)) throw new Error('bad id');
    const name = `${messageId}.${EXT[img.mediaType]}`;
    const f = path.join(this.dir, name);
    fs.writeFileSync(f + '.tmp', Buffer.from(img.base64, 'base64'));
    fs.renameSync(f + '.tmp', f);
    return name;
  }
  read(name) {
    if (!/^M\d{4,}\.(jpg|png|webp)$/.test(name)) return null; // กัน path traversal: รับเฉพาะชื่อที่ระบบตั้งเอง
    try { return fs.readFileSync(path.join(this.dir, name)); } catch { return null; }
  }
}

module.exports = { ImageStore, normalize, detectType, MAX_BYTES };
