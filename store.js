import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const root = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(root, '.env') });
export const dataDir = resolve(process.env.DATA_DIR || root);
mkdirSync(dataDir, { recursive: true });
const file = name => resolve(dataDir, name);
// Preserve the Python version's data when moving to a persistent data directory.
for (const name of ['clan.sqlite3', 'bot-config.json']) {
  const old = resolve(root, name);
  if (old !== file(name) && existsSync(old) && !existsSync(file(name))) copyFileSync(old, file(name));
}
function readJson(name, fallback) {
  const path = file(name);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
}
function writeJson(name, value) {
  const temp = file(name + '.tmp');
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(temp, file(name));
}
export function config() {
  return {
    guild_id: process.env.GUILD_ID || '',
    application_channel: '1571878562988826724',
    members_channel: '1584190012226797609',
    voice_lobby: process.env.VOICE_LOBBY_ID || '',
    ...readJson('bot-config.json', {})
  };
}
export const saveConfig = value => writeJson('bot-config.json', value);
export const token = () => readJson('secrets.json', {}).token || process.env.DISCORD_TOKEN || '';
export const saveToken = value => writeJson('secrets.json', { token: value });

const db = new DatabaseSync(file('clan.sqlite3'));
db.exec(`
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild INTEGER NOT NULL, user INTEGER NOT NULL,
    kind TEXT NOT NULL, name TEXT NOT NULL, nick TEXT, uid TEXT, hours TEXT NOT NULL,
    frequency TEXT NOT NULL, screenshot TEXT, status TEXT NOT NULL DEFAULT 'pending', message INTEGER
  );
  CREATE TABLE IF NOT EXISTS members (
    guild INTEGER NOT NULL, user INTEGER NOT NULL, application INTEGER NOT NULL,
    message INTEGER, PRIMARY KEY (guild,user)
  );
  CREATE TABLE IF NOT EXISTS voices (channel INTEGER PRIMARY KEY, guild INTEGER NOT NULL, owner INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS settings (guild INTEGER PRIMARY KEY, lobby INTEGER NOT NULL);
`);
// Read Discord snowflakes without losing integer precision.
function statement(sql) {
  const stmt = db.prepare(sql);
  stmt.setReadBigInts(true);
  return stmt;
}
function normalize(row) {
  if (!row) return row;
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'bigint' ? String(v) : v]));
}
export const one = (sql, ...args) => normalize(statement(sql).get(...args));
export const all = (sql, ...args) => statement(sql).all(...args).map(normalize);
export const run = (sql, ...args) => db.prepare(sql).run(...args);
