import initSqlJs from 'sql.js';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { features } from './feature-defaults.js';
import { businessCatalog } from './business-values.js';

const require = createRequire(import.meta.url);
export const root = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(root, '.env') });
export const dataDir = resolve(process.env.DATA_DIR || root);
mkdirSync(dataDir, { recursive: true });
const file = name => resolve(dataDir, name);
for (const name of ['clan.sqlite3', 'bot-config.json']) {
  const old = resolve(root, name);
  if (old !== file(name) && existsSync(old) && !existsSync(file(name))) copyFileSync(old, file(name));
}
function readJson(name, fallback) {
  return existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : fallback;
}
function writeFile(name, value) {
  const temp = file(name + '.tmp');
  writeFileSync(temp, value, { mode: 0o600 });
  renameSync(temp, file(name));
}
const writeJson = (name, value) => writeFile(name, JSON.stringify(value, null, 2));
export function config() {
  const base = {
    guild_id: process.env.GUILD_ID || '',
    application_channel: '1571878562988826724',
    review_channel: '1584219593700802691',
    members_channel: '1584190012226797609',
    voice_lobby: process.env.VOICE_LOBBY_ID || '',
    ...readJson('bot-config.json', {})
  };
  if (!Array.isArray(base.voice_hubs) && !base.voice_lobby) {
    const legacy = base.guild_id ? one('SELECT lobby FROM settings WHERE guild=?', base.guild_id)
      : one('SELECT lobby FROM settings LIMIT 1');
    if (legacy) base.voice_lobby = legacy.lobby;
  }
  return features(base);
}
export const saveConfig = value => writeJson('bot-config.json', value);
export const token = () => readJson('secrets.json', {}).token || process.env.DISCORD_TOKEN || '';
export const saveToken = value => writeJson('secrets.json', { token: value });

// SQLite via WebAssembly works on Node.js 20 without native extensions.
const SQL = await initSqlJs({ locateFile: name => require.resolve('sql.js/dist/' + name) });
const db = existsSync(file('clan.sqlite3'))
  ? new SQL.Database(readFileSync(file('clan.sqlite3'))) : new SQL.Database();
db.exec(`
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
  CREATE TABLE IF NOT EXISTS voice_panels (channel TEXT PRIMARY KEY, message TEXT, lock_state TEXT);
  CREATE TABLE IF NOT EXISTS voice_bans (channel TEXT NOT NULL, user TEXT NOT NULL, previous TEXT NOT NULL,
    PRIMARY KEY (channel,user));
  CREATE TABLE IF NOT EXISTS settings (guild INTEGER PRIMARY KEY, lobby INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS form_details (
    application INTEGER PRIMARY KEY, form_id TEXT NOT NULL, title TEXT NOT NULL, answers TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS published_panels (channel INTEGER PRIMARY KEY, message INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS review_events (
    application INTEGER PRIMARY KEY, guild INTEGER NOT NULL, user INTEGER NOT NULL,
    status TEXT NOT NULL, reviewed_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS clan_roster (
    guild INTEGER NOT NULL, user INTEGER NOT NULL, form_id TEXT NOT NULL,
    profile TEXT NOT NULL, managed_roles TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (guild,user)
  );
  CREATE TABLE IF NOT EXISTS roster_resets (
    guild TEXT PRIMARY KEY, snapshot TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS conflict_posts (
    source TEXT PRIMARY KEY, guild TEXT NOT NULL, voice TEXT, announcement TEXT
  );
  CREATE TABLE IF NOT EXISTS business_events (
    source TEXT PRIMARY KEY, guild TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, result TEXT, tier TEXT
  );
  CREATE TABLE IF NOT EXISTS clan_businesses (
    guild TEXT NOT NULL, name_key TEXT NOT NULL, name TEXT NOT NULL, tier TEXT NOT NULL,
    PRIMARY KEY (guild,name_key)
  );
  CREATE TABLE IF NOT EXISTS business_summaries (
    guild TEXT PRIMARY KEY, channel TEXT NOT NULL, message TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS clan_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild TEXT NOT NULL, at INTEGER NOT NULL,
    actor TEXT, action TEXT NOT NULL, details TEXT NOT NULL, level TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_losses (
    source TEXT PRIMARY KEY, guild TEXT NOT NULL, name TEXT NOT NULL, tier TEXT NOT NULL,
    at INTEGER NOT NULL, actor TEXT
  );
  CREATE TABLE IF NOT EXISTS loss_reports (
    guild TEXT PRIMARY KEY, channel TEXT NOT NULL, message TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS stat_wipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild TEXT NOT NULL, started INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS conflict_stats (
    source TEXT PRIMARY KEY, guild TEXT NOT NULL, wipe INTEGER NOT NULL,
    opponent TEXT NOT NULL, opponent_key TEXT NOT NULL, created INTEGER NOT NULL,
    resolved INTEGER, ours INTEGER, theirs INTEGER
  );
  CREATE TABLE IF NOT EXISTS opponent_cache (
    guild TEXT NOT NULL, opponent_key TEXT NOT NULL, name TEXT NOT NULL, expires INTEGER NOT NULL,
    PRIMARY KEY (guild,opponent_key)
  );
  CREATE TABLE IF NOT EXISTS opponent_reports (
    guild TEXT PRIMARY KEY, channel TEXT NOT NULL, message TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_timezones (
    user TEXT PRIMARY KEY, timezone TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_catalog (
    name TEXT PRIMARY KEY, tier TEXT NOT NULL, city TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS roster_publications (
    channel INTEGER NOT NULL, position INTEGER NOT NULL, message INTEGER NOT NULL,
    PRIMARY KEY (channel,position)
  );
`);
if (!db.exec('PRAGMA table_info(business_events)')[0].values.some(row => row[1] === 'tier')) {
  db.run('ALTER TABLE business_events ADD COLUMN tier TEXT');
}
for (const item of businessCatalog) {
  db.run('INSERT OR IGNORE INTO business_catalog (name,tier,city) VALUES (?,?,?)', [item.name, item.tier, item.city]);
}
db.run("UPDATE business_catalog SET city='Санни-Бич' WHERE city='Sunny Beach'");
db.run("UPDATE business_catalog SET city='Даунтаун' WHERE city='Downtown'");
function persist() {
  writeFile('clan.sqlite3', db.export());
}
persist();
export function all(sql, ...args) {
  const stmt = db.prepare(sql);
  const rows = [];
  try {
    stmt.bind(args);
    const columns = stmt.getColumnNames();
    while (stmt.step()) {
      // Read integers as BigInt to preserve 64-bit Discord IDs.
      const values = stmt.get(null, { useBigInt: true });
      rows.push(Object.fromEntries(columns.map((key, i) =>
        [key, typeof values[i] === 'bigint' ? String(values[i]) : values[i]])));
    }
  } finally { stmt.free(); }
  return rows;
}
export const one = (sql, ...args) => all(sql, ...args)[0];
export function run(sql, ...args) {
  db.run(sql, args);
  const result = one('SELECT CAST(last_insert_rowid() AS TEXT) AS id');
  persist();
  return { lastInsertRowid: result.id };
}
export function batch(statements) {
  db.exec('BEGIN');
  try {
    for (const [sql, ...args] of statements) db.run(sql, args);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  persist();
}
