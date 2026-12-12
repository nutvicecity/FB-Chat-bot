// ตรรกะการคุยรับออเดอร์ (state machine) — ไม่แตะเครือข่าย ทดสอบง่าย
// handle() คืน { replies: [{text, quick}], order?: {...} }

const baht = n => `฿${n.toLocaleString('en-US')}`;
const cartTotal = cart => cart.reduce((s, i) => s + i.price * i.qty, 0);
const cartText = cart =>
  cart.map(i => `• ${i.name} x${i.qty} = ${baht(i.price * i.qty)}`).join('\n') +
  `\nรวม ${baht(cartTotal(cart))}`;

const MAIN_QUICK = [
  { title: '🛍 ดูสินค้า', payload: 'MENU' },
  { title: '🧺 ตะกร้า', payload: 'CART' },
  { title: '✅ สั่งซื้อ', payload: 'CHECKOUT' },
];

function menuReply(products, cart) {
  const list = products.map((p, i) => `${i + 1}. ${p.name} - ${baht(p.price)}`).join('\n');
  return {
    text: `สินค้าของเรา 👇\n${list}\n\nกดเลือกสินค้าด้านล่าง หรือพิมพ์เลขสินค้าได้เลยค่ะ`,
    quick: [
      ...products.map(p => ({ title: p.name, payload: `ADD:${p.id}` })),
      ...(cart.length ? [{ title: '✅ สั่งซื้อ', payload: 'CHECKOUT' }] : []),
    ],
  };
}

const isPhone = s => /^0\d{8,9}$/.test(s.replace(/[-\s]/g, ''));

function handle({ session, products, input }) {
  const s = { step: 'idle', cart: [], ...session, cart: [...(session.cart || [])] };
  const text = (input.text || '').trim();
  let cmd = input.payload || '';
  const out = { session: s, replies: [] };
  const say = (text, quick) => out.replies.push({ text, quick });

  // แปลงข้อความอิสระเป็นคำสั่งกลาง
  const freeText = ['ask_name', 'ask_phone', 'ask_address'].includes(s.step);
  if (!cmd && freeText) {
    if (/^(ยกเลิก|เริ่มใหม่|cancel|reset)$/i.test(text)) cmd = 'CANCEL'; // ช่วงกรอกข้อมูล รับเฉพาะคำสั่งยกเลิกแบบตรงตัว
  } else if (!cmd) {
    if (/^(เมนู|สินค้า|menu|สวัสดี|หวัดดี|hi|hello|เริ่ม)/i.test(text)) cmd = 'MENU';
    else if (/^(ตะกร้า|cart)/i.test(text)) cmd = 'CART';
    else if (/^(สั่ง|สั่งซื้อ|เช็คเอาท์|checkout)/i.test(text)) cmd = 'CHECKOUT';
    else if (/^(ยกเลิก|เริ่มใหม่|cancel|reset)/i.test(text)) cmd = 'CANCEL';
  }

  if (cmd === 'CANCEL') {
    s.step = 'idle'; s.cart = []; delete s.pending; delete s.customer;
    say('ยกเลิกเรียบร้อยค่ะ พิมพ์ "เมนู" เพื่อเริ่มสั่งใหม่ได้เลย', MAIN_QUICK);
    return out;
  }
  if (cmd === 'MENU') {
    s.step = 'browsing'; delete s.pending;
    const m = menuReply(products, s.cart);
    say(m.text, m.quick);
    return out;
  }
  if (cmd === 'CART') {
    if (!s.cart.length) say('ตะกร้ายังว่างอยู่ค่ะ พิมพ์ "เมนู" เพื่อดูสินค้า', MAIN_QUICK);
    else say(`🧺 ตะกร้าของคุณ\n${cartText(s.cart)}`, [
      { title: '✅ สั่งซื้อ', payload: 'CHECKOUT' },
      { title: '➕ เพิ่มสินค้า', payload: 'MENU' },
      { title: '🗑 ยกเลิก', payload: 'CANCEL' },
    ]);
    return out;
  }
  if (cmd === 'CHECKOUT') {
    if (!s.cart.length) { say('ตะกร้ายังว่างอยู่ค่ะ เลือกสินค้าก่อนนะคะ', MAIN_QUICK); s.step = 'browsing'; return out; }
    s.step = 'ask_name'; s.customer = {};
    say(`${cartText(s.cart)}\n\nขอทราบ ชื่อ-นามสกุล ผู้รับด้วยค่ะ`);
    return out;
  }
  if (cmd.startsWith('ADD:')) {
    const p = products.find(x => x.id === cmd.slice(4));
    if (p) {
      s.step = 'ask_qty'; s.pending = p.id;
      say(`${p.name} (${baht(p.price)}) ต้องการกี่ชิ้นคะ? พิมพ์ตัวเลขได้เลย`,
        [1, 2, 3, 5].map(n => ({ title: String(n), payload: `QTY:${n}` })));
      return out;
    }
  }

  switch (s.step) {
    case 'browsing': {
      const n = Number(text);
      const p = Number.isInteger(n) ? products[n - 1] : products.find(x => text && x.name.includes(text));
      if (p) return handle({ session: s, products, input: { payload: `ADD:${p.id}` } });
      break;
    }
    case 'ask_qty': {
      const q = cmd.startsWith('QTY:') ? Number(cmd.slice(4)) : Number(text);
      if (!Number.isInteger(q) || q < 1 || q > 99) { say('กรุณาพิมพ์จำนวนเป็นตัวเลข 1-99 ค่ะ'); return out; }
      const p = products.find(x => x.id === s.pending);
      const ex = s.cart.find(i => i.id === p.id);
      if (ex) ex.qty += q; else s.cart.push({ id: p.id, name: p.name, price: p.price, qty: q });
      delete s.pending; s.step = 'browsing';
      say(`เพิ่ม ${p.name} x${q} แล้วค่ะ\n\n${cartText(s.cart)}`, [
        { title: '✅ สั่งซื้อ', payload: 'CHECKOUT' },
        { title: '➕ เพิ่มสินค้า', payload: 'MENU' },
      ]);
      return out;
    }
    case 'ask_name':
      if (text.length < 2) { say('ขอชื่อ-นามสกุลผู้รับด้วยค่ะ'); return out; }
      s.customer.name = text; s.step = 'ask_phone';
      say('เบอร์โทรศัพท์ติดต่อคะ? (เช่น 0812345678)');
      return out;
    case 'ask_phone':
      if (!isPhone(text)) { say('เบอร์โทรไม่ถูกต้อง กรุณาพิมพ์เบอร์ 9-10 หลัก เช่น 0812345678'); return out; }
      s.customer.phone = text.replace(/[-\s]/g, ''); s.step = 'ask_address';
      say('ที่อยู่จัดส่งคะ? (บ้านเลขที่ ถนน ตำบล อำเภอ จังหวัด รหัสไปรษณีย์)');
      return out;
    case 'ask_address':
      if (text.length < 10) { say('ที่อยู่สั้นไปค่ะ รบกวนพิมพ์ให้ครบถ้วนนะคะ'); return out; }
      s.customer.address = text; s.step = 'confirm';
      say(`ตรวจสอบออเดอร์ค่ะ\n${cartText(s.cart)}\n\n👤 ${s.customer.name}\n📞 ${s.customer.phone}\n📍 ${s.customer.address}\n\nยืนยันสั่งซื้อไหมคะ?`, [
        { title: '✅ ยืนยัน', payload: 'CONFIRM' },
        { title: '❌ ยกเลิก', payload: 'CANCEL' },
      ]);
      return out;
    case 'confirm':
      if (cmd === 'CONFIRM' || /^(ยืนยัน|ตกลง|ok|yes|ใช่)/i.test(text)) {
        out.order = { items: s.cart, total: cartTotal(s.cart), customer: s.customer };
        s.step = 'idle'; s.cart = []; delete s.customer;
        out.confirmText = true; // server จะเติมเลขออเดอร์
        return out;
      }
      say('กดปุ่ม "ยืนยัน" หรือ "ยกเลิก" ด้านล่างได้เลยค่ะ', [
        { title: '✅ ยืนยัน', payload: 'CONFIRM' },
        { title: '❌ ยกเลิก', payload: 'CANCEL' },
      ]);
      return out;
  }

  say('สวัสดีค่ะ 😊 ยินดีต้อนรับ! พิมพ์ "เมนู" เพื่อดูสินค้าและสั่งซื้อได้เลยค่ะ', MAIN_QUICK);
  return out;
}

const orderConfirmText = o =>
  `🎉 รับออเดอร์เลขที่ ${o.id} เรียบร้อยแล้วค่ะ\n${cartText(o.items)}\n\nทางร้านจะติดต่อกลับเพื่อแจ้งยอดโอน/การจัดส่งนะคะ ขอบคุณที่อุดหนุนค่ะ 💕`;
const adminText = o =>
  `🔔 ออเดอร์ใหม่ ${o.id}\n${cartText(o.items)}\n👤 ${o.customer.name} 📞 ${o.customer.phone}\n📍 ${o.customer.address}`;

module.exports = { handle, orderConfirmText, adminText };
