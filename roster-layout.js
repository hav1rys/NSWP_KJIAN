import { EmbedBuilder, ChannelType, escapeMarkdown, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { config, saveConfig, one, all, run } from './store.js';
import { targetGuild } from './bot.js';
import { listRoster } from './roster.js';
import { softwareRoleIds, rosterGroups, rosterGroupOrder } from './roster-groups.js';

export function layout() {
  const c = config();
  return {
    channel: c.members_channel, title: 'Состав клана:', color: '#7861e9',
    leader_title: 'Лидер', officer_title: 'Офицеры', member_title: 'Участники',
    software_title: 'Софтеры', responsibility_title: 'Ответственные лица',
    fighter_title: 'Бойцы', recruit_title: 'Новобранцы',
    leader_roles: [], officer_roles: [], fighter_roles: [], recruit_roles: [], clan_roles: [],
    responsibilities: [], ...c.roster_layout, software_roles: softwareRoleIds(c)
  };
}
export function saveLayout(value) { saveConfig({ ...config(), roster_layout: value }); }
const guild = () => targetGuild(config().guild_id);
const clean = value => escapeMarkdown(String(value || '')).replace(/@/g, '@\u200b');
const color = l => parseInt(l.color.slice(1), 16);
function mentionText(text) {
  const value = text.trim();
  return /^\d{17,20}$/.test(value) ? `<@${value}>` : value;
}
function sectionEmbeds(title, rows, withUid, colorValue) {
  const result = [];
  for (let i = 0; i < rows.length; i += 18) {
    const part = rows.slice(i, i + 18);
    const prefix = part.length > 1 ? '• ' : '';
    const tags = part.map(r => prefix + '<@' + r.id + '>').join('\n');
    const uids = part.map(r => prefix + clean(r.uid || '—').slice(0, 40)).join('\n');
    const fields = [{ name: 'Тэг', value: tags, inline: true }];
    if (withUid) fields.push({ name: 'UID', value: uids, inline: true });
    result.push({ title: i ? title + ' · ' + (Math.floor(i / 18) + 1) : title, color: colorValue, fields });
  }
  return result;
}
export async function renderLayout() {
  const g = guild(), l = layout(), roster = listRoster(), groups = new Map(rosterGroupOrder.map(key => [key, []]));
  for (let offset = 0; offset < roster.length; offset += 5) {
    const members = await Promise.all(roster.slice(offset, offset + 5).map(r =>
      g.members.fetch({ user: r.id, force: true }).then(member => ({ r, member })).catch(error => {
        if (error.code === 10007) return null;
        throw error;
      })));
    for (const item of members) {
      if (!item) continue;
      const { r, member } = item;
      const entry = { id: r.id, uid: r.values.uid || '' };
      for (const group of rosterGroups(r, new Set(member.roles.cache.keys()), l)) {
        groups.get(group).push(entry);
      }
    }
  }
  const c = color(l), embeds = [{ title: l.title, color: c }];
  groups.forEach((rows, group) => {
    if (rows.length) embeds.push(...sectionEmbeds(l[group + '_title'], rows, group !== 'software', c));
  });
  for (let i = 0; i < l.responsibilities.length; i += 6) {
    const part = l.responsibilities.slice(i, i + 6);
    // Keep individual field values within Discord's embed limits.
    for (const r of part) {
      const text = mentionText(r.text);
      const pieces = [];
      let remaining = text;
      while (remaining.length) {
        let length = Math.min(900, remaining.length);
        if (length < remaining.length && /[\uD800-\uDBFF]/.test(remaining[length - 1])) length--;
        pieces.push(remaining.slice(0, length)); remaining = remaining.slice(length);
      }
      if (!pieces.length) pieces.push('—');
      for (let n = 0; n < pieces.length; n++) {
        const field = { name: (r.title || 'Ответственность') + (n ? ' · далее' : ''), value: pieces[n], inline: true };
        embeds.push({ title: l.responsibility_title, color: c, fields: [field] });
      }
    }
  }
  // Combine responsibility fields into cards while respecting Discord limits.
  const compact = [];
  for (const e of embeds) {
    const last = compact.at(-1);
    if (e.title === l.responsibility_title && last?.title === e.title && last.fields &&
        last.fields.length < 6 && embedSize(last) + embedSize(e) < 5500) last.fields.push(...e.fields);
    else compact.push(e);
  }
  return compact;
}
function embedSize(e) {
  return (e.title || '').length + (e.description || '').length +
    (e.fields || []).reduce((n, f) => n + f.name.length + f.value.length, 0);
}
function bundles(embeds) {
  const result = []; let current = [], size = 0;
  for (const e of embeds) {
    const length = embedSize(e);
    if (current.length && (current.length >= 10 || size + length > 5900)) {
      result.push(current); current = []; size = 0;
    }
    current.push(e); size += length;
  }
  if (current.length) result.push(current);
  return result;
}
export async function publishLayout() {
  const g = guild(), l = layout(), channel = await g.channels.fetch(l.channel);
  if (channel?.type !== ChannelType.GuildText) throw new Error('Выбери текстовый канал.');
  const embeds = await renderLayout(), groups = bundles(embeds);
  const previous = new Map(all('SELECT position,message FROM roster_publications WHERE channel=?', channel.id)
    .map(r => [Number(r.position), r.message]));
  for (const [index, group] of groups.entries()) {
    const controls = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('clanmanage:member').setLabel('Добавить участника').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('clanmanage:software').setLabel('Добавить софтера').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('clanmanage:exclude').setLabel('Исключить').setStyle(ButtonStyle.Danger)
    );
    const payload = { embeds: group.map(e => new EmbedBuilder(e)), allowedMentions: { parse: [] },
      components: index === groups.length - 1 ? [controls] : [] };
    let message;
    if (previous.has(index)) {
      try { message = await channel.messages.fetch(previous.get(index)); }
      catch (error) { if (error.code !== 10008) throw error; }
    }
    if (message) await message.edit(payload);
    else {
      message = await channel.send(payload);
      run('INSERT OR REPLACE INTO roster_publications (channel,position,message) VALUES (?,?,?)',
        channel.id, index, message.id);
    }
    previous.delete(index);
  }
  for (const [index, id] of previous) {
    try { await (await channel.messages.fetch(id)).delete(); }
    catch (error) { if (error.code !== 10008) throw error; }
    run('DELETE FROM roster_publications WHERE channel=? AND position=?', channel.id, index);
  }
  return { count: embeds.length };
}
let timer;
export function scheduleLayoutUpdate() {
  const l = layout();
  if (!one('SELECT message FROM roster_publications WHERE channel=? LIMIT 1', l.channel)) return;
  clearTimeout(timer);
  timer = setTimeout(() => publishLayout().catch(error => console.error('Обновление состава:', error.message)), 3000);
  timer.unref();
}
