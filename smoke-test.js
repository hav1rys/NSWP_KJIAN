import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { rosterGroups, softwareRoleIds, admissionRoles } from './roster-groups.js';

const groupLayout = { leader_roles: ['leader'], officer_roles: ['officer'], software_roles: ['cheater'] };
assert.deepEqual(rosterGroups({ form_id: 'player', values: {} }, new Set(['officer', 'cheater']), groupLayout),
  ['officer', 'software']);
assert.deepEqual(rosterGroups({ form_id: 'player', values: {} }, new Set(['cheater']), groupLayout), ['software']);
assert.deepEqual(rosterGroups({ form_id: 'player', values: {} }, new Set([]), groupLayout), ['member']);
assert.deepEqual(rosterGroups({ form_id: 'software', values: { __rank: 'software' } }, new Set([]), groupLayout), ['member']);
assert.ok(softwareRoleIds({ forms: [] }).includes('1583109520174088313'));
assert.deepEqual(softwareRoleIds({ roster_layout: { software_roles: ['shared'] } }), ['1583109520174088313']);
assert.deepEqual(softwareRoleIds({ roster_layout: { software_role_version: 2, software_roles: ['cheater'] } }), ['cheater']);
const ranks = { ...groupLayout, fighter_roles: ['fighter'], recruit_roles: ['recruit'], clan_roles: ['clan'] };
assert.deepEqual(rosterGroups({}, new Set(['fighter', 'clan', 'friend']), ranks), ['fighter']);
assert.deepEqual(rosterGroups({}, new Set(['recruit', 'clan']), ranks), ['recruit']);
assert.deepEqual(rosterGroups({}, new Set(['officer', 'cheater', 'clan']), ranks), ['officer', 'software']);
assert.deepEqual(admissionRoles({ roster_layout: { ...ranks, software_role_version: 2 } },
  { id: 'software', approved_roles: [] }), ['clan', 'cheater']);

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
