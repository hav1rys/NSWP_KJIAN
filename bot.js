import {
  Client, GatewayIntentBits, Events, ChannelType, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, EmbedBuilder, SlashCommandBuilder, REST, Routes, escapeMarkdown
} from 'discord.js';
import { config, token, one, all, run } from './store.js';

let client = null;
let generation = 0;
const reviewing = new Set();
const voiceQueues = new Map();
const logLines = [];
export function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  logLines.push(line);
  if (logLines.length > 500) logLines.shift();
}
export const getLog = () => logLines.join('\n');
export const botStatus = () => ({ running: !!client, ready: !!client?.isReady() });
const button = (id, label, style) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const panel = () => new ActionRowBuilder().addComponents(
  button('clan:player', 'Заявка в клан', ButtonStyle.Primary),
  button('clan:software', 'Заявка софтера', ButtonStyle.Secondary)
);
const reviewButtons = () => new ActionRowBuilder().addComponents(
  button('clan:approve', 'Одобрить', ButtonStyle.Success),
  button('clan:reject', 'Отклонить', ButtonStyle.Danger)
);
const safe = value => escapeMarkdown(String(value)).replace(/@/g, '@\u200b');
const labels = { pending: 'На рассмотрении', approved: 'Одобрена', rejected: 'Отклонена' };
const noMentions = { parse: [] };
function embed(row) {
  const e = new EmbedBuilder().setColor(0x7861e9)
    .setTitle(`${row.kind === 'player' ? 'Заявка в клан' : 'Заявка софтера'} №${row.id}`)
    .addFields({ name: 'Discord', value: `<@${row.user}>` }, { name: 'Имя', value: safe(row.name) });
  if (row.nick) e.addFields({ name: 'Игровой ник', value: safe(row.nick) });
  if (row.uid) e.addFields({ name: 'UID', value: safe(row.uid) });
  e.addFields({ name: 'Количество часов', value: safe(row.hours) },
    { name: 'Как часто играет', value: safe(row.frequency) });
  if (row.screenshot) e.addFields({ name: 'Скриншот', value: row.screenshot });
  return e.setFooter({ text: labels[row.status] });
}
function modal(kind) {
  const m = new ModalBuilder().setCustomId('apply:' + kind)
    .setTitle(kind === 'player' ? 'Заявка в клан' : 'Заявка софтера');
  const fields = [['name', 'Имя', 80]];
  if (kind === 'player') fields.push(['nick', 'Игровой ник', 80],
    ['uid', 'UID', 80, 'Esc → справа вверху под ником']);
  fields.push(['hours', 'Количество часов', 30], ['frequency', 'Как часто играешь', 200]);
  if (kind === 'software') fields.push(['screenshot', 'Скриншот доказательства наличия чита', 500,
    'Загрузи на Imgur или Япикс и вставь ссылку']);
  for (const [id, label, max, placeholder] of fields) {
    const input = new TextInputBuilder().setCustomId(id).setLabel(label)
      .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(max);
    if (placeholder) input.setPlaceholder(placeholder);
    m.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return m;
}
function lobbyId(guild) {
  return config().voice_lobby || one('SELECT lobby FROM settings WHERE guild=?', guild)?.lobby || '';
}
async function submit(i, kind, cfg) {
  const field = key => i.fields.fields.get(key)?.value.trim() || '';
  if (!/^\d+(?:[.,]\d+)?$/.test(field('hours')) || !field('name') || !field('frequency')
      || (kind === 'player' && (!field('nick') || !field('uid')))) {
    return i.reply({ content: 'Заполни все поля и укажи часы числом.', ephemeral: true });
  }
  if (kind === 'software') {
    try {
      const url = new URL(field('screenshot'));
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
    } catch { return i.reply({ content: 'Укажи корректную ссылку на скриншот.', ephemeral: true }); }
  }
  await i.deferReply({ ephemeral: true });
  const channel = await i.guild.channels.fetch(cfg.application_channel);
  if (!channel || channel.type !== ChannelType.GuildText) throw new Error('Канал заявок недоступен');
  if (one("SELECT id FROM applications WHERE guild=? AND user=? AND status='pending'", i.guildId, i.user.id)) {
    return i.editReply('У тебя уже есть заявка на рассмотрении.');
  }
  const result = run('INSERT INTO applications (guild,user,kind,name,nick,uid,hours,frequency,screenshot) VALUES (?,?,?,?,?,?,?,?,?)',
    i.guildId, i.user.id, kind, field('name'), field('nick') || null, field('uid') || null,
    field('hours'), field('frequency'), field('screenshot') || null);
  const id = String(result.lastInsertRowid);
  try {
    const row = one('SELECT * FROM applications WHERE id=?', id);
    const message = await channel.send({ embeds: [embed(row)], components: [reviewButtons()], allowedMentions: noMentions });
    run('UPDATE applications SET message=? WHERE id=?', message.id, id);
  } catch (error) {
    run('DELETE FROM applications WHERE id=?', id);
    throw error;
  }
  return i.editReply(`Заявка №${id} отправлена.`);
}
async function review(i, status, cfg) {
  if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return i.reply({ content: 'Нужны права управления сервером.', ephemeral: true });
  }
  await i.deferReply({ ephemeral: true });
  const row = one('SELECT * FROM applications WHERE message=? AND guild=?', i.message.id, i.guildId);
  if (!row || row.status !== 'pending' || reviewing.has(row.id)) return i.editReply('Заявка уже рассмотрена или недоступна.');
  reviewing.add(row.id);
  try {
    if (status === 'approved') {
      const channel = await i.guild.channels.fetch(cfg.members_channel);
      if (!channel || channel.type !== ChannelType.GuildText) throw new Error('Канал участников недоступен');
      const previous = one('SELECT message FROM members WHERE guild=? AND user=?', i.guildId, row.user);
      const content = `**${safe(row.name)}** · <@${row.user}>\nТип: ${row.kind === 'player' ? 'Игрок' : 'Софтёр'}`
        + (row.nick ? ` · Ник: ${safe(row.nick)}` : '');
      let msg = previous?.message ? await channel.messages.fetch(previous.message).catch(() => null) : null;
      if (msg) await msg.edit({ content, allowedMentions: noMentions });
      else msg = await channel.send({ content, allowedMentions: noMentions });
      run('INSERT OR REPLACE INTO members (guild,user,application,message) VALUES (?,?,?,?)',
        i.guildId, row.user, row.id, msg.id);
    }
    run('UPDATE applications SET status=? WHERE id=?', status, row.id);
    await i.message.edit({ embeds: [embed({ ...row, status })], components: [] }).catch(error => log(error.message));
    await i.editReply('Решение сохранено.');
  } finally { reviewing.delete(row.id); }
}
async function setup(i, cfg) {
  if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return i.reply({ content: 'Нужны права управления сервером.', ephemeral: true });
  }
  await i.deferReply({ ephemeral: true });
  const channel = await i.guild.channels.fetch(cfg.application_channel);
  const members = await i.guild.channels.fetch(cfg.members_channel);
  if (channel?.type !== ChannelType.GuildText || members?.type !== ChannelType.GuildText) {
    return i.editReply('Проверь ID текстовых каналов и права бота.');
  }
  const selected = i.options.getChannel('lobby');
  if (cfg.voice_lobby && selected && selected.id !== cfg.voice_lobby) {
    return i.editReply('Измени канал входа в панели управления.');
  }
  let lobby = selected || (lobbyId(i.guildId) ? await i.guild.channels.fetch(lobbyId(i.guildId)).catch(() => null) : null);
  if (cfg.voice_lobby && lobby?.type !== ChannelType.GuildVoice) {
    return i.editReply('Указанный в панели голосовой канал недоступен. Проверь его ID.');
  }
  if (lobby?.type !== ChannelType.GuildVoice) {
    lobby = await i.guild.channels.create({ name: '➕ Создать войс', type: ChannelType.GuildVoice });
  }
  run('INSERT OR REPLACE INTO settings (guild,lobby) VALUES (?,?)', i.guildId, lobby.id);
  await channel.send({ content: '**Заявки в клан**\nВыбери форму. Софтёру нужно загрузить скриншот на Imgur или Япикс и вставить ссылку.', components: [panel()] });
  await i.editReply(`Панель опубликована. Канал входа: <#${lobby.id}>`);
}
async function voiceUpdate(before, after, cfg) {
  if (after.member?.user.bot || before.channelId === after.channelId) return;
  if (cfg.guild_id && after.guild.id !== cfg.guild_id) return;
  const guild = after.guild;
  if (after.channelId && after.channelId === lobbyId(guild.id) && after.member?.voice.channelId === after.channelId) {
    const channel = await guild.channels.create({ name: ('🔊 ' + after.member.displayName).slice(0, 100),
      type: ChannelType.GuildVoice, parent: after.channel?.parentId, reason: 'Персональный войс' });
    run('INSERT INTO voices (channel,guild,owner) VALUES (?,?,?)', channel.id, guild.id, after.id);
    try { await after.member.voice.setChannel(channel); }
    catch (error) {
      await channel.delete().catch(() => {});
      run('DELETE FROM voices WHERE channel=?', channel.id);
      throw error;
    }
  }
  if (before.channelId && one('SELECT channel FROM voices WHERE channel=?', before.channelId)) {
    const channel = guild.channels.cache.get(before.channelId);
    if (!channel) run('DELETE FROM voices WHERE channel=?', before.channelId);
    else if (!channel.members.size) {
      await channel.delete('Пустой временный войс');
      run('DELETE FROM voices WHERE channel=?', before.channelId);
    }
  }
}
export async function startBot() {
  if (client) return;
  const secret = token();
  if (!secret) throw new Error('Укажи DISCORD_TOKEN.');
  const cfg = config();
  const current = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  client = current;
  const gen = ++generation;
  current.once(Events.ClientReady, async ready => {
    if (gen !== generation) return;
    log('Бот подключён: ' + ready.user.tag);
    try {
      const command = new SlashCommandBuilder().setName('setup').setDescription('Опубликовать формы и настроить войсы')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addChannelOption(o => o.setName('lobby').setDescription('Канал входа').addChannelTypes(ChannelType.GuildVoice));
      const rest = new REST({ version: '10' }).setToken(secret);
      const route = cfg.guild_id ? Routes.applicationGuildCommands(ready.user.id, cfg.guild_id) : Routes.applicationCommands(ready.user.id);
      await rest.put(route, { body: [command.toJSON()] });
      log('Команда /setup зарегистрирована.');
      for (const row of all('SELECT channel,guild FROM voices')) {
        const guild = ready.guilds.cache.get(row.guild);
        if (!guild) continue;
        const ch = guild.channels.cache.get(row.channel);
        if (!ch) run('DELETE FROM voices WHERE channel=?', row.channel);
        else if (!ch.members.size) {
          await ch.delete('Пустой временный войс').then(() => run('DELETE FROM voices WHERE channel=?', row.channel))
            .catch(error => log(error.message));
        }
      }
    } catch (error) { log('Ошибка настройки Discord: ' + error.message); }
  });
  current.on(Events.InteractionCreate, async i => {
    if (!i.guild || (cfg.guild_id && i.guildId !== cfg.guild_id)) return;
    try {
      if (i.isChatInputCommand() && i.commandName === 'setup') await setup(i, cfg);
      else if (i.isButton() && ['clan:player', 'clan:software'].includes(i.customId)) {
        await i.showModal(modal(i.customId.split(':')[1]));
      } else if (i.isModalSubmit() && ['apply:player', 'apply:software'].includes(i.customId)) {
        await submit(i, i.customId.split(':')[1], cfg);
      } else if (i.isButton() && ['clan:approve', 'clan:reject'].includes(i.customId)) {
        await review(i, i.customId === 'clan:approve' ? 'approved' : 'rejected', cfg);
      }
    } catch (error) {
      log('Ошибка взаимодействия: ' + error.message);
      const reply = { content: 'Ошибка. Проверь журнал и права бота.', ephemeral: true };
      if (i.deferred) await i.editReply({ content: reply.content }).catch(() => {});
      else if (!i.replied) await i.reply(reply).catch(() => {});
    }
  });
  current.on(Events.VoiceStateUpdate, (before, after) => {
    const id = after.guild.id;
    const next = (voiceQueues.get(id) || Promise.resolve())
      .then(() => voiceUpdate(before, after, cfg)).catch(error => log('Ошибка войса: ' + error.message));
    voiceQueues.set(id, next);
    next.finally(() => { if (voiceQueues.get(id) === next) voiceQueues.delete(id); });
  });
  current.on(Events.Error, error => log('Discord: ' + error.message));
  try { await current.login(secret); }
  catch (error) {
    if (client === current) client = null;
    current.destroy();
    log('Ошибка входа: ' + error.message);
    throw new Error('Не удалось подключиться к Discord. Проверь токен и журнал.');
  }
}
export async function stopBot() {
  ++generation;
  const current = client;
  client = null;
  if (current) { await current.destroy(); log('Бот остановлен.'); }
}
