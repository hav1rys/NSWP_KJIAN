import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { config, one, all, run } from './store.js';
import { statsRows, historyLines } from './opponent-stats.js';

let activeGuild;
const delivery = [], recentErrors = new Map(), reportQueues = new Map();
let sending = false;
export function setAuditGuild(guild) { activeGuild = guild; }
export function clearAuditGuild() { activeGuild = null; }
function clean(value) {
  let text = String(value || '');
  for (const key of ['DISCORD_TOKEN', 'DISCORD_CLIENT_SECRET', 'PANEL_PASSWORD', 'PANEL_SESSION_SECRET']) {
    const secret = process.env[key];
    if (secret) text = text.split(secret).join('[скрыто]');
  }
  return text.replace(/(?:Bearer\s+|(?:token|password|secret|authorization)\s*[:=]\s*)[^\s,;]+/giu, '[скрыто]')
    .replace(/[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}/g, '[скрыто]')
    .replace(/https?:\/\/[^\s?]+\?[^\s]+/gi, '[ссылка скрыта]').slice(0, 1200);
}
async function drain() {
  if (sending) return;
  sending = true;
  try {
    while (delivery.length) {
      const { guild, action, details, actor, level, at } = delivery.shift();
      try {
        const channel = await guild.channels.fetch(config().activity_settings.audit_channel);
        if (!channel?.isTextBased() || !channel.send) throw new Error('Канал журнала недоступен.');
        const embed = new EmbedBuilder().setColor(level === 'error' ? 0xed4245 : 0x7861e9)
          .setTitle(action).setDescription(details || '—').setTimestamp(at);
        if (actor) embed.setFooter({ text: 'Инициатор: ' + actor });
        await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      } catch (error) { console.error('Отправка журнала:', clean(error.message)); }
    }
  } finally { sending = false; }
}
export function auditEvent(guildId, action, details = '', actor = '', level = 'info') {
  const guild = typeof guildId === 'string' ? guildId : activeGuild?.id;
  if (!guild) return;
  const at = Date.now(), title = clean(action).slice(0, 200), body = clean(details);
  try { run('INSERT INTO clan_audit (guild,at,actor,action,details,level) VALUES (?,?,?,?,?,?)',
    guild, at, clean(actor), title, body, level); }
  catch (error) { console.error('Запись журнала:', clean(error.message)); return; }
  if (activeGuild?.id === guild && delivery.length < 200) {
    delivery.push({ guild: activeGuild, action: title, details: body, actor: clean(actor), level, at });
    void drain();
  }
}
export function auditBotError(message) {
  if (!activeGuild) return;
  const detail = clean(message), now = Date.now(), last = recentErrors.get(detail) || 0;
  if (now - last < 60000) return;
  recentErrors.set(detail, now);
  if (recentErrors.size > 200) for (const [key, time] of recentErrors) if (now - time > 60000) recentErrors.delete(key);
  auditEvent(activeGuild.id, 'Ошибка бота', detail, '', 'error');
}
export const auditRows = guild => all('SELECT * FROM clan_audit WHERE guild=? ORDER BY id DESC LIMIT 100', guild);
export const lossRows = guild => all('SELECT * FROM business_losses WHERE guild=? ORDER BY at DESC', guild);
async function updateLossReport(guild) {
  const settings = config().activity_settings, channel = await guild.channels.fetch(settings.losses_channel);
  if (!channel?.isTextBased() || !channel.messages) throw new Error('Канал отчёта о потерях недоступен.');
  const rows = lossRows(guild.id), districts = rows.filter(r => r.tier === 'district').length;
  const embed = new EmbedBuilder().setTitle('Потери бизнесов и районов').setColor(0xed4245)
    .setDescription('Всего потерь **' + rows.length + '**\nБизнесы **' + (rows.length - districts) + '** · Районы **' + districts + '**');
  const recent = rows.slice(0, 10).map(r => {
    const stats = one('SELECT opponent,ours,theirs FROM conflict_stats WHERE source=? AND guild=?', r.source, guild.id);
    return '<t:' + Math.floor(Number(r.at) / 1000) + ':f> · ' + escapeMarkdown(r.name) +
      (r.tier === 'district' ? ' · район' : ' · бизнес') +
      (stats ? ' · ' + escapeMarkdown(stats.opponent).replace(/@/g, '@\u200b') + ' · ' + stats.ours + '/' + stats.theirs : '');
  }).join('\n');
  embed.addFields({ name: 'Последние потери', value: (recent || 'Потерь пока нет.').slice(0, 1024) });
  const results = historyLines(statsRows(guild.id), 5);
  if (results) embed.addFields({ name: 'Последние результаты за вайп · за нас / за них', value: results.slice(0, 1024) });
  const previous = one('SELECT * FROM loss_reports WHERE guild=?', guild.id);
  let message;
  if (previous?.channel === channel.id) {
    try { message = await channel.messages.fetch(previous.message); }
    catch (error) { if (error.code !== 10008) throw error; }
  }
  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  if (message) await message.edit(payload);
  else message = await channel.send(payload);
  run('INSERT OR REPLACE INTO loss_reports (guild,channel,message) VALUES (?,?,?)', guild.id, channel.id, message.id);
  return message.id;
}
export function publishLossReport(guild) {
  const previous = reportQueues.get(guild.id) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => updateLossReport(guild));
  reportQueues.set(guild.id, next);
  next.finally(() => { if (reportQueues.get(guild.id) === next) reportQueues.delete(guild.id); }).catch(() => {});
  return next;
}
