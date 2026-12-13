// Order Hub server: แดชบอร์ดแม่ค้า หน้าส่งออเดอร์ของลูกทีม และ webhook ของ LINE OA
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Hub } = require('./core');
const openStore = require('./store');
const ai = require('./ai');
const line = require('./line');
const { Reminders } = require('./reminders');
const images = require('./images');
const { Auth, can, viewFor, packerGuard, ROLE_TH } = require('./auth');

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
  const imgStore = new images.ImageStore(cfg.dataDir);
  const parse = opts.parse || ai.parse;
  const lineApi = opts.line || line;
  const save = () => store.save();

  // image: { mediaType, base64 } ที่ผ่าน images.normalize แล้ว
  async function ingest(input, image) {
    const msg = hub.receive(input);
    if (image && !msg.image) msg.image = { kind: 'slip', guessed: true };
    if (image) {
      // เก็บรูปต้นฉบับลงดิสก์พร้อมข้อความก่อนอ่าน ถ้าตัวอ่านพัง รูปก็ไม่หาย
      msg.image = Object.assign({}, msg.image, { file: imgStore.save(msg.id, image), mediaType: image.mediaType, bytes: image.bytes });
    }
    save(); // เก็บข้อความต้นฉบับลงดิสก์ก่อนอ่าน
    let parsed;
    try {
      parsed = await parse({ text: msg.text, image, imageMeta: msg.image, products: hub.state.products });
    } catch (e) {
      parsed = undefined; // ใช้กติกาใน core
    }
    if (image && parsed && msg.image) {
      // ตัวอ่านรูปบอกว่ารูปนี้คืออะไร ปรับป้ายตามนั้น และจำยอดที่อ่านได้
      if (parsed.slip && parsed.slip.isSlip) Object.assign(msg.image, { kind: 'slip', guessed: false, amount: parsed.slip.amount != null ? parsed.slip.amount : null });
      else if (parsed.parser === 'ai' && parsed.orders.length) Object.assign(msg.image, { kind: 'chat', guessed: false });
    }
    const r = hub.process(msg.id, parsed);
    save();
    return r;
  }

  const auth = store.db ? new Auth(store.db) : null; // ต้องใช้ SQLite; ถ้าไม่มี ใช้รหัสผ่านเดียวแบบเดิม
  if (auth && !auth.count() && cfg.adminPassword && opts.bootstrapOwner !== false) {
    // ครั้งแรกที่ตั้ง ADMIN_PASSWORD ให้สร้างเจ้าของชื่อ owner จากรหัสนั้น (ไม่มีรหัสผ่านตั้งต้นในโค้ด)
    if (cfg.adminPassword.length >= 8) auth.addUser({ username: 'owner', display: 'เจ้าของ', role: 'owner', password: cfg.adminPassword });
  }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(cfg.host);
  const localOnly = () => !cfg.adminPassword && loopback && !(auth && auth.count()); // โหมดลองบนเครื่องตัวเอง ยังไม่มีบัญชี
  const LEGACY = { username: 'admin', display: 'แม่ค้า', role: 'owner', legacy: true };
  const cookieOf = (req, name) => { const m = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(name + '=')); return m ? decodeURIComponent(m.slice(name.length + 1)) : ''; };
  function actor(req) {
    if (localOnly()) return LEGACY;
    if (auth) {
      const u = auth.fromSession(cookieOf(req, 'oh_session'));
      if (u) return u;
    }
    const h = req.headers.authorization || '';
    if (h.startsWith('Basic ')) {
      const raw = Buffer.from(h.slice(6), 'base64').toString();
      const i = raw.indexOf(':');
      const user = raw.slice(0, i), pass = raw.slice(i + 1);
      if (auth) { const u = auth.verifyBasic(user, pass); if (u) return u; }
      if (cfg.adminPassword && safeEq(pass, cfg.adminPassword)) return LEGACY;
    }
    if (h.startsWith('Bearer ') && cfg.adminPassword && safeEq(h.slice(7), cfg.adminPassword)) return LEGACY;
    return null;
  }
  // กัน CSRF: คำสั่งเขียนต้องเป็น JSON และถ้ามี Origin ต้องเป็นโฮสต์เดียวกัน (คุกกี้เป็น SameSite=Strict อยู่แล้ว)
  const sameOrigin = (req) => {
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) return false;
    const o = req.headers.origin;
    return !o || (() => { try { return new URL(o).host === req.headers.host; } catch { return false; } })();
  };
  function needLogin(req, res, api) {
    if (api) return json(res, 401, { error: 'ยังไม่ได้ล็อกอิน' });
    if (auth && auth.count() && /text\/html/.test(req.headers.accept || '')) { res.writeHead(302, { Location: '/login' }); return res.end(); }
    if (!cfg.adminPassword && !(auth && auth.count())) return json(res, 403, { error: 'forbidden' });
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="order-hub", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('ต้องล็อกอิน');
  }
  const secureCookie = /^https:/.test(cfg.publicUrl || '');

  const RPC = {
    getState: () => null,
    setStatus: (a, id, status) => hub.setStatus(id, status, a.display),
    updateOrder: (a, id, patch) => hub.updateOrder(id, patch, a.display),
    resolveMessage: (a, id, note) => hub.resolveMessage(id, note, a.display),
    linkSlip: (a, messageId, orderId) => hub.linkSlip(messageId, orderId, a.display),
    addMember: (a, m) => hub.addMember(m),
    ingest: (a, input) => ingest({ member: input.member, channel: input.channel || 'manual', text: input.text, image: input.image || null }),
    setReminders: (a, patch) => reminders.configure(patch),
    listUsers: () => needAuth().list(),
    addUser: (a, u) => needAuth().addUser(u),
    setUserRole: (a, id, role) => needAuth().setRole(id, role),
    setUserActive: (a, id, active) => { if (a.id === id && !active) throw new Error('ปิดบัญชีตัวเองไม่ได้'); return needAuth().setActive(id, !!active); },
    resetPassword: (a, id, pw) => { needAuth().setPassword(id, pw); return true; },
    lineBindCode: (a) => { if (!a.id) throw new Error('ต้องล็อกอินด้วยบัญชีผู้ใช้'); return needAuth().createBindCode(a.id); },
  };
  function needAuth() { if (!auth) throw new Error('ระบบบัญชีผู้ใช้ต้องใช้ที่เก็บข้อมูล SQLite'); return auth; }
  const reminders = auth ? new Reminders({ hub, db: store.db, auth, line: lineApi, token: cfg.lineToken, save }) : { configure: () => { throw new Error('ระบบเตือนต้องใช้ SQLite'); }, tick: async () => ({}), start() {}, stop() {} };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (p === '/health') return json(res, 200, { ok: true, ai: ai.enabled(), vision: ai.visionEnabled(), line: !!cfg.lineSecret });
      if (p === '/core.js') return file(res, path.join(__dirname, 'core.js'), 'application/javascript');

      if (p === '/login' && req.method === 'GET') return file(res, path.join(ROOT, 'public', 'login.html'), 'text/html');
      if (p === '/api/login' && req.method === 'POST') {
        if (!auth) return json(res, 400, { error: 'ระบบบัญชีผู้ใช้ต้องใช้ SQLite' });
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
        const { username, password } = JSON.parse((await body(req)).toString() || '{}');
        try {
          const r = auth.login(username, password, req.socket.remoteAddress);
          res.setHeader('Set-Cookie', `oh_session=${r.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${r.maxAge}${secureCookie ? '; Secure' : ''}`);
          return json(res, 200, { user: r.user, home: r.user.role === 'packer' ? '/pack' : '/admin' });
        } catch (e) { return json(res, e.status || 400, { error: e.message }); }
      }
      if (p === '/api/logout' && req.method === 'POST') {
        if (auth) auth.logout(cookieOf(req, 'oh_session'));
        res.setHeader('Set-Cookie', 'oh_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
        return json(res, 200, { ok: true });
      }
      if (p === '/api/me') {
        const a = actor(req);
        return a ? json(res, 200, { user: { username: a.username, display: a.display, role: a.role, roleTh: ROLE_TH[a.role] } }) : json(res, 401, { error: 'ยังไม่ได้ล็อกอิน' });
      }

      if (p === '/' || p === '/admin' || p === '/pack') {
        const a = actor(req);
        if (!a) return needLogin(req, res);
        if (p === '/pack') return file(res, path.join(ROOT, 'public', 'pack.html'), 'text/html');
        if (a.role === 'packer') { res.writeHead(302, { Location: '/pack' }); return res.end(); }
        return file(res, path.join(ROOT, 'public', 'dashboard.html'), 'text/html');
      }
      if (p === '/api/call' && req.method === 'POST') {
        const a = actor(req);
        if (!a) return needLogin(req, res, true);
        if (!sameOrigin(req)) return json(res, 403, { error: 'forbidden' });
        const { method, args = [] } = JSON.parse((await body(req)).toString() || '{}');
        if (!Object.prototype.hasOwnProperty.call(RPC, method)) return json(res, 400, { error: 'ไม่รู้จักคำสั่ง ' + method });
        if (!can(a.role, method)) return json(res, 403, { error: 'บทบาท' + ROLE_TH[a.role] + 'ใช้คำสั่งนี้ไม่ได้' });
        let result;
        try {
          if (a.role === 'packer') packerGuard(hub, method, args);
          result = await RPC[method](a, ...args);
        } catch (e) { return json(res, 400, { error: e.message }); }
        if (method !== 'getState' && method !== 'ingest') save();
        return json(res, 200, { result, state: viewFor(hub.state, a.role), ai: ai.enabled(), me: { username: a.username, display: a.display, role: a.role, roleTh: ROLE_TH[a.role] } });
      }

      let im;
      if ((im = p.match(/^\/api\/image\/(M\d{4,})$/))) {
        const a = actor(req);
        if (!a) return needLogin(req, res, true);
        if (a.role === 'packer') return json(res, 403, { error: 'บทบาทนี้ดูรูปไม่ได้' });
        const m = hub.message(im[1]);
        const buf = m && m.image && m.image.file && imgStore.read(m.image.file);
        if (!buf) return json(res, 404, { error: 'ไม่พบรูป' });
        res.writeHead(200, { 'Content-Type': m.image.mediaType, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
        return res.end(buf);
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
        const { text, image, imageKind } = JSON.parse((await body(req, 8 * 1024 * 1024)).toString() || '{}');
        let img = null;
        if (image) { try { img = images.normalize(image); } catch (e) { return json(res, 400, { error: e.message }); } }
        if ((!text || !String(text).trim()) && !img) return json(res, 400, { error: 'ยังไม่มีข้อความหรือรูป' });
        const r = await ingest({ member: mem.id, channel: 'web', text: String(text || '').slice(0, 5000), image: img ? { kind: imageKind === 'chat' ? 'chat' : 'slip', guessed: false } : null }, img);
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
      const staff = auth && msg.text.trim().match(/^(?:ผูก|bind)\s+(\d{6})$/i);
      if (staff) {
        const u = auth.consumeBindCode(staff[1], uid);
        return say(u ? `ผูก LINE นี้กับบัญชี ${u.display} (${u.roleTh}) แล้ว จะได้รับการเตือนงานค้างที่นี่` : 'รหัสไม่ถูกต้องหรือหมดอายุ ขอรหัสใหม่ในแดชบอร์ด');
      }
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
      const raw = await lineApi.getImage(msg.id, cfg.lineToken);
      if (raw) { try { image = images.normalize({ base64: raw.base64 }); } catch (e) { console.warn('[line] รูปใช้ไม่ได้:', e.message); } }
      // LINE ไม่บอกว่ารูปเป็นสลิปหรือแคปแชต ให้ตัวอ่านรูปตัดสิน; ถ้าไม่มีตัวอ่านรูป รูปจะรอให้คนดู ไม่ตัดเป็นชำระแล้วเอง
      imageMeta = { kind: 'slip', guessed: true, lineMessageId: msg.id };
    }
    const r = await ingest({ member: mem ? mem.id : null, channel: 'line', text: msg.text || '', image: imageMeta, externalId: 'line:' + msg.id }, image);
    const tail = mem ? '' : '\n(LINE นี้ยังไม่ได้ผูกรหัสลูกทีม พิมพ์ "รหัส T01" โดยใช้รหัสของคุณ)';
    return say(r.reply + tail);
  }

  const server = http.createServer(handle);
  return { server, hub, store, auth, reminders, config: cfg };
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
  const { server, config: cfg, auth, reminders } = createApp();
  if (!cfg.adminPassword && !(auth && auth.count()) && !['127.0.0.1', 'localhost', '::1'].includes(cfg.host)) {
    console.error('เปิดให้คนนอกเข้าได้ต้องมีบัญชีผู้ใช้ (npm run user -- add ...) หรือตั้ง ADMIN_PASSWORD (ยาว 8 ตัวขึ้นไป) ก่อน');
    process.exit(1);
  }
  reminders.start();
  server.listen(cfg.port, cfg.host, () => {
    console.log(`Order Hub เปิดที่ http://${cfg.host}:${cfg.port}/admin  (AI: ${ai.enabled() ? ai.MODEL() : 'ปิด ใช้กติกา'})`);
  });
}

module.exports = { createApp };
