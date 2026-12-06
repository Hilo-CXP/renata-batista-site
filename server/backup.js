import fs from 'fs';
import path from 'path';
import { getDataDir, getDbPath } from './db.js';

const dbPath = getDbPath();
const backupDir = path.join(getDataDir(), 'backups');

if (!fs.existsSync(dbPath)) {
  console.error('Banco não encontrado em data/agenda.db');
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dest = path.join(backupDir, `agenda-${stamp}.db`);
fs.copyFileSync(dbPath, dest);
console.log('Backup salvo em', dest);
