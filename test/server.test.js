const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbbot-'));
process.env.DATA_DIR = dir;
process.env.APP_SECRET = 'sec';
process.env.ADMIN_TOKEN = 'adm';
process.env.VERIFY_TOKEN = 'ver';
process.env.PAGE_ACCESS_TOKEN = 'tok';

const sent = [];
global.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true }; };
const { server, loadProducts, isAdmin, enqueue } = require('../src/server');

test('falls back to example products when products.json is missing', () => {
  assert.equal(loadProducts(dir)[0].id, 'p1');
  fs.writeFileSync(path.join(dir, 'products.json'), '[{"id":"x","name":"ข้าว","price":50}]');
  assert.equal(loadProducts(dir)[0].id, 'x');
  fs.unlinkSync(path.join(dir, 'products.json'));
});

test('admin auth accepts bearer and basic, rejects wrong', () => {
  const r = h => ({ headers: { authorization: h } });
  assert.ok(isAdmin(r('Bearer adm'), 'adm'));
  assert.ok(isAdmin(r('Basic ' + Buffer.from('any:adm').toString('base64')), 'adm'));
  assert.ok(!isAdmin(r('Bearer nope'), 'adm'));
  assert.ok(!isAdmin(r(undefined), 'adm'));
  assert.ok(!isAdmin(r('Bearer adm'), ''));
});

test('enqueue runs jobs for one customer in order', async () => {
  const order = [];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await Promise.all([
    enqueue('u', async () => { await wait(20); order.push(1); }),
    enqueue('u', async () => { order.push(2); }),
  ]);
  assert.deepEqual(order, [1, 2]);
});

test('webhook end to end: verify, signed message, order, admin page', async () => {
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    let res = await fetchReal(`${base}/webhook?hub.mode=subscribe&hub.verify_token=ver&hub.challenge=42`);
    assert.equal(res.status, 200); assert.equal(res.body, '42');

    const post = async (msg) => {
      const body = JSON.stringify({ object: 'page', entry: [{ messaging: [{ sender: { id: 'c1' }, message: msg }] }] });
      const sig = 'sha256=' + crypto.createHmac('sha256', 'sec').update(body).digest('hex');
      const r = await fetchReal(`${base}/webhook`, { method: 'POST', body, headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' } });
      await new Promise(r => setTimeout(r, 30));
      return r;
    };
    assert.equal((await fetchReal(`${base}/webhook`, { method: 'POST', body: '{}', headers: { 'x-hub-signature-256': 'sha256=bad' } })).status, 403);
    for (const text of ['เมนู', '1', '2', 'สั่งซื้อ', 'สมชาย ใจดี', '0812345678', '99/1 ถ.สุขุมวิท กรุงเทพ 10110', 'ยืนยัน']) {
      assert.equal((await post({ text })).status, 200);
    }
    assert.match(sent.at(-1).message.text, /A0001/);

    assert.equal((await fetchReal(`${base}/admin`)).status, 401);
    const auth = 'Basic ' + Buffer.from('x:adm').toString('base64');
    assert.match((await fetchReal(`${base}/admin`, { headers: { authorization: auth } })).body, /ออเดอร์/);
    const orders = JSON.parse((await fetchReal(`${base}/admin/orders`, { headers: { authorization: auth } })).body);
    assert.equal(orders[0].total, 200);
    assert.equal(orders[0].customer.name, 'สมชาย ใจดี');
  } finally { server.close(); }
});

// fetch ถูก mock ไว้สำหรับ Send API จึงยิง HTTP เองด้วยโมดูล http
function fetchReal(url, { method = 'GET', body, headers = {} } = {}) {
  const http = require('http');
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', reject); if (body) req.write(body); req.end();
  });
}
