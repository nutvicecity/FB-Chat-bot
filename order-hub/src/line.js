// LINE Messaging API: ตรวจลายเซ็น webhook ตอบกลับ และดึงรูป
const crypto = require('crypto');

function verifySignature(rawBody, signature, channelSecret) {
  if (!channelSecret || !signature) return false;
  const expected = crypto.createHmac('sha256', channelSecret).update(rawBody).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function reply(replyToken, text, token) {
  if (!token || !replyToken) return false;
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ replyToken, messages: [{ type: 'text', text: String(text).slice(0, 4900) }] }),
  });
  if (!res.ok) console.warn('[line] ตอบกลับไม่สำเร็จ', res.status);
  return res.ok;
}

// ส่งข้อความหาผู้ใช้โดยตรง (ใช้เตือนงานค้าง) ต้องมีโทเคนของ LINE OA
async function push(to, text, token) {
  if (!token || !to) return false;
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ to, messages: [{ type: 'text', text: String(text).slice(0, 4900) }] }),
  });
  if (!res.ok) console.warn('[line] push ไม่สำเร็จ', res.status);
  return res.ok;
}

async function getImage(messageId, token) {
  if (!token) return null;
  const res = await fetch(`https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}/content`, {
    headers: { Authorization: 'Bearer ' + token },
  });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 5 * 1024 * 1024) return null;
  return { mediaType: res.headers.get('content-type') || 'image/jpeg', base64: buf.toString('base64') };
}

module.exports = { verifySignature, reply, push, getImage };
