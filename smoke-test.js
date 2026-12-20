import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { rosterGroups, softwareRoleIds, admissionRoles } from './roster-groups.js';
import { parseConflict, formatFrom } from './conflict-parser.js';
import { businessKey, businessTier, applyResult, totals, businessCatalog, districtNames, conflictRules } from './business-values.js';
assert.equal(conflictRules('Арт-галерея', [{ name: 'Арт-галерея', tier: 'high' }], businessCatalog).type, 'defense');
assert.equal(conflictRules('Кафе Ocean Breeze', [], businessCatalog).format.label, '3x3');
assert.equal(conflictRules('Автозаправка', [], businessCatalog).format.label, '6x6');
assert.equal(conflictRules('Дастбоу', [], businessCatalog).format.label, '12x12');
assert.throws(() => conflictRules('Неизвестный объект', [], businessCatalog));
assert.equal(districtNames.length, 10);
assert.ok(districtNames.every(name => businessTier(name) === 'district'));
assert.equal(new Set(businessCatalog.map(r => businessKey(r.name))).size, businessCatalog.length);

assert.equal(businessTier('Арт-галерея'), 'high');
assert.equal(businessTier('Кафе № 1'), 'low');
assert.equal(businessTier('Заправка'), 'mid');
assert.equal(businessTier('Гранд-отель'), 'high');
assert.equal(businessTier('Неизвестный объект'), 'unknown');
assert.equal(businessKey('Арт-галерея'), businessKey('Арт галерея'));
assert.equal(applyResult('attack', 'win'), 'add');
assert.equal(applyResult('attack', 'loss'), 'keep');
assert.equal(applyResult('defense', 'loss'), 'remove');
assert.deepEqual(totals([{ tier: 'low' }, { tier: 'high' }], [250000, 500000, 900000])
  .map(r => r.amount), [250000, 0, 900000]);

const now = Date.parse('2026-12-20T12:00:00Z');
const manual = parseConflict('@time 15 | Арт галерея | 12x12', '', 'Europe/Moscow', now);
assert.equal(manual.complete, true);
assert.equal(manual.at, now + 15 * 60000);
assert.equal(manual.format.a + manual.format.b, 24);
assert.equal(parseConflict('@time 21:00 | Арт-галерея | 12x12 | атака', '', 'Europe/Moscow', now).at,
  Date.parse('2026-12-20T18:00:00Z'));
assert.equal(parseConflict('@time 21.12.2026 21:00 | Банк | 8x8 | защита', '', 'Europe/Moscow', now).at,
  Date.parse('2026-12-21T18:00:00Z'));
assert.equal(parseConflict('@time <t:1797789600:R> | Банк | 8x8', '', 'Europe/Moscow', now).at, 1797789600000);
assert.equal(parseConflict('@time 25:99 | Банк | 8x8', '', 'Europe/Moscow', now).at, null);
assert.equal(parseConflict('@time', 'Бизнес: Арт галерея\n8х8\nНачало: 16:30', 'Europe/Moscow', now).at,
  Date.parse('2026-12-20T13:30:00Z'));
assert.equal(parseConflict('@time', 'Название: Арт галерея\n12 на 12\nЧерез 20 минут', 'Europe/Moscow', now).complete, true);
assert.equal(parseConflict('@time', 'непонятно', 'Europe/Moscow', now).complete, false);
assert.equal(formatFrom('0x12'), null);
assert.equal(parseConflict('@time 15 | Арт галерея | 12x12 | защита', '', 'Europe/Moscow', now).type, 'defense');
assert.equal(parseConflict('@time', 'Атака\nБизнес: Арт галерея\n12x12\nЧерез 20 минут', 'Europe/Moscow', now).type, 'attack');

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
  const { createPanelSessionStore, panelSessionSecret } = await import('./panel-sessions.js');
  class TestStore {}
  const sessionStore = createPanelSessionStore(TestStore, dir);
  const callStore = (method, ...args) => new Promise((resolve, reject) =>
    sessionStore[method](...args, (error, value) => error ? reject(error) : resolve(value)));
  const sid = 'test_session_12345678901234567890';
  await callStore('set', sid, { cookie: { expires: new Date(Date.now() + 60000) }, auth: true });
  assert.equal((await callStore('get', sid)).auth, true);
  await callStore('destroy', sid);
  assert.equal(await callStore('get', sid), null);
  assert.equal(panelSessionSecret(dir), panelSessionSecret(dir));
  const { parseUserTime, saveUserZone, userZone, nextScheduledTime, mskZones } = await import('./conflict-time.js');
  saveUserZone('1571878562988826724', 'MSK+1');
  assert.equal(userZone('1571878562988826724'), 'MSK+1');
  assert.equal(mskZones.length, 24);
  assert.equal(parseUserTime('21:00', 'MSK+1', now), Date.parse('2026-12-20T17:00:00Z'));
  const slots = ['03:30', '07:30', '11:30', '15:30', '19:30', '23:30'];
  assert.equal(nextScheduledTime(Date.parse('2026-12-20T20:00:00Z'), slots), Date.parse('2026-12-20T20:30:00Z'));
  assert.equal(parseUserTime('21:00', 'Europe/Moscow', now), Date.parse('2026-12-20T18:00:00Z'));
  assert.equal(parseUserTime('21:00', 'Europe/Amsterdam', now), Date.parse('2026-12-20T20:00:00Z'));
  assert.throws(() => parseUserTime('21:00', '', now));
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
