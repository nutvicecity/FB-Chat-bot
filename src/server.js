const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const Store = require('./store');
const messenger = require('./messenger');
const { handle, orderConfirmText, adminText } = require('./bot');

const store = new Store(config.dataDir);
const loadProducts = () =>
  JSON.parse(fs.readFileSync(path.join(config.dataDir, 'products.json'), 'utf8'));

async function processEvent(ev, deps = { store, send: messenger.send }) {
  const psid = ev.sender && ev.sender.id;
  const msg = ev.message;
  const input = ev.postback
    ? { payload: ev.postback.payload }
    : msg && !msg.is_echo
      ? { text: msg.text || '', payload: msg.quick_reply && msg.quick_reply.payload }
      : null;
  if (!psid || !input) return;

  const result = handle({ session: deps.store.getSession(psid), products: loadProducts(), input });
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
            await processEvent(ev).catch(e => console.error('event error', e));
      }
      return;
    }

    if (url.pathname === '/admin/orders') {
      const tok = (req.headers.authorization || '').replace(/^Bearer\s+/, '');
      if (!config.adminToken || tok !== config.adminToken) return json(401, { error: 'unauthorized' });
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
  server.listen(config.port, () => console.log(`FB order bot listening on :${config.port}`));
}
module.exports = { server, processEvent };
