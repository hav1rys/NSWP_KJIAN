import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { ChannelType, PermissionFlagsBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { config, one, run } from './store.js';
import { softwareRoleIds } from './roster-groups.js';
import { parseConflict } from './conflict-parser.js';
import { decisionButtons, recordBusinessEvent, businesses, catalog } from './business-ledger.js';
import { conflictRules } from './business-values.js';
import { nextScheduledTime } from './conflict-time.js';
import { auditEvent } from './clan-audit.js';
import { opponentIdentity, rememberConflict } from './opponent-stats.js';
import { escapeMarkdown } from 'discord.js';

const require = createRequire(import.meta.url);
const processing = new Set(), errors = new Map();
let worker, workerPromise, idleTimer, queue = Promise.resolve(), queued = 0;
async function recognize(buffer) {
  clearTimeout(idleTimer);
  if (!workerPromise) workerPromise = (async () => {
    const root = dirname(require.resolve('@tesseract.js-data/rus'));
    const langPath = ['4.0.0_best_int', '4.0.0', ''].map(p => join(root, p))
      .find(p => existsSync(join(p, 'rus.traineddata.gz')));
    if (!langPath) throw new Error('Не найдены русские данные OCR.');
    const { createWorker } = await import('tesseract.js');
    worker = await createWorker('rus', 1, { langPath, cacheMethod: 'none' });
    return worker;
  })().catch(error => { workerPromise = null; throw error; });
  try {
    const result = await (await workerPromise).recognize(buffer);
    return { text: result.data.text, confidence: result.data.confidence };
  } finally {
    idleTimer = setTimeout(() => {
      if (worker) worker.terminate().catch(() => {});
      worker = null; workerPromise = null;
    }, 60000);
    idleTimer.unref();
  }
}
export async function stopConflictWorker() {
  clearTimeout(idleTimer);
  if (worker) await worker.terminate().catch(() => {});
  worker = null; workerPromise = null;
}
function triggerText(message, settings) {
  let text = message.content || '';
  text = text.replace(/<@&(\d+)>/g, (original, id) => {
    const role = message.guild.roles.cache.get(id);
    return (settings.time_role ? id === settings.time_role : role?.name.toLowerCase() === 'time') ? '@time' : original;
  });
  return /(?:^|\s)@time(?:\s|$|\|)/iu.test(text) || /^\s*<t:\d{9,12}(?::[tTdDfFR])?>\s*\|/.test(text)
    ? text : null;
}
async function imageBytes(attachment) {
  const url = new URL(attachment.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) {
    throw new Error('Скриншот должен быть вложением Discord.');
  }
  if (attachment.size > 8 * 1024 * 1024 || (attachment.width && attachment.height &&
      attachment.width * attachment.height > 25000000)) throw new Error('Скриншот слишком большой.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('Не удалось получить скриншот.');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error('Скриншот слишком большой.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
function voiceOverwrites(category, cfg) {
  const guildId = category.guild.id, speak = PermissionFlagsBits.Speak;
  const l = cfg.roster_layout || {};
  const speakers = new Set([...(l.leader_roles || []), ...(l.officer_roles || []), ...softwareRoleIds(cfg)]);
  const map = new Map([...category.permissionOverwrites.cache.values()].map(o => [o.id, {
    id: o.id, type: o.type, allow: o.allow.bitfield & ~speak,
    deny: o.id === guildId ? o.deny.bitfield | speak : o.deny.bitfield & ~speak
  }]));
  const everyone = map.get(guildId) || { id: guildId, type: 0, allow: 0n, deny: 0n };
  everyone.allow &= ~speak; everyone.deny |= speak; map.set(guildId, everyone);
  for (const id of speakers) {
    if (!category.guild.roles.cache.has(id) || id === guildId) continue;
    const o = map.get(id) || { id, type: 0, allow: 0n, deny: 0n };
    o.allow |= speak; o.deny &= ~speak; map.set(id, o);
  }
  return [...map.values()];
}
async function processMessage(message, settings, command, attachment, log) {
  const bytes = await imageBytes(attachment);
  let parsed = parseConflict(command, '', settings.timezone);
  if (!parsed.name || !parsed.at) {
    try {
      const ocr = await recognize(bytes);
      if (ocr.confidence >= 40) parsed = parseConflict(command, ocr.text, settings.timezone);
    } catch (error) { log('OCR конфликта: ' + error.message); }
  }
  if (!parsed.name || !parsed.at || !parsed.opponent) {
    throw new Error('Укажи время, объект и клан. Пример · @time 21:00 | Арт-галерея | клан: [ABC] Название');
  }
  await publishConflict(message, settings, parsed, { bytes, attachment, log, deleteSource: true });
}
export async function publishConflict(message, settings, parsed, options = {}) {
  const { bytes, attachment, log = () => {}, deleteSource = false } = options;
  const cfg = config(), guild = message.guild;
  const opponent = opponentIdentity(parsed.opponent);
  const rules = conflictRules(parsed.name, businesses(guild.id), catalog());
  parsed = { ...parsed, ...rules, at: nextScheduledTime(parsed.at,
    rules.tier === 'district' ? settings.district_times : settings.business_times) };
  if (!settings.category) throw new Error('Администратору нужно выбрать категорию конфликтов в панели.');
  const category = await guild.channels.fetch(settings.category);
  if (category?.type !== ChannelType.GuildCategory) throw new Error('Категория конфликтов не найдена.');
  const type = parsed.type;
  const icon = type === 'defense' ? '🛡️' : '⚔️';
  const existing = one('SELECT * FROM conflict_posts WHERE source=?', message.id);
  if (existing?.announcement) return;
  let voice = existing?.voice ? await guild.channels.fetch(existing.voice).catch(() => null) : null;
  let created = false;
  try {
    if (!voice) {
      const name = settings.voice_template.replaceAll('{name}', parsed.name)
        .replaceAll('{format}', parsed.format.label).replaceAll('{icon}', icon).slice(0, 100);
      voice = await guild.channels.create({ name: name || parsed.name, type: ChannelType.GuildVoice,
        parent: category.id, userLimit: parsed.format.a,
        permissionOverwrites: voiceOverwrites(category, cfg), reason: 'Голосовой канал конфликта' });
      created = true;
      run('INSERT OR REPLACE INTO conflict_posts (source,guild,voice,announcement) VALUES (?,?,?,NULL)',
        message.id, guild.id, voice.id);
    }
    const timestamp = Math.floor(parsed.at / 1000);
    const role = settings.mention_role;
    const mentionRole = role && guild.roles.cache.has(role) ? role : '';
    const count = parsed.format.a === parsed.format.b ? String(parsed.format.a)
      : parsed.format.a + ' на ' + parsed.format.b;
    const embed = new EmbedBuilder().setTitle(icon + ' ' + parsed.name)
      .setDescription('**Время:** <t:' + timestamp + ':t> (<t:' + timestamp + ':R>)\n**Количество участников:** ' + count +
        '\n**Соперник:** ' + escapeMarkdown(opponent.name).replace(/@/g, '@\u200b'));
    const link = new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Войс').setEmoji('🔊')
      .setURL('https://discord.com/channels/' + guild.id + '/' + voice.id);
    const announcement = await message.channel.send({ content: mentionRole ? '<@&' + mentionRole + '>' : undefined, embeds: [embed],
      components: [new ActionRowBuilder().addComponents(link), decisionButtons(message.id)],
      allowedMentions: { parse: [], roles: mentionRole ? [mentionRole] : [] },
      ...(settings.attach_screenshot && bytes && attachment ? { files: [{ attachment: bytes,
        name: 'conflict.' + (/\.(jpe?g)$/i.test(attachment.name || '') ? 'jpg' : 'png') }] } : {}) });
    recordBusinessEvent(message.id, guild.id, parsed.name, type, announcement.id, rules.tier);
    rememberConflict(message.id, guild.id, opponent.name);
    auditEvent(guild.id, 'Конфликт создан', parsed.name + ' · ' + (type === 'defense' ? 'Защита' : 'Атака'),
      options.actor || message.author?.id || '');
    if (deleteSource && settings.delete_source) await message.delete().catch(error => log('Удаление исходного сообщения: ' + error.message));
    const previousError = errors.get(message.id);
    if (previousError) { await previousError.delete().catch(() => {}); errors.delete(message.id); }
    return announcement;
  } catch (error) {
    if (created && voice) {
      await voice.delete('Ошибка публикации конфликта').catch(() => {});
      run('DELETE FROM conflict_posts WHERE source=?', message.id);
    }
    throw error;
  }
}
export function handleConflict(message, log) {
  if (!message.guild || message.author?.bot || !message.content || !message.attachments?.size) return;
  const cfg = config(), settings = cfg.conflict_settings;
  if (!settings.enabled || message.channelId !== settings.channel || (cfg.guild_id && message.guildId !== cfg.guild_id)) return;
  const command = triggerText(message, settings);
  const attachment = message.attachments.find(a => /^image\/(?:png|jpeg)$/i.test(a.contentType || '') ||
    /\.(png|jpe?g)$/i.test(a.name || ''));
  if (!command || !attachment || processing.has(message.id) ||
      one('SELECT announcement FROM conflict_posts WHERE source=?', message.id)?.announcement) return;
  if (queued >= 20) { log('Очередь конфликтов заполнена.'); return; }
  processing.add(message.id); queued++;
  queue = queue.then(() => processMessage(message, settings, command, attachment, log))
    .catch(async error => {
      log('Конфликт: ' + error.message);
      const old = errors.get(message.id);
      if (old) { await old.edit({ content: error.message, allowedMentions: { parse: [] } }).catch(() => {}); return; }
      const reply = await message.reply({ content: error.message, allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
      if (reply) {
        errors.set(message.id, reply);
        const timer = setTimeout(() => errors.delete(message.id), 10 * 60000); timer.unref();
      }
    }).finally(() => { processing.delete(message.id); queued--; });
}
