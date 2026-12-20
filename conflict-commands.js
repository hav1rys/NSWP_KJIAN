import { SlashCommandBuilder, ChannelType, PermissionFlagsBits } from 'discord.js';
import { config } from './store.js';
import { catalog } from './business-ledger.js';
import { formatFrom } from './conflict-parser.js';
import { businessTier } from './business-values.js';
import { userZone, saveUserZone, parseUserTime, timeSuggestions } from './conflict-time.js';
import { publishConflict } from './conflicts.js';

export function conflictCommands() {
  return [
    new SlashCommandBuilder().setName('конфликты').setDescription('Создать конфликт клана').setDMPermission(false)
      .addStringOption(o => o.setName('время').setDescription('ЧЧ:ММ в личном поясе или метка Discord').setRequired(true).setAutocomplete(true).setMaxLength(100))
      .addStringOption(o => o.setName('бизнес').setDescription('Выбери бизнес из справочника или введи название').setRequired(true).setAutocomplete(true).setMaxLength(70))
      .addStringOption(o => o.setName('формат').setDescription('Игроков на сторону').setRequired(true)
        .addChoices(...['3x3', '6x6', '12x12'].map(value => ({ name: value, value }))))
      .addStringOption(o => o.setName('тип').setDescription('Атака или защита').setRequired(true)
        .addChoices({ name: '⚔️ Атака', value: 'attack' }, { name: '🛡️ Защита', value: 'defense' })),
    new SlashCommandBuilder().setName('часовой-пояс').setDescription('Сохранить личный часовой пояс для конфликтов')
      .setDMPermission(false).addStringOption(o => o.setName('зона').setDescription('Например Europe/Moscow')
        .setRequired(true).setAutocomplete(true).setMaxLength(80))
  ];
}
const zones = [...new Set(['UTC', ...(Intl.supportedValuesOf?.('timeZone') || []), 'Europe/Moscow', 'Europe/Amsterdam'])];
export async function conflictAutocomplete(i) {
  const focused = i.options.getFocused(true), query = String(focused.value || '').toLowerCase();
  let choices = [];
  if (i.commandName === 'часовой-пояс' && focused.name === 'зона') {
    choices = zones.filter(z => z.toLowerCase().includes(query)).slice(0, 25).map(z => ({ name: z, value: z }));
  } else if (i.commandName === 'конфликты' && focused.name === 'бизнес') {
    choices = catalog().filter(r => (r.name + ' ' + r.city + (r.tier === 'district' ? ' район' : '')).toLowerCase().includes(query)).slice(0, 25)
      .map(r => ({ name: (r.name + (r.tier === 'district' ? ' · район · 12x12' : r.city ? ' · ' + r.city : '')).slice(0, 100), value: r.name }));
  } else if (i.commandName === 'конфликты' && focused.name === 'время') {
    choices = timeSuggestions(query, userZone(i.user.id));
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
    const at = parseUserTime(i.options.getString('время', true), userZone(i.user.id));
    const name = i.options.getString('бизнес', true).trim();
    let format = formatFrom(i.options.getString('формат', true));
    if (businessTier(name) === 'district') format = formatFrom('12x12');
    const type = i.options.getString('тип', true);
    if (!name || !format || !['attack', 'defense'].includes(type)) throw new Error('Проверь поля команды.');
    const channel = await i.guild.channels.fetch(settings.channel);
    if (channel?.type !== ChannelType.GuildText || !channel.permissionsFor(i.member)?.has(PermissionFlagsBits.SendMessages) ||
        !channel.permissionsFor(i.member)?.has(PermissionFlagsBits.ViewChannel)) {
      throw new Error('Нет доступа к каналу конфликтов.');
    }
    const announcement = await publishConflict({ id: i.id, guild: i.guild, channel }, settings, { name, format, type, at });
    await i.editReply('Конфликт опубликован · ' + announcement.url);
  } catch (error) { await i.editReply('Не удалось создать конфликт · ' + error.message); }
}
