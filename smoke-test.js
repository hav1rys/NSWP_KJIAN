import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const dir = mkdtempSync(join(tmpdir(), 'clan-control-test-'));
process.env.DATA_DIR = dir;
try {
  const { one, run } = await import('./store.js');
  run('INSERT INTO voices (channel,guild,owner) VALUES (?,?,?)',
    '1571878562988826724', '1584190012226797609', '1571878562988826725');
  const row = one('SELECT * FROM voices WHERE channel=?', '1571878562988826724');
  assert.equal(row.channel, '1571878562988826724');
  assert.equal(row.guild, '1584190012226797609');
  const require = createRequire(import.meta.url);
  const { default: initSqlJs } = await import('sql.js');
  const SQL = await initSqlJs({ locateFile: name => require.resolve('sql.js/dist/' + name) });
  const saved = new SQL.Database(readFileSync(join(dir, 'clan.sqlite3')));
  const result = saved.exec('SELECT CAST(channel AS TEXT) FROM voices');
  assert.equal(result[0].values[0][0], '1571878562988826724');
  saved.close();
  console.log('Проверка SQLite и Discord ID пройдена.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
