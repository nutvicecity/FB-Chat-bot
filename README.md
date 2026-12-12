# FB Chat Bot — ระบบรับออเดอร์อัตโนมัติผ่าน Messenger

บอตตอบแชทเพจ Facebook เพื่อรับออเดอร์: แสดงสินค้า → เลือกจำนวน → ตะกร้า → กรอกชื่อ/เบอร์/ที่อยู่ → ยืนยัน → บันทึกออเดอร์ และแจ้งแอดมิน
ไม่มี dependency ภายนอก (ใช้ Node.js 20+ ล้วน)

## เริ่มใช้งาน
1. สร้าง Facebook App (Business) เพิ่มผลิตภัณฑ์ **Messenger** และเชื่อมกับเพจ
2. `cp .env.example .env` แล้วใส่ `PAGE_ACCESS_TOKEN`, `APP_SECRET`, `VERIFY_TOKEN`, `ADMIN_TOKEN`
3. `npm start` และเปิดให้เข้าถึงผ่าน HTTPS (เช่น `ngrok http 3000`)
4. ตั้ง Webhook callback URL = `https://<โดเมน>/webhook`, Verify token = ค่า `VERIFY_TOKEN`, subscribe `messages` และ `messaging_postbacks`
5. (ไม่บังคับ) ใส่ `ADMIN_PSID` เพื่อให้แอดมินได้รับแจ้งเตือนออเดอร์ใหม่ทางแชท

## แก้ไขสินค้า
แก้ `data/products.json` (`id`, `name`, `price`) — โหลดใหม่ทุกข้อความ ไม่ต้อง restart

## จัดการออเดอร์
- ดูออเดอร์: `GET /admin/orders` พร้อม header `Authorization: Bearer <ADMIN_TOKEN>`
- เปลี่ยนสถานะ: `PATCH /admin/orders` body `{"id":"A0001","status":"paid"}` (`new|paid|shipped|cancelled`)
- ข้อมูลเก็บใน `data/orders.json`

## คำสั่งที่ลูกค้าใช้ได้
`เมนู`, `ตะกร้า`, `สั่งซื้อ`, `ยกเลิก` (หรือกดปุ่ม quick reply)

## ทดสอบ
`npm test`

## หมายเหตุ
- ตรวจลายเซ็น `X-Hub-Signature-256` ทุก request; ถ้าไม่ตั้ง `APP_SECRET` จะปฏิเสธทั้งหมด
- ข้อความตอบกลับนอกหน้าต่าง 24 ชม. ต้องใช้ message tag ตามนโยบาย Meta
- ที่เก็บเป็นไฟล์ JSON เหมาะร้านขนาดเล็ก/instance เดียว
