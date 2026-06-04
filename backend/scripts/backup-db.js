// Hot-backup the REAL player DB to data/backups/game-<timestamp>.db
// Safe to run even while the live server (npm start) is using game.db — SQLite's online
// backup takes a consistent snapshot. Usage:  node scripts/backup-db.js  [dbfile]
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA = path.join(__dirname, '..', 'data');
const BACKUPS = path.join(DATA, 'backups');
fs.mkdirSync(BACKUPS, { recursive: true });

const srcFile = process.argv[2] || 'game.db';
const src = path.join(DATA, srcFile);
if (!fs.existsSync(src)) { console.error(`No such DB: ${src}`); process.exit(1); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); // 2026-06-04T19-30-00
const dest = path.join(BACKUPS, `${srcFile.replace(/\.db$/, '')}-${stamp}.db`);

const db = new Database(src, { readonly: true });
db.backup(dest)
  .then(() => { db.close(); console.log(`✅ Backed up ${srcFile} → ${path.relative(process.cwd(), dest)}`); })
  .catch((e) => { console.error('Backup failed:', e); process.exit(1); });
