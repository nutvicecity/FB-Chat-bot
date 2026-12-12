#!/usr/bin/env bash
# ติดตั้งบอต Facebook ให้รันคู่กับระบบสั่งอาหาร (และ HydroPulse) บน droplet food-order-app-2 — รันด้วย root ใน Web Console ของเครื่อง
#
#   bash install-on-food-server.sh check     ตรวจเครื่อง (ไม่แก้อะไรเลย)
#   bash install-on-food-server.sh install   ติดตั้งบอต → ต่อเข้า Caddy ของระบบสั่งอาหาร → ตรวจว่าระบบเดิมยังปกติ
#   bash /opt/fb-chat-bot/deploy/install-on-food-server.sh update   อัปเดตโค้ดบอตภายหลัง
#
# ห้ามใช้ deploy/setup.sh บนเครื่องนี้ — ตัวนั้นติดตั้ง Caddy ของตัวเองทับพอร์ต 80/443 ของระบบสั่งอาหาร
#
# ไม่แตะระบบสั่งอาหารหรือ HydroPulse: ไม่หยุด/ไม่สร้างคอนเทนเนอร์ ไม่แก้ .env หรือข้อมูลของมัน
#   สิ่งเดียวที่เปลี่ยนคือเพิ่มบล็อกบอตต่อท้าย Caddyfile ของระบบสั่งอาหาร แล้ว "caddy reload" (ไม่ตัดการเชื่อมต่อ)
#   ถ้า Caddy ไม่รับค่าใหม่ สคริปต์คืน Caddyfile เดิมให้เอง
# บอตรันด้วย systemd: node ฟังที่ 127.0.0.1:$PORT, ข้อมูลอยู่ใน /opt/fb-chat-bot/data, จำกัดหน่วยความจำ 150 MB
#   + ตัวส่งต่อของ systemd (systemd-socket-proxyd) ฟังที่ IP gateway ของเครือข่าย docker ให้ Caddy ในคอนเทนเนอร์เรียกถึงได้
# ตัวแปรเลือกได้: BOT_HOST (ค่าเริ่มต้น fb.<ชื่อเว็บสั่งอาหาร>) · BOT_PORT (8790) · FOOD_DIR (/opt/food) · BRANCH
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "ต้องรันด้วย root"; exit 1; }
export DEBIAN_FRONTEND=noninteractive

MODE="${1:-}"
FOOD_DIR="${FOOD_DIR:-/opt/food}"
REPO="${REPO:-https://github.com/nutvicecity/FB-Chat-bot.git}"
BRANCH="${BRANCH:-claude/deploy-ready}"
APP=/opt/fb-chat-bot
PORT="${BOT_PORT:-8790}"

say() { echo; echo "== $*"; }
die() { echo; echo "หยุด: $*"; exit 1; }

# ---------- ข้อมูลระบบสั่งอาหาร ----------
food_info() {
  [ -f "$FOOD_DIR/docker-compose.yml" ] || die "ไม่พบ $FOOD_DIR/docker-compose.yml — ไม่ใช่เครื่องระบบสั่งอาหาร?"
  command -v docker >/dev/null || die "ไม่พบ docker"
  CADDY_ID="$(docker compose -f "$FOOD_DIR/docker-compose.yml" ps -q caddy 2>/dev/null | head -1)"
  [ -n "$CADDY_ID" ] || die "ไม่พบคอนเทนเนอร์ caddy ของระบบสั่งอาหาร"
  [ "$(docker inspect -f '{{.State.Running}}' "$CADDY_ID")" = true ] || die "คอนเทนเนอร์ caddy ไม่ได้รันอยู่"
  CADDYFILE="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' "$CADDY_ID")"
  [ -n "$CADDYFILE" ] && [ -f "$CADDYFILE" ] || die "หา Caddyfile ของระบบสั่งอาหารไม่เจอ"
  read -r NET_NAME GW NET_ID < <(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{$v.Gateway}} {{$v.NetworkID}}{{"\n"}}{{end}}' "$CADDY_ID" | head -1)
  [ -n "${GW:-}" ] || die "หา gateway ของเครือข่าย docker ไม่เจอ"
  BRIDGE="$(docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' "$NET_ID" 2>/dev/null || true)"
  [ -n "$BRIDGE" ] || BRIDGE="br-${NET_ID:0:12}"
  FOOD_HOST="$(awk 'NF && $1 !~ /^#/ {print $1; exit}' "$CADDYFILE")"
  BOT_HOST="${BOT_HOST:-fb.$FOOD_HOST}"
  case "$BOT_HOST" in *.sslip.io|*.nip.io) ;; *) [ -n "${BOT_HOST_OK:-}" ] || die "ชื่อเว็บบอต '$BOT_HOST' ไม่ใช่ sslip.io — ตั้ง BOT_HOST=<ชื่อที่ชี้มาเครื่องนี้แล้ว> BOT_HOST_OK=1";; esac
}

code_of() { local c; c="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$1" || true)"; echo "${c:-000}"; }
food_status() { code_of "https://$FOOD_HOST/food"; }
hp_host() { awk '/^# hydropulse begin/{getline; print $1; exit}' "$CADDYFILE"; }
hp_status() { local h; h="$(hp_host)"; [ -n "$h" ] && code_of "https://$h/api/health" || echo "-"; }
port_busy() { ss -ltn "( sport = :$PORT )" | grep -q LISTEN; }

health_local() {
  for _ in $(seq 1 20); do
    curl -fsS --max-time 3 "http://127.0.0.1:$PORT/health" 2>/dev/null | grep -q '"ok":true' && return 0
    sleep 1
  done
  return 1
}

# ---------- check ----------
if [ "$MODE" = check ]; then
  food_info
  say "เครื่องนี้"
  echo "ระบบสั่งอาหาร: https://$FOOD_HOST/food  (ตอบ $(food_status))"
  [ -n "$(hp_host)" ] && echo "HydroPulse:    https://$(hp_host)/  (ตอบ $(hp_status))" || echo "HydroPulse:    ไม่พบในเครื่องนี้"
  echo "บอตจะอยู่ที่:  https://$BOT_HOST/webhook"
  echo "เครือข่าย docker: $NET_NAME  gateway $GW  bridge $BRIDGE"
  if port_busy && ! systemctl is-active -q fb-chat-bot; then echo "พอร์ต $PORT: มีโปรแกรมอื่นใช้อยู่ — ตั้ง BOT_PORT=<พอร์ตอื่น>"; ss -ltnp "( sport = :$PORT )"; else echo "พอร์ต $PORT: ใช้ได้"; fi
  grep -q "^# fb-chat-bot begin" "$CADDYFILE" && echo "Caddyfile: มีบล็อกบอตอยู่แล้ว" || echo "Caddyfile: ยังไม่มีบล็อกบอต"
  command -v node >/dev/null && echo "node: $(node -v) ที่ $(command -v node)" || echo "node: ยังไม่มี (จะติดตั้งให้)"
  free -m | awk 'NR==2 {print "หน่วยความจำ: ใช้ "$3" MB จาก "$2" MB"}'
  echo "swap: $(swapon --show --noheadings | awk '{print $1" "$3}' | tr '\n' ' ')"
  df -h / | awk 'NR==2 {print "ดิสก์ว่าง: "$4" จาก "$2}'
  docker ps --format '{{.Names}}  {{.Status}}'
  echo
  echo "ถ้าทุกอย่างดูปกติ รัน:  bash $(readlink -f "$0") install"
  exit 0
fi

# ---------- ช่วยติดตั้ง ----------
ensure_node() {
  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
    apt-get update -y -qq
    apt-get install -y -qq --no-install-recommends ca-certificates curl git xz-utils >/dev/null
    local base="https://nodejs.org/dist/latest-v22.x" tmp file
    tmp="$(mktemp -d)"
    curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
    file="$(grep -o 'node-v[0-9.]*-linux-x64\.tar\.xz' "$tmp/SHASUMS256.txt" | head -1)"
    [ -n "$file" ] || die "ไม่พบไฟล์ node"
    curl -fsSL "$base/$file" -o "$tmp/$file"
    (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
    mkdir -p /opt/node; tar -xJf "$tmp/$file" -C /opt/node
    ln -sfn "/opt/node/${file%.tar.xz}/bin/node" /usr/local/bin/node; rm -rf "$tmp"
  fi
  NODE="$(command -v node)"
  echo "node $(node -v) ที่ $NODE"
}

get_code() {
  command -v git >/dev/null || { apt-get update -y -qq; apt-get install -y -qq git >/dev/null; }
  id fbbot >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin fbbot
  if [ -d "$APP/.git" ]; then
    git -C "$APP" fetch -q origin "$BRANCH" && git -C "$APP" checkout -q -B "$BRANCH" FETCH_HEAD
  else
    git clone -q --branch "$BRANCH" "$REPO" "$APP"
  fi
  echo "version: $(git -C "$APP" log -1 --format='%h %s')"
  mkdir -p "$APP/data"
  [ -f "$APP/data/products.json" ] || cp "$APP/data/products.example.json" "$APP/data/products.json"
  chown -R root:root "$APP"; chmod -R a+rX,go-w "$APP"
  chown -R fbbot:fbbot "$APP/data"; chmod 750 "$APP/data"
}

# ---------- update ----------
if [ "$MODE" = update ]; then
  get_code
  systemctl restart fb-chat-bot
  health_local && echo "บอตขึ้นแล้ว" || die "บอตไม่ขึ้น — ดู: journalctl -u fb-chat-bot -n 50 --no-pager"
  exit 0
fi

[ "$MODE" = install ] || { sed -n '2,6p' "$0"; exit 2; }

# ---------- install ----------
food_info
FOOD_BEFORE="$(food_status)"; HP_BEFORE="$(hp_status)"
echo "ระบบสั่งอาหารก่อนเริ่ม: ตอบ $FOOD_BEFORE · HydroPulse ก่อนเริ่ม: ตอบ $HP_BEFORE"
echo "บอตจะอยู่ที่: https://$BOT_HOST/"
if port_busy && ! systemctl is-active -q fb-chat-bot; then die "พอร์ต $PORT ถูกโปรแกรมอื่นใช้อยู่ — รันใหม่ด้วย BOT_PORT=<พอร์ตอื่น>"; fi

say "node"
ensure_node

say "โค้ดบอต → $APP"
get_code

say "ค่าตั้ง (.env)"
if [ ! -f "$APP/.env" ]; then
  cp "$APP/.env.example" "$APP/.env"
  sed -i "s/^VERIFY_TOKEN=.*/VERIFY_TOKEN=$(openssl rand -hex 16)/; s/^ADMIN_TOKEN=.*/ADMIN_TOKEN=$(openssl rand -hex 16)/" "$APP/.env"
  echo "สร้าง .env ใหม่ พร้อมรหัสสุ่ม"
else echo "มี .env อยู่แล้ว — ไม่แตะ"; fi
chown root:fbbot "$APP/.env"; chmod 640 "$APP/.env"

say "systemd"
cat > /etc/systemd/system/fb-chat-bot.service <<UNIT
[Unit]
Description=FB Chat Bot (Messenger order bot) beside the food app
After=network.target

[Service]
User=fbbot
Group=fbbot
WorkingDirectory=$APP
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=$PORT
ExecStart=$NODE src/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$APP/data
MemoryMax=150M

[Install]
WantedBy=multi-user.target
UNIT
PROXYD="$(command -v systemd-socket-proxyd || ls /usr/lib/systemd/systemd-socket-proxyd /lib/systemd/systemd-socket-proxyd 2>/dev/null | head -1)"
[ -n "$PROXYD" ] || die "ไม่พบ systemd-socket-proxyd"
cat > /etc/systemd/system/fb-chat-bot-bridge.socket <<UNIT
[Unit]
Description=FB bot entry for the food app's Caddy container ($GW:$PORT)

[Socket]
ListenStream=$GW:$PORT
FreeBind=true

[Install]
WantedBy=sockets.target
UNIT
cat > /etc/systemd/system/fb-chat-bot-bridge.service <<UNIT
[Unit]
Description=Forward $GW:$PORT to the FB bot on 127.0.0.1:$PORT
Requires=fb-chat-bot-bridge.socket
After=fb-chat-bot-bridge.socket fb-chat-bot.service

[Service]
ExecStart=$PROXYD 127.0.0.1:$PORT
DynamicUser=yes
PrivateTmp=yes
UNIT
systemctl daemon-reload
systemctl enable -q fb-chat-bot fb-chat-bot-bridge.socket
systemctl restart fb-chat-bot
systemctl restart fb-chat-bot-bridge.socket
health_local || die "บอตไม่ขึ้น — ดู: journalctl -u fb-chat-bot -n 50 --no-pager  (ระบบสั่งอาหารยังไม่ถูกแตะ)"
echo "บอตตอบ: $(curl -fsS "http://127.0.0.1:$PORT/health")"
if ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow in on "$BRIDGE" to "$GW" port "$PORT" proto tcp >/dev/null && echo "ufw: อนุญาต $BRIDGE → $GW:$PORT"
fi

say "ต่อเข้า Caddy ของระบบสั่งอาหาร"
if grep -q "^# fb-chat-bot begin" "$CADDYFILE"; then
  echo "มีบล็อกบอตอยู่แล้ว — ข้าม"
else
  cp -p "$CADDYFILE" "$CADDYFILE.before-fb-chat-bot"
  # ต่อท้ายด้วย >> (ไม่แทนที่ไฟล์ — คอนเทนเนอร์ผูกไฟล์นี้ไว้)
  printf '\n# fb-chat-bot begin\n%s {\n\tencode zstd gzip\n\treverse_proxy %s:%s\n}\n# fb-chat-bot end\n' "$BOT_HOST" "$GW" "$PORT" >> "$CADDYFILE"
  if docker exec "$CADDY_ID" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
     && docker exec "$CADDY_ID" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; then
    echo "Caddy โหลดค่าใหม่แล้ว"
  else
    cat "$CADDYFILE.before-fb-chat-bot" > "$CADDYFILE"
    docker exec "$CADDY_ID" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || true
    die "Caddy ไม่รับค่าใหม่ — คืน Caddyfile เดิมแล้ว ระบบสั่งอาหารใช้ได้ตามเดิม"
  fi
fi

say "ตรวจทุกระบบ"
bot=""
for _ in $(seq 1 30); do   # รอใบรับรอง HTTPS ของชื่อใหม่ (ปกติไม่ถึง 1 นาที)
  if curl -fsS --max-time 8 "https://$BOT_HOST/health" 2>/dev/null | grep -q '"ok":true'; then bot=1; break; fi
  sleep 4
done
FOOD_AFTER="$(food_status)"; HP_AFTER="$(hp_status)"
echo "ระบบสั่งอาหาร: ก่อน $FOOD_BEFORE  หลัง $FOOD_AFTER   $([ "$FOOD_AFTER" = "$FOOD_BEFORE" ] && echo 'ปกติ' || echo 'ต่างจากก่อนเริ่ม!')"
echo "HydroPulse:    ก่อน $HP_BEFORE  หลัง $HP_AFTER   $([ "$HP_AFTER" = "$HP_BEFORE" ] && echo 'ปกติ' || echo 'ต่างจากก่อนเริ่ม!')"
echo "บอต:           https://$BOT_HOST/  $([ -n "$bot" ] && echo 'ใช้ได้' || echo 'ยังเปิดผ่าน HTTPS ไม่ได้ — ดู: docker logs --tail 30 '"$CADDY_ID")"
free -m | awk 'NR==2 {print "หน่วยความจำ: ใช้ "$3" MB จาก "$2" MB"}'
echo
echo "Webhook URL : https://$BOT_HOST/webhook"
echo "หน้าออเดอร์  : https://$BOT_HOST/admin   (รหัสผ่านคือ ADMIN_TOKEN ใน $APP/.env — ดูด้วย: grep ADMIN_TOKEN $APP/.env)"
echo "Verify token: ดูด้วย  grep VERIFY_TOKEN $APP/.env"
echo "ต่อไป: ใส่ PAGE_ACCESS_TOKEN และ APP_SECRET ใน $APP/.env แล้ว systemctl restart fb-chat-bot"
[ -n "$bot" ] && [ "$FOOD_AFTER" = "$FOOD_BEFORE" ] && [ "$HP_AFTER" = "$HP_BEFORE" ] && echo "RESULT: ALL-OK" || echo "RESULT: CHECK-NEEDED"
