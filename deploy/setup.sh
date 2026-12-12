#!/usr/bin/env bash
# ติดตั้งบอตบน Ubuntu droplet ใหม่ที่ว่างเปล่า (รันด้วย root):  bash deploy/setup.sh
# ห้ามใช้บนเครื่องที่มีเว็บอื่นใช้พอร์ต 80/443 อยู่ (เช่น food-order-app-2) — ใช้ deploy/install-on-food-server.sh แทน
# ใช้ซ้ำได้ (idempotent) — รันอีกครั้งเพื่ออัปเดตโค้ด
set -euo pipefail
if ss -ltn '( sport = :443 )' 2>/dev/null | grep -q LISTEN && ! systemctl is-active -q caddy 2>/dev/null; then
  echo "หยุด: มีโปรแกรมอื่นใช้พอร์ต 443 อยู่ — ใช้ deploy/install-on-food-server.sh แทน"; exit 1
fi
REPO=${REPO:-https://github.com/nutvicecity/FB-Chat-bot.git}
BRANCH=${BRANCH:-claude/deploy-ready}
APP=/opt/fb-chat-bot
IP=$(curl -fsS https://api.ipify.org || hostname -I | awk '{print $1}')
BOT_DOMAIN=${BOT_DOMAIN:-${IP//./-}.sslip.io}

apt-get update -y
apt-get install -y ca-certificates curl gnupg git debian-keyring debian-archive-keyring apt-transport-https

# Node.js 22
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# Caddy (HTTPS อัตโนมัติ)
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

id fbbot >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin fbbot
if [ -d "$APP/.git" ]; then git -C "$APP" fetch origin "$BRANCH" && git -C "$APP" checkout -B "$BRANCH" "origin/$BRANCH"
else git clone --branch "$BRANCH" "$REPO" "$APP"; fi
mkdir -p "$APP/data"
if [ ! -f "$APP/.env" ]; then
  cp "$APP/.env.example" "$APP/.env"
  sed -i "s/^VERIFY_TOKEN=.*/VERIFY_TOKEN=$(openssl rand -hex 16)/; s/^ADMIN_TOKEN=.*/ADMIN_TOKEN=$(openssl rand -hex 16)/" "$APP/.env"
fi
[ -f "$APP/data/products.json" ] || cp "$APP/data/products.example.json" "$APP/data/products.json"
chown -R fbbot:fbbot "$APP"; chmod 600 "$APP/.env"

cp "$APP/deploy/fb-chat-bot.service" /etc/systemd/system/
sed "s/{\$BOT_DOMAIN}/$BOT_DOMAIN/" "$APP/deploy/Caddyfile" > /etc/caddy/Caddyfile
command -v ufw >/dev/null && { ufw allow OpenSSH; ufw allow 80; ufw allow 443; ufw --force enable; } || true
systemctl daemon-reload
systemctl enable --now fb-chat-bot
systemctl restart fb-chat-bot caddy

echo
echo "เสร็จแล้ว"
echo "Webhook URL : https://$BOT_DOMAIN/webhook"
echo "หน้าออเดอร์  : https://$BOT_DOMAIN/admin  (รหัสผ่าน = ADMIN_TOKEN ใน $APP/.env)"
echo "ต่อไป: ใส่ PAGE_ACCESS_TOKEN และ APP_SECRET ใน $APP/.env แล้ว systemctl restart fb-chat-bot"
grep -E '^(VERIFY_TOKEN|ADMIN_TOKEN)=' "$APP/.env"
