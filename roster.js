import { config, one, all, run, batch } from './store.js';
import { targetGuild, log } from './bot.js';
import { rosterGroups, clanManagedRoles } from './roster-groups.js';
import { EventEmitter } from 'node:events';

const guild = () => targetGuild(config().guild_id);
const insert = 'INSERT OR REPLACE INTO clan_roster (guild,user,form_id,profile,managed_roles,updated_at) VALUES (?,?,?,?,?,?)';
let changed = () => {};
const live = new EventEmitter();
live.setMaxListeners(0);
const memberCache = new Map(), pendingMembers = new Map();
const priming = new Map();
const roleSyncPending = new Map();
const sharedRoleWrites = new Set();
const missingRoleMembers = new Map();
const cacheAge = 5 * 60 * 1000;
const unknownMember = error => Number(error?.code ?? error?.rawError?.code) === 10007;
function markMissingMember(guildId, id) {
  const key = guildId + ':' + id;
  memberCache.delete(key);
  missingRoleMembers.set(key, Date.now() + cacheAge);
}
export function memberPresenceChanged(guildId, id, joined) {
  if (!isListed(guildId, id)) return;
  const key = guildId + ':' + id;
  memberCache.delete(key);
  if (joined) missingRoleMembers.delete(key);
  else markMissingMember(guildId, id);
  rosterChanged();
  if (joined) scheduleClanRoleSync();
}
export function onRosterChanged(fn) { changed = fn; }
export function onRosterLiveChange(fn) {
  live.on('change', fn);
  return () => live.off('change', fn);
}
export function rosterChanged() { changed(); live.emit('change'); }
function rememberMember(member) {
  const g = member.guild;
  const roles = [...member.roles.cache.values()].filter(r => r.id !== g.id)
    .sort((a, b) => b.position - a.position).map(r => ({ id: r.id, name: r.name }));
  const data = { discord_name: member.displayName, discord_roles: roles, at: Date.now() };
  memberCache.set(g.id + ':' + member.id, data);
  return data;
}
async function cachedMember(g, id) {
  const key = g.id + ':' + id, cached = memberCache.get(key);
  if (cached && Date.now() - cached.at < cacheAge) return cached;
  if (!pendingMembers.has(key)) {
    const started = Date.now();
    const request = g.members.fetch({ user: id, force: true }).then(member => {
      const current = memberCache.get(key);
      return current && current.at >= started ? current : rememberMember(member);
    })
      .finally(() => pendingMembers.delete(key));
    pendingMembers.set(key, request);
  }
  return pendingMembers.get(key);
}
async function primeMembers(g, ids) {
  const missing = ids.filter(id => {
    const cached = memberCache.get(g.id + ':' + id);
    return !cached || Date.now() - cached.at >= cacheAge;
  });
  if (missing.length < 6) return;
  if (priming.has(g.id)) { await priming.get(g.id); return; }
  const task = (async () => {
    for (let offset = 0; offset < missing.length; offset += 100) {
      const started = Date.now();
      const members = await g.members.fetch({ user: missing.slice(offset, offset + 100), time: 8000 });
      for (const member of members.values()) {
        const current = memberCache.get(g.id + ':' + member.id);
        if (!current || current.at < started) rememberMember(member);
      }
    }
  })().catch(() => { /* Individual lookups remain available if the gateway request fails. */ })
    .finally(() => priming.delete(g.id));
  priming.set(g.id, task);
  await task;
}
export function discordRolesChanged(before, member) {
  const cfg = config(), g = guild();
  if (member.guild.id !== g.id || member.user.bot) return;
  const managed = clanManagedRoles(cfg);
  const relevant = managed.some(id => before.roles.cache.has(id) !== member.roles.cache.has(id));
  const listed = isListed(g.id, member.id) ? listRoster().find(r => r.id === member.id) : null;
  if (!listed && !relevant) return;
  rememberMember(member);
  if (listed && !relevant) { live.emit('change'); return; }
  if (!listed && sharedRoleWrites.has(g.id + ':' + member.id)) return;
  if (listed && managed.some(id => before.roles.cache.has(id)) && !managed.some(id => member.roles.cache.has(id))) {
    run(insert, g.id, member.id, '__inactive__', JSON.stringify({ entry: listed }), '[]', Date.now());
    rosterChanged();
    return;
  }
  if (!listed) {
    const added = managed.some(id => member.roles.cache.has(id) && !before.roles.cache.has(id));
    if (!added) return;
    const inactive = one("SELECT profile FROM clan_roster WHERE guild=? AND user=? AND form_id='__inactive__'", g.id, member.id);
    if (inactive) {
      const saved = JSON.parse(inactive.profile).entry;
      run(insert, g.id, member.id, saved.form_id, JSON.stringify(saved.values), JSON.stringify(saved.managed_roles || []), Date.now());
      if ((cfg.roster_layout?.clan_roles || []).some(id => !member.roles.cache.has(id)))
        ensureClanRoles(member.id).catch(error => log('Обязательная роль: ' + error.message));
      rosterChanged();
      return;
    }
    const form = cfg.forms.find(f => f.id === 'player') || cfg.forms[0];
    if (!form) return;
    const parts = (member.nickname || member.user.username).split(' | ');
    const values = { name: parts.length > 1 ? parts.slice(1).join(' | ') : member.displayName,
      nick: parts.length > 1 ? parts[0] : '', uid: '' };
    run(insert, g.id, member.id, form.id, JSON.stringify(values), '[]', Date.now());
  }
  if ((cfg.roster_layout?.clan_roles || []).some(id => !member.roles.cache.has(id)))
    ensureClanRoles(member.id).catch(error => log('Обязательная роль: ' + error.message));
  rosterChanged();
}
export function forgetMemberRoles(guildId, userId) { memberCache.delete(guildId + ':' + userId); }
function isListed(guildId, id) {
  const row = one('SELECT form_id FROM clan_roster WHERE guild=? AND user=?', guildId, id);
  if (row) return !['__hidden__', '__inactive__'].includes(row.form_id);
  return Boolean(one('SELECT user FROM members WHERE guild=? AND user=?', guildId, id));
}
export async function ensureClanRoles(id) {
  const cfg = config(), required = cfg.roster_layout?.clan_roles || [];
  if (!required.length) return;
  const g = guild(), key = g.id + ':' + id;
  if ((missingRoleMembers.get(key) || 0) > Date.now()) return;
  missingRoleMembers.delete(key);
  if (roleSyncPending.has(key)) return roleSyncPending.get(key);
  const task = (async () => {
    if (!isListed(g.id, id)) return;
    const snapshot = await cachedMember(g, id);
    if (required.every(roleId => snapshot.discord_roles.some(r => r.id === roleId))) return;
    const member = await g.members.fetch({ user: id, force: true });
    if (member.user.bot) return;
    const missing = required.filter(roleId => !member.roles.cache.has(roleId));
    if (!missing.length) return;
    for (const roleId of missing) {
      const role = await g.roles.fetch(roleId);
      if (!role || role.managed || role.id === g.id || !role.editable) {
        throw new Error('Бот не может выдать обязательную роль ' + roleId);
      }
    }
    if (!isListed(g.id, id)) return;
    await member.roles.add(missing, 'Обязательная роль клана');
    forgetMemberRoles(g.id, id);
  })().catch(error => {
    if (unknownMember(error)) { markMissingMember(g.id, id); return; }
    throw error;
  }).finally(() => roleSyncPending.delete(key));
  roleSyncPending.set(key, task);
  return task;
}
let syncTimer;
let syncRunning = false, syncAgain = false;
async function syncRankHolders() {
  const cfg = config(), l = cfg.roster_layout || {}, required = l.clan_roles || [];
  const ranks = new Set(clanManagedRoles(cfg).filter(id => !required.includes(id)));
  if (!required.length || !ranks.size) return;
  const g = guild();
  for (const id of required) {
    const role = await g.roles.fetch(id);
    if (!role || role.managed || role.id === g.id || !role.editable) throw new Error('Бот не может выдать обязательную роль ' + id);
  }
  let after;
  for (let page = 0; page < 50; page++) {
    const members = await g.members.list({ limit: 1000, ...(after ? { after } : {}) });
    const additions = [];
    for (const member of members.values()) {
      if (member.user.bot || ![...ranks].some(id => member.roles.cache.has(id))) continue;
      if (!isListed(g.id, member.id)) {
        const row = one('SELECT form_id,profile FROM clan_roster WHERE guild=? AND user=?', g.id, member.id);
        if (row?.form_id === '__inactive__') {
          const saved = JSON.parse(row.profile).entry;
          additions.push(['UPDATE clan_roster SET form_id=?,profile=?,managed_roles=?,updated_at=? WHERE guild=? AND user=? AND form_id=\'__inactive__\'',
            saved.form_id, JSON.stringify(saved.values), JSON.stringify(saved.managed_roles || []), Date.now(), g.id, member.id]);
        } else if (!row) {
          const form = cfg.forms.find(f => f.id === 'player') || cfg.forms[0];
          if (form) {
            const parts = (member.nickname || member.user.username).split(' | ');
            const values = { name: parts.length > 1 ? parts.slice(1).join(' | ') : member.displayName,
              nick: parts.length > 1 ? parts[0] : '', uid: '' };
            additions.push(['INSERT OR IGNORE INTO clan_roster (guild,user,form_id,profile,managed_roles,updated_at) VALUES (?,?,?,?,?,?)',
              g.id, member.id, form.id, JSON.stringify(values), '[]', Date.now()]);
          }
        }
      }
      const missing = required.filter(id => !member.roles.cache.has(id));
      if (!missing.length) continue;
      const key = g.id + ':' + member.id;
      if ((missingRoleMembers.get(key) || 0) > Date.now()) continue;
      sharedRoleWrites.add(key);
      try { await member.roles.add(missing, 'Обязательная роль клана'); }
      catch (error) {
        if (unknownMember(error)) markMissingMember(g.id, member.id);
        else log('Обязательная роль для ' + member.id + ': ' + error.message);
      }
      finally {
        const timer = setTimeout(() => sharedRoleWrites.delete(key), 15000);
        timer.unref();
      }
    }
    if (additions.length) { batch(additions); rosterChanged(); }
    if (members.size < 1000) return;
    after = [...members.keys()].reduce((a, b) => BigInt(a) > BigInt(b) ? a : b);
  }
  throw new Error('Превышен предел проверки участников сервера.');
}
export function scheduleClanRoleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    if (syncRunning) { syncAgain = true; return; }
    syncRunning = true;
    try {
      if (!(config().roster_layout?.clan_roles || []).length) return;
      const entries = listRoster();
      await primeMembers(guild(), entries.map(r => r.id));
      for (const entry of entries) {
        try { await ensureClanRoles(entry.id); }
        catch (error) { log('Обязательная роль: ' + error.message); }
      }
      await syncRankHolders();
    } catch (error) { log('Синхронизация ролей: ' + error.message); }
    finally {
      syncRunning = false;
      if (syncAgain) { syncAgain = false; scheduleClanRoleSync(); }
    }
  }, 1000);
  syncTimer.unref();
}
function decode(row) {
  return { id: row.user, form_id: row.form_id, values: JSON.parse(row.profile),
    managed_roles: JSON.parse(row.managed_roles), updated_at: row.updated_at };
}
export function listRoster() {
  const id = guild().id;
  const entries = new Map(all('SELECT * FROM clan_roster WHERE guild=?', id).map(r => [r.user, decode(r)]));
  for (const r of all(`SELECT a.*, d.form_id, d.answers FROM members m
      JOIN applications a ON a.id=m.application LEFT JOIN form_details d ON d.application=a.id
      WHERE m.guild=?`, id)) {
    if (entries.has(r.user)) continue;
    const values = { name: r.name, nick: r.nick || '', uid: r.uid || '' };
    if (r.answers) for (const a of JSON.parse(r.answers)) values[a.id] = a.value;
    entries.set(r.user, { id: r.user, form_id: r.form_id || r.kind, values, managed_roles: [], updated_at: '' });
  }
  return [...entries.values()].filter(r => !['__hidden__', '__inactive__'].includes(r.form_id));
}
export async function rosterWithRoles(layout, refresh = false) {
  const g = guild(), entries = listRoster(), result = [];
  if (refresh) for (const entry of entries) memberCache.delete(g.id + ':' + entry.id);
  await primeMembers(g, entries.map(r => r.id));
  for (let offset = 0; offset < entries.length; offset += 5) {
    const batch = await Promise.all(entries.slice(offset, offset + 5).map(async entry => {
      try {
        const member = await cachedMember(g, entry.id), roles = member.discord_roles;
        return { ...entry, discord_name: member.discord_name, discord_roles: roles,
          groups: rosterGroups(entry, new Set(roles.map(r => r.id)), layout) };
      } catch (error) {
        if (error.code === 10007) return { ...entry, discord_roles: [], groups: ['missing'] };
        throw error;
      }
    }));
    result.push(...batch);
  }
  return result;
}
export async function rosterOptions(refresh = false) {
  const g = guild();
  const roles = refresh || !g.roles.cache.size ? await g.roles.fetch() : g.roles.cache;
  return { forms: config().forms.map(f => ({ id: f.id, label: f.label, fields: f.fields,
    approved_roles: f.approved_roles || [], nickname_template: f.nickname_template || '' })),
    roles: [...roles.values()].filter(r => r.id !== g.id).map(r => ({ id: r.id, name: r.name, editable: r.editable })) };
}
export async function searchMembers(query) {
  const g = guild();
  const members = /^\d{17,20}$/.test(query)
    ? [await g.members.fetch({ user: query, force: true })]
    : [...(await g.members.search({ query, limit: 25 })).values()];
  return members.filter(m => !m.user.bot).map(m => ({ id: m.id, name: m.displayName, username: m.user.username }));
}
export async function memberProfile(id) {
  const g = guild(), m = await g.members.fetch({ user: id, force: true });
  const stored = listRoster().find(r => r.id === id);
  return { id, name: m.displayName, username: m.user.username, nickname: m.nickname || '',
    roles: [...m.roles.cache.keys()].filter(r => r !== g.id), stored: stored || null };
}
export async function saveMember(id, formId, values, roles, syncRoles, applyNickname) {
  const g = guild(), cfg = config(), form = cfg.forms.find(f => f.id === formId);
  if (!form) throw new Error('Форма не найдена.');
  if (values.__rank && !['leader', 'officer', 'fighter', 'recruit', 'member', 'software'].includes(values.__rank)) throw new Error('Некорректное место в составе.');
  const member = await g.members.fetch({ user: id, force: true });
  if (member.user.bot) throw new Error('Нельзя добавить бота.');
  const old = one('SELECT * FROM clan_roster WHERE guild=? AND user=?', g.id, id);
  const managed = new Set([...cfg.forms.flatMap(f => f.approved_roles || []), ...clanManagedRoles(cfg)]);
  if (old) for (const r of JSON.parse(old.managed_roles)) managed.add(r);
  if (syncRoles) {
    roles = [...new Set([...roles, ...(cfg.roster_layout?.clan_roles || [])])];
    if (roles.some(r => !managed.has(r))) throw new Error('Выбери роли, настроенные для форм клана.');
    for (const roleId of roles) {
      const role = await g.roles.fetch(roleId);
      if (!role || role.managed || role.id === g.id || !role.editable) throw new Error('Бот не может выдать роль ' + roleId);
    }
    const remove = [...managed].filter(r => !roles.includes(r) && member.roles.cache.has(r));
    for (const roleId of remove) {
      const role = await g.roles.fetch(roleId);
      if (role && !role.editable) throw new Error('Бот не может снять роль ' + roleId);
    }
    if (roles.length) await member.roles.add(roles, 'Настройка участника в панели');
    if (remove.length) await member.roles.remove(remove, 'Настройка участника в панели');
  }
  if (applyNickname && form.nickname_template) {
    const tokens = { ...values };
    form.fields.forEach((f, index) => { tokens['field' + (index + 1)] = values[f.id] || ''; });
    const nickname = form.nickname_template.replace(/\{([a-zA-Z0-9_-]+)\}/g, (_, key) => tokens[key] || '')
      .replace(/\s+/g, ' ').trim().slice(0, 32);
    if (!nickname) throw new Error('Для шаблона ника не хватает данных.');
    await member.setNickname(nickname, 'Настройка участника в панели');
  }
  const savedRoles = syncRoles ? roles : old ? JSON.parse(old.managed_roles) : [];
  run(insert, g.id, id, formId, JSON.stringify(values), JSON.stringify(savedRoles), Date.now());
  forgetMemberRoles(g.id, id);
  rosterChanged();
  if (!syncRoles) await ensureClanRoles(id);
}
export async function importMembers(roleIds, formId) {
  const g = guild(), form = config().forms.find(f => f.id === formId);
  if (!form) throw new Error('Форма не найдена.');
  const roles = await g.roles.fetch();
  if (roleIds.some(id => !roles.has(id) || id === g.id)) throw new Error('Роль не найдена на сервере.');
  const existing = new Set(listRoster().map(r => r.id));
  const hidden = new Set(all("SELECT user FROM clan_roster WHERE guild=? AND form_id='__hidden__'", g.id).map(r => r.user));
  const inactive = new Map(all("SELECT user,profile FROM clan_roster WHERE guild=? AND form_id='__inactive__'", g.id)
    .map(r => [r.user, JSON.parse(r.profile).entry]));
  const statements = [];
  let scanned = 0, matched = 0, already = 0, restored = 0;
  let after;
  for (let page = 0; page < 50; page++) {
    let members;
    try { members = await g.members.list({ limit: 1000, ...(after ? { after } : {}) }); }
    catch (error) { throw new Error('Не удалось получить участников Discord. Проверь Server Members Intent и журнал бота. ' + (error.message || '')); }
    for (const m of members.values()) {
      scanned++;
      if (m.user.bot || !roleIds.some(id => m.roles.cache.has(id))) continue;
      matched++;
      if (existing.has(m.id)) { already++; continue; }
      if (inactive.has(m.id)) {
        const saved = inactive.get(m.id);
        statements.push([insert, g.id, m.id, saved.form_id, JSON.stringify(saved.values),
          JSON.stringify(saved.managed_roles || []), Date.now()]);
        restored++; existing.add(m.id); continue;
      }
      if (hidden.has(m.id)) restored++;
      const parts = (m.nickname || m.user.username).split(' | ');
      const values = { name: parts.length > 1 ? parts.slice(1).join(' | ') : m.displayName,
        nick: parts.length > 1 ? parts[0] : '' };
      statements.push([insert, g.id, m.id, formId, JSON.stringify(values),
        JSON.stringify((form.approved_roles || []).filter(r => m.roles.cache.has(r))), Date.now()]);
      existing.add(m.id);
    }
    if (members.size < 1000) {
      if (statements.length) batch(statements);
      if (statements.length) scheduleClanRoleSync();
      rosterChanged();
      return { count: statements.length, scanned, matched, already, restored };
    }
    after = [...members.keys()].reduce((a, b) => BigInt(a) > BigInt(b) ? a : b);
  }
  throw new Error('Сервер превышает предел импорта 50 000 участников.');
}
export function removeRoster(id) {
  run('DELETE FROM clan_roster WHERE guild=? AND user=?', guild().id, id);
  // Mark as hidden so an old approved application does not reappear.
  run(insert, guild().id, id, '__hidden__', '{}', '[]', Date.now());
  rosterChanged();
}
export function hasRosterBackup() {
  return Boolean(one('SELECT guild FROM roster_resets WHERE guild=?', guild().id));
}
export function clearRoster() {
  const guildId = guild().id, entries = listRoster();
  if (!entries.length) return { count: 0 };
  const statements = [[
    'INSERT OR REPLACE INTO roster_resets (guild,snapshot,created_at) VALUES (?,?,?)',
    guildId, JSON.stringify(entries), Date.now()
  ]];
  for (const entry of entries) statements.push([insert, guildId, entry.id, '__hidden__', '{}', '[]', Date.now()]);
  batch(statements);
  rosterChanged();
  return { count: entries.length };
}
export function restoreRoster() {
  const guildId = guild().id;
  const backup = one('SELECT snapshot FROM roster_resets WHERE guild=?', guildId);
  if (!backup) throw new Error('Резервная копия списка не найдена.');
  const entries = JSON.parse(backup.snapshot);
  const hidden = new Set(all("SELECT user FROM clan_roster WHERE guild=? AND form_id='__hidden__'", guildId).map(r => r.user));
  const statements = entries.filter(r => hidden.has(r.id)).map(r => [
    insert, guildId, r.id, r.form_id, JSON.stringify(r.values), JSON.stringify(r.managed_roles || []), Date.now()
  ]);
  const count = statements.length;
  statements.push(['DELETE FROM roster_resets WHERE guild=?', guildId]);
  batch(statements);
  rosterChanged();
  scheduleClanRoleSync();
  return { count };
}
export async function excludeMember(id) {
  const g = guild(), cfg = config(), member = await g.members.fetch({ user: id, force: true });
  const old = one('SELECT managed_roles FROM clan_roster WHERE guild=? AND user=?', g.id, id);
  const managed = new Set([...cfg.forms.flatMap(f => f.approved_roles || []), ...clanManagedRoles(cfg),
    ...(old ? JSON.parse(old.managed_roles) : [])]);
  const remove = [...managed].filter(r => member.roles.cache.has(r));
  for (const id of remove) {
    const role = await g.roles.fetch(id);
    if (role && !role.editable) throw new Error('Бот не может снять роль ' + id);
  }
  if (remove.length) await member.roles.remove(remove, 'Исключён из клана');
  forgetMemberRoles(g.id, id);
  removeRoster(id);
}
