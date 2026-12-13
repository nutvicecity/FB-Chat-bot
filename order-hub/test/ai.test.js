const test = require('node:test');
const assert = require('node:assert');
const { toParsed, parse, parseText } = require('../src/ai');
const P = require('../data/seed.json').products;

test('ผลจาก AI ถูกตรวจซ้ำ: รหัสสินค้าแปลก ๆ ไม่ถูกยอมรับ', () => {
  const r = toParsed({ kind: 'order', slip: { isSlip: false, amount: null }, orders: [{ customerName: 'ก ข', phone: '081-222-3333', address: '1 ถ.สุขุมวิท แขวงคลองเตย เขตคลองเตย กทม 10110', postcode: '', items: [{ productId: 'P01', qty: 2 }, { productId: 'P99', qty: 1 }], unknownItems: [], payment: 'transfer', note: '' }] }, P);
  const o = r.orders[0];
  assert.equal(o.phone, '0812223333');
  assert.equal(o.postcode, '10110');
  assert.deepEqual(o.items, [{ productId: 'P01', qty: 2 }]);
  assert.deepEqual(o.unknownItems, ['P99']);
  assert.ok(o.missing.length);
  assert.equal(r.parser, 'ai');
});

const okJson = (obj) => async (url, init) => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(obj) } }] }), _req: { url, init } });
const ORDER = { kind: 'order', slip: { isSlip: false, amount: null }, orders: [{ customerName: 'ก ข', phone: '0812223333', address: '1 ถ.สุขุมวิท แขวงคลองเตย เขตคลองเตย กทม 10110', postcode: '10110', items: [{ productId: 'P01', qty: 1 }], unknownItems: [], payment: 'cod', note: '' }] };

test('DeepSeek: ส่งข้อความไป chat/completions แบบ JSON mode และตรวจผลซ้ำ', async () => {
  process.env.DEEPSEEK_API_KEY = 'k';
  let seen;
  const f = async (url, init) => { seen = { url, init }; return okJson(ORDER)(url, init); };
  const r = await parse({ text: 'x', products: P }, f);
  assert.equal(seen.url, 'https://api.deepseek.com/chat/completions');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'deepseek-chat');
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(seen.init.headers.Authorization, 'Bearer k');
  assert.equal(r.parser, 'ai');
  assert.equal(r.orders[0].items[0].productId, 'P01');
  delete process.env.DEEPSEEK_API_KEY;
});

test('DeepSeek พัง/ตอบไม่ใช่ JSON: ใช้กติกาแทน ไม่ throw', async () => {
  process.env.DEEPSEEK_API_KEY = 'k';
  const bad = async () => ({ ok: false, status: 500 });
  const r = await parse({ text: 'ชื่อ ก ข 0812223333 กันแดด 1', products: P }, bad);
  assert.equal(r.parser, 'rules');
  const junk = async () => ({ ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'not json' } }] }) });
  assert.equal((await parse({ text: 'ก', products: P }, junk)).parser, 'rules');
  delete process.env.DEEPSEEK_API_KEY;
});

test('รูปไม่ถูกส่งให้ DeepSeek: ไม่มีตัวอ่านรูปก็ใช้กติกา; มี VISION_* ก็ส่งรูป', async () => {
  process.env.DEEPSEEK_API_KEY = 'k';
  let calls = 0;
  const f = async (u, i) => { calls++; return okJson({ kind: 'slip', orders: [], slip: { isSlip: true, amount: 590 } })(u, i); };
  const img = { mediaType: 'image/jpeg', base64: 'AAAA' };
  const r1 = await parse({ text: '', image: img, imageMeta: { kind: 'slip', guessed: true }, products: P }, f);
  assert.equal(calls, 0);
  assert.equal(r1.parser, 'rules');
  Object.assign(process.env, { VISION_API_KEY: 'v', VISION_BASE_URL: 'https://vision.example/v1', VISION_MODEL: 'vm' });
  let seen;
  const g = async (u, i) => { seen = { u, i }; return f(u, i); };
  const r2 = await parse({ text: '', image: img, products: P }, g);
  assert.equal(seen.u, 'https://vision.example/v1/chat/completions');
  assert.equal(JSON.parse(seen.i.body).messages[1].content[0].type, 'image_url');
  assert.equal(r2.slip.amount, 590);
  for (const k of ['DEEPSEEK_API_KEY', 'VISION_API_KEY', 'VISION_BASE_URL', 'VISION_MODEL']) delete process.env[k];
});
