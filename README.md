# FB Chat Bot — ระบบรับออเดอร์อัตโนมัติผ่าน Messenger

บอตตอบแชทเพจ Facebook เพื่อรับออเดอร์: แสดงสินค้า → เลือกจำนวน → ตะกร้า → กรอกชื่อ/เบอร์/ที่อยู่ → ยืนยัน → บันทึกออเดอร์ และแจ้งแอดมิน
ไม่มี dependency ภายนอก (ใช้ Node.js 20+ ล้วน)

## เริ่มใช้งาน
1. สร้าง Facebook App (Business) เพิ่มผลิตภัณฑ์ **Messenger** และเชื่อมกับเพจ
2. `cp .env.example .env` แล้วใส่ `PAGE_ACCESS_TOKEN`, `APP_SECRET`, `VERIFY_TOKEN`, `ADMIN_TOKEN`
3. `npm start` และเปิดให้เข้าถึงผ่าน HTTPS (เช่น `ngrok http 3000`)
4. ตั้ง Webhook callback URL = `https://<โดเมน>/webhook`, Verify token = ค่า `VERIFY_TOKEN`, subscribe `messages` และ `messaging_postbacks`
5. (ไม่บังคับ) ใส่ `ADMIN_PSID` เพื่อให้แอดมินได้รับแจ้งเตือนออเดอร์ใหม่ทางแชท

## ขึ้นเซิร์ฟเวอร์คู่กับระบบสั่งอาหาร (food-order-app-2)
เครื่องนี้มี Caddy ของระบบสั่งอาหารคุมพอร์ต 80/443 อยู่แล้ว (และมี HydroPulse) **ห้ามใช้ `deploy/setup.sh` บนเครื่องนี้** ให้ใช้สคริปต์นี้แทน (รันด้วย root ใน Web Console):
```bash
curl -fsSL https://raw.githubusercontent.com/nutvicecity/FB-Chat-bot/claude/deploy-ready/deploy/install-on-food-server.sh -o fb-install.sh
bash fb-install.sh check     # ตรวจเครื่อง ไม่แก้อะไร
bash fb-install.sh install   # ติดตั้ง แล้วตรวจว่าระบบสั่งอาหารและ HydroPulse ยังปกติ
```
บอตรันที่ `127.0.0.1:8790` ผ่าน systemd และได้ชื่อเว็บ `fb.<ชื่อเว็บสั่งอาหาร>` (เช่น `fb.146-190-97-206.sslip.io`) โดยเพิ่มบล็อกต่อท้าย Caddyfile ของระบบสั่งอาหารแล้ว reload แบบไม่ตัดการเชื่อมต่อ ถ้า Caddy ไม่รับ จะคืนไฟล์เดิมให้
อัปเดตภายหลัง: `bash /opt/fb-chat-bot/deploy/install-on-food-server.sh update`

## ขึ้นเซิร์ฟเวอร์ใหม่ที่ว่างเปล่า (DigitalOcean / Ubuntu)
```bash
git clone -b claude/deploy-ready https://github.com/nutvicecity/FB-Chat-bot.git /opt/fb-chat-bot
bash /opt/fb-chat-bot/deploy/setup.sh
```
สคริปต์ติดตั้ง Node.js 22 + Caddy (HTTPS อัตโนมัติด้วยโดเมน `<IP>.sslip.io` ถ้าไม่ตั้ง `BOT_DOMAIN`), สร้าง systemd service, สุ่ม `VERIFY_TOKEN`/`ADMIN_TOKEN` แล้วพิมพ์ Webhook URL ออกมา
จากนั้นใส่ `PAGE_ACCESS_TOKEN` และ `APP_SECRET` ใน `/opt/fb-chat-bot/.env` แล้ว `systemctl restart fb-chat-bot`

## แก้ไขสินค้า
แก้ `data/products.json` (`id`, `name`, `price`) — โหลดใหม่ทุกข้อความ ไม่ต้อง restart
ถ้ายังไม่มีไฟล์นี้ บอตจะใช้ `data/products.example.json` แทน

## จัดการออเดอร์
- หน้าเว็บดูออเดอร์บนมือถือ: `https://<โดเมน>/admin` (ชื่อผู้ใช้อะไรก็ได้ รหัสผ่าน = `ADMIN_TOKEN`) เปลี่ยนสถานะได้ในหน้าเดียว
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
- ข้อความจากลูกค้าคนเดียวกันถูกประมวลผลทีละข้อความ กันตะกร้าเพี้ยน
- ที่เก็บเป็นไฟล์ JSON เหมาะร้านขนาดเล็ก/instance เดียว
