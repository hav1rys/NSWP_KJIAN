import { SlashCommandBuilder, ChannelType, PermissionFlagsBits } from 'discord.js';
import { config } from './store.js';
import { catalog, businesses } from './business-ledger.js';
import { businessKey, conflictRules } from './business-values.js';
import { userZone, saveUserZone, parseUserTime, timeSuggestions, mskZones } from './conflict-time.js';
import { publishConflict } from './conflicts.js';
import { recentOpponents } from './opponent-stats.js';

export function conflictCommands() {
  return [
    new SlashCommandBuilder().setName('конфликты').setDescription('Создать конфликт клана').setDMPermission(false)
      .addStringOption(o => o.setName('бизнес').setDescription('Выбери бизнес из справочника или введи название').setRequired(true).setAutocomplete(true).setMaxLength(70))
      .addStringOption(o => o.setName('время').setDescription('Местное время или ближайший слот').setRequired(true).setAutocomplete(true).setMaxLength(100))
      .addStringOption(o => o.setName('клан').setDescription('Клан соперника').setRequired(true).setAutocomplete(true).setMaxLength(70)),
    new SlashCommandBuilder().setName('часовой-пояс').setDescription('Сохранить личный часовой пояс для конфликтов')
      .setDMPermission(false).addStringOption(o => o.setName('зона').setDescription('Смещение относительно Москвы')
        .setRequired(true).setAutocomplete(true).setMaxLength(80))
  ];
}
function available(guild) {
  const owned = businesses(guild), items = new Map(catalog().map(r => [businessKey(r.name), r]));
  for (const row of owned) if (!items.has(businessKey(row.name))) items.set(businessKey(row.name), row);
  return { owned, catalog: [...items.values()] };
}
export async function conflictAutocomplete(i) {
  const focused = i.options.getFocused(true), query = String(focused.value || '').toLowerCase();
  let choices = [];
  if (i.commandName === 'часовой-пояс' && focused.name === 'зона') {
    const q = query.replace(/мск/g, 'msk');
    choices = mskZones.filter(z => z.toLowerCase().includes(q)).map(z => ({ name: z, value: z }));
  } else if (i.commandName === 'конфликты' && focused.name === 'бизнес') {
    choices = available(i.guildId).catalog.filter(r => (r.name + ' ' + (r.city || '') + (r.tier === 'district' ? ' район' : '')).toLowerCase().includes(query)).slice(0, 25)
      .map(r => ({ name: (r.name + (r.tier === 'district' ? ' · район · 12x12' : r.city ? ' · ' + r.city : '')).slice(0, 100), value: r.name }));
  } else if (i.commandName === 'конфликты' && focused.name === 'клан') {
    choices = recentOpponents(i.guildId).filter(r => r.name.toLowerCase().includes(query)).slice(0, 25)
      .map(r => ({ name: r.name, value: r.name }));
  } else if (i.commandName === 'конфликты' && focused.name === 'время') {
    const settings = config().conflict_settings, data = available(i.guildId);
    let district = false;
    try { district = conflictRules(i.options.getString('бизнес') || '', data.owned, data.catalog).tier === 'district'; } catch {}
    choices = timeSuggestions(query, userZone(i.user.id), district ? settings.district_times : settings.business_times);
  }
  await i.respond(choices);
}
export async function handleConflictCommand(i) {
  if (i.commandName === 'часовой-пояс') {
    try {
      const zone = i.options.getString('зона', true);
      saveUserZone(i.user.id, zone);
      return i.reply({ content: 'Личный часовой пояс сохранён · ' + zone, ephemeral: true });
    } catch (error) { return i.reply({ content: error.message, ephemeral: true }); }
  }
  await i.deferReply({ ephemeral: true });
  try {
    const settings = config().conflict_settings;
    if (!settings.enabled) throw new Error('Создание конфликтов отключено в панели.');
    const name = i.options.getString('бизнес', true).trim();
    const at = parseUserTime(i.options.getString('время', true), userZone(i.user.id));
    if (!name) throw new Error('Выбери бизнес или район.');
    const channel = await i.guild.channels.fetch(settings.channel);
    if (channel?.type !== ChannelType.GuildText || !channel.permissionsFor(i.member)?.has(PermissionFlagsBits.SendMessages) ||
        !channel.permissionsFor(i.member)?.has(PermissionFlagsBits.ViewChannel)) {
      throw new Error('Нет доступа к каналу конфликтов.');
    }
    const opponent = i.options.getString('клан', true);
    const announcement = await publishConflict({ id: i.id, guild: i.guild, channel }, settings, { name, at, opponent }, { actor: i.user.id });
    await i.editReply('Конфликт опубликован · ' + announcement.url);
  } catch (error) { await i.editReply('Не удалось создать конфликт · ' + error.message); }
}
