const fs = require('fs');
const path = require('path');

// โหลด .env แบบง่าย ๆ (ไม่ต้องพึ่ง dotenv)
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2];
    }
  }
}

module.exports = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || undefined,
  pageToken: process.env.PAGE_ACCESS_TOKEN || '',
  appSecret: process.env.APP_SECRET || '',
  verifyToken: process.env.VERIFY_TOKEN || '',
  adminPsid: process.env.ADMIN_PSID || '',
  adminToken: process.env.ADMIN_TOKEN || '',
  dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),
};
