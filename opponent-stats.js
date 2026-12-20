import { createHash } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, escapeMarkdown } from 'discord.js';
import { all, one, run, batch, config } from './store.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const safe = value => escapeMarkdown(String(value)).replace(/@/g, '@\u200b');
export function opponentIdentity(value) {
  const name = String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 70 || /[\r\n\x00-\x1f]/.test(String(value))) {
    throw new Error('Укажи название клана от 2 до 70 символов.');
  }
  const key = createHash('sha256').update(name.toLocaleLowerCase('ru-RU')).digest('hex');
  return { name, key };
}
export function currentWipe(guild) {
  return one('SELECT * FROM stat_wipes WHERE guild=? ORDER BY id DESC LIMIT 1', guild) ||
    (run('INSERT INTO stat_wipes (guild,started) VALUES (?,?)', guild, Date.now()),
      one('SELECT * FROM stat_wipes WHERE guild=? ORDER BY id DESC LIMIT 1', guild));
}
export function newWipe(guild) {
  run('INSERT INTO stat_wipes (guild,started) VALUES (?,?)', guild, Date.now());
  return currentWipe(guild);
}
export function pruneOpponents(now = Date.now()) {
  if (one('SELECT 1 AS found FROM opponent_cache WHERE expires<=? LIMIT 1', now)) {
    run('DELETE FROM opponent_cache WHERE expires<=?', now);
  }
}
function cacheStatement(guild, identity, at) {
  return ['INSERT OR REPLACE INTO opponent_cache (guild,opponent_key,name,expires) VALUES (?,?,?,?)',
    guild, identity.key, identity.name, at + WEEK];
}
export function rememberConflict(source, guild, opponent) {
  const identity = opponentIdentity(opponent), at = Date.now(), wipe = currentWipe(guild);
  pruneOpponents(at);
  batch([
    ['INSERT OR IGNORE INTO conflict_stats (source,guild,wipe,opponent,opponent_key,created) VALUES (?,?,?,?,?,?)',
      source, guild, wipe.id, identity.name, identity.key, at],
    cacheStatement(guild, identity, at)
  ]);
}
export function resultStatsStatements(source, guild, opponent, ours, theirs, at = Date.now()) {
  const identity = opponentIdentity(opponent);
  if (![ours, theirs].every(n => Number.isInteger(n) && n >= 0 && n <= 999)) throw new Error('Проверь количество участников.');
  const existing = one('SELECT source FROM conflict_stats WHERE source=? AND guild=?', source, guild);
  const statements = existing ? [] : [['INSERT INTO conflict_stats (source,guild,wipe,opponent,opponent_key,created) VALUES (?,?,?,?,?,?)',
    source, guild, currentWipe(guild).id, identity.name, identity.key, at]];
  return [...statements,
    ['UPDATE conflict_stats SET opponent=?,opponent_key=?,resolved=?,ours=?,theirs=? WHERE source=? AND guild=?',
      identity.name, identity.key, at, ours, theirs, source, guild],
    cacheStatement(guild, identity, at)];
}
export function recentOpponents(guild) {
  pruneOpponents();
  return all('SELECT name,opponent_key FROM opponent_cache WHERE guild=? AND expires>? ORDER BY expires DESC', guild, Date.now());
}
export function statsRows(guild) {
  const wipe = currentWipe(guild);
  return all(`SELECT s.*, e.name AS object_name,e.kind,e.tier,e.result FROM conflict_stats s
    JOIN business_events e ON e.source=s.source AND e.guild=s.guild
    WHERE s.guild=? AND s.wipe=? AND e.result IN ('win','loss') AND s.resolved IS NOT NULL
    ORDER BY s.resolved DESC`, guild, wipe.id);
}
export function summarize(rows) {
  const known = rows.filter(r => r.ours !== null && r.theirs !== null);
  const sum = key => known.reduce((n, r) => n + Number(r[key]), 0);
  const ours = sum('ours'), theirs = sum('theirs');
  const wins = rows.filter(r => r.result === 'win').length;
  return { count: rows.length, wins, losses: rows.length - wins, known: known.length, ours, theirs,
    avgOurs: known.length ? ours / known.length : null, avgTheirs: known.length ? theirs / known.length : null,
    attacks: rows.filter(r => r.kind === 'attack').length, defenses: rows.filter(r => r.kind === 'defense').length };
}
export function groupOpponents(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.opponent_key)) groups.set(row.opponent_key, { key: row.opponent_key, name: row.opponent, rows: [] });
    groups.get(row.opponent_key).rows.push(row);
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || a.name.localeCompare(b.name, 'ru'));
}
const avg = n => n === null ? '—' : n.toFixed(1);
export function statsText(rows) {
  const s = summarize(rows);
  return `Конфликтов: **${s.count}** · Побед: **${s.wins}** · Поражений: **${s.losses}**\n` +
    `Атак: ${s.attacks} · Защит: ${s.defenses}\n` +
    `Участий за нас: **${s.ours}** · За соперника: **${s.theirs}**\n` +
    `В среднем за конфликт: **${avg(s.avgOurs)}** / **${avg(s.avgTheirs)}**\n` +
    `С указанной посещаемостью: ${s.known} из ${s.count}`;
}
export function historyLines(rows, limit = 8) {
  return rows.slice(0, limit).map(r => `<t:${Math.floor(Number(r.resolved) / 1000)}:d> · ${safe(r.object_name)} · ` +
    `${r.result === 'win' ? 'Победа' : 'Поражение'} · ${safe(r.opponent)} · ${r.ours ?? '—'}/${r.theirs ?? '—'}`).join('\n');
}
function controls(groups, page) {
  const pages = Math.max(1, Math.ceil(groups.length / 25));
  page = Math.max(0, Math.min(page, pages - 1));
  const rows = [];
  const subset = groups.slice(page * 25, page * 25 + 25);
  if (subset.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
    .setCustomId('opstats:select').setPlaceholder('Выбери клан соперника')
    .addOptions(subset.map(g => ({ label: g.name.slice(0, 100), value: g.key,
      description: ('Конфликтов: ' + g.rows.length).slice(0, 100) })))));
  if (pages > 1) rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('opstats:page:' + (page - 1)).setLabel('Назад').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId('opstats:page:' + (page + 1)).setLabel('Далее').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)));
  return rows;
}
export function statsMenu(guild, page = 0, selected = '', historyPage = 0) {
  const rows = statsRows(guild), groups = groupOpponents(rows), group = groups.find(g => g.key === selected);
  const embed = new EmbedBuilder().setColor(0x7861e9).setTitle(group ? 'Соперник · ' + safe(group.name) : 'Статистика конфликтов за вайп')
    .setDescription(statsText(group ? group.rows : rows));
  const components = controls(groups, page);
  if (group?.rows.length) {
    const objects = new Map();
    for (const row of group.rows) {
      const list = objects.get(row.object_name) || [];
      list.push(row); objects.set(row.object_name, list);
    }
    const breakdown = [...objects].sort((a, b) => b[1].length - a[1].length).slice(0, 8).map(([name, list]) => {
      const s = summarize(list);
      return safe(name) + ' · ' + s.wins + 'П / ' + s.losses + 'Пр';
    }).join('\n');
    embed.addFields({ name: 'По объектам · победы / поражения', value: breakdown.slice(0, 1024) });
    const pages = Math.ceil(group.rows.length / 6);
    historyPage = Math.max(0, Math.min(historyPage, pages - 1));
    embed.addFields({ name: 'История · ' + (historyPage + 1) + '/' + pages,
      value: historyLines(group.rows.slice(historyPage * 6), 6).slice(0, 1024) });
    if (pages > 1) components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('opstats:history:' + group.key + ':' + (historyPage - 1))
        .setLabel('История ←').setStyle(ButtonStyle.Secondary).setDisabled(historyPage === 0),
      new ButtonBuilder().setCustomId('opstats:history:' + group.key + ':' + (historyPage + 1))
        .setLabel('История →').setStyle(ButtonStyle.Secondary).setDisabled(historyPage >= pages - 1)));
  }
  return { embeds: [embed], components, allowedMentions: { parse: [] } };
}
export async function handleStatsInteraction(i) {
  if (!i.guildId) return;
  if (i.customId === 'opstats:open') return i.reply({ ...statsMenu(i.guildId), ephemeral: true });
  if (i.customId === 'opstats:select' && i.isStringSelectMenu()) {
    const groups = groupOpponents(statsRows(i.guildId)), index = groups.findIndex(g => g.key === i.values[0]);
    return i.update(statsMenu(i.guildId, Math.max(0, Math.floor(index / 25)), i.values[0]));
  }
  if (i.customId.startsWith('opstats:history:')) {
    const [, , key, rawPage] = i.customId.split(':');
    const index = groupOpponents(statsRows(i.guildId)).findIndex(g => g.key === key);
    return i.update(statsMenu(i.guildId, Math.max(0, Math.floor(index / 25)), key, Number(rawPage) || 0));
  }
  if (i.customId.startsWith('opstats:page:')) return i.update(statsMenu(i.guildId, Number(i.customId.split(':')[2]) || 0));
}
const queues = new Map();
async function updateOpponentReport(guild) {
  const channel = await guild.channels.fetch(config().activity_settings.opponents_channel);
  if (!channel?.isTextBased() || !channel.messages) throw new Error('Канал статистики кланов недоступен.');
  const rows = statsRows(guild.id), groups = groupOpponents(rows);
  const embed = new EmbedBuilder().setTitle('Статистика конфликтов с кланами').setColor(0x7861e9)
    .setDescription(statsText(rows) + '\nКланов: **' + groups.length + '**');
  const top = groups.slice(0, 10).map(g => safe(g.name) + ' · ' + g.rows.length).join('\n');
  embed.addFields({ name: 'Соперники по числу конфликтов', value: (top || 'Пока нет данных.').slice(0, 1024) });
  const recent = historyLines(rows, 5);
  if (recent) embed.addFields({ name: 'Последние результаты · за нас / за них', value: recent.slice(0, 1024) });
  const button = new ButtonBuilder().setCustomId('opstats:open').setLabel('Статистика по кланам').setStyle(ButtonStyle.Primary);
  const payload = { embeds: [embed], components: [new ActionRowBuilder().addComponents(button)], allowedMentions: { parse: [] } };
  const previous = one('SELECT * FROM opponent_reports WHERE guild=?', guild.id);
  let message;
  if (previous?.channel === channel.id) {
    try { message = await channel.messages.fetch(previous.message); } catch (error) { if (error.code !== 10008) throw error; }
  }
  if (message) await message.edit(payload);
  else message = await channel.send(payload);
  run('INSERT OR REPLACE INTO opponent_reports (guild,channel,message) VALUES (?,?,?)', guild.id, channel.id, message.id);
  return message.id;
}
export function publishOpponentReport(guild) {
  const prior = queues.get(guild.id) || Promise.resolve();
  const next = prior.catch(() => {}).then(() => updateOpponentReport(guild));
  queues.set(guild.id, next);
  next.finally(() => { if (queues.get(guild.id) === next) queues.delete(guild.id); }).catch(() => {});
  return next;
}
