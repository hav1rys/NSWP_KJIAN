import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { config, one, all, run, batch } from './store.js';
import { businessKey, businessTier, applyResult, tierKeys, tierNames, totals, businessCategories } from './business-values.js';

const summaries = new Map(), resolving = new Set();
export function decisionButtons(source, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('business:win:' + source).setLabel('Победа').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId('business:loss:' + source).setLabel('Поражение').setStyle(ButtonStyle.Danger).setDisabled(disabled)
  );
}
export function recordBusinessEvent(source, guild, name, kind, announcement) {
  batch([
    ['UPDATE conflict_posts SET announcement=? WHERE source=?', announcement, source],
    ['INSERT OR IGNORE INTO business_events (source,guild,name,kind) VALUES (?,?,?,?)', source, guild, name, kind]
  ]);
}
export const businesses = guild => all('SELECT name_key,name,tier FROM clan_businesses WHERE guild=? ORDER BY tier,name', guild);
export const catalog = () => all('SELECT name,tier,city FROM business_catalog ORDER BY tier,name');
export function saveCatalogCities(items) {
  const known = new Set(catalog().map(r => r.name));
  if (!Array.isArray(items) || items.length > 100 || items.some(r => !r || !known.has(r.name) ||
      !['', 'Санни-Бич', 'Даунтаун', 'Парксайд'].includes(r.city))) throw new Error('Проверь города объектов.');
  batch(items.map(r => ['UPDATE business_catalog SET city=? WHERE name=?', r.city, r.name]));
}
export function setBusiness(guild, name, tier, previousKey = '') {
  const key = businessKey(name);
  if (!key || !businessCategories.includes(tier)) throw new Error('Проверь название и категорию.');
  if (previousKey && previousKey !== key && one('SELECT name_key FROM clan_businesses WHERE guild=? AND name_key=?', guild, key)) {
    throw new Error('Объект с таким названием уже существует.');
  }
  const statements = [];
  if (previousKey && previousKey !== key) statements.push(['DELETE FROM clan_businesses WHERE guild=? AND name_key=?', guild, previousKey]);
  statements.push(['INSERT OR REPLACE INTO clan_businesses (guild,name_key,name,tier) VALUES (?,?,?,?)', guild, key, name, tier]);
  batch(statements);
}
export function removeBusiness(guild, key) {
  run('DELETE FROM clan_businesses WHERE guild=? AND name_key=?', guild, key);
}
const money = n => new Intl.NumberFormat('ru-RU').format(n) + ' $';
async function updateSummary(guild) {
  const settings = config().business_settings;
  const channel = await guild.channels.fetch(settings.channel);
  if (!channel?.isTextBased() || !channel.messages) throw new Error('Канал бизнесов недоступен.');
  const rows = businesses(guild.id), sums = totals(rows, settings.values);
  const cities = new Map(catalog().map(r => [businessKey(r.name), r.city]));
  const embed = new EmbedBuilder().setTitle('Бизнесы клана').setColor(0x7861e9)
    .setDescription('Итого за одну выплату **' + money(sums.reduce((n, r) => n + r.amount, 0)) + '**');
  for (let i = 0; i < tierKeys.length; i++) {
    const tier = tierKeys[i], sum = sums[i];
    const names = rows.filter(r => r.tier === tier).map(r => r.name + (cities.get(r.name_key) ? ' · ' + cities.get(r.name_key) : '')).join('\n');
    embed.addFields({ name: tierNames[i] + ' · ' + sum.count,
      value: ('Выплата за объект: ' + money(settings.values[i]) + '\nМинимальная ставка: ' + money(settings.stakes[i]) +
        '\nИтого: **' + money(sum.amount) + '**\n' + (names || '—')).slice(0, 1024) });
  }
  const districts = rows.filter(r => r.tier === 'district');
  if (districts.length) embed.addFields({ name: 'Районы · ' + districts.length,
    value: districts.map(r => r.name).join('\n').slice(0, 1024) });
  const unknown = rows.filter(r => r.tier === 'unknown');
  if (unknown.length) embed.addFields({ name: 'Без категории · ' + unknown.length,
    value: unknown.map(r => r.name).join('\n').slice(0, 1024) });
  const previous = one('SELECT * FROM business_summaries WHERE guild=?', guild.id);
  let message;
  if (previous?.channel === channel.id) {
    try { message = await channel.messages.fetch(previous.message); }
    catch (error) { if (error.code !== 10008) throw error; }
  }
  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  if (message) await message.edit(payload);
  else message = await channel.send(payload);
  run('INSERT OR REPLACE INTO business_summaries (guild,channel,message) VALUES (?,?,?)', guild.id, channel.id, message.id);
  return message.id;
}
export function publishBusinessSummary(guild) {
  const prior = summaries.get(guild.id) || Promise.resolve();
  const next = prior.catch(() => {}).then(() => updateSummary(guild));
  summaries.set(guild.id, next);
  next.finally(() => { if (summaries.get(guild.id) === next) summaries.delete(guild.id); }).catch(() => {});
  return next;
}
export async function resolveBusiness(i) {
  const [, result, source] = i.customId.split(':');
  const cfg = config(), layout = cfg.roster_layout || {};
  const roles = [...(layout.leader_roles || []), ...(layout.officer_roles || [])];
  const memberRoles = Array.isArray(i.member.roles) ? new Set(i.member.roles) : i.member.roles.cache;
  if (!roles.some(id => memberRoles?.has(id))) {
    return i.reply({ content: 'Решение доступно лидеру и офицерам.', ephemeral: true });
  }
  await i.deferReply({ ephemeral: true });
  const event = one('SELECT * FROM business_events WHERE source=? AND guild=?', source, i.guildId);
  const post = one('SELECT announcement,voice FROM conflict_posts WHERE source=? AND guild=?', source, i.guildId);
  if (!event || post?.announcement !== i.message.id || !['win', 'loss'].includes(result)) {
    return i.editReply('Конфликт не найден.');
  }
  if (resolving.has(source)) return i.editReply('Решение уже обрабатывается.');
  resolving.add(source);
  try {
    if (event.result && event.result !== result) return i.editReply('Решение уже сохранено. Исправить состав можно в панели.');
    if (!event.result) {
      const key = businessKey(event.name), action = applyResult(event.kind, result);
      const statements = [['UPDATE business_events SET result=? WHERE source=?', result, source]];
      if (action === 'add') statements.push(['INSERT OR IGNORE INTO clan_businesses (guild,name_key,name,tier) VALUES (?,?,?,?)',
        i.guildId, key, event.name, businessTier(event.name)]);
      if (action === 'remove') statements.push(['DELETE FROM clan_businesses WHERE guild=? AND name_key=?', i.guildId, key]);
      batch(statements);
    }
    try {
      if (post.voice) {
        let voice;
        try { voice = await i.guild.channels.fetch(post.voice); }
        catch (error) { if (error.code !== 10003) throw error; }
        if (voice) await voice.delete('Конфликт завершён');
        run('UPDATE conflict_posts SET voice=NULL WHERE source=?', source);
      }
      const embed = EmbedBuilder.from(i.message.embeds[0]).setFooter({ text: result === 'win' ? 'Результат · Победа' : 'Результат · Поражение' });
      await i.message.edit({ embeds: [embed], components: [] });
      try {
        await publishBusinessSummary(i.guild);
        await i.editReply('Конфликт завершён, сводка бизнесов обновлена.');
      } catch {
        await i.editReply('Конфликт завершён. Обнови сводку вручную в панели, проверь права бота.');
      }
    } catch (error) {
      await i.editReply('Результат сохранён. Не удалось закрыть войс или обновить сообщение. Проверь права бота и повтори нажатие.');
      throw error;
    }
  } finally { resolving.delete(source); }
}
