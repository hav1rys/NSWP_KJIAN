import { EmbedBuilder, ChannelType, escapeMarkdown } from 'discord.js';
import { config, saveConfig, one, all, run } from './store.js';
import { targetGuild } from './bot.js';
import { listRoster } from './roster.js';

export function layout() {
  const c = config();
  return {
    channel: c.members_channel, title: 'Состав клана', color: '#7861e9',
    leader_title: 'Лидер', officer_title: 'Офицеры', member_title: 'Участники',
    responsibility_title: 'Ответственные лица', leader_roles: [], officer_roles: [],
    responsibilities: [], ...c.roster_layout
  };
}
export function saveLayout(value) { saveConfig({ ...config(), roster_layout: value }); }
const guild = () => targetGuild(config().guild_id);
const clean = value => escapeMarkdown(String(value || '')).replace(/@/g, '@\u200b');
function mentionText(text) {
  const value = text.trim();
  return /^\d{17,20}$/.test(value) ? `<@${value}>` : value;
}
function chunks(lines, size = 3700) {
  const result = []; let current = '';
  for (const line of lines) {
    const parts = String(line).match(/[\s\S]{1,3500}/gu) || [''];
    for (const part of parts) {
      if (current && current.length + part.length + 1 > size) { result.push(current); current = ''; }
      current += (current ? '\n' : '') + part;
    }
  }
  if (current) result.push(current);
  return result;
}
export async function renderLayout() {
  const g = guild(), l = layout(), roster = listRoster();
  const groups = [[], [], []];
  // Resolve current Discord roles, limiting concurrent requests.
  for (let offset = 0; offset < roster.length; offset += 5) {
    const members = await Promise.all(roster.slice(offset, offset + 5).map(r =>
      g.members.fetch({ user: r.id, force: true }).then(member => ({ r, member })).catch(error => {
        if (error.code === 10007) return null;
        throw error;
      })));
    for (const item of members) {
      if (!item) continue;
      const { r, member } = item;
      const rank = l.leader_roles.some(id => member.roles.cache.has(id)) ? 0
        : l.officer_roles.some(id => member.roles.cache.has(id)) ? 1 : 2;
      const name = r.values.nick || r.values.name || member.displayName;
      groups[rank].push({ id: r.id, name: String(name).slice(0, 100) });
    }
  }
  const lines = [];
  for (const [index, title] of [l.leader_title, l.officer_title, l.member_title].entries()) {
    if (!groups[index].length) continue;
    if (lines.length) lines.push('');
    lines.push('**' + clean(title) + '**');
    groups[index].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    for (const m of groups[index]) lines.push('• <@' + m.id + '> · ' + clean(m.name));
  }
  if (l.responsibilities.length) {
    if (lines.length) lines.push('');
    lines.push('**' + clean(l.responsibility_title) + '**');
    for (const r of l.responsibilities) {
      lines.push((r.title ? '**' + clean(r.title) + ':** ' : '') + mentionText(r.text));
    }
  }
  const descriptions = chunks(lines.length ? lines : ['Состав пока пуст.']);
  return descriptions.map((description, index) => ({
    title: index ? l.title + ' · ' + (index + 1) : l.title,
    description, color: parseInt(l.color.slice(1), 16)
  }));
}
export async function publishLayout() {
  const g = guild(), l = layout(), channel = await g.channels.fetch(l.channel);
  if (channel?.type !== ChannelType.GuildText) throw new Error('Выбери текстовый канал.');
  const embeds = await renderLayout();
  const previous = new Map(all('SELECT position,message FROM roster_publications WHERE channel=?', channel.id)
    .map(r => [Number(r.position), r.message]));
  for (const [index, data] of embeds.entries()) {
    const payload = { embeds: [new EmbedBuilder(data)], allowedMentions: { parse: [] } };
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
  // Remove only surplus messages previously created by this feature.
  for (const [index, id] of previous) {
    try { await (await channel.messages.fetch(id)).delete(); }
    catch (error) { if (error.code !== 10008) throw error; }
    run('DELETE FROM roster_publications WHERE channel=? AND position=?', channel.id, index);
  }
  return { count: embeds.length };
}
