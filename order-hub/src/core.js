/*
 * Order Hub core: ตัวอ่านออเดอร์ภาษาไทย และกติกาทั้งหมดของกล่องออเดอร์
 * ใช้ได้ทั้งใน Node (require) และในเบราว์เซอร์ (window.OrderHub)
 * ไม่มี dependency และไม่ยุ่งกับไฟล์หรือเครือข่าย ฝั่งที่เรียกเป็นคนเก็บ state
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OrderHub = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;

  const STATUS = {
    incomplete: 'ข้อมูลไม่ครบ',
    awaiting_payment: 'รอชำระ',
    paid: 'ชำระแล้ว',
    packed: 'แพ็กแล้ว',
    shipped: 'ส่งแล้ว',
    done: 'สำเร็จ',
    cancelled: 'ยกเลิก',
    returned: 'ตีกลับ',
  };
  const STATUS_ORDER = ['incomplete', 'awaiting_payment', 'paid', 'packed', 'shipped', 'done', 'cancelled', 'returned'];
  const OPEN_STATUSES = ['incomplete', 'awaiting_payment', 'paid', 'packed'];

  // เวลาที่ยอมให้ค้างในแต่ละสถานะก่อนขึ้นแดง
  const DEFAULT_SETTINGS = {
    shopName: 'ร้านตัวอย่าง',
    shippingFee: 40,
    freeShippingFrom: 1000,
    slipWindowMinutes: 30,
    duplicateWindowHours: 24,
    autoConfidence: 0.8,
    commissionRate: 0.1,
    limits: { incomplete: 30, awaiting_payment: 24 * 60, paid: 2 * 60, packed: 24 * 60 },
    unreadMessageMinutes: 30,
  };

  // ---------- ตัวช่วยข้อความ ----------
  const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
  function normalize(text) {
    return String(text || '')
      .replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)))
      .replace(/[​-‍﻿]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t ]+/g, ' ');
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lines = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);

  const PHONE_RE = /(?:\+?66[\s-]?|0)([689])(\d(?:[\s-]?\d){7})(?!\d)/g;
  function findPhones(text) {
    const out = [];
    let m;
    PHONE_RE.lastIndex = 0;
    while ((m = PHONE_RE.exec(text))) {
      out.push({ phone: '0' + m[1] + m[2].replace(/\D/g, ''), index: m.index, end: m.index + m[0].length });
    }
    return out;
  }
  function findPostcode(text) {
    const noPhone = text.replace(PHONE_RE, ' ');
    const m = noPhone.match(/(?:^|[^\d])([1-9]\d{4})(?!\d)/);
    return m ? m[1] : '';
  }

  const ADDRESS_HINT = /(ที่อยู่|บ้านเลขที่|หมู่|ม\.\s*\d|ซ\.|ซอย|ถ\.|ถนน|ต\.|ตำบล|แขวง|อ\.|อำเภอ|เขต|จ\.|จังหวัด|กทม|กรุงเทพ|หมู่บ้าน|คอนโด|อาคาร|ห้อง|\b\d+\/\d+\b)/;
  const PAY_TRANSFER = /(โอนแล้ว|โอนเงินแล้ว|โอน\s*\d|สลิป|ชำระแล้ว|จ่ายแล้ว|โอนมาแล้ว|โอนค่ะ|โอนครับ|^โอน$)/;
  const PAY_COD = /(เก็บปลายทาง|เก็บเงินปลายทาง|ปลายทาง|\bcod\b)/i;
  const UNIT = '(?:ชิ้น|ขวด|กล่อง|ก้อน|หลอด|ซอง|แพ็ค|แพค|ชุด|อัน|แท่ง|กระปุก|ตลับ|เซ็ต|เซต)';
  const SEPARATOR = /^(?:[-=_*~]{3,}|ออเดอร์\s*(?:ที่)?\s*\d+\s*[:.)]?|order\s*#?\d+|#\d+|\d+\s*[).]\s*$)$/i;

  // ---------- จับคู่สินค้า ----------
  function buildMatchers(products) {
    const list = [];
    for (const p of products || []) {
      const names = [p.name].concat(p.aliases || []);
      for (const n of names) if (n && n.trim()) list.push({ alias: normalize(n).trim().toLowerCase(), product: p });
    }
    list.sort((a, b) => b.alias.length - a.alias.length);
    return list;
  }

  function qtyAround(lower, start, end) {
    const after = lower.slice(end, end + 24);
    let m = after.match(new RegExp('^\\s*(?:x|×|\\*|จำนวน|=)?\\s*(\\d{1,3})(?!\\d)\\s*' + UNIT + '?'));
    if (m && !/^\s*\d{1,3}\s*(?:บาท|฿|\.-)/.test(after)) return { qty: +m[1], end: end + m[0].length };
    const before = lower.slice(Math.max(0, start - 14), start);
    m = before.match(new RegExp('(?:^|\\s)(\\d{1,3})\\s*' + UNIT + '?\\s*$'));
    if (m) return { qty: +m[1], start: start - m[0].length + (m[0].startsWith(' ') ? 1 : 0) };
    return { qty: 1 };
  }

  function matchItems(text, matchers) {
    const lower = text.toLowerCase();
    const taken = new Array(lower.length).fill(false);
    const items = [];
    for (const { alias, product } of matchers) {
      let from = 0;
      for (;;) {
        const i = lower.indexOf(alias, from);
        if (i < 0) break;
        from = i + alias.length;
        let free = true;
        for (let k = i; k < i + alias.length; k++) if (taken[k]) { free = false; break; }
        if (!free) continue;
        const q = qtyAround(lower, i, i + alias.length);
        for (let k = q.start != null ? q.start : i; k < (q.end || i + alias.length); k++) taken[k] = true;
        const ex = items.find((x) => x.productId === product.id);
        if (ex) ex.qty += q.qty;
        else items.push({ productId: product.id, name: product.name, qty: q.qty, price: product.price });
      }
    }
    return { items, taken };
  }

  // บรรทัดที่หน้าตาเหมือนรายการสินค้า แต่ไม่ตรงกับสินค้าในร้าน
  function unknownItemLines(block, matchers) {
    const out = [];
    for (const l of lines(block)) {
      const n = l.toLowerCase();
      if (matchers.some((m) => n.includes(m.alias))) continue;
      if (findPhones(l).length || ADDRESS_HINT.test(l) || /^(ชื่อ|คุณ|ที่อยู่|โทร|เบอร์|หมายเหตุ)/.test(l)) continue;
      if (new RegExp('(?:x|×|\\*)\\s*\\d{1,3}\\b|\\d{1,3}\\s*' + UNIT).test(n)) out.push(l);
    }
    return out;
  }

  // ---------- แยกหลายออเดอร์ในข้อความเดียว ----------
  function splitOrders(text) {
    const ls = text.split('\n');
    const blocks = [];
    let cur = [];
    let sawSep = false;
    for (const raw of ls) {
      const l = raw.trim();
      if (SEPARATOR.test(l)) { sawSep = true; if (cur.join('').trim()) blocks.push(cur.join('\n')); cur = []; continue; }
      cur.push(raw);
    }
    if (cur.join('').trim()) blocks.push(cur.join('\n'));
    if (sawSep && blocks.length > 1) return blocks;

    // ไม่มีเส้นคั่น แต่มีเบอร์โทรหลายเบอร์ ลองแยกด้วยบรรทัดว่าง
    const phones = new Set(findPhones(text).map((p) => p.phone));
    if (phones.size < 2) return [text];
    const paras = text.split(/\n\s*\n/).filter((p) => p.trim());
    const merged = [];
    for (const p of paras) {
      const hasPhone = findPhones(p).length > 0;
      if (merged.length && !hasPhone) merged[merged.length - 1] += '\n' + p;
      else if (merged.length && hasPhone && findPhones(merged[merged.length - 1]).length === 0) merged[merged.length - 1] += '\n' + p;
      else merged.push(p);
    }
    return merged.length > 1 ? merged : [text];
  }

  // ---------- อ่านหนึ่งออเดอร์ ----------
  function parseBlock(block, matchers) {
    const ls = lines(block);
    const phones = findPhones(block);
    const phone = phones.length ? phones[0].phone : '';
    const { items } = matchItems(block, matchers);
    const unknown = unknownItemLines(block, matchers);

    let name = '';
    let address = '';
    let note = '';
    const used = new Set();
    ls.forEach((l, i) => {
      let m;
      if ((m = l.match(/^(?:ชื่อ(?:ลูกค้า|ผู้รับ)?|ผู้รับ|ลูกค้า)\s*[:：-]?\s*(.+)$/))) { name = stripPhone(m[1]); used.add(i); }
      else if ((m = l.match(/^หมายเหตุ\s*[:：-]?\s*(.*)$/))) { note = m[1]; used.add(i); }
    });
    // ที่อยู่: เริ่มที่บรรทัด "ที่อยู่" แล้วต่อบรรทัดถัดไปที่ยังดูเป็นที่อยู่
    let ai = ls.findIndex((l) => /^ที่อยู่/.test(l));
    if (ai >= 0) {
      const parts = [ls[ai].replace(/^ที่อยู่(?:จัดส่ง)?\s*[:：-]?\s*/, '')];
      used.add(ai);
      for (let j = ai + 1; j < ls.length; j++) {
        const l = ls[j];
        if (used.has(j) || !(ADDRESS_HINT.test(l) || /^\d{5}$/.test(l)) || lineIsItem(l, matchers)) break;
        parts.push(l); used.add(j);
      }
      address = stripPhone(parts.join(' '));
    } else {
      const addrLines = [];
      ls.forEach((l, i) => {
        if (used.has(i) || lineIsItem(l, matchers)) return;
        if (ADDRESS_HINT.test(l) || /(?:^|\D)[1-9]\d{4}(?:\D|$)/.test(l.replace(PHONE_RE, ' '))) { addrLines.push(stripPhone(l)); used.add(i); }
      });
      address = addrLines.join(' ').trim();
    }

    // ข้อความบรรทัดเดียว: ชื่ออยู่หน้าเบอร์ ที่อยู่อยู่หลังเบอร์จนถึงสินค้าชิ้นแรก
    if (ls.length <= 2 && phones.length) {
      const flat = block.replace(/\n/g, ' ');
      const p = findPhones(flat)[0];
      const head = flat.slice(0, p.index).replace(/^(ชื่อ|คุณ)\s*[:：-]?\s*/, '').trim();
      if (!name && head && head.length <= 40 && !lineIsItem(head, matchers)) name = head;
      if (!address || address === stripPhone(flat)) {
        const rest = flat.slice(p.end);
        const cut = firstItemIndex(rest, matchers);
        const cand = (cut >= 0 ? rest.slice(0, cut) : rest).replace(PAY_COD, '').replace(PAY_TRANSFER, '').trim();
        if (cand && (ADDRESS_HINT.test(cand) || findPostcode(cand))) address = cand.replace(/^ที่อยู่\s*[:：-]?\s*/, '');
      }
    }
    if (!name) {
      // บรรทัดแรกที่ไม่ใช่เบอร์ ที่อยู่ หรือสินค้า
      for (let i = 0; i < ls.length; i++) {
        const l = ls[i];
        if (used.has(i) || lineIsItem(l, matchers) || ADDRESS_HINT.test(l) || PAY_COD.test(l) || PAY_TRANSFER.test(l)) continue;
        const cand = stripPhone(l).replace(/^(คุณ|โทร|เบอร์)\s*[:：-]?\s*/, '').trim();
        if (cand && cand.length <= 40 && !/\d{3,}/.test(cand)) { name = cand; break; }
      }
    }

    const payment = PAY_COD.test(block) ? 'cod' : PAY_TRANSFER.test(block) ? 'transfer' : 'unknown';
    return {
      customerName: clean(name),
      phone,
      address: clean(address),
      postcode: findPostcode(address || block),
      items,
      unknownItems: unknown,
      payment,
      note: clean(note),
    };
  }
  function stripPhone(s) { return String(s).replace(PHONE_RE, ' ').replace(/(?:โทร|เบอร์)\s*[:：.]?\s*$/, '').replace(/\s+/g, ' ').trim(); }
  function clean(s) { return String(s || '').replace(/^[\s,:：-]+|[\s,:：-]+$/g, '').replace(/\s+/g, ' '); }
  function lineIsItem(l, matchers) { const n = l.toLowerCase(); return matchers.some((m) => n.includes(m.alias)); }
  function firstItemIndex(s, matchers) {
    const n = s.toLowerCase();
    let best = -1;
    for (const m of matchers) { const i = n.indexOf(m.alias); if (i >= 0 && (best < 0 || i < best)) best = i; }
    if (best < 0) return -1;
    const before = n.slice(Math.max(0, best - 10), best).match(new RegExp('(?:^|\\s)(\\d{1,3})\\s*' + UNIT + '?\\s*$'));
    return before ? best - before[0].length + (/^\s/.test(before[0]) ? 1 : 0) : best;
  }

  function scoreOrder(o) {
    const missing = [];
    let score = 1;
    if (!o.customerName) { missing.push('ชื่อลูกค้า'); score -= 0.25; }
    if (!o.phone) { missing.push('เบอร์โทร'); score -= 0.35; }
    if (!o.address || o.address.length < 12) { missing.push('ที่อยู่'); score -= 0.3; }
    else if (!o.postcode) { missing.push('รหัสไปรษณีย์'); score -= 0.1; }
    if (!o.items.length) { missing.push('รายการสินค้า'); score -= 0.5; }
    if (o.unknownItems && o.unknownItems.length) { missing.push('สินค้าที่ไม่รู้จัก: ' + o.unknownItems.join(', ')); score -= 0.3; }
    return { confidence: Math.max(0, Math.round(score * 100) / 100), missing };
  }

  // ---------- สลิป ----------
  function readSlipText(text) {
    const t = normalize(text);
    const amt = t.match(/(?:โอน|ยอด|จำนวน(?:เงิน)?|amount)\s*[:：]?\s*([\d,]+(?:\.\d{1,2})?)/i) || t.match(/([\d,]+(?:\.\d{1,2})?)\s*(?:บาท|฿|thb)/i);
    return { amount: amt ? Number(amt[1].replace(/,/g, '')) : null };
  }

  /**
   * อ่านข้อความหนึ่งข้อความ คืนค่ารูปเดียวกับที่ตัวอ่าน AI คืน
   * { orders: [...], slip: {isSlip, amount} | null, kind: 'order'|'slip'|'other' }
   */
  function parseMessage(text, products, image) {
    const t = normalize(text);
    const matchers = buildMatchers(products);
    const blocks = splitOrders(t);
    const orders = blocks
      .map((b) => parseBlock(b, matchers))
      .filter((o) => o.phone || ((o.items.length || o.unknownItems.length) && o.address));
    const looksLikeSlip = (image && image.kind === 'slip') || (!orders.length && /สลิป|โอนแล้ว|โอนเงิน/.test(t));
    let slip = null;
    if (looksLikeSlip) {
      const fromText = readSlipText(t);
      slip = { isSlip: true, amount: image && image.amount != null ? Number(image.amount) : fromText.amount };
    }
    orders.forEach((o) => Object.assign(o, scoreOrder(o)));
    const kind = orders.length ? 'order' : slip ? 'slip' : 'other';
    return { orders, slip, kind, parser: 'rules' };
  }

  // ---------- กล่องออเดอร์ ----------
  function emptyState(seed) {
    return {
      version: 1,
      settings: Object.assign({}, DEFAULT_SETTINGS, (seed && seed.settings) || {}),
      seq: { message: 0, order: 0, event: 0 },
      products: (seed && seed.products) || [],
      members: (seed && seed.members) || [],
      messages: [],
      orders: [],
      events: [],
    };
  }

  function pad(n, w) { return String(n).padStart(w, '0'); }
  function dayKey(ts, tzOffsetMin) { const d = new Date(ts + (tzOffsetMin || 420) * MIN); return d.toISOString().slice(0, 10); }

  class Hub {
    constructor(state) { this.state = state || emptyState(); }

    now() { return Date.now(); }
    log(type, data, at) {
      const s = this.state;
      s.seq.event += 1;
      s.events.push(Object.assign({ id: s.seq.event, type, at: at || this.now() }, data));
      if (s.events.length > 5000) s.events.splice(0, s.events.length - 5000);
    }
    member(idOrCode) {
      return this.state.members.find((m) => m.id === idOrCode || m.code === idOrCode || m.lineUserId === idOrCode || m.token === idOrCode) || null;
    }
    order(id) { return this.state.orders.find((o) => o.id === id) || null; }
    message(id) { return this.state.messages.find((m) => m.id === id) || null; }

    // ขั้นที่ 1: เก็บข้อความต้นฉบับทันที ก่อนอ่านอะไรทั้งนั้น
    receive({ member, channel, text, image, receivedAt, externalId }) {
      const s = this.state;
      if (externalId) {
        const seen = s.messages.find((m) => m.externalId === externalId);
        if (seen) return seen;
      }
      const mem = member ? this.member(member) : null;
      s.seq.message += 1;
      const msg = {
        id: 'M' + pad(s.seq.message, 4),
        memberId: mem ? mem.id : null,
        channel: channel || 'manual',
        text: String(text || ''),
        image: image || null,
        receivedAt: receivedAt || this.now(),
        externalId: externalId || null,
        state: 'received',
        orderIds: [],
        problems: [],
      };
      s.messages.push(msg);
      this.log('message.received', { messageId: msg.id, memberId: msg.memberId }, msg.receivedAt);
      return msg;
    }

    // ขั้นที่ 2: เอาผลการอ่าน (จากกติกาหรือ AI) มาสร้างออเดอร์
    process(messageId, parsed) {
      const s = this.state;
      const msg = this.message(messageId);
      if (!msg) throw new Error('ไม่พบข้อความ ' + messageId);
      if (msg.state === 'processed') return this.resultFor(msg);
      parsed = parsed || parseMessage(msg.text, s.products, msg.image);
      msg.parser = parsed.parser || 'rules';
      msg.kind = parsed.kind;
      const at = msg.receivedAt;

      for (const p of parsed.orders || []) {
        const items = (p.items || []).map((it) => {
          const prod = s.products.find((x) => x.id === it.productId);
          return { productId: it.productId || null, name: prod ? prod.name : it.name, qty: Math.max(1, it.qty | 0), price: prod ? prod.price : Number(it.price) || 0 };
        });
        const score = p.missing ? { confidence: p.confidence, missing: p.missing } : scoreOrder(Object.assign({}, p, { items }));
        s.seq.order += 1;
        const o = {
          id: 'A' + pad(s.seq.order, 4),
          messageId: msg.id,
          memberId: msg.memberId,
          channel: msg.channel,
          createdAt: at,
          updatedAt: at,
          statusAt: at,
          customerName: p.customerName || '',
          phone: p.phone || '',
          address: p.address || '',
          postcode: p.postcode || '',
          items,
          note: p.note || '',
          payment: { method: p.payment || 'unknown', slipMessageId: null, amount: null, mismatch: false },
          confidence: score.confidence,
          missing: score.missing,
          flags: [],
          status: 'awaiting_payment',
          trackingNo: '',
          history: [],
        };
        this.recalc(o);
        if (score.missing.length || score.confidence < s.settings.autoConfidence) o.status = 'incomplete';
        else if (o.payment.method === 'cod') o.status = 'paid';
        const dup = this.findDuplicate(o);
        if (dup) {
          // ออเดอร์ที่อาจซ้ำ พักไว้ก่อน ไม่ให้แพ็กจนกว่าแม่ค้าจะยืนยัน
          o.flags.push('อาจซ้ำกับ ' + dup.id);
          o.duplicateOf = dup.id;
          o.missing.push('ยืนยันว่าไม่ซ้ำกับ ' + dup.id);
          o.status = 'incomplete';
        }
        o.history.push({ at, by: 'ระบบ', action: 'สร้างออเดอร์จาก ' + msg.id, status: o.status });
        s.orders.push(o);
        msg.orderIds.push(o.id);
        this.log('order.created', { orderId: o.id, messageId: msg.id, status: o.status }, at);
      }

      if (parsed.slip && parsed.slip.isSlip) {
        const linked = this.attachSlip(msg, parsed.slip.amount, at);
        if (!linked) msg.problems.push('สลิปยังไม่ได้จับคู่กับออเดอร์');
      }
      if (!(parsed.orders || []).length && !(parsed.slip && parsed.slip.isSlip)) {
        msg.problems.push(/(ขอเพิ่ม|เพิ่ม|แก้|เปลี่ยน|ยกเลิก|ลด)/.test(msg.text) ? 'ดูเหมือนขอแก้ออเดอร์เดิม ต้องให้คนดู' : 'อ่านแล้วไม่พบออเดอร์ ต้องให้คนดู');
        const t = normalize(msg.text);
        const rel = s.orders.filter((o) => o.customerName && OPEN_STATUSES.includes(o.status) && t.includes(o.customerName.split(' ')[0])).pop();
        if (rel) msg.relatedOrderId = rel.id;
      }
      if (!msg.memberId) msg.problems.push('ไม่รู้ว่าลูกทีมคนไหนส่งมา');
      msg.state = 'processed';
      msg.processedAt = this.now();
      return this.resultFor(msg);
    }

    ingest(input, parsed) { const m = this.receive(input); return this.process(m.id, parsed); }

    resultFor(msg) {
      return { message: msg, orders: msg.orderIds.map((id) => this.order(id)), reply: this.replyText(msg) };
    }

    // ข้อความตอบกลับลูกทีม เพื่อให้รู้ทันทีว่าระบบรับแล้ว
    replyText(msg) {
      const parts = [];
      for (const id of msg.orderIds) {
        const o = this.order(id);
        if (o.status === 'incomplete') parts.push(`รับออเดอร์ ${o.id} แล้ว แต่ยังขาด: ${o.missing.join(', ')} ช่วยส่งเพิ่มให้หน่อยนะคะ`);
        else parts.push(`รับออเดอร์ ${o.id} แล้ว ${o.customerName} ยอด ${fmt(o.total)} บาท (${STATUS[o.status]})`);
        if (o.duplicateOf) parts.push(`ออเดอร์ ${o.id} หน้าตาเหมือน ${o.duplicateOf} แม่ค้าจะตรวจอีกครั้งค่ะ`);
      }
      if (msg.slipFor) {
        const o = this.order(msg.slipFor);
        parts.push(o.payment.mismatch ? `ได้รับสลิปของ ${o.id} แล้ว แต่ยอดไม่ตรง แม่ค้าจะตรวจค่ะ` : `ได้รับสลิปของ ${o.id} แล้วค่ะ`);
      } else if (msg.kind === 'slip') parts.push('ได้รับสลิปแล้ว แต่ยังหาออเดอร์ที่ตรงกันไม่เจอ แม่ค้าจะตรวจค่ะ');
      if (!parts.length) parts.push(`ได้รับข้อความ ${msg.id} แล้ว แม่ค้าจะตรวจให้ค่ะ`);
      return parts.join('\n');
    }

    recalc(o) {
      const s = this.state.settings;
      o.subtotal = o.items.reduce((a, it) => a + it.price * it.qty, 0);
      o.shipping = o.items.length && o.subtotal < s.freeShippingFrom ? s.shippingFee : 0;
      o.total = o.subtotal + o.shipping;
      if (o.payment && o.payment.amount != null) {
        o.payment.mismatch = o.payment.amount !== o.total;
        o.flags = (o.flags || []).filter((f) => !f.startsWith('ยอดสลิป'));
        if (o.payment.mismatch) o.flags.push(`ยอดสลิป ${fmt(o.payment.amount)} ไม่ตรงกับยอดออเดอร์ ${fmt(o.total)}`);
      }
    }

    findDuplicate(o) {
      if (!o.phone) return null;
      const win = this.state.settings.duplicateWindowHours * HOUR;
      const sig = itemSig(o.items);
      return this.state.orders.find((x) => x.phone === o.phone && x.status !== 'cancelled' && Math.abs(x.createdAt - o.createdAt) <= win && itemSig(x.items) === sig) || null;
    }

    attachSlip(msg, amount, at) {
      const s = this.state;
      const win = s.settings.slipWindowMinutes * MIN;
      const cands = s.orders
        .filter((o) => o.memberId && o.memberId === msg.memberId && !o.payment.slipMessageId && o.payment.method !== 'cod' &&
          (o.status === 'awaiting_payment' || o.status === 'incomplete') && at - o.createdAt <= win && at >= o.createdAt - MIN)
        .sort((a, b) => b.createdAt - a.createdAt);
      const exact = amount != null ? cands.find((o) => o.total === amount) : null;
      const o = exact || cands[0];
      if (!o) return null;
      o.payment.slipMessageId = msg.id;
      o.payment.amount = amount;
      o.payment.method = 'transfer';
      if (amount == null) {
        // อ่านยอดจากรูปไม่ได้ (ไม่มี AI อ่านรูป หรืออ่านไม่ออก): แนบไว้ แต่ห้ามตัดเป็น "ชำระแล้ว" เอง ให้คนดูรูปแล้วยืนยัน
        o.flags = (o.flags || []).filter((f) => !f.startsWith('สลิปยังไม่ได้อ่านยอด'));
        o.flags.push('สลิปยังไม่ได้อ่านยอด ต้องดูรูปแล้วยืนยันเอง');
        msg.problems.push('สลิปยังไม่ได้อ่านยอด ต้องให้คนดู');
        o.history.push({ at, by: 'ระบบ', action: 'แนบสลิป ' + msg.id + ' (ยังไม่ได้อ่านยอด)' });
        msg.slipFor = o.id;
        this.log('slip.linked', { orderId: o.id, messageId: msg.id, amountRead: false }, at);
        return o;
      }
      this.recalc(o);
      if (o.status === 'awaiting_payment' && !o.payment.mismatch) this.setStatus(o.id, 'paid', 'ระบบ (สลิป ' + msg.id + ')', at);
      else o.history.push({ at, by: 'ระบบ', action: 'แนบสลิป ' + msg.id });
      msg.slipFor = o.id;
      this.log('slip.linked', { orderId: o.id, messageId: msg.id }, at);
      return o;
    }

    setStatus(id, status, by, at) {
      if (!STATUS[status]) throw new Error('สถานะไม่ถูกต้อง ' + status);
      const o = this.order(id);
      if (!o) throw new Error('ไม่พบออเดอร์ ' + id);
      if (o.status === status) return o;
      if (status !== 'cancelled' && status !== 'incomplete' && o.missing.length) throw new Error(`ออเดอร์ ${id} ยังขาด ${o.missing.join(', ')}`);
      at = at || this.now();
      if (status === 'paid' && by && !String(by).startsWith('ระบบ')) {
        // คนยืนยันแล้วว่าเงินเข้า เคลียร์ธงสลิปที่ยังไม่ได้อ่านยอด
        o.flags = (o.flags || []).filter((f) => !f.startsWith('สลิปยังไม่ได้อ่านยอด'));
        const sm = o.payment && o.payment.slipMessageId && this.message(o.payment.slipMessageId);
        if (sm) sm.problems = sm.problems.filter((x) => !x.startsWith('สลิปยังไม่ได้อ่านยอด'));
      }
      o.history.push({ at, by: by || 'แม่ค้า', action: `${STATUS[o.status]} → ${STATUS[status]}`, status });
      o.status = status;
      o.statusAt = at;
      o.updatedAt = at;
      this.log('order.status', { orderId: id, status, by }, at);
      return o;
    }

    // แก้ข้อมูลออเดอร์ เก็บประวัติทุกครั้ง แล้วคำนวณใหม่ว่ายังขาดอะไร
    updateOrder(id, patch, by) {
      const o = this.order(id);
      if (!o) throw new Error('ไม่พบออเดอร์ ' + id);
      const at = this.now();
      const changed = [];
      for (const k of ['customerName', 'phone', 'address', 'postcode', 'note', 'trackingNo']) {
        if (patch[k] != null && patch[k] !== o[k]) { changed.push(k); o[k] = String(patch[k]).trim(); }
      }
      if (patch.phone != null) { const p = findPhones(normalize(patch.phone)); o.phone = p.length ? p[0].phone : o.phone; }
      if (patch.address != null && patch.postcode == null) o.postcode = findPostcode(o.address) || o.postcode;
      if (Array.isArray(patch.items)) {
        o.items = patch.items.filter((it) => it.qty > 0).map((it) => {
          const prod = this.state.products.find((p) => p.id === it.productId);
          return { productId: it.productId, name: prod ? prod.name : it.name, qty: it.qty | 0, price: prod ? prod.price : Number(it.price) || 0 };
        });
        changed.push('items');
      }
      if (patch.paymentMethod) { o.payment.method = patch.paymentMethod; changed.push('payment'); }
      if (patch.clearFlags) { o.flags = []; delete o.duplicateOf; changed.push('flags'); }
      this.recalc(o);
      const sc = scoreOrder(Object.assign({}, o, { unknownItems: [] }));
      o.missing = sc.missing;
      if (o.duplicateOf) o.missing.push('ยืนยันว่าไม่ซ้ำกับ ' + o.duplicateOf);
      o.confidence = Math.max(o.confidence, sc.confidence);
      o.updatedAt = at;
      o.history.push({ at, by: by || 'แม่ค้า', action: 'แก้ไข ' + changed.join(', ') });
      if (o.status === 'incomplete' && !o.missing.length && patch.confirm) {
        this.setStatus(id, o.payment.method === 'cod' || o.payment.slipMessageId ? 'paid' : 'awaiting_payment', by, at);
      }
      this.log('order.updated', { orderId: id, fields: changed }, at);
      return o;
    }

    // ข้อความที่ไม่ได้กลายเป็นออเดอร์ แม่ค้ากดว่า "ดูแล้ว" ได้ แต่ระบบจำว่าใครกดและเมื่อไร
    resolveMessage(id, note, by) {
      const m = this.message(id);
      if (!m) throw new Error('ไม่พบข้อความ ' + id);
      m.resolved = { at: this.now(), by: by || 'แม่ค้า', note: note || '' };
      this.log('message.resolved', { messageId: id }, m.resolved.at);
      return m;
    }

    linkSlip(messageId, orderId, by) {
      const m = this.message(messageId);
      const o = this.order(orderId);
      if (!m || !o) throw new Error('ไม่พบสลิปหรือออเดอร์');
      const amount = m.image && m.image.amount != null ? Number(m.image.amount) : readSlipText(m.text).amount;
      o.payment.slipMessageId = m.id;
      o.payment.amount = amount;
      o.payment.method = 'transfer';
      this.recalc(o);
      m.slipFor = o.id;
      m.problems = m.problems.filter((p) => !p.startsWith('สลิป'));
      o.history.push({ at: this.now(), by: by || 'แม่ค้า', action: 'จับคู่สลิป ' + m.id });
      if (!o.payment.mismatch && o.status === 'awaiting_payment') this.setStatus(o.id, 'paid', by);
      return o;
    }

    addMember({ code, name, phone, commissionRate }) {
      const s = this.state;
      code = String(code || '').trim().toUpperCase() || 'T' + pad(s.members.length + 1, 2);
      if (s.members.some((m) => m.code === code)) throw new Error('รหัสลูกทีมนี้มีแล้ว');
      const m = { id: 'U' + pad(s.members.length + 1, 3), code, name: String(name || code), phone: phone || '', commissionRate: commissionRate != null ? Number(commissionRate) : s.settings.commissionRate, token: randomToken(), lineUserId: null };
      s.members.push(m);
      return m;
    }

    bindLine(lineUserId, code) {
      const m = this.state.members.find((x) => x.code === String(code).trim().toUpperCase());
      if (!m) return null;
      for (const x of this.state.members) if (x.lineUserId === lineUserId) x.lineUserId = null;
      m.lineUserId = lineUserId;
      this.log('member.line_bound', { memberId: m.id });
      return m;
    }

    // ---------- มุมมองสำหรับแดชบอร์ด ----------
    overdue(now) {
      now = now || this.now();
      const s = this.state;
      const L = s.settings.limits;
      const out = [];
      for (const o of s.orders) {
        const lim = L[o.status];
        if (lim == null) continue;
        const age = (now - o.statusAt) / MIN;
        if (age > lim) out.push({ type: 'order', id: o.id, status: o.status, minutes: Math.round(age), limit: lim, text: `${o.id} ${STATUS[o.status]} มา ${ago(age)} (เกิน ${ago(lim)})` });
      }
      for (const m of s.messages) {
        if (m.resolved || !m.problems.length) continue;
        const age = (now - m.receivedAt) / MIN;
        if (age > s.settings.unreadMessageMinutes) out.push({ type: 'message', id: m.id, minutes: Math.round(age), text: `ข้อความ ${m.id} ยังไม่มีคนดู มา ${ago(age)}` });
      }
      return out.sort((a, b) => b.minutes - a.minutes);
    }

    reviewQueue() {
      const s = this.state;
      const orders = s.orders.filter((o) => o.status === 'incomplete' || (o.flags.length && OPEN_STATUSES.includes(o.status)));
      const messages = s.messages.filter((m) => !m.resolved && m.problems.length && !(m.slipFor && m.problems.every((p) => !p.startsWith('สลิป'))) && !m.orderIds.length);
      return { orders, messages };
    }

    // นับว่าข้อความทุกข้อความของวันนั้นไปจบที่ไหน ไม่ให้มีอะไรหายเงียบ
    reconcile(day) {
      const s = this.state;
      const msgs = s.messages.filter((m) => dayKey(m.receivedAt) === day);
      const withOrders = msgs.filter((m) => m.orderIds.length).length;
      const slips = msgs.filter((m) => m.slipFor).length;
      const resolved = msgs.filter((m) => !m.orderIds.length && !m.slipFor && m.resolved).length;
      const open = msgs.filter((m) => !m.orderIds.length && !m.slipFor && !m.resolved);
      return { day, total: msgs.length, withOrders, slips, resolved, open: open.map((m) => m.id), allAccounted: open.length === 0 };
    }

    summary(day) {
      const s = this.state;
      day = day || dayKey(this.now());
      const todays = s.orders.filter((o) => dayKey(o.createdAt) === day && o.status !== 'cancelled');
      const byStatus = {};
      for (const k of STATUS_ORDER) byStatus[k] = s.orders.filter((o) => o.status === k).length;
      const byMember = s.members.map((m) => {
        const os = todays.filter((o) => o.memberId === m.id);
        const sales = os.reduce((a, o) => a + o.subtotal, 0);
        return { memberId: m.id, code: m.code, name: m.name, orders: os.length, sales, commission: Math.round(sales * (m.commissionRate != null ? m.commissionRate : s.settings.commissionRate)) };
      }).sort((a, b) => b.sales - a.sales);
      const byProduct = {};
      for (const o of todays) for (const it of o.items) {
        const k = it.productId || it.name;
        byProduct[k] = byProduct[k] || { name: it.name, qty: 0, sales: 0 };
        byProduct[k].qty += it.qty; byProduct[k].sales += it.qty * it.price;
      }
      return {
        day,
        orders: todays.length,
        sales: todays.reduce((a, o) => a + o.total, 0),
        byStatus,
        byMember,
        byProduct: Object.values(byProduct).sort((a, b) => b.qty - a.qty),
        overdue: this.overdue().length,
        review: (() => { const q = this.reviewQueue(); return q.orders.length + q.messages.length; })(),
        reconcile: this.reconcile(day),
      };
    }

    // รายการแพ็กของ: ออเดอร์ที่จ่ายแล้วรอแพ็ก รวมจำนวนสินค้าทั้งหมด
    packList() {
      const os = this.state.orders.filter((o) => o.status === 'paid').sort((a, b) => a.statusAt - b.statusAt);
      const totals = {};
      for (const o of os) for (const it of o.items) totals[it.name] = (totals[it.name] || 0) + it.qty;
      return { orders: os, totals };
    }
  }

  function itemSig(items) { return items.map((i) => (i.productId || i.name) + ':' + i.qty).sort().join('|'); }
  function fmt(n) { return Number(n || 0).toLocaleString('th-TH'); }
  function ago(min) { min = Math.round(min); if (min < 60) return min + ' นาที'; if (min < 48 * 60) return Math.round(min / 60) + ' ชม.'; return Math.round(min / 1440) + ' วัน'; }
  function randomToken() {
    const a = 'abcdefghijkmnpqrstuvwxyz23456789';
    let out = '';
    const c = typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto.getRandomValues(new Uint8Array(12)) : null;
    for (let i = 0; i < 12; i++) out += a[(c ? c[i] : Math.floor(Math.random() * 256)) % a.length];
    return out;
  }

  // สร้าง state เริ่มต้นจากไฟล์ข้อมูลตัวอย่าง เวลาในตัวอย่างนับถอยหลังจาก now
  function fromSeed(seed, now) {
    now = now || Date.now();
    const hub = new Hub(emptyState(seed));
    hub.state.settings.shopName = seed.shopName || hub.state.settings.shopName;
    hub.state.members = (seed.members || []).map((m, i) => Object.assign({ id: 'U' + pad(i + 1, 3), token: randomToken(), lineUserId: null }, m));
    let clock = now;
    hub.now = () => clock;
    const msgs = (seed.messages || []).slice().sort((a, b) => b.minutesAgo - a.minutesAgo);
    for (const sm of msgs) {
      clock = now - sm.minutesAgo * MIN;
      const r = hub.ingest({ member: sm.member, channel: sm.channel, text: sm.text, image: sm.image || null, receivedAt: clock });
      (sm.then || []).forEach((step) => {
        const o = r.orders[step.order || 0];
        if (!o) return;
        clock = now - step.minutesAgo * MIN;
        if (step.tracking) o.trackingNo = step.tracking;
        try { hub.setStatus(o.id, step.status, step.by || 'แม่ค้า', clock); } catch (e) { /* ตัวอย่างที่ข้อมูลไม่ครบจะข้ามไป */ }
      });
    }
    clock = now;
    delete hub.now;
    return hub.state;
  }

  return { STATUS, STATUS_ORDER, OPEN_STATUSES, DEFAULT_SETTINGS, normalize, findPhones, findPostcode, splitOrders, parseMessage, readSlipText, scoreOrder, emptyState, fromSeed, Hub, dayKey, fmt, ago };
});
