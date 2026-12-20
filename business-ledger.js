import { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { config, one, all, run, batch } from './store.js';
import { businessKey, businessTier, applyResult, tierKeys, tierNames, totals, businessCategories } from './business-values.js';
import { auditEvent, auditBotError, publishLossReport } from './clan-audit.js';
import { one as findStats } from './store.js';
import { opponentIdentity, resultStatsStatements, publishOpponentReport } from './opponent-stats.js';

const summaries = new Map(), resolving = new Set();
export function decisionButtons(source, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('business:win:' + source).setLabel('Победа').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId('business:loss:' + source).setLabel('Поражение').setStyle(ButtonStyle.Danger).setDisabled(disabled),
    new ButtonBuilder().setCustomId('business:cancel:' + source).setLabel('Отменить').setStyle(ButtonStyle.Secondary).setDisabled(disabled)
  );
}
export function recordBusinessEvent(source, guild, name, kind, announcement, tier) {
  batch([
    ['UPDATE conflict_posts SET announcement=? WHERE source=?', announcement, source],
    ['INSERT OR IGNORE INTO business_events (source,guild,name,kind,tier) VALUES (?,?,?,?,?)', source, guild, name, kind, tier]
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
  const parts = i.customId.split(':');
  const submitted = parts[1] === 'submit';
  const result = submitted ? parts[2] : parts[1], source = submitted ? parts[3] : parts[2];
  const cfg = config(), layout = cfg.roster_layout || {};
  const roles = [...(layout.leader_roles || []), ...(layout.officer_roles || [])];
  const memberRoles = Array.isArray(i.member.roles) ? new Set(i.member.roles) : i.member.roles.cache;
  if (!roles.some(id => memberRoles?.has(id))) {
    return i.reply({ content: 'Решение доступно лидеру и офицерам.', ephemeral: true });
  }
  const event = one('SELECT * FROM business_events WHERE source=? AND guild=?', source, i.guildId);
  const post = one('SELECT announcement,voice FROM conflict_posts WHERE source=? AND guild=?', source, i.guildId);
  if (!event || post?.announcement !== i.message?.id || !['win', 'loss', 'cancel'].includes(result)) {
    return i.reply({ content: 'Конфликт не найден.', ephemeral: true });
  }
  if (!submitted && result !== 'cancel') {
    const saved = findStats('SELECT opponent,ours,theirs FROM conflict_stats WHERE source=? AND guild=?', source, i.guildId);
    const input = (id, label, value, max) => {
      const field = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short)
        .setRequired(true).setMaxLength(max);
      if (value !== null && value !== undefined && String(value)) field.setValue(String(value));
      return new ActionRowBuilder().addComponents(field);
    };
    const modal = new ModalBuilder().setCustomId('business:submit:' + result + ':' + source)
      .setTitle(result === 'win' ? 'Победа · данные конфликта' : 'Поражение · данные конфликта')
      .addComponents(input('opponent', 'Клан соперника', saved?.opponent, 70),
        input('ours', 'Сколько за нас зашло', saved?.ours, 3),
        input('theirs', 'Сколько за соперника зашло', saved?.theirs, 3));
    return i.showModal(modal);
  }
  await i.deferReply({ ephemeral: true });
  let attendance;
  if (submitted) {
    try {
      if (result === 'cancel') throw new Error('Некорректный результат.');
      const opponent = i.fields.getTextInputValue('opponent');
      opponentIdentity(opponent);
      const ours = i.fields.getTextInputValue('ours').trim(), theirs = i.fields.getTextInputValue('theirs').trim();
      if (!/^\d{1,3}$/.test(ours) || !/^\d{1,3}$/.test(theirs)) throw new Error('Укажи целые числа от 0 до 999.');
      attendance = { opponent, ours: Number(ours), theirs: Number(theirs) };
    } catch (error) { return i.editReply(error.message); }
  }
  if (resolving.has(source)) return i.editReply('Решение уже обрабатывается.');
  resolving.add(source);
  try {
    if (event.result && event.result !== result) return i.editReply('Решение уже сохранено. Исправить состав можно в панели.');
    if (!event.result) {
      const key = businessKey(event.name), action = result === 'cancel' ? 'keep' : applyResult(event.kind, result);
      const statements = [['UPDATE business_events SET result=? WHERE source=?', result, source]];
      if (attendance) statements.push(...resultStatsStatements(source, i.guildId, attendance.opponent, attendance.ours, attendance.theirs));
      if (action === 'add') statements.push(['INSERT OR IGNORE INTO clan_businesses (guild,name_key,name,tier) VALUES (?,?,?,?)',
        i.guildId, key, event.name, event.tier || businessTier(event.name)]);
      if (action === 'remove') statements.push(['DELETE FROM clan_businesses WHERE guild=? AND name_key=?', i.guildId, key]);
      if (result === 'loss' && event.kind === 'defense') statements.push([
        'INSERT OR IGNORE INTO business_losses (source,guild,name,tier,at,actor) VALUES (?,?,?,?,?,?)',
        source, i.guildId, event.name, event.tier || businessTier(event.name), Date.now(), i.user.id
      ]);
      batch(statements);
      auditEvent(i.guildId, result === 'cancel' ? 'Конфликт отменён' : 'Результат конфликта',
        event.name + ' · ' + (result === 'win' ? 'Победа' : result === 'loss' ? 'Поражение' : 'Отмена'), i.user.id);
    }
    if (result !== 'cancel') {
      void publishLossReport(i.guild).catch(error => auditBotError('Отчёт о потерях: ' + error.message));
    }
    if (result !== 'cancel') {
      void publishOpponentReport(i.guild).catch(error => auditBotError('Статистика кланов: ' + error.message));
    }
    try {
      if (post.voice) {
        let voice;
        try { voice = await i.guild.channels.fetch(post.voice); }
        catch (error) { if (error.code !== 10003) throw error; }
        if (voice) await voice.delete('Конфликт завершён');
        run('UPDATE conflict_posts SET voice=NULL WHERE source=?', source);
      }
      await i.message.delete();
      try {
        await publishBusinessSummary(i.guild);
        await i.editReply('Конфликт завершён, сводка бизнесов обновлена.');
      } catch {
        await i.editReply('Конфликт завершён. Обнови сводку вручную в панели, проверь права бота.');
      }
    } catch (error) {
      await i.editReply('Результат сохранён. Не удалось закрыть войс или удалить сообщение. Проверь права бота и повтори нажатие.');
      throw error;
    }
  } finally { resolving.delete(source); }
}
