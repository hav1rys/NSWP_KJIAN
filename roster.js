import { config, one, all, run, batch } from './store.js';
import { targetGuild } from './bot.js';
import { rosterGroups, clanManagedRoles } from './roster-groups.js';

const guild = () => targetGuild(config().guild_id);
const insert = 'INSERT OR REPLACE INTO clan_roster (guild,user,form_id,profile,managed_roles,updated_at) VALUES (?,?,?,?,?,?)';
let changed = () => {};
export function onRosterChanged(fn) { changed = fn; }
export function rosterChanged() { changed(); }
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
  return [...entries.values()].filter(r => r.form_id !== '__hidden__');
}
export async function rosterWithRoles(layout) {
  const g = guild(), entries = listRoster(), result = [];
  for (let offset = 0; offset < entries.length; offset += 5) {
    const batch = await Promise.all(entries.slice(offset, offset + 5).map(async entry => {
      try {
        const member = await g.members.fetch({ user: entry.id, force: true });
        const roles = [...member.roles.cache.values()].filter(r => r.id !== g.id)
          .sort((a, b) => b.position - a.position).map(r => ({ id: r.id, name: r.name }));
        return { ...entry, discord_name: member.displayName, discord_roles: roles,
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
export async function rosterOptions() {
  const g = guild();
  const roles = await g.roles.fetch();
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
  rosterChanged();
}
export async function importMembers(roleIds, formId) {
  const g = guild(), form = config().forms.find(f => f.id === formId);
  if (!form) throw new Error('Форма не найдена.');
  const roles = await g.roles.fetch();
  if (roleIds.some(id => !roles.has(id) || id === g.id)) throw new Error('Роль не найдена на сервере.');
  const existing = new Set(listRoster().map(r => r.id));
  const hidden = new Set(all("SELECT user FROM clan_roster WHERE guild=? AND form_id='__hidden__'", g.id).map(r => r.user));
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
  removeRoster(id);
}
