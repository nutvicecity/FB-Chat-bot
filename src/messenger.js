const crypto = require('crypto');
const config = require('./config');

const API = `https://graph.facebook.com/${process.env.GRAPH_API_VERSION || 'v19.0'}/me/messages`;

// ตรวจลายเซ็น X-Hub-Signature-256 จาก Facebook
function verifySignature(rawBody, header, secret = config.appSecret) {
  if (!secret) return false;
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const got = header.slice(7);
  const a = Buffer.from(expected), b = Buffer.from(got);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function send(psid, text, quickReplies) {
  const message = { text };
  if (quickReplies && quickReplies.length) {
    message.quick_replies = quickReplies.slice(0, 13).map(q => ({
      content_type: 'text',
      title: String(q.title).slice(0, 20),
      payload: q.payload,
    }));
  }
  const res = await fetch(`${API}?access_token=${encodeURIComponent(config.pageToken)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient: { id: psid }, messaging_type: 'RESPONSE', message }),
  });
  if (!res.ok) console.error('Send API error', res.status, await res.text());
}

module.exports = { verifySignature, send };
