// Order Hub server: แดชบอร์ดแม่ค้า หน้าส่งออเดอร์ของลูกทีม และ webhook ของ LINE OA
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Hub } = require('./core');
const openStore = require('./store');
const ai = require('./ai');
const line = require('./line');

const ROOT = path.join(__dirname, '..');
const config = {
  port: Number(process.env.PORT || 8791),
  host: process.env.HOST || '127.0.0.1',
  dataDir: process.env.DATA_DIR || path.join(ROOT, 'data', 'live'),
  seedFile: process.env.SEED_FILE === 'none' ? null : process.env.SEED_FILE || path.join(ROOT, 'data', 'seed.json'),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  lineSecret: process.env.LINE_CHANNEL_SECRET || '',
  lineToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || '',
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
};

function createApp(opts = {}) {
  const cfg = Object.assign({}, config, opts);
  const store = opts.store || openStore(cfg.dataDir, cfg.seedFile);
  const hub = new Hub(store.state);
  const parse = opts.parse || ai.parse;
  const lineApi = opts.line || line;
  const save = () => store.save();

  async function ingest(input, image) {
    const msg = hub.receive(input);
    save(); // เก็บข้อความต้นฉบับลงดิสก์ก่อนอ่าน
    let parsed;
    try {
      parsed = await parse({ text: msg.text, image, imageMeta: msg.image, products: hub.state.products });
    } catch (e) {
      parsed = undefined; // ใช้กติกาใน core
    }
    const r = hub.process(msg.id, parsed);
    save();
    return r;
  }

  const localOnly = !cfg.adminPassword && ['127.0.0.1', 'localhost', '::1'].includes(cfg.host);
  function adminOk(req) {
    if (localOnly) return true;
    if (!cfg.adminPassword) return false;
    const h = req.headers.authorization || '';
    if (h.startsWith('Bearer ')) return safeEq(h.slice(7), cfg.adminPassword);
    if (h.startsWith('Basic ')) {
      const [, pass = ''] = Buffer.from(h.slice(6), 'base64').toString().split(':');
      return safeEq(pass, cfg.adminPassword);
    }
    return false;
  }

  const RPC = {
    getState: () => null,
    setStatus: (id, status) => hub.setStatus(id, status, 'แม่ค้า'),
    updateOrder: (id, patch) => hub.updateOrder(id, patch, 'แม่ค้า'),
    resolveMessage: (id, note) => hub.resolveMessage(id, note, 'แม่ค้า'),
    linkSlip: (messageId, orderId) => hub.linkSlip(messageId, orderId, 'แม่ค้า'),
    addMember: (m) => hub.addMember(m),
    ingest: (input) => ingest({ member: input.member, channel: input.channel || 'manual', text: input.text, image: input.image || null }),
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (p === '/health') return json(res, 200, { ok: true, ai: ai.enabled(), vision: ai.visionEnabled(), line: !!cfg.lineSecret });
      if (p === '/core.js') return file(res, path.join(__dirname, 'core.js'), 'application/javascript');

      if (p === '/' || p === '/admin') {
        if (!adminOk(req)) return askAuth(res, localOnly);
        return file(res, path.join(ROOT, 'public', 'dashboard.html'), 'text/html');
      }
      if (p === '/api/call' && req.method === 'POST') {
        if (!adminOk(req)) return askAuth(res, localOnly);
        const { method, args = [] } = JSON.parse((await body(req)).toString() || '{}');
        if (!Object.prototype.hasOwnProperty.call(RPC, method)) return json(res, 400, { error: 'ไม่รู้จักคำสั่ง ' + method });
        let result;
        try { result = await RPC[method](...args); } catch (e) { return json(res, 400, { error: e.message }); }
        if (method !== 'getState' && method !== 'ingest') save();
        return json(res, 200, { result, state: hub.state, ai: ai.enabled() });
      }

      // หน้าส่งออเดอร์ของลูกทีม เข้าด้วยลิงก์ลับของแต่ละคน
      let m;
      if ((m = p.match(/^\/m\/([a-z0-9]{8,32})$/))) {
        if (!hub.member(m[1]) || hub.member(m[1]).token !== m[1]) return json(res, 404, { error: 'ไม่พบลิงก์นี้' });
        return file(res, path.join(ROOT, 'public', 'member.html'), 'text/html');
      }
      if ((m = p.match(/^\/api\/m\/([a-z0-9]{8,32})(\/order)?$/))) {
        const mem = hub.state.members.find((x) => x.token === m[1]);
        if (!mem) return json(res, 404, { error: 'ไม่พบลิงก์นี้' });
        if (!m[2]) {
          const mine = hub.state.orders.filter((o) => o.memberId === mem.id).slice(-20).reverse()
            .map((o) => ({ id: o.id, customerName: o.customerName, total: o.total, status: o.status, missing: o.missing, createdAt: o.createdAt }));
          return json(res, 200, { shopName: hub.state.settings.shopName, member: { code: mem.code, name: mem.name }, products: hub.state.products.map((x) => ({ name: x.name, price: x.price })), orders: mine });
        }
        if (req.method !== 'POST') return json(res, 405, { error: 'ใช้ POST' });
        const { text } = JSON.parse((await body(req)).toString() || '{}');
        if (!text || !String(text).trim()) return json(res, 400, { error: 'ยังไม่มีข้อความ' });
        const r = await ingest({ member: mem.id, channel: 'web', text: String(text).slice(0, 5000) });
        return json(res, 200, { reply: r.reply, orders: r.orders.map((o) => o.id) });
      }

      if (p === '/line/webhook' && req.method === 'POST') {
        const raw = await body(req);
        if (!lineApi.verifySignature(raw, req.headers['x-line-signature'], cfg.lineSecret)) return json(res, 401, { error: 'bad signature' });
        const payload = JSON.parse(raw.toString() || '{}');
        json(res, 200, { ok: true }); // ตอบ LINE ทันที แล้วค่อยทำงานต่อ
        for (const ev of payload.events || []) {
          try { await onLineEvent(ev); } catch (e) { console.error('[line] event error', e.message); }
        }
        return;
      }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      console.error(e);
      if (!res.headersSent) json(res, 500, { error: 'server error' });
    }
  }

  async function onLineEvent(ev) {
    if (ev.type !== 'message' || !ev.source || !ev.source.userId) return;
    const uid = ev.source.userId;
    const msg = ev.message;
    const say = (t) => lineApi.reply(ev.replyToken, t, cfg.lineToken);
    if (msg.type === 'text') {
      const bind = msg.text.trim().match(/^(?:รหัส|ผูก|code)\s*[:：]?\s*([A-Za-z]{1,3}\d{1,4})$/i);
      if (bind) {
        const mem = hub.bindLine(uid, bind[1]);
        save();
        return say(mem ? `ผูก LINE นี้กับลูกทีม ${mem.code} ${mem.name} แล้ว ส่งออเดอร์มาได้เลย` : 'ไม่พบรหัสลูกทีมนี้ ลองถามแม่ค้าอีกครั้ง');
      }
    }
    if (msg.type !== 'text' && msg.type !== 'image') return;
    const mem = hub.member(uid);
    let image = null;
    let imageMeta = null;
    if (msg.type === 'image') {
      image = await lineApi.getImage(msg.id, cfg.lineToken);
      imageMeta = { kind: 'slip', guessed: true, lineMessageId: msg.id };
    }
    const r = await ingest({ member: mem ? mem.id : null, channel: 'line', text: msg.text || '', image: imageMeta, externalId: 'line:' + msg.id }, image);
    const tail = mem ? '' : '\n(LINE นี้ยังไม่ได้ผูกรหัสลูกทีม พิมพ์ "รหัส T01" โดยใช้รหัสของคุณ)';
    return say(r.reply + tail);
  }

  const server = http.createServer(handle);
  return { server, hub, store, config: cfg };
}

function safeEq(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && require('crypto').timingSafeEqual(x, y);
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function file(res, f, type) {
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
  fs.createReadStream(f).pipe(res);
}
function askAuth(res, localOnly) {
  if (!localOnly) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="order-hub", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('ต้องใส่รหัสผ่านแม่ค้า');
  }
  return json(res, 403, { error: 'forbidden' });
}
function body(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

if (require.main === module) {
  const { server, config: cfg } = createApp();
  if (!cfg.adminPassword && !['127.0.0.1', 'localhost', '::1'].includes(cfg.host)) {
    console.error('เปิดให้คนนอกเข้าได้ต้องตั้ง ADMIN_PASSWORD ก่อน');
    process.exit(1);
  }
  server.listen(cfg.port, cfg.host, () => {
    console.log(`Order Hub เปิดที่ http://${cfg.host}:${cfg.port}/admin  (AI: ${ai.enabled() ? ai.MODEL() : 'ปิด ใช้กติกา'})`);
  });
}

module.exports = { createApp };
