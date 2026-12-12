const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const Store = require('./store');
const messenger = require('./messenger');
const { handle, orderConfirmText, adminText } = require('./bot');

const store = new Store(config.dataDir);
const EXAMPLE_PRODUCTS = path.join(__dirname, '..', 'data', 'products.example.json');
// อ่านรายการสินค้าใหม่ทุกข้อความ ถ้ายังไม่มี products.json ใช้ไฟล์ตัวอย่างแทน
function loadProducts(dir = config.dataDir) {
  const f = path.join(dir, 'products.json');
  return JSON.parse(fs.readFileSync(fs.existsSync(f) ? f : EXAMPLE_PRODUCTS, 'utf8'));
}

// ทำข้อความของลูกค้าคนเดียวกันทีละข้อความ กันตะกร้าเพี้ยนเมื่อพิมพ์รัว ๆ
const queues = new Map();
function enqueue(psid, job) {
  const prev = queues.get(psid) || Promise.resolve();
  const next = prev.then(job, job);
  queues.set(psid, next);
  next.finally(() => { if (queues.get(psid) === next) queues.delete(psid); });
  return next;
}

async function processEvent(ev, deps = { store, send: messenger.send }) {
  const psid = ev.sender && ev.sender.id;
  const msg = ev.message;
  const input = ev.postback
    ? { payload: ev.postback.payload }
    : msg && !msg.is_echo
      ? { text: msg.text || '', payload: msg.quick_reply && msg.quick_reply.payload }
      : null;
  if (!psid || !input) return;

  let products;
  try { products = loadProducts(); }
  catch (e) {
    console.error('products.json อ่านไม่ได้', e.message);
    return deps.send(psid, 'ขออภัยค่ะ ระบบสั่งซื้อขัดข้องชั่วคราว ทางร้านจะติดต่อกลับโดยเร็วนะคะ');
  }
  const result = handle({ session: deps.store.getSession(psid), products, input });
  let replies = result.replies;
  if (result.order) {
    const order = deps.store.addOrder({ psid, ...result.order });
    replies = [{ text: orderConfirmText(order) }];
    if (config.adminPsid) await deps.send(config.adminPsid, adminText(order));
  }
  deps.store.saveSession(psid, result.session);
  for (const r of replies) await deps.send(psid, r.text, r.quick);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 1e6) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// แอดมินเข้าได้ทั้ง Bearer token และรหัสผ่านแบบ Basic (ชื่อผู้ใช้อะไรก็ได้ รหัสผ่าน = ADMIN_TOKEN)
function isAdmin(req, token = config.adminToken) {
  if (!token) return false;
  const h = req.headers.authorization || '';
  let given = '';
  if (h.startsWith('Bearer ')) given = h.slice(7);
  else if (h.startsWith('Basic ')) given = Buffer.from(h.slice(6), 'base64').toString('utf8').split(':').slice(1).join(':');
  const a = Buffer.from(given), b = Buffer.from(token);
  return a.length === b.length && require('crypto').timingSafeEqual(a, b);
}
const ADMIN_HTML = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  try {
    if (url.pathname === '/health') return json(200, { ok: true });

    if (url.pathname === '/webhook' && req.method === 'GET') {
      if (url.searchParams.get('hub.mode') === 'subscribe' &&
          config.verifyToken && url.searchParams.get('hub.verify_token') === config.verifyToken) {
        res.writeHead(200); return res.end(url.searchParams.get('hub.challenge'));
      }
      res.writeHead(403); return res.end();
    }

    if (url.pathname === '/webhook' && req.method === 'POST') {
      const raw = await readBody(req);
      if (!messenger.verifySignature(raw, req.headers['x-hub-signature-256'])) {
        res.writeHead(403); return res.end();
      }
      res.writeHead(200); res.end('EVENT_RECEIVED'); // ตอบ FB ก่อน แล้วค่อยประมวลผล
      const body = JSON.parse(raw.toString('utf8'));
      if (body.object === 'page') {
        for (const entry of body.entry || [])
          for (const ev of entry.messaging || [])
            await enqueue(ev.sender && ev.sender.id, () => processEvent(ev))
              .catch(e => console.error('event error', e));
      }
      return;
    }

    if (url.pathname === '/admin' || url.pathname === '/admin/orders') {
      if (!isAdmin(req)) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="orders", charset="UTF-8"' });
        return res.end('unauthorized');
      }
      if (url.pathname === '/admin') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(ADMIN_HTML);
      }
      if (req.method === 'GET') return json(200, store.listOrders());
      if (req.method === 'PATCH') {
        const { id, status } = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (!['new', 'paid', 'shipped', 'cancelled'].includes(status)) return json(400, { error: 'bad status' });
        const o = store.setStatus(id, status);
        return o ? json(200, o) : json(404, { error: 'not found' });
      }
    }
    json(404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(500, { error: 'server error' });
  }
});

if (require.main === module) {
  server.listen(config.port, config.host, () => console.log(`FB order bot listening on ${config.host || ''}:${config.port}`));
}
module.exports = { server, processEvent, loadProducts, isAdmin, enqueue };
